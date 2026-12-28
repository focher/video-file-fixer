/**
 * The metadata a person sets by hand.
 *
 * Everything else in this app decides for itself what a file needs. This is
 * the one place it is told. A viewer knows things the file does not say and
 * the rules cannot work out — that the second audio track is the one they
 * want, that the title is wrong, that a track labelled "English" is really the
 * director talking — and an app that can see all of that and not let them fix
 * it is a worse app than one that does nothing.
 *
 * An edit is not stored. It is made, previewed as a plan like every other
 * repair, and carried out. There is no pending state to go stale against a
 * file that changed underneath it.
 */

import type { MediaFile, MediaStream, MetadataEdit, TrackEdit } from '../types.js'
import { isCoverArt } from './tracks.js'

/**
 * The `hdvd` atom, read off the film rather than out of a database.
 *
 * Which is the whole point of it. No lookup knows what resolution the copy on
 * this disk is — the database describes the film, not the file — so a service
 * that offered a value here would be guessing at something sitting right
 * there in the header. Subler takes it from the video track's dimensions and
 * so does this.
 *
 * The four values are Apple's: standard definition, 720p, 1080p, and 4K.
 * Compared on either dimension because an anamorphic or letterboxed 4K scan
 * is 3840 wide and well short of 2160 tall, and it is still 4K.
 */
export function hdVideoFor(file: MediaFile): string | undefined {
  const video = file.streams.find((stream): stream is Extract<MediaStream, { kind: 'video' }> =>
    stream.kind === 'video' && !isCoverArt(stream)
  )
  if (!video || !video.width || !video.height) return undefined
  if (video.width >= 3840 || video.height >= 2160) return '3'
  if (video.width >= 1920 || video.height >= 1080) return '2'
  if (video.width >= 1280 || video.height >= 720) return '1'
  return '0'
}

export type { MetadataEdit, TrackEdit }

/**
 * The file-level tags worth offering.
 *
 * A closed list rather than a free-form key box, for two reasons. Containers
 * disagree about what they will store and what players read, so a key that
 * works is worth more than a key that is possible. And the keys reach ffmpeg
 * as arguments: a list means nothing arrives there that was not put on it.
 */
export type TagInput = 'text' | 'paragraph' | 'number' | 'choice'

export interface EditableTag {
  key: string
  label: string
  hint: string
  /** Only means anything for an episode, so it is folded away for a film. */
  forEpisodes?: boolean
  /** How it is typed in. Plain text where nothing says otherwise. */
  input?: TagInput
  /** The only values worth having, for a field that is a code and not prose. */
  choices?: readonly { value: string; label: string }[]
}

/**
 * The file-level tags worth offering.
 *
 * A closed list rather than a free-form key box, for two reasons. Containers
 * disagree about what they will store and what players read, so a key that
 * works is worth more than a key that is possible. And the keys reach ffmpeg
 * as arguments: a list means nothing arrives there that was not put on it.
 *
 * The keys are ffmpeg's names for the atoms, because ffprobe is what reads
 * them back: a field written under one name and read under another is a field
 * that looks ignored. `mp4tags` has a third vocabulary again, and the
 * translation lives in `mp4-tags.ts` rather than here.
 *
 * The order is the order they appear on screen, which is the order the fields
 * belong in rather than the order the atoms were invented in: what the file
 * is, then what it belongs to, then what it says about itself.
 */
