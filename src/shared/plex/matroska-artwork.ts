/**
 * The picture a Matroska file carries, read the way `readArtwork` reads an
 * MP4's: by range reads, never by reading the film.
 *
 * `readArtwork` walks `moov` for a `covr` atom, which is the only place an
 * MP4 keeps a poster. An MKV has no `moov` and no `covr`: it keeps pictures
 * as *attachments*, alongside the subtitle fonts, in an `Attachments` element
 * that by convention holds a file literally named `cover.jpg`. The two
 * containers agree on nothing here except that the answer is near the front
 * of the file, so this is a second reader rather than a branch inside the
 * first.
 *
 * It is written against the same constraint. The panes call this on a file
 * that may be on the other side of an SMB share, and a reader that fetched
 * the whole `Attachments` element to find a poster would also fetch every
 * embedded font — which on a subtitled release is tens of megabytes, for a
 * thumbnail. So the walk reads twelve bytes per element header, follows the
 * file's own seek index straight to the attachments when there is one, and
 * reads exactly the bytes of the one attachment it decided it wanted.
 *
 * Nothing here writes. Giving an MKV a poster means rewriting the file
 * through ffmpeg, which is a repair, not a read — and the metadata screen
 * already refuses to offer it for anything but an MP4.
 */

import type { RepairHost } from '../host.js'
import { sniffArtwork, type Artwork } from './itunes-atoms.js'

/** The four bytes every Matroska and WebM file begins with. */
const EBML_MAGIC = [0x1a, 0x45, 0xdf, 0xa3] as const

const ID_SEGMENT = 0x18538067
const ID_SEEK_HEAD = 0x114d9b74
const ID_SEEK = 0x4dbb
const ID_SEEK_ID = 0x53ab
const ID_SEEK_POSITION = 0x53ac
const ID_ATTACHMENTS = 0x1941a469
const ID_ATTACHED_FILE = 0x61a7
const ID_FILE_NAME = 0x466e
const ID_FILE_MIME_TYPE = 0x4660
const ID_FILE_DATA = 0x465c
/**
 * Where the walk gives up going forwards.
 *
 * Clusters are the film. They are top-level children of the segment like
 * everything else, and there are thousands of them, so a walk that stepped
 * into them would be a walk through the whole file one header at a time.
 * Attachments are written ahead of the clusters by every muxer in ordinary
 * use; a file that puts them behind instead will have said so in its seek
 * head, which is read first and does not care about this at all.
 */
const ID_CLUSTER = 0x1f43b675

/**
 * Enough to stop a malformed file turning a click on a row into an unbounded
 * sequence of reads. No real file comes close to any of them.
 */
const MAX_TOP_LEVEL = 64
const MAX_ATTACHMENTS = 64
const MAX_FIELDS = 32
/** A poster this big is not a poster. Fonts are what this is keeping out. */
const MAX_PICTURE_BYTES = 32 * 1024 * 1024

/** An element's header: twelve bytes covers a 4-byte id and an 8-byte size. */
const HEADER_BYTES = 12

interface Element {
  id: number
  /** Offset of the element's *data*, from the start of the file. */
  dataStart: number
  /** Undefined for an element written with an unknown size. */
  dataSize: number | undefined
}

/**
 * How many bytes this variable-width integer occupies, by its leading zeros.
 *
 * EBML writes both ids and sizes this way: the first set bit marks the
 * width, so `1xxxxxxx` is one byte and `0001xxxx` is four. A first byte of
 * zero names a width past eight and is not valid in either position.
 */
function widthOf(first: number): number {
  for (let index = 0; index < 8; index += 1) {
    if (first & (0x80 >> index)) return index + 1
  }
  return 0
}

/**
 * An element id, with its marker bits kept.
 *
 * Unlike a size, an id *is* its bytes — `1A 45 DF A3` is the number every
 * specification and every other implementation calls it, so stripping the
 * width marker would produce a number matching nothing.
 */
function readId(bytes: Uint8Array, at: number): { value: number; width: number } | undefined {
  if (at >= bytes.length) return undefined
  const width = widthOf(bytes[at]!)
  if (width < 1 || width > 4 || at + width > bytes.length) return undefined
  let value = 0
  for (let index = 0; index < width; index += 1) value = value * 256 + bytes[at + index]!
  return { value, width }
}

/**
 * An element's data length, with its marker bit stripped.
 *
 * All value bits set means "unknown", which a live-muxed segment uses for
 * itself: the walk handles it by running to the end of the file instead.
 */
