/**
 * The three tags neither ffmpeg nor mp4tags will write.
 *
 * Apple keeps a film's rating and its cast outside the ordinary tag atoms, in
 * freeform `----` boxes that carry their own vendor and name, and it keeps a
 * series' description in `sdes`. Nothing this app shells out to writes any of
 * the three: ffmpeg drops an unknown key on the floor, and with
 * `-movflags use_metadata_tags` it writes it into the `mdta` namespace
 * instead, where ffprobe can read it back and no player ever looks — which is
 * worse than not writing it, because the app would then show a rating that
 * nothing displays. mp4tags has a `-rating`, but it is the clean/explicit
 * advisory, not the content rating a television episode carries.
 *
 * So they are written here, straight into `moov/udta/meta/ilst`.
 *
 * **The file is only ever rewritten when it has to be.** `moov` sits at the
 * front of a file this app produces, so growing it moves every byte after it
 * and every chunk offset with them. Where there is slack beside the header —
 * `free` padding, which is what mp4v2 leaves and what this leaves too — the
 * new header goes in where the old one was and not one byte of the film is
 * touched. Only when there is no room does the file get rewritten, and the
 * rewrite leaves padding behind so the next change to it does not.
 *
 * A value already in the file is not written again. These tags cannot be
 * compared against what ffprobe reports, because ffprobe does not report
 * `sdes` at all, so the comparison is made against the file's own bytes here.
 * Without that, every repair of a tagged file would decide the tags were
 * missing and rewrite six gigabytes to put back what was already there.
 */

import type { RepairHost } from '../host.js'

/** What this module can write, in the app's own words rather than Apple's. */
export interface FreeformTags {
  /** `sdes`: the series' description, which is not this episode's. */
  seriesDescription?: string
  /** `----:com.apple.iTunes:iTunEXTC`, e.g. `us-tv|TV-MA|600|`. */
  rating?: string
  /**
   * The people, which Apple keeps together in one property list.
   *
   * `----:com.apple.iTunes:iTunMOVI` is a single atom holding a dictionary,
   * and the cast is one key in it. Writing the cast and losing the directors
   * is a real way to go wrong here, so the whole dictionary is modelled and
   * written at once rather than a field at a time.
   */
  people?: MovieInfo
  /**
   * `covr`: the poster. The one tag whose payload is bytes rather than text.
   *
   * Written as a single `data` entry whatever the file held before. Some
   * files carry two pictures in one `covr` and every reader takes the first,
   * so the second was never seen and is not worth keeping.
   */
  artwork?: Artwork
}

/** A picture, and which of the two formats Apple's `data` box has a number for it is. */
export interface Artwork {
  bytes: Uint8Array
  kind: 'jpeg' | 'png'
}

/** Which format a picture is, by its first bytes, or nothing when it is neither. */
export function sniffArtwork(bytes: Uint8Array): Artwork | undefined {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { bytes, kind: 'jpeg' }
  }
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { bytes, kind: 'png' }
  }
  return undefined
}

/** The `iTunMOVI` dictionary, in Apple's own key order. */
export interface MovieInfo {
  cast?: readonly string[]
  directors?: readonly string[]
  codirectors?: readonly string[]
  producers?: readonly string[]
  screenwriters?: readonly string[]
  studio?: string
}

/** The vendor every freeform atom Apple reads is filed under. */
const VENDOR = 'com.apple.iTunes'

interface Box {
  type: string
  /** Offset of the box itself, from the start of whatever it was parsed in. */
  start: number
  size: number
  /** 8, or 16 for a 64-bit size. */
  header: number
}

const text = new TextEncoder()
const fromBytes = new TextDecoder()

function u32(bytes: Uint8Array, at: number): number {
  return ((bytes[at] << 24) >>> 0) + (bytes[at + 1] << 16) + (bytes[at + 2] << 8) + bytes[at + 3]
}

/**
 * A box's 64-bit size, or nothing when it is not a length this can count in.
 *
 * The extended size field is the one every film over four gigabytes uses: a
 * single `mdat` past `0xffffffff` bytes cannot say so in the 32-bit field, so
 * it writes `1` there and the real length as sixty-four bits after the type.
 *
 * This used to refuse any size whose high word was set, on the reasoning that
 * nothing needing one could be a header. True of the box being *read* and
 * false of the box being *stepped over*, which is the whole of what the walk
 * does: `mdat` is exactly such a box, and refusing it stopped the walk dead
 * before `moov`. On a file with its header at the back — which is every file
 * `mp4tags` has touched, and ffmpeg's own output without faststart — that
 * made `readArtwork` and `readFreeformTags` answer "nothing" for every film
 * over four gigabytes. ffprobe reads the whole file and had no such trouble,
 * so the panes showed a cover-art stream and no picture beside it.
 *
 * `mp4-patch.ts`'s own walk has always read the field properly; this is the
 * same reading, and the two are meant to stay the same.
 *
 * Above `Number.MAX_SAFE_INTEGER` a byte count stops being exact, and a box
 * claiming one is a corrupt header rather than a very large film. That is a
 * refusal, not a clamp: walking on from a length we cannot represent would
 * land the next read at an offset that is off by an unknowable amount.
 */
function sixtyFour(bytes: Uint8Array, at: number): number | undefined {
  const high = u32(bytes, at)
  const low = u32(bytes, at + 4)
  const size = high * 0x1_0000_0000 + low
  return Number.isSafeInteger(size) ? size : undefined
}

function putU32(bytes: Uint8Array, at: number, value: number): void {
  bytes[at] = (value >>> 24) & 0xff
  bytes[at + 1] = (value >>> 16) & 0xff
  bytes[at + 2] = (value >>> 8) & 0xff
  bytes[at + 3] = value & 0xff
}

