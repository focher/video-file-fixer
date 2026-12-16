/**
 * A repair never does nothing.
 *
 * A plan that wants a video re-encode, in a mode that will not run one, used
 * to skip the whole job: the wrong container, the unnamed tracks and the bad
 * language tag all stayed, and the one line said "Needs a video re-encode".
 * Now the repair does everything it is allowed to do and says what is left.
 *
 * Runner tests here use `ffmpegPath: '/bin/false'`, so no real file is
 * produced. What a job is *queued as* is read off the job `enqueue` returns;
 * the finished state is read from a rename (which needs no ffmpeg) and, where
 * ffmpeg is installed, from a real remux.
 */

import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { probeFile } from '@shared/plex/probe.js'
import { RepairRunner } from '@shared/plex/runner.js'
import { complianceOf } from '@shared/intake/compliance.js'
import type { AppSettings, EncoderCapabilities, Job, MediaFile, RepairMode } from '@shared/types.js'
import { localHost } from './node-host.js'
import { mainAudio, mkv, mp4, video } from './fixtures.js'

const execFileAsync = promisify(execFile)

const CPU_ONLY: EncoderCapabilities = {
  platform: 'linux',
  available: [],
  nvenc: false,
  videotoolbox: false,
  qsv: false,
  amf: false,
  libplacebo: false
}
const NVENC: EncoderCapabilities = { ...CPU_ONLY, nvenc: true }

const SETTINGS: AppSettings = { ...DEFAULT_SETTINGS, preferredVideoEncoding: 'hevc', outputPlacement: 'in-place' }
const codes = (result: ReturnType<typeof analyzeFile>): string[] => result.findings.map((f) => f.code)
const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** H.264 in an MKV, so the container is wrong *and* the encoding is off-target. */
const OFF_TARGET_BUT_ALSO_WRONG_CONTAINER = mkv([
  video({ language: 'eng' }),
  mainAudio({ index: 1, language: 'eng' })
])
/** Right container, right everything, and merely not HEVC. */
const ONLY_NEEDS_A_REENCODE = mp4(
  [video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })],
  { faststart: true }
)
/** MPEG-2 cannot be direct played, whatever the mode says. */
const MPEG2 = mkv([video({ language: 'eng', codec: 'mpeg2video', profile: 'Main' }), mainAudio({ index: 1, language: 'eng' })])

function enqueue(file: MediaFile, mode: RepairMode, settings: AppSettings = SETTINGS): { job: Job; runner: RepairRunner } {
  const runner = new RepairRunner({ ffmpegPath: '/bin/false', ffprobePath: '/bin/false' }, 1, () => undefined, localHost())
  const result = analyzeFile(file, settings, undefined, NVENC)
  const job = runner.enqueue({ result, settings, mode, caps: NVENC })
  return { job, runner }
}

