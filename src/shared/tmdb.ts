/**
 * Looking a film up on The Movie Database.
 *
 * All of it except the request itself: building the addresses, reading what
 * comes back, and guessing what to search for from a file name. The request is
 * made in Rust, because the page is allowed to talk to this app and nothing
 * else — so everything here is pure, and everything here is tested.
 *
 * The key belongs to whoever is running the app. TMDB gives one away for the
 * asking and asks that it not be shared, which rules out shipping one in a
 * binary that anybody can open.
 *
 * What a result *writes* is no longer here. A file has a title, a date, a
 * description and a genre whichever service answered, so that lives in
 * `metadata/tags.ts` and the two functions at the end of this file hand
 * TMDB's own shapes to it.
 */

import { tagsFor } from './metadata/tags.js'

/** What a search turned up, or what a details call filled in. */
export interface TmdbMatch {
  id: number
  kind: TmdbKind
  title: string
  /** Four digits, when the database knows. */
  year?: string
  /** The full release date, from a details call. */
  date?: string
  overview: string
  genres?: string[]

  /*
   * The rest of what a details call knows, which is most of what makes a
   * tagged file worth having. Named and shaped the way Subler names and
   * shapes them, because that is the vocabulary every Apple player reads.
   */
  cast?: string[]
  directors?: string[]
  producers?: string[]
  screenwriters?: string[]
  composers?: string[]
  studios?: string[]
  /** As the database writes it — `PG-13`, `TV-MA` — not as a file stores it. */
  certification?: string
  /** A series' network, which an episode is tagged with. */
  network?: string
}

export type TmdbKind = 'movie' | 'tv'

const BASE = 'https://api.themoviedb.org/3/'

/* ------------------------------------------------------------------ *
 * Which of the two things TMDB gives you
 * ------------------------------------------------------------------ */

/**
 * TMDB hands out two credentials and does not make it obvious that either
 * will do.
 *
 * The **API Key** is 32 hex characters and goes in the query string. The
 * **API Read Access Token** is a JWT and goes in an Authorization header.
 * Both work against the same endpoints, so rather than asking somebody to
 * know which one they copied, the shape is read off it.
 */
export type TmdbCredential = { kind: 'key'; value: string } | { kind: 'token'; value: string }

