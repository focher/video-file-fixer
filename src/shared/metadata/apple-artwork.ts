/**
 * tv.apple.com's half of artwork: what to ask it, and how to read it back.
 *
 * This library was tagged from Apple years ago, so Apple is what the files
 * already in it look like. A TMDB poster is right in the abstract and wrong
 * beside eleven files that were framed and sized by Apple, which is why the
 * default order puts this source ahead of TMDB. The order is a setting now;
 * the argument lives with the default in `defaults.ts`.
 *
 * Everything Apple-shaped is in here and nowhere else: the uts-api address,
 * the configuration handshake, the storefront, the names of the four images,
 * the `{w}x{h}.{f}` template. `plex/artwork-providers.ts` imports one function
 * and lists it; nothing in the ladder learns that Apple exists. Measured
 * against the live service on 27 December 2026:
 *
 *   configurations                → requiredParamsMap.Default — the query every
 *                                   later call carries, `utsk` included
 *   search?searchTerm=1917        → data.canvas.shelves[].items[]
 *   movies/umc.cmc.6obl95cblv…    → data.content.images
 *     posterArt 3840×2160 (1.778)   contentImageTall 1680×3636 (0.462)
 *     contentImage 4320×3240        contentLogo 3194×1296
 *
 * No key and no account. The handshake is the whole of the authentication,
 * and it is what Apple's own web player does.
 *
 * **Nothing here throws.** No network, an HTML error page where JSON was
 * promised, a key that is gone, a width of zero: every one of them is "no
 * picture", because a picture is never worth failing a repair over. That is
 * the policy `artwork-providers.ts` states and this file is bound by it.
 */

import type { ArtworkProvider } from '../plex/artwork-source.js'
import { asArray, asNumber, asRecord, asText, type HttpReply, type HttpRequest } from '../providers/http.js'
import type { ArtworkShape } from '../types.js'
import type { ImageCandidate } from './artwork.js'
import type { MetadataKind } from './providers/types.js'
import { bareTitle } from './titles.js'

type Fetch = (request: HttpRequest) => Promise<HttpReply>

/**
 * What one title lookup settled on, and whether it settled at all.
 *
 * `answered: true` with no `images` is Apple saying it has nothing for this
 * title, which is a fact about the title and keeps. `answered: false` is
 * Apple saying nothing, which is a fact about the afternoon and does not.
 */
type Lookup = { answered: true; images?: Record<string, unknown> } | { answered: false }

/**
 * One reply, under the same distinction.
 *
 * `answered: true` with no body is Apple answering 429 — a refusal, but a
 * deliberate one, and the only refusal worth remembering.
 */
type Reply = { answered: true; body?: unknown } | { answered: false }

const API = 'https://uts-api.itunes.apple.com/uts/v3'

/** `sf=143441` is the US storefront; `caller=js` is what the web player sends. */
const CONFIGURATION = `${API}/configurations?caller=js&v=82&sf=143441&locale=en-US`

/**
 * The box every picture is asked for inside.
 *
 * Apple fits the image in it and keeps the aspect ratio, so a 16:9 image comes
 * back 1600×900 rather than squared off. Big enough to look right on a 4K
 * client and small enough to sit in a file's header without a fight.
 */
const BOX = '1600x1600.jpg'

/**
 * Which of Apple's images answers which shape, and what answers when it does
 * not exist.
 *
 * `posterArt` is the 16:9 key art and `contentImageTall` is the portrait
 * poster, which is the pair the two settings mean. `contentImage` is 4:3 and
 * `contentLogo` is a title treatment on transparency — neither is artwork for
 * a film, and offering them would let `pickImage` prefer a 4:3 crop over the
 * portrait poster whenever the portrait one is missing.
 */
const WANTED: Record<ArtworkShape, readonly string[]> = {
  wide: ['posterArt', 'contentImageTall'],
  poster: ['contentImageTall', 'posterArt']
}

/**
 * The query string every call but the handshake carries.
 *
 * The whole object is echoed rather than the keys we recognise: Apple adds and
 * drops them — Subler's `utscf` is already gone — and a client that only
 * forwards what it knows about breaks the next time one appears.
 */
function requiredParams(body: unknown): string | undefined {
  const props = asRecord(asRecord(asRecord(body)?.data)?.applicationProps)
  const required = asRecord(asRecord(props?.requiredParamsMap)?.Default)
  if (!required) return undefined
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(required)) {
    const text = asText(value)
    if (text !== undefined) query.set(key, text)
  }
  const params = query.toString()
  return params === '' ? undefined : params
}

/** Every item across every shelf, in the order Apple listed them. */
function searchResults(body: unknown): Record<string, unknown>[] {
  const shelves = asArray(asRecord(asRecord(asRecord(body)?.data)?.canvas)?.shelves)
  const items: Record<string, unknown>[] = []
  for (const shelf of shelves) {
    for (const item of asArray(asRecord(shelf)?.items)) {
      const record = asRecord(item)
      if (record) items.push(record)
    }
  }
  return items
}