/** Every box at one level, in order. */
export function boxesIn(bytes: Uint8Array, start: number, end: number): Box[] {
  const found: Box[] = []
  let at = start
  while (at + 8 <= end) {
    let size = u32(bytes, at)
    let header = 8
    if (size === 1) {
      if (at + 16 > end) return found
      const large = sixtyFour(bytes, at + 8)
      if (large === undefined) return found
      size = large
      header = 16
    } else if (size === 0) {
      size = end - at
    }
    if (size < header || at + size > end) return found
    found.push({ type: fromBytes.decode(bytes.subarray(at + 4, at + 8)), start: at, size, header })
    at += size
  }
  return found
}

function find(bytes: Uint8Array, start: number, end: number, type: string): Box | undefined {
  return boxesIn(bytes, start, end).find((box) => box.type === type)
}

/**
 * Where a container box's children start.
 *
 * `meta` is the awkward one: in an MP4 it is a full box, so four bytes of
 * version and flags come first, and in some QuickTime files it is not. The
 * four bytes are zero in the first case and the start of a box size in the
 * second, and a box size of zero is only legal for the last box in a file —
 * so a zero there means version and flags, every time.
 */
function childrenOf(bytes: Uint8Array, box: Box): number {
  const at = box.start + box.header
  if (box.type !== 'meta') return at
  return u32(bytes, at) === 0 ? at + 4 : at
}

function box(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length)
  putU32(out, 0, out.length)
  out.set(text.encode(type), 4)
  out.set(payload, 8)
  return out
}

function join(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** A `data` box holding UTF-8 text, which is type 1 in Apple's numbering. */
function dataBox(value: string): Uint8Array {
  const body = text.encode(value)
  const payload = new Uint8Array(8 + body.length)
  putU32(payload, 0, 1)
  putU32(payload, 4, 0)
  payload.set(body, 8)
  return box('data', payload)
}

/** The well-known types a `data` box uses for a picture. */
const ARTWORK_TYPE = { jpeg: 13, png: 14 } as const

/** A `data` box holding a picture: type 13 for JPEG, 14 for PNG, and the raw bytes. */
function artworkDataBox(art: Artwork): Uint8Array {
  const payload = new Uint8Array(8 + art.bytes.length)
  putU32(payload, 0, ARTWORK_TYPE[art.kind])
  putU32(payload, 4, 0)
  payload.set(art.bytes, 8)
  return box('data', payload)
}

/**
 * The first picture in a `covr`, and nothing past it.
 *
 * A `data` box of any other type is not a picture this knows how to name, so
 * it reads as no picture rather than as a wrong one.
 */
function readArtworkBox(bytes: Uint8Array, start: number, end: number): Artwork | undefined {
  const data = find(bytes, start, end, 'data')
  if (!data) return undefined
  const from = data.start + data.header + 8
  // A picture with no bytes is not a picture: a file carrying one must not
  // count as having artwork, or nothing would ever be put there.
  if (from >= data.start + data.size) return undefined
  const type = u32(bytes, data.start + data.header)
  const kind = type === ARTWORK_TYPE.jpeg ? 'jpeg' : type === ARTWORK_TYPE.png ? 'png' : undefined
  if (!kind) return undefined
  // Copied out, so the picture does not keep the whole header alive.
  return { bytes: bytes.slice(from, data.start + data.size), kind }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function readDataBox(bytes: Uint8Array, start: number, end: number): string | undefined {
  const data = find(bytes, start, end, 'data')
  if (!data) return undefined
  const from = data.start + data.header + 8
  if (from > data.start + data.size) return undefined
  return fromBytes.decode(bytes.subarray(from, data.start + data.size))
}

/** A string box whose four bytes of flags are always zero: `mean` and `name`. */
function labelBox(type: string, value: string): Uint8Array {
  const body = text.encode(value)
  const payload = new Uint8Array(4 + body.length)
  putU32(payload, 0, 0)
  payload.set(body, 4)
  return box(type, payload)
}

function freeformBox(name: string, value: string): Uint8Array {
  return box('----', join([labelBox('mean', VENDOR), labelBox('name', name), dataBox(value)]))
}

function readLabel(bytes: Uint8Array, start: number, end: number, type: string): string | undefined {
  const found = find(bytes, start, end, type)
  if (!found) return undefined
  return fromBytes.decode(bytes.subarray(found.start + found.header + 4, found.start + found.size))
}

/* ------------------------------------------------------------------ *
 * The cast list, which Apple keeps as a property list
 * ------------------------------------------------------------------ */

const PLIST_HEAD =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
  '<plist version="1.0">'

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** One `<key>name</key>` array, which is how Apple writes a list of people. */
function peopleArray(key: string, names: readonly string[] | undefined): string {
  if (!names) return ''
  const entries = names
    .map((name) => name.trim())
    .filter((name) => name !== '')
    .map((name) => `<dict><key>name</key><string>${escapeXml(name)}</string></dict>`)
  if (entries.length === 0) return ''
  return `<key>${key}</key><array>${entries.join('')}</array>`
}

/**
 * The people as `iTunMOVI` wants them.
 *
 * A dictionary of arrays of dictionaries, each of which holds a single
 * `name`. It is a verbose way to write down five lists of people and it is
 * the shape iTunes reads, which is the only thing that decides it here. The
 * keys and their order are taken from MP42Foundation, which is what Subler
 * writes with and therefore what every file tagged by Subler already uses.
 */
export function moviePlist(people: MovieInfo): string {
  const studio =
    people.studio && people.studio.trim() !== ''
      ? `<key>studio</key><string>${escapeXml(people.studio.trim())}</string>`
      : ''
  const body =
    peopleArray('cast', people.cast) +
    peopleArray('directors', people.directors) +
    peopleArray('codirectors', people.codirectors) +
    peopleArray('producers', people.producers) +
    peopleArray('screenwriters', people.screenwriters) +
    studio
  return `${PLIST_HEAD}<dict>${body}</dict></plist>`
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim()
}

/** One array of people out of the plist, by its key. */
function peopleFromPlist(plist: string, key: string): string[] | undefined {
  const array = new RegExp(`<key>${key}</key>\\s*<array>([\\s\\S]*?)</array>`).exec(plist)
  if (!array) return undefined
  const names: string[] = []
  const pattern = /<key>name<\/key>\s*<string>([\s\S]*?)<\/string>/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(array[1])) !== null) names.push(unescapeXml(match[1]))
  return names
}

