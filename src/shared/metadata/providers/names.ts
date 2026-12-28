/**
 * Deciding that two systems are talking about the same download.
 *
 * The hard fact about Radarr, Sonarr and a watch folder is that nobody agrees
 * on where anything is. The download client writes `/downloads/complete/X`
 * inside a container; Radarr sees `/data/downloads/X`; this machine has the
 * same folder mounted at `/Volumes/MEDIA/seedbox/X`. Comparing the paths
 * compares three different answers to a question nobody asked.
 *
 * What every one of them does agree on is the *name* — the last thing the
 * download client was told to call it. It is in the queue as `outputPath` and
 * as the release title, in the history as `sourceTitle`, in the library as a
 * folder and a file, and on this machine as a folder and a file. So the name
 * is what is compared, with the punctuation that separates the words treated
 * as the noise it is: `Dune.2021.1080p.BluRay.x264-GROUP` and
 * `Dune 2021 1080p BluRay x264 GROUP` are one release written twice.
 *
 * Equality, not resemblance. Every comparison in here is exact once the
 * punctuation is normalised, because the result is treated downstream as the
 * service *stating* what a file is — the same standing a path match has — and
 * a resemblance is not a statement. Anything less certain than this belongs in
 * a search somebody confirms.
 */

import { foldAccents } from '../titles.js'

/**
 * Extensions stripped before comparing, so a file matches the folder it is in.
 *
 * Named rather than "whatever is after the last dot", which would turn
 * `Dune.2021` into `Dune` and match it against every other film of that name.
 */
const MEDIA_EXTENSIONS = new Set([
  'mkv', 'mp4', 'm4v', 'avi', 'mov', 'ts', 'm2ts', 'mts', 'wmv', 'mpg', 'mpeg',
  'flv', 'webm', 'ogm', 'divx', 'vob', 'iso', 'm4a', 'srt', 'ass', 'ssa', 'sub', 'idx'
])

function withoutExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return name
  return MEDIA_EXTENSIONS.has(name.slice(dot + 1).toLowerCase()) ? name.slice(0, dot) : name
}

/**
 * One name, with everything that is not a word taken out.
 *
 * Dots, dashes, underscores, brackets and runs of spaces all mean the same
 * thing in a release name: a gap between words. A path is reduced to its last
 * segment first, because that is the part two systems share.
 *
 * "Not a word" is a letter, digit or mark in any script, and not `[a-z0-9]`,
 * which it used to be. Twenty-six letters is not what a word is made of: a
 * series named in Cyrillic reduced to the empty string, and `sonarr.ts`
 * reads `wanted === '' ? []`, so Sonarr name matching returned *no matches
 * at all* for it — in the matching path, which is where a file gets
 * identified. Accents are folded for the same reason they are folded in
 * `titles.ts`: `Amélie` must not become `Aml ie`. Marks are kept rather than
 * discarded, because a dakuten or a matra is part of its word and not an
 * accent on it — `ゴジラ` and `コシラ` are two series, not one.
 *
 * **ASCII in, identical bytes out.** `foldAccents` only removes combining
 * marks in U+0300–U+036F, none of which is ASCII, and
 * `\p{Letter}\p{Number}\p{Mark}` is a superset of `a-z0-9` over the ASCII
 * range. A release name with nothing but
 * ASCII in it reduces exactly as it always did, which is the overwhelming
 * majority of them and is pinned by a test.
 */
export function normalizeName(raw: string | undefined): string {
  if (!raw) return ''
  const segments = raw.replace(/\\/g, '/').replace(/\/+$/, '').split('/')
  const last = segments[segments.length - 1] ?? ''
  return foldAccents(withoutExtension(last))
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}\p{Mark}]+/gu, ' ')
    .trim()
}

/**
 * Folder names that are where things are kept, not what they are called.
 *
 * Every path on this machine passes through two or three of these, and so
 * does every path on the service's. Matching on one would hand back whatever
 * happened to be filed under a folder of the same name somewhere else — and
 * it would do it with the confidence of a path match, which is the one kind
 * of wrong answer this whole file exists to avoid.
 */
const CONTAINERS = new Set([
  'downloads', 'download', 'complete', 'completed', 'incomplete', 'seedbox', 'torrents',
  'torrent', 'usenet', 'nzb', 'sabnzbd', 'nzbget', 'incoming', 'inbox', 'media', 'movies',
  'movie', 'films', 'film', 'tv', 'tvshows', 'shows', 'series', 'video', 'videos', 'files',
  'data', 'share', 'shares', 'public', 'volumes', 'mnt', 'home', 'users', 'storage', 'library'
])

/**
 * Whether a name says enough about one release to be worth matching on.
 *
 * Nothing clever: it has to be a name, and it has to not be a cupboard.
 */
export function worthMatching(name: string): boolean {
  return name.length >= 2 && !CONTAINERS.has(name)
}

/** Two names for the same thing, whatever each of them used for spaces. */
export function sameName(a: string | undefined, b: string | undefined): boolean {
  const left = normalizeName(a)
  if (!worthMatching(left)) return false
  return left === normalizeName(b)
}

/**
 * The folders this file sits in, as names.
 *
 * Two deep rather than one, for season packs: the release is the grandparent
 * and the folder over the episode is only `Season 1`.
 */
export function folderNames(filePath: string | undefined): string[] {
  if (!filePath) return []
  const parts = filePath.replace(/\\/g, '/').split('/').filter((part) => part !== '')
  const names: string[] = []
  for (const folder of parts.slice(-3, -1)) {
    const name = normalizeName(folder)
    if (worthMatching(name) && !names.includes(name)) names.push(name)
  }
  return names
}

/** Every name this machine could know a file by: its folders, and its own. */
export function namesForFile(filePath: string | undefined): string[] {
  const names = folderNames(filePath)
  const own = normalizeName(filePath)
  if (worthMatching(own) && !names.includes(own)) names.push(own)
  return names
}

/**
 * Whether anything a service calls this is a name this machine knows it by.
 *
 * Both sides are a handful of strings, so this is the cross product of two
 * very short lists rather than anything cleverer — with one correction.
 *
 * A name that matches the *file* while the folder the file is in is a longer
 * name beginning with those same words is not a match. It is the first few
 * words of this release, and the thing that knows the rest of them is sitting
 * right there disagreeing: a download called `Dune` does not get to claim
 * `dune.mkv` out of a folder called `Dune.2021.BluRay`. Where the folder is
 * something else entirely, or is only a cupboard, the file's own name is all
 * there is and it is used.
 */
export function matchesByName(
  filePath: string | undefined,
  theirs: readonly (string | undefined)[]
): boolean {
  const folders = folderNames(filePath)
  const own = normalizeName(filePath)

  for (const value of theirs) {
    const name = normalizeName(value)
    if (!worthMatching(name)) continue
    if (folders.includes(name)) return true
    if (name !== own) continue
    if (folders.some((folder) => folder !== name && folder.startsWith(`${name} `))) continue
    return true
  }
  return false
}

/**
 * Path comparison that survives the ways two systems spell the same file.
 *
 * Still worth doing first where both ends genuinely share a mount: an exact
 * path is the strongest statement there is, and it costs one comparison.
 */
export function samePath(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false
  const tidy = (path: string): string =>
    path
      // Radarr on Windows says `C:\Films\x.mkv`; a path from here may use
      // either separator, and a share may be mounted under a different root.
      .replace(/\\/g, '/')
      .replace(/\/+$/, '')
      .toLowerCase()
  return tidy(a) === tidy(b)
}
