/**
 * The mapping Apple's players read, which is Subler's mapping.
 *
 * Which field holds what is not a matter of taste: a player reads the fields
 * Apple decided or it reads nothing. The entries that look wrong — a film's
 * artist being its director, an episode's album being `Series, Season 2`, a
 * TV Episode ID of `514` for S05E14 — are all taken from Subler's
 * `MetadataResultMap.swift`, and every one of them is checked here, because
 * the whole value of copying them is that nobody later "corrects" one.
 */

import { describe, expect, it } from 'vitest'
import { MEDIA_KIND, shortDescription, tagsFor } from '@shared/metadata/tags.js'
import { certificates, iTunesRating } from '@shared/metadata/ratings.js'
import { hdVideoFor } from '@shared/plex/metadata.js'
import type { MetadataMatch } from '@shared/metadata/providers/types.js'
import { coverArt, mp4, video } from './fixtures.js'

const FILM: MetadataMatch = {
  provider: 'tmdb',
  id: '949',
  kind: 'movie',
  pathMatch: false,
  title: 'Heat',
  year: '1995',
  date: '1995-12-15',
  overview: 'A detective and a thief.',
  genres: ['Action', 'Crime'],
  certification: 'R',
  directors: ['Michael Mann'],
  producers: ['Art Linson', 'Michael Mann'],
  screenwriters: ['Michael Mann'],
  composers: ['Elliot Goldenthal'],
  cast: ['Al Pacino', 'Robert De Niro'],
  studios: ['Warner Bros. Pictures', 'Regency Enterprises']
}

const EPISODE: MetadataMatch = {
  provider: 'tmdb',
  id: '1396',
  kind: 'tv',
  pathMatch: false,
  title: 'Breaking Bad',
  year: '2008',
  season: 5,
  episode: 14,
  episodeTitle: 'Ozymandias',
  date: '2013-09-15',
  overview: 'Everything falls apart.',
  seriesOverview: 'A teacher turns to crime.',
  network: 'AMC',
  certification: 'TV-MA',
  directors: ['Rian Johnson'],
  cast: ['Bryan Cranston']
}

describe('what a film writes', () => {
  const tags = tagsFor(FILM)

  it("puts the director in the artist field, because that is Apple's rule", () => {
    expect(tags.artist).toBe('Michael Mann')
  })

  it('says it is a film', () => {
    expect(tags.media_type).toBe(MEDIA_KIND.movie)
    expect(tags.media_type).toBe('9')
  })

  it('writes the full release date, not just the year', () => {
    expect(tags.date).toBe('1995-12-15')
  })

  /* A year is all some services give, and it is still a date worth writing. */
  it('falls back to the year when that is all there is', () => {
    expect(tagsFor({ ...FILM, date: undefined }).date).toBe('1995')
  })

  it('writes the certificate in the form a player reads', () => {
    expect(tags.iTunEXTC).toBe('mpaa|R|400|')
  })

  it('writes the credits into their own fields', () => {
    expect(tags.director).toBe('Michael Mann')
    expect(tags.producers).toBe('Art Linson, Michael Mann')
    expect(tags.screenwriters).toBe('Michael Mann')
    expect(tags.composer).toBe('Elliot Goldenthal')
    expect(tags.cast).toBe('Al Pacino, Robert De Niro')
  })

  /* One studio, not a list: the field is the studio that made it. */
  it('writes the first studio only', () => {
    expect(tags.studio).toBe('Warner Bros. Pictures')
  })

  it('writes the summary into both description fields', () => {
    expect(tags.synopsis).toBe('A detective and a thief.')
    expect(tags.description).toBe('A detective and a thief.')
  })

  it('leaves out what the service did not say', () => {
    const bare = tagsFor({ provider: 'tmdb', id: '1', kind: 'movie', pathMatch: false, title: 'Nothing Known' })
    expect(Object.keys(bare).sort()).toEqual(['media_type', 'title'])
  })
})