/** The people back out of one, for showing what a file already says. */
export function movieFromPlist(plist: string): MovieInfo {
  const found: MovieInfo = {}
  const cast = peopleFromPlist(plist, 'cast')
  if (cast) found.cast = cast
  const directors = peopleFromPlist(plist, 'directors')
  if (directors) found.directors = directors
  const codirectors = peopleFromPlist(plist, 'codirectors')
  if (codirectors) found.codirectors = codirectors
  const producers = peopleFromPlist(plist, 'producers')
  if (producers) found.producers = producers
  const screenwriters = peopleFromPlist(plist, 'screenwriters')
  if (screenwriters) found.screenwriters = screenwriters
  const studio = /<key>studio<\/key>\s*<string>([\s\S]*?)<\/string>/.exec(plist)
  if (studio) found.studio = unescapeXml(studio[1])
  return found
}

/* ------------------------------------------------------------------ *
 * Reading and writing the header
 * ------------------------------------------------------------------ */

/** Which atom holds each of the four, and whether it is a freeform one. */
const ATOMS = {
  seriesDescription: { type: 'sdes', freeform: false },
  rating: { type: 'iTunEXTC', freeform: true },
  people: { type: 'iTunMOVI', freeform: true },
  artwork: { type: 'covr', freeform: false }
} as const

/** The tags, as the ilst they would be written as. */
export function encodeTags(tags: FreeformTags): { type: string; freeform: boolean; bytes: Uint8Array }[] {
  const out: { type: string; freeform: boolean; bytes: Uint8Array }[] = []
  const add = (atom: { type: string; freeform: boolean }, value: string): void => {
    out.push({
      ...atom,
      bytes: atom.freeform ? freeformBox(atom.type, value) : box(atom.type, dataBox(value))
    })
  }
  if (tags.seriesDescription !== undefined) add(ATOMS.seriesDescription, tags.seriesDescription)
  if (tags.rating !== undefined) add(ATOMS.rating, tags.rating)
  if (tags.people !== undefined) add(ATOMS.people, moviePlist(tags.people))
  if (tags.artwork !== undefined) {
    out.push({ ...ATOMS.artwork, bytes: box(ATOMS.artwork.type, artworkDataBox(tags.artwork)) })
  }
  return out
}

/** What one ilst entry is, by the name this module files it under. */
function nameOfEntry(bytes: Uint8Array, entry: Box): string | undefined {
  if (entry.type !== '----') return entry.type
  return readLabel(bytes, entry.start + entry.header, entry.start + entry.size, 'name')
}

/** The four tags a header already carries. */
export function readTagsFromMoov(moov: Uint8Array): FreeformTags {
  const udta = find(moov, moov.length > 8 ? 8 : 0, moov.length, 'udta')
  if (!udta) return {}
  return readTagsFromUdta(moov.subarray(udta.start, udta.start + udta.size))
}

/**
 * The same four, from `udta` alone.
 *
 * Separate because everything these tags live in is inside `udta`, and the
 * rest of `moov` is the sample tables — tens of megabytes on a long film,
 * none of it saying anything about the cast. A caller that can read one box
 * out of a file reads that one.
 */
export function readTagsFromUdta(udta: Uint8Array): FreeformTags {
  const found: FreeformTags = {}
  const outer = boxesIn(udta, 0, udta.length)[0]
  if (!outer || outer.type !== 'udta') return found
  const meta = find(udta, childrenOf(udta, outer), outer.start + outer.size, 'meta')
  if (!meta) return found
  const ilst = find(udta, childrenOf(udta, meta), meta.start + meta.size, 'ilst')
  if (!ilst) return found

  for (const entry of boxesIn(udta, childrenOf(udta, ilst), ilst.start + ilst.size)) {
    const name = nameOfEntry(udta, entry)
    if (name === ATOMS.artwork.type) {
      const art = readArtworkBox(udta, entry.start + entry.header, entry.start + entry.size)
      // The first `covr` that holds a picture wins, as it does for a player.
      if (art && !found.artwork) found.artwork = art
      continue
    }
    const value = readDataBox(udta, entry.start + entry.header, entry.start + entry.size)
    if (value === undefined) continue
    if (name === ATOMS.seriesDescription.type) found.seriesDescription = value
    else if (name === ATOMS.rating.type) found.rating = value
    else if (name === ATOMS.people.type) found.people = movieFromPlist(value)
  }
  return found
}

/**
 * The same header with these tags in it, or nothing when it already has them.
 *
 * Entries this module owns are replaced wherever they already sit, and every
 * other entry is kept exactly as it was: a file's artwork and its sort names
 * are nothing to do with this and must come through untouched.
 */