export const EDITABLE_TAGS: readonly EditableTag[] = [
  { key: 'title', label: 'Name', hint: 'The name a player shows, which is not the file name' },
  { key: 'artist', label: 'Artist', hint: 'For an episode, the series; for a film, the director or studio' },
  { key: 'album_artist', label: 'Album Artist', hint: 'What a player groups several of these under' },
  { key: 'album', label: 'Album', hint: 'For an episode, usually the series and season' },
  {
    key: 'media_type',
    label: 'Media Kind',
    hint: 'What a player should treat this as. A film filed as a TV show is filed in the wrong place.',
    input: 'choice',
    // The numbers are the `stik` atom's own, and both ffmpeg and mp4tags take
    // them as written, so nothing here has to be translated on the way out.
    choices: [
      { value: '', label: 'Unset' },
      { value: '9', label: 'Movie' },
      { value: '10', label: 'TV Show' },
      { value: '6', label: 'Music Video' },
      { value: '2', label: 'Audiobook' },
      { value: '1', label: 'Music' },
      { value: '11', label: 'Booklet' }
    ]
  },
  {
    key: 'hd_video',
    label: 'HD Video',
    hint: 'What the file is, not what you would like it to be',
    input: 'choice',
    choices: [
      { value: '', label: 'Unset' },
      { value: '0', label: 'Standard definition' },
      { value: '1', label: '720p' },
      { value: '2', label: '1080p' },
      { value: '3', label: '4K' }
    ]
  },
  { key: 'genre', label: 'Genre', hint: 'Comma separated' },
  { key: 'date', label: 'Release Date', hint: 'A year, or a full date' },
  { key: 'track', label: 'Track #', hint: 'Where this sits in a set', input: 'number' },
  { key: 'show', label: 'TV Show', hint: 'The name of the series', forEpisodes: true },
  {
    key: 'episode_sort',
    label: 'TV Episode #',
    hint: 'The episode number, which is what orders a season',
    forEpisodes: true,
    input: 'number'
  },
  { key: 'season_number', label: 'TV Season', hint: 'The season number', forEpisodes: true, input: 'number' },
  { key: 'network', label: 'TV Network', hint: 'Who it first went out on', forEpisodes: true },
  {
    key: 'episode_id',
    label: 'TV Episode ID',
    hint: 'The production code, where there is one. Not the episode number — that is the field above.',
    forEpisodes: true
  },
  { key: 'description', label: 'Description', hint: 'A sentence or two', input: 'paragraph' },
  { key: 'synopsis', label: 'Long Description', hint: 'The full summary, where the short one is a trailer for it', input: 'paragraph' },
  {
    key: 'sdes',
    label: 'Series Description',
    hint: 'What the series is, as against what this episode is',
    forEpisodes: true,
    input: 'paragraph'
  },
  {
    key: 'iTunEXTC',
    label: 'Rating',
    hint: 'The certificate, in the form Apple stores it',
    input: 'choice',
    /*
     * The string is three facts in one: the system that issued the rating,
     * the rating, and a sort order. Apple's players read all three, and a
     * rating written without the system in front of it is ignored, so these
     * are offered whole rather than as a box to type `TV-MA` into.
     */
    choices: [
      { value: '', label: 'Unset' },
      { value: 'us-tv|TV-Y|100|', label: 'TV-Y' },
      { value: 'us-tv|TV-Y7|200|', label: 'TV-Y7' },
      { value: 'us-tv|TV-G|300|', label: 'TV-G' },
      { value: 'us-tv|TV-PG|400|', label: 'TV-PG' },
      { value: 'us-tv|TV-14|500|', label: 'TV-14' },
      { value: 'us-tv|TV-MA|600|', label: 'TV-MA' },
      { value: 'mpaa|G|100|', label: 'G' },
      { value: 'mpaa|PG|200|', label: 'PG' },
      { value: 'mpaa|PG-13|300|', label: 'PG-13' },
      { value: 'mpaa|R|400|', label: 'R' },
      { value: 'mpaa|NC-17|500|', label: 'NC-17' },
      // Both of the ways a film says it has no certificate. They are separate
      // values in Apple's own table, and a database that answers `NR` means
      // that one rather than `Unrated`.
      { value: 'mpaa|NR|000|', label: 'NR' },
      { value: 'mpaa|Unrated|600|', label: 'Unrated' }
    ]
  },
  /*
   * The credits. All five of these are one atom — `iTunMOVI`, a property list
   * — and they are written together by `itunes-atoms.ts`, which is also the
   * only thing that can write them: neither ffmpeg nor mp4tags has a flag for
   * any of them. They are five boxes here rather than one because a text area
   * full of XML is not a field anybody can edit.
   *
   * The names and the order are Apple's, by way of MP42Foundation, so a file
   * tagged here reads the same way in Subler and in iTunes as one tagged
   * there.
   */
  { key: 'cast', label: 'Cast', hint: 'Comma separated, in billing order' },
  { key: 'director', label: 'Director', hint: 'Comma separated' },
  { key: 'producers', label: 'Producers', hint: 'Comma separated' },
  { key: 'screenwriters', label: 'Screenwriters', hint: 'Comma separated' },
  { key: 'studio', label: 'Studio', hint: 'Who made it' },
  { key: 'composer', label: 'Composer', hint: 'Who wrote the music' },
  { key: 'comment', label: 'Comment', hint: 'Anything else worth keeping with the file' }
]

