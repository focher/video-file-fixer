/**
 * A picture somebody pastes in by hand.
 *
 * The ladder in `library-artwork.ts` finds a poster by looking — at the
 * folder, then at Apple, then at a database. This is the other way a file
 * gets one: a viewer has the picture already, on the clipboard, and says so.
 *
 * It deliberately stops at the same place the ladder stops. The bytes are
 * written to a hidden file beside the media and the *path* is what goes on
 * to `MetadataEdit.artworkPath`, so from there on a pasted picture and a
 * found one are the same thing and every guard already built applies to
 * both — the runner's "is it still there", the empty-file check, the refusal
 * to copy a film for a picture that went missing.
 *
 * Nothing here throws. A paste is a nicety, and the worst a bad one may do
 * is say why it was refused.
 *
 * It differs from the ladder in one way, and only one. The ladder returning
 * nothing is silence by design: it ran on its own, nobody asked, and a file
 * with no neighbours is the ordinary case rather than a fault. A paste is a
 * deliberate act, so every refusal here carries a sentence saying which
 * refusal it was — including the one the ladder treats as a shrug, a write
 * that would not go through.
 */

import type { HostPaths } from '../host.js'
import { type Artwork, sniffArtwork } from './itunes-atoms.js'
import { stagedArtworkPathFor } from './library-artwork.js'

/**
 * The most a pasted picture may be.
 *
 * A poster is a few hundred kilobytes. This is not a guess at what ffmpeg
 * will take — it will take far more — but a guard on the one input to this
 * app that arrives with no size known in advance: a clipboard can hold a
 * scanned page at 600dpi, and writing that beside somebody's film and then
 * muxing it into the header is not what they meant by "paste the poster".
 */
export const ARTWORK_CEILING_BYTES = 8 * 1024 * 1024

/**
 * Why a paste was refused, in the words the dialog shows.
 *
 * Written out here rather than at the point of refusal so that the test can
 * pin the sentence and the screen cannot drift from it — and so that the
 * "not an image" case can never be worded as an empty clipboard. macOS puts
 * a picture copied out of several apps on the clipboard as TIFF, which is a
 * perfectly real picture that this refuses; telling somebody their clipboard
 * was empty when they had just copied something is the one answer that sends
 * them looking in the wrong place.
 */
export const ARTWORK_REFUSED = {
  empty: 'There is no picture on the clipboard.',
  notAnImage:
    'What is on the clipboard is not a JPEG or a PNG, and those are the only two a file can carry. ' +
    'A picture copied out of some apps arrives as TIFF, which is neither — save it as a JPEG or a PNG first.',
  // Built from the constant the check uses, so the sentence cannot come to
  // name a ceiling that is no longer the ceiling.
  tooBig: `That picture is larger than ${ARTWORK_CEILING_BYTES / 1024 / 1024} MiB, which is the most that can be carried in.`,
  notStaged: 'That picture could not be written down beside the file, so nothing has changed.',
  notCopied: 'That picture could not be put on the clipboard.',
  /*
   * The button could not look, which is not the same as there being nothing
   * to find — and saying the clipboard was empty sends somebody off to copy
   * the picture again, which will not help, instead of to the one route
   * that will. `navigator.clipboard.read()` needs a permission WKWebView
   * grants unevenly and a gesture it does not always recognise; the paste
   * event has neither requirement.
   */
  notRead: 'The clipboard could not be read — this system may not allow it. Press ⌘V instead, which usually works where the button does not.',
  /** The item was there and would not come out of the clipboard as bytes. */
  notTaken: 'That picture could not be read off the clipboard.'
} as const

/** A picture taken off the clipboard, or the reason it was not. */
export type PastedArtwork = { artwork: Artwork } | { problem: string }

/**
 * Whether bytes off the clipboard may become a file's picture.
 *
 * Three refusals, in the order that makes each message true of the thing it
 * is refusing. Nothing at all comes first, because a zero-length read sniffs
 * as "not an image" and would otherwise be reported as the wrong fault. The
 * ceiling comes last, because "that picture is larger than" is a sentence
 * about a picture, and something that is not one should not be described as
 * a big one.
 */