export function moovWithTags(moov: Uint8Array, tags: FreeformTags): Uint8Array | undefined {
  const wanted = encodeTags(tags)
  if (wanted.length === 0) return undefined

  const current = readTagsFromMoov(moov)
  const sameAlready =
    (tags.seriesDescription === undefined || tags.seriesDescription === (current.seriesDescription ?? '')) &&
    (tags.rating === undefined || tags.rating === (current.rating ?? '')) &&
    (tags.people === undefined || moviePlist(tags.people) === moviePlist(current.people ?? {})) &&
    (tags.artwork === undefined ||
      (current.artwork !== undefined && sameBytes(tags.artwork.bytes, current.artwork.bytes)))
  if (sameAlready) return undefined

  const ours = new Set(wanted.map((entry) => entry.type))
  const kept: Uint8Array[] = []

  const udta = find(moov, 8, moov.length, 'udta')
  const meta = udta ? find(moov, childrenOf(moov, udta), udta.start + udta.size, 'meta') : undefined
  const ilst = meta ? find(moov, childrenOf(moov, meta), meta.start + meta.size, 'ilst') : undefined
  // Whatever else lives under `meta` — the handler that says these are iTunes
  // tags, and anything else a tagger left there.
  const metaExtras: Uint8Array[] = []

  if (meta && ilst) {
    for (const child of boxesIn(moov, childrenOf(moov, meta), meta.start + meta.size)) {
      if (child.type !== 'ilst') metaExtras.push(moov.subarray(child.start, child.start + child.size))
    }
    for (const entry of boxesIn(moov, childrenOf(moov, ilst), ilst.start + ilst.size)) {
      const name = nameOfEntry(moov, entry)
      if (name !== undefined && ours.has(name)) continue
      kept.push(moov.subarray(entry.start, entry.start + entry.size))
    }
  } else {
    // No tag block at all, so this file gets the handler that says one is
    // here. Without it, players treat the whole `meta` box as unreadable.
    const handler = new Uint8Array(8 + 'mdirappl'.length + 9)
    handler.set(text.encode('mdirappl'), 8)
    metaExtras.push(box('hdlr', handler))
  }

  const newIlst = box('ilst', join([...kept, ...wanted.map((entry) => entry.bytes)]))
  const metaPayload = join([new Uint8Array(4), ...metaExtras, newIlst])
  const newMeta = box('meta', metaPayload)

  // Everything in `udta` that is not the tag block, kept in place.
  const udtaExtras: Uint8Array[] = []
  if (udta) {
    for (const child of boxesIn(moov, childrenOf(moov, udta), udta.start + udta.size)) {
      if (child.type !== 'meta') udtaExtras.push(moov.subarray(child.start, child.start + child.size))
    }
  }
  const newUdta = box('udta', join([...udtaExtras, newMeta]))

  // And everything in `moov` that is not `udta`.
  const moovChildren: Uint8Array[] = []
  for (const child of boxesIn(moov, 8, moov.length)) {
    if (child.type !== 'udta') moovChildren.push(moov.subarray(child.start, child.start + child.size))
  }
  return box('moov', join([...moovChildren, newUdta]))
}

/* ------------------------------------------------------------------ *
 * The one track ffmpeg cannot name
 * ------------------------------------------------------------------ */

/**
 * Give the chapter track the name the other three tracks get.
 *
 * Every mapped track's name is set on the ffmpeg command line. Chapters are
 * not a mapped track — they are written out of the container's chapter list
 * — so there is no stream specifier to hang `-metadata` on, and the track
 * comes out called `SubtitleHandler`, which is both wrong and the name a real
 * subtitle track would have.
 *
 * It is found by its handler type rather than by its name: `text` is the
 * handler a chapter track has, and `sbtl` is the one a subtitle track has, so
 * the two are told apart by what they are rather than by what something
 * called them.
 *
 * Returns the header unchanged — as `undefined` — when there is nothing to
 * do, because a header that does not need writing must not be written.
 */
export function moovWithChapterName(moov: Uint8Array, name: string): Uint8Array | undefined {
  const wanted = text.encode(name)
  let changed = false

  // Rebuilt in the order the file had them: a track's number is its position
  // in the header, and every chapter reference in the file is by number.
  const children: Uint8Array[] = []
  for (const child of boxesIn(moov, 8, moov.length)) {
    const slice = moov.subarray(child.start, child.start + child.size)
    if (child.type !== 'trak') {
      children.push(slice)
      continue
    }
    const rebuilt = trakWithChapterName(slice, wanted)
    if (rebuilt) changed = true
    children.push(rebuilt ?? slice)
  }

  return changed ? box('moov', join(children)) : undefined
}

/** One track, renamed, or nothing when it is not the chapter track. */
function trakWithChapterName(trak: Uint8Array, name: Uint8Array): Uint8Array | undefined {
  const mdia = find(trak, 8, trak.length, 'mdia')
  if (!mdia) return undefined
  const hdlr = find(trak, childrenOf(trak, mdia), mdia.start + mdia.size, 'hdlr')
  if (!hdlr) return undefined

  // `hdlr` is a full box: version and flags, four reserved bytes, the handler
  // type, twelve more reserved bytes, then the name.
  const body = hdlr.start + hdlr.header
  const handler = fromBytes.decode(trak.subarray(body + 8, body + 12))
  if (handler !== 'text') return undefined

  const nameAt = body + 24
  const current = trak.subarray(nameAt, hdlr.start + hdlr.size)
  const trimmed = current[current.length - 1] === 0 ? current.subarray(0, current.length - 1) : current
  if (fromBytes.decode(trimmed) === fromBytes.decode(name)) return undefined

  const fixed = join([
    trak.subarray(hdlr.start + 8, nameAt),
    name,
    new Uint8Array([0])
  ])
  const newHdlr = box('hdlr', fixed)

  return rebuildAround(trak, [
    { box: mdia, replaceChild: { box: hdlr, with: newHdlr } }
  ])
}