/**
 * Keys written and read back without a field of their own.
 *
 * Empty, and kept because the distinction it was built for is still live. An
 * MP4 holds two different things about an episode: `tves` is the episode
 * *number*, which ffmpeg calls `episode_sort`, and `tven` is the episode
 * *ID* — a free-form string, which ffmpeg calls `episode_id`.
 *
 * This app used to read the number out of `episode_id`, on the reasoning that
 * it was the field it also wrote. That holds for a file this app tagged and
 * fails for every file anything else tagged: iTunes, Subler and MetaX all
 * write a production code into `tven`, and for a television episode that code
 * is very often season and episode run together. So a perfectly well named
 * `English Teacher S2E2 - Trash.m4v` read back as episode **202**, and a
 * naming pattern then renamed it to `S2E202`.
 *
 * Both are now fields somebody can see and set, which is the honest answer to
 * two atoms that mean two things: the number orders a season, and the ID is
 * whatever the people who made it called it.
 */
const ALSO_WRITTEN: readonly string[] = []

const TAG_KEYS = new Set([...EDITABLE_TAGS.map((tag) => tag.key), ...ALSO_WRITTEN])

/**
 * The tags that hold a number, and are read back as one.
 *
 * `episode_id` is deliberately not one of them. It is the production code,
 * and a code of `0101` is not the number 101 — stripping its leading zeros
 * is as wrong as stripping them from a postcode. The one place it is read as
 * a number is `episodeNumberFrom`, which asks for that explicitly and only
 * believes the answer when nothing better is on offer.
 */
const NUMBERED = new Set(['season_number', 'episode_sort', 'track'])

/**
 * The episode number this file states, from the tag that actually holds one.
 *
 * `episode_sort` is the number. `episode_id` is consulted only when there is
 * no `episode_sort` — for a container that has no such distinction, and for
 * every file this app itself tagged before it knew the difference — and even
 * then it is only believed when it is a plain number.
 */
export function episodeNumberOf(tags: Record<string, string>): string {
  return episodeNumberFrom(tags).value
}

/** Which tag the number came out of, so a report can say. */
export interface EpisodeNumber {
  /** The number, or empty when nothing stated one. */
  value: string
  from: 'episode_sort' | 'episode_id' | 'nothing'
}

/**
 * The same answer, with its provenance.
 *
 * Worth carrying because the two tags disagree so often and the difference is
 * invisible in the result: "episode 202" looks like a number somebody meant
 * either way, and only knowing which field it came out of says whether it is
 * the episode or a production code.
 */
export function episodeNumberFrom(tags: Record<string, string>): EpisodeNumber {
  const read = (key: string): string => bareNumber((tags[key] ?? '').trim())
  const sorted = read('episode_sort')
  if (sorted !== '') return { value: sorted, from: 'episode_sort' }
  const id = read('episode_id')
  return /^\d+$/.test(id) ? { value: id, from: 'episode_id' } : { value: '', from: 'nothing' }
}

