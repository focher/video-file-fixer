/**
 * Where a file's picture comes from: the files beside it first, a database
 * only when nobody is in.
 *
 * The host is a map of path to bytes. `readArtwork` is real, so a "file with
 * artwork" is a small MP4 whose `udta` really carries a `covr`.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { artworkFinder, type ArtworkRequest } from '@shared/plex/artwork-source.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import type { HostEntry } from '@shared/host.js'
import type { MetadataMatch } from '@shared/metadata/providers/types.js'

const JPEG = (tag: number): Uint8Array => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, tag, tag, tag, tag])

function box(type: string, ...inner: Uint8Array[]): Uint8Array {
  const size = 8 + inner.reduce((sum, one) => sum + one.length, 0)
  const out = new Uint8Array(size)
  const view = new DataView(out.buffer)
  view.setUint32(0, size)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  let at = 8
  for (const one of inner) {
    out.set(one, at)
    at += one.length
  }
  return out
}

/** A minimal MP4: ftyp, then moov/udta/meta/ilst/covr/data holding the picture. */
function mp4With(art: Uint8Array | undefined): Uint8Array {
  const parts: Uint8Array[] = [box('ftyp', new Uint8Array(8))]
  if (art) {
    const data = box('data', new Uint8Array([0, 0, 0, 13, 0, 0, 0, 0]), art)
    const meta = box('meta', new Uint8Array(4), box('ilst', box('covr', data)))
    parts.push(box('moov', box('udta', meta)))
  } else {
    parts.push(box('moov', box('mvhd', new Uint8Array(4))))
  }
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

const seasonOneArt = JPEG(1)
const seasonTwoArt = JPEG(2)

let files: Map<string, Uint8Array>
let reads: number
let listed: string[]
let host: Parameters<typeof artworkFinder>[0]['host']
let asked: string[]
let ask: ReturnType<typeof vi.fn>
let get: ReturnType<typeof vi.fn>
let settings = { ...DEFAULT_SETTINGS }

const SHOW = '/lib/TV Shows/Andor'

function put(path: string, bytes: Uint8Array): void {
  files.set(path, bytes)
}

function entriesOf(directory: string): HostEntry[] | undefined {
  const prefix = directory.endsWith('/') ? directory : `${directory}/`
  const names = new Map<string, boolean>()
  let any = false
  for (const path of files.keys()) {
    if (!path.startsWith(prefix)) continue
    any = true
    const rest = path.slice(prefix.length)
    const slash = rest.indexOf('/')
    if (slash === -1) names.set(rest, false)
    else names.set(rest.slice(0, slash), true)
  }
  return any ? [...names].map(([name, isDirectory]) => ({ name, isDirectory })) : undefined
}

function makeHost(): typeof host {
  return {
    paths: {
      join: (...parts) => parts.join('/'),
      dirname: (value) => value.slice(0, value.lastIndexOf('/')),
      basename: (value) => value.slice(value.lastIndexOf('/') + 1),
      extname: (value) => {
        const dot = value.lastIndexOf('.')
        return dot > value.lastIndexOf('/') ? value.slice(dot) : ''
      },
      relative: (_from, to) => to,
      isAbsolute: (value) => value.startsWith('/'),
      sep: '/'
    },
    list: async (directory) => {
      listed.push(directory)
      return entriesOf(directory) ?? []
    },
    stat: async (path) => {
      const bytes = files.get(path)
      return bytes ? { sizeBytes: bytes.length, isDirectory: false } : undefined
    },
    readRange: async (path, offset, length) => {
      // The first range read of a file is the one that counts as reading it.
      if (!seen.has(path)) {
        seen.add(path)
        reads++
      }
      const bytes = files.get(path) ?? new Uint8Array()
      return bytes.slice(offset, offset + length)
    }
  }
}
let seen: Set<string>

function make() {
  return artworkFinder({ host, settings, ask: ask as never, get: get as never })
}

function episodeRequest(
  input: {
    season: number
    episode?: number
    match?: MetadataMatch
    directory?: string
    show?: string
  } = { season: 1 }
): ArtworkRequest {
  const episode = input.episode ?? 9
  return {
    directory: input.directory ?? `${SHOW}/Season ${String(input.season).padStart(2, '0')}`,
    stem: `Andor - S${input.season}E${episode} - New`,
    isEpisode: true,
    season: input.season,
    show: input.show,
    match: input.match
  }
}

function filmRequest(stem: string, match?: MetadataMatch): ArtworkRequest {
  return { directory: `/lib/Movies/${stem}`, stem, isEpisode: false, match }
}

let finder: ReturnType<typeof make>

beforeEach(() => {
  files = new Map()
  reads = 0
  seen = new Set()
  listed = []
  asked = []
  settings = { ...DEFAULT_SETTINGS, artwork: true, artworkShape: 'poster' }
  host = makeHost()
  ask = vi.fn(async (path: string) => {
    asked.push(path)
    return [{ filePath: '/x.jpg', aspectRatio: 0.667 }]
  })
  get = vi.fn(async () => JPEG(9))
  finder = make()
})

describe('the files next door', () => {
  beforeEach(() => {
    put(`${SHOW}/Season 01/Andor - S1E1 - Kassa.m4v`, mp4With(seasonOneArt))
    put(`${SHOW}/Season 02/Andor - S2E1 - Sagrona.m4v`, mp4With(seasonTwoArt))
  })

  it('takes the artwork off another episode of the same season', async () => {
    const found = await finder.find(episodeRequest({ season: 2 }))
    expect(found?.artwork.bytes).toEqual(seasonTwoArt)
    expect(found?.from).toBe('the other files in Season 2')
  })

  it('prefers the same season over another season of the same show', async () => {
    expect((await finder.find(episodeRequest({ season: 2 })))?.artwork.bytes).toEqual(seasonTwoArt)
    expect((await finder.find(episodeRequest({ season: 1 })))?.artwork.bytes).toEqual(seasonOneArt)
  })

  it('works the same when every season is in one flat folder', async () => {
    files.clear()
    put(`${SHOW}/Andor S1E1 - Kassa.m4v`, mp4With(seasonOneArt))
    put(`${SHOW}/Andor S2E1 - Sagrona.m4v`, mp4With(seasonTwoArt))
    const found = await finder.find(episodeRequest({ season: 2, directory: SHOW }))
    expect(found?.artwork.bytes).toEqual(seasonTwoArt)
    expect(found?.from).toBe('the other files in Season 2')
  })

  it('falls back to another season when its own has none', async () => {
    files.delete(`${SHOW}/Season 02/Andor - S2E1 - Sagrona.m4v`)
    put(`${SHOW}/Season 02/Andor - S2E2 - Bare.m4v`, mp4With(undefined))
    const found = await finder.find(episodeRequest({ season: 2 }))
    expect(found?.artwork.bytes).toEqual(seasonOneArt)
    expect(found?.from).toBe('the other files in Season 1')
  })

  it('skips files it cannot read a header out of', async () => {
    files.delete(`${SHOW}/Season 02/Andor - S2E1 - Sagrona.m4v`)
    put(`${SHOW}/Season 01/Andor - S1E0 - Bad.mkv`, new Uint8Array([1, 2, 3]))
    put(`${SHOW}/Season 01/Andor - S1E00 - Empty.m4v`, new Uint8Array())
    expect((await finder.find(episodeRequest({ season: 1 })))?.artwork.bytes).toEqual(seasonOneArt)
  })

  it('reads one sibling for eight episodes of a season', async () => {
    for (const episode of [1, 2, 3, 4, 5, 6, 7, 8]) {
      await finder.find(episodeRequest({ season: 1, episode }))
    }
    expect(reads).toBe(1)
    // Show folder and two season folders, once; uncached it is three per call.
    expect(listed).toHaveLength(3)
  })

  it('keeps each season’s picture apart when they share one flat folder', async () => {
    files.clear()
    put(`${SHOW}/Andor S1E1 - Kassa.m4v`, mp4With(seasonOneArt))
    put(`${SHOW}/Andor S2E1 - Sagrona.m4v`, mp4With(seasonTwoArt))
    const two = await finder.find(episodeRequest({ season: 2, directory: SHOW }))
    const one = await finder.find(episodeRequest({ season: 1, directory: SHOW }))
    expect(two?.artwork.bytes).toEqual(seasonTwoArt)
    expect(one?.artwork.bytes).toEqual(seasonOneArt)
  })
})

/* ------------------------------------------------------------------ *
 * Whose episode is this
 * ------------------------------------------------------------------ */

/*
 * A library with no `Season NN` folders anywhere — every episode of every
 * series in one directory — which is the shape this user's `TV Shows` root
 * actually has. The rung used to rank candidates by season number alone, so
 * the folder was the only thing saying which show was being asked about, and
 * in this layout the folder says nothing at all: a Landman episode would be
 * handed whichever season 2 file sorted first, from any series in there.
 *
 * The film rung has always refused the equivalent. A wrong poster written
 * into a file is worse than no poster at all.
 */
describe('a flat library holding every series at once', () => {
  const FLAT = '/lib/TV Shows'
  const landman = JPEG(11)
  const andor = JPEG(12)

  beforeEach(() => {
    put(`${FLAT}/Andor S2E1 - Sagrona.m4v`, mp4With(andor))
    put(`${FLAT}/Landman S2E2 - Sins of the Father.m4v`, mp4With(landman))
  })

  const flatRequest = (show?: string): ArtworkRequest => ({
    directory: FLAT,
    stem: 'Landman S2E5 - Empires',
    isEpisode: true,
    season: 2,
    show
  })

  it('takes the picture from the same show, not the first file of the season', async () => {
    const found = await finder.find(flatRequest('Landman'))
    expect(found?.artwork.bytes, 'Andor sorts first and is the same season').toEqual(landman)
  })

  it('would rather ask the database than write another show’s poster', async () => {
    files.delete(`${FLAT}/Landman S2E2 - Sins of the Father.m4v`)
    // Nothing of this show is in, so the rung has no answer and the ladder
    // moves on rather than taking Andor's.
    const match: MetadataMatch = {
      provider: 'tmdb',
      id: '1',
      kind: 'tv',
      title: 'Landman',
      tmdbId: 240411,
      pathMatch: false
    }
    const found = await finder.find({ ...flatRequest('Landman'), match })
    expect(found?.artwork.bytes, 'the neighbour is the wrong series').not.toEqual(andor)
    expect(found?.from).toBe('themoviedb.org')
  })

  it('reads the name the way people write it, not byte for byte', async () => {
    files.clear()
    put(`${FLAT}/Marvels.Daredevil.S02E01.m4v`, mp4With(landman))
    const found = await finder.find({
      directory: FLAT,
      stem: 'Marvels.Daredevil.S02E07',
      isEpisode: true,
      season: 2,
      show: "Marvel's Daredevil"
    })
    expect(found?.artwork.bytes).toEqual(landman)
  })

  it('does not let a longer name answer for a shorter one', async () => {
    files.clear()
    put(`${FLAT}/The Office UK S2E1.m4v`, mp4With(andor))
    const found = await finder.find({
      directory: FLAT,
      stem: 'The Office S2E4',
      isEpisode: true,
      season: 2,
      show: 'The Office'
    })
    expect(found?.artwork.bytes, 'a prefix match is how this goes wrong again').not.toEqual(andor)
  })

  it('behaves as it always did when nobody can say whose episode it is', async () => {
    // No `show` on the request: the folder is all there is to go on, which
    // is a guess, and a guess is still better than no picture.
    const found = await finder.find(flatRequest())
    expect(found?.artwork.bytes).toEqual(andor)
  })

  it('keeps two shows’ answers apart in the cache', async () => {
    expect((await finder.find(flatRequest('Landman')))?.artwork.bytes).toEqual(landman)
    const other = await finder.find({
      directory: FLAT,
      stem: 'Andor S2E9 - New',
      isEpisode: true,
      season: 2,
      show: 'Andor'
    })
    expect(other?.artwork.bytes).toEqual(andor)
  })
})

describe('a film', () => {
  it('takes a film’s artwork only from a file with the same stem', async () => {
    put('/lib/Movies/Heathers (1989-03-31)/Some Other Film (1999).m4v', mp4With(seasonOneArt))
    expect(await finder.find(filmRequest('Heathers (1989-03-31)'))).toBeUndefined()
    expect(reads).toBe(0)
  })

  it('does not hand one film’s picture to another in a shared folder', async () => {
    put('/lib/Movies/Heathers (1989).m4v', mp4With(seasonOneArt))
    put('/lib/Movies/Alien (1979).m4v', mp4With(seasonTwoArt))
    const first = await finder.find({ directory: '/lib/Movies', stem: 'Heathers (1989)', isEpisode: false })
    const second = await finder.find({ directory: '/lib/Movies', stem: 'Alien (1979)', isEpisode: false })
    expect(first?.artwork.bytes).toEqual(seasonOneArt)
    expect(second?.artwork.bytes).toEqual(seasonTwoArt)
  })

  it('accepts the same film under an edition suffix', async () => {
    put('/lib/Movies/Heathers (1989)/Heathers (1989) {edition-Extended}.m4v', mp4With(seasonOneArt))
    const found = await finder.find(filmRequest('Heathers (1989)'))
    expect(found?.artwork.bytes).toEqual(seasonOneArt)
  })
})

describe('when the next-door rung has nothing', () => {
  const match: MetadataMatch = { provider: 'tmdb', id: '1', kind: 'tv', title: 'Andor', tmdbId: 83867, pathMatch: false }

  it('falls through to the fetch when the folder cannot be listed at all', async () => {
    host.list = () => Promise.reject(new Error('Operation timed out'))
    const found = await finder.find(episodeRequest({ season: 1, match }))
    expect(found?.from).toBe('themoviedb.org')
    expect(found?.artwork.bytes).toEqual(JPEG(9))
  })

  it('falls through when a file cannot be read', async () => {
    put(`${SHOW}/Season 01/Andor - S1E1 - Kassa.m4v`, mp4With(seasonOneArt))
    host.readRange = () => Promise.reject(new Error('gone'))
    expect((await finder.find(episodeRequest({ season: 1, match })))?.from).toBe('themoviedb.org')
  })

  it('gives up after reading two dozen files', async () => {
    for (let i = 1; i <= 40; i++) put(`${SHOW}/Season 01/Andor - S1E${i} - Bare.m4v`, mp4With(undefined))
    put(`${SHOW}/Season 01/Andor - S1E99 - Art.m4v`, mp4With(seasonOneArt))
    expect(await finder.find(episodeRequest({ season: 1, episode: 100 }))).toBeUndefined()
    expect(reads).toBe(24)
  })

  it('comes back empty rather than throwing when nothing answers', async () => {
    await expect(finder.find(episodeRequest({ season: 1 }))).resolves.toBeUndefined()
  })

  it('comes back empty when the fetch itself refuses', async () => {
    ask.mockRejectedValue(new Error('500'))
    await expect(finder.find(episodeRequest({ season: 1, match }))).resolves.toBeUndefined()
    ask.mockResolvedValue([{ filePath: '/x.jpg', aspectRatio: 0.667 }])
    get.mockRejectedValue(new Error('500'))
    await expect(finder.find(episodeRequest({ season: 1, match }))).resolves.toBeUndefined()
  })

  it('comes back empty when working out the request itself throws', async () => {
    const bad = { ...match, get tmdbId(): number { throw new Error('boom') } } as MetadataMatch
    await expect(finder.find(episodeRequest({ season: 1, match: bad }))).resolves.toBeUndefined()
  })

  it('does not take what is not a picture', async () => {
    get.mockResolvedValue(new Uint8Array([1, 2, 3, 4]))
    await expect(finder.find(episodeRequest({ season: 1, match }))).resolves.toBeUndefined()
  })

  it('asks for the shape the settings name', async () => {
    settings = { ...settings, artworkShape: 'wide' }
    finder = make()
    await finder.find(filmRequest('Heathers (1989)', { ...match, kind: 'movie', tmdbId: 5 }))
    expect(ask).toHaveBeenCalledWith('movie/5/images', 'wide')
  })
})

describe('with artwork turned off', () => {
  it('touches neither the disk nor the network', async () => {
    settings = { ...settings, artwork: false }
    finder = make()
    const match: MetadataMatch = { provider: 'tmdb', id: '1', kind: 'tv', title: 'A', tmdbId: 1, pathMatch: false }
    expect(await finder.find(episodeRequest({ season: 1, match }))).toBeUndefined()
    expect(listed).toEqual([])
    expect(ask).not.toHaveBeenCalled()
  })
})
