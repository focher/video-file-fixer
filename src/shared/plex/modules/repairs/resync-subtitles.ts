/**
 * Correcting subtitle timing against the audio, in the pass that is already
 * rewriting the file.
 */

import type { RepairModule } from '../framework.js'
import { isTextSubtitle } from '../../rules.js'
import type { TrackPlanChange } from '../../../types.js'

export const resyncSubtitles: RepairModule = {
  id: 'repair.resync-subtitles',
  title: 'Resync subtitles to the audio',
  summary: 'Corrects the timing of the subtitle tracks you asked to have measured',
  whatItDoes:
    'Finds where the speech actually is in the audio, compares it with where each text subtitle says the lines ' +
    'are, and shifts — or stretches, for the ones converted between film and PAL frame rates — whatever is out ' +
    'of step. The corrected timings are written into the track as the file is rewritten.',
  howItWorks:
    'Only the tracks something asked for are measured: the ones you tick in the Subtitles panel, and the ones a ' +
    'rule you wrote names. There is no setting that applies it to every repair, because the measurement reads ' +
    'the whole audio track from end to end — twenty seconds to a minute on a feature film, and far more on a ' +
    'file carrying dozens of tracks — whether or not anything turns out to be wrong. That is a cost worth ' +
    'paying when you have a file in mind and not worth paying on every file in a library. A track that turns ' +
    'out to be in step is left exactly as it was. Picture subtitles are never measured: there are no cue times ' +
    'in them to compare.',
  ifDisabled:
    'Subtitle timings are carried across as they are, and the Subtitles panel still resyncs a track on its own ' +
    'when you ask it to.',
  answers: ['custom'],

  run({ subtitles, state }) {
    const dropped = new Set(state.dropStreams)
    const asked = new Set(state.resyncSubtitles.map((stream) => stream.index))

    const wanted = subtitles.filter((stream) => {
      // There are no cue times in a picture subtitle to measure.
      if (!isTextSubtitle(stream.codec)) return false
      if (dropped.has(stream.index)) return false
      // Asked for, and nothing else. This used to read a setting that turned
      // it on for every repair; see `howItWorks` for why that is gone.
      return asked.has(stream.index)
    })
    if (wanted.length === 0) return {}

    const trackChanges: TrackPlanChange[] = wanted.map((stream) => ({
      streamIndex: stream.index,
      kind: 'subtitle',
      resync: true,
      reason: 'Timing measured against the audio and corrected if it is out of step'
    }))

    return {
      trackChanges,
      plan: { resyncSubtitles: wanted.map((stream) => stream.index) },
      actions: [
        {
          label: `Check the timing of ${wanted.length} subtitle track${wanted.length === 1 ? '' : 's'} against the audio`,
          detail:
            'Finding the speech reads the whole audio track, so this adds time to the repair whether or not ' +
            'anything turns out to need moving. A track already in step is written out unchanged.'
        }
      ]
    }
  }
}
