/**
 * What picture should this file get?
 *
 * Two places are asked, in this order, and either may come back empty-handed.
 *
 * The files beside it come first. A library built over years by other tools is
 * inconsistent between seasons and consistent within one: one season carries
 * posters, the next carries stills, most films carry stills. A poster fetched
 * from a database would be right in the abstract and wrong next to the eleven
 * files already in that folder, and copying from a neighbour is how a new file
 * stops looking like an intruder. Only when no neighbour carries a picture is
 * the database asked.
 *
 * Nothing here throws. A share that is not mounted, a file that vanished
 * mid-scan, a range read that times out and a database that answers 500 each
 * mean "this rung had no answer", and the ladder moves on. A picture is never
 * worth failing a repair over, so every await on the host or the network is
 * wrapped where it happens and not left to a caller to remember.
 *
 * The scan is cheap by design: `readArtwork` reads a file's `udta` by range
 * reads and never the film, which is what makes walking a season over SMB
 * viable. That cheapness is not to be defeated by reading files any other way.
 */

import type { RepairHost } from '../host.js'
import { imageRequests, imageUrl, parseImages, pickImage, type ImageCandidate } from '../metadata/artwork.js'
import type { HttpReply, HttpRequest, MetadataMatch } from '../metadata/providers/types.js'
import { authHeader, guessEpisode, readCredential, tmdbUrl } from '../tmdb.js'
import type { AppSettings, ArtworkShape } from '../types.js'
import { readArtwork, sniffArtwork, type Artwork } from './itunes-atoms.js'

export interface ArtworkRequest {
  /** The folder the finished file will sit in; it may not exist yet. */
  directory: string
  /** The finished file's name without an extension, for the film stem check. */
  stem: string
  isEpisode: boolean
  season?: number
  /**
   * Which series this is, where that is known.
   *
   * The episode rung used to trust the folder: every readable file under
   * the show directory was a candidate, ranked only by how near its season
   * number was to the wanted one. That is harmless under
   * `TV Shows/Show/Season NN/`, where the folder already is one show — and
   * wrong under a flat `TV Shows/` holding every episode of everything,
   * which plenty of libraries are. A Landman episode would be handed
   * whichever season 2 file sorted first, from any series in there.
   *
   * The film rung has always refused to do this: `sameFilm` insists on a
   * stem match, for the reason §7.1 gives — a wrong poster written into a
   * file is worse than no poster at all. This is the same rule for
   * episodes. Where the series is not known the rung behaves as it always
   * did, because a folder-wide guess is still better than nothing.
   */
  show?: string
  match?: MetadataMatch
  /**
   * One file the scan must not read, by its full path.
   *
   * For an arrival there is nothing to exclude: the finished file does not
   * exist yet. A library file is already sitting in the folder being scanned,
   * and it is the file being written — so when it is asked to be given a
   * *different* picture from the one it has, itself is the one answer that
   * cannot count. Without this the scan would find its own `covr` and
   * faithfully write it back.
   */
  exclude?: string
}

export interface ArtworkDeps {
  host: Pick<RepairHost, 'list' | 'stat' | 'readRange' | 'paths'>
  settings: AppSettings
  /** One TMDB images call, already parsed by `parseImages`. May refuse. */
  ask: (path: string, shape: ArtworkShape) => Promise<readonly ImageCandidate[]>
  /** The image itself. May refuse. */
  get: (url: string) => Promise<Uint8Array | undefined>
}

/**
 * The database half of the ladder, as `artworkFinder` wants it handed over.
 *
 * One copy, because this is not a fetch helper — it is a *policy*, and the
 * policy is that nothing here is ever worth failing a repair over. No
 * credential, a key the service rejected, a service that is down, bytes that
 * arrived empty: every one of them is "no picture", and both halves of the
 * app have to answer them the same way. Two copies of that would agree today
 * and disagree the first time either was edited.
 *
 * The address comes from `tmdbUrl`, so the one decision about where a key
 * goes and where a token goes is made in the one place that already makes it.
 */
