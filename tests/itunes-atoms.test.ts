/**
 * The three tags that have to be written by hand.
 *
 * Every one of these runs against a real MP4 made by ffmpeg and reads the
 * result back with ffprobe, because the whole module is a claim about a byte
 * layout and nothing but the real decoder can judge one. A test that only
 * checked this module against itself would pass just as happily with the
 * boxes in the wrong order.
 *
 * ffprobe reads `iTunEXTC` and `iTunMOVI`, so those come back through the
 * ordinary tag path. It does not read `sdes` at all — which is the reason
 * this module reads the header itself rather than asking ffprobe what the
 * file says.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RepairHost } from '@shared/host.js'
import { localHost } from './node-host.js'
import {
  boxesIn,
  type Artwork,
  moviePlist,
  movieFromPlist,
  encodeTags,
  moovWithTags,
  readFreeformTags,
  readTagsFromMoov,
  readTagsFromUdta,
  sniffArtwork,
  undoHeaderWrite,
  writeArtwork,
  writeFreeformTags,
  writeHeader
} from '@shared/plex/itunes-atoms.js'

const run = promisify(execFile)

/**
 * ffmpeg, where this machine keeps it.
 *
 * The tests that write real files need a real ffmpeg, and the runner that
 * typechecks and runs the suite has none. They skip there rather than fail:
 * a missing tool is not a broken module, and a check job that cannot be
 * green is a check job nobody reads.
 */
function which(binary: string): string | undefined {
  for (const dir of [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin']) {
    if (dir && existsSync(join(dir, binary))) return join(dir, binary)
  }
  return undefined
}

const FFMPEG = which('ffmpeg')
const FFPROBE = which('ffprobe')
const hasFfmpeg = Boolean(FFMPEG && FFPROBE)

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-atoms-'))
})

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

/** A real, small MP4, with its header at the front like everything this app writes. */
async function film(name = 'film.m4v', extra: string[] = []): Promise<string> {
  const path = join(dir, name)
  await run(FFMPEG!, [
    '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=duration=1:size=64x48:rate=5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-c:v', 'libx264', '-c:a', 'aac', '-shortest',
    '-movflags', '+faststart',
    ...extra,
    '-f', 'mp4', '-y', path
  ])
  return path
}