/** The calendar year of an epoch-millisecond release date. */
function releaseYear(value: unknown): string | undefined {
  const at = asNumber(value)
  if (at === undefined) return undefined
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? undefined : String(date.getUTCFullYear())
}

/**
 * Which result is this film or this series — or nothing at all.
 *
 * A search engine always answers, and the first answer is not evidence. Apple
 * holds no id this app ever stored, so the title is the whole of the proof,
 * and a result that does not carry it is not a match however near it looked:
 * searching `1917` offers `1917 - The Real Story`, `Dunkirk` and a ten-film
 * bundle, and writing any of their posters into someone's film is worse than
 * writing none. That is the rule the rest of the ladder is built on — the film
 * rung insists on a stem match and the episode rung on the show's name — and
 * it is the same rule here.
 *
 * Where several results do carry the title, a year decides between them: Apple
 * lists both Dunes. Without one, Apple's own ordering does, which puts its best
 * answer first.
 */
function chosenResult(
  results: readonly Record<string, unknown>[],
  title: string,
  kind: MetadataKind,
  year: string | undefined
): string | undefined {
  const wanted = bareTitle(title)
  if (wanted === '') return undefined
  // Apple's own words for the two things it lists, and the two resources
  // they are read from. A `MovieBundle` is neither.
  const type = kind === 'movie' ? 'Movie' : 'Show'
  const named = results.filter(
    (result) => asText(result.type) === type && bareTitle(asText(result.title) ?? '') === wanted
  )
  const inYear = year ? named.find((result) => releaseYear(result.releaseDate) === year) : undefined
  return asText((inYear ?? named[0])?.id)
}

/**
 * A fetchable URL for one of Apple's templates.
 *
 * The last path component is the size: `{w}x{h}.{f}`, `{w}x{h}tc.{f}` and
 * `{w}x{h}ta.{f}` all turn up, the trailing letters being a crop Apple picked
 * for that image. Replacing the component rather than filling the placeholders
 * drops the crop with it, which is what keeps every picture the same shape as
 * the dimensions beside it say it is.
 */
function sized(url: string): string | undefined {
  const cut = url.lastIndexOf('/')
  // A URL with no path at all is not one of Apple's; `https://host` would
  // otherwise have its host replaced by the size.
  if (cut < 'https://'.length) return undefined
  return `${url.slice(0, cut + 1)}${BOX}`
}

/** One image entry, or nothing when Apple's JSON is not what it claims. */
function candidate(image: unknown): ImageCandidate | undefined {
  const record = asRecord(image)
  if (!record) return undefined
  const url = asText(record.url)
  const width = asNumber(record.width)
  const height = asNumber(record.height)
  // A zero or a missing dimension would make the ratio NaN or Infinity, and
  // `pickImage` would sort it anywhere at all.
  if (url === undefined || width === undefined || height === undefined) return undefined
  if (width <= 0 || height <= 0) return undefined
  const fetchable = sized(url)
  return fetchable ? { url: fetchable, aspectRatio: width / height } : undefined
}

/** What this title offers for this shape: its own image first, then the other. */
function candidates(images: Record<string, unknown> | undefined, shape: ArtworkShape): ImageCandidate[] {
  if (!images) return []
  const found: ImageCandidate[] = []
  for (const name of WANTED[shape]) {
    const one = candidate(images[name])
    if (one) found.push(one)
  }
  return found
}

/**
 * tv.apple.com.
 *
 * No credential to read, so nothing to pass but the transport.
 *
 * Two things are held for the life of the provider, which is the life of one
 * finder — a season, or a bulk run. The handshake, because it is the same
 * answer every time; and what each title turned out to be, because a ten
 * episode season is ten files asking about one show. Without the second,
 * tagging that season would put twenty requests to an unauthenticated service
 * with no published rate limit, nineteen of them asking a question already
 * answered. The neighbour rung caches its folder scan for exactly this reason.
 *
 * Neither holds on to a failure. What Apple refused to answer this minute it
 * may answer the next, and a cache that cannot tell "there is no such film"
 * from "nobody picked up" turns one bad request into a season with no
 * artwork.
 */
