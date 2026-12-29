/**
 * The places a picture can come from, described once.
 *
 * The ladder in `artwork-source.ts` walks `settings.artworkOrder`, and
 * Settings draws the same list as a set of switches with an order. Both read
 * it from here, so neither owns it and neither has to import a provider to
 * know a source exists. Nothing in this file imports one.
 *
 * Ids are stored in people's settings and are never renamed once shipped.
 *
 * It is a `Record` keyed by the id union rather than an array, so a fourth
 * source is a type error until it has been given a name and a hint — the same
 * discipline `PLAN_FIELDS` uses in `runner.ts`.
 */

export type ArtworkSourceId = 'neighbours' | 'apple' | 'tmdb'

export const ARTWORK_SOURCES: Record<
  ArtworkSourceId,
  { name: string; hint: string; needs: 'nothing' | 'tmdb-credential' }
> = {
  neighbours: {
    name: 'Files next door',
    hint: 'The picture another file in the same folder already carries.',
    needs: 'nothing'
  },
  apple: {
    name: 'Apple TV',
    hint: 'Apple’s catalogue. Needs no key.',
    needs: 'nothing'
  },
  tmdb: {
    name: 'themoviedb.org',
    /*
     * What it is good for first, as every hint here does — then the key,
     * because this hint is the only copy a person can read *before*
     * ticking it. The "Switched on, but not set up" notice renders in the
     * asked rows and nowhere else, so a row sitting under Not asked that
     * said nothing about a key would be found out one tick too late.
     */
    hint: 'A poster or a backdrop for almost anything, including what Apple has never heard of. Needs a key.',
    needs: 'tmdb-credential'
  }
}

/**
 * The registry order: what `placeInOrder` is handed when a source is ticked
 * on, so it lands where the shipped ladder would have put it.
 */
export const ARTWORK_SOURCE_ORDER: readonly ArtworkSourceId[] = ['neighbours', 'apple', 'tmdb']