export function tmdbImages(
  settings: AppSettings,
  fetch: (request: HttpRequest) => Promise<HttpReply>
): Pick<ArtworkDeps, 'ask' | 'get'> {
  return {
    async ask(path, shape) {
      const credential = readCredential(settings.tmdbCredential)
      if (!credential) return []
      const header = authHeader(credential)
      try {
        const reply = await fetch({
          url: tmdbUrl(path, credential),
          headers: header ? { Authorization: header } : undefined
        })
        if (reply.status >= 400) return []
        return parseImages(reply.text ?? '', shape)
      } catch {
        return []
      }
    },
    async get(url) {
      try {
        const reply = await fetch({ url, binary: true })
        if (reply.status >= 400) return undefined
        return reply.bytes && reply.bytes.length > 0 ? reply.bytes : undefined
      } catch {
        return undefined
      }
    }
  }
}

/** `from` completes "Took the artwork from …". */
export interface ArtworkAnswer {
  artwork: Artwork
  from: string
}

/**
 * Files read without finding a picture before the scan stops. A season is a
 * dozen files; a show can be hundreds, and each read is a round trip over a
 * share. Past two dozen the neighbours are telling us they carry nothing.
 */
const READ_CAP = 24

/** How far below the show folder the scan will look. */
const DEPTH = 3

/** The containers `readArtwork` can parse. Anything else costs no read at all. */
const READABLE = new Set(['.m4v', '.mp4', '.mov'])

/**
 * Two names for the same series, allowing for how people write them.
 *
 * Case, punctuation and spacing differ freely between a file's name and the
 * `show` tag a database wrote — "Marvel's Daredevil" against
 * "Marvels.Daredevil" — and none of that difference means a different show.
 * What is left after stripping it is compared whole: a prefix match would
 * let `The Office` answer for `The Office UK`, which is exactly the mistake
 * being closed.
 */
function sameShow(a: string, b: string): boolean {
  const bare = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '')
  const left = bare(a)
  return left.length > 0 && left === bare(b)
}

/** Plex's edition forms: `Film (1989) {edition-Extended}` and `Film (1989) - Extended`. */
function sameFilm(fileStem: string, stem: string): boolean {
  if (fileStem === stem) return true
  if (!fileStem.startsWith(stem)) return false
  const rest = fileStem.slice(stem.length)
  return rest.startsWith(' {') || rest.startsWith(' - ')
}

/** A folder named `Season 2`, `Season 02` or `Specials`, which sits under its show. */
function isSeasonFolder(name: string): boolean {
  return /^(season[\s._-]*\d+|specials)$/i.test(name.trim())
}

interface Candidate {
  path: string
  season: number
}

