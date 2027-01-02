/**
 * Reading the picture a Matroska file carries.
 *
 * The sibling of `tests/artwork-read.test.ts`, and for the same reason: the
 * claim is about a byte layout, so every case runs against a real MKV that
 * ffmpeg wrote rather than against bytes this file made up.
 *
 * The case that matters most is the last one. An MP4's poster competes with
 * sample tables for space in the header; a Matroska file's competes with
 * *subtitle fonts*, which sit in the very same `Attachments` element and on
 * a typical anime release run to tens of megabytes. A reader that pulled the
 * element in one piece to find a 40 KB thumbnail would pass every other test
 * here and still make the detail pane unusable over a share.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RepairHost } from '@shared/host.js'
import { localHost } from './node-host.js'
import { sniffArtwork, type Artwork } from '@shared/plex/itunes-atoms.js'
import { readMatroskaArtwork } from '@shared/plex/matroska-artwork.js'
import { canReadEmbeddedArtwork, readEmbeddedArtwork } from '@shared/plex/embedded-artwork.js'

const run = promisify(execFile)

function which(binary: string): string | undefined {
  for (const dir of [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin']) {
    if (dir && existsSync(join(dir, binary))) return join(dir, binary)
  }
  return undefined
}

const FFMPEG = which('ffmpeg')
const hasFfmpeg = Boolean(FFMPEG)

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-artwork-mkv-'))
})

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

/** A real Matroska file with a video and an audio track. */
async function film(name: string, duration = 1): Promise<string> {
  const path = join(dir, name)
  await run(FFMPEG!, [
    '-loglevel', 'error',
    '-f', 'lavfi', '-i', `testsrc=duration=${duration}:size=64x48:rate=10`,
    '-f', 'lavfi', '-i', `anullsrc=duration=${duration}`,
    '-shortest',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac',
    '-f', 'matroska', '-y', path
  ])
  return path
}

/** A picture, generated so no image is checked in. */
async function picture(name: string, size = '200x300'): Promise<Artwork> {
  const path = join(dir, name)
  await run(FFMPEG!, [
    '-loglevel', 'error',
    '-f', 'lavfi', '-i', `testsrc2=s=${size}`,
    '-frames:v', '1', '-q:v', '1', '-y', path
  ])
  return sniffArtwork(new Uint8Array(await readFile(path)))!
}

/** The same film, with these files attached to it under their own names. */
async function withAttachments(
  source: string,
  name: string,
  attachments: readonly { file: string; mime: string }[]
): Promise<string> {
  const path = join(dir, name)
  const args = ['-loglevel', 'error', '-i', source]
  for (const one of attachments) args.push('-attach', join(dir, one.file))
  attachments.forEach((one, index) => args.push(`-metadata:s:t:${index}`, `mimetype=${one.mime}`))
  args.push('-map', '0', '-c', 'copy', '-f', 'matroska', '-y', path)
  await run(FFMPEG!, args)
  return path
}