/** What ffprobe says the file's tags are. */
async function probeTags(path: string): Promise<Record<string, string>> {
  const { stdout } = await run(FFPROBE!, ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', path])
  return (JSON.parse(stdout).format?.tags ?? {}) as Record<string, string>
}

/** That the film still decodes, which is the only thing that matters. */
async function stillPlays(path: string): Promise<boolean> {
  try {
    await run(FFMPEG!, ['-v', 'error', '-i', path, '-f', 'null', '-'])
    return true
  } catch {
    return false
  }
}

describe('the people, which Apple keeps in one property list', () => {
  it('goes out and comes back as the same names', () => {
    const names = ['Jane Doe', 'John Roe']
    expect(movieFromPlist(moviePlist({ cast: names })).cast).toEqual(names)
  })

  it('does not let a name break the document it is written into', () => {
    // A perfectly ordinary credit — "Alice & Bob <as themselves>" — is three
    // characters XML treats as markup. Unescaped, the plist stops parsing
    // there and the rest of the cast is lost.
    const names = ['Alice & Bob', 'X <Y> Z']
    const plist = moviePlist({ cast: names })
    expect(plist).not.toContain('& B')
    expect(movieFromPlist(plist).cast).toEqual(names)
  })

  it('drops the blanks rather than writing empty people', () => {
    expect(movieFromPlist(moviePlist({ cast: ['Jane', '  ', ''] })).cast).toEqual(['Jane'])
  })

  /*
   * The five fields are one atom, and the way to go wrong here is to write
   * the cast and lose the directors. Each list has to come back as its own.
   */
  it('keeps each kind of credit apart from the others', () => {
    const people = {
      cast: ['Al Pacino', 'Robert De Niro'],
      directors: ['Michael Mann'],
      producers: ['Art Linson'],
      screenwriters: ['Michael Mann'],
      studio: 'Warner Bros.'
    }
    expect(movieFromPlist(moviePlist(people))).toEqual(people)
  })

  it('writes the keys Subler already reads, in its own order', () => {
    const plist = moviePlist({ cast: ['A'], directors: ['B'], producers: ['C'], screenwriters: ['D'], studio: 'E' })
    expect(plist.indexOf('<key>cast</key>')).toBeLessThan(plist.indexOf('<key>directors</key>'))
    expect(plist.indexOf('<key>directors</key>')).toBeLessThan(plist.indexOf('<key>producers</key>'))
    expect(plist.indexOf('<key>producers</key>')).toBeLessThan(plist.indexOf('<key>screenwriters</key>'))
    expect(plist.indexOf('<key>screenwriters</key>')).toBeLessThan(plist.indexOf('<key>studio</key>'))
  })

  it('says nothing about a list that was not given', () => {
    expect(movieFromPlist(moviePlist({ cast: ['A'] })).directors).toBeUndefined()
  })
})

describe('what gets written', () => {
  it("writes the rating as a freeform atom under Apple's own vendor", () => {
    const [entry] = encodeTags({ rating: 'us-tv|TV-MA|600|' })
    const text = new TextDecoder().decode(entry.bytes)
    expect(entry.type).toBe('iTunEXTC')
    expect(text).toContain('----')
    expect(text).toContain('com.apple.iTunes')
    expect(text).toContain('us-tv|TV-MA|600|')
  })

  it('writes the series description as a plain atom, which is where it lives', () => {
    const [entry] = encodeTags({ seriesDescription: 'A family at Mass.' })
    expect(entry.freeform).toBe(false)
    expect(new TextDecoder().decode(entry.bytes.subarray(4, 8))).toBe('sdes')
  })
})

describe.skipIf(!hasFfmpeg)('writing into a real file', () => {
  it('puts all three where a player and this app can read them back', async () => {
    const path = await film()
    const written = await writeFreeformTags(
      path,
      {
        seriesDescription: 'A family at Mass.',
        rating: 'us-tv|TV-MA|600|',
        people: { cast: ['Jane Doe', 'John Roe'], directors: ['Ida Lupino'], studio: 'A Studio' }
      },
      localHost()
    )
    expect(written.changed).toBe(true)

    const tags = await probeTags(path)
    expect(tags.iTunEXTC).toBe('us-tv|TV-MA|600|')
    expect(tags.iTunMOVI).toContain('Jane Doe')

    // `sdes` is the one ffprobe does not report, so it is read back the way
    // the app reads it: out of the header itself.
    const ours = await readFreeformTags(path, localHost())
    expect(ours.seriesDescription).toBe('A family at Mass.')
    expect(ours.rating).toBe('us-tv|TV-MA|600|')
    expect(ours.people?.cast).toEqual(['Jane Doe', 'John Roe'])
    expect(ours.people?.directors).toEqual(['Ida Lupino'])
    expect(ours.people?.studio).toBe('A Studio')

    expect(await stillPlays(path)).toBe(true)
  })

  /*
   * The point of the whole design. A header that has to grow is appended and
   * the old one struck out, so not one byte of the film moves and every chunk
   * offset in the tables stays true.
   */
  it('does not move the film to make room for the header', async () => {
    const path = await film()
    const before = await stat(path)
    const sample = await localHost().readRange(path, 0, 32)

    const written = await writeFreeformTags(path, { rating: 'us-tv|TV-14|500|' }, localHost())
    expect(written.changed).toBe(true)
    expect(written.inPlace).toBe(false)

    const after = await stat(path)
    expect(after.size).toBeGreaterThan(before.size)
    // The front of the file — `ftyp`, and where `mdat` begins — is untouched.
    expect(await localHost().readRange(path, 0, 32)).toEqual(sample)
    expect(await stillPlays(path)).toBe(true)
  })

  it('leaves everything else the file said exactly as it was', async () => {
    const path = await film('tagged.m4v', ['-metadata', 'title=Heat', '-metadata', 'genre=Crime'])
    await writeFreeformTags(path, { rating: 'mpaa|R|400|' }, localHost())

    const tags = await probeTags(path)
    expect(tags.title).toBe('Heat')
    expect(tags.genre).toBe('Crime')
    expect(tags.iTunEXTC).toBe('mpaa|R|400|')
  })

  /*
   * Without this every repair of an already-tagged file would decide the tags
   * were missing and write the header again — and since ffprobe cannot see
   * `sdes`, nothing above this module could tell that it already matched.
   */
  it('does not write a file that already says all of it', async () => {
    const path = await film()
    const tags = { seriesDescription: 'The same words.', rating: 'us-tv|TV-MA|600|' }
    expect((await writeFreeformTags(path, tags, localHost())).changed).toBe(true)

    const size = (await stat(path)).size
    const again = await writeFreeformTags(path, tags, localHost())
    expect(again.changed).toBe(false)
    expect((await stat(path)).size).toBe(size)
  })

  it('writes a changed value over the old one rather than beside it', async () => {
    const path = await film()
    await writeFreeformTags(path, { rating: 'us-tv|TV-MA|600|' }, localHost())
    await writeFreeformTags(path, { rating: 'us-tv|TV-PG|200|' }, localHost())

    const ours = await readFreeformTags(path, localHost())
    expect(ours.rating).toBe('us-tv|TV-PG|200|')
    const tags = await probeTags(path)
    expect(tags.iTunEXTC).toBe('us-tv|TV-PG|200|')
    expect(await stillPlays(path)).toBe(true)
  })

  it('says so, and changes nothing, when the file is not an MP4', async () => {
    const path = join(dir, 'notes.txt')
    await writeFile(path, 'this is not a film')
    const written = await writeFreeformTags(path, { rating: 'mpaa|R|400|' }, localHost())
    expect(written.changed).toBe(false)
    expect(written.note).toContain('no MP4 header')
  })

  it('finds nothing in a file that was never tagged, rather than failing', async () => {
    expect(await readFreeformTags(await film(), localHost())).toEqual({})
  })
})

describe('reading a header', () => {
  it('stops at a box that claims to run past the end rather than reading on', () => {
    // A size of 4 GB in an 80-byte header. The walk has to refuse it: trusting
    // it would index past the buffer on every later read.
    const bytes = new Uint8Array(80)
    bytes.set([0xff, 0xff, 0xff, 0xff], 0)
    bytes.set(new TextEncoder().encode('udta'), 4)
    expect(boxesIn(bytes, 0, bytes.length)).toEqual([])
  })

  it('finds nothing in a header with no tag block', () => {
    const moov = new Uint8Array(16)
    new DataView(moov.buffer).setUint32(0, 16)
    moov.set(new TextEncoder().encode('moov'), 4)
    new DataView(moov.buffer).setUint32(8, 8)
    moov.set(new TextEncoder().encode('mvhd'), 12)
    expect(readTagsFromMoov(moov)).toEqual({})
    // And asks for nothing when nothing was asked of it.
    expect(moovWithTags(moov, {})).toBeUndefined()
  })
})

/**
 * The one track ffmpeg will not name.
 *
 * Chapters are written out of the container's chapter list rather than mapped
 * as a stream, so there is no `-metadata:s:` to hang a name on and the track
 * comes out called `SubtitleHandler` — which is both wrong and the name a
 * real subtitle track carries.
 */
describe.skipIf(!hasFfmpeg)('naming the chapter track', () => {
  /** A film with two chapters in it. */
  async function chaptered(): Promise<string> {
    const meta = join(dir, 'chapters.txt')
    await writeFile(
      meta,
      ';FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=500\ntitle=One\n' +
        '[CHAPTER]\nTIMEBASE=1/1000\nSTART=500\nEND=1000\ntitle=Two\n'
    )
    const source = await film('source.m4v')
    const path = join(dir, 'chaptered.m4v')
    await run(FFMPEG!, [
      '-loglevel', 'error',
      '-i', source, '-i', meta,
      '-map', '0', '-map_metadata', '1', '-map_chapters', '1',
      '-c', 'copy', '-movflags', '+faststart',
      '-f', 'mp4', '-y', path
    ])
    return path
  }

  /** Every track's handler name, in order. */
  async function handlerNames(path: string): Promise<string[]> {
    const { stdout } = await run(FFPROBE!, [
      '-v', 'error', '-show_entries', 'stream_tags=handler_name', '-of', 'json', path
    ])
    return (JSON.parse(stdout).streams ?? []).map(
      (stream: { tags?: { handler_name?: string } }) => stream.tags?.handler_name ?? ''
    )
  }

  it('renames it, and leaves every other track alone', async () => {
    const path = await chaptered()
    expect(await handlerNames(path)).toContain('SubtitleHandler')

    const written = await writeHeader(path, { chapterName: 'Chapter Track' }, localHost())
    expect(written.changed).toBe(true)

    const names = await handlerNames(path)
    expect(names).toContain('Chapter Track')
    expect(names).not.toContain('SubtitleHandler')
    // ffmpeg named these two on the command line; nothing here touched them.
    expect(names).toContain('VideoHandler')
    expect(names).toContain('SoundHandler')
    expect(await stillPlays(path)).toBe(true)
  })

  /*
   * A name one character shorter changes four box lengths. If any of them is
   * left saying the old number the header stops parsing where the name ends,
   * and every chapter after it is lost.
   */
  it('keeps the chapters themselves', async () => {
    const path = await chaptered()
    await writeHeader(path, { chapterName: 'Chapter Track' }, localHost())

    const { stdout } = await run(FFPROBE!, ['-v', 'error', '-show_chapters', '-of', 'json', path])
    const chapters = JSON.parse(stdout).chapters ?? []
    expect(chapters).toHaveLength(2)
    expect(chapters[0].tags.title).toBe('One')
    expect(chapters[1].tags.title).toBe('Two')
  })

  it('does not write a file whose chapter track is already named', async () => {
    const path = await chaptered()
    await writeHeader(path, { chapterName: 'Chapter Track' }, localHost())
    const size = (await stat(path)).size

    const again = await writeHeader(path, { chapterName: 'Chapter Track' }, localHost())
    expect(again.changed).toBe(false)
    expect((await stat(path)).size).toBe(size)
  })

  it('does nothing at all to a film with no chapters', async () => {
    const path = await film()
    expect((await writeHeader(path, { chapterName: 'Chapter Track' }, localHost())).changed).toBe(false)
  })

  it('writes the tags and the name in one pass', async () => {
    const path = await chaptered()
    const written = await writeHeader(
      path,
      { tags: { rating: 'us-tv|TV-14|500|' }, chapterName: 'Chapter Track' },
      localHost()
    )
    expect(written.changed).toBe(true)
    expect(await handlerNames(path)).toContain('Chapter Track')
    expect((await probeTags(path)).iTunEXTC).toBe('us-tv|TV-14|500|')
    expect(await stillPlays(path)).toBe(true)
  })
})

/**
 * Putting the header back.
 *
 * The reason this exists is a judgement that cannot otherwise be made. A file
 * that will not read back after a header write is either a file the header
 * write broke or a file ffmpeg never wrote properly, and the log looks the
 * same both ways. Undoing the write and reading again is the experiment that
 * decides it — so what these check is that the undo is a true undo: the file
 * reads, it says exactly what it said before, and not a byte of the film has
 * moved.
 */
describe.skipIf(!hasFfmpeg)('undoing a header write', () => {
  it('takes an appended header back off, leaving the film playing and untagged', async () => {
    const path = await film()
    const front = await localHost().readRange(path, 0, 64)

    const written = await writeHeader(path, { tags: { rating: 'mpaa|R|400|' } }, localHost())
    expect(written.inPlace).toBe(false)
    expect(written.undo).toBeDefined()
    expect((await probeTags(path)).iTunEXTC).toBe('mpaa|R|400|')

    await undoHeaderWrite(path, written.undo!, localHost())

    expect((await probeTags(path)).iTunEXTC).toBeUndefined()
    expect(await readFreeformTags(path, localHost())).toEqual({})
    expect(await localHost().readRange(path, 0, 64)).toEqual(front)
    expect(await stillPlays(path)).toBe(true)
  })

  /*
   * The appended header is struck out rather than cut off, because striking
   * out needs only the eight bytes everything else here uses and truncating
   * would need a capability the host does not have. So the file keeps the
   * size it grew to and carries a `free` box at the end — which is padding,
   * and which every reader is required to skip.
   */
  it('strikes the spare header out rather than cutting the file short', async () => {
    const path = await film()
    const written = await writeHeader(path, { tags: { rating: 'mpaa|R|400|' } }, localHost())
    const grown = (await stat(path)).size

    await undoHeaderWrite(path, written.undo!, localHost())

    expect((await stat(path)).size).toBe(grown)
    // Read straight rather than through `boxesIn`, which refuses a box that
    // runs past the end of the buffer it is given — and this one does, by
    // the whole length of the header it is covering up.
    const header = await localHost().readRange(path, written.undo!.strike!.at, 8)
    expect(new DataView(header.buffer, header.byteOffset).getUint32(0)).toBe(written.undo!.strike!.size)
    expect(new TextDecoder().decode(header.subarray(4, 8))).toBe('free')
    expect(await stillPlays(path)).toBe(true)
  })

  it('puts back a header that was written where it already was', async () => {
    const path = await film()
    // The first write grows the header; the second is the same length as the
    // first, so it fits where that one sits and is written in place.
    await writeHeader(path, { tags: { rating: 'us-tv|TV-MA|600|' } }, localHost())
    const written = await writeHeader(path, { tags: { rating: 'us-tv|TV-PG|200|' } }, localHost())
    expect(written.inPlace).toBe(true)
    expect((await probeTags(path)).iTunEXTC).toBe('us-tv|TV-PG|200|')

    await undoHeaderWrite(path, written.undo!, localHost())

    expect((await probeTags(path)).iTunEXTC).toBe('us-tv|TV-MA|600|')
    expect(await stillPlays(path)).toBe(true)
  })

  it('offers nothing to undo when it wrote nothing', async () => {
    const path = await film()
    expect((await writeHeader(path, { tags: {} }, localHost())).undo).toBeUndefined()
  })
})

/*
 * A long film's `moov` is mostly sample tables, and nothing in a sample table
 * says anything about the cast. Three real files in a library had headers of
 * eighty to a hundred and fifteen megabytes — past what the bridge carries in
 * one call — and the scan reported every one of them as carrying no tags at
 * all, because the read that was supposed to find them was refused.
 */
describe('reading the tags out of a header too big to read at once', () => {
  /** The cap the Rust side applies, which is what the old read ran into. */
  const LONGEST_READ = 256 * 1024 * 1024
  /** A sample table far larger than anything worth carrying over the bridge. */
  const TRAK = 300_000_000

  /** A box header: eight bytes saying how long it is and what it is. */
  function header(type: string, size: number): Uint8Array {
    const bytes = new Uint8Array(8)
    new DataView(bytes.buffer).setUint32(0, size)
    bytes.set(new TextEncoder().encode(type), 4)
    return bytes
  }

  /**
   * A file far too big to hold, with only its box headers and `udta` real.
   *
   * Everything between them reads as zeros and is never asked for, which is
   * the whole claim: a reader that walks the chain never touches the film.
   */
  function sparseHost(
    blobs: { at: number; bytes: Uint8Array }[],
    sizeBytes: number,
    reads: number[]
  ): Pick<RepairHost, 'stat' | 'readRange'> {
    return {
      stat: async () => ({ sizeBytes, isDirectory: false }),
      readRange: async (_path: string, offset: number, length: number) => {
        reads.push(length)
        if (length > LONGEST_READ) {
          throw new Error(`${length} bytes is more than Video File Fixer reads from a file at once`)
        }
        const out = new Uint8Array(Math.max(0, Math.min(length, sizeBytes - offset)))
        for (const blob of blobs) {
          for (let i = 0; i < out.length; i += 1) {
            const at = offset + i - blob.at
            if (at >= 0 && at < blob.bytes.length) out[i] = blob.bytes[at]
          }
        }
        return out
      }
    } as Pick<RepairHost, 'stat' | 'readRange'>
  }

  const tags = { seriesDescription: 'A quiet year', rating: 'mpaa|PG-13|300|' }
  const moov = moovWithTags(header('moov', 8), tags)!
  const udtaBox = boxesIn(moov, 8, moov.length).find((one) => one.type === 'udta')!
  const udta = moov.subarray(udtaBox.start, udtaBox.start + udtaBox.size)

  const MOOV_AT = 16
  const TRAK_AT = MOOV_AT + 8
  const UDTA_AT = TRAK_AT + TRAK
  const SIZE = UDTA_AT + udta.length
  const blobs = [
    { at: 0, bytes: header('ftyp', 16) },
    { at: MOOV_AT, bytes: header('moov', 8 + TRAK + udta.length) },
    { at: TRAK_AT, bytes: header('trak', TRAK) },
    { at: UDTA_AT, bytes: udta }
  ]

  it('finds them without reading the sample tables', async () => {
    const reads: number[] = []
    expect(await readFreeformTags('/m/long.m4v', sparseHost(blobs, SIZE, reads))).toEqual(tags)
    // Sixteen-byte headers down to `udta`, then `udta` itself — and the
    // largest of those is still smaller than a single still from the film.
    expect(Math.max(...reads)).toBe(udta.length)
    expect(udta.length).toBeLessThan(64 * 1024)
  })

  it('says a file has no tags rather than throwing when the header is unreadable', async () => {
    // Only `moov`'s own header is real here, so the walk inside it finds
    // nothing it can use.
    const reads: number[] = []
    const headerOnly = [blobs[0], { at: MOOV_AT, bytes: header('moov', 8 + TRAK) }]
    expect(await readFreeformTags('/m/long.m4v', sparseHost(headerOnly, MOOV_AT + 8 + TRAK, reads))).toEqual({})
  })

  it('reads the same tags from `udta` alone as from the header around it', () => {
    expect(readTagsFromUdta(udta)).toEqual(readTagsFromMoov(moov))
    expect(readTagsFromUdta(udta)).toEqual(tags)
  })
})

/** The file's whole `moov`, for asserting against what the header says. */
async function wholeMoov(path: string): Promise<Uint8Array> {
  const bytes = new Uint8Array(await readFile(path))
  const moov = boxesIn(bytes, 0, bytes.length).find((top) => top.type === 'moov')!
  return bytes.subarray(moov.start, moov.start + moov.size)
}

/** Every box at the top level of the file, which is the level `moov` sits at. */
async function topLevel(path: string): Promise<{ type: string; size: number }[]> {
  const bytes = new Uint8Array(await readFile(path))
  return boxesIn(bytes, 0, bytes.length).map((one) => ({ type: one.type, size: one.size }))
}

/** Hand-built boxes, for headers no tagger here would produce. */
function mk(type: string, ...parts: Uint8Array[]): Uint8Array {
  const payload = Uint8Array.from(parts.flatMap((part) => [...part]))
  const out = new Uint8Array(8 + payload.length)
  new DataView(out.buffer).setUint32(0, out.length)
  out.set(new TextEncoder().encode(type), 4)
  out.set(payload, 8)
  return out
}

function u32be(value: number): Uint8Array {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, value)
  return out
}

