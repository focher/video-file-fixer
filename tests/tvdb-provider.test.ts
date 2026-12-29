/**
 * TheTVDB, against replies shaped like the real ones.
 *
 * The bodies here follow TheTVDB's published OpenAPI document as recorded in
 * `docs/reference/thetvdb-v4-api.md` — `SearchResult`, `SeriesExtendedRecord`,
 * `Character`, `ContentRating`, `EpisodeBaseRecord` — cut down to the fields
 * this provider reads. A provider is tested against a saved reply or not
 * honestly tested at all.
 *
 * The first two tests are the ones that matter most, and neither of them is
 * about a wire format. `ProviderProblem` carries two flags that look
 * interchangeable: `needsLogin` means the key in Settings is missing, and
 * `tokenRejected` means a request was made and the service turned the token
 * down. Only the second makes the service layer sign in, so a 401 answered
 * with `needsLogin` is a TheTVDB that never signs in, and a missing key
 * answered with `tokenRejected` is an empty key POSTed once per file. Nothing
 * in the type system can tell the two apart, which is why both halves of each
 * are asserted here: present *and* absent.
 */

import { describe, expect, it } from 'vitest'
import { askOrder, METADATA_PROVIDERS, isProblem, metadataProviderById } from '@shared/metadata/providers/index.js'
import { tvdb, TVDB_ID } from '@shared/metadata/providers/tvdb.js'
import { placeInOrder } from '@shared/metadata/order.js'
import { credentialFor } from '@shared/metadata/credentials.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { imageRequests } from '@shared/metadata/tmdb-artwork.js'
import type { HttpReply, MetadataMatch, MetadataQuery } from '@shared/metadata/providers/types.js'

const KEY = { apiKey: 'a-key-of-their-own' }
const SIGNED_IN = { apiKey: 'a-key-of-their-own', token: 'a-token' }

function ok(body: unknown): HttpReply {
  return { status: 200, text: JSON.stringify(body) }
}

const QUERY: MetadataQuery = { kind: 'tv', title: 'Severance', year: '2022', season: 2, episode: 6 }

/** A `SearchResult`, with both of the two ids it carries. */
const RESULT = {
  id: 'series-371980',
  tvdb_id: '371980',
  name: 'Severance',
  type: 'series',
  year: '2022',
  overview: 'Mark leads a team of office workers.',
  network: 'Apple TV+',
  genres: ['Drama', 'Science Fiction'],
  remote_ids: [
    { id: '11280740', type: 2, sourceName: 'TheMovieDB.com' },
    { id: 'tt11280740', type: 2, sourceName: 'IMDB' }
  ]
}

/** A match as `readSearch` would have made it. */
function matched(over: Partial<MetadataMatch> = {}): MetadataMatch {
  return {
    provider: TVDB_ID,
    id: '371980',
    kind: 'tv',
    title: 'Severance',
    pathMatch: false,
    season: 2,
    episode: 6,
    ...over
  }
}

/* ------------------------------------------------------------------ *
 * The two flags, each on its own path
 * ------------------------------------------------------------------ */