describe.skipIf(!hasFfmpeg)('reading the picture a Matroska file carries', () => {
  it('reads a cover.jpg attachment, byte for byte', async () => {
    const art = await picture('cover.jpg')
    const path = await withAttachments(await film('film.mkv'), 'with-cover.mkv', [
      { file: 'cover.jpg', mime: 'image/jpeg' }
    ])
    const read = await readMatroskaArtwork(path, localHost())
    expect(read?.kind).toBe('jpeg')
    expect([...read!.bytes]).toEqual([...art.bytes])
  })

  it('reads a PNG cover, and says so', async () => {
    const art = await picture('cover.png')
    const path = await withAttachments(await film('film.mkv'), 'with-png.mkv', [
      { file: 'cover.png', mime: 'image/png' }
    ])
    const read = await readMatroskaArtwork(path, localHost())
    expect(read?.kind).toBe('png')
    expect([...read!.bytes]).toEqual([...art.bytes])
  })

  it('returns nothing for a film with no attachments at all', async () => {
    expect(await readMatroskaArtwork(await film('bare.mkv'), localHost())).toBeUndefined()
  })

  it('returns nothing for a film carrying only fonts', async () => {
    await writeFile(join(dir, 'Subs.ttf'), Buffer.alloc(4096, 7))
    const path = await withAttachments(await film('film.mkv'), 'fonts.mkv', [
      { file: 'Subs.ttf', mime: 'application/x-truetype-font' }
    ])
    expect(await readMatroskaArtwork(path, localHost())).toBeUndefined()
  })

  it('will not take a font for a poster, even when the bytes of it are a picture', async () => {
    /*
     * The gate has to be the name and the mime type, not the content. A
     * release whose fonts are mislabelled — or simply a `.ttf` that somebody
     * produced by renaming a JPEG — would otherwise be shown as the film's
     * cover, which is both wrong and, at the size fonts run to, expensive.
     */
    const art = await picture('real.jpg')
    await writeFile(join(dir, 'Subs.ttf'), Buffer.from(art.bytes))
    const path = await withAttachments(await film('film.mkv'), 'mislabelled.mkv', [
      { file: 'Subs.ttf', mime: 'application/x-truetype-font' }
    ])
    expect(await readMatroskaArtwork(path, localHost())).toBeUndefined()
  })

  it('returns nothing for a file that does not exist', async () => {
    expect(await readMatroskaArtwork(join(dir, 'missing.mkv'), localHost())).toBeUndefined()
  })

  it('returns nothing, rather than throwing, for a file that is not Matroska at all', async () => {
    const path = join(dir, 'lying.mkv')
    await writeFile(path, Buffer.from('this is not a matroska file, whatever it is called'))
    let reads = 0
    const inner = localHost()
    const counting: Pick<RepairHost, 'stat' | 'readRange'> = {
      stat: (p) => inner.stat(p),
      readRange: (p, offset, length) => {
        reads += 1
        return inner.readRange(p, offset, length)
      }
    }
    expect(await readMatroskaArtwork(path, counting)).toBeUndefined()
    // The four magic bytes settle it. Anything more is a walk through a
    // file that was never going to answer.
    expect(reads, 'one read decides it').toBe(1)
  })

  it('prefers the one actually named cover over another picture beside it', async () => {
    // A release can carry several images — a backdrop, a thumbnail, a
    // season banner. `cover.jpg` is the name Matroska's own specification
    // gives the one a player should show, so it wins whatever order they
    // were attached in.
    const backdrop = await picture('backdrop.jpg', '320x180')
    const cover = await picture('cover.jpg', '200x300')
    expect([...backdrop.bytes], 'the fixture is pointless if they match').not.toEqual([...cover.bytes])
    const path = await withAttachments(await film('film.mkv'), 'two-pictures.mkv', [
      { file: 'backdrop.jpg', mime: 'image/jpeg' },
      { file: 'cover.jpg', mime: 'image/jpeg' }
    ])
    expect([...(await readMatroskaArtwork(path, localHost()))!.bytes]).toEqual([...cover.bytes])
  })

  it('prefers cover.jpg to the landscape cover beside it', async () => {
    // mkvtoolnix writes both when it is given both: `cover.jpg` is the
    // portrait poster a player shows, `cover_land.jpg` the landscape
    // variant. A pane showing one file's artwork wants the poster.
    const landscape = await picture('cover_land.jpg', '320x180')
    const portrait = await picture('cover.jpg', '200x300')
    expect([...landscape.bytes], 'the fixture is pointless if they match').not.toEqual([...portrait.bytes])
    const path = await withAttachments(await film('film.mkv'), 'both-covers.mkv', [
      { file: 'cover_land.jpg', mime: 'image/jpeg' },
      { file: 'cover.jpg', mime: 'image/jpeg' }
    ])
    expect([...(await readMatroskaArtwork(path, localHost()))!.bytes]).toEqual([...portrait.bytes])
  })

  it('takes the mime type at its word when the name says nothing', async () => {
    // Not every muxer writes a file extension. The mime type is the other
    // half of what an attachment declares itself to be, and on its own it
    // is enough.
    const art = await picture('poster.jpg')
    await writeFile(join(dir, 'theposter'), Buffer.from(art.bytes))
    const path = await withAttachments(await film('film.mkv'), 'nameless.mkv', [
      { file: 'theposter', mime: 'image/jpeg' }
    ])
    expect([...(await readMatroskaArtwork(path, localHost()))!.bytes]).toEqual([...art.bytes])
  })

  it('picks the cover out of a pile of fonts, and reads none of them', async () => {
    // The shape of a subtitled release: one small poster, several fonts,
    // all in the one `Attachments` element. Four megabytes of font against
    // a poster measured in tens of kilobytes.
    const art = await picture('cover.jpg')
    for (const font of ['A.ttf', 'B.ttf', 'C.ttf', 'D.ttf']) {
      await writeFile(join(dir, font), Buffer.alloc(1024 * 1024, 9))
    }
    const path = await withAttachments(await film('film.mkv'), 'anime.mkv', [
      { file: 'A.ttf', mime: 'application/x-truetype-font' },
      { file: 'B.ttf', mime: 'application/x-truetype-font' },
      { file: 'cover.jpg', mime: 'image/jpeg' },
      { file: 'C.ttf', mime: 'application/x-truetype-font' },
      { file: 'D.ttf', mime: 'application/x-truetype-font' }
    ])

    const lengths: number[] = []
    const inner = localHost()
    const counting: Pick<RepairHost, 'stat' | 'readRange'> = {
      stat: (p) => inner.stat(p),
      async readRange(p, offset, length) {
        lengths.push(length)
        return inner.readRange(p, offset, length)
      }
    }

    const read = await readMatroskaArtwork(path, counting)
    expect([...read!.bytes]).toEqual([...art.bytes])

    const total = lengths.reduce((sum, one) => sum + one, 0)
    // The poster itself is part of what is read, so the bound is the poster
    // plus a handful of element headers — and nowhere near the four
    // megabytes of font sitting beside it.
    expect(total).toBeLessThan(art.bytes.length + 8192)
    expect(total).toBeLessThan(1024 * 1024)
  }, 30_000)
})

