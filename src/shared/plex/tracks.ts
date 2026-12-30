/**
 * Reading a file's tracks: what is in it, and what each track is.
 *
 * Everything here is a question with one answer and no opinions — which
 * streams are really video rather than a poster, whether a track's title says
 * "commentary", what language the film is in. The decisions built on top of
 * those answers live in the track modules under `modules/checks`, which all
 * start here.
 */

import type {
  AudioStream,
  MediaFile,
  MediaStream,
  SubtitleStream,
  VideoStream,
  AppSettings
} from '../types.js'
import type { MetadataEdit } from './metadata.js'
import { UNDEFINED_LANGUAGE, isUndefinedLanguage, normalizeLanguage } from '../languages.js'
import { audioCodecTier } from './rules.js'
import { farShorterThanTheLargestTrack } from './subtitle-kind.js'

export type PrimaryLanguageSource =
  | 'set-by-hand'
  | 'video-stream-tag'
  | 'preferred-setting'
  | 'majority-audio'
  | 'first-audio'
  | 'fallback'

export interface PrimaryLanguage {
  language: string
  source: PrimaryLanguageSource
}

/** Title keywords that mark a track as a commentary / alternate production track. */
const COMMENTARY_PATTERNS = [/comment/i, /director/i, /behind the scenes/i, /interview/i, /\bisolated score\b/i]

/** Title keywords that mark a subtitle track as forced / signs-only. */
const FORCED_TITLE_PATTERNS = [/forced/i, /\bsigns\b/i, /signs ?(&|and|\/) ?songs/i, /\bforeign parts?\b/i, /\bnarrative\b/i]

/** Title keywords that mark a subtitle track as SDH / hearing-impaired. */
const SDH_TITLE_PATTERNS = [/\bsdh\b/i, /hearing impaired/i, /\bcc\b/i, /closed caption/i]

/**
 * Still-image codecs that only ever show up as embedded artwork, never as a
 * real video track. A poster muxed into an MKV or M4V is a `video` stream as
 * far as ffprobe is concerned, so every consumer has to filter it out the same
 * way — hence one definition here rather than a copy per call site.
 */
const COVER_ART_CODECS = new Set(['mjpeg', 'png', 'bmp', 'gif', 'webp'])

/** True when a stream is embedded artwork rather than a playable video track. */
export function isCoverArt(stream: MediaStream): boolean {
  if (stream.kind !== 'video') return false
  if (stream.disposition.attachedPic) return true
  return COVER_ART_CODECS.has(stream.codec.toLowerCase())
}

export function coverArtStreams(file: MediaFile): VideoStream[] {
  return file.streams.filter((s): s is VideoStream => s.kind === 'video' && isCoverArt(s))
}

export function videoStreams(file: MediaFile): VideoStream[] {
  // Cover art in MKV/MP4 shows up as a video stream; exclude those.
  return file.streams.filter((s): s is VideoStream => s.kind === 'video' && !isCoverArt(s))
}

export function audioStreams(file: MediaFile): AudioStream[] {
  return file.streams.filter((s): s is AudioStream => s.kind === 'audio')
}

/** The audio track that plays by default: the flagged one, else the first. */
export function defaultAudioStream(file: MediaFile): AudioStream | undefined {
  const audio = audioStreams(file)
  return audio.find((s) => s.disposition.default) ?? audio[0]
}

export function subtitleStreams(file: MediaFile): SubtitleStream[] {
  return file.streams.filter((s): s is SubtitleStream => s.kind === 'subtitle')
}

export function isCommentaryTrack(stream: AudioStream | SubtitleStream): boolean {
  if (stream.disposition.commentary) return true
  const title = stream.title ?? ''
  return COMMENTARY_PATTERNS.some((pattern) => pattern.test(title))
}