/** A `data` box: well-known type, locale, then the bytes. */
function mkData(type: number, payload: number[]): Uint8Array {
  return mk('data', u32be(type), u32be(0), new Uint8Array(payload))
}

const JPEG_A = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]
const JPEG_B = [0xff, 0xd8, 0xff, 0xe0, 9, 9, 9, 9]

/** A `udta` holding these ilst entries, laid out the way a tagger lays it out. */
function mkUdta(...entries: Uint8Array[]): Uint8Array {
  return mk('udta', mk('meta', u32be(0), mk('hdlr', new Uint8Array(21)), mk('ilst', ...entries)))
}

/** Every `covr` entry in a header, as its own bytes. */
function covrBoxes(moov: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = []
  const walk = (bytes: Uint8Array, start: number, end: number): void => {
    for (const one of boxesIn(bytes, start, end)) {
      if (one.type === 'covr') out.push(bytes.subarray(one.start, one.start + one.size))
      else if (['moov', 'udta', 'ilst'].includes(one.type)) walk(bytes, one.start + 8, one.start + one.size)
      else if (one.type === 'meta') walk(bytes, one.start + 12, one.start + one.size)
    }
  }
  walk(moov, 0, moov.length)
  return out
}

function dataBoxesIn(covr: Uint8Array): ReturnType<typeof boxesIn> {
  return boxesIn(covr, 8, covr.length).filter((one) => one.type === 'data')
}