/** A JWT: three dot-separated parts, and the first always begins `ey`. */
const JWT = /^ey[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

/**
 * Nothing, or whichever of the two was pasted in.
 *
 * Anything that is not plainly a token is treated as a key, which is the
 * forgiving way round: a key is what most people have, and a wrong guess
 * produces TMDB's own "invalid API key" rather than silence.
 */
export function readCredential(raw: string): TmdbCredential | undefined {
  const value = raw.trim()
  if (value === '') return undefined
  return JWT.test(value) ? { kind: 'token', value } : { kind: 'key', value }
}

/** What to send in the Authorization header, for the credential that needs one. */
export function authHeader(credential: TmdbCredential): string | undefined {
  return credential.kind === 'token' ? `Bearer ${credential.value}` : undefined
}

/** TMDB calls a film's name `title` and a series' name `name`. */
const NAME_KEY: Record<TmdbKind, string> = { movie: 'title', tv: 'name' }
const DATE_KEY: Record<TmdbKind, string> = { movie: 'release_date', tv: 'first_air_date' }

/**
 * One TMDB v3 address, with the credential put where that credential goes.
 *
 * Exported for the one caller that has a path of its own — the artwork
 * ladder, whose request paths are worked out from a match rather than from a
 * question. Everything else here goes through the builders below. It is a
 * single function because the choice it makes is not a caller's to repeat: a
 * key travels in the query string, a token travels in a header, and anything
 * that rebuilt that fork for itself would be a second place for a token to
 * leak into a log.
 */
export function tmdbUrl(path: string, credential: TmdbCredential, params: Record<string, string> = {}): string {
  // A token travels in a header instead, so it never goes near the query
  // string — nothing that logs a URL gets to keep it.
  const query = new URLSearchParams(credential.kind === 'key' ? { api_key: credential.value, ...params } : params)
  const tail = query.toString()
  return tail === '' ? `${BASE}${path}` : `${BASE}${path}?${tail}`
}

export function searchUrl(credential: TmdbCredential, kind: TmdbKind, query: string, year?: string): string {
  const params: Record<string, string> = { query, include_adult: 'false' }
  // The year narrows a search hard, so it is only sent when it looks like one:
  // a wrong year finds nothing at all, which reads as "no such film".
  if (year && /^\d{4}$/.test(year)) params[kind === 'movie' ? 'year' : 'first_air_date_year'] = year
  return tmdbUrl(`search/${kind}`, credential, params)
}

/**
 * One title in full, with everything a tag needs in the same reply.
 *
 * `append_to_response` is the whole reason this is one call rather than
 * three: credits and certificates are separate resources, and asking for
 * them separately would be three round trips per file across a bulk lookup.
 *
 * A film's certificate lives in `release_dates`, a series' in
 * `content_ratings`; they are different resources with different names for
 * the same fact, which is why the kind decides what is asked for.
 */
export function detailsUrl(credential: TmdbCredential, kind: TmdbKind, id: number): string {
  const append = kind === 'movie' ? 'credits,release_dates' : 'credits,content_ratings,external_ids'
  return tmdbUrl(`${kind}/${id}`, credential, { append_to_response: append })
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function yearOf(date: string): string | undefined {
  const match = /^(\d{4})/.exec(date)
  return match?.[1]
}

function matchFrom(entry: Record<string, unknown>, kind: TmdbKind): TmdbMatch | undefined {
  const id = entry.id
  if (typeof id !== 'number') return undefined
  const title = asString(entry[NAME_KEY[kind]])
  if (title === '') return undefined
  const date = asString(entry[DATE_KEY[kind]])
  return {
    id,
    kind,
    title,
    date: date === '' ? undefined : date,
    year: yearOf(date),
    overview: asString(entry.overview)
  }
}

/**
 * The results, best first.
 *
 * TMDB already orders them by its own popularity score, which is a better
 * guess than anything that could be worked out here, so the order is kept.
 * Anything without an id or a name is dropped rather than shown as a blank
 * row somebody might pick.
 */
export function parseSearch(body: string, kind: TmdbKind): TmdbMatch[] {
  const parsed: unknown = JSON.parse(body)
  if (typeof parsed !== 'object' || parsed === null) return []
  const results = (parsed as { results?: unknown }).results
  if (!Array.isArray(results)) return []

  const matches: TmdbMatch[] = []
  for (const entry of results) {
    if (typeof entry !== 'object' || entry === null) continue
    const match = matchFrom(entry as Record<string, unknown>, kind)
    if (match) matches.push(match)
  }
  return matches
}


/* ------------------------------------------------------------------ *
 * The credits
 * ------------------------------------------------------------------ */

function records(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return []
  return value.filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null)
}

/** The `name` of every entry, in the order the database gave them. */
function names(value: unknown): string[] {
  const found: string[] = []
  for (const entry of records(value)) {
    const name = asString(entry.name).trim()
    if (name !== '' && !found.includes(name)) found.push(name)
  }
  return found
}

/**
 * The people on a crew who did one job, in the order billed.
 *
 * Matched on the job where there is one and on the department otherwise,
 * which is how Subler reads the same list: "Director" is a job, and
 * "Writing" is a department holding Screenplay, Story, Writer and three more
 * that all mean the same thing to a tag.
 */
function crew(value: unknown, by: { job?: string; department?: string }): string[] {
  const found: string[] = []
  for (const entry of records(value)) {
    if (by.job !== undefined && asString(entry.job) !== by.job) continue
    if (by.department !== undefined && asString(entry.department) !== by.department) continue
    const name = asString(entry.name).trim()
    if (name !== '' && !found.includes(name)) found.push(name)
  }
  return found
}

/** Everything the credits say, as a match carries it. */
function creditsFrom(value: unknown): Partial<TmdbMatch> {
  const credits = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined
  if (!credits) return {}
  // Guest stars after the regulars, which is the order they are billed in and
  // the order Subler writes them.
  const cast = [...names(credits.cast), ...names(credits.guest_stars)]
  return {
    cast: cast.length > 0 ? cast : undefined,
    directors: present(crew(credits.crew, { job: 'Director' })),
    producers: present(crew(credits.crew, { job: 'Producer' })),
    screenwriters: present(crew(credits.crew, { department: 'Writing' })),
    composers: present(crew(credits.crew, { job: 'Original Music Composer' }))
  }
}

function present(list: string[]): string[] | undefined {
  return list.length > 0 ? list : undefined
}

/**
 * The American certificate, out of whichever resource holds it.
 *
 * A film's is in `release_dates`, one entry per country, each holding several
 * releases — theatrical, digital, physical — of which any may carry the
 * rating and several may carry an empty string. A series' is in
 * `content_ratings`, one per country, and is simply the rating.
 */
function certificationFrom(entry: Record<string, unknown>, kind: TmdbKind): string | undefined {
  const holder = kind === 'movie' ? entry.release_dates : entry.content_ratings
  if (typeof holder !== 'object' || holder === null) return undefined
  for (const country of records((holder as { results?: unknown }).results)) {
    if (asString(country.iso_3166_1) !== 'US') continue
    if (kind === 'tv') {
      const rating = asString(country.rating).trim()
      if (rating !== '') return rating
      continue
    }
    for (const release of records(country.release_dates)) {
      const certification = asString(release.certification).trim()
      if (certification !== '') return certification
    }
  }
  return undefined
}

/** One title in full, which is where everything but the episode is. */
export function parseDetails(body: string, kind: TmdbKind): TmdbMatch | undefined {
  const parsed: unknown = JSON.parse(body)
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const entry = parsed as Record<string, unknown>
  const match = matchFrom(entry, kind)
  if (!match) return undefined

  const genres = names(entry.genres)
  const networks = names(entry.networks)

  return {
    ...match,
    genres: present(genres),
    ...creditsFrom(entry.credits),
    studios: present(names(entry.production_companies)),
    certification: certificationFrom(entry, kind),
    // A series that moved networks lists both; the first is where it started,
    // which is what `tvnn` means.
    network: networks[0]
  }
}

/**
 * One episode of one series.
 *
 * An episode is not a search result: you find the series, then ask for the
 * episode by number. The series is what `search/tv` returns; everything else
 * here comes from the episode call.
 */
export interface TmdbEpisode {
  series: TmdbMatch
  season: number
  number: number
  /** The episode's own name. */
  title: string
  /** When it first aired. */
  date?: string
  overview: string
  /** The series' genres — an episode has none of its own. */
  genres?: string[]
}

/** One episode, by number, of a series already found. */
export function episodeUrl(
  credential: TmdbCredential,
  seriesId: number,
  season: number,
  episode: number
): string {
  return tmdbUrl(`tv/${seriesId}/season/${season}/episode/${episode}`, credential, {
    append_to_response: 'credits'
  })
}

/** The episode's own name, air date, summary and the people in it. */
export function parseEpisode(
  body: string
): { title: string; date?: string; overview: string; credits: Partial<TmdbMatch> } | undefined {
  const parsed: unknown = JSON.parse(body)
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const entry = parsed as Record<string, unknown>
  const title = asString(entry.name)
  if (title === '') return undefined
  const date = asString(entry.air_date)
  return {
    title,
    date: date === '' ? undefined : date,
    overview: asString(entry.overview),
    // The episode's own crew where it has one — a series' director changes
    // every week, and the one that matters is the one who made this episode.
    credits: creditsFrom(entry.credits)
  }
}

/**
 * What an episode writes into the file.
 *
 * The title is the episode's, not the series' — a player showing twenty-four
 * files all called "Breaking Bad" has been told nothing. The series name goes
 * in its own field, which is where a player looks for it.
 */
export function episodeTags(episode: TmdbEpisode): Record<string, string> {
  return tagsFor({
    ...episode.series,
    provider: 'tmdb',
    id: String(episode.series.id),
    kind: 'tv',
    title: episode.series.title,
    episodeTitle: episode.title,
    season: episode.season,
    episode: episode.number,
    date: episode.date,
    overview: episode.overview,
    genres: episode.genres,
    seriesOverview: episode.series.overview || undefined,
    pathMatch: false
  })
}

/** What a match would write into the file. */
export function tagsFromMatch(match: TmdbMatch): Record<string, string> {
  return tagsFor({
    ...match,
    provider: 'tmdb',
    id: String(match.id),
    kind: match.kind,
    title: match.title,
    overview: match.overview,
    pathMatch: false
  })
}

/* ------------------------------------------------------------------ *
 * Guessing what to search for
 * ------------------------------------------------------------------ */

/**
 * The noise a release leaves in a file name.
 *
 * Everything from the first of these onwards is dropped: they only ever
 * appear after the title, and whatever follows one is more of the same.
 */
const NOISE =
  /\b(2160p|1080p|720p|480p|4k|uhd|hdr10?|hdr|dv|sdr|bluray|blu-ray|bdrip|brrip|webrip|web-dl|webdl|web|hdtv|dvdrip|dvd|remux|proper|repack|extended|unrated|directors?\.?cut|x264|x265|h\.?264|h\.?265|hevc|avc|xvid|divx|aac|ac3|eac3|dts(-hd)?|truehd|atmos|ddp?5\.1|5\.1|7\.1|10bit|8bit)\b/i

/**
 * A year in brackets, which is the convention Plex asks for and the only
 * unambiguous form: `Blade Runner 2049 (2017)` has two numbers that look like
 * years and only one of them is one.
 *
 * A full release date counts: some libraries write `(2017-05-05)`, and the
 * year is still the only part of it worth searching on.
 */
const BRACKETED_YEAR = /[([](19\d{2}|20\d{2})(?:[-./]\d{1,2}){0,2}[)\]]/

/** A year standing on its own, for names written without the brackets. */
const BARE_YEAR = /\b(19\d{2}|20\d{2})\b/g

/**
 * Whether a piece of text still has a release's details in it.
 *
 * The same vocabulary the file name is stripped with, offered because a title
 * tag reading `Heat.1080p.BluRay.x264` is a ripper's placeholder rather than a
 * title, and is worth noticing wherever it turns up.
 */
export function looksLikeARelease(text: string): boolean {
  return NOISE.test(text)
}

export interface GuessedTitle {
  title: string
  year?: string
}

/**
 * Drop a bracket that never closes, and everything after it.
 *
 * Cutting the year out of the middle of a name leaves whatever opened the
 * bracket it was sitting in: `Blade Runner (05-05-2017)` cut at the year
 * leaves `Blade Runner (05-05-`. A half-open bracket is never part of a
 * title, so everything from it onwards goes. A bracket that does close is
 * left alone — `Fanny and Alexander (TV Cut)` means it.
 */
function dropUnclosedBracket(name: string): string {
  const open = Math.max(name.lastIndexOf('('), name.lastIndexOf('['))
  if (open === -1) return name
  const close = Math.max(name.lastIndexOf(')'), name.lastIndexOf(']'))
  return close > open ? name : name.slice(0, open)
}

/**
 * A search term from a file name.
 *
 * File names are the one thing a media library always has, and they are
 * written to a convention that is nearly universal and never quite followed:
 * the title, the year, and then a long tail of how it was encoded. Taking the
 * title and the year off the front is right far more often than it is wrong,
 * and the search box is editable for the rest.
 */
export function guessTitle(fileName: string): GuessedTitle {
  // The extension, and anything a scene release put in brackets at the end.
  let name = fileName.replace(/\.[a-z0-9]{2,4}$/i, '')

  // A bracketed year wins outright. Failing that, the *last* year-like number
  // is the release year and anything before it is the title — which is the
  // only reading that leaves `Blade Runner 2049` with its name. A title that
  // is itself a year, and carries no release year, cannot be told apart from
  // a release year by anything short of asking; the search box is editable.
  let year: string | undefined
  const bracketed = BRACKETED_YEAR.exec(name)
  if (bracketed) {
    year = bracketed[1]
    name = name.slice(0, bracketed.index)
  } else {
    let last: RegExpMatchArray | undefined
    for (const found of name.matchAll(BARE_YEAR)) last = found
    if (last?.index !== undefined) {
      year = last[1]
      name = name.slice(0, last.index)
    }
  }

  return { title: tidy(name), year }
}

/**
 * A name with the release's leavings taken off it.
 *
 * Everything from the first piece of encoding vocabulary onwards, then the
 * separators a ripper uses for spaces, then the punctuation a title is left
 * wearing once something has been cut out of the middle of it.
 */
export function tidy(text: string): string {
  const noise = NOISE.exec(text)
  const name = noise ? text.slice(0, noise.index) : text
  return dropUnclosedBracket(name)
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[\s\-–—]+$/, '')
    .trim()
}