/*
 * What a subtitle track is for, asked of one track.
 *
 * Both of these ask three questions in the same order, and the order is the
 * whole of what changed here. First the disposition flag, because a set flag
 * is the file's own statement about itself and somebody wrote it on purpose.
 * Then the classification the scan worked out from the track's own cues.
 * Then the title, which is a convention and the weakest of the three. This
 * library is why any of it matters: its files carry no track titles and
 * largely no dispositions, so for most of them the first and last questions
 * have no answer at all, both predicates have always said no, and the three
 * rules built on them — the subtitle half of `track-order`,
 * `track-default-subtitle` and `track-forced-subtitle` — have never once
 * fired.
 *
 * `identity` is written in two places and read everywhere. The probe writes
 * what a cue count can settle, on every file it opens, which is `junk` and
 * `forced` and nothing else — a count cannot tell a full track from an SDH
 * one. The runner's subtitle pass writes the rest, from the words, and only
 * where a plan asked for them. So an ordinary scan already answers for the
 * short tracks and the empty ones, and the large tracks stay undecided until
 * a repair has read them: worth knowing before reading the rest of this as a
 * description of what the app does to any given file.
 *
 * The flag going first reverses what this release's own design asked for,
 * and the reason is what a classification actually is. It is a measurement,
 * and its thresholds are a couple of numbers taken off a couple of files and
 * written down as starting points. A measurement that uncertain is entitled
 * to answer where nobody has spoken; it is not entitled to contradict
 * somebody who has. What that buys is worth more than the handful of
 * mis-flagged files it gives up: the blast radius of this change is exactly
 * the set of files that said nothing about themselves, which is a sentence
 * that can be reviewed and stood behind. It is also the reversible
 * direction. A file carrying a wrong flag is a problem its owner already had
 * and already knows how to fix; a file given a newly wrong answer is a
 * problem this code created, across a whole library at once, and the first
 * anybody would hear of it is subtitles behaving oddly.
 *
 * An absent `identity` is not an answer of "no". It is the classifier
 * declining to say: a track that reported no cue count, an image track, a
 * large text track that is either full or SDH and cannot be told apart from
 * counts alone. Those have to fall through to the flag and the title exactly
 * as they did before this release, or the majority of files that gain an
 * answer would be paid for by the minority that already had a title and were
 * already working.
 *
 * The title sits below the classification rather than beside the flag, and
 * that is the one place the classification does win: a track classified
 * `full` is not SDH however its title reads. The two are not the same kind
 * of claim. A container reserves its disposition bits for the file to say
 * what its tracks are, and setting one is a deliberate act with nothing else
 * it could mean; a title is free text that whichever tool last touched the
 * file wrote for its own reasons, and `English SDH` on a track is as likely
 * to be a release group's habit as a statement about the cues. Against that,
 * cues counted out of the track itself are the better evidence.
 */
/**
 * Which of the three said so, for the rules that have to tell somebody why.
 *
 * `looksForced` is this question with the answer thrown away, and it is the
 * right shape for the callers that only have to choose between tracks. It is
 * the wrong shape for the two that write into a file: a module explaining a
 * change it is about to make has to name the evidence it acted on, and a
 * module deciding whether a measurement is safe to write has to know it was
 * a measurement. Both used to assume the title, and on a library with no
 * track titles both said so in an empty pair of quotes.
 *
 * Both take the file's subtitle tracks as well as the one being asked about,
 * because one of the three answers cannot be given from a track alone. A
 * `forced` classification can be reached by measuring the track against the
 * largest subtitle track in the file, or by the bare floor of 150 cues with
 * nothing to compare against — and only the first is worth acting on. The
 * siblings are what tell the two apart, so they are a parameter rather than
 * something each caller remembers to check afterwards. A caller holding one
 * track and no file passes `[stream]`, which means "no siblings" and is an
 * honest answer rather than a convenience.
 */
export type ForcedEvidence = 'flag' | 'classification' | 'title'

export function whyForced(
  stream: SubtitleStream,
  fileSubtitles: readonly SubtitleStream[]
): ForcedEvidence | undefined {
  if (stream.disposition.forced) return 'flag'
  if (stream.identity === 'forced') {
    if (farShorterThanTheLargestTrack(stream, fileSubtitles)) return 'classification'
    /*
     * The floor answered on its own, which is not evidence anything may act
     * on: see `farShorterThanTheLargestTrack`. So the classification gets
     * out of the way and the track falls through to its title, which is
     * where it stood before the classifier existed. A title saying `forced`
     * was written by somebody and has never needed this check; what must not
     * happen is a track with no title at all being called forced because it
     * is short and alone.
     */
  } else if (stream.identity != null) {
    return undefined
  }
  const title = stream.title ?? ''
  return FORCED_TITLE_PATTERNS.some((pattern) => pattern.test(title)) ? 'title' : undefined
}

export function looksForced(stream: SubtitleStream, fileSubtitles: readonly SubtitleStream[]): boolean {
  return whyForced(stream, fileSubtitles) != null
}

export function looksSdh(stream: SubtitleStream): boolean {
  if (stream.disposition.hearingImpaired) return true
  if (stream.identity != null) return stream.identity === 'sdh'
  const title = stream.title ?? ''
  return SDH_TITLE_PATTERNS.some((pattern) => pattern.test(title))
}

