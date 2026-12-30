/**
 * Writing the corrected language tags, track flags and track names.
 */

import type { RepairModule } from '../framework.js'
import { languageName } from '../../../languages.js'
import { tallyTrackChanges } from '../../track-changes.js'

export const fixTrackMetadata: RepairModule = {
  id: 'repair.fix-track-metadata',
  title: 'Fix track languages, flags and names',
  summary: 'Writes the language tags, flags and track names the checks worked out',
  whatItDoes:
    'Carries out what the track checks decided: the language tags that were missing or written in a form no ' +
    'player matches, the default, forced and hearing-impaired flags that decide what plays and what comes up ' +
    'when nobody chooses, and the names saying what each track is where a check worked one out. The streams ' +
    'themselves are copied untouched, so none of this re-encodes anything. What it costs depends on which of ' +
    'them is being written: a language tag and a default flag are fixed-width fields that can be edited in ' +
    'the file where it lies, while a track name, a forced flag and a hearing-impaired flag all need room the ' +
    'header does not have, so any of those three means the file is written out again in full.',
  howItWorks:
    'Collects every change the language, default-audio, default-subtitle, forced-subtitle and subtitle-name ' +
    'checks produced and writes them in one pass. Each change carries its own reason, listed in the plan ' +
    'before anything is written, so there is no mystery about why a flag moved or where a name came from.',
  ifDisabled:
    'The checks still report what is wrong with the track metadata, but nothing is corrected — the file comes ' +
    'back with the same tags, flags and names it went in with.',
  answers: [
    'language-missing',
    'language-nonstandard',
    'default-audio-missing',
    'default-audio-multiple',
    'default-audio-language-mismatch',
    'default-subtitle-multiple',
    'default-subtitle-unwanted',
    'default-subtitle-language-mismatch',
    'subtitle-image-default',
    'forced-subtitle-not-flagged',
    'subtitle-tracks-unnamed'
  ],

  run({ primary, state, trackChanges }) {
    // The live list, not `state.trackChanges`. The subtitle-default repair
    // withdraws itself on MP4, and counting the check's original list meant a
    // file with nothing left to do still listed a flag fix in its plan and was
    // then skipped as already Plex-ready.
    const changes = trackChanges
    if (changes.length === 0) return {}

    // Counted from the one enumeration of what a change can carry, so that a
    // flag or a name added to the type cannot go unmentioned here. It has
    // happened twice: the comment above records the first, and the
    // hearing-impaired flag was the second — a change carrying only that one
    // listed no action at all, which is the same bug wearing a newer field.
    const { languages, names, flags } = tallyTrackChanges(changes)
    const parts: string[] = []
    if (languages > 0) parts.push(`${languages} language tag${languages === 1 ? '' : 's'}`)
    if (flags > 0) parts.push(`${flags} track flag${flags === 1 ? '' : 's'}`)
    if (names > 0) parts.push(`${names} track name${names === 1 ? '' : 's'}`)
    // Changes that only drop a track are another module's line to write, and
    // "Fix " on its own is not a sentence.
    if (parts.length === 0) return {}

    return {
      actions: [
        {
          label: `Fix ${parts.join(' and ')}`,
          detail:
            state.defaultAudioLanguage != null
              ? `Default audio becomes the ${languageName(state.defaultAudioLanguage)} track, matching the ` +
                `video's language (${languageName(primary.language)}).`
              : 'Track metadata is corrected so clients select predictably.'
        }
      ]
    }
  }
}
