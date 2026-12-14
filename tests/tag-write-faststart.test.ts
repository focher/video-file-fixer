/**
 * Writing tags in place must not move the index to the end of the file.
 *
 * The fast path for a metadata-only repair is `mp4tags`, which edits the
 * header where the file lies and copies nothing — instant on a 40 GB film.
 * It manages that by keeping `free` padding beside the header so it can grow
 * without shifting `mdat`. What it does when the header outgrows that padding
 * is the other thing it can do: it writes the header at the *end*.
 *
 * Which turned a repair into two. The job reported success, and the next scan
 * reported "MP4 index (moov atom) is at the end of the file" — a blocker this
 * repair had just caused, on a file that was faststart before it ran, needing
 * a second pass over the whole film to undo.
 *
 * These are the two halves of that, run for real: that mp4tags does move the
 * index (the premise — if it ever stops, this file should be read again), and
 * that one repair now leaves the file both tagged and index-first.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { probeFile } from '@shared/plex/probe.js'
import { RepairRunner } from '@shared/plex/runner.js'
import { isTagEditOnly } from '@shared/plex/mp4-tags.js'
import { localHost } from './node-host.js'
import type { AppSettings, Job } from '@shared/types.js'

const run = promisify(execFile)

function which(binary: string): string | undefined {
  for (const dir of [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin']) {
    if (dir && existsSync(join(dir, binary))) return join(dir, binary)
  }
  return undefined
}

const FFMPEG = which('ffmpeg')
const FFPROBE = which('ffprobe')
const MP4TAGS = which('mp4tags')
const QT_FASTSTART = which('qt-faststart')
const ready = Boolean(FFMPEG && FFPROBE && MP4TAGS && QT_FASTSTART)

/** More than fits beside the header, which is the whole point. */
const SUMMARY =
  'A summary long enough to outgrow the free atom that sits beside the header, which is what makes '.repeat(6)

/** A faststart m4v with nothing wrong with it. */
async function clip(dir: string, name = 'clip.m4v'): Promise<string> {
  const path = join(dir, name)
  await run(FFMPEG!, ['-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    // Plain enough that nothing else about it needs repairing: the job under
    // test must be the tag write and nothing more.
    '-c:v', 'libx264', '-preset', 'ultrafast', '-profile:v', 'main', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ac', '2', '-shortest',
    '-metadata:s:v:0', 'language=eng', '-metadata:s:a:0', 'language=eng',
    '-movflags', '+faststart', '-y', path])
  return path
}

const settings = (): AppSettings => ({
  ...DEFAULT_SETTINGS,
  outputPlacement: 'in-place',
  // No rename: this is about the index, and a rename would change the path
  // the assertions are made against.
  movieTemplate: '',
  episodeTemplate: '',
  keepBackups: false
})

describe.skipIf(!ready)('writing tags into a file that is already faststart', () => {
  /*
   * The premise, checked rather than assumed. If a future mp4tags keeps the
   * index at the front however big the header grows, the repair below becomes
   * a no-op and this test is where that is discovered.
   */
  it('moves the index to the end, which is why any of this is here', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vff-moov-raw-'))
    try {
      const path = await clip(dir)
      expect((await probeFile(path, { ffprobePath: FFPROBE!, host: localHost() })).faststart).toBe(true)

      await run(MP4TAGS!, ['-song', 'Dune', '-year', '2021', '-comment', SUMMARY, path])

      expect((await probeFile(path, { ffprobePath: FFPROBE!, host: localHost() })).faststart).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 120_000)

  it('comes out tagged and still index-first, in one repair', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vff-moov-job-'))
    try {
      const path = await clip(dir)
      const file = await probeFile(path, { ffprobePath: FFPROBE!, host: localHost() })
      expect(file.faststart, 'the premise: it starts out faststart').toBe(true)

      const result = analyzeFile(file, settings(), {
        tags: { title: 'Dune', date: '2021-09-15', description: SUMMARY }
      })
      // The fast path is the one under test; anything else writes the whole
      // file and comes out index-first for free.
      expect(isTagEditOnly(result), 'the plan is a tag edit and nothing else').toBe(true)

      let finished: Job | undefined
      const runner = new RepairRunner(
        { ffmpegPath: FFMPEG!, ffprobePath: FFPROBE!, mp4tagsPath: MP4TAGS!, qtFaststartPath: QT_FASTSTART! },
        1,
        (job) => {
          if (job.state === 'done' || job.state === 'failed' || job.state === 'skipped') finished = job
        },
        localHost()
      )
      runner.enqueue({ result, settings: settings(), mode: 'safe-remux' })
      for (let waited = 0; !finished && waited < 60_000; waited += 25) {
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      expect(finished?.state, finished?.message).toBe('done')

      const after = await probeFile(path, { ffprobePath: FFPROBE!, host: localHost() })
      expect(after.tags.title ?? after.tags.TITLE).toBe('Dune')
      // The whole point: no second repair.
      expect(after.faststart, 'the index is back at the front').toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 120_000)
})