/**
 * A box rebuilt with one of its grandchildren replaced.
 *
 * Every ancestor's size has to be recomputed, which is the whole reason this
 * is not a byte patch: a name one character shorter changes four lengths.
 */
function rebuildAround(
  outer: Uint8Array,
  path: { box: Box; replaceChild: { box: Box; with: Uint8Array } }[]
): Uint8Array {
  const [{ box: container, replaceChild }] = path
  const rebuiltChildren: Uint8Array[] = []
  for (const child of boxesIn(outer, childrenOf(outer, container), container.start + container.size)) {
    rebuiltChildren.push(
      child.start === replaceChild.box.start
        ? replaceChild.with
        : outer.subarray(child.start, child.start + child.size)
    )
  }
  const newContainer = box(container.type, join(rebuiltChildren))

  const top: Uint8Array[] = []
  for (const child of boxesIn(outer, 8, outer.length)) {
    top.push(
      child.start === container.start ? newContainer : outer.subarray(child.start, child.start + child.size)
    )
  }
  return box(fromBytes.decode(outer.subarray(4, 8)), join(top))
}

/* ------------------------------------------------------------------ *
 * Getting it into the file
 * ------------------------------------------------------------------ */

interface FileBox {
  type: string
  start: number
  size: number
  /** Eight bytes, or sixteen where the size needed a 64-bit field. */
  header: number
}

/**
 * Walk one level of boxes in the file, reading only each box's header.
 *
 * A box says how long it is, so finding `moov` costs one sixteen-byte read
 * per box rather than a read of the file. It matters because `moov` is at the
 * front of a file this app wrote and at the back of one `mp4tags` has
 * touched, and the walk has to be as cheap in the second case as the first.
 *
 * `start` and `end` bound the level: the whole file for the top level, a
 * container's children for anything inside it.
 */
async function boxesBetween(
  path: string,
  host: Pick<RepairHost, 'readRange'>,
  start: number,
  end: number
): Promise<FileBox[]> {
  const found: FileBox[] = []
  let at = start
  while (at + 8 <= end && found.length < 64) {
    const header = await host.readRange(path, at, 16)
    if (header.length < 8) break
    let size = u32(header, 0)
    let headerSize = 8
    if (size === 1) {
      if (header.length < 16) break
      // The extended size, read whole. See `sixtyFour`: refusing the high
      // word here is what hid every tag and every poster on a film over
      // four gigabytes whose header sits behind the film.
      const large = sixtyFour(header, 8)
      if (large === undefined) break
      size = large
      headerSize = 16
    } else if (size === 0) {
      size = end - at
    }
    if (size < headerSize || at + size > end) break
    found.push({ type: fromBytes.decode(header.subarray(4, 8)), start: at, size, header: headerSize })
    at += size
  }
  return found
}

/** The top level of the file, which is where `moov` sits. */
async function topLevelBoxes(
  path: string,
  host: Pick<RepairHost, 'readRange'>,
  fileSize: number
): Promise<FileBox[]> {
  return boxesBetween(path, host, 0, fileSize)
}

/**
 * Why a header write wrote nothing.
 *
 * `changed: false` used to be the whole of the answer, and every caller that
 * had to tell somebody what happened had one sentence for five different
 * events — so a file that already carried the exact picture being offered
 * was reported under "there is no room for it beside the header", which is
 * the one outcome that means nothing can ever be done. The one case where
 * everything is fine, reported as the one case that is hopeless.
 *
 * `already-said` covers both of the ways there is nothing to write: the file
 * says it already, and nothing was asked for.
 */
export type NoWriteReason = 'already-said' | 'no-room' | 'not-there' | 'no-header' | 'unreadable'

export interface TagWrite {
  /** False when the file already said all of it. */
  changed: boolean
  /** Which of the "nothing written" answers this is. Absent when something was. */
  why?: NoWriteReason
  /** True when the header went back where it was, leaving the film untouched. */
  inPlace: boolean
  /** For the job log. */
  note: string
  /**
   * How to put the file back the way ffmpeg left it. Absent when nothing was
   * written, so there is nothing to undo.
   *
   * This exists because of what a failed verify cannot otherwise tell you.
   * The header is written, and then the finished file is read back; when the
   * read fails, the last thing to have touched the file is this, and the
   * repair is thrown away on the strength of that coincidence. It is only a
   * coincidence — a file ffmpeg itself could not write correctly fails the
   * same read at the same moment — and the way to tell the two apart is to
   * undo this and ask again. An answer either way is worth having: the file
   * comes back minus a few tags, or the verdict is that ffmpeg's own output
   * was the problem, which is the thing somebody would otherwise spend an
   * evening proving.
   */
  undo?: HeaderUndo
}

/**
 * The two writes that reverse a header write, in the order they must happen.
 *
 * Reversing an append is the forward operation run backwards and it keeps the
 * same guarantee: the old header is made readable again *before* the new one
 * is struck out, so at every instant between the two writes the file has at
 * least one `moov` a reader will accept, and the first one it meets is the
 * one meant for it.
 */
