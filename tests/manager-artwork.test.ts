/**
 * Radarr and Sonarr as places a picture comes from.
 *
 * The case the fetch rungs exist for is a title with nothing beside it to
 * copy from that the catalogues cannot answer about — and for a file this
 * person owns, the two services that put it where it is are the best answer
 * there is: they already hold a record for the exact release, with a poster
 * and a fanart against it, behind credentials the app already has.
 *
 * Two things are held to here that nothing else in the suite covers.
 *
 *   - **A film never asks Sonarr and a series never asks Radarr**, and not
 *     because this file says so: `radarr.kinds` and `sonarr.kinds` are the
 *     naming side's own answer and the provider reads them.
 *   - **The key goes to the address Settings holds and nowhere else.** The
 *     picture is fetched from the person's own server, never from the
 *     `remoteUrl` the record also carries — which `net.rs` would refuse
 *     anyway, since TheTVDB's and fanart.tv's image hosts are in neither
 *     the fixed list nor Settings.
 *
 * The ladder tests at the bottom go through the real `artworkProviders` and
 * the real walk, because the thing most likely to go wrong is not the
 * provider but the registry: a source that compiles, lists and never gets
 * asked is this project's commonest failure.
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { managerImageUrl, managerImages, managerRequest } from '@shared/metadata/manager-artwork.js'
import type { MetadataMatch } from '@shared/metadata/providers/types.js'
import { artworkFinder, type ArtworkRequest } from '@shared/plex/artwork-source.js'
import { artworkProviders } from '@shared/plex/artwork-providers.js'
import type { HttpReply, HttpRequest } from '@shared/providers/http.js'
import type { AppSettings } from '@shared/types.js'

const RADARR = 'http://nas:7878'
const SONARR = 'http://nas:8989'
const APPLE = 'https://uts-api.itunes.apple.com/uts/v3'

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])

function settings(patch: Partial<AppSettings> = {}): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    artwork: true,
    artworkShape: 'poster',
    radarrUrl: RADARR,
    radarrApiKey: 'r-key',
    sonarrUrl: SONARR,
    sonarrApiKey: 's-key',
    ...patch
  }
}

/*
 * Both fixtures carry a TMDB id *and* a TheTVDB id, and that is deliberate:
 * it is the only thing that makes "a film never asks Sonarr" mean anything.
 * Without an id the wrong service could be asked about, it would offer
 * nothing whether `kinds` were consulted or not, and the test would pass on
 * a provider that had never heard of `kinds` at all.
 *
 * For the series it is also simply true — Sonarr records a series' TMDB id
 * beside its TheTVDB one, and `sonarr.ts` carries both forward. For the film
 * it is not: nothing shipped puts a TVDB id on a film today. It is here
 * because what has to stop a film reaching Sonarr is `sonarr.kinds`, not the
 * accident of an empty field, and that accident is one naming service away
 * from ending.
 */

/** A film Radarr itself named, so it carries Radarr's own id for the record. */
const film: MetadataMatch = {
  provider: 'radarr',
  id: '15',
  kind: 'movie',
  title: 'Dune',
  year: '2021',
  tmdbId: 438631,
  tvdbId: 371572,
  pathMatch: true
}

/** An episode Sonarr named, carrying the series id, TheTVDB's and TMDB's. */
const episode: MetadataMatch = {
  provider: 'sonarr',
  id: '7',
  kind: 'tv',
  title: 'Andor',
  tmdbId: 83867,
  tvdbId: 371572,
  season: 1,
  episode: 4,
  pathMatch: true
}

/** A film the database named: no Radarr id, but the id Radarr indexes by. */
const fromTmdb: MetadataMatch = {
  provider: 'tmdb',
  id: '438631',
  kind: 'movie',
  title: 'Dune',
  tmdbId: 438631,
  pathMatch: false
}

