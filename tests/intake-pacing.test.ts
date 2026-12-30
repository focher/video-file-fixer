/**
 * How often the watch folders are walked.
 *
 * From a real Windows run: 173 full recursive walks of a seedbox share in
 * two hours, 2 to 7 seconds each and 23.2 at the worst, on a fixed
 * thirty-second timer — five and a half minutes of solid SMB traffic,
 * competing with the app's own repairs for the same link, and never
 * stopping. Nobody setting "every 30 seconds" meant that.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LONGEST_INTAKE_GAP_MS, nextRoundDelayMs } from '@shared/intake/watch.js'
import { IntakeRun } from '@shared/intake/run.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import type { RepairHost } from '@shared/host.js'
import { localHost } from './node-host.js'

const THIRTY = 30_000

describe('pacing the next round', () => {
  it('keeps the cadence that was asked for when the walk is cheap', () => {
    // A local folder answers in milliseconds, and nothing about this should
    // make a watch folder on an SSD any less responsive than it was.
    expect(nextRoundDelayMs(THIRTY, 50)).toBe(THIRTY)
    expect(nextRoundDelayMs(THIRTY, 2_000)).toBe(THIRTY)
    expect(nextRoundDelayMs(THIRTY, 7_000)).toBe(THIRTY)
  })

  it('leaves a slow share alone for four times what the walk cost', () => {
    // The 23.2-second worst case from the report: asked again in under seven
    // seconds before, left for a minute and a half now.
    expect(nextRoundDelayMs(THIRTY, 23_200)).toBe(92_800)
  })

  it('never goes sooner than asked', () => {
    for (const cost of [0, 1, 100, 5_000, 60_000]) {
      expect(nextRoundDelayMs(THIRTY, cost)).toBeGreaterThanOrEqual(THIRTY)
    }
  })

  it('stops backing off before it stops being a watch', () => {
    // A round made slow by a service timing out, rather than by the walk,
    // must not push the next one over the horizon.
    expect(nextRoundDelayMs(THIRTY, 60 * 60 * 1000)).toBe(LONGEST_INTAKE_GAP_MS)
  })

  it('honours a cadence set longer than the cap', () => {
    // Somebody who asked for an hour gets an hour; the cap is a ceiling on
    // the backing off, not on the setting.
    const hour = 60 * 60 * 1000
    expect(nextRoundDelayMs(hour, 1_000)).toBe(hour)
    expect(nextRoundDelayMs(hour, 10 * 60 * 1000)).toBe(hour)
  })

  it('is not thrown by a nonsense measurement', () => {
    for (const cost of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
      expect(nextRoundDelayMs(THIRTY, cost)).toBe(THIRTY)
    }
  })
})

/*
 * The seam. A pacing rule nothing feeds is a pacing rule that does nothing,
 * and `lastRoundMs` is the only thing that connects the two.
 */
describe('what a round reports about itself', () => {
  let watch: string

  beforeEach(async () => {
    watch = await mkdtemp(join(tmpdir(), 'videofilefixer-pacing-'))
  })
  afterEach(async () => {
    if (watch) await rm(watch, { recursive: true, force: true })
  })

  function runFor(delayMs: number): IntakeRun {
    const host = {
      ...localHost(),
      // Standing in for the walk of a slow share, which is the whole cost
      // this measures.
      findMedia: async (): Promise<string[]> => {
        await new Promise((resolve) => setTimeout(resolve, delayMs))
        return []
      }
    } as unknown as RepairHost
    return new IntakeRun({
      settings: { ...DEFAULT_SETTINGS, intakeEnabled: true, intakeWatchFolders: [watch] },
      host,
      fetch: async () => {
        throw new Error('no services in this test')
      },
      onItems: () => undefined,
      onDismissals: () => undefined
    } as unknown as ConstructorParameters<typeof IntakeRun>[0])
  }

  it('times the round, so the pacing has something to read', async () => {
    const run = runFor(60)
    expect(run.lastRoundMs, 'nothing has run yet').toBe(0)
    await run.round()
    expect(run.lastRoundMs).toBeGreaterThanOrEqual(50)
  })

  it('turns a slow walk into a longer gap, end to end', async () => {
    const run = runFor(120)
    await run.round()
    // The arithmetic is tested above; this is the wiring: a round that cost
    // something must come back out of `nextRoundDelayMs` as a longer wait.
    expect(nextRoundDelayMs(100, run.lastRoundMs)).toBeGreaterThan(100)
  })

  it('still times a round that threw', async () => {
    // Otherwise a folder that fails slowly is retried as fast as the timer
    // allows, which is the case that needs the backing off most.
    const run = runFor(0)
    const broken = run as unknown as { discover: () => Promise<void> }
    broken.discover = async () => {
      await new Promise((resolve) => setTimeout(resolve, 60))
      throw new Error('the share went away')
    }
    await run.round().catch(() => undefined)
    expect(run.lastRoundMs).toBeGreaterThanOrEqual(50)
  })
})
