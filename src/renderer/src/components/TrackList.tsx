/**
 * The tracks in a file, and what can be done to the subtitle ones.
 *
 * It replaced a seven-column table, and two of those columns are worth saying
 * goodbye to properly.
 *
 * **Flags** carried a row of badges, of which `default` was on almost every
 * file and said the least: every film has a default audio track, so the badge
 * was noise everywhere and information nowhere. It is now a tick in a column
 * of its own at the left, where "which one plays" can be answered by looking
 * down rather than by reading.
 *
 * **Planned change** repeated, per track, what the repair was going to do —
 * inside a panel you had to open to see it. Those lines now sit in the list's
 * own Proposed action column, where they are visible before you commit to
 * anything, which is when they matter.
 *
 * What the subtitle rows gain is the two things anybody opens this panel to
 * do: put a track back in time with the audio, and translate one. Both act on
 * the track in the file and write the result back into it.
 */

import { useState } from 'react'
import type {
  AnalysisResult,
  AppSettings,
  AudioStream,
  MediaStream,
  SubtitleStream,
  SubtitleTrackKind,
  VideoStream
} from '@shared/types.js'
import LanguagePicker from './LanguagePicker.js'
import { languageName } from '@shared/languages.js'
import { translationTargets } from '@shared/subtitles/models.js'
import { formatLevel, isTextSubtitle } from '@shared/plex/rules.js'
import { believableCueCount } from '@shared/plex/subtitle-kind.js'
import { formatBitrate } from '../format.js'
import { CheckIcon, PlusIcon, SyncIcon, TranslateIcon } from './icons.js'

function describe(stream: MediaStream): string {
  switch (stream.kind) {
    case 'video': {
      const video = stream as VideoStream
      const bits: string[] = [`${video.width}×${video.height}`]
      if (video.profile) bits.push(video.profile)
      if (video.level) bits.push(`L${formatLevel(video.level)}`)
      if (video.bitDepth && video.bitDepth > 8) bits.push(`${video.bitDepth}-bit`)
      if (video.chromaSubsampling && video.chromaSubsampling !== '4:2:0') bits.push(video.chromaSubsampling)
      if (video.frameRate) bits.push(`${video.frameRate.toFixed(3).replace(/\.?0+$/, '')} fps`)
      if (video.isInterlaced) bits.push('interlaced')
      if (video.dolbyVisionProfile != null) bits.push(`Dolby Vision ${video.dolbyVisionProfile}`)
      else if (video.isHdr) bits.push('HDR')
      return bits.join(' · ')
    }
    case 'audio': {
      const audio = stream as AudioStream
      const bits: string[] = []
      if (audio.profile) bits.push(audio.profile)
      bits.push(audio.channelLayout ?? `${audio.channels}ch`)
      if (audio.bitRate) bits.push(formatBitrate(audio.bitRate))
      return bits.join(' · ')
    }
    case 'subtitle': {
      // A subtitle's format is not something to decide about here. `subrip`
      // against `ass` against `hdmv_pgs_subtitle` is a fact about how the
      // words are stored, and what to do about a format Plex cannot use is
      // already decided and shown as a line in Proposed action — so repeating
      // it here is a column of jargon that answers a question nobody is
      // asking of this panel.
      //
      // Picture subtitles keep one word, because it is the reason the row has
      // no buttons on it: there is no text in them to retime or translate.
      // Except where the identity is about to say `no text to read`, which
      // is the same fact in more words — the row said `picture · no text to
      // read` and nobody needs telling twice.
      const subtitle = stream as SubtitleStream
      const bits: string[] = []
      if (subtitle.isImageBased && subtitle.identity != null) bits.push('picture')
      bits.push(identityWords(subtitle))
      // The same zero the classifier refuses, refused by asking the
      // classifier: an empty `nb_frames` reaches the app as `0` rather than
      // as "the container did not say", and "0 cues" printed under a track
      // full of subtitles is the app stating something false about
      // somebody's file.
      const cues = believableCueCount(subtitle)
      if (cues != null) bits.push(`${cues.toLocaleString()} cues`)
      return bits.join(' · ')
    }
    default:
      return stream.codecLongName ?? ''
  }
}

/** The five things a subtitle track can turn out to be, as a reader reads them. */
const IDENTITY_WORDS: Record<SubtitleTrackKind, string> = {
  junk: 'junk',
  duplicate: 'duplicate',
  forced: 'forced',
  sdh: 'SDH',
  full: 'full'
}

/**
 * What the app has worked out this track is for, in words it has earned.
 *
 * Read off the track, never computed here. The classification is one field
 * with one writer, and a panel that ran the classifier itself would be a
 * second answer to the same question — which is exactly how the row and the
 * repair come to disagree about what a track is.
 *
 * Three of these say "we do not know", and they are not the same sentence,
 * because what a person should do about them differs:
 *
 * - **`likely forced`** and the rest of the `counted` answers. The cue count
 *   says the track is the size a forced track is, or too small to hold
 *   anything; nothing has read a word of it. That is worth showing and it is
 *   not worth stating flatly, because a count cannot tell a full track from
 *   an SDH one and this release is careful about the difference.
 * - **`not read yet`** — a text track nothing has opened. A repair that
 *   reads the words settles it, and this says so without promising when.
 *   A track whose container reported no cue count is in here too rather
 *   than in a state of its own: the words settle that one as well, because
 *   the classifier falls back on the cues it parsed when the container
 *   offered no number, so there is nothing a person could usefully do
 *   differently about the two.
 * - **`no text to read`** — a PGS or VobSub track nothing has placed. There
 *   is no text in a picture of words, so no repair will ever settle it and
 *   this must not read like the one above. Showing the two the same way
 *   invites somebody to run a repair that cannot help, and then to run it
 *   again. It also stands in for the word `picture` rather than beside it:
 *   the two say one thing, and a row that said `picture · no text to read`
 *   said it twice. A picture track the cue counts *did* place keeps the
 *   word, since `likely forced` on its own would not say which kind of
 *   track it is.
 */
