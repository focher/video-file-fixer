/**
 * A film over four gigabytes, whose header sits behind the film.
 *
 * Both halves of that sentence are ordinary. Past `0xffffffff` bytes a single
 * `mdat` has to write its length in the extended 64-bit field, which is every
 * 4K remux and most 1080p ones; and `moov` sits at the back of any file
 * `mp4tags` has touched and of ffmpeg's own output without faststart.
 *
 * Together they used to be invisible. The box walk refused any size whose
 * high word was set, so it stopped at `mdat` and never reached `moov` — and
 * `readArtwork` and `readFreeformTags`, which are what every pane and the
 * whole sibling scan read through, answered "nothing is here" for the file.
 * ffprobe parses the file properly and had no such trouble, so a pane would
 * list the cover-art stream and show the blank box beside it.
 *
 * The host here is synthetic on purpose: the defect is about a length that
 * cannot be reached by writing one, and five gigabytes of zeroes on disk
 * would test the same arithmetic far more slowly.
 */

import { describe, expect, it } from 'vitest'
import { readArtwork, readFreeformTags } from '../src/shared/plex/itunes-atoms.js'
import type { RepairHost } from '../src/shared/host.js'

const encoder = new TextEncoder()

function box(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length)
  new DataView(out.buffer).setUint32(0, out.length)
  out.set(encoder.encode(type), 4)
  out.set(payload, 8)
  return out
}

/** One `©nam`-style entry: the atom, holding a `data` box with its text. */
function textAtom(type: string, value: string): Uint8Array {
  const text = encoder.encode(value)
  const payload = new Uint8Array(8 + text.length)
  // Type 1 is UTF-8; the four bytes after it are the locale, always zero.
  new DataView(payload.buffer).setUint32(0, 1)
  payload.set(text, 8)
  return box(type, box('data', payload))
}

function artworkAtom(bytes: Uint8Array): Uint8Array {
  const payload = new Uint8Array(8 + bytes.length)
  // Type 13 is JPEG.
  new DataView(payload.buffer).setUint32(0, 13)
  payload.set(bytes, 8)
  return box('covr', box('data', payload))
}

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x11, 0x22, 0x33, 0x44])

/**
 * A host serving `ftyp`, then one `mdat` of `filmBytes`, then the header.
 *
 * Only the three regions that hold anything are materialised; the film itself
 * is read as zeroes, which is all the walk ever asks of it — it steps over
 * `mdat` by its length and never reads a byte of it.
 */
function filmWithHeaderAtTheBack(filmBytes: number): RepairHost {
  const ilst = box('ilst', new Uint8Array([...textAtom('©nam', 'Dune'), ...artworkAtom(JPEG)]))
  // `meta` is a full box: four bytes of version and flags before its children.
  const meta = box('meta', new Uint8Array([0, 0, 0, 0, ...box('hdlr', new Uint8Array(24)), ...ilst]))
  const moov = box('moov', box('udta', meta))
  const ftyp = box('ftyp', encoder.encode('isom'))

  const mdatHeader = new Uint8Array(16)
  const view = new DataView(mdatHeader.buffer)
  // Size 1 means "the real length is the sixty-four bits after the type".
  view.setUint32(0, 1)
  mdatHeader.set(encoder.encode('mdat'), 4)
  view.setBigUint64(8, BigInt(filmBytes))

  const mdatStart = ftyp.length
  const moovStart = mdatStart + filmBytes
  const total = moovStart + moov.length

  const regions: { at: number; bytes: Uint8Array }[] = [
    { at: 0, bytes: ftyp },
    { at: mdatStart, bytes: mdatHeader },
    { at: moovStart, bytes: moov }
  ]

  return {
    async stat() {
      return { sizeBytes: total, mtimeMs: 0 }
    },
    async readRange(_path: string, at: number, length: number) {
      const out = new Uint8Array(Math.max(0, Math.min(length, total - at)))
      for (const region of regions) {
        for (let i = 0; i < region.bytes.length; i++) {
          const offset = region.at + i - at
          if (offset >= 0 && offset < out.length) out[offset] = region.bytes[i]
        }
      }
      return out
    }
  } as unknown as RepairHost
}

describe('a film whose header sits behind a 64-bit mdat', () => {
  // Under the limit the length fits the 32-bit field, which always worked;
  // it is here so a fix that breaks the ordinary file fails loudly.
  it('reads the picture out of a film under four gigabytes', async () => {
    const found = await readArtwork('film.m4v', filmWithHeaderAtTheBack(3_000_000_000))
    expect(found?.kind).toBe('jpeg')
    expect(found?.bytes).toEqual(JPEG)
  })

  it('reads the picture out of a film over four gigabytes', async () => {
    const found = await readArtwork('film.m4v', filmWithHeaderAtTheBack(5_000_000_000))
    expect(found?.kind).toBe('jpeg')
    expect(found?.bytes).toEqual(JPEG)
  })

  // The same walk, and so the same defect: it was never only about artwork.
  it('reads the tags out of a film over four gigabytes', async () => {
    const tags = await readFreeformTags('film.m4v', filmWithHeaderAtTheBack(5_000_000_000))
    expect(tags.artwork?.kind).toBe('jpeg')
  })

  /*
   * A length no number can count in bytes exactly is a corrupt header, and
   * the walk stops rather than stepping to an offset it cannot work out.
   * Pinned because the obvious fix — clamping — would read on from the wrong
   * place and report whatever happened to be there.
   */
  it('refuses a length past what can be counted exactly', async () => {
    const found = await readArtwork('film.m4v', filmWithHeaderAtTheBack(2 ** 60))
    expect(found).toBeUndefined()
  })
})