/* ------------------------------------------------------------------ *
 * Episodes
 * ------------------------------------------------------------------ */

/**
 * The three ways a season and an episode get written into a file name.
 *
 * `S01E02` is the convention Plex asks for and what most things produce;
 * `1x02` is what the rest produce; the spelt-out form turns up in files
 * somebody named by hand. All three want a separator in front, so a number
 * inside a title cannot be mistaken for a season.
 */
const EPISODE_PATTERNS: readonly RegExp[] = [
  /(?:^|[\s._\-[(])s(\d{1,2})[\s._-]?e(\d{1,3})(?![\d])/i,
  /(?:^|[\s._\-[(])(\d{1,2})x(\d{1,3})(?![\d])/i,
  /(?:^|[\s._\-[(])season[\s._-]*(\d{1,2})[\s._-]*episode[\s._-]*(\d{1,3})(?![\d])/i
]

export interface GuessedEpisode {
  /** The series name, as far as the file name gives one. */
  show: string
  season: number
  episode: number
  /** A year beside the show name, which tells two series of a name apart. */
  year?: string
}

/**
 * The series, season and episode a file name describes.
 *
 * `undefined` for anything that does not plainly say — a file is a film
 * unless it says otherwise, because guessing the other way round turns a
 * film with a number in its title into episode 2 of something.
 */
export function guessEpisode(fileName: string): GuessedEpisode | undefined {
  const name = fileName.replace(/\.[a-z0-9]{2,4}$/i, '')

  for (const pattern of EPISODE_PATTERNS) {
    const found = pattern.exec(name)
    if (!found || found.index === undefined) continue
    const season = Number(found[1])
    const episode = Number(found[2])
    // `S00` is how a special is numbered, so only the episode has to be real.
    if (!Number.isFinite(season) || !Number.isFinite(episode)) continue

    // Whatever sits in front of the marker is the series, and it is written
    // with the same leavings a film's name is.
    const before = name.slice(0, found.index)
    const bracketed = /[([](19\d{2}|20\d{2})[)\]]/.exec(before)
    const show = tidy(bracketed ? before.slice(0, bracketed.index) : before)
    return { show, season, episode, year: bracketed?.[1] }
  }

  return undefined
}
