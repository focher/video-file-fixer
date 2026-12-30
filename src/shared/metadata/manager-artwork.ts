/**
 * Radarr's and Sonarr's half of artwork: what to ask them, and how to read it
 * back.
 *
 * The two library managers are the other kind of source entirely. A catalogue
 * is asked about a title and answers about whatever it holds under that name;
 * Radarr and Sonarr are asked about a record they already keep for the exact
 * release sitting in this person's library, and the picture they hand back is
 * the one they are already showing on their own screen. That is why this is
 * worth having beside Apple and themoviedb.org rather than instead of either.
 *
 * Written against each project's own OpenAPI document (`src/Radarr.Api.V3/
 * openapi.json`, `src/Sonarr.Api.V3/openapi.json`), as the naming providers
 * beside this one were: the `images` list on `MovieResource` and
 * `SeriesResource`, its `coverType` and `url` fields, the `X-Api-Key` header
 * and the `tmdbId`/`tvdbId` query parameters all come from there.
 *
 * One module for the two of them, the way `queue.ts` and `activity.ts` are
 * one module for the two of them: the call differs in a resource name and a
 * query parameter and in nothing else, and two files would be one file
 * written twice.
 *
 * **Nothing here throws.** No address, no key, a key the service rejected, a
 * service that is not running, a reply that is not JSON, an `images` list
 * that is not a list: every one of them is "no picture", because a picture is
 * never worth failing a repair over. That is the policy
 * `plex/artwork-providers.ts` states and this file is bound by it.
 */

import type { ArtworkProvider } from '../plex/artwork-source.js'
import { asArray, asNumber, asRecord, asText, type HttpReply, type HttpRequest } from '../providers/http.js'
import type { AppSettings, ArtworkShape } from '../types.js'
import type { ImageCandidate } from './artwork.js'
import { credentialFor } from './credentials.js'
import { radarr, sonarr } from './providers/index.js'
import { baseUrl, type MetadataMatch, type MetadataProvider } from './providers/types.js'

type Fetch = (request: HttpRequest) => Promise<HttpReply>

/** The two services that are a library of this person's own. */
export type LibraryManager = 'radarr' | 'sonarr'

/**
 * The naming provider for each, which is where **everything kind-shaped is
 * read from**.
 *
 * `radarr.kinds` is `['movie']` and `sonarr.kinds` is `['tv']`, and those are
 * the facts that keep a film from asking Sonarr. A hand-written `if (isFilm)`
 * here would be a second mechanism saying the same thing, free to drift from
 * the first the day either service grows a kind. `credentialFor` is read
 * through them for the same reason: which fields in Settings hold an address
 * and a key is already decided once.
 */
const PROVIDER: Record<LibraryManager, MetadataProvider> = { radarr, sonarr }

/** What each service calls the thing it keeps a record of. */
const RESOURCE: Record<LibraryManager, string> = { radarr: 'movie', sonarr: 'series' }

/**
 * The database each one indexes its library by, and the field that holds it.
 *
 * Radarr is built on themoviedb.org and Sonarr on TheTVDB, which is why a
 * match from one of the catalogues can be turned into a record here at all.
 */
const FOREIGN: Record<LibraryManager, { parameter: string; of: (match: MetadataMatch) => number | undefined }> = {
  radarr: { parameter: 'tmdbId', of: (match) => match.tmdbId },
  sonarr: { parameter: 'tvdbId', of: (match) => match.tvdbId }
}

/**
 * Which cover types answer which shape, and the ratio each one means.
 *
 * These two report a cover type and a URL and never a size, so a candidate is
 * ranked by what its cover type *is* — a poster is a tall poster, fanart is
 * wide key art — rather than by dimensions nobody sent. The two numbers are
 * the two `TARGET` holds in `artwork.ts`, so the wanted shape's own cover
 * type always wins and the other is only reached when the service has one
 * and not the other.
 *
 * Anything else either of them offers is left alone, for the reason the Apple
 * provider leaves `contentImage` and `contentLogo` alone: a banner is a wide
 * strip and a clear logo is a title treatment on transparency, neither is a
 * picture for a file, and offering them would let `pickImage` prefer one over
 * the portrait poster whenever the portrait one is missing.
 */
