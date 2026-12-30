/**
 * TheTVDB, as a provider.
 *
 * Television, in depth, and that is the whole reason it is here. The database
 * beside it answers about films and series alike and is asked for a series by
 * a title guessed out of a file name; TheTVDB is a television database first,
 * and the place it earns its keep is the episode — the name, the air date and
 * the summary of one numbered instalment, which is exactly what a guessed
 * episode title gets wrong and what nobody notices is wrong until the file is
 * in Plex.
 *
 * It is the one metadata service here that signs in: a key is traded for a
 * bearer token, the token lasts about a month, and nothing on disk holds one.
 * `login`/`readLogin` below are that trade, and the service layer makes it
 * reactively — it is a refusal carrying `tokenRejected` that buys a sign-in,
 * never one carrying `needsLogin`. The difference is load-bearing and is
 * written out at every site here that sets either.
 *
 * Written against TheTVDB's published OpenAPI document, as recorded in
 * `docs/reference/thetvdb-v4-api.md`: every path, parameter and field name
 * below comes from there, and where that document says nothing the code says
 * so and tolerates both answers.
 */

import type { MetadataMatch, MetadataProvider, ProviderProblem, ServiceCredential } from './types.js'
import { asArray, asNumber, asRecord, asText, isProblem, readJson } from './types.js'

export const TVDB_ID = 'tvdb'

/** The one address this provider talks to; v4 is the only version there is. */
const BASE = 'https://api4.thetvdb.com/v4'

/**
 * How many names to keep for the cast.
 *
 * A series' extended record lists every character of every season — a long
 * running show runs to several hundred, most of them one-episode parts — and
 * all of them joined into one tag is neither readable nor what anybody means
 * by "who is in it". Twenty-five is about where a billing order stops being
 * informative, and because the list is sorted by TheTVDB's own `sort` the
 * names kept are the billed ones rather than an arbitrary slice.
 */
const CAST_CAP = 25

/**
 * The refusal for "there is no key in Settings", which is not a sign-in.
 *
 * `needsLogin` and never `tokenRejected`: this is built before any request
 * leaves, and the only thing that would fix it is the person pasting a key.
 * A sign-in here would POST the empty key they never pasted, once per file,
 * and then tell them their key was not accepted.
 */
function noKey(): ProviderProblem {
  return {
    problem: 'No TheTVDB key.',
    hint: 'Register one at thetvdb.com and paste it under Connections in Settings.',
    needsLogin: true
  }
}

/**
 * The refusal for "the service turned this request's token down".
 *
 * `tokenRejected` and never `needsLogin`: a request was made and answered,
 * and this is the only refusal the metadata service layer signs in for. A
 * plain refusal here, or one carrying `needsLogin`, means this provider never
 * signs in at all — and nothing about that looks like a bug, because lookups
 * simply always fail.
 */
function tokenRefused(): ProviderProblem {
  return { problem: 'TheTVDB turned the token down.', tokenRejected: true }
}

/**
 * The bearer header, and nothing at all when there is no token yet.
 *
 * Deliberately not `Bearer undefined`. The first request of a run is made
 * without one: the 401 it earns is what tells the service layer to sign in,
 * and that is the design rather than an oversight — nothing here can know
 * whether a token has expired, so asking and being refused is cheaper than
 * signing in before every lookup.
 */
function bearer(credential: ServiceCredential): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (credential.token) headers.Authorization = `Bearer ${credential.token}`
  return headers
}

/**
 * The bare numeric id a series path wants.
 *
 * A search result carries two ids and only one of them works here: `id` is
 * `series-12345` and `tvdb_id` is `12345`. `readSearch` takes the second, so
 * a match whose id still has the prefix is a bug in this file rather than
 * something to paper over, and it is refused by name so that it says so.
 */
function seriesId(id: string): number | undefined {
  const number = asNumber(id)
  return number !== undefined && Number.isInteger(number) && number > 0 ? number : undefined
}

function texts(value: unknown): string[] {
  return asArray(value)
    .map((entry) => asText(entry))
    .filter((entry): entry is string => entry !== undefined)
}

