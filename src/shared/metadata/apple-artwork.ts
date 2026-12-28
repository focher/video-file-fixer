/**
 * tv.apple.com's half of artwork: what to ask it, and how to read it back.
 *
 * This library was tagged from Apple years ago, so Apple is what the files
 * already in it look like. A TMDB poster is right in the abstract and wrong
 * beside eleven files that were framed and sized by Apple, which is why this
 * source is asked first and TMDB is kept behind it.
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

type Fetch = (request: HttpRequest) => Promise<HttpReply>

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
 * A title reduced to what two spellings of it have in common.
 *
 * Case, apostrophes, dots and spacing differ freely between what a database
 * holds and what Apple prints — "Marvel's Daredevil" against
 * "Marvels.Daredevil" — and none of that means a different programme. What is
 * left is compared whole, never as a prefix, so `1917 - The Real Story` can
 * never answer for `1917`.
 *
 * Accents are *folded* and not dropped. `artwork-source.ts`'s `sameShow` does
 * the same job by keeping `[a-z0-9]`, which deletes an accented letter rather
 * than reducing it: `Amélie` becomes `amlie` and can then never match a file
 * tagged `Amelie`, which is the one spelling difference most likely to turn
 * up. Worse, it empties any title written in a non-Latin script — this
 * library holds `Со мною вот что происходит (1981)` — turning "no confident
 * match" into "nothing to compare". So the decomposition is split off with
 * NFKD and the combining marks removed, and what survives is every letter and
 * digit in any script rather than the twenty-six.
 *
 * A ligature (`Æ`) and a stroked letter (`đ`) do not decompose and so still
 * fail to match their unaccented spelling. That fails the safe way: no
 * candidates, and TMDB answers instead.
 */
function bare(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '')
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
  const wanted = bare(title)
  if (wanted === '') return undefined
  // Apple's own words for the two things it lists, and the two resources
  // they are read from. A `MovieBundle` is neither.
  const type = kind === 'movie' ? 'Movie' : 'Show'
  const named = results.filter(
    (result) => asText(result.type) === type && bare(asText(result.title) ?? '') === wanted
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
 */
export function appleImages(fetch: Fetch): ArtworkProvider {
  let handshake: Promise<string | undefined> | undefined

  /*
   * What Apple holds for one title, keyed by everything that decides it.
   *
   * The promise is cached, not the result, so eight episodes asked about at
   * once share one lookup rather than racing eight. Shape is deliberately not
   * in the key: the images map holds every shape at once, so a file wanting a
   * poster and a file wanting a wide image are one question.
   *
   * An empty answer is cached too, the way the neighbour scan caches a folder
   * with nothing in it: a show Apple has never heard of must not be searched
   * for once per episode. The cost is that a lookup lost to a passing 500 is
   * lost for the rest of the run, which is the right way round — the whole
   * point of this cache is to be gentle with a service nobody is paying for.
   */
  const lookups = new Map<string, Promise<Record<string, unknown> | undefined>>()

  /** The JSON behind a URL, or nothing. Never throws for a reply it dislikes. */
  async function read(url: string): Promise<unknown> {
    const reply = await fetch({ url })
    if (reply.status >= 400) return undefined
    try {
      return JSON.parse(reply.text ?? '') as unknown
    } catch {
      return undefined
    }
  }

  async function params(): Promise<string | undefined> {
    // `.catch` and not `.then`'s second argument: that one handles a rejected
    // `read` and lets anything `requiredParams` itself threw straight through,
    // which would leave a rejected promise cached here for good. Nothing in
    // `requiredParams` throws today; this file's one promise is that nothing
    // ever will, and a trap this cheap to close is not worth leaving open.
    const pending = (handshake ??= read(CONFIGURATION).then(requiredParams).catch(() => undefined))
    const found = await pending
    if (found === undefined) handshake = undefined
    return found
  }

  /** Search for a title, then read its images. One round trip pair, once. */
  async function images(
    query: string,
    title: string,
    kind: MetadataKind,
    year: string | undefined
  ): Promise<Record<string, unknown> | undefined> {
    const found = await read(`${API}/search?${query}&searchTerm=${encodeURIComponent(title)}`)
    const id = chosenResult(searchResults(found), title, kind, year)
    if (id === undefined) return undefined
    const resource = kind === 'movie' ? 'movies' : 'shows'
    const details = await read(`${API}/${resource}/${encodeURIComponent(id)}?${query}`)
    return asRecord(asRecord(asRecord(asRecord(details)?.data)?.content)?.images)
  }

  return {
    name: 'tv.apple.com',
    async ask(match, shape) {
      try {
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
        const key = `${match.kind}\u0000${bare(title)}\u0000${match.year ?? ''}`
        let lookup = lookups.get(key)
        if (!lookup) {
          lookup = images(query, title, match.kind, match.year).catch(() => undefined)
          lookups.set(key, lookup)
        }
        return candidates(await lookup, shape)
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
