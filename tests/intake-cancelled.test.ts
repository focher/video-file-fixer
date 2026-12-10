/**
 * An arrival whose conversion was stopped before it ran.
 *
 * Reported from use: an arrival sent to the queue showed "Converting" and
 * stayed there. The queue had been cleared before the repair started, so
 * nothing was converting it and nothing ever would — and because Converting
 * is a working stage, the arrival could not be sent to the queue a second
 * time either. The only way out was to restart the app.
 *
 * Two faults, one on each side of the boundary:
 *
 *   1. `clearQueued` deleted the job from the queue without reporting how it
 *      ended. The queue is not the only thing following these jobs; the
 *      arrival was waiting to hear, and the message never came.
 *   2. Even once it arrived, a cancelled job was treated as a failed one —
 *      which puts a red row against a file that nothing is wrong with.
 *
 * So these run the real thing end to end: a real arrival, a real queue, a
 * real "Clear queue", and then the one question that matters, which is
 * whether you can send it again.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localHost } from './node-host.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { RepairRunner } from '@shared/plex/runner.js'
import { IntakeRun } from '@shared/intake/run.js'
import type { IntakeItem } from '@shared/intake/types.js'
import { isSettled } from '@shared/intake/types.js'
import type { AppSettings, Job } from '@shared/types.js'
import type { HttpReply } from '@shared/providers/http.js'
import { mainAudio, mkv, video } from './fixtures.js'

const execFileAsync = promisify(execFile)

function which(binary: string): string | undefined {
  for (const dir of [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin']) {
    if (dir && existsSync(join(dir, binary))) return join(dir, binary)
  }
  return undefined
}

const FFMPEG = which('ffmpeg')
const FFPROBE = which('ffprobe')
const enabled = Boolean(FFMPEG && FFPROBE)

let dir: string
let watch: string
let hold: string
let runners: RepairRunner[] = []

beforeEach(async () => {
  if (!enabled) return
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-cancelled-'))
  watch = join(dir, 'downloads')
  hold = join(dir, 'hold')
  await mkdir(watch, { recursive: true })
  runners = []
})

afterEach(async () => {
  for (const instance of runners) instance.cancelAll()
  if (dir) await rm(dir, { recursive: true, force: true })
})

/** An arrival whose name says nothing anything could look up. */
async function arrive(name: string): Promise<string> {
  const path = join(watch, name)
  await execFileAsync(FFMPEG!, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    '-metadata:s:v:0', 'language=eng', '-metadata:s:a:0', 'language=eng',
    '-y', path
  ], { timeout: 120_000 })
  return path
}

/**
 * An ffmpeg that does not finish.
 *
 * The bug is about a repair that is *waiting*, so one has to be made to wait.
 * With one slot and this occupying it, the arrival's conversion is reliably
 * still queued when the queue is cleared — which is the moment being tested
 * and would otherwise be a race against a one-second film.
 */
async function slowFfmpeg(): Promise<string> {
  const path = join(dir, 'slow-ffmpeg.sh')
  await writeFile(path, '#!/bin/sh\nsleep 30\n')
  await chmod(path, 0o755)
  return path
}

function settings(): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    intakeEnabled: true,
    intakeWatchFolders: [watch],
    intakeMoviesRoot: join(dir, 'library', 'Movies'),
    intakeSeriesRoot: join(dir, 'library', 'TV Shows'),
    intakeHoldFolder: hold,
    intakeQuietSeconds: 0,
    intakeTakeUnclaimed: true
  }
}

/** Nothing on the network knows anything, so the arrival needs a hand. */
const knowsNothing = async (): Promise<HttpReply> => ({ status: 404, text: '{}' })

interface Harness {
  run: IntakeRun
  runner: RepairRunner
  /** Fill the one slot, so the next repair queued is reliably still waiting. */
  occupy: () => Job
  settle: () => Promise<IntakeItem[]>
}