const MOVIE = JSON.stringify({
  id: 15,
  title: 'Dune',
  tmdbId: 438631,
  images: [
    {
      coverType: 'banner',
      url: '/MediaCover/15/banner.jpg?lastWrite=1',
      remoteUrl: 'https://image.tmdb.org/t/p/original/banner.jpg'
    },
    {
      coverType: 'poster',
      url: '/MediaCover/15/poster.jpg?lastWrite=1',
      remoteUrl: 'https://image.tmdb.org/t/p/original/poster.jpg'
    },
    {
      coverType: 'fanart',
      url: '/MediaCover/15/fanart.jpg?lastWrite=1',
      remoteUrl: 'https://image.tmdb.org/t/p/original/fanart.jpg'
    }
  ]
})

/*
 * One series, as `GET /api/v3/series/{id}` really answers: a bare object.
 * The list call answers with an array of the same, which is why both shapes
 * appear in `services()` below.
 */
const SERIES = JSON.stringify({
  id: 7,
  title: 'Andor',
  tvdbId: 371572,
  tmdbId: 83867,
  images: [
    {
      coverType: 'poster',
      url: '/MediaCover/7/poster.jpg?lastWrite=2',
      remoteUrl: 'https://artworks.thetvdb.com/banners/posters/x.jpg'
    },
    {
      coverType: 'fanart',
      url: '/MediaCover/7/fanart.jpg?lastWrite=2',
      remoteUrl: 'https://artworks.thetvdb.com/banners/fanart/x.jpg'
    }
  ]
})

/** A transport that records what it was asked and answers from a script. */
function transport(answer: (request: HttpRequest) => HttpReply) {
  const seen: HttpRequest[] = []
  const fetch = async (request: HttpRequest): Promise<HttpReply> => {
    seen.push(request)
    return answer(request)
  }
  return { seen, urls: (): string[] => seen.map((one) => one.url), fetch }
}

/** Radarr and Sonarr answering, and Apple saying nothing at all. */
function services(): ReturnType<typeof transport> {
  return transport((request) => {
    if (request.url === `${RADARR}/api/v3/movie/15`) return { status: 200, text: MOVIE }
    if (request.url.startsWith(`${RADARR}/api/v3/movie?`)) return { status: 200, text: `[${MOVIE}]` }
    if (request.url === `${SONARR}/api/v3/series/7`) return { status: 200, text: SERIES }
    if (request.url.startsWith(`${SONARR}/api/v3/series?`)) return { status: 200, text: `[${SERIES}]` }
    // Only the API route answers with a picture. `/MediaCover/` is what the
    // record reports and what the web interface serves; with authentication
    // on it answers the key with a redirect to the sign-in page, which is a
    // 302 and an HTML body and never a JPEG.
    for (const base of [RADARR, SONARR]) {
      if (request.url.startsWith(`${base}/api/v3/mediacover/`)) return { status: 200, bytes: JPEG }
      if (request.url.startsWith(`${base}/MediaCover/`)) return { status: 302, text: '<html>sign in</html>' }
    }
    // Apple's handshake, which is the first thing its provider asks for. A
    // 503 is Apple saying nothing, so that rung offers nothing.
    if (request.url.startsWith(APPLE)) return { status: 503 }
    return { status: 404, text: '{}' }
  })
}