describe('the flag a refusal carries', () => {
  it('says needsLogin, and not tokenRejected, when no key has been pasted', () => {
    const refusal = tvdb.search(QUERY, {})
    if (!isProblem(refusal)) throw new Error('a search with no key should be refused')
    expect(refusal.needsLogin).toBe(true)
    // The half that is easy to leave out: a refusal setting both would pass a
    // test that only looked for the flag it wanted.
    expect(refusal.tokenRejected).toBeUndefined()

    const login = tvdb.login?.({})
    if (!login || !isProblem(login)) throw new Error('a sign-in with no key should be refused')
    expect(login.needsLogin).toBe(true)
    expect(login.tokenRejected).toBeUndefined()
  })

  it('says the same on the details and episode calls, which also refuse without a key', () => {
    // The other two sites that build a refusal before any request leaves.
    // They were right by inspection and by nothing else, and a refusal that
    // picked up `tokenRejected` here would POST the empty key nobody pasted
    // once per file and then report that the key was not accepted.
    const details = tvdb.details?.(matched(), {})
    if (!details || !isProblem(details)) throw new Error('a details call with no key should be refused')
    expect(details.needsLogin).toBe(true)
    expect(details.tokenRejected).toBeUndefined()

    // Past the season-and-episode guard, which comes first and is a
    // different refusal: `matched()` carries both numbers.
    const enriched = tvdb.enrich?.(matched(), {})
    if (!enriched || !isProblem(enriched)) throw new Error('an episode call with no key should be refused')
    expect(enriched.needsLogin).toBe(true)
    expect(enriched.tokenRejected).toBeUndefined()
    expect(enriched.problem).toContain('No TheTVDB key.')
  })

  it('says tokenRejected, and not needsLogin, when the service answers 401', () => {
    const refusal = tvdb.readSearch({ status: 401, text: '' }, QUERY)
    if (!isProblem(refusal)) throw new Error('a 401 should be refused')
    expect(refusal.tokenRejected).toBe(true)
    // `needsLogin` here would send somebody to check a key that is fine, and
    // would stop the service layer ever signing in.
    expect(refusal.needsLogin).toBeUndefined()
  })

  it('says tokenRejected on a 401 from the details and episode calls too', () => {
    const details = tvdb.readDetails?.({ status: 401, text: '' }, matched())
    if (!details || !isProblem(details)) throw new Error('a 401 should be refused')
    expect(details.tokenRejected).toBe(true)
    expect(details.needsLogin).toBeUndefined()

    const enriched = tvdb.readEnrich?.({ status: 401, text: '' }, matched())
    if (!enriched || !isProblem(enriched)) throw new Error('a 401 should be refused')
    expect(enriched.tokenRejected).toBe(true)
    expect(enriched.needsLogin).toBeUndefined()
  })

  it('says needsLogin when the sign-in itself is turned down', () => {
    const refusal = tvdb.readLogin?.({ status: 401, text: '' })
    if (!refusal || !isProblem(refusal)) throw new Error('a rejected key should be refused')
    // Not `tokenRejected`: signing in again is exactly what has just failed.
    expect(refusal.needsLogin).toBe(true)
    expect(refusal.tokenRejected).toBeUndefined()
    expect(refusal.problem).toContain('did not accept')
  })
})

/* ------------------------------------------------------------------ *
 * Signing in
 * ------------------------------------------------------------------ */

describe('the sign-in', () => {
  it('leaves pin out of the body entirely when there is no PIN', () => {
    const request = tvdb.login?.(KEY)
    if (!request || isProblem(request)) throw new Error('a key should buy a sign-in request')
    expect(request.method).toBe('POST')
    expect(request.url).toBe('https://api4.thetvdb.com/v4/login')
    const body = JSON.parse(request.body ?? '{}') as Record<string, unknown>
    // On the keys of the parsed object, not on a substring of the text: the
    // letters `pin` turn up inside an API key by chance.
    expect(Object.keys(body)).toEqual(['apikey'])
  })

  it('sends pin when there is one', () => {
    const request = tvdb.login?.({ apiKey: 'a-key-of-their-own', password: '1234' })
    if (!request || isProblem(request)) throw new Error('a key should buy a sign-in request')
    const body = JSON.parse(request.body ?? '{}') as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(['apikey', 'pin'])
    expect(body.pin).toBe('1234')
  })

  it('treats a PIN of spaces as no PIN at all', () => {
    const request = tvdb.login?.({ apiKey: 'a-key-of-their-own', password: '   ' })
    if (!request || isProblem(request)) throw new Error('a key should buy a sign-in request')
    expect(Object.keys(JSON.parse(request.body ?? '{}') as Record<string, unknown>)).toEqual(['apikey'])
  })

  it('reads the token out of data', () => {
    const read = tvdb.readLogin?.(ok({ status: 'success', data: { token: 'a-token' } }))
    if (!read || isProblem(read)) throw new Error('a token should be read')
    expect(read.token).toBe('a-token')
  })

  it('names the status when a sign-in fails for some other reason', () => {
    const refusal = tvdb.readLogin?.({ status: 503, text: '{}' })
    if (!refusal || !isProblem(refusal)) throw new Error('a 503 should be refused')
    expect(refusal.problem).toContain('503')
  })
})

