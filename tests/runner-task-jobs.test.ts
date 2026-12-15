/**
 * Work that is not a repair, in the same queue.
 *
 * Transcribing a film's audio is tens of minutes of one machine's attention —
 * the exact thing the queue exists for — and it used to run inside a dialog.
 * Which meant it was alive only as long as that dialog: opening the subtitle
 * screen for a second film replaced the screen the first run was reporting
 * to, so the run went on with nowhere to put what it produced. From the
 * outside that is indistinguishable from the first one being cancelled.
 *
 * These tests are about the queue's half of the fix: that a second one does
 * not disturb the first, that it is stoppable, and that what it says about
 * itself is a job's account rather than a repair's.
 */

import { describe, expect, it } from 'vitest'
import { RepairRunner } from '@shared/plex/runner.js'
import { describeProgress, stepsFor } from '@shared/stages.js'
import { localHost } from './node-host.js'
import type { Job } from '../src/shared/types.js'

const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function runner(concurrency = 2, onUpdate: (job: Job) => void = () => undefined): RepairRunner {
  return new RepairRunner({ ffmpegPath: '/bin/false', ffprobePath: '/bin/false' }, concurrency, onUpdate, localHost())
}

/** A task that reports, waits to be let go, and says what it did. */
function controllable(): {
  run: (context: { signal: AbortSignal; report: (p: { step?: string; fraction?: number }) => void }) => Promise<{
    message: string
  }>
  started: () => boolean
  finish: () => void
} {
  let started = false
  let release: (() => void) | undefined
  return {
    started: () => started,
    finish: () => release?.(),
    run: async ({ signal, report }) => {
      started = true
      report({ step: 'Listening to the film', fraction: 0.25 })
      await new Promise<void>((resolve) => {
        release = resolve
        signal.addEventListener('abort', () => resolve())
      })
      if (signal.aborted) throw new Error('Cancelled')
      return { message: 'Added an English track — 1,412 lines' }
    }
  }
}

describe('a subtitle job in the queue', () => {
  it('is queued, runs, and ends on what it did', async () => {
    const updates: Job[] = []
    const queue = runner(2, (job) => updates.push(job))
    const work = controllable()

    const job = queue.enqueueTask({
      kind: 'subtitle',
      sourcePath: '/library/Movies/Arrival (2016)/Arrival (2016).mkv',
      what: 'Transcribing the audio',
      run: work.run
    })
    expect(job.state).toBe('queued')
    expect(job.kind).toBe('subtitle')
    expect(job.what).toBe('Transcribing the audio')
    expect(job.log[0].text).toBe('Queued: Transcribing the audio')

    await settle(30)
    const running = queue.list()[0]
    expect(running.state).toBe('running')
    // What it reports is the message, so the row says something true while
    // it works rather than only when it stops.
    expect(running.message).toBe('Listening to the film')
    expect(running.progress.fraction).toBeCloseTo(0.25)

    work.finish()
    await settle(30)
    const done = queue.list()[0]
    expect(done.state).toBe('done')
    expect(done.outcome).toBe('repaired')
    expect(done.progress.fraction).toBe(1)
    expect(done.message).toContain('Added an English track — 1,412 lines')
    // And how long it took, which is the question asked afterwards.
    expect(done.message).toMatch(/ in (under a second|\d+ second)/)
  })

  it('does not disturb one that is already running — the whole point', async () => {
    const queue = runner(2)
    const first = controllable()
    const second = controllable()

    const one = queue.enqueueTask({
      kind: 'subtitle',
      sourcePath: '/library/one.mkv',
      what: 'Transcribing the audio',
      run: first.run
    })
    await settle(20)
    const two = queue.enqueueTask({
      kind: 'subtitle',
      sourcePath: '/library/two.mkv',
      what: 'Transcribing the audio',
      run: second.run
    })
    await settle(20)

    const byId = new Map(queue.list().map((job) => [job.id, job]))
    expect(byId.get(one.id)?.state).toBe('running')
    expect(byId.get(two.id)?.state).toBe('running')
    expect(first.started()).toBe(true)
    expect(second.started()).toBe(true)

    first.finish()
    second.finish()
    await settle(30)
    expect(queue.list().every((job) => job.state === 'done')).toBe(true)
  })

  it('waits its turn when the queue is full, rather than piling onto the GPU', async () => {
    const queue = runner(1)
    const first = controllable()
    const second = controllable()

    queue.enqueueTask({ kind: 'subtitle', sourcePath: '/library/one.mkv', what: 'Transcribing the audio', run: first.run })
    const two = queue.enqueueTask({
      kind: 'subtitle',
      sourcePath: '/library/two.mkv',
      what: 'Transcribing the audio',
      run: second.run
    })
    await settle(30)

    expect(second.started()).toBe(false)
    expect(queue.list().find((job) => job.id === two.id)?.state).toBe('queued')

    first.finish()
    await settle(30)
    expect(second.started()).toBe(true)
    second.finish()
    await settle(20)
  })

  it('stops when it is told to, and says so', async () => {
    const queue = runner(1)
    const work = controllable()
    const job = queue.enqueueTask({
      kind: 'subtitle',
      sourcePath: '/library/one.mkv',
      what: 'Transcribing the audio',
      run: work.run
    })
    await settle(20)

    queue.cancel(job.id)
    await settle(30)
    const stopped = queue.list()[0]
    expect(stopped.state).toBe('cancelled')
    expect(stopped.message).toBe('Cancelled')
  })

  it('fails on what went wrong, in words, rather than vanishing', async () => {
    const queue = runner(1)
    const job = queue.enqueueTask({
      kind: 'subtitle',
      sourcePath: '/library/one.mkv',
      what: 'Transcribing the audio',
      run: async () => {
        throw new Error('whisper-cli is not installed.')
      }
    })
    await settle(30)
    const failed = queue.list().find((entry) => entry.id === job.id)
    expect(failed?.state).toBe('failed')
    expect(failed?.message).toBe('whisper-cli is not installed.')
  })

  it('says how far along it is rather than naming a repair’s stage', () => {
    const job: Job = {
      id: 'x',
      kind: 'subtitle',
      what: 'Transcribing the audio',
      sourcePath: '/library/one.mkv',
      outputPath: '/library/one.mkv',
      strategy: 'none',
      mode: 'safe-remux',
      state: 'running',
      stage: 'planning',
      progress: { fraction: 0.4 },
      log: []
    }
    expect(describeProgress(job)).toBe('40%')
    // A repair in the same stage still says what it is doing.
    expect(describeProgress({ ...job, kind: 'repair' })).toBe('Planning')
  })

  it('draws none of a repair’s steps, because it does none of them', () => {
    const job: Job = {
      id: 'x',
      kind: 'subtitle',
      what: 'Transcribing the audio',
      sourcePath: '/library/one.mkv',
      outputPath: '/library/one.mkv',
      strategy: 'none',
      mode: 'safe-remux',
      state: 'running',
      stage: 'planning',
      progress: { fraction: 0.2 },
      log: []
    }
    expect(stepsFor(job)).toEqual([])
    // A repair in the same state still has its own.
    expect(stepsFor({ ...job, kind: 'repair' }).length).toBeGreaterThan(0)
  })
})