describe('a re-encode the mode will not run', () => {
  it('does the lossless work on a file it may not re-encode', () => {
    const before = analyzeFile(OFF_TARGET_BUT_ALSO_WRONG_CONTAINER, SETTINGS, undefined, NVENC)
    expect(before.plan.requiresTranscode).toBe(true)
    expect(before.plan.transcodeReason).toBe('preference')

    const { job } = enqueue(OFF_TARGET_BUT_ALSO_WRONG_CONTAINER, 'safe-remux')
    // Queued to run, not skipped; and the plan it runs has the remux and no encode.
    expect(job.state).toBe('queued')
    expect(job.strategy).toBe('remux')
    expect(job.analysis?.plan.videoTranscode).toBeUndefined()
    expect(job.analysis?.plan.requiresTranscode).toBe(false)
    // What it could not do stays on the plan, so the report says so.
    expect(job.analysis?.plan.unresolved.map((f) => f.code)).toContain('video-encoding-off-target')
  })

  it('skips rather than rewrite a file with nothing else to do', () => {
    const { job } = enqueue(ONLY_NEEDS_A_REENCODE, 'safe-remux')
    expect(job.state).toBe('skipped')
    expect(job.outcome).toBe('needs-transcode')
  })

  it('treats a missing reason as a preference, never as permission to override the mode', () => {
    const result = analyzeFile(ONLY_NEEDS_A_REENCODE, SETTINGS, undefined, NVENC)
    delete result.plan.transcodeReason
    const runner = new RepairRunner({ ffmpegPath: '/bin/false', ffprobePath: '/bin/false' }, 1, () => undefined, localHost())
    const job = runner.enqueue({ result, settings: SETTINGS, mode: 'safe-remux', caps: NVENC })
    expect(job.state).toBe('skipped')
    expect(job.outcome).toBe('needs-transcode')
  })

  it('does not let a partly repaired file read as approved', () => {
    // Runner tests never produce a real file, so the written result is
    // modelled: the source with what the partial repair was allowed to change
    // (the container) changed, and the video untouched.
    const AS_WRITTEN = mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], { faststart: true })
    const after = analyzeFile(AS_WRITTEN, SETTINGS, undefined, CPU_ONLY)
    expect(after.verdict).not.toBe('ok')
    expect(codes(after)).toContain('video-encoding-off-target')
  })

  it('does not let Arrivals place a file whose plan is still unfinished', () => {
    // On a machine that can encode, the written file still plans a re-encode,
    // and compliance holds a file whose strategy is anything but `none`.
    const AS_WRITTEN = mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], { faststart: true })
    const withGpu = analyzeFile(AS_WRITTEN, SETTINGS, undefined, NVENC)
    expect(complianceOf(withGpu).ok).toBe(false)
    // The partial path is only ever taken when the plan *wanted* a re-encode,
    // which on a machine without an encoder only an unplayable or requested
    // one does, and those are unchanged by the partial repair, so the same
    // rules ask for it again on the written file.
  })

  it('does the lossless fixes that a re-encode would have made unnecessary', () => {
    // An H.264 Level 4.2 stream that fits 4.1: relabelling it is a header
    // rewrite. The re-encode would have set the level itself, so the relabel
    // used to stand aside for it, and with the re-encode declined nothing did it.
    const LEVEL_42 = mkv([video({ language: 'eng', level: 42 }), mainAudio({ index: 1, language: 'eng' })])
    const planned = analyzeFile(LEVEL_42, SETTINGS, undefined, NVENC)
    expect(planned.plan.requiresTranscode).toBe(true)

    const { job } = enqueue(LEVEL_42, 'safe-remux')
    expect(job.state).toBe('queued')
    expect(job.analysis?.plan.videoLevel).toBe(41)
    expect(job.analysis?.plan.actions.map((a) => a.label).join(' ')).toContain('relabel H.264 Level 4.2 as 4.1')
    expect(job.analysis?.plan.videoTranscode).toBeUndefined()
  })

  it('keeps the matched tags when it plans again', () => {
    const runner = new RepairRunner({ ffmpegPath: '/bin/false', ffprobePath: '/bin/false' }, 1, () => undefined, localHost())
    const edits = { tags: { title: 'Dune', date: '2021', hd_video: '2' } }
    const result = analyzeFile(OFF_TARGET_BUT_ALSO_WRONG_CONTAINER, SETTINGS, edits, NVENC)
    const job = runner.enqueue({ result, settings: SETTINGS, mode: 'safe-remux', caps: NVENC, edits })
    expect(job.strategy).toBe('remux')
    expect(job.analysis?.plan.metadataTags).toMatchObject({ title: 'Dune', hd_video: '2' })
  })

  it('re-encodes an unplayable file even in a lossless-only mode', () => {
    const { job } = enqueue(MPEG2, 'safe-remux')
    expect(job.state).toBe('queued')
    expect(job.strategy).toBe('transcode-video')
  })

  it('still writes nothing at all in report mode', () => {
    const { job } = enqueue(MPEG2, 'report')
    expect(job.outcome).toBe('report-only')
    expect(job.state).toBe('skipped')
  })
})

