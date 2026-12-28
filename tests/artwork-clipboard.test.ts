/**
 * Copying a picture out of a file, and pasting one in.
 *
 * The ladder finds a poster by looking. This is the other way a file gets
 * one: somebody already has the picture and says so. The thing that makes it
 * safe is that it stops where the ladder stops — bytes written to a hidden
 * file beside the media, the *path* put on `MetadataEdit.artworkPath` — so
 * from there on a pasted picture and a found one are indistinguishable and
 * every guard already built applies to both.
 *
 * What is pinned here:
 *
 *   - **Which controls appear.** Neither where the container has nowhere to
 *     put a picture; Paste on the empty slot, which is the case it exists
 *     for; no Copy there, because there is nothing to copy.
 *   - **What is refused, and in what words.** Not a picture, nothing at all,
 *     and past the ceiling. The words matter as much as the refusal: macOS
 *     hands a great many pasted pictures over as TIFF, and telling somebody
 *     their clipboard was empty when they had just copied something sends
 *     them looking in the wrong place entirely.
 *   - **That it becomes a path like any other**, written down before the
 *     path is handed over.
 *   - **That the preview releases its object URL.** The dialog does not make
 *     one; it hands the bytes to `Artwork`, which makes and revokes it in a
 *     single effect keyed on those bytes. Pinned including the dependency
 *     array, because an effect that never re-runs never revokes either, and
 *     that failure is invisible to any test that only looks for the call.
 *
 * The two components cannot be rendered here — this suite runs under node
 * with no DOM — so the parts worth testing properly live in `pasted-artwork`
 * and are tested directly, and the source is read as text only to pin the
 * wiring that connects them.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ARTWORK_CEILING_BYTES,
  ARTWORK_REFUSED,
  acceptPastedArtwork,
  artworkControls,
  stagePastedArtwork
} from '@shared/plex/pasted-artwork.js'
import { localHost } from './node-host.js'

const dialogSource = await readFile(
  fileURLToPath(new URL('../src/renderer/src/components/MetadataDialog.tsx', import.meta.url)),
  'utf8'
)
const appSource = await readFile(
  fileURLToPath(new URL('../src/renderer/src/App.tsx', import.meta.url)),
  'utf8'
)
const artworkSource = await readFile(
  fileURLToPath(new URL('../src/renderer/src/components/Artwork.tsx', import.meta.url)),
  'utf8'
)

let dir: string

/** A JPEG as far as anything that sniffs it is concerned, of whatever length. */
function jpegOf(length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  bytes.set([0xff, 0xd8, 0xff])
  return bytes
}

