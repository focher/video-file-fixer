/**
 * Reading a file's picture without reading the file.
 *
 * Every case runs against a real MP4 ffmpeg wrote, because the claim is about
 * a byte layout. The last one is the reason the function exists: a film's
 * `moov` is mostly sample tables, and the sibling scan runs this once per file
 * over a network share, so a reader that fetched the header to find a poster
 * would pass every other test here and still make the scan unusable.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RepairHost } from '@shared/host.js'
import { localHost } from './node-host.js'
import {
  boxesIn,
  readArtwork,
  sniffArtwork,
  writeFreeformTags,
  type Artwork
} from '@shared/plex/itunes-atoms.js'

const run = promisify(execFile)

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
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-artwork-read-'))
})

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

/** A real MP4 with its header at the front. Long and busy when asked, so the header is big. */
async function film(name: string, source = 'testsrc=duration=1:size=64x48:rate=5', extra: string[] = []): Promise<string> {
  const path = join(dir, name)
  await run(FFMPEG!, [
    '-loglevel', 'error',
    '-f', 'lavfi', '-i', source,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-an',
    '-movflags', '+faststart',
    ...extra,
    '-f', 'mp4', '-y', path
  ])
  return path
}

/** A picture, generated so no image is checked in. */
async function picture(name: string, size: string): Promise<Artwork> {
  const path = join(dir, name)
  await run(FFMPEG!, ['-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=s=${size}`, '-frames:v', '1', '-q:v', '1', '-y', path])
  return sniffArtwork(new Uint8Array(await readFile(path)))!
}

/** A film that carries this picture. */
async function filmWith(name: string, art: Artwork, source?: string, extra?: string[]): Promise<string> {
  const path = await film(name, source, extra)
  const write = await writeFreeformTags(path, { artwork: art }, localHost())
  expect(write.changed).toBe(true)
  return path
}

/** Where one box type sits in a file, found by walking boxes in memory. */
function locate(bytes: Uint8Array, ...types: string[]): { start: number; size: number; header: number } {
  let start = 0
  let end = bytes.length
  let found = { start: 0, size: 0, header: 0 }
  for (const type of types) {
    const next = boxesIn(bytes, start, end).find((one) => one.type === type)
    if (!next) throw new Error(`no ${type} box`)
    found = next
    // `meta` is a full box in an MP4: four bytes of version and flags first.
    start = next.start + next.header + (type === 'meta' ? 4 : 0)
    end = next.start + next.size
  }
  return found
}

function put32(value: number): Uint8Array {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, value)
  return out
}

describe.skipIf(!hasFfmpeg)('reading the picture a file carries', () => {
  it('reads the picture a file carries', async () => {
    const art = await picture('a.jpg', '200x300')
    const path = await filmWith('film.m4v', art)
    const read = await readArtwork(path, localHost())
    expect(read?.kind).toBe('jpeg')
    expect([...read!.bytes]).toEqual([...art.bytes])
  })

  it('returns nothing for a file with no artwork', async () => {
    expect(await readArtwork(await film('bare.m4v'), localHost())).toBeUndefined()
  })

  it('returns nothing for a file that does not exist', async () => {
    expect(await readArtwork(join(dir, 'missing.m4v'), localHost())).toBeUndefined()
  })

  it('takes the first entry when a covr holds two', async () => {
    const first = await picture('first.jpg', '64x96')
    const second = await picture('second.jpg', '48x72')
    // The second picture is carried inside the first one's bytes: a whole
    // `data` box, so that once the first box's size is cut back to its own
    // picture, what is left over inside the `covr` is a second entry.
    const secondBox = new Uint8Array(16 + second.bytes.length)
    secondBox.set(put32(secondBox.length), 0)
    secondBox.set(new TextEncoder().encode('data'), 4)
    secondBox.set(put32(13), 8)
    secondBox.set(second.bytes, 16)
    const joined = new Uint8Array(first.bytes.length + secondBox.length)
    joined.set(first.bytes, 0)
    joined.set(secondBox, first.bytes.length)
    const path = await filmWith('two.m4v', { kind: 'jpeg', bytes: joined })

    const bytes = new Uint8Array(await readFile(path))
    const data = locate(bytes, 'moov', 'udta', 'meta', 'ilst', 'covr', 'data')
    // Sanity: nothing has been cut yet, so the first entry holds both.
    expect((await readArtwork(path, localHost()))?.bytes.length).toBe(joined.length)
    await localHost().writeRange(path, data.start, put32(16 + first.bytes.length))

    const read = await readArtwork(path, localHost())
    expect([...read!.bytes]).toEqual([...first.bytes])
  })

  it('returns nothing for a file with no moov at all', async () => {
    const path = join(dir, 'film.mkv')
    await run(FFMPEG!, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=64x48:rate=5', '-c:v', 'libx264', '-y', path])
    expect(await readArtwork(path, localHost())).toBeUndefined()
  })

  it('returns nothing when a data box claims more than the atom holds', async () => {
    const path = await filmWith('liar.m4v', await picture('b.jpg', '64x96'))
    expect(await readArtwork(path, localHost())).toBeDefined()

    const bytes = new Uint8Array(await readFile(path))
    const data = locate(bytes, 'moov', 'udta', 'meta', 'ilst', 'covr', 'data')
    await localHost().writeRange(path, data.start, put32(data.size + 1000))

    expect(await readArtwork(path, localHost())).toBeUndefined()
  })

  it('reads far less than the whole header', async () => {
    // Ninety thousand tiny frames, every one a keyframe: sample tables are
    // most of what a header is, and this makes them most of this one.
    const art = await picture('c.jpg', '200x300')
    const path = await filmWith('long.m4v', art, 'testsrc=duration=3600:size=16x16:rate=25', ['-g', '1'])

    const bytes = new Uint8Array(await readFile(path))
    const moov = locate(bytes, 'moov')
    // The fixture has to be what the test claims, or it proves nothing.
    expect(moov.size).toBeGreaterThan(256 * 1024)

    const lengths: number[] = []
    const inner = localHost()
    const counting: Pick<RepairHost, 'stat' | 'readRange'> = {
      stat: (p) => inner.stat(p),
      async readRange(p, offset, length) {
        lengths.push(length)
        return inner.readRange(p, offset, length)
      }
    }
    const read = await readArtwork(path, counting)
    expect([...read!.bytes]).toEqual([...art.bytes])

    const total = lengths.reduce((sum, one) => sum + one, 0)
    // The picture itself is part of what is read, so the bound is the
    // picture plus a handful of box headers — and nowhere near the header.
    expect(total).toBeLessThan(art.bytes.length + 4096)
    expect(total).toBeLessThan(moov.size / 2)
  // Encoding ninety thousand frames takes seconds here and longer on a loaded
  // runner; the default five-second limit is not room enough.
  }, 30_000)
})
