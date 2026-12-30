/**
 * What picture should this file get?
 *
 * The places a picture can come from are walked in the order
 * `settings.artworkOrder` names them, and any of them may come back
 * empty-handed. The order is a setting; nothing in this file assumes one.
 *
 * As shipped, the files beside it come first. A library built over years by
 * other tools is inconsistent between seasons and consistent within one: one
 * season carries posters, the next carries stills, most films carry stills. A
 * poster fetched from a database would be right in the abstract and wrong next
 * to the eleven files already in that folder, and copying from a neighbour is
 * how a new file stops looking like an intruder. That is the default and the
 * argument for it, not a rule of the ladder: a person may demote the neighbour
 * rung or switch it off, and an order without `neighbours` never reads the
 * folder at all.
 *
 * Which services those are is deliberately not known here. This file holds
 * the ladder and nothing else: it is handed `ArtworkProvider`s, finds each one
 * the order names by its `id`, takes the first picture any rung yields, and
 * reports it under the name that provider gave. An id nothing answers to is
 * skipped, one named twice is asked once, and one switched on without the
 * credential it needs is skipped before it costs anything — which is
 * `isSetUp`'s answer and not a judgement made here. The implementations live in
 * `artwork-providers.ts`, and adding one there must never mean editing this
 * file — which is the point of the provider being injected at all.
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
import { pickImage, type ImageCandidate } from '../metadata/artwork.js'
import { isSetUp } from '../metadata/credentials.js'
import { savedOrder } from '../metadata/order.js'
import { sameTitle } from '../metadata/titles.js'
import type { MetadataMatch } from '../metadata/providers/types.js'
import type { ArtworkSourceId } from './artwork-order.js'
import { isOurs } from '../intake/watch.js'
import { guessEpisode } from '../tmdb.js'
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
  /**
   * Which film or episode this is, where the caller already knows.
   *
   * Every rung that asks a service asks it *about a particular title*, so a
   * request with neither this nor `identify` reaches those rungs and skips
   * them. A caller that has just looked the file up — Arrivals, and a repair
   * that ran its own lookup — hands the answer over here and nothing is
   * asked twice.
   */
  match?: MetadataMatch
  /**
   * How to find out, for a caller that does not already know.
   *
   * The alternative to this — the caller walking the ladder itself, once
   * without a match and once with — was how the Library's bulk run worked,
   * and it silently hard-coded the shipped order: phase one could only ever
   * be the neighbour rung, so demoting the neighbours below Apple was
   * ignored. The order lives in one place, so obtaining a match has to live
   * behind it rather than in front of it.
   *
   * Called **at most once per request**, lazily, the first time the walk
   * reaches a rung that needs a match and has none — so a walk that stops at
   * the neighbours never looks anybody up, and an order with no service rung
   * left in it never looks anybody up at all. An answer of `undefined`, or a
   * throw, is remembered as "nobody knows": every later rung that needs a
   * match is skipped rather than asking again.
   *
   * It must answer **only when it is confident**. A wrong poster written
   * into somebody's film is worse than no poster, which is the line
   * `lookUpForRepair` already draws.
   *
   * Ignored when `match` is set; that answer is already in hand.
   */
  identify?: () => Promise<MetadataMatch | undefined>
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

/**
 * One place that can be asked for a picture by name.
 *
 * This is the whole seam. The ladder hands over a match and a shape and gets
 * back candidates that are already fetchable — no path fragment, no size
 * token, no template, nothing that would require the ladder to know whose
 * service answered. Which service that was is the provider's own business,
 * and the one thing it says about itself is its `name`, which is what the
 * user is shown.
 *
 * A provider never throws: every refusal — no credential, a key the service
 * rejected, a service that is down, a reply that is not what was expected —
 * is an empty list, because a picture is not worth failing a repair over.
 * The ladder wraps the call anyway, since an injected provider is somebody
 * else's code, but a provider that leans on that is a provider with a bug.
 *
 * The implementations live in `artwork-providers.ts`. Nothing in this file
 * names a database, and adding one must not make it start.
 */
