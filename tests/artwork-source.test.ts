/**
 * Where a file's picture comes from: the files beside it first, a database
 * only when nobody is in.
 *
 * The host is a map of path to bytes. `readArtwork` is real, so a "file with
 * artwork" is a small MP4 whose `udta` really carries a `covr`.
 */

import type { ArtworkSourceId } from '@shared/plex/artwork-order.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { artworkFinder, type ArtworkProvider, type ArtworkRequest } from '@shared/plex/artwork-source.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import type { HostEntry } from '@shared/host.js'
import type { ArtworkShape } from '@shared/types.js'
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

/**
 * The finder with one fake service behind it, standing where themoviedb.org
 * stands in the app. The ladder is handed providers and not a transport, so
 * the fake has to carry its own name and offer candidates that already know
 * their URL — which is the seam this file exercises from the ladder's side.
 */
function make(
  providers: readonly ArtworkProvider[] = [{ id: 'tmdb', name: 'themoviedb.org', ask: ask as never, get: get as never }],
  order?: readonly string[]
) {
  // The ladder walks `settings.artworkOrder`, and a provider is reached only
  // by naming its id there. A test that registers its own services says so by
  // handing them over; the order then follows them unless it is given.
  const walked = order ?? (providers.length ? ['neighbours', ...providers.map((one) => one.id)] : settings.artworkOrder)
  return artworkFinder({ host, settings: { ...settings, artworkOrder: [...walked] }, providers })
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
  // A source is only asked when it is set up, so the file that stands in for
  // themoviedb.org throughout is given the key it would need in the app.
  // 'a source nobody has given a key to' takes it away again, which is the
  // whole of what that describe is about.
  settings = { ...DEFAULT_SETTINGS, artwork: true, artworkShape: 'poster', tmdbCredential: 'a-key' }
  host = makeHost()
  // A real provider reads the match to work out what to request, so the fake
  // does too: that is what keeps "a match that throws while being read" a
  // failure the ladder has to survive rather than one nothing ever triggers.
  ask = vi.fn(async (match: MetadataMatch, shape: ArtworkShape) => {
    asked.push(`${match.kind}/${String(match.tmdbId)}:${shape}`)
    return [{ url: 'https://pictures.example/x.jpg', aspectRatio: 0.667 }]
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

  it('finds last season’s picture when the folders are named S01 and S02', async () => {
    // A library laid out by another tool: `TV Shows/Andor/S01`, not
    // `Season 01`. Unrecognised, `S02` reads as the show itself, the scan
    // never walks up to `S01`, and an episode of a season where nothing yet
    // carries a picture is told nothing was found on a show that plainly
    // has one.
    files.clear()
    put(`${SHOW}/S01/Andor - S1E1 - Kassa.m4v`, mp4With(seasonOneArt))
    put(`${SHOW}/S02/Andor - S2E1 - Sagrona.m4v`, mp4With(undefined))
    const found = await finder.find(episodeRequest({ season: 2, directory: `${SHOW}/S02` }))
    expect(found?.artwork.bytes).toEqual(seasonOneArt)
    expect(found?.from).toBe('the other files in Season 1')
  })

  it('lists the show folder once for a selection spanning two seasons', async () => {
    // The answer is cached per season, so the second season was a second
    // full walk of the same tree. Under a flat `TV Shows/` that is one
    // recursive listing of the whole library per show-and-season pair in
    // the selection, before anything has been staged.
    expect((await finder.find(episodeRequest({ season: 2 })))?.artwork.bytes).toEqual(seasonTwoArt)
    expect((await finder.find(episodeRequest({ season: 1 })))?.artwork.bytes).toEqual(seasonOneArt)
    // The show folder and its two season folders, once between them.
    expect(listed).toHaveLength(3)
  })

  /*
   * The other half of recognising `S02`, and the half that matters, because
   * the regex was just made looser.
   *
   * A folder taken for a season sends the scan up a level: the show folder
   * becomes the library root, `DEPTH` is three, and on a layout with no
   * `show` to filter by, whichever file of the wanted season sorts first
   * donates its poster — from any series in there. The widening direction
   * costs a missed picture; this direction costs the wrong one.
   */
  it('does not hand another show’s poster to a file in a folder of its own', async () => {
    files.clear()
    put(`${SHOW}/Andor S2E1 - Sagrona.m4v`, mp4With(undefined))
    put('/lib/TV Shows/Landman/Landman S2E1 - Pilot.m4v', mp4With(seasonTwoArt))
    // No `show` on the request: the folder is the only thing saying whose
    // episode this is, which is exactly when being wrong about the folder
    // writes somebody else's picture.
    const found = await finder.find({
      directory: SHOW,
      stem: 'Andor S2E9 - New',
      isEpisode: true,
      season: 2
    })
    expect(found, 'Andor is a show folder, not a season folder').toBeUndefined()
    expect(listed, 'and the library root is never walked').not.toContain('/lib/TV Shows')
  })

  it('reads a folder that only looks like a season as the show it is', async () => {
    // Everything that is not `s`-or-`season`, a separator and digits to the
    // end of the name. `Series 2` and `Staffel 2` are in here deliberately:
    // they are not recognised, and that decision is what this pins.
    for (const name of ['Andor', 'Andor S2', 'S02E05', 'Season 2 Extras', 'S02 - Specials', 'Series 2', 'Staffel 2', 'S02-S03', 'Saison 2', 'Sn02']) {
      files.clear()
      listed.length = 0
      finder = make()
      put(`/lib/TV Shows/${name}/Andor S2E1 - Sagrona.m4v`, mp4With(undefined))
      put('/lib/TV Shows/Landman/Landman S2E1 - Pilot.m4v', mp4With(seasonTwoArt))
      const found = await finder.find({
        directory: `/lib/TV Shows/${name}`,
        stem: 'Andor S2E9 - New',
        isEpisode: true,
        season: 2
      })
      expect(found, name).toBeUndefined()
      expect(listed, name).not.toContain('/lib/TV Shows')
    }
  })

  /*
   * A listing that failed is not an answer, and the memo must not keep one.
   *
   * `names` answers a share that dropped and an empty folder with the same
   * `[]`. Remembering the first would make a blip worse than it was before
   * the memo existed: one season's `scans` key poisoned then, every season
   * of the show now.
   */
  it('walks the show again after a listing that could not be read', async () => {
    const real = host.list
    let first = true
    host.list = async (directory: string) => {
      if (first) {
        first = false
        throw new Error('Operation timed out')
      }
      return real(directory)
    }
    expect(await finder.find(episodeRequest({ season: 2 })), 'the blip').toBeUndefined()
    expect((await finder.find(episodeRequest({ season: 1 })))?.artwork.bytes).toEqual(seasonOneArt)
  })

  /*
   * And the flag that does the uncaching is one walk's own.
   *
   * It exists to say "this directory could not be read", so a single one
   * shared across the finder would let a show nobody could list throw away
   * the listing of every show walked after it — the memo quietly off for
   * the rest of the run, which is the thing the memo was added to fix. The
   * cost is round trips rather than wrong pictures, which is why it is
   * pinned rather than argued about.
   */
  it('does not let one unreadable show throw away another show’s listing', async () => {
    put('/lib/TV Shows/Landman/Landman S2E1 - Pilot.m4v', mp4With(undefined))
    const real = host.list
    host.list = async (directory: string) => {
      if (directory === '/lib/TV Shows/Landman') throw new Error('Operation timed out')
      return real(directory)
    }
    // First, so anything it sets is set before the show below is walked.
    await finder.find({ directory: '/lib/TV Shows/Landman', stem: 'Landman S2E9 - New', isEpisode: true, season: 2 })
    expect((await finder.find(episodeRequest({ season: 2 })))?.artwork.bytes).toEqual(seasonTwoArt)
    expect((await finder.find(episodeRequest({ season: 1 })))?.artwork.bytes).toEqual(seasonOneArt)
    expect(listed.filter((directory) => directory === SHOW), 'the show it could read is still cached').toHaveLength(1)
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

  it('reads a name that is not written in Latin letters', async () => {
    /*
     * The rung used to reduce a name by keeping `[a-z0-9]` and discarding
     * everything else, which empties a Cyrillic title entirely — both sides
     * of the comparison became '', the emptiness guard refused the pair, and
     * the neighbour rung was silently dead for every such series. This
     * library holds `Со мною вот что происходит (1981)`.
     */
    files.clear()
    put(`${FLAT}/Со мною вот что происходит S1E1.m4v`, mp4With(landman))
    const found = await finder.find({
      directory: FLAT,
      stem: 'Со.мною.вот.что.происходит.S1E4',
      isEpisode: true,
      season: 1,
      show: 'Со мною вот что происходит'
    })
    expect(found?.artwork.bytes).toEqual(landman)
  })

  it('still refuses a different show written in the same script', async () => {
    // Folding accents and keeping other scripts must not become "anything
    // non-Latin matches anything else non-Latin".
    files.clear()
    put(`${FLAT}/Москва слезам не верит S1E1.m4v`, mp4With(andor))
    const found = await finder.find({
      directory: FLAT,
      stem: 'Со мною вот что происходит S1E4',
      isEpisode: true,
      season: 1,
      show: 'Со мною вот что происходит'
    })
    expect(found?.artwork.bytes, 'a different series is a different series').toBeUndefined()
  })

  it('does not treat a dakuten or a matra as an accent', async () => {
    /*
     * The trap on the other side of folding accents. A dakuten is not an
     * accent on a kana, it is part of the word: throw every mark away and
     * `ゴジラ` and `コシラ` become one title, and a poster from one series
     * lands in a file of the other with full confidence. An unmatched title
     * is unhelpful; a confidently wrong match is the thing this rung exists
     * to prevent, so only the Latin accent block is folded.
     */
    files.clear()
    put(`${FLAT}/コシラ S1E1.m4v`, mp4With(andor))
    const wrong = await finder.find({
      directory: FLAT,
      stem: 'ゴジラ S1E4',
      isEpisode: true,
      season: 1,
      show: 'ゴジラ'
    })
    expect(wrong?.artwork.bytes, 'a voiced kana is a different word').toBeUndefined()

    files.clear()
    put(`${FLAT}/कताब S1E1.m4v`, mp4With(andor))
    const matra = await finder.find({
      directory: FLAT,
      stem: 'किताब S1E4',
      isEpisode: true,
      season: 1,
      show: 'किताब'
    })
    expect(matra?.artwork.bytes, 'a matra is part of its syllable').toBeUndefined()
  })

  it('still lets a marked name find its own series', async () => {
    // The other half of the one above: keeping marks must not make a name
    // fail to match itself.
    files.clear()
    put(`${FLAT}/ゴジラ S1E1.m4v`, mp4With(landman))
    const found = await finder.find({
      directory: FLAT,
      stem: 'ゴジラ S1E4',
      isEpisode: true,
      season: 1,
      show: 'ゴジラ'
    })
    expect(found?.artwork.bytes).toEqual(landman)
  })

  it('folds an accent rather than dropping the letter', async () => {
    // `Amelie` against `Amélie` is the commonest spelling difference there
    // is, and deleting the accented letter makes it unmatchable.
    files.clear()
    put(`${FLAT}/Amélie S1E1.m4v`, mp4With(landman))
    const found = await finder.find({
      directory: FLAT,
      stem: 'Amelie S1E4',
      isEpisode: true,
      season: 1,
      show: 'Amelie'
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

  it('does not let a shorter name answer for a longer one either', async () => {
    /*
     * The mirror of the test above, and the direction that actually costs
     * something. "Equality, never resemblance" is two claims, and the one
     * above only makes the first: there, the name on disk is the longer of
     * the two, and a prefix test fails anyway because the short name cannot
     * begin with the long one.
     *
     * Turn it around and the prefix test succeeds: a file of `The Office`
     * sitting in the same flat folder would be handed to `The Office UK`,
     * and the American show's poster would go into the British one's
     * episode. Both directions have to be refused for the rule to mean
     * anything.
     */
    files.clear()
    put(`${FLAT}/The Office S2E1.m4v`, mp4With(andor))
    const found = await finder.find({
      directory: FLAT,
      stem: 'The Office UK S2E4',
      isEpisode: true,
      season: 2,
      show: 'The Office UK'
    })
    expect(found?.artwork.bytes, 'the shorter name is still a different show').not.toEqual(andor)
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

  it('accepts the hyphenated edition form too', async () => {
    put('/lib/Movies/Heathers (1989)/Heathers (1989) - Extended.m4v', mp4With(seasonOneArt))
    const found = await finder.find(filmRequest('Heathers (1989)'))
    expect(found?.artwork.bytes).toEqual(seasonOneArt)
  })

  it('does not write a deleted-scenes reel’s frame grab into the film', async () => {
    // The extras file sorts first, so it is read first and its frame grab
    // becomes the film's poster — reported as "another copy of this film",
    // and what Plex then shows as the tile for the film.
    put('/lib/Movies/Heathers (1989)/Heathers (1989) - Deleted Scenes.m4v', mp4With(seasonTwoArt))
    put('/lib/Movies/Heathers (1989)/Heathers (1989) - Extended.m4v', mp4With(seasonOneArt))
    const found = await finder.find(filmRequest('Heathers (1989)'))
    expect(found?.artwork.bytes).toEqual(seasonOneArt)
  })

  it('refuses every extra Plex knows, however it is capitalised or pluralised', async () => {
    for (const suffix of ['Deleted Scene', 'behindthescenes', 'FEATURETTES', 'Trailer', 'Making Of', 'Outtakes']) {
      files.clear()
      finder = make()
      put(`/lib/Movies/Heathers (1989)/Heathers (1989) - ${suffix}.m4v`, mp4With(seasonTwoArt))
      expect(await finder.find(filmRequest('Heathers (1989)')), suffix).toBeUndefined()
    }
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

  it('still finds the poster behind two dozen files whose reads threw', async () => {
    // A share that drops out part way, or two dozen headers that will not
    // read. Every one of those spent a unit of the read budget, so the
    // season that does carry a poster on its twenty-fifth file was told
    // `nothing found` — the scan having given up rather than looked.
    for (let i = 1; i <= 24; i++) {
      put(`${SHOW}/Season 01/Andor - S1E${String(i).padStart(2, '0')} - Bad.m4v`, mp4With(undefined))
    }
    put(`${SHOW}/Season 01/Andor - S1E25 - Good.m4v`, mp4With(seasonOneArt))
    const real = host.readRange
    host.readRange = async (path, offset, length) => {
      if (path.includes('Bad')) throw new Error('Operation timed out')
      return real(path, offset, length)
    }
    const found = await finder.find(episodeRequest({ season: 1, episode: 100 }))
    expect(found?.artwork.bytes).toEqual(seasonOneArt)
  })

  it('gives up on a folder whose reads all throw', async () => {
    for (let i = 1; i <= 80; i++) {
      put(`${SHOW}/Season 01/Andor - S1E${String(i).padStart(2, '0')} - Bad.m4v`, mp4With(undefined))
    }
    let tried = 0
    host.readRange = async () => {
      tried++
      throw new Error('Operation timed out')
    }
    expect(await finder.find(episodeRequest({ season: 1, episode: 100 }))).toBeUndefined()
    // One range read each, and the scan stops rather than walking the folder.
    expect(tried).toBe(48)
  })

  it('comes back empty rather than throwing when nothing answers', async () => {
    await expect(finder.find(episodeRequest({ season: 1 }))).resolves.toBeUndefined()
  })

  it('comes back empty when the fetch itself refuses', async () => {
    ask.mockRejectedValue(new Error('500'))
    await expect(finder.find(episodeRequest({ season: 1, match }))).resolves.toBeUndefined()
    ask.mockResolvedValue([{ url: 'https://pictures.example/x.jpg', aspectRatio: 0.667 }])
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
    // The provider is handed the match and the shape; which address that
    // becomes is its own business, and `imageRequests` is what says so.
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ kind: 'movie', tmdbId: 5 }), 'wide')
    expect(asked).toEqual(['movie/5:wide'])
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

/* ------------------------------------------------------------------ *
 * The seam: a second service, added without touching the ladder
 * ------------------------------------------------------------------ */

/*
 * The whole point of handing the finder providers rather than a transport.
 * Everything below registers a service `artwork-source.ts` has never heard
 * of — no path vocabulary of ours, no URL shape of ours, a name of its own —
 * and the ladder consults it, ranks what it offers by the shape setting, and
 * reports it by its own name. Nothing in `artwork-source.ts` knows what is on
 * the other end.
 *
 * The one thing it does know is the id, because the id is what the order
 * names and what `isSetUp` is asked about. So these fakes borrow the shipped
 * ids and keep names, URLs and bytes entirely their own, which is where the
 * seam actually is.
 *
 * If this file ever has to be edited to add a source, the seam has gone.
 */
describe('a second service registered beside the first', () => {
  const match: MetadataMatch = { provider: 'tmdb', id: '1', kind: 'tv', title: 'Andor', tmdbId: 83867, pathMatch: false }
  const theirs = JPEG(7)

  /** A service with its own name, its own addresses and its own pictures. */
  function fake(id: ArtworkSourceId, name: string, pictures: Record<string, Uint8Array>, shape = 0.667): ArtworkProvider {
    return {
      id,
      name,
      ask: async () => Object.keys(pictures).map((url) => ({ url, aspectRatio: shape })),
      get: async (url) => pictures[url]
    }
  }

  it('is consulted, and answers in its own name', async () => {
    finder = make([fake('apple', 'tv.apple.com', { 'https://is1-ssl.mzstatic.example/800x450.jpg': theirs })])
    const found = await finder.find(episodeRequest({ season: 1, match }))
    expect(found?.artwork.bytes).toEqual(theirs)
    expect(found?.from).toBe('tv.apple.com')
  })

  it('is asked only after the one before it has nothing', async () => {
    const second = fake('tmdb', 'second.example', { 'https://second.example/p.jpg': theirs })
    const order: string[] = []
    const first: ArtworkProvider = {
      id: 'apple',
      name: 'first.example',
      ask: async () => {
        order.push('first')
        return []
      },
      get: async () => undefined
    }
    finder = make([
      first,
      {
        ...second,
        ask: async (...args) => {
          order.push('second')
          return second.ask(...args)
        }
      }
    ])
    const found = await finder.find(episodeRequest({ season: 1, match }))
    expect(order).toEqual(['first', 'second'])
    expect(found?.from).toBe('second.example')
  })

  it('never reaches the second when the first answers', async () => {
    const second = vi.fn(async () => [])
    finder = make([
      fake('apple', 'first.example', { 'https://first.example/p.jpg': theirs }),
      { id: 'tmdb', name: 'second.example', ask: second as never, get: async () => undefined }
    ])
    expect((await finder.find(episodeRequest({ season: 1, match })))?.from).toBe('first.example')
    expect(second).not.toHaveBeenCalled()
  })

  it('lets the next one answer when one of them throws', async () => {
    const broken: ArtworkProvider = {
      id: 'apple',
      name: 'broken.example',
      ask: () => {
        throw new Error('a provider is somebody else’s code')
      },
      get: async () => undefined
    }
    finder = make([broken, fake('tmdb', 'second.example', { 'https://second.example/p.jpg': theirs })])
    const found = await finder.find(episodeRequest({ season: 1, match }))
    expect(found?.from).toBe('second.example')
  })

  it('moves on when what one of them served is not a picture', async () => {
    const notAPicture = fake('apple', 'first.example', { 'https://first.example/p.jpg': new Uint8Array([1, 2, 3, 4]) })
    finder = make([notAPicture, fake('tmdb', 'second.example', { 'https://second.example/p.jpg': theirs })])
    expect((await finder.find(episodeRequest({ season: 1, match })))?.from).toBe('second.example')
  })

  it('ranks its candidates by the shape setting, in its own URL vocabulary', async () => {
    const wide = 'https://is1-ssl.mzstatic.example/posterArt/1600x900.jpg'
    const tall = 'https://is1-ssl.mzstatic.example/contentImageTall/800x1200.jpg'
    const serve: ArtworkProvider = {
      id: 'apple',
      name: 'tv.apple.com',
      ask: async () => [
        { url: wide, aspectRatio: 16 / 9 },
        { url: tall, aspectRatio: 0.46 }
      ],
      get: async (url) => (url === tall ? JPEG(1) : JPEG(2))
    }
    settings = { ...settings, artworkShape: 'poster' }
    expect((await make([serve]).find(episodeRequest({ season: 1, match })))?.artwork.bytes).toEqual(JPEG(1))
    settings = { ...settings, artworkShape: 'wide' }
    expect((await make([serve]).find(episodeRequest({ season: 1, match })))?.artwork.bytes).toEqual(JPEG(2))
  })

  it('still asks nobody at all with the setting off', async () => {
    settings = { ...settings, artwork: false }
    const theirAsk = vi.fn(async () => [])
    finder = make([{ id: 'apple', name: 'tv.apple.com', ask: theirAsk as never, get: async () => undefined }])
    expect(await finder.find(episodeRequest({ season: 1, match }))).toBeUndefined()
    expect(theirAsk).not.toHaveBeenCalled()
  })

  it('comes back empty when there is nobody to ask', async () => {
    finder = make([])
    await expect(finder.find(episodeRequest({ season: 1, match }))).resolves.toBeUndefined()
  })
})

/* ------------------------------------------------------------------ *
 * The order is a setting: the ladder walks `settings.artworkOrder`
 * ------------------------------------------------------------------ */

describe('the order the ladder is walked in', () => {
  const match: MetadataMatch = { provider: 'tmdb', id: '1', kind: 'tv', title: 'Andor', tmdbId: 83867, pathMatch: false }
  const apples = JPEG(5)
  let appleAsks: number
  let tmdbAsks: number

  function apple(): ArtworkProvider {
    return {
      id: 'apple',
      name: 'tv.apple.com',
      ask: async () => {
        appleAsks++
        return [{ url: 'https://apple.example/p.jpg', aspectRatio: 0.667 }]
      },
      get: async () => apples
    }
  }
  function tmdb(): ArtworkProvider {
    return {
      id: 'tmdb',
      name: 'themoviedb.org',
      ask: async () => {
        tmdbAsks++
        return [{ url: 'https://tmdb.example/p.jpg', aspectRatio: 0.667 }]
      },
      get: async () => JPEG(9)
    }
  }
  const walk = (order: string[]) => make([apple(), tmdb()], order)

  beforeEach(() => {
    appleAsks = 0
    tmdbAsks = 0
    put(`${SHOW}/Season 01/Andor - S1E1 - Kassa.m4v`, mp4With(seasonOneArt))
  })

  it('walks the folder, then Apple, then TMDB, as shipped', async () => {
    expect(settings.artworkOrder).toEqual(['neighbours', 'apple', 'tmdb'])
    const found = await walk([...settings.artworkOrder]).find(episodeRequest({ season: 1, match }))
    expect(found?.artwork.bytes).toEqual(seasonOneArt)
    expect(appleAsks + tmdbAsks).toBe(0)
  })

  it('asks Apple before the folder next door when that is the order', async () => {
    const found = await walk(['apple', 'neighbours']).find(episodeRequest({ season: 1, match }))
    expect(found?.from).toBe('tv.apple.com')
    expect(found?.artwork.bytes).toEqual(apples)
  })

  it('lets TMDB go ahead of Apple', async () => {
    const found = await walk(['tmdb', 'apple']).find(episodeRequest({ season: 1, match }))
    expect(found?.from).toBe('themoviedb.org')
    expect(appleAsks).toBe(0)
  })

  it('falls on to the folder when the services ahead of it have nothing', async () => {
    const nothing: ArtworkProvider = { id: 'apple', name: 'tv.apple.com', ask: async () => [], get: async () => undefined }
    const askedApple = vi.spyOn(nothing, 'ask')
    const found = await make([nothing], ['apple', 'neighbours']).find(episodeRequest({ season: 1, match }))
    expect(askedApple).toHaveBeenCalledTimes(1)
    expect(found?.artwork.bytes).toEqual(seasonOneArt)
  })

  it('does not read the folder at all when the neighbour rung is switched off', async () => {
    const found = await walk(['apple']).find(episodeRequest({ season: 1, match }))
    expect(found?.from).toBe('tv.apple.com')
    // Not merely ignored: the walk underneath it would cost a round trip per
    // file over a network share.
    expect(listed).toEqual([])
    expect(reads).toBe(0)
  })

  it('does not read the folder when Apple answers ahead of it', async () => {
    await walk(['apple', 'neighbours']).find(episodeRequest({ season: 1, match }))
    expect(listed).toEqual([])
  })

  it('gives nothing when the order is empty', async () => {
    expect(await walk([]).find(episodeRequest({ season: 1, match }))).toBeUndefined()
    expect(listed).toEqual([])
    expect(appleAsks + tmdbAsks).toBe(0)
  })

  it('skips an id no source answers to', async () => {
    const found = await walk(['thetvdb', 'apple']).find(episodeRequest({ season: 1, match }))
    expect(found?.from).toBe('tv.apple.com')
  })

  it('does not let an unknown id empty the ladder behind it', async () => {
    const found = await walk(['thetvdb', 'neighbours', 'apple']).find(episodeRequest({ season: 1, match }))
    expect(found?.artwork.bytes).toEqual(seasonOneArt)
  })

  it('gives nothing, and does not throw, when the saved order is not a list', async () => {
    for (const broken of [undefined, null, 'apple', 7, { 0: 'apple' }]) {
      const finder = artworkFinder({ host, settings: { ...settings, artworkOrder: broken as never }, providers: [apple()] })
      await expect(finder.find(episodeRequest({ season: 1, match }))).resolves.toBeUndefined()
    }
    expect(appleAsks).toBe(0)
  })

  it('asks a source named twice only once', async () => {
    const found = await make(
      [
        {
          id: 'apple',
          name: 'tv.apple.com',
          ask: async () => {
            appleAsks++
            return []
          },
          get: async () => undefined
        },
        tmdb()
      ],
      ['apple', 'apple', 'tmdb']
    ).find(episodeRequest({ season: 1, match }))
    expect(appleAsks).toBe(1)
    expect(found?.from).toBe('themoviedb.org')
  })

  // Two mechanisms each guarantee this on their own: the walk's `walked` Set
  // and `sibling()`'s scan cache. This test cannot tell them apart and does
  // not try; the walk's Set is pinned for the provider rungs by 'asks a
  // source named twice only once'.
  it('lists the folder once however many times neighbours appears in the order', async () => {
    await walk(['neighbours', 'neighbours']).find(episodeRequest({ season: 2, match }))
    expect(listed.length).toBe(new Set(listed).size)
  })

  it('still reads nothing when the artwork switch is off', async () => {
    settings = { ...settings, artwork: false }
    expect(await walk(['neighbours', 'apple']).find(episodeRequest({ season: 1, match }))).toBeUndefined()
    expect(listed).toEqual([])
    expect(appleAsks).toBe(0)
  })
})

/* ------------------------------------------------------------------ *
 * Who this file is, asked for by the ladder rather than before it
 * ------------------------------------------------------------------ */

/*
 * The rungs that ask a service need a title, and working one out is a round
 * trip of its own. A caller that already knows hands over `match`; a caller
 * that does not hands over `identify` and the ladder decides whether the
 * question is worth asking at all.
 *
 * That decision has to be the ladder's, because it is the order's. The
 * Library's bulk run used to make it in its own control flow — walk once
 * with no match, look up, walk again — which could only ever put the
 * neighbours first, whatever the order said, and spent a lookup per file on
 * orders with no service left in them. Both are the same bug: order known
 * in two places.
 */
describe('finding out who this file is', () => {
  const match: MetadataMatch = { provider: 'tmdb', id: '1', kind: 'tv', title: 'Andor', tmdbId: 83867, pathMatch: false }
  const apples = JPEG(5)
  let lookups: number
  let appleAsks: number
  let tmdbAsks: number

  /**
   * A lookup, counting how often it was made to run.
   *
   * No default: `identifier(undefined)` has to mean "nobody could say",
   * which a default parameter would quietly turn back into an answer.
   */
  function identifier(answer: MetadataMatch | undefined) {
    lookups = 0
    return async (): Promise<MetadataMatch | undefined> => {
      lookups++
      return answer
    }
  }

  function apple(): ArtworkProvider {
    return {
      id: 'apple',
      name: 'tv.apple.com',
      ask: async () => {
        appleAsks++
        return [{ url: 'https://apple.example/p.jpg', aspectRatio: 0.667 }]
      },
      get: async () => apples
    }
  }
  /** A service that is reached and has nothing, so the walk carries on past it. */
  function emptyTmdb(): ArtworkProvider {
    return {
      id: 'tmdb',
      name: 'themoviedb.org',
      ask: async () => {
        tmdbAsks++
        return []
      },
      get: async () => undefined
    }
  }
  const walk = (order: string[]) => make([apple(), emptyTmdb()], order)

  beforeEach(() => {
    lookups = 0
    appleAsks = 0
    tmdbAsks = 0
    put(`${SHOW}/Season 01/Andor - S1E1 - Kassa.m4v`, mp4With(seasonOneArt))
  })

  it('does not look anybody up when the neighbours answer first, as shipped', async () => {
    expect(settings.artworkOrder).toEqual(['neighbours', 'apple', 'tmdb'])
    const found = await walk([...settings.artworkOrder]).find({
      ...episodeRequest({ season: 1 }),
      identify: identifier(match)
    })
    expect(found?.artwork.bytes).toEqual(seasonOneArt)
    // The economy of the bulk run, counted rather than assumed.
    expect(lookups).toBe(0)
    expect(appleAsks + tmdbAsks).toBe(0)
  })

  it('looks the file up when a service is put ahead of the neighbours', async () => {
    const found = await walk(['apple', 'neighbours', 'tmdb']).find({
      ...episodeRequest({ season: 1 }),
      identify: identifier(match)
    })
    // Demotion honoured: Apple answered and the folder was never read.
    expect(found?.from).toBe('tv.apple.com')
    expect(found?.artwork.bytes).toEqual(apples)
    expect(listed).toEqual([])
    expect(lookups).toBe(1)
  })

  it('looks the file up once however many services the order holds', async () => {
    // TMDB first and empty, then Apple: two rungs that each need a title.
    const found = await walk(['tmdb', 'apple']).find({
      ...episodeRequest({ season: 1 }),
      identify: identifier(match)
    })
    expect(tmdbAsks).toBe(1)
    expect(appleAsks).toBe(1)
    expect(found?.from).toBe('tv.apple.com')
    expect(lookups).toBe(1)
  })

  it('asks nobody at all when no rung left in the order needs a title', async () => {
    // Somebody who wants folder matching and nothing else: both services
    // unticked. Every file whose folder cannot answer used to cost a full
    // naming lookup here, for a walk that had nowhere to spend the answer.
    files.clear()
    const found = await walk(['neighbours']).find({
      ...episodeRequest({ season: 2 }),
      identify: identifier(match)
    })
    expect(found).toBeUndefined()
    expect(lookups).toBe(0)
  })

  it('does not ask again after nobody could say who this is', async () => {
    const found = await walk(['apple', 'tmdb']).find({
      ...episodeRequest({ season: 1 }),
      identify: identifier(undefined)
    })
    expect(found).toBeUndefined()
    expect(lookups).toBe(1)
    expect(appleAsks + tmdbAsks).toBe(0)
  })

  it('treats a lookup that throws as nobody knowing, and carries on', async () => {
    const found = await make([apple()], ['apple', 'neighbours']).find({
      ...episodeRequest({ season: 1 }),
      identify: async () => {
        lookups++
        throw new Error('the service went away')
      }
    })
    // Apple was skipped for want of a title; the folder below it still answered.
    expect(found?.artwork.bytes).toEqual(seasonOneArt)
    expect(lookups).toBe(1)
    expect(appleAsks).toBe(0)
  })

  it('never looks anybody up when the match is already in hand', async () => {
    const found = await walk(['apple']).find({
      ...episodeRequest({ season: 1, match }),
      identify: identifier(match)
    })
    expect(found?.from).toBe('tv.apple.com')
    expect(lookups).toBe(0)
  })

  it('still asks nobody with the artwork switch off', async () => {
    settings = { ...settings, artwork: false }
    const found = await walk(['apple']).find({
      ...episodeRequest({ season: 1 }),
      identify: identifier(match)
    })
    expect(found).toBeUndefined()
    expect(lookups).toBe(0)
  })
})

/* ------------------------------------------------------------------ *
 * A rung that cannot be used costs nothing
 * ------------------------------------------------------------------ */

/*
 * The other half of the economy above. `whoThisIs` is asked for the sake of
 * a rung that needs a title — but a source switched on without the key it
 * needs will answer nothing whatever it is told, so the lookup made on its
 * behalf buys nothing at all. Somebody holding `['neighbours', 'tmdb']` who
 * never registered a key paid one naming round trip per file for it, which
 * over a four-hundred file run is four hundred.
 *
 * Counted, not inferred from the result: the result of all three of these
 * would be the same whether the lookup happened or not, which is exactly why
 * it went unnoticed.
 */
describe('a source nobody has given a key to', () => {
  const match: MetadataMatch = { provider: 'tmdb', id: '1', kind: 'tv', title: 'Andor', tmdbId: 83867, pathMatch: false }
  let lookups: number
  let appleAsks: number
  let tmdbAsks: number

  function identifier() {
    return async (): Promise<MetadataMatch | undefined> => {
      lookups++
      return match
    }
  }

  function apple(): ArtworkProvider {
    return {
      id: 'apple',
      name: 'tv.apple.com',
      ask: async () => {
        appleAsks++
        return [{ url: 'https://apple.example/p.jpg', aspectRatio: 0.667 }]
      },
      get: async () => JPEG(5)
    }
  }
  /**
   * Honours the key, as `tmdbImages` does: without one it answers nothing.
   *
   * Which is the point. A fake that served pictures regardless would make
   * every test below pass or fail on its *result*, and the result is the one
   * thing this bug never changed — the rung came back empty either way. What
   * it cost is the only evidence there is, so the counters have to be what
   * bites.
   */
  function tmdb(): ArtworkProvider {
    return {
      id: 'tmdb',
      name: 'themoviedb.org',
      ask: async () => {
        tmdbAsks++
        if (!settings.tmdbCredential) return []
        return [{ url: 'https://tmdb.example/p.jpg', aspectRatio: 0.667 }]
      },
      get: async () => JPEG(9)
    }
  }

  beforeEach(() => {
    lookups = 0
    appleAsks = 0
    tmdbAsks = 0
    // Nothing next door, so the walk really does reach the rung below it.
    files.clear()
  })

  it('is not worth looking the file up for', async () => {
    settings = { ...settings, tmdbCredential: '' }
    const found = await make([tmdb()], ['neighbours', 'tmdb']).find({
      ...episodeRequest({ season: 1 }),
      identify: identifier()
    })
    expect(found).toBeUndefined()
    expect(lookups, 'a lookup for a rung with nowhere to spend it').toBe(0)
    expect(tmdbAsks).toBe(0)
  })

  it('is worth exactly one lookup once the key is there', async () => {
    const found = await make([tmdb()], ['neighbours', 'tmdb']).find({
      ...episodeRequest({ season: 1 }),
      identify: identifier()
    })
    expect(found?.from).toBe('themoviedb.org')
    expect(lookups).toBe(1)
    expect(tmdbAsks).toBe(1)
  })

  it('does not take the rungs below it down with it', async () => {
    // The skip sits above the memo as well as above the call, so passing
    // over TMDB must not read as "nobody could say" and silence Apple too.
    settings = { ...settings, tmdbCredential: '' }
    const found = await make([apple(), tmdb()], ['tmdb', 'apple']).find({
      ...episodeRequest({ season: 1 }),
      identify: identifier()
    })
    expect(found?.from).toBe('tv.apple.com')
    expect(tmdbAsks).toBe(0)
    expect(appleAsks).toBe(1)
    expect(lookups, 'Apple needs a title and nobody has asked for one yet').toBe(1)
  })
})