describe('what each service is asked for', () => {
  it('answers to the id the order setting uses, under the name the ladder reports', () => {
    const net = services()
    expect(managerImages('radarr', settings(), net.fetch).id).toBe('radarr')
    expect(managerImages('radarr', settings(), net.fetch).name).toBe('Radarr')
    expect(managerImages('sonarr', settings(), net.fetch).id).toBe('sonarr')
    expect(managerImages('sonarr', settings(), net.fetch).name).toBe('Sonarr')
  })

  it('asks for the service’s own record when the service named the file', () => {
    expect(managerRequest('radarr', RADARR, film)).toBe(`${RADARR}/api/v3/movie/15`)
    expect(managerRequest('sonarr', SONARR, episode)).toBe(`${SONARR}/api/v3/series/7`)
  })

  it('asks by a database id when somebody else named the file', () => {
    expect(managerRequest('radarr', RADARR, fromTmdb)).toBe(`${RADARR}/api/v3/movie?tmdbId=438631`)
    expect(managerRequest('sonarr', SONARR, { ...episode, provider: 'tvdb', id: 'x' })).toBe(
      `${SONARR}/api/v3/series?tvdbId=371572`
    )
  })

  /*
   * The shipped naming default, which is the configuration most people are
   * in: `namingOrder` is `['tmdb']`, the TMDB provider sets no `tvdbId`, and
   * `lookUpForRepair` hands the ladder that match as it came. Sonarr indexes
   * by TheTVDB, so asking only for a TheTVDB id meant a ticked, fully
   * configured, healthy-looking Sonarr that could never once answer.
   */
  it('asks Sonarr by the TMDB id when that is all a match carries', () => {
    const namedByTheDatabase: MetadataMatch = {
      provider: 'tmdb',
      id: '83867',
      kind: 'tv',
      title: 'Andor',
      tmdbId: 83867,
      season: 1,
      episode: 4,
      pathMatch: false
    }
    expect(namedByTheDatabase.tvdbId, 'the premise: no TheTVDB id anywhere on it').toBeUndefined()
    expect(managerRequest('sonarr', SONARR, namedByTheDatabase)).toBe(`${SONARR}/api/v3/series?tmdbId=83867`)
  })

  it('prefers the id each service is actually built on', () => {
    // Both ids present: Sonarr is asked by TheTVDB's, which is the one its
    // own query parameter takes.
    expect(managerRequest('sonarr', SONARR, { ...episode, provider: 'tmdb', id: 'x' })).toBe(
      `${SONARR}/api/v3/series?tvdbId=371572`
    )
  })

  /*
   * Sonarr writes a literal `0` into `tmdbId` and `tvdbId` for a record it
   * has not mapped, and both the naming provider and the queue reader carry
   * that through. A zero is "no id", here as everywhere else in the module.
   */
  it('reads a zero as no id at all, and falls through to the next one', () => {
    expect(managerRequest('sonarr', SONARR, { ...episode, provider: 'tmdb', id: 'x', tvdbId: 0 })).toBe(
      `${SONARR}/api/v3/series?tmdbId=83867`
    )
    expect(
      managerRequest('sonarr', SONARR, { ...episode, provider: 'tmdb', id: 'x', tvdbId: 0, tmdbId: 0 })
    ).toBeUndefined()
    expect(managerRequest('radarr', RADARR, { ...fromTmdb, tmdbId: 0 })).toBeUndefined()
  })

  it('asks nothing at all about a match that carries neither', () => {
    // A match with no database id of any kind yields no request rather than
    // a 404. Radarr knows one id and one only, so a TheTVDB id is no id.
    expect(managerRequest('radarr', RADARR, { ...fromTmdb, tmdbId: undefined })).toBeUndefined()
    expect(
      managerRequest('sonarr', SONARR, { ...episode, provider: 'tmdb', tvdbId: undefined, tmdbId: undefined })
    ).toBeUndefined()
  })

  it('sends the key as a header on the record call', async () => {
    const net = services()
    await managerImages('radarr', settings(), net.fetch).ask(film, 'poster')
    expect(net.seen[0]?.headers).toEqual({ 'X-Api-Key': 'r-key', Accept: 'application/json' })
  })
})

