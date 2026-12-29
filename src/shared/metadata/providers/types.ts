/**
 * What a metadata service has to be able to do, and nothing about how.
 *
 * The same boundary the subtitle providers sit behind, for the same reasons:
 * a provider describes requests and reads replies, and never performs one.
 * `../../providers/http.js` holds that boundary and is re-exported here, so a
 * provider has one import.
 *
 * The difference worth naming is *how a file is identified*. A database like
 * TMDB knows nothing about this machine, so it has to be asked about a title
 * guessed out of a file name — which is the step that gets a film wrong. A
 * library manager already has the file: Radarr was told to put it where it is
 * and knows exactly which film it is. So a provider says which of the two it
 * is, and one that matches by path is preferred where both could answer,
 * because a path is a fact and a guessed title is a guess.
 */

export * from '../../providers/http.js'
import type { HttpReply, HttpRequest, ProviderCredential, ProviderProblem } from '../../providers/http.js'

/** A film or a series — the two things a library holds. */
export type MetadataKind = 'movie' | 'tv'

/**
 * What is known about the file, as far as identifying it goes.
 *
 * Everything but `kind` is optional, because every service matches on a
 * different subset and because the app genuinely may not know: a file called
 * `movie.mkv` with no tags has nothing but where it sits on disk.
 */
export interface MetadataQuery {
  kind: MetadataKind
  /**
   * Where the file is, which a library manager knows it by.
   *
   * The single most useful field here when one is available, and meaningless
   * to a database that has never seen this machine.
   */
  filePath?: string
  /** The title, as the naming rules guessed it from the file name. */
  title?: string
  /** Four digits, when something suggested one. */
  year?: string
  season?: number
  episode?: number
  imdbId?: string
  tmdbId?: number
  tvdbId?: number
}

/** One thing a service says this might be. */
export interface MetadataMatch {
  /** Which provider found it; the id below means nothing to any other. */
  provider: string
  /** The provider's own id for it, for a details call. */
  id: string
  kind: MetadataKind
  title: string
  /** Four digits, when the service knows. */
  year?: string
  /** The full release or air date, where there is one. */
  date?: string
  overview?: string
  genres?: string[]
  imdbId?: string
  tmdbId?: number
  tvdbId?: number
  /** Series and episode titles differ; this is the episode's own. */
  episodeTitle?: string
  season?: number
  episode?: number
  /** The series' own summary, which is not this episode's. */
  seriesOverview?: string
  /** Who an episode first went out on. */
  network?: string

  /*
   * The credits.
   *
   * Everything from here down is what Subler fetches and writes, and it is
   * here for the same reason: a tagged file that says who is in it, who
   * directed it and what it is rated is the difference between a library and
   * a folder of files. Each is a list because every one of them routinely is,
   * and because joining them into a string is the caller's decision rather
   * than the service's.
   */
  cast?: string[]
  directors?: string[]
  producers?: string[]
  screenwriters?: string[]
  composers?: string[]
  /** Who made it. More than one is common; the first is the one that is used. */
  studios?: string[]
  /**
   * The certificate as the database writes it — `PG-13`, `TV-MA`.
   *
   * Not the string Apple stores, which carries the issuing body and a sort
   * order with it. The translation is `metadata/ratings.ts`, so that every
   * service can report what it actually has.
   */
  certification?: string
  /**
   * The service matched this against the file itself, not against a name.
   *
   * The same distinction `SubtitleCandidate.hashMatch` draws, and as decisive:
   * a path match is the library manager saying "this file is that film", where
   * a title match is a database saying "something of roughly that name exists".
   */
  pathMatch: boolean
  /**
   * What the service said about this file, beyond what it is.
   *
   * A library has nothing to add: the file is the film, and that is the whole
   * of it. An activity lookup does — "still downloading", "finished, not yet
   * imported" — and that is different news from the title, important enough
   * to carry rather than drop. Nothing is ever decided from it; it is said.
   */
  note?: string
  /**
   * The file this match was made against, carried forward from the query.
   *
   * A details call for a series needs it: the episodes come back with their
   * own paths, and finding the one that is *this* file is better than trusting
   * the season and episode numbers in its name.
   */
  filePath?: string
}

/**
 * One thing a service can be asked, beyond its library.
 *
 * A library manager is not one endpoint, it is several, and they know
 * different things about a file at different moments in its life. The library
 * knows about files it has imported; the queue knows about the download
 * happening right now; the history knows about the one that finished ten
 * minutes ago and is sitting in a watch folder waiting to be dealt with.
 *
 * `search` stays the one that matters most, and these are asked in order
 * after it when it has nothing — so a lookup costs one call in the ordinary
 * case and gets the right answer in the case that used to have none.
 */
export interface ProviderLookup {
  /** Which part of the service this asks; shown in a refusal. */
  readonly id: string
  request(query: MetadataQuery, credential: ServiceCredential): HttpRequest | ProviderProblem
  read(reply: HttpReply, query: MetadataQuery): MetadataMatch[] | ProviderProblem
}

