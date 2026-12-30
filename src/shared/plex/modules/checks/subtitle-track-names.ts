/**
 * Saying what each subtitle track is, in the file itself.
 *
 * Every other subtitle rule in this app *reads* what a track is. This one
 * writes it down, and it is the first rule with an opinion about what a track
 * should be called. That is a different kind of act and it is treated as one.
 *
 * A name travels. It is what Plex and Infuse show in the subtitle menu, it is
 * what a different library reads when the file is matched again, and it is
 * what this app's own title patterns read back on the next scan. So a name
 * written wrongly is not a line in a panel that can be corrected later: it is
 * a statement the next reader takes as the file's own. That asymmetry — a
 * missing name costs a menu entry saying `English`, a wrong one costs
 * somebody the right subtitles — decides every judgement below. Where the
 * evidence is short, nothing is written.
 *
 * Which is why two of the five answers are written and two are not. `forced`
 * and `junk` are about size, and a cue count settles size; `sdh` and `full`
 * are about what the cues *say*, and nothing short of the words can tell them
 * apart, because an SDH track is a full track with the sounds added. A track
 * the classifier has not settled is therefore not named `English` on the
 * chance that it is ordinary — it is put on the list of tracks whose words
 * are worth reading, and named once something has read them.
 *
 * And it ships switched off, which is not a hedge about whether it is right.
 * Nothing in this library carries a track name, so switched on it would have
 * an opinion about every file at once — and a name is not a fixed-width
 * field, so acting on that opinion rewrites the file. A rule that arrives
 * uninvited and asks to rewrite a library is a rule whose rows get ignored,
 * along with the rows beneath it.
 */

import type { CheckModule } from '../framework.js'
import { isUndefinedLanguage, languageName, normalizeLanguage } from '../../../languages.js'
import { isTextSubtitle } from '../../rules.js'
import { forcedAgainstALargerTrack } from '../../subtitle-kind.js'
import { effectiveLanguage } from './track-language.js'
import type { Finding, SubtitleStream, SubtitleTrackKind, TrackPlanChange } from '../../../types.js'

/**
 * The name a track of this kind gets, in the language it is in.
 *
 * Plain, and deliberately in the form this app's own `looksSdh` and
 * `looksForced` already match: the app has to be able to read back what it
 * writes, or the next scan would see a named track and have no idea what the
 * name meant. They are also what Plex and Infuse show, which is the other
 * half of the same requirement — a name nobody recognises is decoration.
 */
function nameFor(kind: 'forced' | 'sdh' | 'full', language: string): string {
  const base = languageName(language)
  if (kind === 'forced') return `${base} (Forced)`
  if (kind === 'sdh') return `${base} (SDH)`
  return base
}

/**
 * Whether the file itself has already said what this track is.
 *
 * A disposition flag is a deliberate act with nothing else it could mean, and
 * this release's precedence rule is that such a statement outranks a
 * measurement against thresholds taken off a couple of files. So where the
 * two disagree, nothing is written — not the file's answer, and not ours.
 */
function fileDisagrees(stream: SubtitleStream, identity: SubtitleTrackKind): boolean {
  if (stream.disposition.forced && identity !== 'forced') return true
  if (stream.disposition.hearingImpaired && identity !== 'sdh') return true
  return false
}

