/**
 * Which picture to put in a file: what to ask TMDB for, and which answer to use.
 *
 * Pure functions and nothing else. This knows nothing about files, hosts or
 * settings; whoever walks the ladder of sources performs the requests and hands
 * the replies back here.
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
import type { MetadataMatch } from './providers/types.js'

export interface ImageCandidate {
  filePath: string
  aspectRatio: number
}

/** The aspect ratio each shape is nearest to, as TMDB reports them. */
const TARGET: Record<ArtworkShape, number> = { poster: 2 / 3, wide: 16 / 9 }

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

/** The candidates of the wanted kind out of one reply; [] for anything unexpected. */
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
    found.push({ filePath, aspectRatio })
  }
  return found
}

/**
 * The best of them, or nothing.
 *
 * Nearest to the shape's ratio wins. The sort is stable, so among equals
 * TMDB's own order decides, and its first entry is its own primary.
 */
export function pickImage(candidates: readonly ImageCandidate[], shape: ArtworkShape): ImageCandidate | undefined {
  const target = TARGET[shape]
  return [...candidates].sort(
    (a, b) => Math.abs(a.aspectRatio - target) - Math.abs(b.aspectRatio - target)
  )[0]
}

/** The sized URL to fetch: w780 for poster, w1280 for wide. */
export function imageUrl(candidate: ImageCandidate, shape: ArtworkShape): string {
  return `https://image.tmdb.org/t/p/${SIZE[shape]}${candidate.filePath}`
}