export function appleImages(fetch: Fetch): ArtworkProvider {
  let handshake: Promise<Reply> | undefined

  /*
   * Apple has told us to stop, so we have stopped.
   *
   * Provider-wide and not per title, which is the only scope that answers
   * the case it exists for: a bulk run is two hundred *different* films, so
   * remembering a 429 against the title that drew it leaves two hundred
   * requests to be made, each one of them to a service that has already said
   * no. Once is enough to know.
   *
   * Set, never cleared. There is no backoff here and no timer, deliberately:
   * guessing at the shape of an undocumented limiter is how a client ends up
   * retrying on exactly the wrong schedule. The whole cost of being wrong is
   * that this run's files take their artwork from the next rung down, and a
   * picture is never worth failing anything over.
   */
  let toldToStop = false

  /*
   * What Apple turned out to hold for one title, keyed by everything that
   * decides it.
   *
   * The promise is cached, not the result, so eight episodes asked about at
   * once share one lookup rather than racing eight. Shape is deliberately not
   * in the key: the images map holds every shape at once, so a file wanting a
   * poster and a file wanting a wide image are one question.
   *
   * `answered: true` with no images is kept, the way the neighbour scan keeps
   * a folder it found nothing in: a show Apple has never heard of must not be
   * searched for once per episode. `answered: false` is not kept. A 500, a
   * dropped connection or an HTML error page is not Apple saying no, it is
   * Apple not saying anything, and an outage should cost one retry per file
   * rather than the artwork of a whole season.
   */
  const lookups = new Map<string, Promise<Lookup>>()

  /**
   * What Apple said, or nothing at all when it could not be got to say it.
   *
   * The distinction the caches turn on, so it is drawn here where the reply
   * is: a 5xx, a dropped connection and a body that is not JSON are all "no
   * answer", and a reply that parsed is an answer even when what it says is
   * no.
   *
   * 429 is the exception, and it is an answer. It is the one status that
   * explicitly means stop asking, so retrying it once per file would be the
   * worst available response — hammering hardest at the moment we have been
   * told to stop. It answers with no body, which costs this run its Apple
   * artwork and nothing else: a picture is never worth failing anything
   * over, which makes losing one the cheap side of this trade.
   */
  async function read(url: string): Promise<Reply> {
    const reply = await fetch({ url })
    if (reply.status === 429) {
      toldToStop = true
      return { answered: true }
    }
    if (reply.status >= 400) return { answered: false }
    try {
      return { answered: true, body: JSON.parse(reply.text ?? '') as unknown }
    } catch {
      return { answered: false }
    }
  }

  async function params(): Promise<string | undefined> {
    // What is cached is the reply and not the query built from it, so that
    // the one question the cache has to answer — did Apple answer? — is still
    // askable here. `requiredParams` is six string operations; running it per
    // file is cheaper than a second flag to carry the reason around.
    //
    // The `.catch` is what keeps a rejected promise out of the cache: without
    // it a transport that threw would sit here rejected for the life of the
    // provider, and every later file would inherit one bad second.
    const pending = (handshake ??= read(CONFIGURATION).catch(() => ({ answered: false }) as Reply))
    const answer = await pending
    // Cleared only when Apple never answered. A 429 *is* an answer, and it is
    // kept, which is what turns a rate limit into "no Apple this run" rather
    // than one more request per file.
    if (!answer.answered) handshake = undefined
    return answer.answered ? requiredParams(answer.body) : undefined
  }

  /** Search for a title, then read its images. One round trip pair, once. */
  async function lookUp(
    query: string,
    title: string,
    kind: MetadataKind,
    year: string | undefined
  ): Promise<Lookup> {
    const found = await read(`${API}/search?${query}&searchTerm=${encodeURIComponent(title)}`)
    if (!found.answered) return { answered: false }
    // A 429 answers with no body, so there are no results and no such title:
    // the empty answer is kept, which is the whole point of treating it as
    // an answer.
    const id = chosenResult(searchResults(found.body), title, kind, year)
    // Apple answered and holds no such title. That is an answer, and it keeps.
    if (id === undefined) return { answered: true }
    const resource = kind === 'movie' ? 'movies' : 'shows'
    const details = await read(`${API}/${resource}/${encodeURIComponent(id)}?${query}`)
    if (!details.answered) return { answered: false }
    return { answered: true, images: asRecord(asRecord(asRecord(asRecord(details.body)?.data)?.content)?.images) }
  }

  return {
    id: 'apple',
    name: 'tv.apple.com',
    async ask(match, shape) {
      try {
        if (toldToStop) return []
        const query = await params()
        if (query === undefined) return []
        // For an episode this is the series' title, which is what Apple has a
        // page and artwork for; the episode's own is `episodeTitle`.
        const title = asText(match.title)
        if (title === undefined) return []

        // Kind and year are in the key as well as the title: a film and a
        // series of the same name are two answers, and so are two series of
        // the same name from different years. A tv match carries a year —
        // Sonarr sets it, TMDB passes it through.
        const key = `${match.kind}\u0000${bareTitle(title)}\u0000${match.year ?? ''}`
        let lookup = lookups.get(key)
        if (!lookup) {
          lookup = lookUp(query, title, match.kind, match.year).catch(() => ({ answered: false }) as Lookup)
          lookups.set(key, lookup)
        }
        const settled = await lookup
        // A trip that never reached Apple is not an answer to keep.
        if (!settled.answered) lookups.delete(key)
        return candidates(settled.answered ? settled.images : undefined, shape)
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
