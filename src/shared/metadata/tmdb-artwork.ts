/**
 * TMDB's half of artwork selection: what to ask it for, and how to read back
 * what it answers.
 *
 * Everything here is TMDB vocabulary and nothing else — v3 image paths, the
 * literal `posters` and `backdrops` keys, the `image.tmdb.org/t/p/` host and
 * its `w780`/`w1280` size tokens. It was split out of `artwork.ts` so that a
 * second source can reuse the neutral `pickImage` without inheriting any of
 * it. Choosing between candidates lives next door; building them lives here.
 *
 * Pure functions and nothing else. This knows nothing about files, hosts or
 * settings; the provider in `plex/artwork-providers.ts` performs the request
 * and hands the reply back here.
 *
 * Everything below was measured against TMDB on 21 December 2026:
 *
 *   movie/530915/images   posters 0.667 (2:3)   backdrops 1.778 (16:9)
 *   tv/83867/images       posters 0.667         backdrops 1.778
 *   tv/83867/season/1     posters 0.667 only — no backdrops at all
 *
 * Nothing TMDB serves is square, so there are two shapes and not three, and a
 * season has no wide image: an episode that wants `wide` gets its series'
 * backdrop, the same one for every season of that show. That is accepted, not
 * worked around.
 */

import type { ArtworkShape } from '../types.js'
import type { ImageCandidate } from './artwork.js'
import type { MetadataMatch } from './providers/types.js'

/**
 * Sized variants, never `original`: the app has no image resizer, and an
 * original runs to several megabytes, more than a `free` hole reliably holds.
 */
const SIZE: Record<ArtworkShape, string> = { poster: 'w780', wide: 'w1280' }

/** Which TMDB calls answer this match, in the order to try them. */
export function imageRequests(match: MetadataMatch, shape: ArtworkShape): string[] {
  // A Sonarr match may carry only a TVDB id. TMDB cannot be asked about it, and
  // an empty list is how it falls through to "no artwork" rather than erroring.
  if (match.tmdbId == null) return []
  if (match.kind === 'movie') return [`movie/${match.tmdbId}/images`]
  if (match.season != null && match.episode != null && shape === 'poster') {
    return [`tv/${match.tmdbId}/season/${match.season}/images`]
  }
  // A series, or an episode wanting wide: season images have no backdrops.
  return [`tv/${match.tmdbId}/images`]
}

/** The sized URL to fetch for one of TMDB's file paths: w780 for poster, w1280 for wide. */
export function imageUrl(filePath: string, shape: ArtworkShape): string {
  return `https://image.tmdb.org/t/p/${SIZE[shape]}${filePath}`
}

/**
 * The candidates of the wanted kind out of one reply; [] for anything unexpected.
 *
 * Each one leaves here carrying the URL it is fetched from, because by the
 * time the ladder sees it there is nothing left to say it came from TMDB.
 */
export function parseImages(reply: string, shape: ArtworkShape): ImageCandidate[] {
  let body: unknown
  try {
    body = JSON.parse(reply)
  } catch {
    return []
  }
  if (typeof body !== 'object' || body === null) return []
  const list = (body as Record<string, unknown>)[shape === 'poster' ? 'posters' : 'backdrops']
  if (!Array.isArray(list)) return []

  const found: ImageCandidate[] = []
  for (const entry of list) {
    if (typeof entry !== 'object' || entry === null) continue
    const { file_path: filePath, aspect_ratio: aspectRatio } = entry as Record<string, unknown>
    if (typeof filePath !== 'string' || filePath === '') continue
    if (typeof aspectRatio !== 'number' || !Number.isFinite(aspectRatio)) continue
    found.push({ url: imageUrl(filePath, shape), aspectRatio })
  }
  return found
}