/**
 * Whether a track is worth putting in front of anybody.
 *
 * The two predicates above are each one question, and their callers ask them
 * in pairs: "not forced and not SDH" is read as "an ordinary full track, fit
 * to come up on its own". That reading has a hole in it, and the
 * classification is what opens it. A track classified `junk` answers no to
 * both — it is not forced and it is not SDH — so without this it lands in
 * the bucket of tracks fit to be chosen, and a five-cue track can be made
 * somebody's default subtitle or moved to the front of their file. Worse on
 * the narrow population this release was careful about: a junk track titled
 * `Forced` is excluded today by the title pattern, and the classification
 * short-circuits that title, so it would be the arrival of the classifier
 * that made the track selectable. Hence a third question, asked where the
 * other two live rather than bolted onto each caller's filter chain, because
 * there are two callers today and the next one would not know to ask.
 *
 * `duplicate` is here too, on a weaker argument honestly stated: a duplicate
 * is a working track and skipping it is a preference rather than a repair.
 * The cost of being wrong about one is the viewer getting the other copy.
 * Being wrong about `junk` costs more, which is why the flags come first.
 *
 * A track the file has flagged `forced` or `hearing_impaired` is worth
 * offering whatever its cue count says, and this is the same precedence the
 * two predicates above keep: the file's own deliberate statement outranks a
 * measurement, and the measurement answers where the file said nothing. An
 * earlier version of this comment argued that no flag speaks to how many
 * cues a track holds, and that was wrong about the one flag it most needed
 * to be right about. `forced` says the track carries the signs and the
 * foreign lines, which *is* a handful of cues — a short forced track is not
 * a damaged track, it is what a forced track looks like, and the classifier
 * tests `JUNK_AT_MOST` before it tests forced, so without this line a real
 * signs track of five cues would be classified `junk` and dropped from the
 * running by the same filter expression in which `looksForced` had just
 * honoured its flag. One predicate obeying the file while its neighbour
 * overrules it is precisely what this release's precedence rule exists to
 * stop.
 *
 * `default` is deliberately not in that list, though it is the loudest
 * statement a file makes about a subtitle track. The callers here are the
 * rules that decide which track should be default; letting the current flag
 * argue for keeping itself would make the question unanswerable.
 *
 * And an unclassified track is worth offering, as ever: we skip what we know
 * is junk, never what we have not looked at.
 */
export function isWorthOffering(stream: SubtitleStream): boolean {
  if (stream.disposition.forced || stream.disposition.hearingImpaired) return true
  if (stream.identity == null) return true
  return stream.identity !== 'junk' && stream.identity !== 'duplicate'
}

/**
 * Work out the file's primary language — the language the content is "in".
 *
 * A language somebody typed onto the video track wins outright: they know
 * what the film is, and they have just said so. Otherwise the video stream's
 * own tag, since that is the file's explicit statement about the title. Only
 * then the audio tracks, preferring the language the user asked for when it
 * is present.
 */
export function resolvePrimaryLanguage(
  file: MediaFile,
  settings: AppSettings,
  edits?: MetadataEdit
): PrimaryLanguage {
  const video = videoStreams(file)[0]

  const byHand = video ? edits?.tracks?.[video.index]?.language : undefined
  if (byHand && !isUndefinedLanguage(byHand)) {
    return { language: normalizeLanguage(byHand), source: 'set-by-hand' }
  }

  if (video && !isUndefinedLanguage(video.language)) {
    return { language: normalizeLanguage(video.language), source: 'video-stream-tag' }
  }

  const audio = audioStreams(file).filter((s) => !isCommentaryTrack(s))
  const tagged = audio.filter((s) => !isUndefinedLanguage(s.language))

  const preferred = normalizeLanguage(settings.preferredAudioLanguage)
  if (tagged.some((s) => normalizeLanguage(s.language) === preferred)) {
    return { language: preferred, source: 'preferred-setting' }
  }

  if (tagged.length > 0) {
    const counts = new Map<string, number>()
    for (const stream of tagged) {
      const key = normalizeLanguage(stream.language)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    const [topLanguage, topCount] = ranked[0]
    // A clear majority is a real signal; a tie is not, so fall through to the
    // first track's language in that case.
    if (ranked.length === 1 || topCount > (ranked[1]?.[1] ?? 0)) {
      return { language: topLanguage, source: 'majority-audio' }
    }
    return { language: normalizeLanguage(tagged[0].language), source: 'first-audio' }
  }

  if (audio.length > 0) {
    return { language: normalizeLanguage(settings.assumeUndefinedIs), source: 'fallback' }
  }

  return { language: UNDEFINED_LANGUAGE, source: 'fallback' }
}

/** Rank audio tracks so the "best" one in a language can be picked as default. */
export function audioQuality(stream: AudioStream): number {
  const tier = audioCodecTier(stream.codec, stream.profile)
  const tierScore = tier === 'universal' ? 300 : tier === 'broad' ? 200 : tier === 'limited' ? 100 : 0
  // Prefer surround over stereo for the default track, but never at the cost of
  // compatibility — hence the tier weighting dominating.
  return tierScore + Math.min(stream.channels, 8) * 5
}

/**
 * What a track is called, in the only four names this app writes.
 *
 * MP4 keeps a name for every track in its `hdlr` box, and it is the name
 * editors and inspectors show. Every tool writes a different one — ffmpeg
 * writes `SoundHandler`, Handbrake writes the encoder settings, something
 * else writes the release name — so a library built over years has the same
 * track called four things.
 *
 * These are the names Apple's own files use. They say what the track is,
 * which is all a name here can honestly say: which track somebody wants is
 * decided by its language and its flags, both of which are fields of their
 * own, and a description written into the name is a second copy of those
 * facts that nothing keeps true.
 *
 * `chapter` is not a stream ffmpeg will address — chapters are written from
 * the container's chapter list rather than mapped — so that one is set by
 * the moov writer rather than on the command line.
 */
export const HANDLER_NAMES = {
  video: 'Video Track',
  audio: 'Sound Track',
  subtitle: 'Subtitle Track',
  chapter: 'Chapter Track'
} as const satisfies Record<string, string>
