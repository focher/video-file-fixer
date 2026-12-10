/**
 * The certificate, in the form Apple stores it.
 *
 * A database says `PG-13`. The file has to say `mpaa|PG-13|300|`, which is
 * three facts in one — the body that issued the rating, the rating, and a
 * number that orders it against the others — and a file that says only
 * `PG-13` is a file whose rating every Apple player ignores.
 *
 * The table is the United States section of Subler's own `Ratings.json`,
 * which is where these strings come from in the first place: a file tagged
 * here and a file tagged in Subler say the same thing, byte for byte. Other
 * countries have their own sections there and their own codes; this app has
 * never offered them and this does not add them, so a certificate from
 * anywhere else is reported as unknown rather than guessed at.
 */

import type { MetadataKind } from './providers/types.js'

export interface Certificate {
  /** What the database calls it. */
  name: string
  /** What the file says: `prefix|name|value|`. */
  code: string
}

/** Films, as the MPAA rates them. */
const MOVIE_RATINGS: readonly Certificate[] = [
  { name: 'NR', code: 'mpaa|NR|000|' },
  { name: 'G', code: 'mpaa|G|100|' },
  { name: 'PG', code: 'mpaa|PG|200|' },
  { name: 'PG-13', code: 'mpaa|PG-13|300|' },
  { name: 'R', code: 'mpaa|R|400|' },
  { name: 'NC-17', code: 'mpaa|NC-17|500|' },
  { name: 'Unrated', code: 'mpaa|Unrated|600|' }
]

/** Television, as the US parental guidelines rate it. */
const TV_RATINGS: readonly Certificate[] = [
  { name: 'TV-Y', code: 'us-tv|TV-Y|100|' },
  { name: 'TV-Y7', code: 'us-tv|TV-Y7|200|' },
  { name: 'TV-G', code: 'us-tv|TV-G|300|' },
  { name: 'TV-PG', code: 'us-tv|TV-PG|400|' },
  { name: 'TV-14', code: 'us-tv|TV-14|500|' },
  { name: 'TV-MA', code: 'us-tv|TV-MA|600|' }
]

/**
 * Names a database may use for the same certificate.
 *
 * TMDB answers `NR` for a film nobody submitted and `Not Rated` for the same
 * thing from a different contributor; Radarr passes through whatever its
 * metadata source said. All of them mean one code.
 */
const ALIASES: Readonly<Record<string, string>> = {
  'not rated': 'NR',
  nr: 'NR',
  ur: 'Unrated',
  unrated: 'Unrated',
  'tv y': 'TV-Y',
  'tv y7': 'TV-Y7',
  'tv y7 fv': 'TV-Y7',
  'tv g': 'TV-G',
  'tv pg': 'TV-PG',
  'tv 14': 'TV-14',
  'tv ma': 'TV-MA',
  'pg 13': 'PG-13',
  'nc 17': 'NC-17'
}

function tidy(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

/**
 * What a file should say, given what a database said.
 *
 * `undefined` for anything not on the list, which is the honest answer: a
 * British `15` or a German `FSK 16` is a real certificate and this is not the
 * table that holds it, and writing an American rating that does not mean the
 * same thing would be worse than writing none.
 */
export function iTunesRating(kind: MetadataKind, certification: string | undefined): string | undefined {
  if (!certification) return undefined
  const wanted = tidy(certification)
  if (wanted === '') return undefined
  const resolved = ALIASES[wanted] ?? certification.trim()
  const table = kind === 'tv' ? TV_RATINGS : MOVIE_RATINGS
  return table.find((entry) => tidy(entry.name) === tidy(resolved))?.code
}

/** Every certificate this app knows, for a field that offers them. */
export function certificates(kind: MetadataKind): readonly Certificate[] {
  return kind === 'tv' ? TV_RATINGS : MOVIE_RATINGS
}
