/**
 * A backup is never repaired, whoever asks.
 *
 * This is the stop of last resort. The scan steps over backup folders and does
 * not offer what is inside one, which is the actual fix; this is what catches
 * a file that got to the queue by some other route.
 *
 * It exists because of what it costs when nothing catches it. A backup folder
 * written by a build from before the app was renamed was not recognised as a
 * backup folder, so the scan walked in and listed the original inside as a
 * film of its own. Repairing it wrote the result back into the backup folder
 * and moved what had been there into a *new* backup folder nested inside the
 * old one. The next scan found the result and offered it again. On a real
 * library that left `/Movies/Blonde (2022)` holding five copies of a
 * six-gigabyte film — thirty-one gigabytes, and the film itself no better off,
 * because the file being repaired had never been a library file.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { RepairRunner } from '@shared/plex/runner.js'
import { localHost } from './node-host.js'
import type { AppSettings, Job } from '@shared/types.js'
import { mainAudio, mkv, video } from './fixtures.js'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-backup-refused-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const settings = (): AppSettings => ({
  ...DEFAULT_SETTINGS,
  outputPlacement: 'in-place',
  movieTemplate: '',
  episodeTemplate: ''
})

/**
 * An MKV at `path` — something a repair would certainly want to remux, so a
 * refusal cannot be mistaken for there being nothing to do.
 */
async function waiting(path: string): Promise<ReturnType<typeof analyzeFile>> {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, 'not really an mkv; a refusal never opens it')
  const fileName = path.split('/').pop() ?? path
  const result = analyzeFile(
    mkv([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], { path, fileName }),
    settings()
  )
  // The premise: left to itself, this file would be rewritten.
  expect(result.plan.strategy).toBe('remux')
  return result
}

/** Queue one file and wait for it to settle. */
async function run(result: ReturnType<typeof analyzeFile>): Promise<Job> {
  let finished: Job | undefined
  const runner = new RepairRunner(
    // Deliberately unrunnable: a job that reaches ffmpeg has already failed
    // the thing this file is about.
    { ffmpegPath: '/nonexistent/ffmpeg', ffprobePath: '/nonexistent/ffprobe' },
    1,
    (job) => {
      if (job.state === 'done' || job.state === 'failed' || job.state === 'skipped') finished = job
    },
    localHost()
  )
  runner.enqueue({ result, settings: settings(), mode: 'safe-remux' })
  for (let waited = 0; !finished && waited < 5_000; waited += 20) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  if (!finished) throw new Error('the job never settled')
  return finished
}

describe('a repair asked for a file inside a backup folder', () => {
  it('refuses it, and says why', async () => {
    const job = await run(await waiting(join(dir, '.videofilefixer-backups', 'Blonde (2022-09-16).m4v')))

    expect(job.state).toBe('skipped')
    expect(job.message).toBe('This is a backup of a repaired file, not a file to repair')
    expect(job.log.some((entry) => entry.text.includes('inside a backup folder'))).toBe(true)
  })

  it('refuses it in a backup folder an earlier build named', async () => {
    const job = await run(await waiting(join(dir, '.earlierbuild-backups', 'Blonde (2022-09-16).m4v')))
    expect(job.state).toBe('skipped')
    expect(job.message).toBe('This is a backup of a repaired file, not a file to repair')
  })

  it('refuses it however deeply the backup folders nest', async () => {
    const job = await run(
      await waiting(
        join(dir, '.earlierbuild-backups', '.videofilefixer-backups', 'Blonde (2022-09-16) (2).m4v')
      )
    )
    expect(job.state).toBe('skipped')
  })

  it('writes nothing — no repair, and no backup of the backup', async () => {
    const folder = join(dir, '.videofilefixer-backups')
    await run(await waiting(join(folder, 'Blonde (2022-09-16).m4v')))

    const { readdir } = await import('node:fs/promises')
    // The one file put there, and nothing else: no `(2)`, and above all no
    // backup folder nested inside this one.
    expect(await readdir(folder)).toEqual(['Blonde (2022-09-16).m4v'])
  })

  it('still repairs the film sitting beside the backup folder', async () => {
    const job = await run(await waiting(join(dir, 'Blonde (2022-09-16).mkv')))
    // Not refused: it got as far as trying, and failed on the missing ffmpeg.
    expect(job.state).toBe('failed')
    expect(job.message).not.toBe('This is a backup of a repaired file, not a file to repair')
  })
})
