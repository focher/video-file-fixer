/**
 * Giving the file the name the pattern asks for.
 *
 * The smallest repair there is, and the only one that reads no part of the
 * file: the name changes and not a byte moves. It is a repair all the same,
 * because Plex matches on names, and a file called
 * `the.movie.2019.1080p.x264-GROUP.mkv` is one the server has to be told
 * about rather than one it recognises.
 *
 * **It asks for no strategy, on purpose.** Every other repair says the least
 * the run has to be — a stream copy, a re-encode — and the strongest answer
 * wins. This one says nothing, so a file whose name is the only thing wrong
 * keeps a plan of `none` and is renamed where it lies instead of being
 * rewritten. A file that is being rewritten anyway gets the name as part of
 * that, in the same step, for nothing.
 */

import type { RepairModule } from '../framework.js'

export const renameToPattern: RepairModule = {
  id: 'repair.rename-to-pattern',
  title: 'Rename to match the pattern',
  summary: 'Renames a file to the Output pattern — the name only, nothing copied',
  whatItDoes:
    'Gives the file the name your pattern asks for. Nothing inside it is read, copied or rewritten: this is ' +
    'the same operation as renaming it in Finder or Explorer, and takes about as long.',
  howItWorks:
    'The name comes from the pattern under Settings → Output, filled in from what the file says about itself. ' +
    'When a file needs nothing else, the rename is all that happens and the file is never opened. When it is ' +
    'being repaired anyway, the repaired file is written under the new name and the rename costs nothing ' +
    'extra.',
  ifDisabled:
    'Files keep the names they have. A repair run for another reason still writes the result under the ' +
    'pattern’s name, because that is where the repair is written to.',
  answers: ['naming-mismatch'],

  run({ state }) {
    if (!state.rename) return {}
    return {
      // No `strategy`: see above. The plan stays as light as it was.
      plan: { rename: state.rename },
      actions: [
        {
          label: `Rename to “${state.rename.to}”`,
          detail:
            'The name only. No part of the file is read or written, so this costs nothing however large the ' +
            'file is.'
        }
      ]
    }
  }
}
