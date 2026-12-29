/**
 * Every metadata service, and what is known about each of them.
 *
 * Four, and they are not alternatives so much as answers to different
 * questions. TMDB is a database: it will tell anybody about any film, and it
 * has to be asked about a title guessed out of a file name. TheTVDB is a
 * database too, and a television one — it is asked about a title the same
 * way, and what it is here for is the episode: the name, the air date and the
 * summary of one numbered instalment, which is where a guessed episode title
 * does worst and where nobody notices it is wrong until the file is in Plex.
 * It needs a key the user registers with them, and it is the one service here
 * that trades that key for a token. Radarr and Sonarr are the thing that put
 * the file where it is: they are only useful to somebody who runs them, and to
 * that person they are *right*, because they are not guessing.
 *
 * The order services are asked in is the user's, kept in
 * `AppSettings.namingOrder`, and `preferred` and `askOrder` follow it. The
 * order of *this* list is the registry order `placeInOrder` is handed when
 * somebody ticks a service on, and that is why TheTVDB sits before
 * themoviedb.org: a person holding the default `['tmdb']` who ticks TheTVDB
 * gets `['tvdb', 'tmdb']`, which is what adding a television database to a
 * list of services that name television means.
 *
 * The bar for adding a fifth is the one the subtitle list already sets: a
 * provider written against a guessed wire format is worse than no provider.
 * These four are written against TMDB's documentation, against TheTVDB's
 * published OpenAPI document (recorded in `docs/reference/thetvdb-v4-api.md`,
 * because the obvious URLs for it are dead ends), and against Radarr's and
 * Sonarr's own OpenAPI documents, which are published in their repositories.
 */

import { radarr, RADARR_ID } from './radarr.js'
import { sonarr, SONARR_ID } from './sonarr.js'
import { tmdb, TMDB_ID } from './tmdb.js'
import { tvdb, TVDB_ID } from './tvdb.js'
import type { MetadataKind, MetadataProvider } from './types.js'

export const METADATA_PROVIDERS: readonly MetadataProvider[] = [radarr, sonarr, tvdb, tmdb]

export function metadataProviderById(id: string): MetadataProvider | undefined {
  return METADATA_PROVIDERS.find((provider) => provider.id === id)
}

/**
 * The providers named in `enabled`, once each, in the order `enabled` gives.
 *
 * An id no provider answers to is skipped: a hand-edited or stale saved list
 * must not break or empty the ladder.
 */
function inListedOrder(enabled: readonly string[]): MetadataProvider[] {
  const seen = new Set<string>()
  const found: MetadataProvider[] = []
  for (const id of enabled) {
    if (seen.has(id)) continue
    seen.add(id)
    const provider = metadataProviderById(id)
    if (provider) found.push(provider)
  }
  return found
}

/**
 * Which providers could answer about this kind of thing, in the order they
 * were set.
 *
 * The order is the user's and nothing here has an opinion about it: it is
 * `enabled`, filtered to the providers that handle the kind.
 */
export function preferred(kind: MetadataKind, enabled: readonly string[]): MetadataProvider[] {
  return inListedOrder(enabled).filter((provider) => provider.kinds.includes(kind))
}

/**
 * Every provider worth asking about a file, whatever the name was read as, in
 * the order they were set.
 *
 * `guess` comes from the file name and is only a guess. Radarr and Sonarr
 * identify a file by where it is, and their queue and history lookups never
 * read the season or episode, so both are asked either way. A library search
 * that finds nothing is an ordinary answer and falls through to the next
 * lookup. The database is different: it can only be asked for a kind, so it is
 * asked only when the guessed kind is one it handles.
 *
 * This used to sort twice: first the providers that match by path ahead of the
 * database, whatever order was saved, then the provider matching the guessed
 * kind ahead of the other. Both are given up on purpose: a flat list cannot
 * encode an order that depends on the kind, and a tie-break kept here would be
 * a second opinion about order living in the registry, which is what making
 * the order a setting removes. The cost is that somebody running both Radarr
 * and Sonarr, whose file was guessed as the kind of the one listed second,
 * pays one wasted round trip ("no film at that path") before the right one is
 * asked.
 */
export function askOrder(guess: MetadataKind, enabled: readonly string[]): MetadataProvider[] {
  return inListedOrder(enabled).filter(
    (provider) => provider.matchesByPath || provider.kinds.includes(guess)
  )
}

export { radarr, RADARR_ID, sonarr, SONARR_ID, tmdb, TMDB_ID, tvdb, TVDB_ID }
export * from './types.js'
