/**
 * What Arrivals does with a repair that did what it was allowed to.
 *
 * Arrivals is the unattended conveyor, and it used to hold anything whose
 * repair was skipped with "The conversion was skipped." — which says nothing
 * about the file. Now a file that cannot be direct played is re-encoded even
 * under Safe remux, and a file that is merely off-target has everything lossless
 * done to it, after which compliance judges what was *written* and says what is
 * genuinely left.
 *
 * The governing rule is that nothing is placed on a lower standard, so the
 * tests that matter most here are the ones that hold.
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
import { RepairRunner } from '@shared/plex/runner.js'
import { IntakeRun } from '@shared/intake/run.js'
import type { IntakeItem } from '@shared/intake/types.js'
import { isSettled } from '@shared/intake/types.js'
import type { AppSettings, EncoderCapabilities, Job } from '@shared/types.js'
import type { HttpReply, HttpRequest } from '@shared/providers/http.js'

const NVENC: EncoderCapabilities = {
  platform: 'linux',
  available: [],
  nvenc: true,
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
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-partial-'))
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

const DUNE = { id: 7, title: 'Dune', year: 2021, tmdbId: 438631, releaseDate: '2021-09-15' }

/** An arrival: a one-second MKV whose video is encoded with `codec`. */
async function arrive(codec: string, extra: string[] = [], file = 'dune.2021.mkv'): Promise<string> {
  const folder = join(watch, 'Dune.2021.1080p.BluRay-GROUP')
  await mkdir(folder, { recursive: true })
  const path = join(folder, file)
  await execFileAsync(
    FFMPEG!,
    [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:v', codec, ...extra, '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      '-metadata:s:v:0', 'language=eng', '-metadata:s:a:0', 'language=eng',
      '-y', path
    ],
    { timeout: 120_000 }
  )
  return folder
}

function settings(patch: Partial<AppSettings>): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    intakeEnabled: true,
    intakeWatchFolders: [watch],
    intakeMoviesRoot: movies,
    intakeSeriesRoot: series,
    intakeQuietSeconds: 0,
    movieTemplate: '{title} ({year})',
    episodeTemplate: '{show} - S{season}E{episode} - {title}',
    intakeTakeUnclaimed: true,
    radarrUrl: 'http://radarr.test',
    radarrApiKey: 'key',
    ...patch
  }
}

function radarrSaysReady(outputPath: string) {
  return async (request: HttpRequest): Promise<HttpReply> => {
    if (!request.url.includes('/api/v3/queue')) return { status: 404, text: '{}' }
    return {
      status: 200,
      text: JSON.stringify({
        records: [
          { title: 'the arrival', outputPath, status: 'completed', trackedDownloadState: 'importPending', movie: DUNE }
        ]
      })
    }
  }
}

async function runToSettled(
  folder: string,
  patch: Partial<AppSettings>,
  capabilities?: EncoderCapabilities
): Promise<IntakeItem> {
  const host = localHost()
  let run!: IntakeRun
  const runner = new RepairRunner(
    { ffmpegPath: FFMPEG!, ffprobePath: FFPROBE! },
    1,
    (job: Job) => run?.noteJob(job),
    host
  )
  run = new IntakeRun({
    settings: settings(patch),
    host,
    ffprobePath: FFPROBE!,
    fetch: radarrSaysReady(folder),
    convert: (result, convertSettings, mode, edits) =>
      runner.enqueue({ result, settings: convertSettings, mode, edits, caps: capabilities }),
    capabilities: capabilities ? () => capabilities : undefined,
    onItems: () => undefined,
    onHandled: () => undefined
  })
  for (let attempt = 0; attempt < 300; attempt++) {
    await run.round()
    const items = run.items()
    if (items.length > 0 && items.every((item) => isSettled(item.stage))) return items[0]!
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`nothing settled: ${run.items().map((item) => `${item.stage} ${item.note}`).join(' | ')}`)
}

describe.runIf(enabled)('an arrival whose repair did what it was allowed to', () => {
  it('files an arrival whose only problem was an unplayable codec', async () => {
    const folder = await arrive('mpeg2video', ['-q:v', '4'])
    const item = await runToSettled(folder, { intakeMode: 'safe-remux' })
    expect(item.stage, `${item.note} | ${(item.heldFor ?? []).join(' ')}`).toBe('done')
    // Filed because the re-encode really ran: what is in the library is not MPEG-2.
    const codec = item.converted?.streams.find((stream) => stream.kind === 'video')?.codec.toLowerCase()
    expect(['h264', 'hevc']).toContain(codec)
  }, 180_000)

  it('holds an off-target arrival on the target, not on "skipped"', async () => {
    const folder = await arrive('libx264', ['-preset', 'ultrafast'])
    const item = await runToSettled(
      folder,
      { intakeMode: 'safe-remux', preferredVideoEncoding: 'hevc' },
      NVENC
    )
    expect(item.stage, item.note).toBe('held')
    expect((item.heldFor ?? []).join(' ')).toContain('encoding')
    expect((item.heldFor ?? []).join(' ')).not.toContain('was skipped')
  }, 180_000)

  it('does not file an off-target arrival, whatever the mode says about lossless work', async () => {
    const folder = await arrive('libx264', ['-preset', 'ultrafast'])
    const item = await runToSettled(
      folder,
      { intakeMode: 'safe-remux', preferredVideoEncoding: 'hevc' },
      NVENC
    )
    expect(item.stage).not.toBe('done')
    expect(existsSync(join(movies, 'Dune (2021)', 'Dune (2021).m4v'))).toBe(false)
  }, 180_000)

  /*
   * The one case where nothing at all can be done short of the re-encode: the
   * file is already in the right container, so the job is skipped outright.
   * It is held, and the hint does not claim the file cannot be played.
   */
  it('holds a skipped, already-mp4 off-target arrival and says why', async () => {
    const folder = await arrive('libx264', ['-preset', 'ultrafast'], 'dune.2021.mp4')
    const item = await runToSettled(
      folder,
      { intakeMode: 'safe-remux', preferredVideoEncoding: 'hevc' },
      NVENC
    )
    expect(item.stage, item.note).not.toBe('done')
    expect(existsSync(join(movies, 'Dune (2021)', 'Dune (2021).m4v'))).toBe(false)
    const text = (item.heldFor ?? []).join(' ')
    if (text.includes('was skipped')) expect(text).toContain('video re-encode')
  }, 180_000)
})