export interface ArtworkProvider {
  /**
   * What `settings.artworkOrder` calls this service. Stable: it is stored in
   * people's settings and is never renamed once shipped.
   *
   * Deliberately the union from `artwork-order.ts` and not a bare `string`,
   * because the ladder now asks `isSetUp` whether a rung can be used before
   * it spends a lookup on it, and `isSetUp` answers "no" for any id it does
   * not recognise. A provider whose id were merely a string could therefore
   * be added, listed in `artworkOrder`, compile cleanly, and then never be
   * asked — silently, with no type error and no failing test. Typing it this
   * way makes `ARTWORK_SOURCES` — a `Record` keyed by the same union — fail
   * to compile until the new source has been given a name and a hint, which
   * is the one step that makes it usable.
   */
  readonly id: ArtworkSourceId
  /** Completes "Took the artwork from …" — e.g. `themoviedb.org`. */
  readonly name: string
  /** What this service offers for this match, in this shape. May be empty. */
  ask: (match: MetadataMatch, shape: ArtworkShape) => Promise<readonly ImageCandidate[]>
  /** The bytes behind one candidate's URL. May refuse. */
  get: (url: string) => Promise<Uint8Array | undefined>
}

export interface ArtworkDeps {
  host: Pick<RepairHost, 'list' | 'stat' | 'readRange' | 'paths'>
  settings: AppSettings
  /**
   * Every service the ladder may ask, found by `id`.
   *
   * In the app this is `artworkProviders()`, unfiltered. The order they are
   * asked in, and whether a given one is asked at all, is
   * `settings.artworkOrder` and nothing about this list: a service that is
   * registered but not named there is never consulted.
   */
  providers: readonly ArtworkProvider[]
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
 *
 * Read, not attempted: a file that could not be read says nothing about what
 * the folder carries. `firstPicture` counts those against `FAILED_CAP`
 * instead.
 */
const READ_CAP = 24

/**
 * Reads that threw before the scan gives up on the folder entirely.
 *
 * A mount that has gone answers every candidate the same way, so without a
 * bound of some kind a flat library would try every file in it. Twice the
 * read budget rather than the same number: a scan that has failed twice for
 * every read it is allowed to make is not a folder with two dozen awkward
 * files in it, and two dozen awkward files is precisely the case `READ_CAP`
 * must not be spent on.
 */
const FAILED_CAP = READ_CAP * 2

/**
 * How many pictures a finder keeps the bytes of at once.
 *
 * The finder's cache used to hold the whole `ArtworkAnswer` — bytes
 * included — for the life of the finder, keyed per film or per show and
 * season. A run over a selection spanning twenty shows therefore held
 * twenty posters, which is not "a few pictures at a time" by any reading,
 * and this library is on a share belonging to somebody who has reported the
 * window going unresponsive.
 *
 * What is kept for good is the **decision** — which neighbour answered, and
 * what to call it — because that is what cost the folder read. The bytes
 * are a cache in front of it and nothing more: evicted, they are read
 * again, and one header read is a stat and a handful of short ranges where
 * a folder walk is the whole tree. So the economy the shared finder exists
 * for is untouched and the memory is flat.
 *
 * Four, because a run goes through a selection one file at a time and a
 * selection is almost always grouped by folder: the working set is one
 * show, and four is room for a selection that alternates between a couple
 * of them without reading anything twice.
 */
export const HELD_PICTURES = 4

/**
 * The most recently used pictures, and no more than `limit` of them.
 *
 * Its own function so that the bound is a thing a test can hold still and
 * count, rather than a `Map` buried in a closure that nothing outside can
 * ask the size of.
 */
export function heldPictures(limit: number = HELD_PICTURES): {
  get: (path: string) => Artwork | undefined
  put: (path: string, artwork: Artwork) => void
  size: () => number
} {
  /** Insertion order is the recency order; re-inserting moves to the end. */
  const kept = new Map<string, Artwork>()
  return {
    get(path) {
      const found = kept.get(path)
      if (!found) return undefined
      kept.delete(path)
      kept.set(path, found)
      return found
    },
    put(path, artwork) {
      kept.delete(path)
      kept.set(path, artwork)
      while (kept.size > limit) {
        const oldest = kept.keys().next().value
        if (oldest === undefined) break
        kept.delete(oldest)
      }
    },
    size: () => kept.size
  }
}

/**
 * Which neighbour answered, and what to call it.
 *
 * The cached half: a path and a sentence, which together weigh nothing. The
 * bytes behind the path are fetched through `heldPictures` when they are
 * actually wanted.
 */
interface SiblingChoice {
  path: string
  /** `from` completes "Took the artwork from …". */
  from: string
}

/** How far below the show folder the scan will look. */
const DEPTH = 3

/** The containers `readArtwork` can parse. Anything else costs no read at all. */
const READABLE = new Set(['.m4v', '.mp4', '.mov'])

/**
 * The extras Plex knows, written out in words after a ` - `.
 *
 * Plex's own name for one of these is a bare hyphen and a keyword —
 * `Film (1989)-deleted.m4v` — which `sameFilm` has never accepted, because
 * the rest after the stem does not begin with ` - `. Written out the way
 * people and other tools write it, `Film (1989) - Deleted Scenes.m4v` has
 * exactly the shape of the edition suffix below it, and the two want
 * opposite answers: an edition is the same film and its picture belongs on
 * it, while a deleted-scenes reel carries a frame grab that would go into
 * the film as its poster. The words are the only thing left to tell them
 * apart.
 *
 * Normalised to letters and digits with any trailing `s` dropped, so
 * `Deleted Scenes`, `deleted-scene` and `DELETED SCENES` are one entry.
 *
 * This list can only ever subtract donors, which is the thing to hold on to
 * when adding to it, and the two mistakes are not symmetrical.
 *
 * A word **missing** leaves the old behaviour exactly as it was: the suffix
 * is read as an edition and that file still donates its picture. The known
 * miss is `Film (1989) - Extended Scenes`, which donates today — "Extended"
 * is an edition and "Scenes" is an extra, and nothing in a file name settles
 * which was meant. A word **wrongly on** the list costs one neighbour: a real
 * edition is passed over and the ladder goes to the next rung.
 *
 * So the risk of adding one is a picture not found, and the risk of leaving
 * one out is a picture found that should not have been. Additions are the
 * cheap direction.
 */
const EXTRA_SUFFIXES = new Set([
  'behindthescene',
  'deleted',
  'deletedscene',
  'featurette',
  'interview',
  'scene',
  'short',
  'trailer',
  'other',
  'blooper',
  'outtake',
  'makingof',
  'extra'
])

function isExtraSuffix(words: string): boolean {
  const word = words.toLowerCase().replace(/[^a-z0-9]+/g, '')
  return EXTRA_SUFFIXES.has(word.endsWith('s') ? word.slice(0, -1) : word)
}

/**
 * Plex's edition forms: `Film (1989) {edition-Extended}` and
 * `Film (1989) - Extended` — but not `Film (1989) - Deleted Scenes`.
 */
function sameFilm(fileStem: string, stem: string): boolean {
  if (fileStem === stem) return true
  if (!fileStem.startsWith(stem)) return false
  const rest = fileStem.slice(stem.length)
  if (rest.startsWith(' {')) return true
  return rest.startsWith(' - ') && !isExtraSuffix(rest.slice(3))
}

/**
 * A folder named `Season 2`, `Season 02`, `S02` or `Specials`, which sits
 * under its show.
 *
 * `S02` is here because libraries built by other tools write it that way and
 * this one reads them; `place.ts` only ever writes `Season NN`. Unrecognised,
 * the folder reads as the show itself, so the scan never walks up to the
 * other seasons and an episode whose own season carries nothing finds
 * nothing. `Series 2` and `Staffel 2` are still not recognised: no library
 * here is laid out that way, and widening this is the one direction that
 * costs something — a folder wrongly taken for a season sends the scan up a
 * level, into whatever else is there.
 */
function isSeasonFolder(name: string): boolean {
  return /^(s(eason)?[\s._-]*\d+|specials)$/i.test(name.trim())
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
   *
   * What is kept is the decision, not the picture: a path and a sentence.
   * See `HELD_PICTURES` for why the bytes are not in here.
   */
  const scans = new Map<string, Promise<SiblingChoice | undefined>>()
  /** The bytes behind those paths, bounded. */
  const pictures = heldPictures()

  /**
   * A folder's entries, or none.
   *
   * `trouble` is how the caller tells "this folder is empty" from "this
   * folder could not be read", which are the same `[]` here and must not be
   * the same answer to anything that remembers one. Nothing in the walk
   * itself behaves differently; it is written down for `treeUnder`.
   */
  async function names(
    directory: string,
    trouble?: { any: boolean }
  ): Promise<{ name: string; isDirectory: boolean }[]> {
    try {
      return await host.list(directory)
    } catch {
      if (trouble) trouble.any = true
      return []
    }
  }

  async function filesUnder(directory: string, depth: number, trouble?: { any: boolean }): Promise<string[]> {
    const found: string[] = []
    for (const entry of await names(directory, trouble)) {
      const path = paths.join(directory, entry.name)
      if (entry.isDirectory) {
        if (depth > 0) found.push(...(await filesUnder(path, depth - 1, trouble)))
      } else {
        found.push(path)
      }
    }
    return found
  }

  /**
   * The same walk, remembered for the life of the finder.
   *
   * `scans` already caches an *answer*, keyed by the show and the season —
   * which is what makes a season cost one scan. It does nothing for the
   * season next door: a different key is a different answer, and under the
   * old code each one walked the tree again from the top. Eight seasons of
   * one show meant eight listings of one folder, and a flat `TV Shows/` is
   * the shape that hurts — sixty show-and-season pairs in one selection, each
   * one a full recursive listing of fifteen hundred entries over SMB, before
   * the run has staged anything.
   *
   * Keyed by the directory alone, because `DEPTH` is the same every time it
   * is called. The promise is cached, so two seasons starting at once share
   * one walk rather than racing.
   *
   * What it holds is paths, not bytes: `heldPictures` is the thing with a
   * bound on it, and this is the listing a scan would have had anyway. A
   * folder that changes under a run is read as it was when the run started,
   * which is already true of every answer in `scans`.
   *
   * **A walk that could not read something is not remembered.** `names`
   * answers a share that dropped and an empty folder with the same `[]`, and
   * caching the first would be this memo making a transient failure worse
   * than it was: before it, a blip cost the one season whose `scans` key was
   * being computed, and after it the blip would deny the neighbours rung to
   * every season of that show for the rest of the run. What a retry costs is
   * exactly what the walk cost before this memo existed, which is the right
   * price for not knowing.
   */
  const listings = new Map<string, Promise<string[]>>()
  function treeUnder(directory: string): Promise<string[]> {
    const known = listings.get(directory)
    if (known) return known
    const walk = (async () => {
      const trouble = { any: false }
      const found = await filesUnder(directory, DEPTH, trouble).catch(() => {
        trouble.any = true
        return [] as string[]
      })
      if (trouble.any) listings.delete(directory)
      return found
    })()
    listings.set(directory, walk)
    return walk
  }

  /**
   * Read candidates in order, stopping at the first picture or the cap.
   *
   * The winner's bytes are kept on the way past, so the file that triggered
   * the scan does not immediately read them a second time. Everything else
   * read here is dropped where it stands.
   */
  async function firstPicture(candidates: readonly Candidate[]): Promise<Candidate | undefined> {
    let read = 0
    let failed = 0
    for (const candidate of candidates) {
      /*
       * Two budgets, because the two say different things.
       *
       * `READ_CAP` is the sentence at its declaration: two dozen neighbours
       * read and none of them carrying a picture is the folder telling us it
       * has none. A read that threw says nothing of the sort, and counting
       * it here spent the budget on a share that dropped out — so a season
       * whose twenty-fifth file does have a poster got none, reported as
       * `nothing found` rather than as a scan that gave up.
       *
       * Failures are still counted, against `FAILED_CAP`, because each one
       * is a round trip too and a mount that has gone answers every
       * candidate the same way.
       */
      if (read >= READ_CAP || failed >= FAILED_CAP) return undefined
      try {
        const artwork = await readArtwork(candidate.path, host)
        read++
        if (artwork) {
          pictures.put(candidate.path, artwork)
          return candidate
        }
      } catch {
        // A file that vanished or a read that timed out is one neighbour fewer.
        failed++
      }
    }
    return undefined
  }

  /** The bytes behind a path that answered once, read again if they have gone. */
  async function bytesOf(path: string): Promise<Artwork | undefined> {
    const kept = pictures.get(path)
    if (kept) return kept
    try {
      const artwork = await readArtwork(path, host)
      if (artwork) pictures.put(path, artwork)
      return artwork
    } catch {
      return undefined
    }
  }

  async function fromEpisodes(request: ArtworkRequest): Promise<SiblingChoice | undefined> {
    // Under `Show/Season NN/` the show is the parent. Under a flat show the
    // folder is the show, and its parent is the whole library.
    const show = isSeasonFolder(paths.basename(request.directory))
      ? paths.dirname(request.directory)
      : request.directory
    const wanted = request.season ?? 0

    const candidates: Candidate[] = []
    for (const path of await treeUnder(show)) {
      const name = paths.basename(path)
      if (!READABLE.has(paths.extname(name).toLowerCase())) continue
      // The file being made may already be in the folder; it is not a neighbour.
      if (name.slice(0, name.length - paths.extname(name).length) === request.stem) continue
      if (path === request.exclude) continue
      const guessed = guessEpisode(name)
      if (!guessed) continue
      // Under a flat library the folder says nothing about whose episode
      // this is, and the name is the only thing that does.
      // Compared whole, never as a prefix: `The Office UK` must not answer
      // for `The Office`. `sameTitle` is shared with the Apple provider,
      // which asks the same question of a search result.
      if (request.show && !sameTitle(guessed.show, request.show)) continue
      candidates.push({ path, season: guessed.season })
    }
    // Same season first, then the nearest seasons; the name keeps it repeatable.
    candidates.sort(
      (a, b) =>
        Math.abs(a.season - wanted) - Math.abs(b.season - wanted) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    )

    const found = await firstPicture(candidates)
    return found ? { path: found.path, from: `the other files in Season ${found.season}` } : undefined
  }

  async function fromFilm(request: ArtworkRequest): Promise<SiblingChoice | undefined> {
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
    return found ? { path: found.path, from: 'another copy of this film' } : undefined
  }

  function sibling(request: ArtworkRequest): Promise<SiblingChoice | undefined> {
    /*
     * Never this app's own scratch space.
     *
     * The staging folder and the hold folder sit inside the library tree and
     * hold files in flight: whatever is parked there is neither this film nor
     * anything that has been judged to belong beside it. For a film the stem
     * match means nothing is ever taken from there anyway; for an episode the
     * folder reads as a show of its own and offers the first thing in it.
     *
     * The conveyor no longer asks — it aims at the folder the templates name
     * under "Films go in" or "Series go in" — and this is here so that it
     * cannot come back by a route nobody is looking at. A rung that reads a
     * folder it was never meant to read is not a cheap mistake: a wrong
     * poster written into a film is the one outcome this ladder is built to
     * avoid, and the whole file argues for refusing rather than guessing.
     */
    if (isOurs(request.directory)) return Promise.resolve(undefined)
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

  /**
   * Ask one service. Everything it could get wrong is "no picture".
   *
   * The `try` is around the whole of it, provider call and byte sniff alike,
   * for the reason the file header gives: no failure in here is ever worth
   * failing a repair over, and a caller cannot be trusted to remember that.
   */
  async function fromProvider(
    provider: ArtworkProvider,
    match: MetadataMatch,
    shape: ArtworkShape
  ): Promise<ArtworkAnswer | undefined> {
    try {
      const candidate = pickImage(await provider.ask(match, shape), shape)
      if (!candidate) return undefined
      const bytes = await provider.get(candidate.url)
      const artwork = bytes ? sniffArtwork(bytes) : undefined
      return artwork ? { artwork, from: provider.name } : undefined
    } catch {
      return undefined
    }
  }

  return {
    async find(request) {
      if (!settings.artwork) return undefined
      /*
       * Who this file is, worked out at most once and only if asked for.
       *
       * The flag rather than a null check on `found`, because "nobody could
       * say" is an answer and has to stop the second rung asking again: a
       * run over four hundred files whose order holds two services would
       * otherwise pay two lookups each for the ones nobody can name.
       *
       * Nothing it does is worth failing a repair over, so a throw is the
       * same answer as `undefined` — the same policy every other rung is
       * held to.
       */
      let known = request.match
      let identified = known !== undefined
      async function whoThisIs(): Promise<MetadataMatch | undefined> {
        if (identified) return known
        identified = true
        if (!request.identify) return undefined
        try {
          known = await request.identify()
        } catch {
          known = undefined
        }
        return known
      }

      // A source named twice is asked once; the first place it holds counts.
      const walked = new Set<string>()
      // Settings are read off disk with no shape check; an order that is not a
      // list is an empty one, not a reason for `find` to reject.
      for (const id of savedOrder(settings.artworkOrder)) {
        if (walked.has(id)) continue
        walked.add(id)
        /*
         * This branch is not a wart, and the loop is not to be made uniform
         * by dressing the folder scan up as an `ArtworkProvider`. That was
         * considered and rejected. A service takes a title and a shape and
         * answers with URLs; the folder scan takes a directory, a stem, a
         * season and a file to leave out, and answers with bytes off disk.
         * One interface covering both would be vaguer for both.
         *
         * It is also why demoting or removing this rung costs nothing: the
         * scan is only ever started from here, so an order without
         * `neighbours` never reads the folder.
         */
        if (id === 'neighbours') {
          /*
           * The decision first, which is cached; then its bytes, which are
           * not kept past a handful of files. A neighbour that has been moved
           * or emptied since the scan reads as nothing here and the ladder
           * carries on to the next rung, which is better than handing back
           * bytes remembered from a file that no longer holds them.
           */
          const choice = await sibling(request)
          if (choice) {
            const artwork = await bytesOf(choice.path)
            if (artwork) return { artwork, from: choice.from }
          }
          continue
        }
        // An id nothing answers to — hand-edited settings, a source a later
        // build removed — is skipped, not an error and not the end of the walk.
        const provider = deps.providers.find((one) => one.id === id)
        if (!provider) continue
        /*
         * Above `whoThisIs()`, because a rung that cannot use the answer has
         * not really been reached.
         *
         * That function is a closure for one reason: the question "who is
         * this?" costs a round trip, so it is asked the moment a rung that
         * needs the answer is reached and not a moment sooner. A source
         * switched on without the credential it needs will answer nothing
         * whatever it is told, so a lookup made on its behalf is spent before
         * it is asked for — `['neighbours', 'tmdb']` with no key was four
         * hundred round trips over a four hundred file run, every one of them
         * for a rung with nowhere to put the answer.
         *
         * `isSetUp` rather than a key check written here: it is already the
         * one question the engine and both lists in Settings ask, and a third
         * opinion about whether a source is usable is how a row reading "not
         * set up" and a ladder that asks anyway come to disagree. It does
         * mean a provider whose id is in nobody's registry is never asked —
         * in the app it cannot happen, since the order is drawn from the same
         * registry the question reads.
         *
         * The skip sits above the memo as well as above the call, so a rung
         * passed over here does not count as "nobody could say": a later rung
         * that *is* set up still gets its lookup.
         */
        if (!isSetUp(id, settings)) continue
        /*
         * Only here, which is the whole economy of it: the question "who is
         * this?" is a round trip to a service, and it is asked when a rung
         * that needs the answer is actually reached and never before.
         */
        const match = await whoThisIs()
        if (!match) continue
        const found = await fromProvider(provider, match, settings.artworkShape)
        if (found) return found
      }
      return undefined
    }
  }
}
