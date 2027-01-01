/**
 * Radarr, as a provider — and the reason this list exists.
 *
 * Radarr put the file where it is. It knows which film it is without being
 * asked to guess, because it was the thing that decided: the path on disk is
 * recorded against the film it downloaded. So where TMDB is handed
 * `the.movie.2019.1080p.x264.mkv` and asked what that might be, Radarr is
 * handed the path and answers with certainty, carrying the TMDB id with it.
 *
 * Written against Radarr's own OpenAPI document (`src/Radarr.Api.V3/
 * openapi.json` in the Radarr repository), not against a guess: the shape of
 * `MovieResource`, the `X-Api-Key` header and the `tmdbId` query parameter all
 * come from there.
 *
 * `GET /api/v3/movie` returns the whole library in one reply, which is a few
 * megabytes for a large one. That is the only call Radarr offers that can
 * match a path — there is no "which film is this file" endpoint — and it is
 * one request rather than a search per file, so it is the cheaper shape
 * despite the size. The request says `large` for that reason: the transport's
 * ordinary eight-megabyte ceiling was sized for subtitles, and a library past
 * it failed every identify with "that address sent more than this expects".
 *
 * The library is not the whole of what Radarr knows, though, and for a file
 * that has just landed it is the wrong half: a download Radarr is still
 * fetching, or finished fetching ten minutes ago, is not in the library and
 * will not be for a while. Its queue and its history are, and they are asked
 * after the library rather than instead of it — see `activity.ts`.
 */

import type { MetadataMatch, MetadataProvider } from './types.js'
import { asArray, asNumber, asRecord, asText, baseUrl, readJson, isProblem } from './types.js'
import { matchesByName, samePath } from './names.js'
import { historyRequest, readHistory, readQueueMatches } from './activity.js'
import { queueRequest } from './queue.js'

export { samePath }

export const RADARR_ID = 'radarr'

export const radarr: MetadataProvider = {
  id: RADARR_ID,
  name: 'Radarr',
  site: 'https://radarr.video',
  needs: 'url-and-api-key',
  summary: 'Your own film library. Identifies a file by where it is rather than by what it is called.',
  kinds: ['movie'],
  matchesByPath: true,

  search(query, credential) {
    const base = baseUrl(credential.url)
    if (!base) {
      return { problem: 'No Radarr address.', hint: 'Set one under Connections in Settings.', needsLogin: true }
    }
    if (!credential.apiKey) {
      return { problem: 'No Radarr API key.', hint: 'Settings → General → Security in Radarr.', needsLogin: true }
    }
    if (query.kind !== 'movie') {
      return { problem: 'Radarr only knows about films; this is an episode.' }
    }

    // A tmdbId narrows the reply to one film, which is worth doing whenever
    // something already knows it. Otherwise the whole library comes back and
    // the match is made here, against the path.
    const whole = query.tmdbId == null
    const url = whole
      ? `${base}/api/v3/movie`
      : `${base}/api/v3/movie?tmdbId=${encodeURIComponent(String(query.tmdbId))}`

    // Only the unfiltered call is the whole library; narrowed to one film the
    // reply is a few kilobytes and wants the ordinary ceiling.
    return {
      url,
      headers: { 'X-Api-Key': credential.apiKey, Accept: 'application/json' },
      ...(whole ? { large: true } : {})
    }
  },

  readSearch(reply, query) {
    if (reply.status === 401) {
      return { problem: 'Radarr rejected the API key.', hint: 'Check it under Connections in Settings.', needsLogin: true }
    }
    if (reply.status >= 400) return { problem: `Radarr answered ${reply.status}.` }

    const body = readJson(reply, 'Radarr')
    if (isProblem(body)) return body

    const matches: MetadataMatch[] = []

    for (const entry of asArray(body)) {
      const movie = asRecord(entry)
      if (!movie) continue

      const file = asRecord(movie.movieFile)
      const filePath = asText(file?.path)
      /*
       * Radarr reports the film's folder and, separately, the file in it, and
       * either can be what we are holding. Matched by name rather than by
       * path: the same library is `/data/media/Films/...` to Radarr in a
       * container and `/Volumes/MEDIA/Movies/...` here, and comparing those
       * compares two different answers to a question nobody asked. An exact
       * path is still tried first, because where both ends do share a mount
       * it is the strongest statement there is and it costs one comparison.
       */
      const pathMatch =
        samePath(filePath, query.filePath) ||
        matchesByName(query.filePath, [filePath, asText(file?.relativePath), asText(movie.path), asText(movie.folderName)])

      const title = asText(movie.title)
      if (!title) continue

      const id = asNumber(movie.id)
      matches.push({
        provider: RADARR_ID,
        id: String(id ?? ''),
        kind: 'movie',
        title,
        year: asNumber(movie.year) ? String(asNumber(movie.year)) : undefined,
        date: asText(movie.releaseDate) ?? asText(movie.physicalRelease) ?? asText(movie.inCinemas),
        overview: asText(movie.overview),
        genres: asArray(movie.genres).map(asText).filter((g): g is string => Boolean(g)),
        imdbId: asText(movie.imdbId),
        tmdbId: asNumber(movie.tmdbId),
        // Radarr records both of these against the film and neither is in
        // its queue, so they are worth taking where they exist. It knows
        // nothing about who is in it; that is fetched from the database
        // under the TMDB id Radarr carries.
        studios: asText(movie.studio) ? [asText(movie.studio)!] : undefined,
        certification: asText(movie.certification),
        filePath: query.filePath,
        pathMatch: Boolean(pathMatch)
      })
    }

    /*
     * A path match is an answer; everything else is a list.
     *
     * When Radarr has placed this exact file, there is nothing to choose
     * between — offering the other four hundred films in the library beside it
     * would be absurd. Without one, the whole library is the wrong thing to
     * hand back, so it is refused rather than dumped on the caller: Radarr
     * does not know this file, and saying so is the useful answer.
     */
    const exact = matches.filter((match) => match.pathMatch)
    if (exact.length > 0) return exact
    if (query.tmdbId != null) return matches
    if (query.filePath) {
      return {
        problem: 'Radarr’s library has no film of that name.',
        hint: 'It may not have been imported yet, which is the usual case for something that has only just downloaded.'
      }
    }
    return matches
  },

  /*
   * Asked in turn when the library has nothing. The queue first, because a
   * download in progress is the thing most likely to be sitting in a watch
   * folder right now, and the history second, because it holds everything
   * that has finished and left the queue since.
   */
  also: [
    {
      id: 'radarr-queue',
      request: (_query, credential) => queueRequest('radarr', credential),
      read: (reply, query) => readQueueMatches(reply, 'radarr', query)
    },
    {
      id: 'radarr-history',
      request: (_query, credential) => historyRequest('radarr', credential),
      read: (reply, query) => readHistory(reply, 'radarr', query)
    }
  ]
}
