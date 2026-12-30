/**
 * The services the artwork ladder can ask.
 *
 * This is the one place that knows a database exists. `artwork-source.ts`
 * walks the ladder and knows only `ArtworkProvider`; everything about who is
 * on the other end — the address, the credential, the JSON, the image host —
 * is here, or in the module this one imports it from. Adding a service is a
 * provider beside `tmdbImages` and one more entry in `artworkProviders`, with
 * nothing to change in the ladder and nothing to change at either call site —
 * **except its id**, which is not a free string. It has to be added to
 * `ArtworkSourceId` and described in `ARTWORK_SOURCES`, both in
 * `artwork-order.ts`, and the compiler will say so. That is not bureaucracy:
 * the ladder asks `isSetUp` whether a rung can be used before spending a
 * lookup on it, and an unregistered id answers "no", so a source added here
 * alone would be listed, switched on, and never once asked.
 *
 * Nothing in this file throws. No credential, a key the service rejected, a
 * service that is down, bytes that arrived empty: every one of them is "no
 * picture", because a picture is never worth failing a repair over. That
 * policy is written once, here, so the two halves of the app that ask for a
 * picture cannot answer it differently.
 */

import { appleImages } from '../metadata/apple-artwork.js'
import { managerImages } from '../metadata/manager-artwork.js'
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
    id: 'tmdb',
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
 * Every service the ladder knows how to ask, unfiltered.
 *
 * Which of them are consulted, and in what order, is not decided here: the
 * walk in `artwork-source.ts` reads `settings.artworkOrder` and finds each
 * service by its `id`. A service listed here but absent from that order is
 * never asked. The argument for Apple ahead of TMDB — this library was tagged
 * from Apple, so its framing and sizes match the files already in it — now
 * lives with the default order in `defaults.ts`.
 *
 * Both halves of the app — the Arrivals conveyor and the Library workbench —
 * build their finder from this, so the set of services is one decision in
 * one place rather than two that can drift.
 *
 * Radarr and Sonarr are registered here unconditionally, like the other two.
 * Being registered is not being asked: a source is asked when the person has
 * put it in `settings.artworkOrder` and `isSetUp` says it has what it needs,
 * and neither of those is decided here. Neither of them is in the default
 * order — see the note on `ARTWORK_SOURCE_ORDER` for why that is the shape
 * "off unless configured" takes — so this costs somebody who runs neither of
 * them two objects and not one request.
 */
export function artworkProviders(settings: AppSettings, fetch: Fetch): readonly ArtworkProvider[] {
  return [
    appleImages(fetch),
    managerImages('radarr', settings, fetch),
    managerImages('sonarr', settings, fetch),
    tmdbImages(settings, fetch)
  ]
}
