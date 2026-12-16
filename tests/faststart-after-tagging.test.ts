/**
 * Where the index ends up once the last three tags have been written.
 *
 * Every MP4 this app produces comes out of ffmpeg index-first. Then the three
 * tags ffmpeg has no way to write — the rating, the cast, and an episode's
 * series description — are written into that header by hand.
 *
 * ffmpeg's `+faststart` leaves no `free` padding beside the header it has
 * just moved to the front, so there is nowhere for those tags to go, and
 * `writeHeader` does the only other thing it can: it writes the new header
 * past the end of the film and strikes the old one out. The file is correct
 * and it plays. Its index is at the back — which is the exact fault
 * `check.mp4-faststart` calls a blocker, produced by the repair that exists
 * to fix it.
 *
 * It showed on episodes every time, because the series description is a tag
 * only an episode has, and a converted episode therefore always had one more
 * thing to write than there was room for.
 *
 * Real binaries throughout. Only a real ffmpeg produces a real header with
 * real padding, and only a real ffprobe says where it ended up; a stub would
 * have agreed with whatever this module believed.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { probeFile } from '@shared/plex/probe.js'
import { writeHeader } from '@shared/plex/itunes-atoms.js'
import { RepairRunner, type RunnerBinaries } from '@shared/plex/runner.js'
import type { Job } from '@shared/types.js'
import { localHost } from './node-host.js'

const execFileAsync = promisify(execFile)

function find(binary: string): string | undefined {
  for (const dir of [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin']) {
    if (dir && existsSync(join(dir, binary))) return join(dir, binary)
  }
  return undefined
}

const FFMPEG = find('ffmpeg')
const FFPROBE = find('ffprobe')
const QT_FASTSTART = find('qt-faststart')
const enabled = Boolean(FFMPEG && FFPROBE)

/** Long enough that no header could be mistaken for fitting beside it. */
const SERIES_DESCRIPTION =
  'A team of researchers at a remote station discover that the thing they were sent to study has been '
  + 'studying them for rather longer, and that the station has no doors on the inside. Nine episodes, '
  + 'each shot in a single take, each ending exactly where the last one began.'

let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-faststart-tags-'))
})
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

/** An MP4 written exactly the way this app writes one: index first. */
async function indexAtFront(name: string): Promise<string> {
  const path = join(dir, name)
  await execFileAsync(FFMPEG!, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    '-metadata:s:v:0', 'language=eng', '-metadata:s:a:0', 'language=eng',
    '-movflags', '+faststart',
    '-y', path
  ])
  return path
}

/** A Matroska episode, which is what an arrival actually looks like. */
async function episode(name: string): Promise<string> {
  const path = join(dir, name)
  await execFileAsync(FFMPEG!, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    '-metadata:s:v:0', 'language=eng', '-metadata:s:a:0', 'language=eng',
    '-disposition:a:0', 'default',
    '-y', path
  ])
  return path
}

const probe = (path: string) => probeFile(path, { ffprobePath: FFPROBE!, host: localHost() })
const logText = (job: Job): string => job.log.map((e) => `${e.text}\n${e.detail ?? ''}`).join('\n')

describe.runIf(enabled)('the header ffmpeg leaves no room for', () => {
  it('has nowhere to put the tags, so it writes them past the end of the film', async () => {
    const path = await indexAtFront('room.m4v')
    expect((await probe(path)).faststart).toBe(true)

    const written = await writeHeader(path, { tags: { rating: 'TV-MA' } }, localHost())

    expect(written.changed).toBe(true)
    // Not a fault in this module — it is the only safe thing it can do, and
    // it is why the caller has to put the index back afterwards.
    expect(written.inPlace).toBe(false)
    expect((await probe(path)).faststart).toBe(false)
  })
})

describe.runIf(enabled && Boolean(QT_FASTSTART))('an episode repaired with its series description', () => {
  async function repair(path: string, binaries: Partial<RunnerBinaries>): Promise<Job> {
    const probed = await probe(path)
    const result = analyzeFile(probed, DEFAULT_SETTINGS, {
      tags: {
        title: 'Good News About Hell',
        show: 'Severance',
        season_number: '1',
        episode_sort: '1',
        media_type: '10',
        sdes: SERIES_DESCRIPTION,
        iTunEXTC: 'us-tv|TV-MA|600|'
      },
      tracks: {}
    })
    let finished: Job | undefined
    const runner = new RepairRunner(
      { ffmpegPath: FFMPEG!, ffprobePath: FFPROBE!, ...binaries },
      1,
      (job) => {
        if (job.state === 'done' || job.state === 'failed' || job.state === 'skipped') finished = job
      },
      localHost()
    )
    runner.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'safe-remux' })
    for (let waited = 0; !finished && waited < 60_000; waited += 50) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    if (!finished) throw new Error('the repair did not finish')
    return finished
  }

  it('comes out with its index at the front, not behind the film', { timeout: 120_000 }, async () => {
    const path = await episode('Severance - S01E01.mkv')
    const job = await repair(path, { qtFaststartPath: QT_FASTSTART })

    expect(job.state, logText(job)).toBe('done')
    const output = job.outputPath
    expect(output).toBeTruthy()

    const written = await probe(output!)
    // The whole point of the repair, and what it used to get wrong.
    expect(written.faststart, logText(job)).toBe(true)
  })

  it('still writes the series description it moved the index for', { timeout: 120_000 }, async () => {
    const path = await episode('Severance - S01E02.mkv')
    const job = await repair(path, { qtFaststartPath: QT_FASTSTART })
    expect(job.state, logText(job)).toBe('done')

    const { stdout } = await execFileAsync(FFPROBE!, [
      '-v', 'error', '-show_entries', 'format_tags', '-of', 'json', job.outputPath!
    ])
    const tags = (JSON.parse(stdout).format?.tags ?? {}) as Record<string, string>
    // `sdes` is the one ffprobe will not report, so the rating stands in for
    // "the hand-written header survived the index being moved back".
    expect(tags.iTunEXTC).toContain('TV-MA')
    expect(tags.show).toBe('Severance')
  })

  it('says in its own log why the film was read a second time', { timeout: 120_000 }, async () => {
    const path = await episode('Severance - S01E03.mkv')
    const job = await repair(path, { qtFaststartPath: QT_FASTSTART })
    expect(logText(job)).toContain('Moving the index back to the front now')
  })
})