/* ------------------------------------------------------------------ *
 * The search
 * ------------------------------------------------------------------ */

describe('searching', () => {
  it('asks for series by name, with the year', () => {
    const request = tvdb.search(QUERY, SIGNED_IN)
    if (isProblem(request)) throw new Error('a titled query should buy a request')
    expect(request.url).toContain('https://api4.thetvdb.com/v4/search?')
    expect(request.url).toContain('query=Severance')
    expect(request.url).toContain('type=series')
    expect(request.url).toContain('year=2022')
    expect(request.headers?.Authorization).toBe('Bearer a-token')
  })

  it('leaves out a year that is not one', () => {
    const request = tvdb.search({ kind: 'tv', title: 'Severance', year: '1080p' }, SIGNED_IN)
    if (isProblem(request)) throw new Error('a titled query should buy a request')
    expect(request.url).not.toContain('year=')
  })

  it('builds the request without a token, because the 401 is what signs in', () => {
    const request = tvdb.search(QUERY, KEY)
    if (isProblem(request)) throw new Error('a key with no token should still buy a request')
    expect(request.headers?.Authorization).toBeUndefined()
  })

  it('refuses when no title could be read from the file name', () => {
    const refusal = tvdb.search({ kind: 'tv' }, SIGNED_IN)
    expect(isProblem(refusal)).toBe(true)
  })

  it('takes the id from tvdb_id and not from the prefixed id', () => {
    const matches = tvdb.readSearch(ok({ data: [RESULT] }), QUERY)
    if (isProblem(matches)) throw new Error('a good reply should be read')
    expect(matches).toHaveLength(1)
    expect(matches[0].id).toBe('371980')
    expect(matches[0].id).not.toContain('series-')
    expect(matches[0].tvdbId).toBe(371980)
  })

  it('drops a result that is not a series', () => {
    const film = { ...RESULT, id: 'movie-19', tvdb_id: '19', name: 'Severance', type: 'movie' }
    const matches = tvdb.readSearch(ok({ data: [film, RESULT] }), QUERY)
    if (isProblem(matches)) throw new Error('a good reply should be read')
    expect(matches.map((match) => match.id)).toEqual(['371980'])
  })

  it('finds the IMDB id in remote_ids by its source name', () => {
    const matches = tvdb.readSearch(ok({ data: [RESULT] }), QUERY)
    if (isProblem(matches)) throw new Error('a good reply should be read')
    expect(matches[0].imdbId).toBe('tt11280740')
  })

  /*
   * The id the artwork ladder spends.
   *
   * A match with no `tmdbId` cannot be asked for a poster — `imageRequests`
   * answers `[]` and the rung is walked past — so a series TheTVDB named and
   * Apple has never carried came back with no picture at all, from a ladder
   * the person never changed. Every other provider hands the ladder a number
   * it can spend; this one had to be taught to.
   */
  it('finds the themoviedb.org id in remote_ids, so the artwork ladder can spend it', () => {
    const matches = tvdb.readSearch(ok({ data: [RESULT] }), QUERY)
    if (isProblem(matches)) throw new Error('a good reply should be read')
    expect(matches[0].tmdbId).toBe(11280740)
    // The point of reading it, stated as the thing a person would notice.
    expect(imageRequests(matches[0], 'poster')).toEqual(['tv/11280740/season/2/images'])
  })

  /*
   * The recorded specification does not say what `sourceName` holds, so the
   * spelling is matched by containment and these are the plausible ones.
   * `/sources/types` is what would settle the set.
   */
  it('accepts the spellings a TMDB source could plausibly be given', () => {
    for (const sourceName of ['TheMovieDB.com', 'themoviedb', 'TMDB', 'The Movie Database']) {
      const reply = ok({ data: [{ ...RESULT, remote_ids: [{ id: '11280740', type: 2, sourceName }] }] })
      const matches = tvdb.readSearch(reply, QUERY)
      if (isProblem(matches)) throw new Error('a good reply should be read')
      expect(matches[0].tmdbId, sourceName).toBe(11280740)
    }
  })

  /*
   * And absence is nothing to add, not a failure: the match is still the
   * right answer about which series this is, and the ladder already knows
   * how to walk past a rung that cannot answer.
   */
  it('leaves the id unset when no source offers one, and reads no other service as TMDB', () => {
    const none = ok({
      data: [
        {
          ...RESULT,
          remote_ids: [
            { id: 'tt11280740', type: 2, sourceName: 'IMDB' },
            // A numeric id belonging to somebody else. Nothing in the shape
            // of the entry says whose it is but the name, so a match that
            // took the first number it saw would point the poster request
            // at another service's series and get a stranger's artwork.
            { id: '41428', type: 4, sourceName: 'TV Maze' }
          ]
        }
      ]
    })
    const matches = tvdb.readSearch(none, QUERY)
    if (isProblem(matches)) throw new Error('a good reply should be read')
    expect(matches[0].tmdbId).toBeUndefined()
    // The rest of the match survives it, which is the half that matters.
    expect(matches[0].title).toBe('Severance')
    expect(matches[0].imdbId).toBe('tt11280740')
    expect(imageRequests(matches[0], 'poster')).toEqual([])

    // An id that is not a number is the same answer rather than a number
    // that would 404 somebody else's series into the poster.
    const rubbish = ok({ data: [{ ...RESULT, remote_ids: [{ id: 'tv-11280740', sourceName: 'TheMovieDB.com' }] }] })
    const read = tvdb.readSearch(rubbish, QUERY)
    if (isProblem(read)) throw new Error('a good reply should be read')
    expect(read[0].tmdbId).toBeUndefined()
  })

  it('carries the season, the episode and the file path through from the query', () => {
    const matches = tvdb.readSearch(ok({ data: [RESULT] }), { ...QUERY, filePath: '/tv/Severance/s02e06.mkv' })
    if (isProblem(matches)) throw new Error('a good reply should be read')
    expect(matches[0].season).toBe(2)
    expect(matches[0].episode).toBe(6)
    expect(matches[0].filePath).toBe('/tv/Severance/s02e06.mkv')
    expect(matches[0].pathMatch).toBe(false)
  })

  it('names the status for anything else that went wrong', () => {
    const refusal = tvdb.readSearch({ status: 500, text: '' }, QUERY)
    if (!isProblem(refusal)) throw new Error('a 500 should be refused')
    expect(refusal.problem).toContain('500')
    expect(refusal.tokenRejected).toBeUndefined()
  })
})

