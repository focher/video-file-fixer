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
 * It is a `Record` keyed by the id union rather than an array, so another
 * source is a type error until it has been given a name and a hint — the same
 * discipline `PLAN_FIELDS` uses in `runner.ts`.
 *
 * Three of these ids are also metadata provider ids: `tmdb`, `radarr` and
 * `sonarr` each name a file *and* offer a picture, under one id in two
 * lists. `isSetUp` is where the two meet, and it answers for those three out
 * of the provider registry rather than out of this one — see the comment
 * there, and `needs` below.
 */

/**
 * What a source has to be given before it is worth asking.
 *
 * Deliberately the same three words as `MetadataProvider.needs`, because
 * three of these five sources are also naming services and a source that
 * needed "a key" in one list and "an address and a key" in the other would be
 * two answers about one service. `tests/artwork-providers.test.ts` pins the
 * two registries to the same answer for every id they share.
 *
 * It decides two things and no more: the sentence Settings shows a row that
 * is switched on but unfinished, and — for a source no naming provider
 * answers to — `isSetUp`.
 */
export type ArtworkSourceNeeds = 'nothing' | 'api-key' | 'url-and-api-key'

export type ArtworkSourceId = 'neighbours' | 'apple' | 'tmdb' | 'radarr' | 'sonarr'

export const ARTWORK_SOURCES: Record<
  ArtworkSourceId,
  { name: string; hint: string; needs: ArtworkSourceNeeds }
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
  radarr: {
    /*
     * What it is good for first, then what it costs — the same shape as the
     * two below, and for the reason spelt out under `tmdb`.
     *
     * "already holds" is the literal thing: `managerImages` reads the
     * `images` list off the film's own record and fetches the copy on the
     * user's own server, never `remoteUrl`. "Films only" is
     * `radarr.kinds`, which is `['movie']` and is what the provider asks
     * before it builds a request.
     */
    name: 'Radarr',
    hint: 'The picture Radarr already holds for a film in your own library, fetched from Radarr itself. Films only. Needs its address and key.',
    needs: 'url-and-api-key'
  },
  sonarr: {
    /*
     * "Every episode gets the series’ own" is not a hedge: `managerImages`
     * asks for the series record and reads the series' `images`. Sonarr
     * holds a screenshot against each episode and this does not ask for
     * one — a frame grab is not artwork for a file.
     */
    name: 'Sonarr',
    hint: 'The picture Sonarr already holds for a series in your own library, fetched from Sonarr itself. Every episode gets the series’ own. Needs its address and key.',
    needs: 'url-and-api-key'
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
    needs: 'api-key'
  }
}

/**
 * The registry order: what `placeInOrder` is handed when a source is ticked
 * on, so it lands where the shipped ladder would have put it.
 *
 * Not the same list as `defaults.ts`'s `artworkOrder`, and deliberately so.
 * That one is what a fresh install starts with; this one is only where a
 * source lands the moment somebody ticks it. Radarr and Sonarr are in this
 * one and not in that one, which is what "off unless configured" means for a
 * machine that already has settings as well as for a new one: neither is ever
 * asked until it has been ticked, and ticking it is the one thing nothing but
 * the person can do.
 *
 * They sit after Apple and before themoviedb.org. After Apple because this
 * library was tagged from Apple and the argument for that rung is unchanged;
 * before the database because a library manager holds the picture for the
 * exact release this person owns, on their own network, and a rung below
 * TMDB would hardly ever be reached — TMDB nearly always has something.
 */
export const ARTWORK_SOURCE_ORDER: readonly ArtworkSourceId[] = [
  'neighbours',
  'apple',
  'radarr',
  'sonarr',
  'tmdb'
]