/**
 * A season or episode number with its leading zeros taken off.
 *
 * `01` and `1` are the same season, but they are not the same string, and the
 * difference leaks everywhere: one file is named `S01E03` and the next `S1E3`
 * because one number was typed and the other came from a lookup; re-applying
 * an edit that changed nothing rewrites the file because `01` is not `1`.
 * There is one way to write a number here, and this is it.
 *
 * Only the zeros in front go. `0` itself stays — season 0 is where specials
 * live — and anything that is not a plain number is left exactly as it was
 * rather than mangled into one.
 */
export function bareNumber(value: string): string {
  return value.trim().replace(/^0+(?=\d)/, '')
}

/** Only the keys on the list, and only the ones that say something. */
export function cleanTags(tags: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(tags ?? {})) {
    if (!TAG_KEYS.has(key)) continue
    const trimmed = NUMBERED.has(key) ? bareNumber(value) : value.trim()
    if (trimmed === '') continue
    out[key] = trimmed
  }

  return out
}

/**
 * The tags an edit would actually change, against what the file already says.
 *
 * One copy of this, because there were two and they had drifted: the edit-only
 * path compared first and the whole-repair path did not, so a lookup writing
 * the title a file already carried rewrote the file from end to end.
 *
 * Nothing is written that was not asked for. The episode number used to be
 * copied into the episode ID as well, because there was one box on screen and
 * two atoms behind it; there are now two boxes, so copying one into the other
 * would overwrite a field somebody can see and chose to leave alone. A lookup
 * still fills both, because a lookup knows both.
 */
export function tagsToWrite(file: MediaFile, edits: MetadataEdit): Record<string, string> {
  const current = tagsOf(file)
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(cleanTags(edits.tags))) {
    if ((current[key] ?? '') !== value) out[key] = value
  }

  return out
}

/**
 * What a file already says, for the fields that can be changed.
 *
 * Numbers are normalised on the way in as well as on the way out. A file
 * written by something else may carry `season_number=01`, and reading it back
 * as `01` would show a padded number in the editor, name the file with one,
 * and make re-applying an unchanged edit look like a change worth rewriting
 * six gigabytes for.
 */
export function tagsOf(file: MediaFile): Record<string, string> {
  const out: Record<string, string> = {}
  // `ALSO_WRITTEN` is read back as well as written: a tag this app writes and
  // then cannot see is a tag every later edit thinks it still has to write,
  // which is a whole file rewritten to change nothing.
  for (const key of [...EDITABLE_TAGS.map((tag) => tag.key), ...ALSO_WRITTEN]) {
    // ffprobe reports tag names in whatever case the container used.
    const found = Object.entries(file.tags).find(([name]) => name.toLowerCase() === key)
    if (found) out[key] = NUMBERED.has(key) ? bareNumber(found[1]) : found[1]
  }
  return out
}

/** Whether an edit asks for anything at all. */
export function isEmptyEdit(edit: MetadataEdit | undefined): boolean {
  if (!edit) return true
  if (Object.keys(cleanTags(edit.tags)).length > 0) return false
  // Asking for a picture — a new one over the old, or a first one — is a
  // thing asked for, and the only one on the screen that names nothing to
  // type. Left out, ticking the box alone would read as having asked for
  // nothing.
  if (edit.replaceArtwork || edit.setArtwork) return false
  return Object.values(edit.tracks ?? {}).every(
    (track) =>
      track.title === undefined &&
      track.language === undefined &&
      track.default === undefined &&
      track.forced === undefined &&
      !track.remove
  )
}

/**
 * Whether an edit actually differs from what the file already says.
 *
 * Typing a title and then typing it back is not a repair, and an app that
 * rewrites six gigabytes to set a field to the value it already holds has
 * misunderstood what it was asked.
 */
