/**
 * The services the artwork ladder asks, and the order it asks them in.
 *
 * This is the one place that knows a database exists. `artwork-source.ts`
 * walks the ladder and knows only `ArtworkProvider`; everything about who is
 * on the other end — the address, the credential, the JSON, the image host —
 * is here. Adding Apple is a provider beside `tmdbImages` and one more entry
 * in `artworkProviders`, with nothing to change in the ladder and nothing to
 * change at either call site.
 *
 * Nothing in this file throws. No credential, a key the service rejected, a
 * service that is down, bytes that arrived empty: every one of them is "no
 * picture", because a picture is never worth failing a repair over. That
 * policy is written once, here, so the two halves of the app that ask for a
 * picture cannot answer it differently.
 */

import { appleImages } from '../metadata/apple-artwork.js'
import { imageRequests, parseImages } from '../metadata/tmdb-artwork.js'
import type { HttpReply, HttpRequest } from '../providers/http.js'
import { authHeader, readCredential, tmdbUrl } from '../tmdb.js'
import type { AppSettings } from '../types.js'
import type { ArtworkProvider } from './artwork-source.js'

type Fetch = (request: HttpRequest) => Promise<HttpReply>

/**
 * themoviedb.org.
 *
 * The address comes from `tmdbUrl`, so the one decision about where a key
 * goes and where a token goes is made in the one place that already makes
 * it. Working out which call answers a match is `imageRequests`' job and
 * happens in here, behind the seam: a match TMDB cannot be asked about — a
 * Sonarr one carrying only a TVDB id — yields no path and so no candidates,
 * which is how it degrades rather than errors.
 */
export function tmdbImages(settings: AppSettings, fetch: Fetch): ArtworkProvider {
  return {
    name: 'themoviedb.org',
    async ask(match, shape) {
      try {
        const [path] = imageRequests(match, shape)
        if (!path) return []
        const credential = readCredential(settings.tmdbCredential)
        if (!credential) return []
        const header = authHeader(credential)
        const reply = await fetch({
          url: tmdbUrl(path, credential),
          headers: header ? { Authorization: header } : undefined
        })
        if (reply.status >= 400) return []
        return parseImages(reply.text ?? '', shape)
      } catch {
        return []
      }
    },
    async get(url) {
      try {
        const reply = await fetch({ url, binary: true })
        if (reply.status >= 400) return undefined
        return reply.bytes && reply.bytes.length > 0 ? reply.bytes : undefined
      } catch {
        return undefined
      }
    }
  }
}

/**
 * Every service to ask, in the order to ask them.
 *
 * Apple first. This library was tagged from Apple years ago, so Apple's
 * framing and Apple's sizes are what the files already in it look like; a
 * TMDB poster is right in the abstract and wrong beside the eleven files it
 * has to sit with. TMDB stays behind it, for everything Apple has never
 * heard of and for the days Apple is not answering.
 *
 * Both halves of the app — the Arrivals conveyor and the Library workbench —
 * build their finder from this, so which services are consulted and in what
 * order is one decision in one place rather than two that can drift.
 */
export function artworkProviders(settings: AppSettings, fetch: Fetch): readonly ArtworkProvider[] {
  return [appleImages(fetch), tmdbImages(settings, fetch)]
}
