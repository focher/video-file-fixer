/**
 * tv.apple.com as an artwork provider.
 *
 * This user's library was tagged from Apple years ago, so Apple's framing and
 * Apple's sizes are what a new file has to look like to sit beside the old
 * ones. Everything here is held against replies saved off the real service on
 * 27 December 2026 — the configuration call, a search for `1917`, and the
 * movie and show details behind it. Nothing in this file touches the network.
 *
 * Two things are being guarded. The first is the no-guess rule: Apple has no
 * id we hold, so a picture is found by searching a title, and a search engine
 * always answers. A result that is not this film, confidently written into
 * someone's file, is worse than no picture at all — so a title that does not
 * match is not a match, however plausible the result looked.
 *
 * The second is that Apple's JSON is shaped by Apple. A missing key, a null, a
 * zero width, an HTML error page: every one of them is "no picture", and none
 * of them may throw, because a repair is never failed over a picture.
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { appleImages } from '@shared/metadata/apple-artwork.js'
import { pickImage } from '@shared/metadata/artwork.js'
import type { MetadataMatch } from '@shared/metadata/providers/types.js'
import { artworkProviders } from '@shared/plex/artwork-providers.js'
import type { HttpReply, HttpRequest } from '@shared/providers/http.js'

/* ------------------------------------------------------------------ *
 * Saved replies
 * ------------------------------------------------------------------ */

const API = 'https://uts-api.itunes.apple.com/uts/v3'

/** The configuration reply, trimmed to the branch that is read. */
const CONFIGURATION = JSON.stringify({
  data: {
    applicationProps: {
      requiredParamsMap: {
        Empty: {},
        WithoutUtsk: { caller: 'js', sf: '143441', v: '82', pfm: 'AppleTV', locale: 'en-US' },
        Default: {
          utsk: '6e3013c6d6fae3c2::::::235656c069bb0efb',
          caller: 'js',
          sf: '143441',
          v: '82',
          pfm: 'AppleTV',
          locale: 'en-US'
        }
      }
    }
  }
})

/** The same object as a query string, which is what every later call carries. */
const PARAMS =
  'utsk=6e3013c6d6fae3c2%3A%3A%3A%3A%3A%3A235656c069bb0efb&caller=js&sf=143441&v=82&pfm=AppleTV&locale=en-US'

const FILM_ID = 'umc.cmc.6obl95cblvxp3q916q1t66w66'
const SHOW_ID = 'umc.cmc.17076iv3ekq87myeickk4j3ws'

/** One search result, with the fields the provider reads. */
function result(fields: Record<string, unknown>): Record<string, unknown> {
  return { localizedType: 'Film', url: 'https://tv.apple.com/us/movie/x', ...fields }
}

/** A search reply: Apple returns several shelves, each holding items. */
function searchReply(...shelves: Record<string, unknown>[][]): string {
  return JSON.stringify({
    data: {
      canvas: {
        id: 'uts.col.search',
        shelves: shelves.map((items, index) => ({ id: `shelf-${index}`, title: 'Results', items }))
      }
    }
  })
}

/** What a search for `1917` actually came back with, cut to four results. */
const SEARCH = searchReply([
  result({ id: FILM_ID, title: '1917', type: 'Movie', releaseDate: 1577232000000 }),
  result({ id: 'umc.cmr.its.bun.5xw3ydxuvan4mk4qvov2s4bhh', title: '1917', type: 'MovieBundle', releaseDate: null }),
  result({ id: 'umc.cmc.92rtp3fxthxcj84etmv1ymj5', title: 'Dunkirk', type: 'Movie', releaseDate: 1500570000000 }),
  result({ id: 'umc.cmc.23ngup7lqypklv4r9fqrn6ze', title: '1917 - The Real Story', type: 'Movie', releaseDate: 1596524400000 })
])

/** The four images a film carries, with the real dimensions and templates. */
const IMAGES = {
  contentImage: {
    width: 4320,
    height: 3240,
    url: 'https://is1-ssl.mzstatic.com/image/thumb/Features113/v4/9a/24/c8/mzl.obvqukrd.png/{w}x{h}ta.{f}'
  },
  contentImageTall: {
    width: 1680,
    height: 3636,
    url: 'https://is1-ssl.mzstatic.com/image/thumb/Features113/v4/82/45/7a/mzl.xjecalql.png/{w}x{h}tc.{f}'
  },
  contentLogo: {
    width: 3194,
    height: 1296,
    url: 'https://is1-ssl.mzstatic.com/image/thumb/Video113/v4/18/da/07/ati103979846.png/{w}x{h}.{f}'
  },
  posterArt: {
    width: 3840,
    height: 2160,
    url: 'https://is1-ssl.mzstatic.com/image/thumb/Video114/v4/a8/37/e3/pr_source.lsr/{w}x{h}.{f}'
  }
}

