/**
 * Adding a batch of repairs.
 *
 * Every file is probed on its way into the queue, so adding a hundred of them
 * takes a while. Each repair starts as soon as its own file is in: the first
 * is running long before the last has been looked at, and the queue never sits
 * idle waiting for a selection to finish arriving.
 *
 * It did sit idle, for a while. A batch arriving into an idle queue used to
 * hold it until all of the batch was in, so that one repair and a long run of
 * probes were not on the same disk at once. That traded a real wait people
 * watch for a contention the operating system handles anyway, and the hold is
 * gone.
 *
 * What survives of the batch is cancellation: "Cancel all" stops a selection
 * that is still arriving, so the files not yet probed are never queued.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SETTINGS } from '../src/shared/defaults.js'
import { analyzeFile } from '../src/shared/plex/analyze.js'
import { RepairRunner } from '@shared/plex/runner.js'
import type { Job } from '../src/shared/types.js'
import { localHost } from './node-host.js'
import { mainAudio, mkv, video } from './fixtures.js'

let dir: string
/**
 * Every runner a test made. The stand-in ffmpeg sleeps, so a repair left
 * running would outlive its test and slow down the rest of the suite.
 */
let made: RepairRunner[] = []

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-batch-'))
  made = []
})
afterEach(async () => {
  for (const instance of made) instance.cancelAll()
  // `cancelAll` only asks. A cancelled repair marks itself finished once its
  // ffmpeg has gone and its temporary file is discarded, so waiting for that
  // is waiting for nothing to be writing under `dir` any more.
  for (const instance of made) await finishes(instance)
  await rm(dir, { recursive: true, force: true })
})

const ENDED: ReadonlyArray<Job['state']> = ['done', 'failed', 'cancelled', 'skipped']