/**
 * An IMDB id out of a `remote_ids` list, found by what the source is called.
 *
 * By name rather than by the numeric `type`, because the meaning of those
 * numbers is not in the specification and a guessed one would quietly tag
 * files with somebody else's id. The comparison is case-insensitive and by
 * containment: the specification gives the shape of `sourceName` but not its
 * spelling, and "IMDB" and "IMDb" are both plausible.
 */
function imdbFrom(value: unknown): string | undefined {
  for (const entry of asArray(value)) {
    const remote = asRecord(entry)
    if (!remote) continue
    if (!(asText(remote.sourceName)?.toLowerCase() ?? '').includes('imdb')) continue
    const id = asText(remote.id)
    if (id) return id
  }
  return undefined
}

/**
 * A themoviedb.org id out of the same `remote_ids` list, where one is given.
 *
 * Read because of what a match without one cannot do rather than because
 * anything tags with it: `tmdb-artwork.ts` builds its image request out of
 * this number and answers `[]` without it, so a series identified here would
 * walk past the TMDB rung of the artwork ladder however well set up that rung
 * is. Every other provider hands the ladder something it can spend — Sonarr
 * reads one off its own series record — and TheTVDB was the first that never
 * could, which quietly cost the posters a plain `['tmdb']` would have found
 * for anything Apple has never carried.
 *
 * Matched by source name and defensively, as `imdbFrom` is, and for a
 * stronger reason: **the recorded specification does not say which
 * `sourceName` values exist**, only that the field is there. So "TheMovieDB",
 * "TheMovieDB.com" and "TMDB" are all plausible spellings of the one source
 * and all three are accepted, case ignored. `/sources/types` is the endpoint
 * that would settle the set; until somebody calls it, no entry means nothing
 * to add rather than an error, which is the answer the artwork ladder already
 * knows how to walk past.
 */
function tmdbFrom(value: unknown): number | undefined {
  for (const entry of asArray(value)) {
    const remote = asRecord(entry)
    if (!remote) continue
    const source = asText(remote.sourceName)?.toLowerCase() ?? ''
    if (!source.includes('moviedb') && !source.includes('tmdb') && !source.includes('movie database')) continue
    const id = asNumber(remote.id)
    // A TMDB id is a positive integer and the field is a string here; a
    // record that says anything else is one this cannot use.
    if (id !== undefined && Number.isInteger(id) && id > 0) return id
  }
  return undefined
}

/**
 * The certificate, preferring the American one.
 *
 * A series carries a content rating per country and they do not agree, so one
 * has to be chosen; the US rating is the one Apple's own `TV-MA` vocabulary is
 * written in, which is what `metadata/ratings.ts` translates into. Where there
 * is no US entry the first is better than nothing — a certificate in the wrong
 * system is still shown to somebody before it is written.
 *
 * `usa` is not from the specification, and the comment used to say it was.
 * The document records the `country` field and stops: it states neither the
 * values nor their case. The three-character form is an inference from the
 * search endpoint's own `country` parameter, which the document does describe
 * as "a 3 character country code". So the comparison is lowercased, the value
 * is a guess, and the guess fails safe — a miss falls through to the first
 * rating rather than to nothing. What would settle it is one call to
 * `/content/ratings`, which lists them.
 */
function certificationFrom(value: unknown): string | undefined {
  const ratings = asArray(value)
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => entry !== undefined)
  const american = ratings.find((rating) => asText(rating.country)?.toLowerCase() === 'usa')
  return asText((american ?? ratings[0])?.name)
}

type CreditRole = 'cast' | 'directors' | 'screenwriters' | 'producers' | 'composers'

/**
 * Which credit list a `peopleType` belongs in; anything else is dropped.
 *
 * The specification names `Actor`, `Director`, `Writer` and `Producer` and
 * then says "and so on", so `composer` is an inference and not a quotation.
 * Dropping an unrecognised type rather than guessing at it is what makes that
 * safe: a wrong inference loses a credit, and can never file somebody under
 * the wrong one. `/people/types` is the endpoint that would settle the full
 * list.
 */