/* ------------------------------------------------------------------ *
 * The series in full
 * ------------------------------------------------------------------ */

const EXTENDED = {
  data: {
    id: 371980,
    name: 'Severance',
    overview: 'Mark leads a team of office workers whose memories have been surgically divided.',
    genres: [
      { id: 18, name: 'Drama', slug: 'drama' },
      { id: 10765, name: 'Science Fiction', slug: 'science-fiction' }
    ],
    originalNetwork: { id: 4330, name: 'Apple TV+', country: 'usa' },
    latestNetwork: { id: 4330, name: 'Somewhere Else', country: 'gbr' },
    contentRatings: [
      { id: 1, name: '15', country: 'gbr', contentType: 'episode' },
      { id: 2, name: 'TV-MA', country: 'usa', contentType: 'episode' }
    ],
    characters: [
      { id: 1, name: 'Mark Scout', personName: 'Adam Scott', peopleType: 'Actor', sort: 1 },
      { id: 2, name: 'Helly R.', personName: 'Britt Lower', peopleType: 'Actor', sort: 2 },
      { id: 3, name: 'Director', personName: 'Ben Stiller', peopleType: 'Director', sort: 0 },
      { id: 4, name: 'Writer', personName: 'Dan Erickson', peopleType: 'Writer', sort: 0 },
      { id: 5, name: 'Composer', personName: 'Theodore Shapiro', peopleType: 'Composer', sort: 0 },
      { id: 6, name: 'Producer', personName: 'Jackie Cohn', peopleType: 'Producer', sort: 0 }
    ]
  }
}

