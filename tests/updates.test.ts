/**
 * The gate on installing an update.
 *
 * Installing replaces the binary and restarts the process. This app spends
 * most of its working life inside a job that must not be interrupted: the
 * original has been moved aside, a copy is being written into a scratch
 * folder, and the original goes back only if the job either finishes or
 * fails cleanly. Killing it between those two strands a film under a
 * temporary name in a folder nobody chose.
 *
 * So these are not tests about a button being grey. They are tests about the
 * one condition under which this feature can destroy something.
 */

import { describe, expect, it } from 'vitest'
import type { IntakeItem, IntakeStage } from '../src/shared/intake/types.js'
import type { Job } from '../src/shared/types.js'
import { busyReason, canInstall, describeUpdate, type UpdateState } from '../src/shared/updates.js'

function job(state: Job['state']): Job {
  return {
    id: `job-${state}-${Math.random()}`,
    sourcePath: '/in/Film.mkv',
    outputPath: '/out/Film.mp4',
    strategy: 'remux',
    mode: 'safe-remux',
    state,
    progress: { fraction: 0 },
    command: [],
    log: []
  } as unknown as Job
}

function arrival(stage: IntakeStage): IntakeItem {
  return {
    id: `in-${stage}`,
    sourcePath: `/watch/${stage}.mkv`,
    fileName: `${stage}.mkv`,
    watchRoot: '/watch',
    seenAt: 0,
    stage,
    since: 0,
    note: '',
    log: []
  }
}

const OFFER = { version: '1.1.0' }
const AVAILABLE: UpdateState = { kind: 'available', offer: OFFER }

describe('what stops an update installing', () => {
  it('a running repair, which is the case that would lose a film', () => {
    expect(busyReason([job('running')])).toBe('1 repair is running')
    expect(canInstall(AVAILABLE, [job('running')])).toBe(false)
  })

  it('a repair still waiting in the queue', () => {
    expect(busyReason([job('queued')])).toBe('1 repair is waiting in the queue')
    expect(canInstall(AVAILABLE, [job('queued')])).toBe(false)
  })

  it('an arrival part-way through the conveyor', () => {
    for (const stage of ['converting', 'checking', 'placing'] as const) {
      expect(busyReason([], [arrival(stage)]), stage).toBe('1 arrival is part-way through the conveyor')
      expect(canInstall(AVAILABLE, [], [arrival(stage)]), stage).toBe(false)
    }
  })

  it('names the running work before the waiting work, and counts both', () => {
    // Running is why somebody has to wait minutes; queued is why they have to
    // clear the queue. Different actions, and only the first is out of their
    // hands, so it leads.
    expect(busyReason([job('running'), job('running'), job('queued')])).toBe(
      '2 repairs are running, and 1 more is waiting'
    )
  })
})

describe('what does not stop an update installing', () => {
  it('nothing at all', () => {
    expect(busyReason([], [])).toBeUndefined()
    expect(canInstall(AVAILABLE, [], [])).toBe(true)
  })

  it('repairs that are over, however they ended', () => {
    const over = [job('done'), job('failed'), job('cancelled'), job('skipped')]
    expect(busyReason(over)).toBeUndefined()
    expect(canInstall(AVAILABLE, over)).toBe(true)
  })

  it('an arrival with nothing yet written to disk', () => {
    // Nothing is part-written at these two, so a restart strands nothing.
    for (const stage of ['waiting', 'identifying'] as const) {
      expect(busyReason([], [arrival(stage)]), stage).toBeUndefined()
    }
  })

  it('an arrival that has finished, been held, or failed', () => {
    for (const stage of ['done', 'held', 'failed'] as const) {
      expect(busyReason([], [arrival(stage)]), stage).toBeUndefined()
    }
  })
})

describe('when there is nothing to install', () => {
  it('refuses whatever the queue is doing', () => {
    const idle: UpdateState[] = [
      { kind: 'unknown' },
      { kind: 'checking' },
      { kind: 'current' },
      { kind: 'downloading', offer: OFFER },
      { kind: 'failed', problem: 'offline' }
    ]
    for (const state of idle) expect(canInstall(state, [], []), state.kind).toBe(false)
  })

  it('allows a downloaded update to be restarted into', () => {
    expect(canInstall({ kind: 'ready', offer: OFFER }, [], [])).toBe(true)
  })
})

describe('the line the About panel shows', () => {
  it('says something in every state, including the quiet one', () => {
    // "Up to date" has to be printed: a panel that shows nothing when there
    // is nothing cannot be told from one whose check silently failed, and
    // telling those apart is the entire reason this is on screen.
    expect(describeUpdate({ kind: 'current' })).toBe('This is the newest release')
    expect(describeUpdate({ kind: 'unknown' })).toBe('Not checked yet')
    expect(describeUpdate({ kind: 'checking' })).toContain('Checking')
    expect(describeUpdate(AVAILABLE)).toBe('1.1.0 is available')
    expect(describeUpdate({ kind: 'ready', offer: OFFER })).toContain('restart to finish')
    expect(describeUpdate({ kind: 'failed', problem: 'offline' })).toBe('Could not check: offline')
  })

  it('shows a percentage only once there is one to show', () => {
    expect(describeUpdate({ kind: 'downloading', offer: OFFER })).toBe('Downloading 1.1.0…')
    expect(describeUpdate({ kind: 'downloading', offer: OFFER, fraction: 0.5 })).toBe(
      'Downloading 1.1.0… 50%'
    )
  })
})
