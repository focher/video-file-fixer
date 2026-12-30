/**
 * The services the artwork ladder asks, behind the seam.
 *
 * `artwork-source.ts` knows only `ArtworkProvider`. Everything TMDB-shaped —
 * which call answers a match, where the key goes, what the JSON is called,
 * which host serves the picture and at what size — now lives here, and this
 * is where it is held to.
 *
 * The policy these tests exist for is that nothing in this file may throw.
 * A repair is never failed over a picture, so a missing credential, a key the
 * service rejected, a service that is down and a reply that is rubbish are
 * all the same answer: nothing.
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { metadataProviderById } from '@shared/metadata/providers/index.js'
import type { MetadataMatch } from '@shared/metadata/providers/types.js'
import { ARTWORK_SOURCES, ARTWORK_SOURCE_ORDER } from '@shared/plex/artwork-order.js'
import { artworkProviders, tmdbImages } from '@shared/plex/artwork-providers.js'
import type { HttpReply, HttpRequest } from '@shared/providers/http.js'
import type { AppSettings } from '@shared/types.js'

const KEY = 'abcdef0123456789abcdef0123456789'

function settingsWith(tmdbCredential: string): AppSettings {
  return { ...DEFAULT_SETTINGS, artwork: true, artworkShape: 'poster', tmdbCredential }
}

const film: MetadataMatch = {
  provider: 'tmdb',
  id: '438631',
  kind: 'movie',
  title: 'Dune',
  tmdbId: 438631,
  pathMatch: false
}

const episode: MetadataMatch = {
  provider: 'tmdb',
  id: '83867',
  kind: 'tv',
  title: 'Andor',
  tmdbId: 83867,
  season: 1,
  episode: 4,
  pathMatch: false
}

/** A transport that records what it was asked and answers from a script. */
function transport(answer: (request: HttpRequest) => HttpReply | Promise<HttpReply>) {
  const seen: HttpRequest[] = []
  const fetch = async (request: HttpRequest): Promise<HttpReply> => {
    seen.push(request)
    return answer(request)
  }
  return { seen, fetch }
}

const POSTERS = JSON.stringify({
  posters: [
    { file_path: '/near.jpg', aspect_ratio: 0.667 },
    { file_path: '/far.jpg', aspect_ratio: 1.5 }
  ],
  backdrops: [{ file_path: '/wide.jpg', aspect_ratio: 1.778 }]
})

describe('the register of services', () => {
  it('holds Apple, the two library managers and themoviedb.org, and nothing has been added behind anyone’s back', () => {
    // The register is the set of services, not the order they are asked in:
    // that is `settings.artworkOrder`. `tests/apple-artwork.test.ts` holds
    // Apple itself and `tests/manager-artwork.test.ts` holds the two
    // managers; this is the register.
    const providers = artworkProviders(settingsWith(KEY), async () => ({ status: 200, text: '{}' }))
    expect(providers.map((one) => one.name)).toEqual(['tv.apple.com', 'Radarr', 'Sonarr', 'themoviedb.org'])
    expect(providers.map((one) => one.id)).toEqual(['apple', 'radarr', 'sonarr', 'tmdb'])
  })
})