const POSTER_ART = 'https://is1-ssl.mzstatic.com/image/thumb/Video114/v4/a8/37/e3/pr_source.lsr/1600x1600.jpg'
const CONTENT_IMAGE_TALL =
  'https://is1-ssl.mzstatic.com/image/thumb/Features113/v4/82/45/7a/mzl.xjecalql.png/1600x1600.jpg'

const WIDE_RATIO = 3840 / 2160
const TALL_RATIO = 1680 / 3636

function detailsReply(images: unknown): string {
  return JSON.stringify({ data: { content: { id: FILM_ID, title: '1917', type: 'Movie', images } } })
}

const DETAILS = detailsReply(IMAGES)

/* ------------------------------------------------------------------ *
 * The matches and the transport
 * ------------------------------------------------------------------ */

const film: MetadataMatch = {
  provider: 'tmdb',
  id: '530915',
  kind: 'movie',
  title: '1917',
  year: '2019',
  tmdbId: 530915,
  pathMatch: false
}

const episode: MetadataMatch = {
  provider: 'tmdb',
  id: '203588',
  kind: 'tv',
  // For a tv match this is the series' own title; `episodeTitle` is the
  // episode's. Apple is asked about the series, which is what carries artwork.
  title: 'Davos 1917',
  episodeTitle: 'Episode 3',
  season: 1,
  episode: 3,
  pathMatch: false
}

/** A transport that records what it was asked and answers from a script. */
function transport(answer: (request: HttpRequest) => HttpReply | Promise<HttpReply>) {
  const seen: HttpRequest[] = []
  const fetch = async (request: HttpRequest): Promise<HttpReply> => {
    seen.push(request)
    return answer(request)
  }
  return { seen, urls: (): string[] => seen.map((request) => request.url), fetch }
}

/** The whole conversation, with any leg of it replaceable. */
function service(replies: { configuration?: HttpReply; search?: HttpReply; details?: HttpReply } = {}) {
  return transport((request) => {
    if (request.url.includes('/configurations')) return replies.configuration ?? { status: 200, text: CONFIGURATION }
    if (request.url.includes('/search')) return replies.search ?? { status: 200, text: SEARCH }
    return replies.details ?? { status: 200, text: DETAILS }
  })
}

/* ------------------------------------------------------------------ *
 * The tests
 * ------------------------------------------------------------------ */

describe('the register of services', () => {
  it('asks tv.apple.com before themoviedb.org', () => {
    const providers = artworkProviders(
      { ...DEFAULT_SETTINGS, artwork: true },
      async () => ({ status: 200, text: '{}' })
    )
    expect(providers.map((one) => one.name)).toEqual(['tv.apple.com', 'themoviedb.org'])
  })
})