describe('the series in full', () => {
  it('asks for the extended record without short=true', () => {
    const request = tvdb.details?.(matched(), SIGNED_IN)
    if (!request || isProblem(request)) throw new Error('a match should buy a details request')
    expect(request.url).toBe('https://api4.thetvdb.com/v4/series/371980/extended')
    // `short=true` is documented to drop `characters`, which is every credit.
    expect(request.url).not.toContain('short')
  })

  /*
   * The second chance at the artwork id. The extended record spells the same
   * list `remoteIds`, and the ladder reads the filled-in match — so a search
   * reply that happened to omit `remote_ids` would otherwise have settled
   * the question for the whole run.
   */
  it('picks the themoviedb.org id out of the extended record when the search had none', () => {
    const reply = ok({ data: { ...EXTENDED.data, remoteIds: [{ id: '95396', type: 2, sourceName: 'TheMovieDB.com' }] } })
    const filled = tvdb.readDetails?.(ok(EXTENDED), matched())
    if (!filled || isProblem(filled)) throw new Error('a good reply should be read')
    // The premise: this record carries none, and nothing is invented.
    expect(filled.tmdbId).toBeUndefined()

    const withId = tvdb.readDetails?.(reply, matched())
    if (!withId || isProblem(withId)) throw new Error('a good reply should be read')
    expect(withId.tmdbId).toBe(95396)

    // And what the search already found is never overwritten by it.
    const fromSearch = tvdb.readDetails?.(reply, matched({ tmdbId: 11280740 }))
    if (!fromSearch || isProblem(fromSearch)) throw new Error('a good reply should be read')
    expect(fromSearch.tmdbId).toBe(11280740)
  })

  it('refuses an id that still carries the series- prefix', () => {
    const refusal = tvdb.details?.(matched({ id: 'series-371980' }), SIGNED_IN)
    if (!refusal || !isProblem(refusal)) throw new Error('a prefixed id should be refused')
    expect(refusal.problem).toContain('series-371980')
  })

  it('separates the cast from the crew by peopleType, and names the person and not the part', () => {
    const filled = tvdb.readDetails?.(ok(EXTENDED), matched())
    if (!filled || isProblem(filled)) throw new Error('a good reply should be read')
    expect(filled.cast).toEqual(['Adam Scott', 'Britt Lower'])
    expect(filled.directors).toEqual(['Ben Stiller'])
    expect(filled.screenwriters).toEqual(['Dan Erickson'])
    expect(filled.producers).toEqual(['Jackie Cohn'])
    expect(filled.composers).toEqual(['Theodore Shapiro'])
    // The characters' own names must appear nowhere: `name` is Mark Scout and
    // `personName` is Adam Scott, and both are strings.
    expect(filled.cast).not.toContain('Mark Scout')
    expect(filled.directors).not.toContain('Director')
  })

  it('bills the cast in the order TheTVDB sorted them', () => {
    const shuffled = {
      data: {
        ...EXTENDED.data,
        characters: [
          { id: 9, name: 'Burt', personName: 'Christopher Walken', peopleType: 'Actor', sort: 7 },
          { id: 1, name: 'Mark Scout', personName: 'Adam Scott', peopleType: 'Actor', sort: 1 }
        ]
      }
    }
    const filled = tvdb.readDetails?.(ok(shuffled), matched())
    if (!filled || isProblem(filled)) throw new Error('a good reply should be read')
    expect(filled.cast).toEqual(['Adam Scott', 'Christopher Walken'])
  })

  it('prefers the US content rating when the list holds more than one', () => {
    const filled = tvdb.readDetails?.(ok(EXTENDED), matched())
    if (!filled || isProblem(filled)) throw new Error('a good reply should be read')
    expect(filled.certification).toBe('TV-MA')
  })

  it('takes the first content rating when none of them is the US one', () => {
    const abroad = {
      data: { ...EXTENDED.data, contentRatings: [{ id: 1, name: '15', country: 'gbr' }] }
    }
    const filled = tvdb.readDetails?.(ok(abroad), matched())
    if (!filled || isProblem(filled)) throw new Error('a good reply should be read')
    expect(filled.certification).toBe('15')
  })

  it('reads the genres, the original network and the series summary', () => {
    const filled = tvdb.readDetails?.(ok(EXTENDED), matched())
    if (!filled || isProblem(filled)) throw new Error('a good reply should be read')
    expect(filled.genres).toEqual(['Drama', 'Science Fiction'])
    expect(filled.network).toBe('Apple TV+')
    expect(filled.seriesOverview).toContain('surgically divided')
  })

  it('falls back to the latest network when there is no original one', () => {
    const later = { data: { ...EXTENDED.data, originalNetwork: undefined } }
    const filled = tvdb.readDetails?.(ok(later), matched())
    if (!filled || isProblem(filled)) throw new Error('a good reply should be read')
    expect(filled.network).toBe('Somewhere Else')
  })
})