export interface HeaderUndo {
  /** Bytes to put back where they came from. */
  restore: { at: number; bytes: Uint8Array }
  /**
   * A header appended past the end of the film, to be struck out as `free`
   * once the original is readable again.
   *
   * Nothing is truncated. Striking it out needs only the eight bytes already
   * used everywhere else here, where truncating would need a capability the
   * host does not have — and it leaves a well-formed filler box that costs
   * the file the size of one header and no correctness at all.
   */
  strike?: { at: number; size: number }
}

/** Put a header write back, leaving the file as ffmpeg wrote it. */
export async function undoHeaderWrite(
  path: string,
  undo: HeaderUndo,
  host: Pick<RepairHost, 'writeRange'>
): Promise<void> {
  await host.writeRange(path, undo.restore.at, undo.restore.bytes)
  if (undo.strike) await host.writeRange(path, undo.strike.at, freeHeader(undo.strike.size))
}

/** The eight bytes that turn a box of this size into ignored padding. */
function freeHeader(size: number): Uint8Array {
  const bytes = new Uint8Array(8)
  putU32(bytes, 0, size)
  bytes.set(text.encode('free'), 4)
  return bytes
}

/**
 * Put these tags into this MP4.
 *
 * The header is replaced, never the film. Where the new header fits in the
 * space the old one had — plus the `free` padding behind it, which is room
 * as much as the old header's own bytes are — it goes there. Where it does
 * not, it is appended and the old one is marked `free` — which is what mp4v2
 * does, and the order of the two writes is what makes it safe to interrupt:
 * until the old header is struck out the file still reads, with the old tags,
 * and after it the file reads with the new ones. There is no moment at which
 * it reads as neither.
 *
 * Nothing moves either way, so no chunk offset has to be corrected: the
 * sample data stays exactly where every table already says it is.
 */
export async function writeHeader(
  path: string,
  wanted: { tags?: FreeformTags; chapterName?: string },
  host: Pick<RepairHost, 'stat' | 'readRange' | 'writeRange'>
): Promise<TagWrite> {
  return putHeader(path, wanted, host, {})
}

/**
 * Just the picture, and never past the end of the film.
 *
 * Appending is correct for a tag that has to be written and wrong for a
 * picture, because an appended header is a header behind the film — which is
 * the exact fault `check.mp4-faststart` calls a blocker and proposes a full
 * rewrite of six gigabytes to fix. A poster is not worth that, and it is not
 * worth a file that stops direct playing on the far end either. So where the
 * picture does not fit in the room already beside the header, it is not
 * written, and this says so.
 *
 * Which is less of a refusal than it sounds: the room beside the header is
 * usually the two to twelve megabytes of `free` that `+faststart` left there,
 * and a poster is a hundred-odd kilobytes.
 */
export async function writeArtwork(
  path: string,
  artwork: Artwork,
  host: Pick<RepairHost, 'stat' | 'readRange' | 'writeRange'>
): Promise<TagWrite> {
  return putHeader(path, { tags: { artwork } }, host, { neverAppend: true })
}

/**
 * The one implementation both of those are.
 *
 * `neverAppend` is the whole of the difference, and it is not a public
 * choice: a caller writing tags wants the append, and a caller writing a
 * picture must not have it.
 */
