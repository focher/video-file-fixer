/**
 * What a match writes into the file.
 *
 * One function for every service, because the file does not care which of them
 * answered: an MP4 has a title, a date, a description and a genre, and the
 * question is only which of the things a service said go into which of them.
 *
 * **Which field holds what is not a matter of taste.** Apple decided it, and a
 * player reads the fields Apple decided or it reads nothing. So the mapping
 * here is Subler's — specifically `MetadataResultMap.movieDefaultMap` and
 * `tvShowDefaultMap` — because Subler is what has been tagging files for
 * Apple's players for fifteen years, and a file tagged here should be
 * indistinguishable from one tagged there. The surprising entries are all
 * Subler's and all correct:
 *
 * - A film's **Artist** is its *director*. Not its studio, not its cast.
 * - An episode's **Artist** and **Album Artist** are both the *series*, and
 *   its **Album** is `Series, Season 2`, which is how a player groups a
 *   season together.
 * - **Track #** on an episode is the episode number, the same number as
 *   `TV Episode #`, because a player sorting a season sorts on the track.
 * - **TV Episode ID** is `%d%02d` — season and episode run together, so the
 *   third episode of season one is `103`. It is not the episode number.
 *
 * The one decision worth stating that is not Subler's is about episode
 * titles. The title written is the episode's own, never the series' — a
 * player showing twenty-four files all called "Breaking Bad" has been told
 * nothing — and if a service gave the series and the numbers but not the
 * episode's own name, no title is written at all rather than the series' name
 * standing in for it: an empty field is a gap, and the series' name in the
 * title field is a wrong answer that looks right.
 */

import type { MetadataMatch } from './providers/types.js'
import { iTunesRating } from './ratings.js'

/** Whether this match is about one episode rather than a whole series. */
export function isEpisodeMatch(match: MetadataMatch): boolean {
  return match.kind === 'tv' && match.season != null && match.episode != null
}

/**
 * The `stik` atom: what kind of thing this is.
 *
 * 9 is a film and 10 is a TV episode, and the difference decides which of two
 * completely different screens a player shows the file on. Written from the
 * match because the match knows it for certain — this is not a guess that
 * could be wrong, it is the question the lookup just answered.
 */
export const MEDIA_KIND = { movie: '9', tv: '10' } as const

/**
 * The short description, which is a length limit rather than a summary.
 *
 * Apple's `desc` atom holds 255 bytes. Given only a long summary, Subler cuts
 * it at the last whole word that fits and marks the cut; given a short one it
 * uses it. Cutting mid-word produces a field that reads like a bug, and
 * writing the whole thing produces a field some players truncate themselves
 * and others refuse.
 */
export function shortDescription(text: string | undefined): string | undefined {
  if (!text) return undefined
  const tidy = text.trim()
  if (tidy === '') return undefined
  if (tidy.length <= 254) return tidy

  const words = tidy.split(' ')
  let kept = ''
  for (const word of words) {
    const next = kept === '' ? word : `${kept} ${word}`
    if (next.length > 253) break
    kept = next
  }
  return `${kept}…`
}

function list(names: readonly string[] | undefined): string | undefined {
  if (!names || names.length === 0) return undefined
  const kept = names.map((name) => name.trim()).filter((name) => name !== '')
  return kept.length > 0 ? kept.join(', ') : undefined
}

/** Everything a match says about who made it, in the fields that hold them. */
function credits(match: MetadataMatch): Record<string, string> {
  const tags: Record<string, string> = {}
  const cast = list(match.cast)
  const directors = list(match.directors)
  const producers = list(match.producers)
  const screenwriters = list(match.screenwriters)
  const composers = list(match.composers)
  const studio = match.studios?.find((name) => name.trim() !== '')?.trim()

  if (cast) tags.cast = cast
  if (directors) tags.director = directors
  if (producers) tags.producers = producers
  if (screenwriters) tags.screenwriters = screenwriters
  if (composers) tags.composer = composers
  if (studio) tags.studio = studio
  return tags
}

export function tagsFor(match: MetadataMatch): Record<string, string> {
  const tags: Record<string, string> = {}

  if (isEpisodeMatch(match)) {
    if (match.episodeTitle) tags.title = match.episodeTitle
    tags.show = match.title
    tags.artist = match.title
    tags.album_artist = match.title
    tags.album = `${match.title}, Season ${match.season}`
    tags.season_number = String(match.season)
    tags.episode_sort = String(match.episode)
    // A player sorting a season sorts on the track number, so the episode
    // number goes in both places. They are different atoms and `trkn` is the
    // one that decides the order things are played in.
    tags.track = String(match.episode)
    // `tven`: the season and the episode run together, so S01E03 is `103`.
    // Not the episode number — that is `episode_sort`, above.
    tags.episode_id = `${match.season}${String(match.episode).padStart(2, '0')}`
    if (match.network) tags.network = match.network
    if (match.seriesOverview) tags.sdes = match.seriesOverview
  } else {
    tags.title = match.title
    // A film's Artist is its director. Apple's decision, not this app's.
    const directors = list(match.directors)
    if (directors) tags.artist = directors
  }

  tags.media_type = MEDIA_KIND[match.kind]

  /*
   * The full date where there is one — a player that wants only the year will
   * take the first four characters, and one that wants the date has it.
   *
   * The fall back to the year is for films only. A match's `year` on a series
   * is the year the *series* started, and an episode tagged with it is an
   * episode whose date is wrong by however many seasons: six years out, and
   * wrong in a way that looks plausible on screen.
   */
  if (match.date) tags.date = match.date
  else if (match.year && !isEpisodeMatch(match)) tags.date = match.year

  if (match.overview) {
    tags.synopsis = match.overview
    const short = shortDescription(match.overview)
    if (short) tags.description = short
  }
  if (match.genres?.length) tags.genre = match.genres.join(', ')

  const rating = iTunesRating(match.kind, match.certification)
  if (rating) tags.iTunEXTC = rating

  return { ...tags, ...credits(match) }
}

/**
 * What to call a match on screen.
 *
 * The numbers are written the way the rename writes them — no leading zeros,
 * which is what `{season}` and `{episode}` produce — so a row shown before the
 * repair predicts the file name rather than contradicting it.
 */
export function labelFor(match: MetadataMatch): string {
  if (isEpisodeMatch(match)) {
    const numbers = `S${match.season}E${match.episode}`
    return match.episodeTitle ? `${match.title} — ${numbers} — ${match.episodeTitle}` : `${match.title} — ${numbers}`
  }
  return match.year ? `${match.title} (${match.year})` : match.title
}