/* ------------------------------------------------------------------ *
 * A Matroska file built byte by byte
 *
 * ffmpeg writes attachments ahead of the film, so everything above is found
 * by the plain walk and the seek index is never needed. The files this will
 * actually meet are not all like that: `mkvpropedit --add-attachment` is how
 * most people put a cover on an MKV they already have, and it appends the
 * attachments to the end and records where they went in the seek head. There
 * is no way to ask ffmpeg for that shape, and mkvtoolnix is not a dependency
 * worth taking for one fixture, so the bytes are written here instead.
 * ------------------------------------------------------------------ */

/** An EBML data length, in the narrowest form that is not the "unknown" pattern. */
function ebmlSize(value: number): Uint8Array {
  for (let width = 1; width <= 8; width += 1) {
    if (value >= 2 ** (7 * width) - 1) continue
    const out = new Uint8Array(width)
    let left = value
    for (let index = width - 1; index >= 0; index -= 1) {
      out[index] = left % 256
      left = Math.floor(left / 256)
    }
    out[0] |= 0x80 >> (width - 1)
    return out
  }
  throw new Error(`no EBML size for ${value}`)
}

function joinBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, one) => sum + one.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** One element: its id as written, its length, then its data. */
function element(id: readonly number[], payload: Uint8Array): Uint8Array {
  return joinBytes(Uint8Array.from(id), ebmlSize(payload.length), payload)
}

/** An unsigned integer at a width chosen by the caller, so its length is predictable. */
function fixedUint(value: number, width: number): Uint8Array {
  const out = new Uint8Array(width)
  let left = value
  for (let index = width - 1; index >= 0; index -= 1) {
    out[index] = left % 256
    left = Math.floor(left / 256)
  }
  return out
}

const text = (value: string): Uint8Array => new TextEncoder().encode(value)

/**
 * A file whose attachments sit behind `clusters` clusters, reachable only
 * through the seek head.
 */
function matroskaWithAppendedCover(
  art: Artwork,
  clusters: number,
  options: { coverFirst?: boolean; claimPosition?: number } = {}
): Uint8Array {
  const header = element([0x1a, 0x45, 0xdf, 0xa3], element([0x42, 0x82], text('matroska')))

  const attachments = element(
    [0x19, 0x41, 0xa4, 0x69],
    element(
      [0x61, 0xa7],
      joinBytes(
        element([0x46, 0x6e], text('cover.jpg')),
        element([0x46, 0x60], text('image/jpeg')),
        element([0x46, 0x5c], art.bytes)
      )
    )
  )

  const film = joinBytes(
    ...Array.from({ length: clusters }, (_, index) =>
      element([0x1f, 0x43, 0xb6, 0x75], new Uint8Array(32).fill(index % 256))
    )
  )

  // Eight bytes whatever the value, so adding the real position cannot
  // change the seek head's own length and move what it points at.
  const seekHeadFor = (position: number): Uint8Array =>
    element(
      [0x11, 0x4d, 0x9b, 0x74],
      element(
        [0x4d, 0xbb],
        joinBytes(
          element([0x53, 0xab], Uint8Array.from([0x19, 0x41, 0xa4, 0x69])),
          element([0x53, 0xac], fixedUint(position, 8))
        )
      )
    )

  const seekHead = seekHeadFor(0)
  // `coverFirst` puts the attachments ahead of the film, which is where
  // every muxer writes them and the one shape the plain walk can reach.
  const position = options.coverFirst ? seekHead.length : seekHead.length + film.length
  const body = options.coverFirst ? [attachments, film] : [film, attachments]
  const segmentData = joinBytes(seekHeadFor(options.claimPosition ?? position), ...body)
  return joinBytes(header, element([0x18, 0x53, 0x80, 0x67], segmentData))
}