export function changesAnything(edit: MetadataEdit | undefined, file: MediaFile): boolean {
  if (!edit) return false

  // A picture is a change to the file, and nothing the file already says
  // could make it not one. Each box is only ever offered for the file it
  // makes sense for: one that has a picture to replace, or one that has
  // none and can be given one.
  if (edit.replaceArtwork || edit.setArtwork) return true

  const current = tagsOf(file)
  for (const [key, value] of Object.entries(cleanTags(edit.tags))) {
    if ((current[key] ?? '') !== value) return true
  }

  const byIndex = new Map<number, MediaStream>(file.streams.map((stream) => [stream.index, stream]))
  for (const [index, track] of Object.entries(edit.tracks ?? {})) {
    const stream = byIndex.get(Number(index))
    if (!stream) continue
    if (track.title !== undefined && (stream.title ?? '') !== track.title) return true
    if (track.language !== undefined && stream.language !== track.language) return true
    if (track.default !== undefined && stream.disposition.default !== track.default) return true
    if (track.forced !== undefined && stream.disposition.forced !== track.forced) return true
    // A track that is in the file and is being taken out of it is a change by
    // any reading; nothing it could already say makes it not one.
    if (track.remove) return true
  }

  return false
}

/**
 * Why this track cannot be taken out, when it cannot.
 *
 * A file with no video is not a film and a film with no audio is not watchable,
 * so the last of either stays. Everything else may go: subtitles entirely,
 * extra video tracks, and the embedded poster — which is a video stream by
 * the container's reckoning but nobody's idea of the picture.
 *
 * Tracks already struck out in the same edit are counted as gone, so removing
 * three of four audio tracks leaves the fourth refusing rather than letting
 * them all be removed one at a time.
 */
export function whyKeepTrack(
  file: MediaFile,
  edit: MetadataEdit | undefined,
  index: number
): string | undefined {
  const stream = file.streams.find((one) => one.index === index)
  if (!stream) return undefined
  if (stream.kind === 'subtitle') return undefined
  if (stream.kind === 'video' && isCoverArt(stream)) return undefined

  const going = (one: MediaStream): boolean => one.index !== index && edit?.tracks?.[one.index]?.remove === true
  const left = file.streams.filter(
    (one) => one.kind === stream.kind && !going(one) && !(one.kind === 'video' && isCoverArt(one))
  )

  if (left.length > 1) return undefined
  return stream.kind === 'video'
    ? 'This is the only video track; a file without one is not a film.'
    : 'This is the only audio track left; a film without sound is not worth writing.'
}

/* ------------------------------------------------------------------ *
 * What to show in the editor before anybody types
 * ------------------------------------------------------------------ */

export interface EpisodeFields {
  /** True when this should be edited as an episode rather than a film. */
  isEpisode: boolean
  /** The series name to search for. */
  show: string
  season: string
  episode: string
  year: string
}

/**
 * The season and episode to start the editor with.
 *
 * **What the file states beats what its name suggests.** A tag is evidence —
 * something wrote it deliberately — while a name is an inference drawn from a
 * pattern, and the two disagree often: a file tagged `episode_id=6` may be
 * named by a scheme the pattern reads differently, or not name its episode at
 * all.
 *
 * It matters because the editor's fields are not only shown, they are written
 * back: picking a series looks up *the season and episode in these boxes* and
 * writes the result into the file. Seeding them from the name alone meant a
 * lookup could overwrite a correct tag with a guess, which is the opposite of
 * what an edit is for.
 */
export function episodeFieldsFor(
  tags: Record<string, string>,
  guessed: { show: string; season: number; episode: number; year?: string } | undefined,
  fallbackTitle: string,
  fallbackYear: string | undefined
): EpisodeFields {
  const stated = (key: string): string => (tags[key] ?? '').trim()
  const season = stated('season_number') || (guessed ? String(guessed.season) : '')
  const episode = episodeNumberOf(tags) || (guessed ? String(guessed.episode) : '')
  const show = stated('show')

  return {
    isEpisode: Boolean(show || season || episode || guessed),
    show: show || guessed?.show || fallbackTitle,
    season,
    episode,
    year: /^(\d{4})/.exec(stated('date'))?.[1] ?? guessed?.year ?? fallbackYear ?? ''
  }
}