async function harness(): Promise<Harness> {
  const host = localHost()
  let run!: IntakeRun
  const runner = new RepairRunner(
    // A real ffprobe, because the arrival is really read; a stub ffmpeg,
    // because nothing here is meant to finish converting.
    { ffmpegPath: await slowFfmpeg(), ffprobePath: FFPROBE! },
    1,
    (job: Job) => run?.noteJob(job),
    host
  )
  runners.push(runner)
  run = new IntakeRun({
    settings: settings(),
    host,
    ffprobePath: FFPROBE!,
    fetch: knowsNothing,
    convert: (result, convertSettings, mode) => runner.enqueue({ result, settings: convertSettings, mode }),
    onItems: () => undefined,
    onHandled: () => undefined
  })

  const occupy = (): Job =>
    runner.enqueue({
      result: analyzeFile(
        mkv([video({ language: 'eng' }), mainAudio({ index: 1, language: 'spa' })], {
          path: join(dir, 'blocker', 'Blocker (2020)', 'Blocker (2020).mkv')
        }),
        DEFAULT_SETTINGS
      ),
      settings: DEFAULT_SETTINGS,
      mode: 'safe-remux'
    })

  const settle = async (): Promise<IntakeItem[]> => {
    for (let attempt = 0; attempt < 150; attempt++) {
      await run.round()
      const items = run.items()
      if (items.length > 0 && items.every((item) => isSettled(item.stage))) return items
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw new Error(`nothing settled: ${run.items().map((one) => `${one.stage} ${one.note}`).join(' | ')}`)
  }
  return { run, runner, occupy, settle }
}

/** An arrival waiting in the queue to be converted, with nothing yet started. */
async function queuedForConversion(kit: Harness): Promise<IntakeItem> {
  await arrive('what.even.is.this.mkv')
  const [held] = await kit.settle()
  expect(held!.stage, held!.note).toBe('held')

  await kit.run.identifyBy(held!.id, { tags: { title: 'Dune', date: '2021-09-15' } })
  kit.occupy()
  await kit.run.process(held!.id)
  await kit.run.round()

  const queued = kit.run.items()[0]!
  expect(queued.stage, queued.note).toBe('converting')
  expect(queued.jobId).toBeDefined()
  expect(kit.runner.list().find((job) => job.id === queued.jobId)?.state).toBe('queued')
  return queued
}

describe.runIf(enabled)('clearing the queue out from under an arrival', () => {
  it('does not leave it saying Converting for ever', async () => {
    const kit = await harness()
    await queuedForConversion(kit)

    kit.runner.clearQueued()
    const [after] = await kit.settle()

    expect(after!.stage).not.toBe('converting')
    expect(after!.note.toLowerCase()).toContain('cancelled')
  }, 120_000)

  /*
   * The whole point of the report. Being told is no use if the row is then
   * stuck in a state that refuses to be sent again.
   */
  it('lets it be sent to the queue again', async () => {
    const kit = await harness()
    const item = await queuedForConversion(kit)

    kit.runner.clearQueued()
    await kit.settle()

    await kit.run.process(item.id)
    await kit.run.round()

    const again = kit.run.items()[0]!
    expect(again.stage, again.note).toBe('converting')
    expect(again.jobId).toBeDefined()
    expect(again.jobId).not.toBe(item.jobId)
  }, 120_000)

  /*
   * Stopping something is not the same as it going wrong, and the row has to
   * say which. A cancelled conversion that reads "failed" sends somebody
   * looking for a fault in a file that nothing is wrong with.
   */
  it('calls it held rather than failed, because nothing went wrong', async () => {
    const kit = await harness()
    await queuedForConversion(kit)

    kit.runner.clearQueued()
    const [after] = await kit.settle()

    expect(after!.stage).toBe('held')
    expect(after!.log.some((entry) => entry.level === 'error')).toBe(false)
  }, 120_000)

  /* The same message, by the same route, for Cancel all. */
  it('says the same when the whole queue is cancelled', async () => {
    const kit = await harness()
    await queuedForConversion(kit)

    kit.runner.cancelAll()
    const [after] = await kit.settle()

    expect(after!.stage).toBe('held')
    expect(after!.note.toLowerCase()).toContain('cancelled')
  }, 120_000)
})

describe.runIf(enabled)('the source file through all of it', () => {
  /*
   * The rule the whole feature rests on. A conversion that was cancelled
   * touched nothing, and a cancellation is the case where it would be easiest
   * to tidy up something that was never made.
   */
  it('is left exactly as it arrived', async () => {
    const kit = await harness()
    const item = await queuedForConversion(kit)
    const before = await localHost().stat(item.sourcePath)

    kit.runner.clearQueued()
    await kit.settle()

    const after = await localHost().stat(item.sourcePath)
    expect(after).toBeDefined()
    expect(after!.sizeBytes).toBe(before!.sizeBytes)
    expect(existsSync(join(hold, 'Dune (2021).m4v'))).toBe(false)
  }, 120_000)
})