/* ------------------------------------------------------------------ *
 * The episode
 * ------------------------------------------------------------------ */

const EPISODE = {
  data: {
    series: { id: 371980, name: 'Severance' },
    episodes: [
      {
        id: 10126181,
        name: 'Attila',
        overview: 'Mark makes a discovery.',
        aired: '2025-02-14',
        seasonNumber: 2,
        number: 6
      }
    ]
  }
}

describe('the episode', () => {
  it('asks for one numbered episode in the default order', () => {
    const request = tvdb.enrich?.(matched(), SIGNED_IN)
    if (!request || isProblem(request)) throw new Error('a numbered match should buy a request')
    expect(request.url).toContain('https://api4.thetvdb.com/v4/series/371980/episodes/default?')
    expect(request.url).toContain('page=0')
    expect(request.url).toContain('season=2')
    expect(request.url).toContain('episodeNumber=6')
  })

  it('is refused when the season and the episode are not both known', () => {
    expect(isProblem(tvdb.enrich?.(matched({ season: 2, episode: undefined }), SIGNED_IN) ?? {})).toBe(true)
    expect(isProblem(tvdb.enrich?.(matched({ season: undefined, episode: 6 }), SIGNED_IN) ?? {})).toBe(true)
    expect(isProblem(tvdb.enrich?.(matched({ season: undefined, episode: undefined }), SIGNED_IN) ?? {})).toBe(true)
  })

  it('reads the episode’s own title, date and summary', () => {
    const filled = tvdb.readEnrich?.(ok(EPISODE), matched({ overview: 'The series summary.' }))
    if (!filled || isProblem(filled)) throw new Error('a good reply should be read')
    expect(filled.episodeTitle).toBe('Attila')
    expect(filled.date).toBe('2025-02-14')
    expect(filled.overview).toBe('Mark makes a discovery.')
    expect(filled.season).toBe(2)
    expect(filled.episode).toBe(6)
  })

  it('treats an empty episode list as nothing to add, and not as a refusal', () => {
    const before = matched({ overview: 'The series summary.' })
    const after = tvdb.readEnrich?.(ok({ data: { series: {}, episodes: [] } }), before)
    if (!after || isProblem(after)) throw new Error('an empty list is an answer, not a refusal')
    expect(after).toEqual(before)
  })
})

/* ------------------------------------------------------------------ *
 * In the registry
 * ------------------------------------------------------------------ */

describe('TheTVDB in the registry', () => {
  it('is registered under its own id', () => {
    expect(metadataProviderById('tvdb')).toBe(tvdb)
  })

  it('is never asked about a film', () => {
    expect(askOrder('movie', ['tvdb'])).toEqual([])
    expect(askOrder('tv', ['tvdb']).map((provider) => provider.id)).toEqual(['tvdb'])
  })

  it('goes in before themoviedb.org when somebody ticks it on', () => {
    const registry = METADATA_PROVIDERS.map((provider) => provider.id)
    expect(placeInOrder(DEFAULT_SETTINGS.namingOrder, 'tvdb', registry)).toEqual(['tvdb', 'tmdb'])
  })

  it('leaves the default naming order alone: nobody acquires a source they did not ask for', () => {
    expect(DEFAULT_SETTINGS.namingOrder).toEqual(['tmdb'])
  })

  it('is handed its key and its PIN, with the PIN as the password it is', () => {
    const settings = { ...DEFAULT_SETTINGS, tvdbApiKey: ' a-key ', tvdbPin: ' 1234 ' }
    expect(credentialFor(tvdb, settings)).toEqual({ apiKey: 'a-key', password: '1234' })
    expect(credentialFor(tvdb, DEFAULT_SETTINGS)).toEqual({ apiKey: undefined, password: undefined })
  })
})
