/**
 * What an arrival hands the repair runner besides the plan.
 *
 * The runner may have to plan again (a re-encode the mode will not run is
 * dropped and everything else is still done), and to do that it needs what the
 * plan was built from: the tags the lookup matched and the `hd_video` read off
 * the film. Without them the staged file is written without its tags and under
 * a name derived from them.
 *
 * The answer those tags were made from travels with them for a different
 * reason. Arrivals searches before any job exists, so the runner never sees a
 * lookup note on this route and `MetadataEdit.match` is the only thing that
 * can tell it whose answer the job is about to show — which is how a job named
 * out of TheTVDB's records comes to carry their attribution.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { IntakeRun } from '@shared/intake/run.js'
import type { MetadataEdit } from '@shared/types.js'
import type { HttpReply, HttpRequest } from '@shared/providers/http.js'
import { localHost } from './node-host.js'

const execFileAsync = promisify(execFile)
const which = (binary: string): string | undefined =>
  [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin']
    .map((d) => join(d, binary))
    .find((p) => existsSync(p))
const FFMPEG = which('ffmpeg')
const FFPROBE = which('ffprobe')

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-intake-edits-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe.runIf(Boolean(FFMPEG && FFPROBE))('an arrival being converted', () => {
  it('passes the matched tags, the hd flag and the answer they came from', async () => {
    const watch = join(dir, 'downloads')
    const folder = join(watch, 'Dune.2021.1080p')
    const movies = join(dir, 'Movies')
    await mkdir(folder, { recursive: true })
    await mkdir(movies, { recursive: true })
    const source = join(folder, 'dune.2021.mkv')
    await execFileAsync(FFMPEG!, [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', source
    ])

    let given: MetadataEdit | undefined
    const run = new IntakeRun({
      settings: {
        ...DEFAULT_SETTINGS,
        intakeEnabled: true,
        intakeWatchFolders: [watch],
        intakeMoviesRoot: movies,
        intakeSeriesRoot: join(dir, 'TV'),
        intakeQuietSeconds: 0,
        movieTemplate: '{title} ({year})',
        intakeTakeUnclaimed: true,
        radarrUrl: 'http://radarr.test',
        radarrApiKey: 'key'
      },
      host: localHost(),
      ffprobePath: FFPROBE!,
      fetch: async (request: HttpRequest): Promise<HttpReply> =>
        request.url.includes('/api/v3/queue')
          ? {
              status: 200,
              text: JSON.stringify({
                records: [
                  {
                    title: 'the arrival',
                    outputPath: folder,
                    status: 'completed',
                    trackedDownloadState: 'importPending',
                    movie: { id: 7, title: 'Dune', year: 2021, tmdbId: 438631, releaseDate: '2021-09-15' }
                  }
                ]
              })
            }
          : { status: 404, text: '{}' },
      convert: (_result, _settings, _mode, edits) => {
        given = edits
        return undefined
      },
      onItems: () => undefined,
      onHandled: () => undefined
    })
    for (let i = 0; i < 40 && !given; i++) {
      await run.round()
      await new Promise((resolve) => setTimeout(resolve, 50))
    }

    expect(given?.tags?.title).toBe('Dune')
    expect(given?.tags?.hd_video).toBeDefined()
    // And the match itself, which is not written anywhere: it is how the
    // runner is told which service's words the job is about to show.
    expect(given?.match?.provider).toBe('radarr')
    expect(given?.match?.title).toBe('Dune')
  }, 60_000)
})