describe('which picture each one offers', () => {
  it('takes the copy on the person’s own server, never the remote one', async () => {
    const net = services()
    const candidates = await managerImages('radarr', settings(), net.fetch).ask(film, 'poster')
    expect(candidates).toEqual([
      { url: `${RADARR}/api/v3/mediacover/15/poster.jpg?lastWrite=1`, aspectRatio: 2 / 3 },
      { url: `${RADARR}/api/v3/mediacover/15/fanart.jpg?lastWrite=1`, aspectRatio: 16 / 9 }
    ])
    for (const one of candidates) expect(one.url).not.toContain('image.tmdb.org')
  })

  it('puts the wide one first when wide is what was asked for', async () => {
    const net = services()
    const candidates = await managerImages('sonarr', settings(), net.fetch).ask(episode, 'wide')
    expect(candidates).toEqual([
      { url: `${SONARR}/api/v3/mediacover/7/fanart.jpg?lastWrite=2`, aspectRatio: 16 / 9 },
      { url: `${SONARR}/api/v3/mediacover/7/poster.jpg?lastWrite=2`, aspectRatio: 2 / 3 }
    ])
  })

  it('leaves a banner alone, whichever shape was asked for', async () => {
    const net = services()
    for (const shape of ['poster', 'wide'] as const) {
      const candidates = await managerImages('radarr', settings(), net.fetch).ask(film, shape)
      expect(candidates.map((one) => one.url).join(' ')).not.toContain('banner')
    }
  })

  it('picks the right record out of a reply wider than it asked for', async () => {
    // A service that ignored the query parameter and answered with the whole
    // library. The foreign id is what picks the record out, so no picture
    // belonging to another film can be written from it.
    const whole = `[{"id":1,"tmdbId":9,"images":[{"coverType":"poster","url":"/MediaCover/1/poster.jpg"}]},${MOVIE}]`
    const net = transport(() => ({ status: 200, text: whole }))
    const candidates = await managerImages('radarr', settings(), net.fetch).ask(fromTmdb, 'poster')
    expect(candidates[0]?.url).toBe(`${RADARR}/api/v3/mediacover/15/poster.jpg?lastWrite=1`)
  })

  /*
   * Two ids on one match naming two *different* records, which every other
   * fixture in this file deliberately does not do — and that is the point.
   *
   * `foreignId` makes the id a request is built from and the id a record is
   * picked by the same id by construction. Nothing else here would say if
   * that stopped: everywhere else both ids name the same record, so a
   * re-split would pass green. This is the fixture that cannot.
   *
   * It is a real state and not a contrivance. TheTVDB's `remote_ids` are
   * community-contributed, so a series can carry somebody else's TMDB id;
   * and a service that does not recognise a query parameter answers with the
   * whole library rather than an error, which is the reply shape below.
   * Picking by the other id there writes the wrong series' poster into
   * somebody's episode, which is worse than writing none.
   */
  it('picks the record out by the id it asked by, and not by the other one', async () => {
    const somebodyElse = {
      id: 99,
      title: 'Somebody Else',
      tvdbId: 111111,
      // The id this match carries, on a series that is not this one.
      tmdbId: 83867,
      images: [{ coverType: 'poster', url: '/MediaCover/99/poster.jpg' }]
    }
    const andor = {
      id: 7,
      title: 'Andor',
      tvdbId: 371572,
      tmdbId: 424242,
      images: [{ coverType: 'poster', url: '/MediaCover/7/poster.jpg' }]
    }
    const net = transport(() => ({ status: 200, text: JSON.stringify([somebodyElse, andor]) }))
    // `episode` carries both ids, and here they name different records.
    const candidates = await managerImages('sonarr', settings(), net.fetch).ask(
      { ...episode, provider: 'tmdb', id: 'x' },
      'poster'
    )
    expect(net.urls(), 'asked by TheTVDB\u2019s id').toEqual([`${SONARR}/api/v3/series?tvdbId=371572`])
    expect(candidates, 'and picked by the same one').toEqual([
      { url: `${SONARR}/api/v3/mediacover/7/poster.jpg`, aspectRatio: 2 / 3 }
    ])
  })

  it('takes nothing at all from a reply holding no record of this title', async () => {
    const someoneElse = '[{"id":1,"tmdbId":9,"images":[{"coverType":"poster","url":"/MediaCover/1/poster.jpg"}]}]'
    const net = transport(() => ({ status: 200, text: someoneElse }))
    expect(await managerImages('radarr', settings(), net.fetch).ask(fromTmdb, 'poster')).toEqual([])
  })

  it('takes the one record it asked for by the service\u2019s own id', async () => {
    // A match Radarr made and recorded no TMDB id against, which is the one
    // case the foreign id cannot decide.
    const own = { ...film, tmdbId: undefined, tvdbId: undefined }
    const net = transport(() => ({ status: 200, text: '{"id":15,"images":[{"coverType":"poster","url":"/MediaCover/15/poster.jpg"}]}' }))
    expect(await managerImages('radarr', settings(), net.fetch).ask(own, 'poster')).toEqual([
      { url: `${RADARR}/api/v3/mediacover/15/poster.jpg`, aspectRatio: 2 / 3 }
    ])
    expect(net.urls()).toEqual([`${RADARR}/api/v3/movie/15`])
  })

  /*
   * The record reports where the web interface serves the picture; this asks
   * for it where the API key is accepted. `/MediaCover/` answers a request
   * carrying the key with a redirect to the sign-in page whenever
   * authentication is on, which Sonarr v4 and Radarr v5 made mandatory — so
   * the reported path is the one route that cannot be used.
   */
  it('asks for the picture under the route that takes the key', () => {
    expect(managerImageUrl(RADARR, '/MediaCover/15/poster.jpg?lastWrite=1')).toBe(
      `${RADARR}/api/v3/mediacover/15/poster.jpg?lastWrite=1`
    )
    // A Radarr behind a reverse proxy, with `urlBase` set and typed into
    // Settings. The reply's path already carries it, so it is not said twice
    // — and the rewrite happens inside it, not in front of it.
    expect(managerImageUrl('http://nas/radarr', '/radarr/MediaCover/15/poster.jpg')).toBe(
      'http://nas/radarr/api/v3/mediacover/15/poster.jpg'
    )
    // An absolute address of its own is taken only when it is the one
    // Settings holds; anywhere else is nothing, not a request.
    expect(managerImageUrl(RADARR, `${RADARR}/MediaCover/15/poster.jpg`)).toBe(
      `${RADARR}/api/v3/mediacover/15/poster.jpg`
    )
    expect(managerImageUrl(RADARR, 'https://artworks.thetvdb.com/x.jpg')).toBeUndefined()
    // Anything else the record points at is left exactly as it is.
    expect(managerImageUrl(RADARR, '/something/else.jpg')).toBe(`${RADARR}/something/else.jpg`)
  })
})