function readSize(bytes: Uint8Array, at: number): { value: number | undefined; width: number } | undefined {
  if (at >= bytes.length) return undefined
  const width = widthOf(bytes[at]!)
  if (width < 1 || width > 8 || at + width > bytes.length) return undefined
  let value = bytes[at]! & (0xff >> width)
  let unknown = value === (0xff >> width)
  for (let index = 1; index < width; index += 1) {
    const byte = bytes[at + index]!
    if (byte !== 0xff) unknown = false
    value = value * 256 + byte
  }
  // Past 2^53 the arithmetic above stops being exact, and no element in a
  // real file is anywhere near it.
  if (!unknown && !Number.isSafeInteger(value)) return undefined
  return { value: unknown ? undefined : value, width }
}

/** A big-endian unsigned integer of whatever width the element was given. */
function uint(bytes: Uint8Array): number {
  let value = 0
  for (const byte of bytes) value = value * 256 + byte
  return value
}

/** The element beginning at `at`, by one twelve-byte read. */
async function elementAt(
  path: string,
  host: Pick<RepairHost, 'readRange'>,
  at: number
): Promise<Element | undefined> {
  const header = await host.readRange(path, at, HEADER_BYTES)
  const id = readId(header, 0)
  if (!id) return undefined
  const size = readSize(header, id.width)
  if (!size) return undefined
  return { id: id.value, dataStart: at + id.width + size.width, dataSize: size.value }
}

/**
 * The children of one element, found by stepping header to header.
 *
 * `stopAt` is how the top-level walk avoids the film: it names an id that
 * means "everything after this is not what you are looking for".
 */
async function childrenOf(
  path: string,
  host: Pick<RepairHost, 'readRange'>,
  start: number,
  end: number,
  limit: number,
  stopAt?: number
): Promise<Element[]> {
  const found: Element[] = []
  let at = start
  while (at < end && found.length < limit) {
    const element = await elementAt(path, host, at)
    if (!element) break
    if (stopAt !== undefined && element.id === stopAt) break
    found.push(element)
    // An unknown-size child cannot be stepped over, so the walk ends with it.
    if (element.dataSize === undefined) break
    const next = element.dataStart + element.dataSize
    if (next <= at || next > end) break
    at = next
  }
  return found
}

/**
 * Where the file says its attachments are, if it says.
 *
 * A seek head is a handful of entries at the very front naming the byte
 * offset of each major element, and it is the difference between one read
 * and a walk. Positions in it are relative to the start of the segment's
 * data, not to the start of the file.
 */
async function attachmentsFromSeekHead(
  path: string,
  host: Pick<RepairHost, 'readRange'>,
  seekHead: Element,
  segmentDataStart: number,
  fileSize: number
): Promise<number | undefined> {
  if (seekHead.dataSize === undefined) return undefined
  const entries = await childrenOf(
    path,
    host,
    seekHead.dataStart,
    seekHead.dataStart + seekHead.dataSize,
    MAX_TOP_LEVEL
  )
  for (const entry of entries) {
    if (entry.id !== ID_SEEK || entry.dataSize === undefined) continue
    const fields = await childrenOf(path, host, entry.dataStart, entry.dataStart + entry.dataSize, MAX_FIELDS)
    let wanted = false
    let position: number | undefined
    for (const field of fields) {
      if (field.dataSize === undefined || field.dataSize > 8) continue
      const value = await host.readRange(path, field.dataStart, field.dataSize)
      if (field.id === ID_SEEK_ID) wanted = uint(value) === ID_ATTACHMENTS
      else if (field.id === ID_SEEK_POSITION) position = uint(value)
    }
    if (!wanted || position === undefined) continue
    const at = segmentDataStart + position
    if (at < segmentDataStart || at >= fileSize) continue
    // The index is a claim, not a guarantee: a file cut or remuxed by
    // something careless can name an offset holding something else
    // entirely, so what is there is checked before it is believed.
    const element = await elementAt(path, host, at)
    if (element?.id === ID_ATTACHMENTS) return at
  }
  return undefined
}

/** Which attachment is the poster, out of everything the file carries. */
interface Candidate {
  name: string
  mime: string
  dataStart: number
  dataSize: number
}

/**
 * How much this attachment looks like the file's cover, higher being better.
 *
 * `cover.jpg` is the name Matroska's own specification gives the picture a
 * player should show, and mkvtoolnix, Plex and ffmpeg all write and read it.
 * The rest of the ladder is for files assembled by something that had its
 * own idea: a landscape or thumbnail variant of the same convention, then
 * any image at all, then nothing. Fonts — the reason an attachments element
 * is ever large — score nothing and are never read.
 */