describe('tv.apple.com as a provider', () => {
  it('names itself, so the ladder never has to', () => {
    expect(appleImages(async () => ({ status: 200 })).name).toBe('tv.apple.com')
  })

  it('echoes the configuration parameters on every later call', async () => {
    const net = service()
    await appleImages(net.fetch).ask(film, 'wide')
    expect(net.urls()).toEqual([
      `${API}/configurations?caller=js&v=82&sf=143441&locale=en-US`,
      `${API}/search?${PARAMS}&searchTerm=1917`,
      `${API}/movies/${FILM_ID}?${PARAMS}`
    ])
  })

  it('asks about the series, not the episode, and under /shows', async () => {
    const net = service({
      search: {
        status: 200,
        text: searchReply([result({ id: SHOW_ID, title: 'Davos 1917', type: 'Show', releaseDate: 1702771200000 })])
      },
      details: { status: 200, text: detailsReply(IMAGES) }
    })
    await appleImages(net.fetch).ask(episode, 'poster')
    expect(net.urls()[1]).toBe(`${API}/search?${PARAMS}&searchTerm=Davos%201917`)
    expect(net.urls()[2]).toBe(`${API}/shows/${SHOW_ID}?${PARAMS}`)
  })

  it('asks for the configuration once and reuses it', async () => {
    const net = service()
    const apple = appleImages(net.fetch)
    await apple.ask(film, 'wide')
    await apple.ask(film, 'poster')
    expect(net.urls().filter((url) => url.includes('/configurations'))).toHaveLength(1)
    expect(net.urls()).toHaveLength(5)
  })

  it('takes posterArt for wide and contentImageTall for poster', async () => {
    const apple = appleImages(service().fetch)

    const wide = await apple.ask(film, 'wide')
    expect(wide[0]).toEqual({ url: POSTER_ART, aspectRatio: WIDE_RATIO })
    expect(pickImage(wide, 'wide')?.url).toBe(POSTER_ART)

    const poster = await apple.ask(film, 'poster')
    expect(poster[0]).toEqual({ url: CONTENT_IMAGE_TALL, aspectRatio: TALL_RATIO })
    expect(pickImage(poster, 'poster')?.url).toBe(CONTENT_IMAGE_TALL)
  })

  it('offers neither contentImage nor contentLogo', async () => {
    const apple = appleImages(service().fetch)
    const urls = (await apple.ask(film, 'wide')).map((candidate) => candidate.url)
    expect(urls).toEqual([POSTER_ART, CONTENT_IMAGE_TALL])
  })

  it('falls back to the other shape when its own is absent', async () => {
    const withoutTall = service({ details: { status: 200, text: detailsReply({ posterArt: IMAGES.posterArt }) } })
    expect(pickImage(await appleImages(withoutTall.fetch).ask(film, 'poster'), 'poster')?.url).toBe(POSTER_ART)

    const withoutWide = service({
      details: { status: 200, text: detailsReply({ contentImageTall: IMAGES.contentImageTall }) }
    })
    expect(pickImage(await appleImages(withoutWide.fetch).ask(film, 'wide'), 'wide')?.url).toBe(CONTENT_IMAGE_TALL)
  })

  it('sizes a templated URL by replacing the last path component', async () => {
    // `{w}x{h}.{f}`, `{w}x{h}tc.{f}` and `{w}x{h}ta.{f}` all appear, and the
    // crop code goes with the component. 1600x1600 is a box Apple fits the
    // image inside, so a 16:9 image comes back 1600×900.
    const net = service({
      details: {
        status: 200,
        text: detailsReply({
          posterArt: { width: 3840, height: 2160, url: 'https://is4-ssl.mzstatic.com/image/thumb/abc/{w}x{h}ta.{f}' },
          contentImageTall: { width: 1680, height: 3636, url: 'https://is4-ssl.mzstatic.com/image/thumb/def' }
        })
      }
    })
    expect(await appleImages(net.fetch).ask(film, 'wide')).toEqual([
      { url: 'https://is4-ssl.mzstatic.com/image/thumb/abc/1600x1600.jpg', aspectRatio: WIDE_RATIO },
      { url: 'https://is4-ssl.mzstatic.com/image/thumb/1600x1600.jpg', aspectRatio: TALL_RATIO }
    ])
  })

  it('prefers an exact title match over the first result', async () => {
    const net = service({
      search: {
        status: 200,
        text: searchReply([
          result({ id: 'umc.wrong', title: '1917 - The Real Story', type: 'Movie', releaseDate: 1596524400000 }),
          result({ id: FILM_ID, title: '1917', type: 'Movie', releaseDate: 1577232000000 })
        ])
      }
    })
    await appleImages(net.fetch).ask(film, 'wide')
    expect(net.urls()[2]).toBe(`${API}/movies/${FILM_ID}?${PARAMS}`)
  })

  it('prefers the result released in the year the match names', async () => {
    const net = service({
      search: {
        status: 200,
        text: searchReply([
          // David Lynch's Dune, which is not the one being tagged.
          result({ id: 'umc.1984', title: 'Dune', type: 'Movie', releaseDate: 471225600000 }),
          result({ id: 'umc.2021', title: 'Dune', type: 'Movie', releaseDate: 1634860800000 })
        ])
      }
    })
    const dune: MetadataMatch = { ...film, title: 'Dune', year: '2021' }
    await appleImages(net.fetch).ask(dune, 'wide')
    expect(net.urls()[2]).toBe(`${API}/movies/umc.2021?${PARAMS}`)
  })

  it('offers nothing when no result is the right kind', async () => {
    // Apple lists a show called `1917`, and a bundle. Neither is this film.
    const net = service({
      search: {
        status: 200,
        text: searchReply([
          result({ id: 'umc.show', title: '1917', type: 'Show', releaseDate: 1577232000000 }),
          result({ id: 'umc.bundle', title: '1917', type: 'MovieBundle', releaseDate: null })
        ])
      }
    })
    expect(await appleImages(net.fetch).ask(film, 'wide')).toEqual([])
    expect(net.urls()).toHaveLength(2)
  })

  it('offers nothing when nothing carries the title we asked about', async () => {
    // The no-guess rule. A search engine always answers, and the first answer
    // is not evidence: a wrong poster written into a file is worse than none.
    const net = service({
      search: {
        status: 200,
        text: searchReply([
          result({ id: 'umc.near', title: '1917 - The Real Story', type: 'Movie', releaseDate: 1596524400000 }),
          result({ id: 'umc.other', title: 'Dunkirk', type: 'Movie', releaseDate: 1500570000000 })
        ])
      }
    })
    expect(await appleImages(net.fetch).ask(film, 'wide')).toEqual([])
    expect(net.urls()).toHaveLength(2)
  })

  it('reads past punctuation and case in a title, which are not a different film', async () => {
    const net = service({
      search: {
        status: 200,
        text: searchReply([result({ id: 'umc.marvel', title: "Marvel's Daredevil", type: 'Show', releaseDate: 1427500800000 })])
      }
    })
    const show: MetadataMatch = { ...episode, title: 'Marvels.Daredevil' }
    await appleImages(net.fetch).ask(show, 'poster')
    expect(net.urls()[2]).toBe(`${API}/shows/umc.marvel?${PARAMS}`)
  })

  it('offers nothing when the configuration call fails', async () => {
    const refused = service({ configuration: { status: 503, text: 'busy' } })
    expect(await appleImages(refused.fetch).ask(film, 'wide')).toEqual([])
    expect(refused.urls()).toHaveLength(1)

    const down = transport(() => Promise.reject(new Error('not answering')))
    expect(await appleImages(down.fetch).ask(film, 'wide')).toEqual([])

    const empty = service({ configuration: { status: 200, text: JSON.stringify({ data: {} }) } })
    expect(await appleImages(empty.fetch).ask(film, 'wide')).toEqual([])
    expect(empty.urls()).toHaveLength(1)
  })

  it('tries the configuration again after it failed, rather than giving up for good', async () => {
    let attempt = 0
    const net = transport((request) => {
      if (request.url.includes('/configurations')) {
        attempt += 1
        return attempt === 1 ? { status: 500 } : { status: 200, text: CONFIGURATION }
      }
      if (request.url.includes('/search')) return { status: 200, text: SEARCH }
      return { status: 200, text: DETAILS }
    })
    const apple = appleImages(net.fetch)
    expect(await apple.ask(film, 'wide')).toEqual([])
    expect(await apple.ask(film, 'wide')).toHaveLength(2)
  })

  it('offers nothing, and does not throw, on malformed JSON', async () => {
    for (const text of ['<html>Access Denied</html>', '', '[]', 'null', '{"data":null}']) {
      const bad = service({ configuration: { status: 200, text } })
      expect(await appleImages(bad.fetch).ask(film, 'wide')).toEqual([])

      const badSearch = service({ search: { status: 200, text } })
      expect(await appleImages(badSearch.fetch).ask(film, 'wide')).toEqual([])

      const badDetails = service({ details: { status: 200, text } })
      expect(await appleImages(badDetails.fetch).ask(film, 'wide')).toEqual([])
    }

    const silent = service({ details: { status: 200 } })
    expect(await appleImages(silent.fetch).ask(film, 'wide')).toEqual([])
  })

  it('offers nothing when reading the match itself throws', async () => {
    const bad = {
      ...film,
      get title(): string {
        throw new Error('boom')
      }
    } as MetadataMatch
    const net = service()
    expect(await appleImages(net.fetch).ask(bad, 'wide')).toEqual([])
  })

  it('offers nothing when an image has a zero or missing dimension', async () => {
    const zero = service({
      details: {
        status: 200,
        text: detailsReply({
          posterArt: { ...IMAGES.posterArt, width: 0 },
          contentImageTall: { url: IMAGES.contentImageTall.url, height: 3636 }
        })
      }
    })
    expect(await appleImages(zero.fetch).ask(film, 'wide')).toEqual([])

    const nonsense = service({
      details: {
        status: 200,
        text: detailsReply({
          posterArt: { ...IMAGES.posterArt, height: 'tall' },
          contentImageTall: { ...IMAGES.contentImageTall, url: null }
        })
      }
    })
    expect(await appleImages(nonsense.fetch).ask(film, 'poster')).toEqual([])

    const missing = service({ details: { status: 200, text: detailsReply(undefined) } })
    expect(await appleImages(missing.fetch).ask(film, 'poster')).toEqual([])
  })

  it('fetches the picture itself as bytes', async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
    const net = transport(() => ({ status: 200, bytes }))
    expect(await appleImages(net.fetch).get(POSTER_ART)).toEqual(bytes)
    expect(net.seen[0]).toEqual({ url: POSTER_ART, binary: true })
  })

  it('returns no bytes rather than throwing when the image 404s', async () => {
    const missing = transport(() => ({ status: 404 }))
    expect(await appleImages(missing.fetch).get(POSTER_ART)).toBeUndefined()

    const down = transport(() => Promise.reject(new Error('not answering')))
    expect(await appleImages(down.fetch).get(POSTER_ART)).toBeUndefined()

    const empty = transport(() => ({ status: 200, bytes: new Uint8Array() }))
    expect(await appleImages(empty.fetch).get(POSTER_ART)).toBeUndefined()
  })
})