/** A PNG the same way. */
function pngOf(length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  bytes.set([0x89, 0x50, 0x4e, 0x47])
  return bytes
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-paste-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('copying a picture out and pasting one in', () => {
  it('offers copy and paste only where the container can carry a picture', () => {
    // Matroska: no `covr`, nowhere to put one, so neither control is a
    // truthful offer however much picture there is to copy.
    expect(artworkControls(false, true, true)).toEqual({ copy: false, paste: false })
    expect(artworkControls(false, false, true)).toEqual({ copy: false, paste: false })
    // MP4, with a picture in it: both.
    expect(artworkControls(true, true, true)).toEqual({ copy: true, paste: true })

    // And the dialog asks that question rather than answering it again: the
    // container test it already had, whether the `covr` read came back, and
    // whether this screen's answer is a write to this file at all.
    expect(dialogSource).toContain(
      'const controls = artworkControls(canCarryArtwork, carried !== undefined, intent === undefined)'
    )
  })

  it('offers paste on a file that has no picture', () => {
    // The whole point. A file with nothing in its slot is the file somebody
    // most wants to give a picture to, and the one the ladder most often
    // comes back empty for.
    expect(artworkControls(true, false, true).paste).toBe(true)
    expect(dialogSource).toContain('{controls.paste ? (')
    expect(dialogSource).toContain('Paste')
  })

  it('offers no copy on a file that has no picture', () => {
    expect(artworkControls(true, false, true).copy).toBe(false)
    expect(dialogSource).toContain('{controls.copy ? (')
    // Not a disabled button: absent. The slot already says "No picture".
    expect(dialogSource).not.toContain('disabled={!carried}')
  })

  it('offers no paste in the arrivals dialog, where nothing is written to the file', () => {
    /*
     * The same screen, pointed at a file somebody else still owns. It makes
     * the promise itself, in the note under its one button: "nothing is
     * written to the file that arrived; it is left exactly where it is."
     * Staging a poster beside that file would break it in the one place it
     * is made — and the paste would be inert anyway, because nothing in the
     * conveyor reads `artworkPath`.
     */
    expect(artworkControls(true, true, false).paste).toBe(false)
    expect(artworkControls(true, false, false).paste).toBe(false)

    /*
     * Copy is untouched, and that is the point of the distinction. It reads
     * bytes the screen already holds and puts them on the clipboard: nothing
     * is written, no promise is broken, and looking at what arrived and
     * taking its picture out is a real thing to want to do.
     */
    expect(artworkControls(true, true, false).copy).toBe(true)

    // The ⌘V route is held to the same answer, rather than being a second
    // door into the thing the button no longer offers.
    expect(dialogSource).toContain('if (!controls.paste) return')
  })

  it('refuses bytes that are not an image, and says so', () => {
    // A TIFF, which is what macOS puts on the clipboard for a picture copied
    // out of a good many apps. It is refused — `sniffArtwork` knows two
    // formats and a file can carry two formats — but it is emphatically not
    // an empty clipboard, and must not be reported as one.
    const tiff = new Uint8Array([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08])
    const refused = acceptPastedArtwork(tiff)
    expect(refused).toEqual({
      problem:
        'What is on the clipboard is not a JPEG or a PNG, and those are the only two a file can carry. ' +
        'A picture copied out of some apps arrives as TIFF, which is neither — save it as a JPEG or a PNG first.'
    })
    expect(refused).not.toEqual({ problem: ARTWORK_REFUSED.empty })
  })

  it('says a clipboard it could not read is not a clipboard with nothing in it', () => {
    /*
     * The button needs a permission WKWebView grants unevenly, so "could not
     * look" is commoner here than "looked and found nothing" — and reported
     * as an empty clipboard it sends somebody off to copy the picture again,
     * which cannot possibly help. It points at ⌘V instead, which needs no
     * permission.
     */
    expect(ARTWORK_REFUSED.notRead).toBe(
      'The clipboard could not be read — this system may not allow it. ' +
        'Press ⌘V instead, which usually works where the button does not.'
    )
    expect(ARTWORK_REFUSED.notRead).not.toBe(ARTWORK_REFUSED.empty)
    expect(dialogSource).toContain('setPasteProblem(ARTWORK_REFUSED.notRead)')

    // And the ⌘V route's own failure: the item was plainly there and would
    // not come out as bytes, which is untrue to call an empty clipboard
    // twice over.
    expect(ARTWORK_REFUSED.notTaken).toBe('That picture could not be read off the clipboard.')
    expect(dialogSource).toContain('.catch(() => setPasteProblem(ARTWORK_REFUSED.notTaken))')
    expect(dialogSource).not.toContain('ARTWORK_REFUSED.empty)')
  })

  it('refuses an empty clipboard read, and says so', () => {
    // Nothing on the clipboard at all, and an image item that turned out to
    // hold no bytes. Both are "no picture", and both are checked before the
    // sniff — zero bytes sniff as "not an image", and reporting a format
    // complaint about nothing at all is the wrong fault.
    expect(acceptPastedArtwork(undefined)).toEqual({ problem: 'There is no picture on the clipboard.' })
    expect(acceptPastedArtwork(new Uint8Array(0))).toEqual({ problem: 'There is no picture on the clipboard.' })
  })

  it('refuses a picture past the ceiling, and names the ceiling', () => {
    expect(ARTWORK_CEILING_BYTES).toBe(8 * 1024 * 1024)
    // Built from the constant rather than typed out beside it, so the
    // sentence cannot come to name a ceiling that is no longer the ceiling.
    expect(ARTWORK_REFUSED.tooBig).toContain(`${ARTWORK_CEILING_BYTES / 1024 / 1024} MiB`)
    // A real JPEG, one byte over.
    expect(acceptPastedArtwork(jpegOf(ARTWORK_CEILING_BYTES + 1))).toEqual({
      problem: 'That picture is larger than 8 MiB, which is the most that can be carried in.'
    })
    // Exactly the ceiling is not past it. Compared field by field rather
    // than deep-equal: two eight-megabyte arrays take vitest twelve seconds
    // to walk, for an assertion that is about the length and nothing else.
    const atCeiling = acceptPastedArtwork(jpegOf(ARTWORK_CEILING_BYTES))
    expect('problem' in atCeiling).toBe(false)
    expect('artwork' in atCeiling && atCeiling.artwork.kind).toBe('jpeg')
    expect('artwork' in atCeiling && atCeiling.artwork.bytes.length).toBe(ARTWORK_CEILING_BYTES)
  })

  it('puts a pasted picture on the edit as a path, like any other', async () => {
    const host = localHost()
    const film = join(dir, 'Heat (1995).m4v')
    await writeFile(film, 'not really a film')

    const staged = await stagePastedArtwork(host, film, { bytes: pngOf(64), kind: 'png' })

    // The same hidden file beside the same media the ladder stages into, by
    // the same name: one mechanism for a staged poster, not two.
    expect(staged).toEqual({ path: join(dir, '.Heat (1995).m4v.artwork.png') })
    // And the bytes are in it before the path is handed back, so a repair is
    // never pointed at a file that does not exist yet.
    expect(new Uint8Array(await readFile(join(dir, '.Heat (1995).m4v.artwork.png')))).toEqual(pngOf(64))

    // A JPEG goes to the other extension, as the ladder's does.
    const other = await stagePastedArtwork(host, film, { bytes: jpegOf(32), kind: 'jpeg' })
    expect(other).toEqual({ path: join(dir, '.Heat (1995).m4v.artwork.jpg') })

    // A volume that will not take it says so rather than shrugging: a paste
    // is a deliberate act and an unexplained empty slot is not an answer.
    const refused = await stagePastedArtwork(
      { paths: host.paths, writeFile: async () => Promise.reject(new Error('read-only volume')) },
      film,
      { bytes: pngOf(64), kind: 'png' }
    )
    expect(refused).toEqual({
      problem: 'That picture could not be written down beside the file, so nothing has changed.'
    })

    // And the path is what reaches the writer, on the field the ladder's own
    // answer uses, so every guard downstream applies to both alike.
    expect(dialogSource).toContain('...(pastedPath ? { artworkPath: pastedPath } : {}),')
  })

  it('throws a staged picture away when the row it was for has gone', () => {
    /*
     * The dialog stops owning the picture the moment it hands the edit over,
     * on the understanding that a repair now does. `applyMetadata` has one
     * path where no repair ever will — the row was rescanned, removed or
     * unmounted between the dialog opening and Save — and without this the
     * hidden file stays beside the film with nothing left that knows it is
     * there.
     */
    expect(appSource).toContain('if (edits.artworkPath) window.videofilefixer.metadata.dropArtwork(edits.artworkPath)')
    // And in the early return itself, not somewhere later that a row which
    // has gone never reaches. `applyMetadata` is sliced out by name, because
    // several callbacks in this file look a row up the same way.
    const from = appSource.indexOf('const applyMetadata = useCallback(')
    expect(from, 'expected to find applyMetadata').toBeGreaterThan(-1)
    const body = appSource.slice(from, appSource.indexOf('\n  }, [absorbProbes])', from))
    const guard = body.indexOf('window.videofilefixer.metadata.dropArtwork(edits.artworkPath)')
    const enqueue = body.indexOf('window.videofilefixer.jobs.enqueue')
    expect(guard, 'the picture is thrown away inside applyMetadata').toBeGreaterThan(-1)
    expect(enqueue, 'the premise: applyMetadata is what queues the repair').toBeGreaterThan(-1)
    expect(guard, 'on the way out, before anything is queued').toBeLessThan(enqueue)

    /*
     * And the other way a repair never takes ownership: the queue comes
     * back short. `jobs.enqueue` reports a file it could not probe as
     * refused and returns without a job for it, which leaves the staged
     * picture with nobody to remove it — and, since a run over a selection
     * asks whether a picture is already waiting before it stages one, with
     * that file reported `spoken-for` for the rest of the session. The run
     * over a selection has this guard; this is the same one.
     */
    expect(body).toContain('if (edits.artworkPath && !queued.some((job) => job.sourcePath === path)) {')
    const short = body.indexOf('!queued.some((job) => job.sourcePath === path)')
    expect(short, 'the short-queue guard is inside applyMetadata').toBeGreaterThan(-1)
    expect(short, 'and after the queue, which is the only thing that can answer short').toBeGreaterThan(enqueue)
    // In a `finally`, so a queue that threw drops the picture too.
    expect(body.slice(enqueue, short)).toContain('} finally {')
  })

  it('revokes the object URL it made for a pasted preview', () => {
    // The dialog makes no URL of its own. It holds the pasted bytes in state
    // and hands them to `Artwork`, which is the one place in the app that
    // owns an object URL's life.
    expect(dialogSource).not.toContain('createObjectURL')
    expect(dialogSource).toContain('<Artwork artwork={pasted} label="What would be written" />')

    // Made and revoked in one effect, keyed on the bytes. The dependency
    // array is pinned with the cleanup and not separately from it: an effect
    // that never re-runs never revokes the URL it is replacing, and a test
    // that only looks for `revokeObjectURL` stays green through exactly that
    // mistake.
    expect(artworkSource).toContain(
      [
        '    const made = URL.createObjectURL(blob)',
        '    setUrl(made)',
        '    return () => {',
        '      URL.revokeObjectURL(made)',
        '    }',
        '  }, [artwork])'
      ].join('\n')
    )
  })
})