export function artworkFinder(deps: ArtworkDeps): {
  find: (request: ArtworkRequest) => Promise<ArtworkAnswer | undefined>
} {
  const { host, settings } = deps
  const { paths } = host

  /*
   * Cached for the life of the finder, so eight episodes of one season read one
   * sibling and a season with nothing in it is not rescanned eight times. The
   * key is the folder and, for an episode, the season: a flat show keeps every
   * season in one folder, and season 1's poster must not answer for season 2.
   * The promise is cached, so concurrent callers share one scan.
   */
  const scans = new Map<string, Promise<ArtworkAnswer | undefined>>()

  async function names(directory: string): Promise<{ name: string; isDirectory: boolean }[]> {
    try {
      return await host.list(directory)
    } catch {
      return []
    }
  }

  async function filesUnder(directory: string, depth: number): Promise<string[]> {
    const found: string[] = []
    for (const entry of await names(directory)) {
      const path = paths.join(directory, entry.name)
      if (entry.isDirectory) {
        if (depth > 0) found.push(...(await filesUnder(path, depth - 1)))
      } else {
        found.push(path)
      }
    }
    return found
  }

  /** Read candidates in order, stopping at the first picture or the cap. */
  async function firstPicture(
    candidates: readonly Candidate[]
  ): Promise<{ artwork: Artwork; season: number } | undefined> {
    let read = 0
    for (const candidate of candidates) {
      if (read >= READ_CAP) return undefined
      read++
      try {
        const artwork = await readArtwork(candidate.path, host)
        if (artwork) return { artwork, season: candidate.season }
      } catch {
        // A file that vanished or a read that timed out is one neighbour fewer.
      }
    }
    return undefined
  }

  async function fromEpisodes(request: ArtworkRequest): Promise<ArtworkAnswer | undefined> {
    // Under `Show/Season NN/` the show is the parent. Under a flat show the
    // folder is the show, and its parent is the whole library.
    const show = isSeasonFolder(paths.basename(request.directory))
      ? paths.dirname(request.directory)
      : request.directory
    const wanted = request.season ?? 0

    const candidates: Candidate[] = []
    for (const path of await filesUnder(show, DEPTH)) {
      const name = paths.basename(path)
      if (!READABLE.has(paths.extname(name).toLowerCase())) continue
      // The file being made may already be in the folder; it is not a neighbour.
      if (name.slice(0, name.length - paths.extname(name).length) === request.stem) continue
      if (path === request.exclude) continue
      const guessed = guessEpisode(name)
      if (!guessed) continue
      // Under a flat library the folder says nothing about whose episode
      // this is, and the name is the only thing that does.
      if (request.show && !sameShow(guessed.show, request.show)) continue
      candidates.push({ path, season: guessed.season })
    }
    // Same season first, then the nearest seasons; the name keeps it repeatable.
    candidates.sort(
      (a, b) =>
        Math.abs(a.season - wanted) - Math.abs(b.season - wanted) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    )

    const found = await firstPicture(candidates)
    return found ? { artwork: found.artwork, from: `the other files in Season ${found.season}` } : undefined
  }

  async function fromFilm(request: ArtworkRequest): Promise<ArtworkAnswer | undefined> {
    // A wrong poster written into a file is worse than none, so a neighbour
    // counts only when it is this film and not whatever else shares the folder.
    const candidates: Candidate[] = []
    for (const entry of await names(request.directory)) {
      if (entry.isDirectory) continue
      const ext = paths.extname(entry.name)
      if (!READABLE.has(ext.toLowerCase())) continue
      if (!sameFilm(entry.name.slice(0, entry.name.length - ext.length), request.stem)) continue
      const path = paths.join(request.directory, entry.name)
      if (path === request.exclude) continue
      candidates.push({ path, season: 0 })
    }
    candidates.sort((a, b) => (a.path < b.path ? -1 : 1))
    const found = await firstPicture(candidates)
    return found ? { artwork: found.artwork, from: 'another copy of this film' } : undefined
  }

  function sibling(request: ArtworkRequest): Promise<ArtworkAnswer | undefined> {
    /*
     * An excluded file is part of the key, because the answer is only an
     * answer for the file it was computed for. It is also absent for every
     * arrival and for every ordinary repair, so the sharing that makes a
     * season cost one scan is exactly as it was.
     */
    const what = request.isEpisode ? `${request.show ?? ''}\u0000${request.season ?? ''}` : request.stem
    const key = `${request.directory}\u0000${what}\u0000${request.exclude ?? ''}`
    let scan = scans.get(key)
    if (!scan) {
      scan = (request.isEpisode ? fromEpisodes(request) : fromFilm(request)).catch(() => undefined)
      scans.set(key, scan)
    }
    return scan
  }

  async function fetched(request: ArtworkRequest): Promise<ArtworkAnswer | undefined> {
    if (!request.match) return undefined
    const shape = settings.artworkShape
    try {
      const [path] = imageRequests(request.match, shape)
      if (!path) return undefined
      const candidate = pickImage(await deps.ask(path, shape), shape)
      if (!candidate) return undefined
      const bytes = await deps.get(imageUrl(candidate, shape))
      const artwork = bytes ? sniffArtwork(bytes) : undefined
      return artwork ? { artwork, from: 'themoviedb.org' } : undefined
    } catch {
      return undefined
    }
  }

  return {
    async find(request) {
      if (!settings.artwork) return undefined
      return (await sibling(request)) ?? (await fetched(request))
    }
  }
}
