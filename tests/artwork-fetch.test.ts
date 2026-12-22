/**
 * Choosing a picture out of what TMDB offers.
 *
 * The numbers here were measured against TMDB on 21 December 2026: posters are
 * 2:3 (0.667), backdrops are 16:9 (1.778), nothing is square, and a season's
 * image list carries posters only. Pure functions — no network.
 */

import { describe, expect, it } from 'vitest'
import { imageRequests, imageUrl, parseImages, pickImage } from '@shared/metadata/artwork.js'
import type { MetadataMatch } from '@shared/metadata/providers/types.js'

function movie(tmdbId: number): MetadataMatch {
  return { provider: 'tmdb', id: String(tmdbId), kind: 'movie', title: 'Film', tmdbId, pathMatch: false }
}

function episode(tmdbId: number, season: number, number: number): MetadataMatch {
  return { provider: 'tmdb', id: String(tmdbId), kind: 'tv', title: 'Show', tmdbId, season, episode: number, pathMatch: false }
}

function sonarrEpisodeWithOnlyTvdbId(): MetadataMatch {
  return { provider: 'sonarr', id: '7', kind: 'tv', title: 'Show', tvdbId: 371572, season: 1, episode: 4, pathMatch: true }
}

describe('imageRequests', () => {
  it('asks for the season posters for an episode', () => {
    expect(imageRequests(episode(83867, 1, 4), 'poster')).toEqual(['tv/83867/season/1/images'])
  })

  it('falls back to the series backdrops when an episode asks for wide', () => {
    // the season endpoint has no backdrops; the series one does
    expect(imageRequests(episode(83867, 1, 4), 'wide')).toEqual(['tv/83867/images'])
  })

  it('asks for the film images for a film', () => {
    expect(imageRequests(movie(530915), 'poster')).toEqual(['movie/530915/images'])
    expect(imageRequests(movie(530915), 'wide')).toEqual(['movie/530915/images'])
  })

  it('asks for the series images for a series with no episode', () => {
    const series: MetadataMatch = { ...episode(83867, 1, 4), season: undefined, episode: undefined }
    expect(imageRequests(series, 'poster')).toEqual(['tv/83867/images'])
  })

  it('asks for nothing when the match carries no TMDB id', () => {
    expect(imageRequests(sonarrEpisodeWithOnlyTvdbId(), 'poster')).toEqual([])
  })
})

describe('pickImage', () => {
  const pool = [
    { filePath: '/a.jpg', aspectRatio: 1.778 },
    { filePath: '/b.jpg', aspectRatio: 0.667 }
  ]

  it('prefers 2:3 for poster and 16:9 for wide', () => {
    expect(pickImage(pool, 'poster')?.filePath).toBe('/b.jpg')
    expect(pickImage(pool, 'wide')?.filePath).toBe('/a.jpg')
  })

  it('keeps TMDB’s own order when two are equally close', () => {
    const tied = [
      { filePath: '/first.jpg', aspectRatio: 0.667 },
      { filePath: '/second.jpg', aspectRatio: 0.667 }
    ]
    expect(pickImage(tied, 'poster')?.filePath).toBe('/first.jpg')
  })

  it('returns nothing from an empty pool', () => {
    expect(pickImage([], 'poster')).toBeUndefined()
  })
})

describe('imageUrl', () => {
  it('fetches a sized variant, never the original', () => {
    expect(imageUrl({ filePath: '/x.jpg', aspectRatio: 0.667 }, 'poster')).toBe('https://image.tmdb.org/t/p/w780/x.jpg')
    expect(imageUrl({ filePath: '/x.jpg', aspectRatio: 1.778 }, 'wide')).toBe('https://image.tmdb.org/t/p/w1280/x.jpg')
  })
})

describe('parseImages', () => {
  it('reads posters for poster and backdrops for wide', () => {
    const reply = JSON.stringify({
      posters: [{ file_path: '/p.jpg', aspect_ratio: 0.667 }],
      backdrops: [{ file_path: '/b.jpg', aspect_ratio: 1.778 }]
    })
    expect(parseImages(reply, 'poster')).toEqual([{ filePath: '/p.jpg', aspectRatio: 0.667 }])
    expect(parseImages(reply, 'wide')).toEqual([{ filePath: '/b.jpg', aspectRatio: 1.778 }])
  })

  it('reads nothing out of a reply that is not what it expected', () => {
    expect(parseImages('not json', 'poster')).toEqual([])
    expect(parseImages('{"status_message":"Invalid API key"}', 'poster')).toEqual([])
    expect(parseImages('null', 'poster')).toEqual([])
    expect(parseImages('{"posters":"nope"}', 'poster')).toEqual([])
  })

  it('skips entries that lack a path or a ratio', () => {
    const reply = JSON.stringify({
      posters: [{ file_path: '/ok.jpg', aspect_ratio: 0.667 }, { aspect_ratio: 0.667 }, { file_path: '/x.jpg' }, null]
    })
    expect(parseImages(reply, 'poster')).toEqual([{ filePath: '/ok.jpg', aspectRatio: 0.667 }])
  })
})