async function putHeader(
  path: string,
  wanted: { tags?: FreeformTags; chapterName?: string },
  host: Pick<RepairHost, 'stat' | 'readRange' | 'writeRange'>,
  options: { neverAppend?: boolean }
): Promise<TagWrite> {
  const tags = wanted.tags ?? {}
  const nothing: TagWrite = {
    changed: false,
    why: 'already-said',
    inPlace: true,
    note: 'The file already said all of it.'
  }
  if (encodeTags(tags).length === 0 && wanted.chapterName === undefined) return nothing

  const stat = await host.stat(path)
  if (!stat) return { changed: false, why: 'not-there', inPlace: true, note: 'The file is not there.' }

  const boxes = await topLevelBoxes(path, host, stat.sizeBytes)
  const moovBox = boxes.find((one) => one.type === 'moov')
  if (!moovBox) {
    return { changed: false, why: 'no-header', inPlace: true, note: 'This file has no MP4 header to write into.' }
  }

  const moov = await host.readRange(path, moovBox.start, moovBox.size)
  if (moov.length !== moovBox.size) {
    return { changed: false, why: 'unreadable', inPlace: true, note: 'The MP4 header could not be read in full.' }
  }

  /*
   * Both jobs on one header, because both are a rewrite of `moov` and doing
   * them separately would write the file twice to no purpose. Either can
   * decline — a header that already says it needs no writing — and the other
   * still goes ahead.
   */
  let rebuilt = moovWithTags(moov, tags)
  if (wanted.chapterName !== undefined) {
    rebuilt = moovWithChapterName(rebuilt ?? moov, wanted.chapterName) ?? rebuilt
  }
  if (!rebuilt) return nothing

  /*
   * The box sitting immediately behind the header, where it is a `free` one.
   *
   * `free` is padding every reader is required to skip, so the header may
   * take as much of it as it needs and strike the remainder out again at its
   * new end. It is not a rare case: ten of the eighteen films this app wrote
   * most recently carry two to twelve megabytes of it directly behind `moov`,
   * which is what `+faststart` leaves when it moves a header it has already
   * written to the front of the file. A poster drops straight into that, and
   * without this the header would be appended past the end of the film with
   * nine megabytes of nothing sitting right behind it.
   *
   * Only the box immediately behind is taken. A second `free` after it would
   * be more room again, but the first one is already the whole of what makes
   * this cheap, and every byte of room is a byte more to put back on an undo.
   *
   * Three things disqualify a box that is otherwise `free`, and the film is
   * what each of them protects:
   *
   * - **Nothing follows it in the walk.** A box whose declared size is zero
   *   means "to the end of the file", and that is what the walk hands back
   *   for one — a span that swallows `mdat` and every byte of the film with
   *   it. Taking that as room would write the header, and the filler behind
   *   the header, straight into the sample data, and the undo could not put
   *   it back. A size-zero box is always the last the walk produces, so
   *   requiring a box behind it declines exactly that case and leaves both
   *   shapes a real file has — `moov, free, mdat` and `moov, free, free,
   *   mdat` — absorbing as they are.
   * - **A sixty-four-bit size header.** The undo puts the box back with the
   *   eight-byte header used everywhere else here, which would span the same
   *   range but differ in its first sixteen bytes from what was there.
   *   ffmpeg never writes one, so declining costs nothing and the undo is
   *   byte-for-byte rather than merely equivalent.
   * - **A combined span past four gigabytes**, which that eight-byte header
   *   has no way to say.
   */
  const at = boxes.indexOf(moovBox)
  const behind = boxes[at + 1]
  const absorbed =
    behind?.type === 'free' &&
    behind.header === 8 &&
    boxes[at + 2] !== undefined &&
    moovBox.size + behind.size <= 0xffffffff
      ? behind.size
      : 0

  const spare = moovBox.size + absorbed - rebuilt.length
  // A gap of one to seven bytes cannot be filled: the smallest box there is
  // has an eight-byte header. Appending is correct in that case and costs the
  // same as everywhere else, so it is not worth a cleverer answer.
  if (spare === 0 || spare >= 8) {
    await host.writeRange(path, moovBox.start, rebuilt)
    if (spare >= 8) await host.writeRange(path, moovBox.start + rebuilt.length, freeHeader(spare))
    return {
      changed: true,
      inPlace: true,
      note: absorbed > 0
        ? 'Wrote the tags into the header where it already was, growing it into the padding behind it.'
        : 'Wrote the tags into the header where it already was.',
      /*
       * The whole of the combined span, which is the old header and — where a
       * `free` box behind it was taken into the room — the eight bytes that
       * said how long that box was. They go back whether or not the new header
       * reached them: the filler struck out at its new end covers where that
       * box began either way, so without putting them back the file would have
       * a hole where its own header used to be and the walk would run off the
       * end of the chain there.
       *
       * What the `free` box held past those eight bytes is not put back and
       * does not need to be: it is padding, it was padding before, and
       * carrying twelve megabytes of it around to restore it byte for byte
       * would cost more than the write it is undoing.
       */
      undo: {
        restore: {
          at: moovBox.start,
          bytes: absorbed > 0 ? join([moov, freeHeader(absorbed)]) : moov
        }
      }
    }
  }

  if (options.neverAppend) {
    return {
      changed: false,
      why: 'no-room',
      inPlace: true,
      note: 'There is no room beside the header for the picture, and the only way to make room would move the header behind the film — which is the fault this app exists to fix. The picture was not written.'
    }
  }

  // Appended first. Two headers are in the file for as long as this takes,
  // and a reader takes the first one it finds — which is still the old one,
  // so the file reads correctly throughout.
  await host.writeRange(path, stat.sizeBytes, rebuilt)
  await host.writeRange(path, moovBox.start, freeHeader(moovBox.size))
  return {
    changed: true,
    inPlace: false,
    note: 'The header had to grow, so it was written to the end of the file and the old one struck out. The film itself was not touched.',
    // Only the eight bytes that were struck out: everything behind them is
    // the original header, untouched, and still says what it always said.
    undo: {
      restore: { at: moovBox.start, bytes: moov.slice(0, 8) },
      strike: { at: stat.sizeBytes, size: rebuilt.length }
    }
  }
}

/** Just the tags, for a caller that has nothing to say about chapters. */
export async function writeFreeformTags(
  path: string,
  tags: FreeformTags,
  host: Pick<RepairHost, 'stat' | 'readRange' | 'writeRange'>
): Promise<TagWrite> {
  return writeHeader(path, { tags }, host)
}

/**
 * The three tags this file already carries, for showing what is there.
 *
 * `udta` is read, never the whole header. Every scan of the library runs this
 * on every MP4 it finds, and a two-hour film's `moov` is mostly sample
 * tables: real ones run past a hundred megabytes, which is a refusal from the
 * other side of the bridge and was a file the editor showed as untagged.
 * Walking `moov`'s children costs one sixteen-byte read each instead.
 */
export async function readFreeformTags(
  path: string,
  host: Pick<RepairHost, 'stat' | 'readRange'>
): Promise<FreeformTags> {
  const udta = await readUdta(path, host)
  return udta ? readTagsFromUdta(udta) : {}
}

/**
 * The picture a file carries, found the way `readFreeformTags` finds tags.
 *
 * For the two callers that do not have the header in hand: the sibling scan,
 * which walks a season folder over a share looking for a file that already
 * has a poster, and the panes that show what one file carries. Both pay per
 * byte, so this reads `udta` and nothing else. A file with no `moov`, no
 * `udta`, or a `covr` that does not hold up reads as having no picture.
 */
export async function readArtwork(
  path: string,
  host: Pick<RepairHost, 'stat' | 'readRange'>
): Promise<Artwork | undefined> {
  const udta = await readUdta(path, host)
  return udta ? readTagsFromUdta(udta).artwork : undefined
}