function posterRank(candidate: Candidate): number {
  const name = candidate.name.toLowerCase()
  const mime = candidate.mime.toLowerCase()
  const isImage = mime.startsWith('image/') || /\.(jpe?g|png)$/.test(name)
  if (!isImage) return 0
  if (name === 'cover.jpg' || name === 'cover.jpeg' || name === 'cover.png') return 3
  if (name.startsWith('cover') || name.startsWith('small_cover') || name.startsWith('poster')) return 2
  return 1
}

/**
 * The picture a Matroska file carries, or nothing.
 *
 * Nothing is the ordinary answer and never an error: a file with no
 * attachments, one carrying only fonts, a share that went away and a
 * `FileData` that is not an image all read the same way — this file has no
 * picture to show.
 */
export async function readMatroskaArtwork(
  path: string,
  host: Pick<RepairHost, 'stat' | 'readRange'>
): Promise<Artwork | undefined> {
  const stat = await host.stat(path)
  if (!stat || stat.isDirectory || stat.sizeBytes < HEADER_BYTES) return undefined
  const fileSize = stat.sizeBytes

  const magic = await host.readRange(path, 0, EBML_MAGIC.length)
  if (magic.length < EBML_MAGIC.length) return undefined
  if (!EBML_MAGIC.every((byte, index) => magic[index] === byte)) return undefined

  // The EBML header, then the segment beside it. Both are top-level.
  const top = await childrenOf(path, host, 0, fileSize, MAX_TOP_LEVEL)
  const segment = top.find((one) => one.id === ID_SEGMENT)
  if (!segment) return undefined
  const segmentEnd =
    segment.dataSize === undefined ? fileSize : Math.min(fileSize, segment.dataStart + segment.dataSize)

  // The seek index first, so a file that has one costs a handful of reads
  // however far in its attachments sit.
  const children = await childrenOf(path, host, segment.dataStart, segmentEnd, MAX_TOP_LEVEL, ID_CLUSTER)
  let attachmentsAt: number | undefined
  for (const child of children) {
    if (child.id !== ID_SEEK_HEAD) continue
    attachmentsAt = await attachmentsFromSeekHead(path, host, child, segment.dataStart, fileSize)
    if (attachmentsAt !== undefined) break
  }
  // No index, or an index that does not mention attachments: the walk
  // already has every top-level element ahead of the film.
  const attachments =
    attachmentsAt === undefined
      ? children.find((one) => one.id === ID_ATTACHMENTS)
      : await elementAt(path, host, attachmentsAt)
  if (!attachments || attachments.id !== ID_ATTACHMENTS || attachments.dataSize === undefined) return undefined

  const files = await childrenOf(
    path,
    host,
    attachments.dataStart,
    Math.min(fileSize, attachments.dataStart + attachments.dataSize),
    MAX_ATTACHMENTS
  )

  let best: { rank: number; candidate: Candidate } | undefined
  for (const file of files) {
    if (file.id !== ID_ATTACHED_FILE || file.dataSize === undefined) continue
    const fields = await childrenOf(path, host, file.dataStart, file.dataStart + file.dataSize, MAX_FIELDS)
    let name = ''
    let mime = ''
    let data: Element | undefined
    for (const field of fields) {
      if (field.dataSize === undefined) continue
      if (field.id === ID_FILE_DATA) {
        data = field
        continue
      }
      // Names and mime types are short. A field claiming otherwise is
      // malformed, and reading it would be reading the film.
      if (field.dataSize > 1024) continue
      if (field.id === ID_FILE_NAME) name = new TextDecoder().decode(await host.readRange(path, field.dataStart, field.dataSize))
      else if (field.id === ID_FILE_MIME_TYPE) mime = new TextDecoder().decode(await host.readRange(path, field.dataStart, field.dataSize))
    }
    if (!data || data.dataSize === undefined || data.dataSize === 0 || data.dataSize > MAX_PICTURE_BYTES) continue
    const candidate: Candidate = { name, mime, dataStart: data.dataStart, dataSize: data.dataSize }
    const rank = posterRank(candidate)
    if (rank > 0 && (!best || rank > best.rank)) best = { rank, candidate }
  }
  if (!best) return undefined

  const bytes = await host.readRange(path, best.candidate.dataStart, best.candidate.dataSize)
  if (bytes.length !== best.candidate.dataSize) return undefined
  // The name and the mime type are both hearsay; the bytes decide.
  return sniffArtwork(bytes)
}
