/**
 * Pure helpers for the renderer's stored library: which stored files a scan
 * shows to be gone, what the search box matches, and what the queue has just
 * learned that the table does not know yet.
 */

import type { AnalysisResult, MediaFile } from './types.js'

/** Whether `path` is `root` itself or somewhere beneath it. */
export function isWithin(path: string, root: string): boolean {
  if (path === root) return true
  const separator = root.includes('\\') && !root.includes('/') ? '\\' : '/'
  const prefix = root.endsWith(separator) ? root : `${root}${separator}`
  return path.startsWith(prefix)
}

/**
 * The paths a finished scan shows to be gone: stored under one of the scanned
 * folders (or equal to a scanned file) but no longer found by the walk.
 *
 * A cancelled scan proves nothing about the files it did not reach, so it
 * removes nothing.
 */
export function stalePaths(
  stored: Iterable<string>,
  inputPaths: string[],
  foundPaths: string[],
  cancelled: boolean
): string[] {
  if (cancelled) return []
  const found = new Set(foundPaths)
  const stale: string[] = []
  for (const path of stored) {
    if (found.has(path)) continue
    if (inputPaths.some((root) => isWithin(path, root))) stale.push(path)
  }
  return stale
}

/**
 * Whether a row matches the search box. Every whitespace-separated word must
 * appear somewhere in the path, ignoring case, so "alien 1979" finds
 * ".../Movies/Alien (1979)/Alien (1979).m4v".
 */
export function matchesSearch(path: string, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = path.toLowerCase()
  return words.every((word) => haystack.includes(word))
}

/**
 * The probes a batch of jobs brought back, for the rows they belong to.
 *
 * Every file is probed again on its way into the queue, and that probe is
 * newer than the one its row was built from — often by a whole repair. Thrown
 * away, as it used to be, a file fixed in an earlier run goes on being listed
 * as needing the fix it has already had: queued again, skipped again with
 * "nothing to change" printed underneath the blocker the table still shows.
 *
 * Only the probe is taken, never the verdict. Verdicts depend on settings and
 * are recomputed from the probe, and a job queued from the metadata screen is
 * analysed with an edit applied that the file does not yet have — so its plan
 * describes a file that does not exist, while its probe is the file as it
 * really is.
 *
 * Rows the library no longer holds are left out: a list cleared while a batch
 * was being queued stays cleared.
 */
export function probesWorthKeeping(
  jobs: { sourcePath: string; analysis?: AnalysisResult }[],
  isKnown: (path: string) => boolean
): { path: string; file: MediaFile }[] {
  const byPath = new Map<string, MediaFile>()
  for (const job of jobs) {
    const probed = job.analysis?.file
    if (!probed) continue
    if (!isKnown(job.sourcePath)) continue
    // Keyed by the row it belongs to, not by the probe's own idea of its path,
    // so a job whose output goes elsewhere still corrects the row it came from.
    byPath.set(job.sourcePath, probed)
  }
  return [...byPath].map(([path, file]) => ({ path, file }))
}

/** The file name's extension, lower case and without its dot; '' when it has none. */
function extensionOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/** The extension list as Settings holds it, normalised for comparing. */
function scannedExtensions(extensions: string[]): Set<string> {
  return new Set(extensions.map((extension) => extension.trim().replace(/^\./, '').toLowerCase()).filter(Boolean))
}

/**
 * The picked files whose type the scan will not look at.
 *
 * The file picker deliberately shows every file: a folder of `.avi` is worth
 * being able to point at, and a picker that greys them out says nothing about
 * why. The scan then keeps only the extensions named in Settings — silently,
 * because for a folder of ten thousand files silence is the only sane answer.
 * For a file somebody chose by hand it reads as the button being broken: the
 * dialog opens, the file is picked, and the list does not change.
 *
 * So the picked paths are checked here, before the scan, and what it would
 * drop is said out loud instead.
 */
export function unsupportedPicks(paths: string[], extensions: string[]): string[] {
  const scanned = scannedExtensions(extensions)
  // An empty list is a setting nobody has filled in, not a refusal of
  // everything: the scan is what decides then, exactly as it did before.
  if (scanned.size === 0) return []
  return paths.filter((path) => !scanned.has(extensionOf(path)))
}

/** "mkv, m4v and mp4", for saying a list out loud. */
export function listOut(items: string[]): string {
  if (items.length === 0) return ''
  if (items.length === 1) return items[0]
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

/**
 * What to tell somebody who picked files the scan will not look at.
 *
 * Names the files, says what is scanned, and says where the list lives — the
 * three things needed to either accept the answer or change it. The names are
 * the file names rather than the whole paths: they were just chosen in a
 * picker, so where they are is not in question.
 */
export function unsupportedPickMessage(refused: string[], extensions: string[]): string {
  const names = refused.map((path) => path.split(/[\\/]/).pop() ?? path)
  const shown = names.slice(0, 8)
  const rest = names.length - shown.length
  const head =
    names.length === 1
      ? `“${names[0]}” is not one of the file types being scanned, so it was not added.`
      : `${names.length} of the files you picked are not file types being scanned, so they were not added:` +
        `\n\n${shown.join('\n')}${rest > 0 ? `\n…and ${rest} more` : ''}`
  const scanned = [...scannedExtensions(extensions)]
  const theirs = [...new Set(refused.map(extensionOf).filter(Boolean))]
  const settings =
    theirs.length > 0
      ? ` Add ${listOut(theirs)} to that list if you want ${theirs.length === 1 ? 'it' : 'them'} looked at.`
      : ''
  return `${head}\n\nSettings, under Advanced, lists the extensions that are scanned: ${listOut(scanned)}.${settings}`
}