/** The `udta` box out of a file by range reads, for the reason `readFreeformTags` gives. */
async function readUdta(
  path: string,
  host: Pick<RepairHost, 'stat' | 'readRange'>
): Promise<Uint8Array | undefined> {
  const stat = await host.stat(path)
  if (!stat) return undefined
  const boxes = await topLevelBoxes(path, host, stat.sizeBytes)
  const moovBox = boxes.find((one) => one.type === 'moov')
  if (!moovBox) return undefined
  const children = await boxesBetween(path, host, moovBox.start + moovBox.header, moovBox.start + moovBox.size)
  const udtaBox = children.find((one) => one.type === 'udta')
  if (!udtaBox) return undefined
  const udta = await host.readRange(path, udtaBox.start, udtaBox.size)
  return udta.length === udtaBox.size ? udta : undefined
}

/* ------------------------------------------------------------------ *
 * Meeting the rest of the app, which speaks in flat tag records
 * ------------------------------------------------------------------ */

/**
 * The keys these three are known by everywhere else.
 *
 * Two of them are Apple's own atom names, because that is what ffprobe calls
 * them when it reports them and a value read under one name and written under
 * another is a value that looks ignored. The rest are this app's own words:
 * they all live in one property list, and a text box showing XML is not a
 * field anybody can edit.
 */
export const SERIES_DESCRIPTION_KEY = 'sdes'
export const RATING_KEY = 'iTunEXTC'
export const CAST_KEY = 'cast'
export const DIRECTOR_KEY = 'director'
export const PRODUCERS_KEY = 'producers'
export const SCREENWRITERS_KEY = 'screenwriters'
export const STUDIO_KEY = 'studio'

/**
 * Five of these are one atom.
 *
 * Cast, directors, producers, screenwriters and studio all live in the single
 * `iTunMOVI` property list, which is why they are written together and why
 * writing one of them means reading the other four first. They are separate
 * fields here because a person editing a file wants five boxes, not a box
 * containing XML.
 */
export const FREEFORM_TAG_KEYS: readonly string[] = [
  SERIES_DESCRIPTION_KEY,
  RATING_KEY,
  CAST_KEY,
  DIRECTOR_KEY,
  PRODUCERS_KEY,
  SCREENWRITERS_KEY,
  STUDIO_KEY
]

/** Whether this tag is one only this module can write. */
export function isFreeformTag(key: string): boolean {
  return FREEFORM_TAG_KEYS.includes(key)
}

/** The ones ffmpeg and mp4tags can write, and the ones only this can. */
export function splitFreeformTags(tags: Record<string, string>): {
  plain: Record<string, string>
  freeform: Record<string, string>
} {
  const plain: Record<string, string> = {}
  const freeform: Record<string, string> = {}
  for (const [key, value] of Object.entries(tags)) {
    if (isFreeformTag(key)) freeform[key] = value
    else plain[key] = value
  }
  return { plain, freeform }
}

/** A comma-separated list of people, as the fields hold them. */
export function peopleFromText(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined
  return value
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '')
}

/** And back, which is the form every one of these fields is edited in. */
export function peopleToText(names: readonly string[] | undefined): string {
  return (names ?? []).join(', ')
}

/** A flat record as this module's fields. */
export function tagsFromRecord(record: Record<string, string>): FreeformTags {
  const tags: FreeformTags = {}
  if (record[SERIES_DESCRIPTION_KEY] !== undefined) tags.seriesDescription = record[SERIES_DESCRIPTION_KEY]
  if (record[RATING_KEY] !== undefined) tags.rating = record[RATING_KEY]

  const people: MovieInfo = {}
  let any = false
  const put = (key: string, set: (names: string[]) => void): void => {
    const names = peopleFromText(record[key])
    if (names === undefined) return
    any = true
    set(names)
  }
  put(CAST_KEY, (names) => (people.cast = names))
  put(DIRECTOR_KEY, (names) => (people.directors = names))
  put(PRODUCERS_KEY, (names) => (people.producers = names))
  put(SCREENWRITERS_KEY, (names) => (people.screenwriters = names))
  if (record[STUDIO_KEY] !== undefined) {
    any = true
    people.studio = record[STUDIO_KEY]
  }
  if (any) tags.people = people

  return tags
}

/**
 * What this file says, in the flat form the rest of the app reads.
 *
 * Merged into what ffprobe reported, for two reasons that pull the same way:
 * ffprobe does not report `sdes` at all, and it reports the cast as the
 * property list rather than as a list of people. Without this the editor
 * would show both fields empty on a file that has them, and every repair
 * would then decide they needed writing again.
 */
export async function freeformTagsForFile(
  path: string,
  host: Pick<RepairHost, 'stat' | 'readRange'>
): Promise<Record<string, string>> {
  const found = await readFreeformTags(path, host)
  const record: Record<string, string> = {}
  if (found.seriesDescription) record[SERIES_DESCRIPTION_KEY] = found.seriesDescription
  if (found.rating) record[RATING_KEY] = found.rating
  const people = found.people
  if (people?.cast?.length) record[CAST_KEY] = peopleToText(people.cast)
  if (people?.directors?.length) record[DIRECTOR_KEY] = peopleToText(people.directors)
  if (people?.producers?.length) record[PRODUCERS_KEY] = peopleToText(people.producers)
  if (people?.screenwriters?.length) record[SCREENWRITERS_KEY] = peopleToText(people.screenwriters)
  if (people?.studio) record[STUDIO_KEY] = people.studio
  return record
}

/** Write the freeform part of a tag record, and say what happened. */
export async function writeFreeformRecord(
  path: string,
  record: Record<string, string>,
  host: Pick<RepairHost, 'stat' | 'readRange' | 'writeRange'>
): Promise<TagWrite | undefined> {
  const tags = tagsFromRecord(record)
  if (encodeTags(tags).length === 0) return undefined
  return writeFreeformTags(path, tags, host)
}
