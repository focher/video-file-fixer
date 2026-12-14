/**
 * Finding out what the file is, so that the rest of the repair can proceed.
 *
 * This is the repair that used to be a human being. A naming pattern is filled
 * in from what the file says about itself; a file that says nothing cannot be
 * named; so the first run renamed nothing, somebody opened Identify, searched,
 * picked, applied, and queued the file again to get the rename. Every step of
 * that except the picking was work the app could do, and the picking is only
 * needed when there is something to pick between.
 *
 * **It asks for no strategy**, exactly like `rename-to-pattern` and for the
 * same reason: a file that needs identifying does not thereby need rewriting.
 * What it sets is `lookup` on the plan, and that is a request, not a result.
 *
 * The search itself is deliberately not here. A check and a repair are pure
 * and synchronous — they are run over a whole library during a scan, many
 * times, and nothing in them may reach the network. The lookup happens on the
 * way into the queue, before the job exists, which is also the only place it
 * *can* usefully happen: whatever it finds has to be in the plan's tags before
 * the name is worked out, or the file is tagged in one pass and renamed in the
 * next. See `auto-metadata`.
 */

import type { RepairModule } from '../framework.js'

export const lookUpMetadata: RepairModule = {
  id: 'repair.look-up-metadata',
  title: 'Look up what the file is',
  summary: 'Searches for a file that does not say what it is, so your pattern can name it',
  whatItDoes:
    'Looks a file up on your metadata service when your naming pattern needs something the file does not ' +
    'carry — a title, a year, a series. What comes back is written into the file and the file is named from ' +
    'it, in the same repair, so identifying and renaming are one pass rather than two.',
  howItWorks:
    'The search terms come from the file name, the same ones Edit metadata would start with, and the answer ' +
    'is taken only when there is nothing left to choose between: the service matched the file itself, or ' +
    'the year in the name agrees with the year of the result, or there was exactly one result. Anything ' +
    'less certain writes nothing — the job records what it found and why it stopped, and Edit metadata is ' +
    'where you settle it. Every job that does look something up records what it matched and why.',
  ifDisabled:
    'A file that does not say what it is keeps its name, and the job says the pattern could not be filled ' +
    'in. Edit metadata still looks it up by hand.',
  answers: ['naming-needs-lookup'],

  run({ state }) {
    if (!state.needsLookup) return {}
    return {
      // No `strategy`: see above. Nothing about the file is being rewritten
      // on the strength of not knowing what it is.
      plan: { lookup: true },
      actions: [
        {
          label: 'Look up what this file is',
          detail:
            'Your naming pattern needs something the file does not carry. This searches for it, writes in ' +
            'what comes back, and names the file from it — and writes nothing at all if the answer is in ' +
            'any doubt.'
        }
      ]
    }
  }
}