const COVERS: Record<ArtworkShape, readonly { type: string; aspectRatio: number }[]> = {
  poster: [
    { type: 'poster', aspectRatio: 2 / 3 },
    { type: 'fanart', aspectRatio: 16 / 9 }
  ],
  wide: [
    { type: 'fanart', aspectRatio: 16 / 9 },
    { type: 'poster', aspectRatio: 2 / 3 }
  ]
}

/**
 * One address, built on the address Settings holds and on no other.
 *
 * `url` is the copy on the person's own server — `/MediaCover/15/poster.jpg`,
 * relative to wherever they put it — and it is the one taken, never
 * `remoteUrl`. Either reason alone would decide it. This app fetches only
 * addresses written into the binary or typed into Settings (`net.rs`'s
 * `FIXED` and `ENDPOINT_KEYS`), and a `remoteUrl` is not reliably either —
 * Sonarr's point at TheTVDB's image host, which is in neither list — so a
 * request to one would be refused before it was made. And the local copy is
 * the picture this person is already looking at in Radarr.
 *
 * A service behind a reverse proxy reports an absolute URL instead, and that
 * is taken only when it is on the address Settings holds — the one place that
 * could otherwise put the person's API key in a request to somewhere they
 * never named.
 */
export function managerImageUrl(base: string, value: string | undefined): string | undefined {
  if (value === undefined || value === '') return undefined
  if (/^https?:\/\//i.test(value)) return value.startsWith(`${base}/`) ? value : undefined
  const path = value.startsWith('/') ? value : `/${value}`
  /*
   * A `urlBase` set inside Radarr is in both halves, and joining them plainly
   * would say it twice: Settings holds `http://nas/radarr` and the reply says
   * `/radarr/MediaCover/15/poster.jpg`. Where the reported path already
   * begins with the address's own path, the origin is what it is joined to.
   */
  const slash = base.indexOf('/', base.indexOf('://') + 3)
  if (slash === -1) return `${base}${path}`
  const prefix = base.slice(slash)
  return path.startsWith(`${prefix}/`) ? `${base.slice(0, slash)}${path}` : `${base}${path}`
}

/** Every record in a reply, whether it answered with one or with a list. */
function records(body: unknown): Record<string, unknown>[] {
  const one = asRecord(body)
  if (one) return [one]
  return asArray(body)
    .map(asRecord)
    .filter((entry): entry is Record<string, unknown> => entry !== undefined)
}

/**
 * Which call answers this match, or nothing at all.
 *
 * The service's own record when the match came from the service — `match.id`
 * is then the id it answers to and there is nothing to look up twice. Failing
 * that, the foreign id: both offer a query parameter for the database they
 * are built on, which is how a match made by a catalogue or by the other
 * manager still finds the record here.
 *
 * A match carrying neither is no request at all, which is how this degrades
 * rather than errors — the same way `imageRequests` yields no path for a
 * match TMDB cannot be asked about.
 */
export function managerRequest(service: LibraryManager, base: string, match: MetadataMatch): string | undefined {
  if (match.provider === service) {
    const own = Number(match.id)
    if (match.id !== '' && Number.isInteger(own) && own > 0) {
      return `${base}/api/v3/${RESOURCE[service]}/${own}`
    }
  }
  const foreign = FOREIGN[service].of(match)
  if (foreign == null) return undefined
  return `${base}/api/v3/${RESOURCE[service]}?${FOREIGN[service].parameter}=${encodeURIComponent(String(foreign))}`
}

/**
 * The record this match is about, out of whatever came back.
 *
 * The foreign id decides wherever the match carries one, which is nearly
 * always: a reply that is wider than it was asked for — a service that
 * ignored the query parameter and sent the library — must not have a poster
 * taken off whichever record happened to be first. A wrong picture written
 * into somebody's film is worse than no picture, and that is the rule every
 * rung of this ladder is built on.
 *
 * Without one, only a call for the service's own record counts, and only
 * when it answered with exactly the one it was asked for. That is the
 * narrow case of a match the service itself made and did not record a
 * database id against.
 */
function theOne(
  service: LibraryManager,
  match: MetadataMatch,
  found: readonly Record<string, unknown>[]
): Record<string, unknown> | undefined {
  const wanted = FOREIGN[service].of(match)
  if (wanted != null) return found.find((entry) => asNumber(entry[FOREIGN[service].parameter]) === wanted)
  return match.provider === service && found.length === 1 ? found[0] : undefined
}

/** What this record offers for this shape: its own cover type first, then the other. */
function candidates(base: string, images: readonly unknown[], shape: ArtworkShape): ImageCandidate[] {
  const offered: ImageCandidate[] = []
  for (const cover of COVERS[shape]) {
    for (const image of images) {
      const record = asRecord(image)
      if (!record) continue
      if (asText(record.coverType)?.toLowerCase() !== cover.type) continue
      const url = managerImageUrl(base, asText(record.url))
      if (!url) continue
      offered.push({ url, aspectRatio: cover.aspectRatio })
      break
    }
  }
  return offered
}

/**
 * Radarr, or Sonarr, as a place a picture comes from.
 *
 * Nothing is held between calls. Apple's provider caches its handshake and
 * what each title turned out to be, because it is an unauthenticated public
 * service with no published rate limit and a season of ten episodes would be
 * twenty requests to it. The argument does not carry over: this is one GET
 * for one record, to a server on this person's own network, that they are
 * already running for the sake of this library.
 */
export function managerImages(service: LibraryManager, settings: AppSettings, fetch: Fetch): ArtworkProvider {
  const provider = PROVIDER[service]

  /** The address and the key, or nothing when either is missing. */
  function reachable(): { base: string; apiKey: string } | undefined {
    const credential = credentialFor(provider, settings)
    const base = baseUrl(credential.url)
    if (!base || !credential.apiKey) return undefined
    return { base, apiKey: credential.apiKey }
  }

  return {
    id: service,
    name: provider.name,
    async ask(match, shape) {
      try {
        // A film never asks Sonarr and a series never asks Radarr, and this
        // is the line that says so — out of the provider's own `kinds`.
        if (!provider.kinds.includes(match.kind)) return []
        const reach = reachable()
        if (!reach) return []
        const url = managerRequest(service, reach.base, match)
        if (!url) return []
        const reply = await fetch({
          url,
          headers: { 'X-Api-Key': reach.apiKey, Accept: 'application/json' }
        })
        if (reply.status >= 400) return []
        let body: unknown
        try {
          body = JSON.parse(reply.text ?? '') as unknown
        } catch {
          return []
        }
        const record = theOne(service, match, records(body))
        if (!record) return []
        return candidates(reach.base, asArray(record.images), shape)
      } catch {
        return []
      }
    },
    async get(url) {
      try {
        const reach = reachable()
        if (!reach) return undefined
        /*
         * The key goes to the address Settings holds and nowhere else.
         *
         * Every URL that reaches here came from this provider's own `ask`,
         * which builds them on that address — so this refuses nothing today.
         * It is here because the one thing that must not happen is this
         * person's API key leaving for an address they never typed, and a
         * guarantee that rests on a caller behaving is not one.
         */
        if (!url.startsWith(`${reach.base}/`)) return undefined
        const reply = await fetch({ url, binary: true, headers: { 'X-Api-Key': reach.apiKey } })
        if (reply.status >= 400) return undefined
        return reply.bytes && reply.bytes.length > 0 ? reply.bytes : undefined
      } catch {
        return undefined
      }
    }
  }
}
