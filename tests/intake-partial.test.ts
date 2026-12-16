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
import { analyzeFile } from '@shared/plex/analyze.js'
import { complianceOf } from '@shared/intake/compliance.js'
import { mkv, mainAudio, video } from './fixtures.js'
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
  capabilities?: EncoderCapabilities,
  /** Stand in for the runner: report this job instead of running one. */
  fakeJob?: Partial<Job>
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
    convert: (result, convertSettings, mode, edits) => {
      if (!fakeJob) return runner.enqueue({ result, settings: convertSettings, mode, edits, caps: capabilities })
      const job = { id: 'fake-job', state: 'skipped', ...fakeJob } as Job
      setTimeout(() => run.noteJob(job), 50)
      return { ...job, state: 'queued' } as Job
    },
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
})

describe.runIf(enabled)('the hint on a skipped arrival', () => {
  const SAFE = { intakeMode: 'safe-remux' as const, preferredVideoEncoding: 'hevc' as const }

  /*
   * Real arrivals do not reach the runner's re-encode-only skip: the file is
   * always written into the staging folder under the template's name, so even
   * an mp4 already named correctly has a rename or a copy to do, and takes the
   * partial path instead (see the two tests below). So the hint is exercised
   * by reporting the job the runner would have skipped, once per reason the
   * plan can carry. The hint reads only the job's outcome, so it has to be
   * true whichever reason the plan holds.
   */
  it.each(['preference', 'requested', undefined] as const)(
    'names the re-encode, and not an unplayable file, when the reason is %s',
    async (reason) => {
      const folder = await arrive('libx264', ['-preset', 'ultrafast'], 'Dune (2021).mp4')
      const item = await runToSettled(folder, SAFE, NVENC, {
        outcome: 'needs-transcode',
        message: 'Needs a video re-encode, which safe remux will not do.',
        analysis: { plan: { transcodeReason: reason } } as Job['analysis']
      })
      const text = (item.heldFor ?? []).join(' ')
      expect(item.stage, item.note).toBe('held')
      expect(text).toContain('was skipped')
      expect(text).toContain('video re-encode')
      expect(text).toContain('a preference or a rule of yours')
      expect(text).toContain('lossless conversions only')
      expect(text).not.toMatch(/unplayable|not direct.?play/i)
      expect(existsSync(join(movies, 'Dune (2021)', 'Dune (2021).m4v'))).toBe(false)
    },
    180_000
  )

  it('holds a real off-target arrival on the finding, not on "skipped"', async () => {
    const folder = await arrive('libx264', ['-preset', 'ultrafast'], 'Dune (2021).mp4')
    const item = await runToSettled(folder, SAFE, NVENC)
    const text = (item.heldFor ?? []).join(' ')
    expect(item.stage, item.note).toBe('held')
    expect(text).toContain('not the preferred HEVC')
    expect(text).not.toContain('was skipped')
  }, 180_000)

  /* A rule of the user's that asks for the re-encode, with a report to name it. */
  it('holds a real arrival on the rule that asked for the re-encode', async () => {
    const folder = await arrive('libx264', ['-preset', 'ultrafast'], 'Dune (2021).mp4')
    const item = await runToSettled(folder, {
      intakeMode: 'safe-remux',
      userModules: [
        {
          id: 'user.rule-0',
          script:
            'name Re-encode h264\nwhen video.codec is h264\nreport warning "Rule wants it" "Re-encode this."\nfix transcode-video'
        }
      ]
    })
    const text = (item.heldFor ?? []).join(' ')
    expect(item.stage, item.note).toBe('held')
    expect(text).toContain('Rule wants it')
    expect(text).not.toContain('was skipped')
    expect(existsSync(join(movies, 'Dune (2021)', 'Dune (2021).m4v'))).toBe(false)
  }, 180_000)

  /* The runner skips for other reasons too, and the hint must not claim them. */
  it.each(['blocked', 'report-only'] as const)(
    'does not say a re-encode is all that is left when the skip was %s',
    async (outcome) => {
      const folder = await arrive('libx264', ['-preset', 'ultrafast', '-movflags', '+faststart'], 'Dune (2021).m4v')
      const item = await runToSettled(folder, SAFE, NVENC, { outcome, message: 'something else' })
      const text = (item.heldFor ?? []).join(' ')
      expect(item.stage).toBe('held')
      expect(text).toContain('was skipped: something else')
      expect(text).not.toContain('video re-encode')
      expect(text).not.toContain('lossless conversions only')
      expect(text).toContain('Open the queue')
    },
    180_000
  )
})

describe('what compliance says about a file still wanting a re-encode', () => {
  const offTarget = () =>
    analyzeFile(
      mkv([video({ language: 'eng', codec: 'h264' }), mainAudio({ index: 1, codec: 'aac', language: 'eng' })]),
      { ...DEFAULT_SETTINGS, preferredVideoEncoding: 'hevc' },
      undefined,
      NVENC
    )

  it('names the finding, as title and detail, beside the generic sentence', () => {
    const result = offTarget()
    expect(result.plan.strategy).toBe('transcode-video')
    const finding = result.findings.find((one) => one.code === 'video-encoding-off-target')!
    const verdict = complianceOf(result)
    expect(verdict.ok).toBe(false)
    expect(verdict.reasons.some((reason) => reason.startsWith('The rules still want a video re-encode'))).toBe(true)
    expect(verdict.reasons).toContain(`${finding.title} — ${finding.detail}`)
  })

  /*
   * The de-duplication is by object, so it only works while `unresolved` is
   * made of the very objects in `findings`. If that ever stops being so, a
   * blocker would be reported twice and this fails.
   */
  it('shares finding objects between findings and unresolved', () => {
    const result = offTarget()
    for (const finding of result.plan.unresolved) expect(result.findings).toContain(finding)
  })

  it('does not repeat a blocking finding', () => {
    const noAudio = analyzeFile(
      mkv([video({ language: 'eng', codec: 'mpeg2video' })]),
      { ...DEFAULT_SETTINGS, compatibilityAudio: 'off' },
      undefined,
      NVENC
    )
    const reasons = complianceOf(noAudio).reasons
    expect(new Set(reasons).size).toBe(reasons.length)
  })

  /*
   * A rule that asks for the re-encode names itself in the hold only if it
   * also has a report line: the finding is what carries its title and detail.
   */
  it('names a script rule when it reports, and holds on the generic sentence when it does not', () => {
    const file = mkv([video({ language: 'eng', codec: 'h264' }), mainAudio({ index: 1, codec: 'aac', language: 'eng' })])
    const rule = (lines: string) => ({
      ...DEFAULT_SETTINGS,
      userModules: [{ id: 'user.rule-0', script: `name Re-encode h264\nwhen video.codec is h264\n${lines}` }]
    })
    const reporting = analyzeFile(file, rule('report warning "Rule wants it" "Re-encode this."\nfix transcode-video'))
    expect(reporting.findings.find((one) => one.code === 'custom')?.remedy).toBe('transcode')
    expect(complianceOf(reporting).reasons.join(' ')).toContain('Rule wants it')

    const silent = analyzeFile(file, rule('fix transcode-video'))
    expect(silent.findings.some((one) => one.code === 'custom')).toBe(false)
    const reasons = complianceOf(silent).reasons
    expect(silent.plan.strategy).toBe('transcode-video')
    expect(reasons).toHaveLength(1)
    expect(reasons[0]).toContain('still want a video re-encode')
  })
})