/** The well-known type of the first `data` box inside `covr`, read independently of the module's reader. */
function dataTypeInCovr(moov: Uint8Array): number | undefined {
  const covr = covrBoxes(moov)[0]
  const data = covr && dataBoxesIn(covr)[0]
  return data ? new DataView(covr.buffer, covr.byteOffset).getUint32(data.start + 8) : undefined
}

describe('recognising a picture', () => {
  it('knows a JPEG and a PNG by their first bytes, and nothing else', () => {
    expect(sniffArtwork(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))?.kind).toBe('jpeg')
    expect(sniffArtwork(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d]))?.kind).toBe('png')
    expect(sniffArtwork(new Uint8Array([0x47, 0x49, 0x46, 0x38]))).toBeUndefined()
    expect(sniffArtwork(new Uint8Array([]))).toBeUndefined()
  })
})

/*
 * Headers no tagger here wrote. The user's own library holds films with two
 * pictures inside one `covr`, and readers take the first.
 */
describe('a covr as other taggers leave it', () => {
  it('reads the first of two pictures in one covr, and writes back exactly one', () => {
    const udta = mkUdta(mk('covr', mkData(13, JPEG_A), mkData(13, JPEG_B)))
    expect([...readTagsFromUdta(udta).artwork!.bytes]).toEqual(JPEG_A)

    const moov = mk('moov', udta)
    const fresh = sniffArtwork(new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 7, 7]))!
    const rebuilt = moovWithTags(moov, { artwork: fresh })!
    const covrs = covrBoxes(rebuilt)
    expect(covrs).toHaveLength(1)
    expect(dataBoxesIn(covrs[0])).toHaveLength(1)
    expect([...readTagsFromMoov(rebuilt).artwork!.bytes]).toEqual([...fresh.bytes])
  })

  it('reads a data box of a type it has no name for as no picture', () => {
    expect(readTagsFromUdta(mkUdta(mk('covr', mkData(27, JPEG_A)))).artwork).toBeUndefined()
  })

  it('reads an empty picture as no picture, so a file with one is not taken to have artwork', () => {
    expect(readTagsFromUdta(mkUdta(mk('covr', mkData(13, [])))).artwork).toBeUndefined()
  })

  it('reads a data box too short to hold its own type as no picture', () => {
    const short = mk('data', new Uint8Array([0, 0, 0, 13]))
    expect(readTagsFromUdta(mkUdta(mk('covr', short))).artwork).toBeUndefined()
  })

  it('reads a covr with no data box as no picture', () => {
    expect(readTagsFromUdta(mkUdta(mk('covr'))).artwork).toBeUndefined()
  })

  it('does not find a data box that runs past the end of its covr', () => {
    const data = mkData(13, JPEG_A)
    const cut = data.slice(0, data.length - 3) // its size still says the full length
    const udta = mkUdta(mk('covr', cut))
    // mk() sized the covr around the cut bytes, so the data box overruns it.
    expect(readTagsFromUdta(udta).artwork).toBeUndefined()
  })

  it('does not find a covr that runs past the end of its ilst', () => {
    const covr = mk('covr', mkData(13, JPEG_A))
    const cut = covr.slice(0, covr.length - 3)
    expect(readTagsFromUdta(mkUdta(cut)).artwork).toBeUndefined()
  })

  it('takes the first covr that holds a picture when an earlier one holds none', () => {
    const udta = mkUdta(mk('covr', mkData(27, JPEG_A)), mk('covr', mkData(13, JPEG_B)))
    expect([...readTagsFromUdta(udta).artwork!.bytes]).toEqual(JPEG_B)
  })
})

