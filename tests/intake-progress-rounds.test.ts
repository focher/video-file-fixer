/**
 * What a watch folder does while a conversion is running.
 *
 * A repair reports itself about twice a second for as long as ffmpeg runs:
 * progress, stage changes, log lines. Every one of those reached the watch
 * folder, and the watch folder answered each by starting a whole round — the
 * Radarr queue, the Sonarr queue, and a recursive scan of every watch folder.
 *
 * On a real library that was eight conversions at once, each reporting twice a
 * second, against a watch folder on a network drive that takes a third of a
 * second to list. The diagnostics from the machine it was found on counted a
 * hundred and seventy rounds and eighty seconds of directory scanning across
 * four repairs, and the window was unusable for the whole of it.
 *
 * A round is worth starting when the job has stopped, because that is the
 * report the arrival can act on. A progress tick tells it nothing.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localHost } from './node-host.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { IntakeRun } from '@shared/intake/run.js'
import type { HttpReply, HttpRequest } from '@shared/providers/http.js'
import type { AppSettings, Job } from '@shared/types.js'

const run_ = promisify(execFile)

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

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-rounds-'))
  watch = join(dir, 'downloads')
  await mkdir(watch, { recursive: true })
})

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

/** A real, tiny film in its own release folder, as a download arrives. */
async function arrival(): Promise<{ folder: string; path: string }> {
  const folder = join(watch, 'Dune.2021.1080p.BluRay.x264-GROUP')
  await mkdir(folder, { recursive: true })
  const path = join(folder, 'dune.2021.mkv')
  await run_(FFMPEG!, [
    '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=duration=1:size=64x48:rate=5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-c:v', 'libx264', '-c:a', 'aac', '-shortest',
    '-y', path
  ])
  return { folder, path }
}

function settings(): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    intakeEnabled: true,
    intakeWatchFolders: [watch],
    intakeMoviesRoot: join(dir, 'Movies'),
    intakeSeriesRoot: join(dir, 'TV Shows'),
    intakeQuietSeconds: 0,
    intakeTakeUnclaimed: true,
    radarrUrl: 'http://radarr.test',
    radarrApiKey: 'key',
    metadataProviders: ['radarr']
  }
}

/** The job the stub conversion hands back, in whatever state the test wants. */
function job(state: Job['state'], message?: string): Job {
  return {
    id: 'job-1',
    sourcePath: 'unused',
    outputPath: join(dir, 'Movies', 'Dune (2021)', 'Dune (2021).m4v'),
    strategy: 'remux',
    mode: 'safe-remux',
    state,
    progress: { fraction: 0 },
    message,
    log: []
  }
}

describe.runIf(enabled)('a watch folder while a conversion runs', () => {
  it('starts no round for a job that is only reporting progress, and one for a job that has stopped', async () => {
    const { folder } = await arrival()

    let asked = 0
    const fetch = async (request: HttpRequest): Promise<HttpReply> => {
      asked += 1
      if (!request.url.includes('/api/v3/queue')) return { status: 404, text: '{}' }
      return {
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
    }

    const intake = new IntakeRun({
      settings: settings(),
      host: localHost(),
      ffprobePath: FFPROBE!,
      fetch,
      // The queue is not under test: the arrival only needs a job to wait on.
      convert: () => job('running'),
      onItems: () => undefined,
      onHandled: () => undefined
    })

    for (let round = 0; round < 8; round++) {
      await intake.round()
      if (intake.items()[0]?.stage === 'converting') break
    }
    expect(intake.items()[0]?.stage, 'the arrival should be waiting on a conversion').toBe('converting')

    // Twenty reports of the sort ffmpeg produces twice a second.
    const quiet = asked
    for (let tick = 0; tick < 20; tick++) intake.noteJob(job('running', `Converting… ${tick}%`))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(asked, 'a progress tick must not start a round').toBe(quiet)

    // And the note still follows the job, which is what the panel shows.
    expect(intake.items()[0]?.note).toBe('Converting… 19%')

    // The report that matters does start one.
    intake.noteJob(job('failed', 'ffmpeg exited with code 1'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(asked, 'a job that has stopped must start a round').toBeGreaterThan(quiet)
  })
})
