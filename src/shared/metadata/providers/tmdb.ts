/**
 * The Movie Database, as a provider.
 *
 * The addresses and the reply readers already existed in `shared/tmdb.ts` and
 * are not duplicated here: this wraps them in the provider shape so TMDB sits
 * in the same list as everything else. That file stays the place TMDB's wire
 * format is described, because it is also what the metadata dialog has always
 * called directly.
 *
 * TMDB matches on a title guessed out of a file name, which is the step that
 * gets a film wrong — two films of the same name in the same year, a release
 * name the guesser did not fully strip. It is still the right default: it is
 * the only one of these that works for somebody who runs no library manager.
 */

import type {
  HttpRequest,
  MetadataMatch,
  MetadataProvider,
  MetadataQuery,
  ProviderProblem,
  ServiceCredential
} from './types.js'
import { isProblem } from './types.js'
import {
  detailsUrl,
  episodeUrl,
  parseDetails,
  parseEpisode,
  parseSearch,
  readCredential,
  searchUrl,
  authHeader
} from '../../tmdb.js'

export const TMDB_ID = 'tmdb'

import type { TmdbMatch } from '../../tmdb.js'

function asMatch(match: TmdbMatch, kind: MetadataQuery['kind']): MetadataMatch {
  return {
    provider: TMDB_ID,
    id: String(match.id),
    kind,
    title: match.title,
    year: match.year,
    date: match.date,
    overview: match.overview || undefined,
    genres: match.genres,
    tmdbId: match.id,
    cast: match.cast,
    directors: match.directors,
    producers: match.producers,
    screenwriters: match.screenwriters,
    composers: match.composers,
    studios: match.studios,
    certification: match.certification,
    network: match.network,
    // Never: TMDB has never seen this machine.
    pathMatch: false
  }
}

/** One search, with or without the year that narrows it. */
function searchFor(
  query: MetadataQuery,
  credential: ServiceCredential,
  year: string | undefined
): HttpRequest | ProviderProblem {
  const key = readCredential(credential.apiKey ?? '')
  if (!key) return { problem: 'No TMDB key.', hint: 'Paste one under Metadata in Settings.', needsLogin: true }
  if (!query.title) return { problem: 'Nothing to search TMDB for — no title could be read from the file name.' }
  return {
    url: searchUrl(key, query.kind, query.title, year),
    headers: authHeader(key) ? { Authorization: authHeader(key)! } : undefined
  }
}