describe('what an episode writes', () => {
  const tags = tagsFor(EPISODE)

  it("titles it with the episode's own name, never the series'", () => {
    expect(tags.title).toBe('Ozymandias')
    expect(tagsFor({ ...EPISODE, episodeTitle: undefined }).title).toBeUndefined()
  })

  it('puts the series in show, artist and album artist', () => {
    expect(tags.show).toBe('Breaking Bad')
    expect(tags.artist).toBe('Breaking Bad')
    expect(tags.album_artist).toBe('Breaking Bad')
  })

  it('makes the album the season, which is how a player groups one', () => {
    expect(tags.album).toBe('Breaking Bad, Season 5')
  })

  /* `tven`: season and episode run together. S05E14 is 514, not 14. */
  it('writes the TV episode ID as the season and episode run together', () => {
    expect(tags.episode_id).toBe('514')
    expect(tagsFor({ ...EPISODE, season: 1, episode: 8 }).episode_id).toBe('108')
  })

  it('puts the episode number in both the episode and the track', () => {
    expect(tags.episode_sort).toBe('14')
    expect(tags.track).toBe('14')
    expect(tags.season_number).toBe('5')
  })

  it('says it is television', () => {
    expect(tags.media_type).toBe('10')
  })

  it('writes the network and the series summary in their own fields', () => {
    expect(tags.network).toBe('AMC')
    expect(tags.sdes).toBe('A teacher turns to crime.')
    expect(tags.synopsis).toBe('Everything falls apart.')
  })

  /*
   * The trap this guards. A series match carries the year the *series*
   * started; letting that stand in for a missing air date dates a 2013
   * episode 2008 — wrong by five years and plausible on screen.
   */
  it('never dates an episode by the year the series started', () => {
    expect(tagsFor({ ...EPISODE, date: undefined }).date).toBeUndefined()
  })

  it('writes the television certificate from the television table', () => {
    expect(tags.iTunEXTC).toBe('us-tv|TV-MA|600|')
  })
})

describe('the short description', () => {
  it('uses a short summary as it stands', () => {
    expect(shortDescription('Short enough.')).toBe('Short enough.')
  })

  it('has nothing to say about nothing', () => {
    expect(shortDescription(undefined)).toBeUndefined()
    expect(shortDescription('   ')).toBeUndefined()
  })

  /* 255 bytes is the atom. A cut mid-word reads like a bug. */
  it('cuts a long one at a whole word, and marks the cut', () => {
    const long = `${'word '.repeat(80)}end`
    const short = shortDescription(long)!
    expect(short.length).toBeLessThanOrEqual(254)
    expect(short.endsWith('…')).toBe(true)
    expect(short.slice(0, -1).trim().endsWith('word')).toBe(true)
  })
})

describe('certificates', () => {
  it('knows the codes Subler writes', () => {
    expect(iTunesRating('movie', 'PG-13')).toBe('mpaa|PG-13|300|')
    expect(iTunesRating('tv', 'TV-14')).toBe('us-tv|TV-14|500|')
  })

  it('takes the other names a database uses for the same thing', () => {
    expect(iTunesRating('movie', 'Not Rated')).toBe('mpaa|NR|000|')
    expect(iTunesRating('tv', 'TV MA')).toBe('us-tv|TV-MA|600|')
  })

  /*
   * A British 15 is a real certificate and this is not the table that holds
   * it. Writing an American rating that does not mean the same thing would be
   * worse than writing none, so nothing is written.
   */
  it('says nothing about a certificate it does not know', () => {
    expect(iTunesRating('movie', '15')).toBeUndefined()
    expect(iTunesRating('movie', 'FSK 16')).toBeUndefined()
    expect(iTunesRating('movie', undefined)).toBeUndefined()
    expect(iTunesRating('movie', '  ')).toBeUndefined()
  })

  /* A film's table is not a series' table, and the prefixes differ. */
  it('does not answer a film from the television table', () => {
    expect(iTunesRating('movie', 'TV-MA')).toBeUndefined()
    expect(iTunesRating('tv', 'R')).toBeUndefined()
  })

  it('offers the right list for a field somebody is filling in', () => {
    expect(certificates('movie').map((one) => one.name)).toContain('NC-17')
    expect(certificates('tv').map((one) => one.name)).toContain('TV-Y7')
  })
})

describe('the HD flag, which comes from the file and not from a database', () => {
  const file = (width: number, height: number) => mp4([video({ width, height })])

  it('calls 4K 3', () => {
    expect(hdVideoFor(file(3840, 2160))).toBe('3')
  })

  it('calls 1080p 2', () => {
    expect(hdVideoFor(file(1920, 1080))).toBe('2')
  })

  it('calls 720p 1', () => {
    expect(hdVideoFor(file(1280, 720))).toBe('1')
  })

  it('calls anything smaller 0, which is a real answer and not a gap', () => {
    expect(hdVideoFor(file(720, 576))).toBe('0')
  })

  /* A wider-than-tall scope print is still 1080p by its width. */
  it('takes whichever of the two dimensions is big enough', () => {
    expect(hdVideoFor(file(1920, 800))).toBe('2')
  })

  /* Cover art is a video stream and is not what the file is. */
  it('ignores the cover art', () => {
    expect(hdVideoFor(mp4([coverArt({ width: 600, height: 900 }), video({ width: 3840, height: 2160 })]))).toBe('3')
  })

  it('says nothing when there is no video to measure', () => {
    expect(hdVideoFor(mp4([]))).toBeUndefined()
    expect(hdVideoFor(mp4([video({ width: 0, height: 0 })]))).toBeUndefined()
  })
})