describe('a film and a series are different questions', () => {
  /*
   * 5c, and the mechanism is the naming side's own `kinds`. Asserted on the
   * transport and not only on the answer: "offered nothing" would also be
   * true of a service that was asked and refused, and the claim is that it
   * is never asked.
   */
  it('never asks Sonarr about a film, and never asks Radarr about a series', async () => {
    const forFilm = services()
    expect(await managerImages('sonarr', settings(), forFilm.fetch).ask(film, 'poster')).toEqual([])
    expect(forFilm.seen).toEqual([])

    const forSeries = services()
    expect(await managerImages('radarr', settings(), forSeries.fetch).ask(episode, 'poster')).toEqual([])
    expect(forSeries.seen).toEqual([])
  })

  it('does ask the one that does know, so the test above is not vacuous', async () => {
    const forFilm = services()
    expect(await managerImages('radarr', settings(), forFilm.fetch).ask(film, 'poster')).not.toEqual([])

    const forSeries = services()
    expect(await managerImages('sonarr', settings(), forSeries.fetch).ask(episode, 'poster')).not.toEqual([])
  })
})

describe('a source that is not finished being set up', () => {
  it('asks nothing at all with an address and no key, or a key and no address', async () => {
    for (const half of [
      { radarrApiKey: '' },
      { radarrUrl: '' },
      { radarrUrl: '   ', radarrApiKey: '   ' }
    ]) {
      const net = services()
      expect(await managerImages('radarr', settings(half), net.fetch).ask(film, 'poster')).toEqual([])
      expect(net.seen).toEqual([])
    }
  })

  it('offers nothing when the service refuses, breaks or talks nonsense', async () => {
    const rejected = managerImages('radarr', settings(), async () => ({ status: 401, text: '{}' }))
    expect(await rejected.ask(film, 'poster')).toEqual([])

    const down = managerImages('radarr', settings(), () => Promise.reject(new Error('not answering')))
    expect(await down.ask(film, 'poster')).toEqual([])

    const nonsense = managerImages('radarr', settings(), async () => ({ status: 200, text: '<html>' }))
    expect(await nonsense.ask(film, 'poster')).toEqual([])

    const silent = managerImages('radarr', settings(), async () => ({ status: 200 }))
    expect(await silent.ask(film, 'poster')).toEqual([])

    const empty = managerImages('radarr', settings(), async () => ({ status: 200, text: '{"images":"no"}' }))
    expect(await empty.ask(film, 'poster')).toEqual([])
  })

  it('offers nothing when reading the match itself throws', async () => {
    // Working out the request happens inside the provider, so the guarantee
    // that nothing here throws has to hold there too.
    const bad = {
      ...fromTmdb,
      get tmdbId(): number {
        throw new Error('boom')
      }
    } as MetadataMatch
    const net = services()
    expect(await managerImages('radarr', settings(), net.fetch).ask(bad, 'poster')).toEqual([])
    expect(net.seen).toEqual([])
  })
})