/*
 * The picture is a binary payload where every other tag is text, and the
 * library it has to fit already holds JPEGs in `covr` as well-known type 13.
 * The fixtures are made by ffmpeg so no image is checked in.
 */
describe.skipIf(!hasFfmpeg)('artwork in the header', () => {
  let jpegFixture: string
  let otherJpegFixture: string
  let pngFixture: string

  async function still(name: string, colour: string): Promise<string> {
    const path = join(dir, name)
    await run(FFMPEG!, [
      '-loglevel', 'error',
      '-f', 'lavfi', '-i', `color=c=${colour}:s=120x180`,
      '-frames:v', '1', '-y', path
    ])
    return path
  }

  // A plain Uint8Array: readFile hands back a Buffer, which `toEqual` will not
  // take for the Uint8Array the header read returns.
  async function artworkOf(path: string): Promise<Artwork> {
    return sniffArtwork(new Uint8Array(await readFile(path)))!
  }

  beforeEach(async () => {
    jpegFixture = await still('red.jpg', 'red')
    otherJpegFixture = await still('blue.jpg', 'blue')
    pngFixture = await still('red.png', 'red')
  })

  it('writes a JPEG into covr and reads it back', async () => {
    const path = await film()
    const art = await artworkOf(jpegFixture)
    expect(art.kind).toBe('jpeg')
    await writeFreeformTags(path, { artwork: art }, localHost())
    const back = readTagsFromMoov(await wholeMoov(path))
    expect(back.artwork?.kind).toBe('jpeg')
    expect(back.artwork?.bytes).toEqual(art.bytes)
    expect(dataTypeInCovr(await wholeMoov(path))).toBe(13)
    expect(await stillPlays(path)).toBe(true)
  })

  it('writes a PNG as well-known type 14', async () => {
    const path = await film()
    const art = await artworkOf(pngFixture)
    expect(art.kind).toBe('png')
    await writeFreeformTags(path, { artwork: art }, localHost())
    const moov = await wholeMoov(path)
    const back = readTagsFromMoov(moov)
    expect(back.artwork?.kind).toBe('png')
    expect(back.artwork?.bytes).toEqual(art.bytes)

    expect(dataTypeInCovr(moov)).toBe(14)
    expect(await stillPlays(path)).toBe(true)
  })

  it('leaves the other tags alone', async () => {
    const path = await film()
    await writeFreeformTags(
      path,
      { rating: 'us-tv|TV-MA|600|', people: { cast: ['Jane Doe'] } },
      localHost()
    )
    const art = await artworkOf(jpegFixture)
    await writeFreeformTags(path, { artwork: art }, localHost())
    const back = readTagsFromMoov(await wholeMoov(path))
    expect(back.rating).toBe('us-tv|TV-MA|600|')
    expect(back.people?.cast).toEqual(['Jane Doe'])
    expect(back.artwork?.bytes).toEqual(art.bytes)
    expect(await stillPlays(path)).toBe(true)
  })

  it('replaces every existing image with one entry', async () => {
    const path = await film()
    const first = await artworkOf(jpegFixture)
    const second = await artworkOf(otherJpegFixture)
    expect(second.bytes).not.toEqual(first.bytes)
    await writeFreeformTags(path, { artwork: first }, localHost())
    await writeFreeformTags(path, { artwork: second }, localHost())

    const moov = await wholeMoov(path)
    expect(readTagsFromMoov(moov).artwork?.bytes).toEqual(second.bytes)
    // One `covr` entry, and one picture in it.
    const covrs = covrBoxes(moov)
    expect(covrs).toHaveLength(1)
    expect(dataBoxesIn(covrs[0])).toHaveLength(1)
    expect(await stillPlays(path)).toBe(true)
  })

  it('says nothing to write when the file already carries those exact bytes', async () => {
    const path = await film()
    const art = await artworkOf(jpegFixture)
    expect((await writeFreeformTags(path, { artwork: art }, localHost())).changed).toBe(true)
    expect((await writeFreeformTags(path, { artwork: art }, localHost())).changed).toBe(false)
  })
})

