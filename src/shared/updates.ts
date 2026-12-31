/**
 * Whether there is a newer release, and whether now is a moment to take it.
 *
 * The checking and installing are the updater plugin's; what lives here is the
 * decision, because the decision is the part that can be wrong in a way that
 * costs somebody a film. Installing an update means replacing the binary and
 * relaunching, and this app spends most of its working life inside a job that
 * must not be interrupted: a repair has moved the original aside, is writing
 * a copy into a scratch folder, and will put the original back only if it
 * either finishes or fails cleanly. Killing it between those two leaves a
 * film in a temporary name under a folder the user did not choose.
 *
 * So the install is gated, and the gate is a pure function over the two
 * queues. Pure so the reason can be shown on the button rather than guessed
 * at, and so the cases can be tested without a window, a plugin or a release.
 */

import type { IntakeItem } from './intake/types.js'
import type { Job } from './types.js'

/** What the updater found, in the few fields the UI shows. */
export interface UpdateOffer {
  version: string
  /** Publication date, as the manifest gives it; absent on an old manifest. */
  date?: string
  notes?: string
}

/**
 * Where the check and the install have got to.
 *
 * `ready` is its own state rather than a flag on `available` because the
 * difference matters to the person reading it: before, the next click costs
 * a download over whatever connection they have; after, it costs a relaunch.
 */
export type UpdateState =
  | { kind: 'unknown' }
  | { kind: 'checking' }
  | { kind: 'current' }
  | { kind: 'available'; offer: UpdateOffer }
  | { kind: 'downloading'; offer: UpdateOffer; fraction?: number }
  | { kind: 'ready'; offer: UpdateOffer }
  | { kind: 'failed'; problem: string }

/**
 * The stages of an arrival that must not be interrupted.
 *
 * The same three that a dismiss rule refuses, and for the same reason: they
 * are work in flight with a part-written file behind them. `waiting` and
 * `identifying` are not — nothing is on disk yet that a restart would strand
 * — and `done`, `held` and `failed` are over.
 */
const BUSY_STAGES = new Set(['converting', 'checking', 'placing'])

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

/**
 * Why the update cannot be installed this second, or nothing if it can.
 *
 * Phrased as the reason rather than a boolean so the button can say it. A
 * disabled control with no explanation is the thing people file bugs about,
 * and here the explanation is also the answer to "what do I do about it":
 * wait, or stop the queue.
 *
 * Running work is named before waiting work, because a running repair is why
 * somebody has to wait minutes and a queued one is why they have to clear the
 * queue — different actions, and the first is the one they cannot take.
 */
export function busyReason(jobs: readonly Job[], arrivals: readonly IntakeItem[] = []): string | undefined {
  const running = jobs.filter((job) => job.state === 'running').length
  const queued = jobs.filter((job) => job.state === 'queued').length
  const converting = arrivals.filter((item) => BUSY_STAGES.has(item.stage)).length

  if (running > 0) {
    const also = queued > 0 ? `, and ${plural(queued, 'more is', 'more are')} waiting` : ''
    return `${plural(running, 'repair is', 'repairs are')} running${also}`
  }
  if (converting > 0) {
    return `${plural(converting, 'arrival is', 'arrivals are')} part-way through the conveyor`
  }
  if (queued > 0) {
    return `${plural(queued, 'repair is', 'repairs are')} waiting in the queue`
  }
  return undefined
}

/** Whether the install may go ahead right now. */
export function canInstall(
  state: UpdateState,
  jobs: readonly Job[],
  arrivals: readonly IntakeItem[] = []
): boolean {
  if (state.kind !== 'available' && state.kind !== 'ready') return false
  return busyReason(jobs, arrivals) === undefined
}

/**
 * The one line the About panel shows about updates.
 *
 * Every state says something. "Up to date" is worth printing: a panel that
 * shows nothing when there is nothing cannot be told apart from one whose
 * check silently failed, and the whole point of putting this on screen is
 * that somebody can tell.
 */
export function describeUpdate(state: UpdateState): string {
  switch (state.kind) {
    case 'unknown':
      return 'Not checked yet'
    case 'checking':
      return 'Checking for an update…'
    case 'current':
      return 'This is the newest release'
    case 'available':
      return `${state.offer.version} is available`
    case 'downloading':
      return state.fraction == null
        ? `Downloading ${state.offer.version}…`
        : `Downloading ${state.offer.version}… ${Math.round(state.fraction * 100)}%`
    case 'ready':
      return `${state.offer.version} is ready — restart to finish`
    case 'failed':
      return `Could not check: ${state.problem}`
  }
}