describe('the registry of sources', () => {
  it('answers, for every shipped provider, to an id the registry knows', () => {
    const providers = artworkProviders(settingsWith(KEY), async () => ({ status: 200, text: '{}' }))
    for (const one of providers) expect(Object.keys(ARTWORK_SOURCES)).toContain(one.id)
  })

  it('lists every source once, in an order the shipped default follows', () => {
    expect([...ARTWORK_SOURCE_ORDER].sort()).toEqual(Object.keys(ARTWORK_SOURCES).sort())
    expect(new Set(ARTWORK_SOURCE_ORDER).size).toBe(ARTWORK_SOURCE_ORDER.length)
    // Every shipped default is a source, and they are in registry order.
    const shipped = DEFAULT_SETTINGS.artworkOrder
    expect(ARTWORK_SOURCE_ORDER.filter((id) => shipped.includes(id))).toEqual(shipped)
  })

  /*
   * "Off unless configured", which is the whole of what the two library
   * managers ship as.
   *
   * The registry and the default list are different decisions with different
   * reach. A machine that already has settings has the shipped default stored
   * verbatim, so adding an id to `defaults.ts` would reach only a fresh
   * install; adding it to `ARTWORK_SOURCE_ORDER` reaches everybody, and all it
   * does is put the source under "Not asked" with its hint, and decide where
   * it lands the moment somebody ticks it. So: registry yes, default no, and
   * neither a new machine nor an old one ever asks Radarr or Sonarr for a
   * picture until the person says to.
   */
  it('ships Radarr and Sonarr in the registry and in nobody’s order', () => {
    expect([...ARTWORK_SOURCE_ORDER]).toContain('radarr')
    expect([...ARTWORK_SOURCE_ORDER]).toContain('sonarr')
    expect(DEFAULT_SETTINGS.artworkOrder).not.toContain('radarr')
    expect(DEFAULT_SETTINGS.artworkOrder).not.toContain('sonarr')
    expect(DEFAULT_SETTINGS.artworkOrder).toEqual(['neighbours', 'apple', 'tmdb'])
  })

  /*
   * The premise `isSetUp` rests on, pinned rather than asserted in a comment.
   *
   * `isSetUp` answers for an id out of the *provider* registry when one
   * answers to it, and only falls through to `ARTWORK_SOURCES` otherwise —
   * where there is no credential to read, so anything but `'nothing'` would
   * read as never set up. That is safe exactly as long as every artwork
   * source needing a credential is also a naming provider, and as long as the
   * two registries agree about what it needs.
   */
  it('agrees with the naming registry about what a shared id needs', () => {
    for (const [id, source] of Object.entries(ARTWORK_SOURCES)) {
      const provider = metadataProviderById(id)
      if (source.needs !== 'nothing') {
        expect(provider, `${id} needs a credential and nothing names files under it`).toBeDefined()
      }
      if (provider) expect(source.needs, `${id} needs two different things`).toBe(provider.needs)
    }
  })
})

