/**
 * The picture a file carries, whatever container it is in.
 *
 * There are two readers and they have nothing in common: an MP4 keeps its
 * poster in a `covr` atom inside `moov`, a Matroska file keeps it as an
 * attachment named `cover.jpg`. Both are near the front and both are read by
 * range reads, and that is the end of the resemblance — so they are separate
 * modules, and this is the one place that decides which of them is being
 * asked.
 *
 * It exists because the panes had been asking `readArtwork` directly. That
 * function answers for MP4 and answers *nothing* for everything else, which
 * is indistinguishable from "this file has no picture" — so every MKV in the
 * library, which for a Plex library is most of them, drew the empty slot and
 * the caption under it. The container is the reader's business, not the
 * caller's; a pane should be able to ask what a file carries.
 */

import type { RepairHost } from '../host.js'
import { readArtwork, type Artwork } from './itunes-atoms.js'
import { readMatroskaArtwork } from './matroska-artwork.js'

/**
 * Containers whose embedded picture can be read without decoding the file.
 *
 * `.webm` is Matroska under another name and the same reader answers for it.
 * Anything not named here reads as no picture, which it was already doing —
 * the difference is that it now costs no reads to find that out.
 */
const MATROSKA = new Set(['.mkv', '.mka', '.webm'])
const ISO_BASE = new Set(['.m4v', '.mp4', '.mov', '.m4a'])

/** This app's own extension arithmetic: platform-blind, and lowercased. */
function extensionOf(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  const name = cut < 0 ? path : path.slice(cut + 1)
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot).toLowerCase()
}

/** Whether asking this file is worth a single read. */
export function canReadEmbeddedArtwork(path: string): boolean {
  const extension = extensionOf(path)
  return MATROSKA.has(extension) || ISO_BASE.has(extension)
}

/**
 * The picture this file carries, or nothing.
 *
 * Nothing is the ordinary answer: a file with no poster, a container neither
 * reader understands, a header that does not hold up, a share that went
 * away. None of them is an error and none of them is worth one — a pane
 * opened to read the track list does not fail over a thumbnail.
 */
export async function readEmbeddedArtwork(
  path: string,
  host: Pick<RepairHost, 'stat' | 'readRange'>
): Promise<Artwork | undefined> {
  const extension = extensionOf(path)
  if (MATROSKA.has(extension)) return readMatroskaArtwork(path, host)
  if (ISO_BASE.has(extension)) return readArtwork(path, host)
  return undefined
}