function identityWords(stream: SubtitleStream): string {
  if (stream.identity == null) return stream.isImageBased ? 'no text to read' : 'not read yet'
  const name = IDENTITY_WORDS[stream.identity]
  // "Read" does not promise this track's own cues were read — the yardstick
  // it was measured against counts — so the word that marks the difference
  // sits on the cheaper answer rather than claiming anything for this one.
  return stream.identityConfidence === 'read' ? name : `likely ${name}`
}

/** The flags worth naming once `default` has become a tick. */
function otherFlags(stream: MediaStream): string[] {
  const flags: string[] = []
  if (stream.disposition.forced) flags.push('forced')
  if (stream.disposition.commentary) flags.push('commentary')
  if (stream.disposition.hearingImpaired) flags.push('SDH')
  if (stream.disposition.visualImpaired) flags.push('AD')
  return flags
}

export interface TrackListProps {
  result: AnalysisResult
  settings: AppSettings
  /** Retime this subtitle against the audio and write it back into the film. */
  onResync?: (streamIndex: number) => void
  /** Translate this subtitle into `language` and add it to the film. */
  onTranslate?: (streamIndex: number, language: string) => void
  /** Open the panel that finds one online or writes one from the audio. */
  onAddSubtitle?: () => void
  /** Stream indexes with something running on them. */
  busy?: Set<number>
}

export default function TrackList(props: TrackListProps): React.JSX.Element {
  const streams = props.result.file.streams.filter((stream) => stream.kind !== 'data')
  return (
    <div className="tracks">
      {streams.map((stream) => (
        <TrackRow
          key={stream.index}
          stream={stream}
          languages={translationTargets(
            stream.language,
            props.settings.preferredSubtitleLanguage,
            props.settings.subtitleSearchLanguages ?? []
          )}
          preferredLanguages={props.settings.preferredLanguages}
          busy={props.busy?.has(stream.index) ?? false}
          onResync={props.onResync}
          onTranslate={props.onTranslate}
        />
      ))}

      <button className="track-add" onClick={props.onAddSubtitle} disabled={!props.onAddSubtitle}>
        <PlusIcon />
        Add a subtitle track
      </button>
    </div>
  )
}

function TrackRow({
  stream,
  languages,
  preferredLanguages,
  busy,
  onResync,
  onTranslate
}: {
  stream: MediaStream
  languages: string[]
  preferredLanguages: readonly string[]
  busy: boolean
  onResync?: (streamIndex: number) => void
  onTranslate?: (streamIndex: number, language: string) => void
}): React.JSX.Element {
  // Already narrowed to this track: see `translationTargets`.
  const options = languages

  /*
   * The choice is derived rather than stored, and only remembered once it is
   * made. `useState(languages[0])` read the list on the first render and never
   * looked again, so a language added in Settings never appeared, and a list
   * that arrived empty left the selection stuck on nothing for ever.
   */
  const [chosen, setChosen] = useState<string>()
  const target = chosen && options.includes(chosen) ? chosen : (options[0] ?? '')

  const flags = otherFlags(stream)
  // Only a text subtitle can be measured against speech or translated: there
  // are no words in a picture of words to work with.
  const actionable = stream.kind === 'subtitle' && isTextSubtitle(stream.codec)

  return (
    <div className={`track${busy ? ' busy' : ''}`}>
      {/* The facts travel together, so they wrap as one and the controls stay
          whole rather than being cut off by a narrow panel. */}
      <span className="track-facts">
        <span className="track-default" title={stream.disposition.default ? 'Plays without being chosen' : undefined}>
          {stream.disposition.default ? <CheckIcon /> : null}
        </span>
        <span className="track-kind">{stream.kind}</span>
        {stream.kind === 'subtitle' ? null : <span className="track-codec">{stream.codec}</span>}
        <span className="track-language">{languageName(stream.language)}</span>
        <span className="track-detail">
          {describe(stream)}
          {stream.title ? <span className="track-title">“{stream.title}”</span> : null}
          {flags.length > 0 ? <span className="track-flags">{flags.join(' · ')}</span> : null}
        </span>
      </span>

      <span className="track-actions">
        {actionable ? (
          <>
            <button
              className="icon-button"
              disabled={busy || !onResync}
              onClick={() => onResync?.(stream.index)}
              aria-label={`Resync track ${stream.index} to the audio`}
              title="Put this track back in time with the audio"
            >
              <SyncIcon />
            </button>
            <span className="track-translate">
              {/*
                With nothing to offer, the picker is left out rather than
                rendered with one dead entry in it, and the button says where
                to add languages. A control that opens on a single choice reads
                as broken, and it was.
              */}
              {options.length > 0 ? (
                <LanguagePicker
                  value={target}
                  disabled={busy}
                  label={`Language to translate track ${stream.index} into`}
                  preferred={preferredLanguages}
                  only={options}
                  onChange={setChosen}
                />
              ) : null}
              <button
                className="icon-button"
                disabled={busy || !onTranslate || !target}
                onClick={() => onTranslate?.(stream.index, target)}
                aria-label={`Translate track ${stream.index}`}
                title={
                  target
                    ? `Translate this track into ${languageName(target)} and add it to the film`
                    : 'Add the languages you want under Settings → Subtitles → Also look for'
                }
              >
                <TranslateIcon />
              </button>
            </span>
          </>
        ) : null}
      </span>
    </div>
  )
}
