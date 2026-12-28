/**
 * Which picture to use, whoever offered it.
 *
 * This is the source-neutral half of artwork selection: a candidate is a
 * fetchable URL and the shape of what is behind it, and the only question
 * asked here is which of them is nearest to the shape the user asked for.
 * Nothing in this file knows what a database is, what one is called, or how
 * an address for one is built — that belongs to whichever provider produced
 * the candidates, and TMDB's half of it lives in `tmdb-artwork.ts`.
 *
 * Pure functions and nothing else. No files, no hosts, no settings.
 */

import type { ArtworkShape } from '../types.js'

/**
 * One picture a provider is offering.
 *
 * The URL is already whole and already sized: a provider that serves path
 * fragments, templates or size tokens has resolved all of that before the
 * candidate leaves it, because the ladder has no way to know which of those
 * a given service speaks.
 */
export interface ImageCandidate {
  url: string
  aspectRatio: number
}

/**
 * The aspect ratio each shape is nearest to.
 *
 * Neutral on purpose: 2:3 and 16:9 are what the shapes *mean*, not what any
 * one database happens to serve. TMDB's posters measure 0.667 and its
 * backdrops 1.778; Apple's `contentImageTall` is ~0.46 and its `posterArt`
 * is 16:9. Both are ranked against the same two numbers.
 */
const TARGET: Record<ArtworkShape, number> = { poster: 2 / 3, wide: 16 / 9 }

/**
 * The best of them, or nothing.
 *
 * Nearest to the shape's ratio wins. The sort is stable, so among equals the
 * provider's own order decides, and its first entry is its own primary.
 */
export function pickImage(candidates: readonly ImageCandidate[], shape: ArtworkShape): ImageCandidate | undefined {
  const target = TARGET[shape]
  return [...candidates].sort(
    (a, b) => Math.abs(a.aspectRatio - target) - Math.abs(b.aspectRatio - target)
  )[0]
}