export function acceptPastedArtwork(bytes: Uint8Array | undefined): PastedArtwork {
  if (!bytes || bytes.length === 0) return { problem: ARTWORK_REFUSED.empty }
  const sniffed = sniffArtwork(bytes)
  if (!sniffed) return { problem: ARTWORK_REFUSED.notAnImage }
  if (bytes.length > ARTWORK_CEILING_BYTES) return { problem: ARTWORK_REFUSED.tooBig }
  return { artwork: sniffed }
}

/**
 * Which of the two clipboard controls the artwork slot offers for a file.
 *
 * The two are asked different questions, because they are different acts.
 * Copy reads bytes the screen already has and puts them somewhere else;
 * nothing about the file changes and nothing is written anywhere. Paste
 * writes a picture down and puts it on an edit. So the conditions are not
 * the same condition, and bundling them would cost one of them somewhere it
 * works perfectly well.
 */
export function artworkControls(
  /** Whether the container has anywhere to put a picture at all. */
  canCarry: boolean,
  /** Whether the file has one now, which is the only thing there is to copy. */
  hasPicture: boolean,
  /**
   * Whether this screen's answer is a write to this very file.
   *
   * False for the arrivals dialog, which is the same screen pointed at a
   * file somebody else still owns. It says so in as many words — "nothing is
   * written to the file that arrived; it is left exactly where it is" — and
   * the details it collects are used by a conversion written somewhere else
   * entirely. A pasted picture is inert there besides: nothing in the
   * conveyor reads `artworkPath`.
   */
  writesToThisFile: boolean
): { copy: boolean; paste: boolean } {
  /*
   * Neither, where there is nowhere to put one. Matroska has no `covr`: a
   * paste there would stage a poster, plan a repair that copies the whole
   * film, and write nothing into it.
   */
  if (!canCarry) return { copy: false, paste: false }
  /*
   * Copy wherever there is something to copy, including on a screen that
   * writes nothing — looking at what arrived and taking its picture out is
   * a real thing to want, and it breaks no promise to anybody. A disabled
   * button on an empty slot would be one more thing to read and decide
   * about on a screen that already has two, so it is absent rather than
   * greyed.
   *
   * Paste only where the answer lands on this file. Everywhere else it is
   * the whole point of the control: the file with no picture is exactly the
   * file somebody wants to give one to, and the one the ladder most often
   * comes back empty for.
   */
  return { copy: hasPicture, paste: writesToThisFile }
}

/** What a host must be able to do for a pasted picture to be written down. */
export interface PasteHost {
  paths: HostPaths
  writeFile: (path: string, bytes: Uint8Array) => Promise<void>
}

/** Where a pasted picture ended up, or why it did not. */
export type StagedPaste = { path: string } | { problem: string }

/**
 * Write a pasted picture down beside the media, and hand back its path.
 *
 * The same hidden file beside the same media file the ladder uses, by the
 * same name, because there is one mechanism for a staged poster and not two:
 * whoever cleans one up cleans up the other.
 *
 * The name is the media file's whole name, extension included, so each file
 * in a folder has one of its own — `Dune (2021).m4v` and `Dune (2021).mp4`
 * do not share. What the two halves of the app *do* share is the name for
 * one media file, and that is now a thing to be careful of rather than a
 * convenience: a run over a selection asks `PosterStore.spokenFor` before
 * it stages, and leaves a file alone when a picture is already waiting
 * there, because that picture is one somebody chose.
 *
 * The path is handed back only once the bytes are in it, for the reason the
 * ladder gives: a repair pointed at a file that is not there degrades to no
 * picture, which is correct, but handing the path over before the write
 * would make that the normal case rather than the unlucky one.
 */
export async function stagePastedArtwork(host: PasteHost, filePath: string, artwork: Artwork): Promise<StagedPaste> {
  const path = stagedArtworkPathFor(filePath, artwork.kind, host.paths)
  try {
    await host.writeFile(path, artwork.bytes)
  } catch {
    // A read-only volume, a share that went away, a disk with no room. The
    // ladder shrugs at this; a paste says so, because somebody is waiting to
    // see their picture appear and an empty slot is not an answer.
    return { problem: ARTWORK_REFUSED.notStaged }
  }
  return { path }
}