describe('fetching the picture itself', () => {
  it('sends the key with it, and takes the bytes', async () => {
    const net = services()
    const got = await managerImages('radarr', settings(), net.fetch).get(`${RADARR}/api/v3/mediacover/15/poster.jpg`)
    expect(got).toEqual(JPEG)
    expect(net.seen[0]).toEqual({
      url: `${RADARR}/api/v3/mediacover/15/poster.jpg`,
      binary: true,
      headers: { 'X-Api-Key': 'r-key' }
    })
  })

  it('will not send the key to an address Settings does not hold', async () => {
    const net = services()
    expect(await managerImages('radarr', settings(), net.fetch).get('https://elsewhere.example/x.jpg')).toBeUndefined()
    expect(await managerImages('radarr', settings(), net.fetch).get(`${SONARR}/api/v3/mediacover/7/poster.jpg`)).toBeUndefined()
    expect(net.seen, 'not one request, so not one key sent').toEqual([])
  })

  it('takes no bytes from a refusal, a break or an empty body', async () => {
    const refused = managerImages('radarr', settings(), async () => ({ status: 404 }))
    expect(await refused.get(`${RADARR}/api/v3/mediacover/15/poster.jpg`)).toBeUndefined()

    const down = managerImages('radarr', settings(), () => Promise.reject(new Error('not answering')))
    expect(await down.get(`${RADARR}/api/v3/mediacover/15/poster.jpg`)).toBeUndefined()

    const nothing = managerImages('radarr', settings(), async () => ({ status: 200, bytes: new Uint8Array() }))
    expect(await nothing.get(`${RADARR}/api/v3/mediacover/15/poster.jpg`)).toBeUndefined()
  })
})

/* ------------------------------------------------------------------ *
 * The ladder, through the real register
 * ------------------------------------------------------------------ */

/** A folder with nothing in it, so the neighbour rung has no answer. */
const emptyFolder = {
  paths: {
    join: (...parts: string[]): string => parts.join('/'),
    dirname: (value: string): string => value.slice(0, value.lastIndexOf('/')),
    basename: (value: string): string => value.slice(value.lastIndexOf('/') + 1),
    extname: (value: string): string => {
      const dot = value.lastIndexOf('.')
      return dot > value.lastIndexOf('/') ? value.slice(dot) : ''
    },
    relative: (_from: string, to: string): string => to,
    isAbsolute: (value: string): boolean => value.startsWith('/'),
    sep: '/'
  },
  list: async (): Promise<[]> => [],
  stat: async (): Promise<undefined> => undefined,
  readRange: async (): Promise<Uint8Array> => new Uint8Array()
}

function walk(
  app: AppSettings,
  fetch: (request: HttpRequest) => Promise<HttpReply>
): ReturnType<typeof artworkFinder> {
  // The real register, so a source that is described but never registered
  // fails here rather than passing on a fake that stands in for it.
  return artworkFinder({ host: emptyFolder, settings: app, providers: artworkProviders(app, fetch) })
}