export const subtitleTrackNames: CheckModule = {
  id: 'check.subtitle-track-names',
  title: 'Name the subtitle tracks',
  summary: 'Writes what each subtitle track is into the track itself',
  whatItDoes:
    'Gives each subtitle track a name saying what it is — English, English (SDH), English (Forced) — and ' +
    'sets the forced and hearing-impaired flags to match, so that a client picking a track has something to ' +
    'go on. It also leaves out the tracks that hold nothing: the handful of stray cues some encoders leave ' +
    'behind, and a track that turns out to be a second copy of one already in the file. It is switched off ' +
    'to begin with, and should stay that way until you want it: almost no file carries a track name, so ' +
    'switching this on has an opinion about nearly every file in a library at once — and a name, unlike a ' +
    'language tag or a flag, is not a fixed-width field, so writing one means the whole file is written ' +
    'again rather than edited where it lies.',
  howItWorks:
    'Works from what the track is for, which the app decides from the cues themselves rather than from a ' +
    'name the file may not have. Cue counts alone are enough to recognise a forced track and an empty one, ' +
    'but not to tell an ordinary track from a hearing-impaired one — those are the same size — so a track ' +
    'that cannot be placed is not given a plain name on the chance that it is ordinary. Its words are read ' +
    'instead, during a repair the file is having anyway, and the name lands on the repair after that: the ' +
    'full set of names can take two runs. A forced name is only written where the track was measured ' +
    'against a larger subtitle track in the same file, because the alternative is flagging the only ' +
    'subtitle track on a short episode as forced, which makes Plex hide it. A track the file has already ' +
    'flagged is taken at its word, and a track with no language tag is left to the language rules.',
  ifDisabled:
    'Subtitle tracks keep whatever names they have, which in most libraries is none at all, and the client ' +
    'subtitle menu shows a list of identical entries. Nothing is dropped and no flag is changed.',
  // Opt-in, and not because the rule is doubtful: it is true of nearly every
  // file in a library at once, and acting on it rewrites each of them. See
  // `whatItDoes`, and `startsOff` on the module description.
  startsOff: true,
  raises: ['subtitle-tracks-unnamed'],

  run({ subtitles, state }) {
    if (subtitles.length === 0) return {}

    const dropped = new Set(state.dropStreams)
    const live = subtitles.filter((stream) => !dropped.has(stream.index))

    const changes: TrackPlanChange[] = []
    const named: string[] = []
    const leftOut: number[] = []
    const toRead: number[] = []

    for (const stream of live) {
      const identity = stream.identity

      if (identity == null) {
        // Undecided, which is most tracks until something has read them. A
        // bitmap has no words to read, so asking for one buys nothing.
        if (isTextSubtitle(stream.codec)) toRead.push(stream.index)
        continue
      }

      if (identity === 'junk' || (identity === 'duplicate' && stream.identityConfidence === 'read')) {
        // A flagged track is kept whatever its size says, for the reason
        // `isWorthOffering` keeps it: `forced` means a handful of cues, so a
        // real signs track and an empty one look alike from here, and only
        // one of them is the file's own statement about itself.
        if (stream.disposition.forced || stream.disposition.hearingImpaired) continue
        leftOut.push(stream.index)
        changes.push({
          streamIndex: stream.index,
          kind: 'subtitle',
          drop: true,
          reason:
            identity === 'junk'
              ? 'Too few cues in this track to be subtitles for anything'
              : 'The same cues as an earlier track in the same language'
        })
        continue
      }

      // A `duplicate` the words did not confirm, which nothing can produce
      // today: the classifier may only reach `duplicate` by reading a track,
      // and a count alone may never cost somebody a track. Left alone rather
      // than named, because a copy is not a kind of subtitle track.
      if (identity === 'duplicate') continue

      if (fileDisagrees(stream, identity)) continue

      const language = normalizeLanguage(effectiveLanguage(stream, state.trackChanges))
      // A track nobody has said the language of cannot be named in it. The
      // language rules are what fill that in, and a file where they have
      // nothing to go on is a file to leave alone.
      if (isUndefinedLanguage(language)) continue

      if (identity === 'forced' && !stream.disposition.forced && !forcedAgainstALargerTrack(stream, subtitles)) {
        // Nothing larger in the file to have measured it against, so the
        // floor answered on its own. See `forcedAgainstALargerTrack`: that is
        // the one count-confident answer that can cost a viewer their only
        // subtitle track, and it is not written.
        continue
      }

      const title = nameFor(identity, language)
      const wantsName = (stream.title ?? '') !== title
      const wantsForced = identity === 'forced' && !stream.disposition.forced
      const wantsHearingImpaired = identity === 'sdh' && !stream.disposition.hearingImpaired
      if (!wantsName && !wantsForced && !wantsHearingImpaired) continue

      named.push(title)
      changes.push({
        streamIndex: stream.index,
        kind: 'subtitle',
        ...(wantsName ? { setTitle: title } : {}),
        ...(wantsForced ? { setForced: true } : {}),
        ...(wantsHearingImpaired ? { setHearingImpaired: true } : {}),
        reason:
          identity === 'forced'
            ? 'Far shorter than the full subtitle track beside it, so it carries the signs and foreign lines'
            : identity === 'sdh'
              ? 'Its own cues describe sounds and name speakers, so it is a hearing-impaired track'
              : 'Its own cues are dialogue, so it is an ordinary full subtitle track'
      })
    }

    if (changes.length === 0 && toRead.length === 0) return {}

    const findings: Finding[] = [
      {
        code: 'subtitle-tracks-unnamed',
        severity: 'info',
        // Nothing is written when the only thing to do is read the words, so
        // nothing may be promised either: that read happens on a pass this
        // file is having for other reasons, and the names land on the repair
        // after it.
        remedy: changes.length > 0 ? 'lossless' : 'none',
        title:
          named.length > 0
            ? `${named.length} subtitle track${named.length === 1 ? '' : 's'} can say what ${named.length === 1 ? 'it is' : 'they are'}`
            : leftOut.length > 0
              ? `${leftOut.length} subtitle track${leftOut.length === 1 ? ' holds' : 's hold'} nothing worth keeping`
              : 'The subtitle tracks do not say what they are',
        detail: [
          named.length > 0 ? `To be named: ${named.join(', ')}.` : undefined,
          leftOut.length > 0
            ? `${leftOut.length} track${leftOut.length === 1 ? '' : 's'} left out: either too few cues to be ` +
              'subtitles for anything, or a second copy of a track already in the file.'
            : undefined,
          toRead.length > 0
            ? `${toRead.length} track${toRead.length === 1 ? ' cannot' : 's cannot'} be placed by counting cues — ` +
              'an ordinary track and a hearing-impaired one are the same size. Their words are read during the ' +
              'next repair this file has, and the names follow on the one after that.'
            : undefined
        ]
          .filter((line): line is string => line != null)
          .join(' '),
        streamIndexes: [...leftOut, ...toRead, ...changes.map((change) => change.streamIndex)].filter(
          (index, at, all) => all.indexOf(index) === at
        )
      }
    ]

    return { findings, signals: { trackChanges: changes, readSubtitleText: toRead } }
  }
}