export const tmdb: MetadataProvider = {
  id: TMDB_ID,
  name: 'The Movie Database',
  site: 'https://www.themoviedb.org/settings/api',
  needs: 'api-key',
  summary: 'The database most libraries are named from. Matches on the title guessed from the file name.',
  kinds: ['movie', 'tv'],
  matchesByPath: false,

  search(query, credential) {
    return searchFor(query, credential, query.year)
  },

  /**
   * The same search again, without the year.
   *
   * The year narrows a TMDB search hard: asked for a title in a year that
   * film was not released in, it answers with nothing at all, which arrives
   * as "The Movie Database found nothing" — the one answer that reads as
   * "this film is not in the database". A year read out of a folder name is
   * exactly the thing that is wrong, so when the narrow search finds nothing
   * the wide one is worth asking.
   *
   * Nothing is loosened by it. The year a search came back with is still
   * weighed against the name's: a film found this way whose year disagrees is
   * `check`, and is shown to somebody rather than written. The difference is
   * between "nothing matched" and "this one matched but the year is wrong",
   * and only the second one can be acted on.
   *
   * Asked when there was no year to drop, this is the first search again,
   * byte for byte — the session serves it from what it already fetched.
   */
  also: [
    {
      id: 'tmdb-any-year',
      request: (query, credential) => searchFor(query, credential, undefined),
      read: (reply, query) => tmdb.readSearch(reply, query)
    }
  ],

  readSearch(reply, query) {
    if (reply.status === 401) {
      return { problem: 'TMDB rejected the key.', hint: 'Check it under Metadata in Settings.', needsLogin: true }
    }
    if (reply.status >= 400) return { problem: `TMDB answered ${reply.status}.` }
    /*
     * The numbers asked about travel with the answer.
     *
     * A search for a series answers with the series, and the question was
     * about one episode of it. Sonarr carries the season and episode back for
     * exactly this reason, and everything downstream reads them: `fillIn`
     * needs them to ask for the episode at all, `isEpisodeMatch` needs them to
     * know this is not a film, and the tags need them to write a show, a
     * season and a number instead of a title. Dropped here, an episode of
     * "12 12 12" came back looking like a film called 12 12 12.
     */
    const numbers =
      query.kind === 'tv' ? { season: query.season, episode: query.episode } : {}
    return parseSearch(reply.text ?? '', query.kind).map((match) => ({
      ...asMatch(match, query.kind),
      ...numbers
    }))
  },

  /**
   * The title in full — which, for an episode, means the *series*.
   *
   * The series is what knows the genres, the network, the certificate and
   * what the show is about. The episode is a second call, below: they are two
   * resources and no amount of asking makes them one.
   */
  details(match, credential) {
    const key = readCredential(credential.apiKey ?? '')
    if (!key) return { problem: 'No TMDB key.', needsLogin: true }
    const id = Number(match.id)
    if (!Number.isFinite(id)) return { problem: `Not a TMDB id: ${match.id}` }
    return {
      url: detailsUrl(key, match.kind, id),
      headers: authHeader(key) ? { Authorization: authHeader(key)! } : undefined
    }
  },

  readDetails(reply, match) {
    if (reply.status >= 400) return { problem: `TMDB answered ${reply.status}.` }
    const details = parseDetails(reply.text ?? '', match.kind)
    if (!details) return { problem: 'TMDB sent nothing readable for that id.' }
    const filled = asMatch(details, match.kind)
    if (match.kind !== 'tv') return { ...filled, season: match.season, episode: match.episode }

    /*
     * For a series, what came back describes the series, and the title and
     * summary of a series are not the title and summary of an episode. They
     * are moved aside here so the episode call below can fill its own in —
     * and so that a lookup which never gets that far says "Severance" as the
     * series rather than as the name of the file.
     */
    return {
      ...filled,
      season: match.season,
      episode: match.episode,
      episodeTitle: match.episodeTitle,
      seriesOverview: details.overview || undefined
    }
  },

  /** The episode itself: its own name, date, summary and the people in it. */
  enrich(match, credential) {
    if (match.kind !== 'tv' || match.season == null || match.episode == null) {
      return { problem: 'Nothing more to ask TMDB about a film.' }
    }
    const key = readCredential(credential.apiKey ?? '')
    if (!key) return { problem: 'No TMDB key.', needsLogin: true }
    const id = Number(match.id)
    if (!Number.isFinite(id)) return { problem: `Not a TMDB id: ${match.id}` }
    return {
      url: episodeUrl(key, id, match.season, match.episode),
      headers: authHeader(key) ? { Authorization: authHeader(key)! } : undefined
    }
  },

  readEnrich(reply, match) {
    if (reply.status >= 400) return { problem: `TMDB answered ${reply.status}.` }
    const episode = parseEpisode(reply.text ?? '')
    if (!episode) return { problem: 'TMDB sent no episode for that season and number.' }
    return {
      ...match,
      episodeTitle: episode.title,
      // The episode's own summary, with the series' kept where it belongs.
      overview: episode.overview || match.overview,
      date: episode.date ?? match.date,
      // The episode's own crew where it has one. A series' director changes
      // every week and the one that matters is whoever made this episode.
      cast: episode.credits.cast ?? match.cast,
      directors: episode.credits.directors ?? match.directors,
      producers: episode.credits.producers ?? match.producers,
      screenwriters: episode.credits.screenwriters ?? match.screenwriters,
      composers: episode.credits.composers ?? match.composers
    }
  }
}

/** Kept honest by the compiler: a credential with a URL is still a credential. */
export type TmdbCredentialShape = ServiceCredential

export { isProblem }