const aFilm: ArtworkRequest = {
  directory: '/lib/Movies/Dune (2021)',
  stem: 'Dune (2021)',
  isEpisode: false,
  match: film
}

const anEpisode: ArtworkRequest = {
  directory: '/lib/TV/Andor/Season 01',
  stem: 'Andor - S01E04',
  isEpisode: true,
  season: 1,
  show: 'Andor',
  match: episode
}

describe('the ladder, with the two managers in the order', () => {
  it('gives a film with no neighbour and no Apple answer the picture Radarr holds', async () => {
    const net = services()
    const app = settings({ artworkOrder: ['neighbours', 'apple', 'radarr'] })
    const found = await walk(app, net.fetch).find(aFilm)

    expect(found?.from).toBe('Radarr')
    expect(found?.artwork).toEqual({ bytes: JPEG, kind: 'jpeg' })
    // The rungs above it were genuinely walked and genuinely had nothing:
    // the folder was listed and Apple was asked before Radarr was.
    expect(net.urls()[0]).toContain(APPLE)
    expect(net.urls()).toContain(`${RADARR}/api/v3/movie/15`)
  })

  it('gives an episode the picture Sonarr holds for its series', async () => {
    const net = services()
    const app = settings({ artworkOrder: ['neighbours', 'sonarr'] })
    const found = await walk(app, net.fetch).find(anEpisode)
    expect(found?.from).toBe('Sonarr')
    expect(net.urls()).toEqual([`${SONARR}/api/v3/series/7`, `${SONARR}/api/v3/mediacover/7/poster.jpg?lastWrite=2`])
  })

  /*
   * The whole gap, end to end, in the configuration most people are in: the
   * shipped naming default is `['tmdb']`, so the match the ladder is handed
   * carries a TMDB id and no TheTVDB one. Asking Sonarr for a TheTVDB id
   * alone made a ticked, fully configured Sonarr answer nothing, for ever,
   * with nothing anywhere saying why.
   */
  it('gives an episode named by the database the picture Sonarr holds', async () => {
    const net = services()
    const app = settings({ artworkOrder: ['sonarr'] })
    const found = await walk(app, net.fetch).find({
      ...anEpisode,
      match: { provider: 'tmdb', id: '83867', kind: 'tv', title: 'Andor', tmdbId: 83867, season: 1, pathMatch: false }
    })
    expect(found?.from).toBe('Sonarr')
    expect(net.urls()).toEqual([
      `${SONARR}/api/v3/series?tmdbId=83867`,
      `${SONARR}/api/v3/mediacover/7/poster.jpg?lastWrite=2`
    ])
  })

  it('walks straight past the one that does not know, even when it is first', async () => {
    // The wrong service first in each case, so being skipped is the only way
    // the right one can answer — and so that "never asked" is a claim about
    // the rung and not about the one below it never being reached.
    const forFilm = services()
    expect((await walk(settings({ artworkOrder: ['sonarr', 'radarr'] }), forFilm.fetch).find(aFilm))?.from).toBe(
      'Radarr'
    )
    expect(forFilm.urls().join(' '), 'a film asked Sonarr').not.toContain(SONARR)

    const forSeries = services()
    expect((await walk(settings({ artworkOrder: ['radarr', 'sonarr'] }), forSeries.fetch).find(anEpisode))?.from).toBe(
      'Sonarr'
    )
    expect(forSeries.urls().join(' '), 'a series asked Radarr').not.toContain(RADARR)
  })

  it('honours where they were dragged to', async () => {
    // Apple answering as well as Radarr, so the order is the only thing that
    // decides which picture the file gets.
    const answering = (request: HttpRequest): HttpReply => {
      if (request.url.startsWith(`${APPLE}/configurations`)) return { status: 200, text: CONFIGURATION }
      if (request.url.startsWith(`${APPLE}/search`)) return { status: 200, text: SEARCH }
      if (request.url.startsWith(`${APPLE}/movies/`)) return { status: 200, text: DETAILS }
      if (request.url.startsWith(POSTER)) return { status: 200, bytes: JPEG }
      if (request.url === `${RADARR}/api/v3/movie/15`) return { status: 200, text: MOVIE }
      if (request.url.startsWith(`${RADARR}/api/v3/mediacover/`)) return { status: 200, bytes: JPEG }
      return { status: 404, text: '{}' }
    }

    const above = transport(answering)
    const first = await walk(settings({ artworkOrder: ['radarr', 'apple'] }), above.fetch).find(aFilm)
    expect(first?.from).toBe('Radarr')

    const below = transport(answering)
    const second = await walk(settings({ artworkOrder: ['apple', 'radarr'] }), below.fetch).find(aFilm)
    expect(second?.from).toBe('tv.apple.com')
  })

  it('is not offered at all with an address and no key', async () => {
    const net = services()
    const app = settings({ artworkOrder: ['radarr'], radarrApiKey: '' })
    let lookedUp = 0
    const found = await walk(app, net.fetch).find({
      ...aFilm,
      match: undefined,
      identify: async () => {
        lookedUp += 1
        return film
      }
    })

    expect(found).toBeUndefined()
    expect(net.seen).toEqual([])
    /*
     * And the lookup never happened either, which is the half the provider's
     * own guard cannot give. `isSetUp` is asked above the memo as well as
     * above the call, so a half-finished source costs nothing at all — not
     * the request, and not the round trip that works out what the file is.
     * A provider that merely refused would still have spent that.
     */
    expect(lookedUp, 'a lookup spent on a rung with nowhere to put it').toBe(0)
  })

  /*
   * Test 5. The two of them off is the state every existing machine is in,
   * because the stored order is the one `defaults.ts` shipped — so this is
   * the claim that adding them changed nothing for anybody who has not
   * ticked them.
   */
  it('changes nothing for an order that does not hold them, however they are configured', async () => {
    const net = transport((request) => {
      if (request.url.startsWith(`${APPLE}/configurations`)) return { status: 200, text: CONFIGURATION }
      if (request.url.startsWith(`${APPLE}/search`)) return { status: 200, text: SEARCH }
      if (request.url.startsWith(`${APPLE}/movies/`)) return { status: 200, text: DETAILS }
      if (request.url.startsWith(POSTER)) return { status: 200, bytes: JPEG }
      return { status: 404, text: '{}' }
    })
    const app = settings({ artworkOrder: [...DEFAULT_SETTINGS.artworkOrder] })
    expect(app.artworkOrder, 'the premise').toEqual(['neighbours', 'apple', 'tmdb'])

    const found = await walk(app, net.fetch).find(aFilm)
    expect(found?.from).toBe('tv.apple.com')
    expect(net.urls().join(' '), 'Radarr was reached').not.toContain(RADARR)
    expect(net.urls().join(' '), 'Sonarr was reached').not.toContain(SONARR)
  })
})

/* Apple's replies, trimmed to the branches its provider reads. */
const POSTER = 'https://is1-ssl.mzstatic.com/image/thumb/Features113/v4/82/45/7a/mzl.xjecalql.png/'
const CONFIGURATION = JSON.stringify({
  data: { applicationProps: { requiredParamsMap: { Default: { caller: 'js', sf: '143441' } } } }
})
const SEARCH = JSON.stringify({
  data: {
    canvas: {
      shelves: [{ items: [{ id: 'umc.cmc.dune', title: 'Dune', type: 'Movie', releaseDate: 1632268800000 }] }]
    }
  }
})
const DETAILS = JSON.stringify({
  data: {
    content: {
      images: {
        contentImageTall: { url: `${POSTER}{w}x{h}.{f}`, width: 1680, height: 3636 },
        posterArt: { url: `${POSTER}{w}x{h}tc.{f}`, width: 3840, height: 2160 }
      }
    }
  }
})
