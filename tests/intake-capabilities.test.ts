/**
 * What an arrival's analysis is told about the machine.
 *
 * No rule reads the capabilities yet, so the only honest place to see them
 * arrive is at the door of the analysis. `analyzeFile` is wrapped, not
 * replaced: every call still runs the real rules on a real probed file.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localHost } from './node-host.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { RepairRunner } from '@shared/plex/runner.js'
import { IntakeRun, type IntakeDeps } from '@shared/intake/run.js'
import type { IntakeItem } from '@shared/intake/types.js'
import { isSettled } from '@shared/intake/types.js'
import type { AppSettings, EncoderCapabilities, Job } from '@shared/types.js'
import type { HttpReply, HttpRequest } from '@shared/providers/http.js'

const seen = vi.hoisted(() => ({ calls: [] as unknown[][] }))
vi.mock('@shared/plex/analyze.js', async (importActual) => {
  const actual = await importActual<typeof import('@shared/plex/analyze.js')>()
  return {
    ...actual,
    analyzeFile: (...args: Parameters<typeof actual.analyzeFile>) => {
      seen.calls.push(args)
      return actual.analyzeFile(...args)
    }
  }
})

const NONE: EncoderCapabilities = {
  platform: 'linux',
  available: [],
  nvenc: false,
  videotoolbox: false,
  qsv: false,
  amf: false,
  libplacebo: false
}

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
let movies: string
let series: string

beforeEach(async () => {
  if (!enabled) return
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-intake-'))
  watch = join(dir, 'downloads')
  movies = join(dir, 'library', 'Movies')
  series = join(dir, 'library', 'TV Shows')
  await mkdir(watch, { recursive: true })
  await mkdir(movies, { recursive: true })
  await mkdir(series, { recursive: true })
})

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

/** An arrival: a small MKV with a couple of tracks and no useful tags. */
async function arrive(folder: string, name: string, extra: string[] = []): Promise<string> {
  await mkdir(folder, { recursive: true })
  const path = join(folder, name)
  await execFileAsync(
    FFMPEG!,
    [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      '-metadata:s:v:0', 'language=eng', '-metadata:s:a:0', 'language=eng',
      ...extra,
      '-y', path
    ],
    { timeout: 120_000 }
  )
  return path
}

function settings(patch: Partial<AppSettings> = {}): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    intakeEnabled: true,
    intakeWatchFolders: [watch],
    intakeMoviesRoot: movies,
    intakeSeriesRoot: series,
    intakeQuietSeconds: 0,
    // Plex's own spelling, named here rather than taken from the defaults:
    // these tests are about where a file lands, not about which pattern
    // ships, and the two should not be able to break each other.
    movieTemplate: '{title} ({year})',
    episodeTemplate: '{show} - S{season}E{episode} - {title}',
    intakeTakeUnclaimed: true,
    radarrUrl: 'http://radarr.test',
    radarrApiKey: 'key',
    ...patch
  }
}

/** A Radarr queue answering with one finished download of `outputPath`. */
function radarrSaysReady(outputPath: string, movie: Record<string, unknown>) {
  return async (request: HttpRequest): Promise<HttpReply> => {
    if (!request.url.includes('/api/v3/queue')) return { status: 404, text: '{}' }
    return {
      status: 200,
      text: JSON.stringify({
        records: [
          { title: 'the arrival', outputPath, status: 'completed', trackedDownloadState: 'importPending', movie }
        ]
      })
    }
  }
}

interface Harness {
  run: IntakeRun
  items: () => IntakeItem[]
  handled: { path: string; sizeBytes: number }[]
  settle: () => Promise<IntakeItem[]>
}

function harness(
  appSettings: AppSettings,
  fetch: (request: HttpRequest) => Promise<HttpReply>,
  extra: Partial<IntakeDeps> = {}
): Harness {
  const host = localHost()
  const handled: { path: string; sizeBytes: number }[] = []
  let latest: IntakeItem[] = []

  let run!: IntakeRun
  const runner = new RepairRunner(
    { ffmpegPath: FFMPEG!, ffprobePath: FFPROBE! },
    1,
    (job: Job) => run?.noteJob(job),
    host
  )

  run = new IntakeRun({
    settings: appSettings,
    host,
    ffprobePath: FFPROBE!,
    fetch,
    convert: (result, convertSettings, mode) => runner.enqueue({ result, settings: convertSettings, mode }),
    onItems: (items) => {
      latest = [...items]
    },
    onHandled: (path, sizeBytes) => handled.push({ path, sizeBytes }),
    ...extra
  })

  const settle = async (): Promise<IntakeItem[]> => {
    for (let attempt = 0; attempt < 120; attempt++) {
      await run.round()
      const items = run.items()
      if (items.length > 0 && items.every((item) => isSettled(item.stage))) return items
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw new Error(`nothing settled: ${run.items().map((item) => `${item.stage} ${item.note}`).join(' | ')}`)
  }

  return { run, items: () => latest, handled, settle }
}


const DUNE = { id: 7, title: 'Dune', year: 2021, tmdbId: 438631, releaseDate: '2021-09-15' }

async function arrival(extra: Partial<IntakeDeps>): Promise<IntakeItem> {
  const folder = join(watch, 'Dune.2021.1080p.BluRay.x264-GROUP')
  await arrive(folder, 'dune.2021.mkv')
  const kit = harness(settings(), radarrSaysReady(folder, DUNE), extra)
  const [item] = await kit.settle()
  expect(item.stage, item.note).toBe('done')
  return item
}

beforeEach(() => {
  seen.calls.length = 0
})

describe.runIf(enabled)('an arrival, and what it is told about the machine', () => {
  it('hands the capabilities to both analyses of an arrival', async () => {
    const caps: EncoderCapabilities = { ...NONE, nvenc: true }
    await arrival({ capabilities: () => caps })

    // Once for the conversion, once for the check of what it wrote.
    expect(seen.calls).toHaveLength(2)
    for (const call of seen.calls) expect(call[3]).toBe(caps)
  }, 180_000)

  it('analyses as before when nothing supplies a getter', async () => {
    await arrival({})

    expect(seen.calls).toHaveLength(2)
    for (const call of seen.calls) expect(call[3]).toBeUndefined()
  }, 180_000)

  it('asks again each time rather than keeping the first answer', async () => {
    const first: EncoderCapabilities = { ...NONE, qsv: true }
    const second: EncoderCapabilities = { ...NONE, amf: true }
    const answers = [first, second]
    let asked = 0
    await arrival({ capabilities: () => answers[Math.min(asked++, answers.length - 1)] })

    expect(seen.calls.map((call) => call[3])).toEqual([first, second])
  }, 180_000)
})