/*
 * The room ffmpeg already left behind the header.
 *
 * Ten of the eighteen films this app wrote most recently carry a `free` box
 * of two to twelve megabytes directly behind `moov` — the hole `+faststart`
 * leaves when it moves a header it has already written to the front of the
 * file. A poster is a hundred-odd kilobytes and drops straight into that
 * hole, and until this it did not: the writer measured `moov` alone, so a
 * header one byte too long was appended past the end of the film with nine
 * megabytes of nothing sitting directly behind it.
 *
 * Appending is what puts a file into the state `check.mp4-faststart` calls a
 * blocker, so a picture never does it: where it will not fit, it is not
 * written. Ordinary tags still append exactly as they always have — that
 * path is nothing to do with artwork, and for a tag that has to be written
 * it is still the only safe thing there is.
 */
describe.skipIf(!hasFfmpeg)('growing into the free box behind the header', () => {
  /**
   * A film with real padding behind its header.
   *
   * `-moov_size` is ffmpeg's own reservation: it keeps that many bytes at the
   * front of the file for the header and pads whatever the header does not
   * use with a `free` box, which is the layout those ten films have.
   * `+faststart` is switched back off because it overrides the reservation —
   * its second pass moves the header forward and leaves eight bytes behind
   * it, which is a `free` box and no room at all. That is what plain `film()`
   * is, and it is why `film()` cannot stand in for one of those ten.
   */
  async function paddedFilm(name: string, reserved: number): Promise<string> {
    return film(name, ['-movflags', '-faststart', '-moov_size', String(reserved)])
  }

  /** Everything the header may grow into: itself, and the `free` box behind it. */
  function room(boxes: { type: string; size: number }[]): number {
    const at = boxes.findIndex((one) => one.type === 'moov')
    const behind = boxes[at + 1]
    return boxes[at].size + (behind?.type === 'free' ? behind.size : 0)
  }

  /** A poster at a real poster's shape, generated so no image is checked in. */
  async function poster(name: string, size: string): Promise<Artwork> {
    const path = join(dir, name)
    await run(FFMPEG!, [
      '-loglevel', 'error',
      '-f', 'lavfi', '-i', `testsrc2=s=${size}`,
      '-frames:v', '1', '-q:v', '1', '-y', path
    ])
    return sniffArtwork(new Uint8Array(await readFile(path)))!
  }

  it('grows into the free box behind the header', async () => {
    const path = await paddedFilm('padded.m4v', 128 * 1024)
    const before = await topLevel(path)
    const size = (await stat(path)).size
    const art = await poster('fits.jpg', '800x1200')
    // Both halves of the fixture are the point of the test, so neither is
    // assumed: a poster-sized picture, and room behind the header to take it.
    expect(art.bytes.length).toBeGreaterThan(64 * 1024)
    expect(art.bytes.length).toBeLessThan(room(before))

    const write = await writeArtwork(path, art, localHost())
    expect(write.changed).toBe(true)
    expect(write.inPlace).toBe(true)

    const after = await topLevel(path)
    expect(after.map((one) => one.type)).toEqual(before.map((one) => one.type))
    expect(after.findIndex((one) => one.type === 'moov'))
      .toBeLessThan(after.findIndex((one) => one.type === 'mdat'))
    // Nothing appended, and the `free` box gave up exactly what `moov` took.
    expect((await stat(path)).size).toBe(size)
    expect(room(after)).toBe(room(before))

    expect(readTagsFromMoov(await wholeMoov(path)).artwork?.bytes).toEqual(art.bytes)
    expect(await stillPlays(path)).toBe(true)
  })

  it('refuses rather than appending when the picture is bigger than the room', async () => {
    const path = await paddedFilm('tight.m4v', 128 * 1024)
    const before = await topLevel(path)
    const size = (await stat(path)).size
    const huge = await poster('huge.jpg', '1400x2100')
    expect(huge.bytes.length).toBeGreaterThan(room(before))

    const write = await writeArtwork(path, huge, localHost())
    expect(write.changed).toBe(false)
    expect(write.why, 'and says which of the five "nothing written" answers it is').toBe('no-room')
    expect(write.note).toContain('no room')
    expect(write.undo).toBeUndefined()

    // Nothing moved, nothing appended, and the file still has no picture.
    expect(await topLevel(path)).toEqual(before)
    expect((await stat(path)).size).toBe(size)
    expect(readTagsFromMoov(await wholeMoov(path)).artwork).toBeUndefined()
    expect(await stillPlays(path)).toBe(true)
  })

  /*
   * The answer that is not a failure, told apart from the four that are.
   *
   * `changed: false` used to be the whole of what a caller got back, so the
   * one outcome where everything is fine — the file already carries this
   * exact picture — was reported to the user under the heading that means
   * nothing can ever be done about it.
   */
  it('says the file already said it, rather than that there was no room', async () => {
    const path = await paddedFilm('again.m4v', 512 * 1024)
    const art = await poster('again.jpg', '400x600')
    expect((await writeArtwork(path, art, localHost())).changed, 'the premise: it goes in').toBe(true)
    const size = (await stat(path)).size

    const twice = await writeArtwork(path, art, localHost())
    expect(twice.changed).toBe(false)
    expect(twice.why).toBe('already-said')
    expect(twice.note, 'and not a word about room').not.toContain('no room')
    expect((await stat(path)).size).toBe(size)
  })

  it('says a file that is not there is not there', async () => {
    const art = await poster('nowhere.jpg', '400x600')
    const write = await writeArtwork(join(dir, 'no-such-film.m4v'), art, localHost())
    expect(write.changed).toBe(false)
    expect(write.why).toBe('not-there')
  })

  it('puts the header, and the free box behind it, back as they were', async () => {
    const path = await paddedFilm('undone.m4v', 128 * 1024)
    const before = await topLevel(path)
    const size = (await stat(path)).size
    // Everything up to and including `moov`, plus the eight bytes that say
    // how long the `free` box behind it is: every byte the write is allowed
    // to touch that anything ever reads. What the `free` box holds past its
    // own header is padding, and putting that back would mean carrying
    // twelve megabytes of nothing around to no end.
    const moovAt = before.findIndex((one) => one.type === 'moov')
    const span = before.slice(0, moovAt + 1).reduce((sum, one) => sum + one.size, 0) + 8
    const header = await localHost().readRange(path, 0, span)

    const write = await writeArtwork(path, await poster('fits.jpg', '800x1200'), localHost())
    expect(write.changed).toBe(true)
    expect(write.undo).toBeDefined()

    await undoHeaderWrite(path, write.undo!, localHost())

    expect(await topLevel(path)).toEqual(before)
    expect(await localHost().readRange(path, 0, span)).toEqual(header)
    expect((await stat(path)).size).toBe(size)
    expect(await readFreeformTags(path, localHost())).toEqual({})
    expect(await stillPlays(path)).toBe(true)
  })

  /*
   * A `free` box whose declared size is zero means "to the end of the file",
   * and that is what the walk reads it as — a span with `mdat` inside it.
   * Taking that for room would write the header, and the filler struck out
   * behind the header, straight into the film, and the undo carries only the
   * header and eight bytes so it could not put the film back.
   *
   * Four bytes of a real film are flipped to make one, because the only way
   * to have this layout is for something else to have written it wrong. The
   * file does not decode before or after — that is what being wrong means —
   * and the whole of the claim is that this does not make it worse.
   */
  it('refuses a free box that claims the rest of the file as room', async () => {
    const path = await film('zero.m4v')
    const written = await topLevel(path)
    const freeAt = written
      .slice(0, written.findIndex((one) => one.type === 'free'))
      .reduce((sum, one) => sum + one.size, 0)
    await localHost().writeRange(path, freeAt, new Uint8Array(4))

    const before = await topLevel(path)
    // The walk now stops at that box, with the film inside it.
    expect(before.map((one) => one.type)).toEqual(['ftyp', 'moov', 'free'])
    const bytes = new Uint8Array(await readFile(path))

    const art = await poster('small.jpg', '64x96')
    // Small enough to fit the room that box claims, so what declines it is
    // the guard and not the picture being too big to have a go at.
    expect(art.bytes.length).toBeLessThan(room(before))

    const write = await writeArtwork(path, art, localHost())
    expect(write.changed).toBe(false)
    expect(write.note).toContain('no room')
    expect(write.undo).toBeUndefined()

    // Not one byte of the film touched, which is the only thing at stake.
    expect(await topLevel(path)).toEqual(before)
    expect(new Uint8Array(await readFile(path))).toEqual(bytes)
  })

  it('still appends for ordinary tags, as it always has', async () => {
    const path = await paddedFilm('cast.m4v', 16 * 1024)
    const before = await topLevel(path)
    const cast = Array.from({ length: 500 }, (_, index) => `Player ${index + 1}`)
    // More cast than there is room for, which is the case a picture refuses.
    // A tag that has to be written goes past the end of the film instead.
    expect(encodeTags({ people: { cast } })[0].bytes.length).toBeGreaterThan(room(before))

    const write = await writeFreeformTags(path, { people: { cast } }, localHost())
    expect(write.changed).toBe(true)
    expect(write.inPlace).toBe(false)

    const after = await topLevel(path)
    expect(after.findIndex((one) => one.type === 'moov'))
      .toBeGreaterThan(after.findIndex((one) => one.type === 'mdat'))
    expect((await readFreeformTags(path, localHost())).people?.cast).toEqual(cast)
    expect(await stillPlays(path)).toBe(true)
  })
})