describe('a partly repaired job, finished', () => {
  let dir: string
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'videofilefixer-partial-'))
  })
  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true })
  })

  it('says what remains when the only lossless work was a rename', async () => {
    const folder = join(dir, 'TV', 'Barry')
    await mkdir(folder, { recursive: true })
    const path = join(folder, 'barry.s01e08.m4v')
    await writeFile(path, 'not really a film')
    const file = mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], {
      faststart: true,
      path,
      fileName: 'barry.s01e08.m4v',
      tags: { show: 'Barry', season_number: '1', episode_id: '8', episode_sort: '8', title: 'Know Your Truth' }
    })
    const settings = { ...SETTINGS, episodeTemplate: '{show} - S{season}E{episode} - {title}' }

    const seen: Job[] = []
    const runner = new RepairRunner({ ffmpegPath: '/bin/false', ffprobePath: '/bin/false' }, 1, (job) => seen.push(job), localHost())
    const result = analyzeFile(file, settings, undefined, NVENC)
    expect(result.plan.requiresTranscode).toBe(true)
    runner.enqueue({ result, settings, mode: 'safe-remux', caps: NVENC })
    for (let waited = 0; !seen.some((j) => j.state === 'done') && waited < 5000; waited += 25) await settle(25)

    const job = seen.find((j) => j.state === 'done')!
    expect(job.state).toBe('done')
    expect(job.outcome).toBe('partly-repaired')
    expect(job.message).toContain('renamed')
    expect(job.message).toContain('still needs')
    // Built from what remains, not from a stock sentence.
    expect(job.message).toContain('not the preferred HEVC')
  })

  it('never lets a partial job finish as already-right, or lose its note on any outcome', () => {
    const runner = new RepairRunner({ ffmpegPath: '/bin/false', ffprobePath: '/bin/false' }, 1, () => undefined, localHost())
    const internals = runner as unknown as { leftovers: Map<string, string>; withLeftover(job: Job): Job }
    internals.leftovers.set('j', 'still needs a video re-encode')
    const done = (outcome: Job['outcome'], message?: string): Job =>
      ({ id: 'j', state: 'done', outcome, message }) as Job

    const same = internals.withLeftover(done('already-right', 'Already Plex-ready'))
    expect(same.outcome).toBe('partly-repaired')
    expect(same.message).toContain('still needs a video re-encode')
    expect(internals.withLeftover(done(undefined)).outcome).toBe('partly-repaired')
    // Outcomes that already say something is wrong keep their word and gain the note.
    const blocked = internals.withLeftover(done('blocked', 'Nothing fixes this'))
    expect(blocked.outcome).toBe('blocked')
    expect(blocked.message).toContain('still needs a video re-encode')
    // A job that did not finish is left alone.
    expect(internals.withLeftover({ id: 'j', state: 'failed' } as Job).outcome).toBeUndefined()
  })

  it('names every place a re-encode can be allowed, in every message that tells you to', () => {
    const source = readFileSync(new URL('../src/shared/plex/runner.ts', import.meta.url), 'utf8')
    const lines = source.split('\n').filter((line) => /Set this file|set this file/.test(line) && line.includes('Force transcode'))
    expect(lines.length).toBeGreaterThanOrEqual(3)
    for (const line of lines) expect(line).toContain('watch folder')
    expect(source).not.toMatch(/this file or (its )?folder to Force transcode/i)
  })

  it('does not keep a note about a job once it has stopped', async () => {
    const runner = new RepairRunner({ ffmpegPath: '/bin/false', ffprobePath: '/bin/false' }, 1, () => undefined, localHost())
    runner.enqueue({ result: analyzeFile(OFF_TARGET_BUT_ALSO_WRONG_CONTAINER, SETTINGS, undefined, NVENC), settings: SETTINGS, mode: 'safe-remux', caps: NVENC })
    for (let waited = 0; waited < 3000 && runner.list()[0]?.state !== 'failed'; waited += 25) await settle(25)
    expect(runner.list()[0]?.state).toBe('failed')
    expect((runner as unknown as { leftovers: Map<string, string> }).leftovers.size).toBe(0)
  })

  const FFMPEG = ['/opt/homebrew/bin', '/usr/local/bin', ...(process.env.PATH ?? '').split(':')]
    .map((d) => join(d, 'ffmpeg'))
    .find((p) => existsSync(p))
  const FFPROBE = FFMPEG?.replace(/ffmpeg$/, 'ffprobe')

  it.runIf(Boolean(FFMPEG && FFPROBE && existsSync(FFPROBE)))(
    'does the lossless work on a file it may not re-encode, for real',
    { timeout: 60_000 },
    async () => {
      const folder = join(dir, 'Movies')
      await mkdir(folder, { recursive: true })
      const path = join(folder, 'Example.mkv')
      await execFileAsync(FFMPEG!, [
        '-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24:duration=2',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
        '-map', '0:v', '-map', '1:a',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-level:v', '4.2', '-c:a', 'aac',
        '-metadata:s:v:0', 'language=eng', '-metadata:s:a:0', 'language=eng',
        '-y', path
      ])
      const probed = await probeFile(path, { ffprobePath: FFPROBE!, host: localHost() })
      const result = analyzeFile(probed, SETTINGS, undefined, NVENC)
      expect(result.plan.requiresTranscode).toBe(true)

      let finished: Job | undefined
      const runner = new RepairRunner({ ffmpegPath: FFMPEG!, ffprobePath: FFPROBE! }, 1, (job) => {
        if (job.state === 'done' || job.state === 'failed' || job.state === 'skipped') finished = job
      }, localHost())
      runner.enqueue({ result, settings: SETTINGS, mode: 'safe-remux', caps: NVENC })
      for (let waited = 0; !finished && waited < 50_000; waited += 50) await settle(50)

      expect(finished?.state).toBe('done')
      expect(finished?.outcome).toBe('partly-repaired')
      expect(finished?.message).toContain('still needs')

      const written = await probeFile(finished!.outputPath, { ffprobePath: FFPROBE!, host: localHost() })
      expect(written.container).toBe('mp4')
      const after = analyzeFile(written, SETTINGS, undefined, NVENC)
      expect(after.verdict).not.toBe('ok')
      expect(codes(after)).toContain('video-encoding-off-target')
      // The lossless fix a re-encode would have pre-empted was done as well.
      expect(codes(after)).not.toContain('video-level-too-high')
      expect(finished?.message).toContain('not the preferred HEVC')
    }
  )
})
