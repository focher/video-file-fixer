/**
 * A repair whose picture has gone missing by the time it runs.
 *
 * Artwork is a nicety: a poster file that is not there degrades to no poster,
 * never to a failed repair.
 */

import { execFile } from 'node:child_process'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { probeFile } from '@shared/plex/probe.js'
import { RepairRunner } from '@shared/plex/runner.js'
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

let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-runner-artwork-'))
})
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

describe.skipIf(!FFMPEG || !FFPROBE)('a repair with a poster that is not there', () => {
  it('finishes, and writes the file with no artwork', async () => {
    const source = join(dir, 'film.mp4')
    // No +faststart, so the index is at the end and the repair is a remux.
    await execFileAsync(FFMPEG!, [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24:duration=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-map', '0:v', '-map', '1:a',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      '-metadata:s:v:0', 'language=jpn', '-metadata:s:a:0', 'language=jpn',
      '-y', source
    ])
    const host = localHost()
    const probed = await probeFile(source, { ffprobePath: FFPROBE!, host })
    const result = analyzeFile(probed, DEFAULT_SETTINGS)
    expect(result.plan.strategy).not.toBe('none')

    let finished: Job | undefined
    const runner = new RepairRunner({ ffmpegPath: FFMPEG!, ffprobePath: FFPROBE! }, 1, (job) => {
      if (job.state === 'done' || job.state === 'failed' || job.state === 'skipped') finished = job
    }, host)
    runner.enqueue({
      result,
      settings: DEFAULT_SETTINGS,
      mode: 'safe-remux',
      edits: { artworkPath: join(dir, 'gone.jpg') }
    })
    for (let waited = 0; !finished && waited < 60_000; waited += 50) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    expect(finished?.state).toBe('done')

    const out = await probeFile(finished!.outputPath ?? source, { ffprobePath: FFPROBE!, host })
    expect(out.streams.filter((s) => s.kind === 'video')).toHaveLength(1)
    expect((await stat(finished!.outputPath ?? source)).size).toBeGreaterThan(0)
  })
})