describe('a Matroska file whose cover was appended after the film', () => {
  it('follows the seek head past the clusters to find it', async () => {
    const art = sniffArtwork(Uint8Array.from([0xff, 0xd8, 0xff, ...Array.from({ length: 900 }, (_, i) => i % 251)]))!
    const path = join(dir, 'appended.mkv')
    await writeFile(path, matroskaWithAppendedCover(art, 80))

    const read = await readMatroskaArtwork(path, localHost())
    expect(read?.kind, 'the only way to this picture is the seek index').toBe('jpeg')
    expect([...read!.bytes]).toEqual([...art.bytes])
  })

  it('falls back to the walk when the seek head points at nothing', async () => {
    /*
     * A seek head is a claim about where things are, and a file that has
     * been cut, appended to or remuxed by something careless can carry one
     * that is no longer true. Believing it costs the picture of a file that
     * is perfectly readable by walking, so what the index names is checked
     * before it is used.
     */
    const art = sniffArtwork(Uint8Array.from([0xff, 0xd8, 0xff, ...Array.from({ length: 900 }, (_, i) => i % 251)]))!
    const path = join(dir, 'stale-index.mkv')
    // Attachments where the walk can reach them, and an index insisting
    // they are somewhere in the middle of the film.
    await writeFile(path, matroskaWithAppendedCover(art, 12, { coverFirst: true, claimPosition: 400 }))

    const read = await readMatroskaArtwork(path, localHost())
    expect([...read!.bytes], 'the walk finds what the index lied about').toEqual([...art.bytes])
  })

  it('costs the same whether the film is long or short', async () => {
    /*
     * The sharp form of "it does not walk into the film". An absolute read
     * count would only say what today's walk happens to cost; what has to
     * hold is that the cost does not grow with the film, because on a share
     * every step is a round trip and a feature film is thousands of
     * clusters.
     */
    const art = sniffArtwork(Uint8Array.from([0xff, 0xd8, 0xff, ...Array.from({ length: 900 }, (_, i) => i % 251)]))!

    async function readsFor(clusters: number): Promise<number> {
      const path = join(dir, `appended-${clusters}.mkv`)
      await writeFile(path, matroskaWithAppendedCover(art, clusters))
      let reads = 0
      const inner = localHost()
      const counting: Pick<RepairHost, 'stat' | 'readRange'> = {
        stat: (p) => inner.stat(p),
        readRange: (p, offset, length) => {
          reads += 1
          return inner.readRange(p, offset, length)
        }
      }
      expect((await readMatroskaArtwork(path, counting))?.kind).toBe('jpeg')
      return reads
    }

    const few = await readsFor(4)
    const many = await readsFor(2000)
    expect(many, 'five hundred times the film, and not one read more').toBe(few)
  })
})

describe.skipIf(!hasFfmpeg)('asking a file what it carries, whatever it is', () => {
  it('answers for Matroska', async () => {
    const art = await picture('cover.jpg')
    const path = await withAttachments(await film('film.mkv'), 'show.mkv', [
      { file: 'cover.jpg', mime: 'image/jpeg' }
    ])
    expect([...(await readEmbeddedArtwork(path, localHost()))!.bytes]).toEqual([...art.bytes])
  })

  it('answers for MP4, which is what it always did', async () => {
    const art = await picture('cover.jpg')
    const source = join(dir, 'film.mp4')
    await run(FFMPEG!, [
      '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=duration=1:size=64x48:rate=5',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-an',
      '-movflags', '+faststart', '-f', 'mp4', '-y', source
    ])
    const { writeFreeformTags } = await import('@shared/plex/itunes-atoms.js')
    expect((await writeFreeformTags(source, { artwork: art }, localHost())).changed).toBe(true)
    expect([...(await readEmbeddedArtwork(source, localHost()))!.bytes]).toEqual([...art.bytes])
  })

  it('costs no read at all for a container neither reader understands', async () => {
    const path = join(dir, 'clip.avi')
    await writeFile(path, Buffer.alloc(64, 1))
    let reads = 0
    const inner = localHost()
    const counting: Pick<RepairHost, 'stat' | 'readRange'> = {
      stat: (p) => inner.stat(p),
      readRange: (p, offset, length) => {
        reads += 1
        return inner.readRange(p, offset, length)
      }
    }
    expect(await readEmbeddedArtwork(path, counting)).toBeUndefined()
    expect(reads, 'an unreadable container is decided by its name, not by reading it').toBe(0)
  })

  it('says up front which containers are worth asking', () => {
    for (const name of ['/a/Film.mkv', '/a/Film.MKV', 'C:\\a\\Film.webm', '/a/Film.m4v', '/a/Film.mp4']) {
      expect(canReadEmbeddedArtwork(name), name).toBe(true)
    }
    for (const name of ['/a/Film.avi', '/a/Film.ts', '/a/Film', '/a/.mkv']) {
      expect(canReadEmbeddedArtwork(name), name).toBe(false)
    }
  })
})
