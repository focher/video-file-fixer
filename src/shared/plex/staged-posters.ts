/**
 * The hidden pictures a session leaves behind when it does not get to finish.
 *
 * A picture found for a file, or pasted onto one, is written beside the
 * media as `.<name>.artwork.jpg` and removed when the repair carrying it
 * ends — whichever way it ends. `posterStore` is the one exit, and it
 * listed "the whole app being shut down" among the ways through it. That
 * was the one way it was not: the store is a Map in a window, and quitting
 * takes the Map and leaves the file.
 *
 * So the store's list is written down as it changes, and swept at the next
 * launch. There is no ambiguity about what is on it by then. The reason a
 * sweep of the library *folder* could never work is that a picture waiting
 * on an unsaved paste looks exactly like an orphan — but an unsaved paste
 * lives in window state, and a list read at launch is a list from a session
 * whose window is gone. Every path on it is an orphan.
 *
 * The list is a file on disk, which means something else can corrupt it, so
 * nothing is removed without the name being checked first. A sweep that
 * deletes whatever it is handed is a sweep that deletes a film.
 */

import type { RepairHost } from '../host.js'

/** Where the list is kept, in the app's own data directory. */
export const STAGED_POSTERS_FILE = 'staged-artwork'

/**
 * The name `stagedArtworkPathFor` gives, and nothing else.
 *
 * A leading dot, the media file's whole name, `.artwork`, and one of the two
 * extensions a file can actually carry. Written as one expression rather
 * than derived from that function because it is a guard against that
 * function's output arriving wrong — reusing the thing being checked would
 * make the check agree with whatever it was handed.
 */
const STAGED_ARTWORK_NAME = /^\..+\.artwork\.(jpg|png)$/

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

export function isStagedArtworkName(path: string): boolean {
  return STAGED_ARTWORK_NAME.test(baseName(path))
}

/**
 * Remove the pictures a previous session staged and never got to clear up.
 *
 * Never throws, and never reports a path it did not actually remove: the
 * caller writes the shortened list back, and a file reported as gone that is
 * still there would be dropped off the list and then leak for good.
 */
export async function sweepStagedPosters(
  paths: readonly string[],
  host: Pick<RepairHost, 'stat' | 'remove'>
): Promise<string[]> {
  const removed: string[] = []
  for (const path of paths) {
    if (!isStagedArtworkName(path)) continue
    const stat = await host.stat(path).catch(() => undefined)
    if (!stat || stat.isDirectory) continue
    try {
      await host.remove(path)
    } catch {
      continue
    }
    removed.push(path)
  }
  return removed
}
