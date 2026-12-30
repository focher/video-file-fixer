/**
 * Forced subtitle tracks that never got the flag saying so.
 */

import type { CheckModule } from '../framework.js'
import { whyForced, type ForcedEvidence } from '../../tracks.js'
import { forcedAgainstALargerTrack } from '../../subtitle-kind.js'
import type { SubtitleStream, TrackPlanChange } from '../../../types.js'

/** A track that should be flagged forced, and what said so. */
interface Candidate {
  stream: SubtitleStream
  evidence: Exclude<ForcedEvidence, 'flag'>
}

export const trackForcedSubtitle: CheckModule = {
  id: 'check.track-forced-subtitle',
  title: 'Forced subtitle flag',
  summary: 'Signs-and-songs tracks that are not flagged as forced',
  whatItDoes:
    'Finds subtitle tracks that are evidently forced — the short ones that translate signs, or the alien ' +
    'dialogue in an otherwise English film — but which never had the forced flag set. Plex uses that flag for ' +
    '"forced subtitles only", so without it the track is treated as a full subtitle track and never comes up ' +
    'when it should.',
  howItWorks:
    'Asks two things, in order. First what the app has worked out from the track’s own cues: a track far ' +
    'shorter than the largest subtitle track in the same file carries the signs and the foreign lines rather ' +
    'than the dialogue. That answer is only acted on where there is a larger track in the file to have ' +
    'measured it against, because the only subtitle track on a short episode is short as well, and flagging ' +
    'that one forced would make Plex hide it. Then the title, which is the older convention and the weaker ' +
    'evidence: titles saying forced, signs, songs, foreign parts or narrative are taken at their word. A ' +
    'track the file has already flagged is left alone — there is nothing to fix.',
  ifDisabled:
    'Forced tracks stay unflagged, so foreign dialogue in a film goes untranslated unless the viewer picks the ' +
    'track by hand.',
  raises: ['forced-subtitle-not-flagged'],

  run({ subtitles }) {
    // Tracks that are evidently forced but lack the flag: Plex uses the flag to
    // offer "forced subtitles only", so set it.
    const candidates: Candidate[] = []
    for (const stream of subtitles) {
      const evidence = whyForced(stream)
      // `flag` means the file already says so, and there is nothing here to
      // write; `undefined` means nothing says so at all.
      if (evidence == null || evidence === 'flag') continue
      /*
       * A classification is a measurement against thresholds taken off a
       * couple of files, and one of its answers is confident with nothing to
       * check itself against: below the floor, a track is called forced on
       * its own size alone. Writing the flag on that would hide the only
       * subtitle track of a twenty-minute episode, and the viewer would lose
       * their subtitles with nothing on screen to say why. A title says
       * `forced` because somebody wrote it, so it needs no such check.
       */
      if (evidence === 'classification' && !forcedAgainstALargerTrack(stream, subtitles)) continue
      candidates.push({ stream, evidence })
    }
    if (candidates.length === 0) return {}

    const changes: TrackPlanChange[] = candidates.map(({ stream, evidence }) => ({
      streamIndex: stream.index,
      kind: 'subtitle' as const,
      setForced: true,
      // Which of the two actually decided it. The old text named the title
      // whatever the answer came from, so on a library whose files carry no
      // track titles every row read `Title "" indicates a forced track`.
      reason:
        evidence === 'title'
          ? `Title "${stream.title ?? ''}" indicates a forced track`
          : 'Far shorter than the full subtitle track beside it, so it carries the signs and foreign lines'
    }))

    const byTitle = candidates.filter((candidate) => candidate.evidence === 'title').length
    const byCues = candidates.length - byTitle
    const one = candidates.length === 1
    // What actually decided it, said in the finding as well as in the
    // change: "why is this track being altered" deserves the real answer,
    // and since this release the answer is no longer always the title.
    const evidence =
      byTitle > 0 && byCues > 0
        ? `${byTitle} of these say forced or signs-only in their titles; the other ${byCues} ` +
          `${byCues === 1 ? 'is' : 'are'} far shorter than the full subtitle track in the same file.`
        : byTitle > 0
          ? `The title${one ? '' : 's'} say${one ? 's' : ''} forced, signs-only or foreign parts.`
          : `${one ? 'The track is' : 'The tracks are'} far shorter than the full subtitle track in the ` +
            'same file, which is what a track carrying only the signs and the foreign lines looks like.'

    return {
      signals: { trackChanges: changes },
      findings: [
        {
          code: 'forced-subtitle-not-flagged',
          severity: 'info',
          remedy: 'lossless',
          title: `${candidates.length} forced subtitle track${candidates.length === 1 ? '' : 's'} missing the forced flag`,
          detail:
            `${evidence} The forced disposition is not set, so Plex treats ` +
            `${one ? 'it as a full subtitle track' : 'them as full subtitle tracks'} and will not ` +
            `auto-select ${one ? 'it' : 'them'} for foreign dialogue.`,
          streamIndexes: candidates.map((candidate) => candidate.stream.index)
        }
      ]
    }
  }
}