const CREDIT_OF: Record<string, CreditRole | undefined> = {
  actor: 'cast',
  director: 'directors',
  writer: 'screenwriters',
  producer: 'producers',
  composer: 'composers'
}

/**
 * Everybody who worked on the series, split by what they did.
 *
 * Two things here are worth saying out loud. The name taken is `personName`
 * and never `name`: in a `Character` record `name` is the *character* — a cast
 * list of Walter White and Jesse Pinkman rather than of the actors — and the
 * two fields are both strings, so nothing but reading the specification tells
 * them apart.
 *
 * And `peopleType` is matched lowercased. The specification says it is the
 * string that separates an Actor from a Director without fixing its case, and
 * a credit silently dropped because the service wrote `ACTOR` would look like
 * a series with no cast rather than like a bug.
 */
function creditsFrom(value: unknown): Partial<MetadataMatch> {
  const found = new Map<CreditRole, { name: string; order: number }[]>()

  for (const entry of asArray(value)) {
    const character = asRecord(entry)
    if (!character) continue
    const role = CREDIT_OF[asText(character.peopleType)?.toLowerCase() ?? '']
    if (!role) continue
    // The actor, not the part they played.
    const name = asText(character.personName)
    if (!name) continue
    const list = found.get(role) ?? []
    if (list.some((person) => person.name === name)) continue
    list.push({ name, order: asNumber(character.sort) ?? Number.MAX_SAFE_INTEGER })
    found.set(role, list)
  }

  // Billing order, for the one list that has one: `sort` is TheTVDB's own
  // ordering of the cast, and a cast capped at `CAST_CAP` without it would
  // keep whichever twenty-five the reply happened to list first. The sort is
  // stable, so anyone the service gave no `sort` keeps their place behind
  // those it did.
  const billed = found.get('cast')
  if (billed) billed.sort((one, other) => one.order - other.order)

  // Written out one field at a time rather than by indexing the match: a role
  // with nobody in it has to be absent and not present-and-undefined, because
  // these are spread over a match that may already carry credits.
  const credits: Partial<MetadataMatch> = {}
  const named = (role: CreditRole): string[] | undefined => found.get(role)?.map((person) => person.name)
  const cast = named('cast')
  if (cast) credits.cast = cast.slice(0, CAST_CAP)
  const directors = named('directors')
  if (directors) credits.directors = directors
  const screenwriters = named('screenwriters')
  if (screenwriters) credits.screenwriters = screenwriters
  const producers = named('producers')
  if (producers) credits.producers = producers
  const composers = named('composers')
  if (composers) credits.composers = composers
  return credits
}

