/**
 * Every metadata service, and what is known about each of them.
 *
 * Three, and they are not alternatives so much as answers to different
 * questions. TMDB is a database: it will tell anybody about any film, and it
 * has to be asked about a title guessed out of a file name. Radarr and Sonarr
 * are the thing that put the file where it is: they are only useful to
 * somebody who runs them, and to that person they are *right*, because they
 * are not guessing.
 *
 * The order of this list means nothing: the order services are asked in is the
 * user's, kept in `AppSettings.namingOrder`, and `preferred` and `askOrder`
 * follow it.
 *
 * The bar for adding a fourth is the one the subtitle list already sets: a
 * provider written against a guessed wire format is worse than no provider.
 * These three are written against TMDB's documentation and against Radarr's
 * and Sonarr's own OpenAPI documents, which are published in their
 * repositories.
 */

import { radarr, RADARR_ID } from './radarr.js'
import { sonarr, SONARR_ID } from './sonarr.js'
import { tmdb, TMDB_ID } from './tmdb.js'
import type { MetadataKind, MetadataProvider } from './types.js'

export const METADATA_PROVIDERS: readonly MetadataProvider[] = [radarr, sonarr, tmdb]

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

export { radarr, RADARR_ID, sonarr, SONARR_ID, tmdb, TMDB_ID }
export * from './types.js'