/**
 * A metadata service.
 *
 * `search` may answer with a refusal rather than a request — a film-only
 * service asked about an episode, or a library manager asked about a path it
 * was never given. That is an ordinary answer and not an error.
 *
 * Some services answer everything in the search reply and some hold the
 * details back, so `details` is optional: without it, what `readSearch`
 * returned is all there is.
 *
 * A service that signs in says so with `login`/`readLogin` below, and the
 * sign-in is reactive: nothing here asks whether a token is wanted or whether
 * one has gone stale, because only the service knows. A provider that offers
 * the pair must therefore refuse with `tokenRejected: true` whenever a *reply*
 * says the token is missing or expired — that refusal is the whole trigger,
 * and a provider that answers a 401 with a plain refusal simply never signs
 * in.
 *
 * `needsLogin` is not that flag and must never be used as it. Every provider
 * in this folder already sets `needsLogin` on the refusal it builds when the
 * key in Settings is empty or was rejected, which is a thing the person fixes
 * and not a thing a sign-in fixes; see `tokenRejected` in
 * `../../providers/http.js` for what signing in to that would cost them.
 */
export interface MetadataProvider {
  /** Stable id, stored in settings; never renamed once shipped. */
  readonly id: string
  readonly name: string
  /** Where to go to get a credential, or to find the service. */
  readonly site: string
  readonly needs: 'nothing' | 'api-key' | 'url-and-api-key'
  /** One line under the switch in Settings. */
  readonly summary: string
  /** Which kinds it can answer about at all. */
  readonly kinds: readonly MetadataKind[]
  /**
   * True when it identifies a file by where it is rather than by its name.
   *
   * It says nothing about order; the order is the user's. What it decides is
   * who is asked at all: such a provider is asked about a file even when the
   * guessed kind is not its kind, because the guess came out of a file name
   * and may be wrong.
   */
  readonly matchesByPath: boolean

  search(query: MetadataQuery, credential: ServiceCredential): HttpRequest | ProviderProblem
  readSearch(reply: HttpReply, query: MetadataQuery): MetadataMatch[] | ProviderProblem

  /** Asked in turn when the library has nothing; see `ProviderLookup`. */
  readonly also?: readonly ProviderLookup[]

  details?(match: MetadataMatch, credential: ServiceCredential): HttpRequest | ProviderProblem
  readDetails?(reply: HttpReply, match: MetadataMatch): MetadataMatch | ProviderProblem

  /**
   * Trade a key for a bearer token, for a service that works that way.
   *
   * Optional, and only TheTVDB has it. The pair is shaped exactly like the
   * subtitle providers' own `login`/`readLogin` so there is one idiom here
   * and not two.
   *
   * It is honoured everywhere the service layer talks to a provider — the
   * search, each `also` lookup, `details` and `enrich` — because a token that
   * ran out between identifying a file and tagging it is the ordinary case,
   * not an odd one. What triggers it is a refusal carrying `tokenRejected`,
   * never one carrying `needsLogin`: the paragraph on this interface says why
   * the difference matters.
   */
  login?(credential: ServiceCredential): HttpRequest | ProviderProblem
  readLogin?(reply: HttpReply): { token: string } | ProviderProblem

  /**
   * A second details call, where one cannot say everything.
   *
   * An episode is the case that needs it: the series call knows the genres,
   * the network, the certificate and what the series is about, and the
   * episode call knows the episode's own name, date, summary and guest cast.
   * They are two different resources and no amount of asking nicely makes
   * them one, so they are two steps.
   */
  enrich?(match: MetadataMatch, credential: ServiceCredential): HttpRequest | ProviderProblem
  readEnrich?(reply: HttpReply, match: MetadataMatch): MetadataMatch | ProviderProblem
}

/**
 * Whatever a service needs to be reachable.
 *
 * The same thing a subtitle provider is handed — `url` moved into
 * `ProviderCredential` itself once Bazarr needed it too — and kept under this
 * name because every provider in this folder is written against it.
 */
export type ServiceCredential = ProviderCredential

/**
 * Trim a base URL to something requests can be built on.
 *
 * People paste `http://nas:7878/`, `http://nas:7878` and `http://nas:7878/#/`
 * interchangeably, and two of those produce a double slash or a fragment in
 * the middle of every request. The fragment matters most: everything after a
 * `#` is never sent, so a URL carrying one silently requests the root.
 */
export function baseUrl(url: string | undefined): string | undefined {
  const trimmed = (url ?? '').trim()
  if (trimmed === '') return undefined
  const withoutFragment = trimmed.split('#')[0]
  const withoutTrailingSlash = withoutFragment.replace(/\/+$/, '')
  return withoutTrailingSlash === '' ? undefined : withoutTrailingSlash
}
