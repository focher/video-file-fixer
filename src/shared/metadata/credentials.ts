/**
 * Whether a source has what it needs to be asked.
 *
 * One question, asked the same way by the engine (`askable`) and by both
 * lists in Settings, so a row that says "not set up" and a lookup that skips
 * it can never disagree. Covers the naming services and the artwork sources:
 * `neighbours` and `apple` need nothing; `tmdb` needs a key or token, whether
 * it is naming a file or fetching its picture.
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
    default:
      return {}
  }
}

export function isSetUp(id: string, settings: AppSettings): boolean {
  // Artwork sources say what they need themselves, so a fourth cannot be
  // forgotten here: the registry is keyed by the id union.
  if (Object.hasOwn(ARTWORK_SOURCES, id)) {
    const needs = ARTWORK_SOURCES[id as ArtworkSourceId].needs
    return needs === 'nothing' || settings.tmdbCredential.trim() !== ''
  }
  const provider = metadataProviderById(id)
  if (!provider) return false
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
