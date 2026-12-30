/**
 * Whether a source has what it needs to be asked.
 *
 * One question, asked the same way by the engine (`askable`) and by both
 * lists in Settings, so a row that says "not set up" and a lookup that skips
 * it can never disagree. Covers the naming services and the artwork sources:
 * `neighbours` and `apple` need nothing; `tmdb` needs a key or token and
 * Radarr and Sonarr need an address and a key, each of those three whether it
 * is naming a file or fetching its picture.
 */

import type { AppSettings } from '../types.js'
import { ARTWORK_SOURCES, type ArtworkSourceId } from '../plex/artwork-order.js'
import { metadataProviderById } from './providers/index.js'
import type { MetadataProvider, ServiceCredential } from './providers/types.js'

/**
 * Whatever each service needs to be reached.
 *
 * TMDB's key and token are kept in one field and read apart by
 * `readCredential`, which is why this hands the whole string over rather than
 * trying to tell them apart here.
 */
export function credentialFor(provider: MetadataProvider, settings: AppSettings): ServiceCredential {
  switch (provider.id) {
    case 'radarr':
      return { url: settings.radarrUrl.trim() || undefined, apiKey: settings.radarrApiKey.trim() || undefined }
    case 'sonarr':
      return { url: settings.sonarrUrl.trim() || undefined, apiKey: settings.sonarrApiKey.trim() || undefined }
    case 'tmdb':
      return { apiKey: settings.tmdbCredential.trim() || undefined }
    case 'tvdb':
      /*
       * The PIN travels as `password`, which is what it is.
       *
       * `ProviderCredential` has no field for a second secret beside a key,
       * and inventing one for the single service that has a PIN would put a
       * `pin` on every credential in both folders. A subscriber PIN is a
       * password: it is the other half of what signs that account in, and
       * only the sign-in ever reads it.
       */
      return {
        apiKey: settings.tvdbApiKey.trim() || undefined,
        password: settings.tvdbPin.trim() || undefined
      }
    default:
      return {}
  }
}

export function isSetUp(id: string, settings: AppSettings): boolean {
  /*
   * The naming registry first, and that order is load-bearing.
   *
   * The two namespaces overlap. `tmdb`, `radarr` and `sonarr` are each a
   * service that names a file *and* a place a picture comes from, under one
   * id in two lists, and what they need is the same thing in both: a key for
   * the database, an address and a key for the two library managers. One of
   * the registries has to answer for them, and it is this one, because it is
   * the one that knows which fields in Settings hold the credential —
   * `ARTWORK_SOURCES` deliberately imports no provider and has no idea.
   *
   * The arms used to be the other way round, and `tmdb` survived it only by
   * coincidence: the artwork arm asked whether `tmdbCredential` was set,
   * which is exactly what `credentialFor` reads for the TMDB provider. That
   * coincidence stops at a service that needs an address. Left as it was,
   * adding `radarr` to `ARTWORK_SOURCES` would have made this answer "is the
   * TMDB key set?" to the two callers that ask about a *naming* service by
   * id — `askable` in `service.ts:90`, which decides what a lookup asks, and
   * the "Switched on, but not set up" notice on the naming rows in
   * `SettingsPanel.tsx`. A person with a TMDB key and no Radarr address
   * would have had Radarr kept in the list every lookup walks, to refuse
   * once per file for nothing — which is the one thing `askable` exists to
   * prevent. One with Radarr set up and no TMDB key would have had it
   * dropped from that list without a word.
   */
  const provider = metadataProviderById(id)
  if (provider) {
    const credential = credentialFor(provider, settings)
    switch (provider.needs) {
      case 'url-and-api-key':
        return Boolean(credential.url && credential.apiKey)
      case 'api-key':
        return Boolean(credential.apiKey)
      default:
        return true
    }
  }
  /*
   * A source that only ever gives pictures: the folder scan and Apple. There
   * is no field in Settings for either, so there is no credential to read and
   * the registry's own `needs` is the whole answer — which also means a
   * picture-only source that asked for a key would read as never set up.
   * `tests/artwork-providers.test.ts` pins the premise instead of this
   * comment asserting it: every artwork source that needs one is also a
   * naming provider, and so is answered above.
   */
  if (Object.hasOwn(ARTWORK_SOURCES, id)) return ARTWORK_SOURCES[id as ArtworkSourceId].needs === 'nothing'
  return false
}