/** Wait until every repair the runner still lists has ended, however it ended. */
async function finishes(instance: RepairRunner, timeoutMs = 20_000): Promise<void> {
  const started = Date.now()
  while (instance.list().some((job) => !ENDED.includes(job.state))) {
    if (Date.now() - started > timeoutMs) throw new Error(`a repair was still going ${timeoutMs}ms after it was cancelled`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/**
 * Stands in for ffmpeg, and runs long enough that a started repair stays started.
 *
 * `exec` so the sleep *is* the process the runner holds. Without it the shell
 * is killed on cancel and its sleep child lives on holding the output pipe
 * open, and the repair does not end until the ten seconds are up.
 */
async function slowFfmpeg(): Promise<string> {
  const path = join(dir, 'slow-ffmpeg.sh')
  await writeFile(path, '#!/bin/sh\nexec sleep 10\n')
  await chmod(path, 0o755)
  return path
}

/** A file that needs a remux, so the job actually reaches ffmpeg. */
function fileNeedingRepair(name: string) {
  return analyzeFile(
    mkv([video({ language: 'eng' }), mainAudio({ index: 1, language: 'spa' })], {
      // Under the test's own directory: the runner creates the folder the
      // repaired file goes in before ffmpeg is pointed at it.
      path: join(dir, 'Movies', name, `${name}.mkv`),
      fileName: `${name}.mkv`
    }),
    DEFAULT_SETTINGS
  )
}

async function runner(concurrency = 2): Promise<{ instance: RepairRunner; updates: Job[] }> {
  const updates: Job[] = []
  const ffmpeg = await slowFfmpeg()
  const instance = new RepairRunner(
    { ffmpegPath: ffmpeg, ffprobePath: ffmpeg },
    concurrency,
    (job) => updates.push(job),
    localHost()
  )
  made.push(instance)
  return { instance, updates }
}

const settle = (ms = 50): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function queue(instance: RepairRunner, name: string): Job {
  return instance.enqueue({
    result: fileNeedingRepair(name),
    settings: DEFAULT_SETTINGS,
    mode: 'safe-remux'
  })
}

function stateOf(instance: RepairRunner, id: string): Job['state'] | undefined {
  return instance.list().find((job) => job.id === id)?.state
}

/**
 * Wait for a repair to reach a state, rather than sleeping and hoping.
 *
 * Three awaited steps run before a job is marked `running` — a tags-only
 * attempt, an in-place attempt, and a look at the subtitles — and each touches
 * the disk. A fixed pause that is generous here is nothing on a loaded CI
 * runner. The queue-order tests failed exactly this way and were fixed exactly
 * this way; these had the same pattern and had not failed yet.
 */
async function reaches(instance: RepairRunner, id: string, want: Job['state'], timeoutMs = 20_000): Promise<void> {
  const started = Date.now()
  for (;;) {
    const state = stateOf(instance, id)
    if (state === want) return
    if (Date.now() - started > timeoutMs) {
      throw new Error(`waited ${timeoutMs}ms for ${id} to be ${want}; it is ${state ?? 'not in the list'}`)
    }
    await settle(20)
  }
}

describe('adding a batch to an idle queue', () => {
  it('starts the first repair while the rest of the batch is still arriving', async () => {
    const { instance } = await runner()
    const batch = instance.beginBatch()

    // The batch is open — nothing has called `finish()` — and this file is
    // under way regardless. That is the whole of what was asked for.
    const first = queue(instance, 'A')
    await reaches(instance, first.id, 'running')

    const second = queue(instance, 'B')
    await reaches(instance, second.id, 'running')
    batch.finish()
  }, 30_000)

  it('still honours the limit, so the rest of the batch waits its turn', async () => {
    const { instance } = await runner(1)
    const batch = instance.beginBatch()

    const first = queue(instance, 'A')
    await reaches(instance, first.id, 'running')
    const second = queue(instance, 'B')

    // Starting early is not starting everything: one slot, one repair.
    expect(stateOf(instance, second.id)).toBe('queued')
    batch.finish()
  }, 30_000)

  it('queues nothing more once the batch is cancelled part-way', async () => {
    const { instance } = await runner()
    const batch = instance.beginBatch()
    const first = queue(instance, 'A')
    await reaches(instance, first.id, 'running')

    // What "Cancel all" does to a batch still arriving. The repair that had
    // begun is aborted and keeps its row; the caller stops adding.
    instance.cancelAll()
    expect(batch.cancelled).toBe(true)
    batch.finish()

    // Nothing is stranded behind the batch that was abandoned.
    const later = queue(instance, 'B')
    await reaches(instance, later.id, 'running')
  }, 30_000)
})

describe('adding a batch to a queue that is already working', () => {
  it('uses the free slots rather than waiting for the batch to finish', async () => {
    const { instance } = await runner(2)

    const running = queue(instance, 'A')
    await reaches(instance, running.id, 'running')

    // A second batch arrives while that one works; the free slot is used
    // rather than held open until this batch finishes arriving.
    const batch = instance.beginBatch()
    const added = queue(instance, 'B')
    await reaches(instance, added.id, 'running')
    batch.finish()
  }, 30_000)
})

describe('a repair cancelled before it has really started', () => {
  it('marks a repair cancelled while its file is still being checked as cancelled, not running', async () => {
    // Cancel from inside the update that says "running": that is the moment
    // the file is still being looked at and ffmpeg has not been asked for, with
    // no polling to race. Without the fix the repair returns quietly and the
    // row is left saying "running" for a repair that no longer exists.
    let instance: RepairRunner | undefined
    let cancelledOnce = false
    const ffmpeg = await slowFfmpeg()
    instance = new RepairRunner(
      { ffmpegPath: ffmpeg, ffprobePath: ffmpeg },
      1,
      (job) => {
        if (job.state === 'running' && job.stage === 'connecting' && !cancelledOnce) {
          cancelledOnce = true
          instance!.cancel(job.id)
        }
      },
      localHost()
    )
    made.push(instance)

    const job = queue(instance, 'cancel-while-checking')
    // Not `finishes()`: that is the thing under test, and it is what the
    // teardown uses. Look at the row itself.
    const started = Date.now()
    while (stateOf(instance, job.id) === 'running' || stateOf(instance, job.id) === 'queued') {
      if (Date.now() - started > 3_000) break
      await settle(20)
    }
    expect(cancelledOnce).toBe(true)
    const row = instance.list().find((j) => j.id === job.id)
    expect(row?.state).toBe('cancelled')
    expect(row?.finishedAt).toBeDefined()
  }, 30_000)
})