describe('themoviedb.org as a provider', () => {
  it('answers to the id the order setting uses', () => {
    expect(tmdbImages(settingsWith(KEY), async () => ({ status: 200 })).id).toBe('tmdb')
  })

  it('names itself, so the ladder never has to', () => {
    expect(tmdbImages(settingsWith(KEY), async () => ({ status: 200 })).name).toBe('themoviedb.org')
  })

  it('works out its own address from the match and the shape', async () => {
    const net = transport(() => ({ status: 200, text: POSTERS }))
    const tmdb = tmdbImages(settingsWith(KEY), net.fetch)

    await tmdb.ask(film, 'poster')
    await tmdb.ask(episode, 'poster')
    await tmdb.ask(episode, 'wide')

    expect(net.seen.map((request) => request.url)).toEqual([
      `https://api.themoviedb.org/3/movie/438631/images?api_key=${KEY}`,
      `https://api.themoviedb.org/3/tv/83867/season/1/images?api_key=${KEY}`,
      `https://api.themoviedb.org/3/tv/83867/images?api_key=${KEY}`
    ])
  })

  it('hands back candidates that already carry a fetchable URL', async () => {
    const net = transport(() => ({ status: 200, text: POSTERS }))
    const candidates = await tmdbImages(settingsWith(KEY), net.fetch).ask(film, 'poster')
    expect(candidates).toEqual([
      { url: 'https://image.tmdb.org/t/p/w780/near.jpg', aspectRatio: 0.667 },
      { url: 'https://image.tmdb.org/t/p/w780/far.jpg', aspectRatio: 1.5 }
    ])
  })

  it('sends a token in the header and never in the query string', async () => {
    const token = `eyJ${'a'.repeat(40)}.${'b'.repeat(40)}.${'c'.repeat(40)}`
    const net = transport(() => ({ status: 200, text: POSTERS }))
    await tmdbImages(settingsWith(token), net.fetch).ask(film, 'poster')
    expect(net.seen[0]?.url).toBe('https://api.themoviedb.org/3/movie/438631/images')
    expect(net.seen[0]?.headers).toEqual({ Authorization: `Bearer ${token}` })
  })

  it('asks nothing at all without a credential', async () => {
    const net = transport(() => ({ status: 200, text: POSTERS }))
    expect(await tmdbImages(settingsWith('  '), net.fetch).ask(film, 'poster')).toEqual([])
    expect(net.seen).toEqual([])
  })

  it('asks nothing at all about a match it cannot be asked about', async () => {
    // A Sonarr match carrying only a TVDB id. `imageRequests` yields no path,
    // and the round trip that would have 404ed is never made.
    const sonarr: MetadataMatch = {
      provider: 'sonarr',
      id: '7',
      kind: 'tv',
      title: 'Show',
      tvdbId: 371572,
      season: 1,
      episode: 4,
      pathMatch: true
    }
    const net = transport(() => ({ status: 200, text: POSTERS }))
    expect(await tmdbImages(settingsWith(KEY), net.fetch).ask(sonarr, 'poster')).toEqual([])
    expect(net.seen).toEqual([])
  })

  it('offers nothing when the service refuses, breaks or talks nonsense', async () => {
    const rejected = tmdbImages(settingsWith(KEY), async () => ({ status: 401, text: '{"status_message":"bad"}' }))
    expect(await rejected.ask(film, 'poster')).toEqual([])

    const down = tmdbImages(settingsWith(KEY), () => Promise.reject(new Error('not answering')))
    expect(await down.ask(film, 'poster')).toEqual([])

    const nonsense = tmdbImages(settingsWith(KEY), async () => ({ status: 200, text: '<html>' }))
    expect(await nonsense.ask(film, 'poster')).toEqual([])

    const silent = tmdbImages(settingsWith(KEY), async () => ({ status: 200 }))
    expect(await silent.ask(film, 'poster')).toEqual([])
  })

  it('offers nothing when reading the match itself throws', async () => {
    // Working out the request used to happen in the ladder, inside its one
    // `try`. It happens here now, so the guarantee has to be kept here too.
    const bad = {
      ...film,
      get tmdbId(): number {
        throw new Error('boom')
      }
    } as MetadataMatch
    const net = transport(() => ({ status: 200, text: POSTERS }))
    expect(await tmdbImages(settingsWith(KEY), net.fetch).ask(bad, 'poster')).toEqual([])
    expect(net.seen).toEqual([])
  })

  it('fetches the picture itself as bytes', async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
    const net = transport(() => ({ status: 200, bytes }))
    const got = await tmdbImages(settingsWith(KEY), net.fetch).get('https://image.tmdb.org/t/p/w780/near.jpg')
    expect(got).toEqual(bytes)
    expect(net.seen[0]).toEqual({ url: 'https://image.tmdb.org/t/p/w780/near.jpg', binary: true })
  })

  it('takes no bytes from a refusal, a break or an empty body', async () => {
    const refused = tmdbImages(settingsWith(KEY), async () => ({ status: 404 }))
    expect(await refused.get('https://image.tmdb.org/t/p/w780/x.jpg')).toBeUndefined()

    const down = tmdbImages(settingsWith(KEY), () => Promise.reject(new Error('not answering')))
    expect(await down.get('https://image.tmdb.org/t/p/w780/x.jpg')).toBeUndefined()

    const empty = tmdbImages(settingsWith(KEY), async () => ({ status: 200, bytes: new Uint8Array() }))
    expect(await empty.get('https://image.tmdb.org/t/p/w780/x.jpg')).toBeUndefined()
  })

  it('is the same policy however many times it is built', async () => {
    // Two call sites build their own finder; neither may ask differently.
    const first = transport(() => ({ status: 200, text: POSTERS }))
    const second = transport(() => ({ status: 200, text: POSTERS }))
    const a = artworkProviders(settingsWith(KEY), first.fetch).find((one) => one.id === 'tmdb')
    const b = artworkProviders(settingsWith(KEY), second.fetch).find((one) => one.id === 'tmdb')
    expect(await a?.ask(film, 'poster')).toEqual(await b?.ask(film, 'poster'))
    expect(first.seen).toEqual(second.seen)
    expect(first.seen).toHaveLength(1)
  })
})