export const tvdb: MetadataProvider = {
  id: TVDB_ID,
  name: 'TheTVDB',
  site: 'https://thetvdb.com',
  needs: 'api-key',
  summary:
    'Television, in depth: the episode’s own title, air date and summary, where a guessed one is usually wrong. Needs a key you register with them.',
  kinds: ['tv'],
  matchesByPath: false,

  /**
   * Trade the key for a token.
   *
   * The PIN is left out of the body entirely when there is none, which is
   * TheTVDB's own instruction — "completely remove `pin` from your call" —
   * and not the same as sending an empty one. Only a user-supported key has a
   * PIN at all.
   */
  login(credential) {
    const key = credential.apiKey?.trim()
    if (!key) return noKey()
    const pin = credential.password?.trim()
    const body: { apikey: string; pin?: string } = { apikey: key }
    if (pin) body.pin = pin
    return {
      url: `${BASE}/login`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    }
  },

  /**
   * The token, or why there is not one.
   *
   * The status is read before the body because a 401 here has nothing to do
   * with an expired token — there was no token, that was the point of the
   * call — and everything to do with the key in Settings. So it is
   * `needsLogin`: signing in again is precisely what has just failed.
   */
  readLogin(reply) {
    if (reply.status === 401) {
      return {
        problem: 'TheTVDB did not accept that key.',
        hint: 'Check it, and the PIN if your key is a user-supported one, under Connections in Settings.',
        needsLogin: true
      }
    }
    const parsed = readJson(reply, 'TheTVDB')
    if (isProblem(parsed)) return parsed
    const token = asText(asRecord(asRecord(parsed)?.data)?.token)
    if (token) return { token }
    return { problem: `TheTVDB refused the sign-in (${reply.status}).`, needsLogin: true }
  },

  /**
   * Ask for the series by name.
   *
   * `type=series` rather than filtering afterwards: a search for "Fargo"
   * otherwise comes back with the film first, and the kind is something this
   * provider knows for certain about itself.
   */
  search(query, credential) {
    if (!credential.apiKey?.trim()) return noKey()
    if (!query.title) {
      return { problem: 'Nothing to search TheTVDB for — no title could be read from the file name.' }
    }
    const parameters = new URLSearchParams({ query: query.title, type: 'series' })
    // `query` rather than the deprecated `q`, and the year only when it is
    // one: the parameter is a number to TheTVDB, and a "year" of `1080p`
    // read out of a release name would narrow a good search to nothing.
    if (query.year && /^\d{4}$/.test(query.year)) parameters.set('year', query.year)
    return { url: `${BASE}/search?${parameters.toString()}`, headers: bearer(credential) }
  },

  readSearch(reply, query) {
    // The 401. Everything about TheTVDB signing in hangs off this flag, and
    // `needsLogin` here — which is what every other provider in this folder
    // sets for a rejected key — would mean it never signs in at all.
    //
    // And this is the line that changes if a 403 turns out to mean a stale
    // token rather than a forbidden one. The specification does not say what
    // an expired bearer token is answered with, so 403 is left as a plain
    // refusal rather than guessed into a sign-in: a wrong guess spends a
    // login and a retry on every request to an endpoint the account is not
    // entitled to, and replaces a status the person can look up with "the
    // token was turned down". The same three lines are in `readDetails` and
    // `readEnrich`, and they move together or not at all.
    if (reply.status === 401) return tokenRefused()
    if (reply.status >= 400) return { problem: `TheTVDB answered ${reply.status}.` }

    const body = readJson(reply, 'TheTVDB')
    if (isProblem(body)) return body

    const matches: MetadataMatch[] = []
    for (const entry of asArray(asRecord(body)?.data)) {
      const result = asRecord(entry)
      if (!result) continue
      // `type=series` was asked for; honouring it again here costs nothing
      // and means a reply that ignored the parameter cannot put a film, a
      // person or a production company into a list of series.
      if (asText(result.type)?.toLowerCase() !== 'series') continue

      // `tvdb_id`, never `id`: `id` is `series-12345` and would 404 the
      // details call. The specification has both and they look alike.
      const id = asText(result.tvdb_id)
      const title = asText(result.name)
      if (!id || !title) continue

      const genres = texts(result.genres)

      matches.push({
        provider: TVDB_ID,
        id,
        kind: 'tv',
        title,
        year: asText(result.year),
        overview: asText(result.overview),
        // A string in the specification; `asNumber` reads it either way, in
        // case it is ever sent as the number it plainly is.
        tvdbId: asNumber(result.tvdb_id),
        imdbId: imdbFrom(result.remote_ids),
        // Not for tagging: this is what the artwork ladder's TMDB rung needs
        // before it can ask for a poster. See `tmdbFrom`.
        tmdbId: tmdbFrom(result.remote_ids),
        network: asText(result.network),
        genres: genres.length > 0 ? genres : undefined,
        // TheTVDB has never seen this machine.
        pathMatch: false,
        // The numbers travel with the answer: the search was for a series and
        // the question was about one episode of it. See the same note on the
        // TMDB provider — dropped here, `enrich` has nothing to ask for.
        season: query.season,
        episode: query.episode,
        filePath: query.filePath
      })
    }
    return matches
  },

  /**
   * The series in full: its genres, its network, its certificate, its cast.
   *
   * Without `short=true`, which is documented to drop `characters` — and
   * `characters` is where every credit on this service comes from, so the
   * short version of this record is the one version that cannot answer the
   * question it is being asked.
   */
  details(match, credential) {
    if (!credential.apiKey?.trim()) return noKey()
    const id = seriesId(match.id)
    if (id === undefined) return { problem: `Not a TheTVDB series id: ${match.id}` }
    return { url: `${BASE}/series/${id}/extended`, headers: bearer(credential) }
  },

  readDetails(reply, match) {
    // The second of the three places a 403 would have to be added, were one
    // ever shown to mean an expired token; see the note in `readSearch`.
    if (reply.status === 401) return tokenRefused()
    if (reply.status >= 400) return { problem: `TheTVDB answered ${reply.status}.` }

    const body = readJson(reply, 'TheTVDB')
    if (isProblem(body)) return body
    const series = asRecord(asRecord(body)?.data)
    if (!series) return { problem: 'TheTVDB sent nothing readable for that series.' }

    const genres = asArray(series.genres)
      .map((entry) => asText(asRecord(entry)?.name))
      .filter((name): name is string => name !== undefined)

    return {
      ...match,
      // The series' summary, kept where it belongs: `enrich` below fills in
      // the episode's own, and they are not the same sentence.
      seriesOverview: asText(series.overview) ?? match.seriesOverview,
      genres: genres.length > 0 ? genres : match.genres,
      // The network it first went out on, and where the record only knows who
      // shows it now, that.
      network:
        asText(asRecord(series.originalNetwork)?.name) ??
        asText(asRecord(series.latestNetwork)?.name) ??
        match.network,
      certification: certificationFrom(series.contentRatings) ?? match.certification,
      // The extended record carries the same list under a different spelling.
      // Worth a second look because the artwork ladder reads the filled-in
      // match, and a search reply that omitted `remote_ids` would otherwise
      // have settled the question for good.
      tmdbId: match.tmdbId ?? tmdbFrom(series.remoteIds),
      ...creditsFrom(series.characters)
    }
  },

  /**
   * The episode itself.
   *
   * `default` is the series' own ordering, which is what the numbers in a file
   * name almost always mean. `page=0` is marked required by the specification
   * and has that default anyway; it is sent rather than relied upon.
   *
   * Asked only when both numbers are known, because the specification is
   * explicit that an `episodeNumber` without a `season` is a 400.
   */
  enrich(match, credential) {
    if (match.kind !== 'tv' || match.season == null || match.episode == null) {
      return { problem: 'TheTVDB has nothing more to add without a season and an episode number.' }
    }
    if (!credential.apiKey?.trim()) return noKey()
    const id = seriesId(match.id)
    if (id === undefined) return { problem: `Not a TheTVDB series id: ${match.id}` }
    const parameters = new URLSearchParams({
      page: '0',
      season: String(match.season),
      episodeNumber: String(match.episode)
    })
    return { url: `${BASE}/series/${id}/episodes/default?${parameters.toString()}`, headers: bearer(credential) }
  },

  readEnrich(reply, match) {
    // The third of them, and the one that would be noticed last: an episode
    // call that stops working leaves the series named and only the episode's
    // own title missing. See the note in `readSearch`.
    if (reply.status === 401) return tokenRefused()
    if (reply.status >= 400) return { problem: `TheTVDB answered ${reply.status}.` }

    const body = readJson(reply, 'TheTVDB')
    if (isProblem(body)) return body
    const episode = asRecord(asArray(asRecord(asRecord(body)?.data)?.episodes)[0])

    /*
     * An empty list is an answer, not a failure.
     *
     * The specification says an unrecognised season type returns an empty
     * `episodes` list rather than an error, and a series with no episode at
     * that number returns the same thing. Either way there is nothing to add,
     * and the match that came in is still the right answer about which series
     * this is — a refusal here would throw that away for a missing episode
     * title.
     */
    if (!episode) return match

    return {
      ...match,
      episodeTitle: asText(episode.name) ?? match.episodeTitle,
      // The episode's own summary and date, with the series' kept apart in
      // `seriesOverview`.
      overview: asText(episode.overview) ?? match.overview,
      date: asText(episode.aired) ?? match.date,
      // What the service says these are, over what the file name said.
      season: asNumber(episode.seasonNumber) ?? match.season,
      episode: asNumber(episode.number) ?? match.episode
    }
  }
}

/** Kept honest by the compiler, as the others are. */
export type TvdbCredentialShape = ServiceCredential
