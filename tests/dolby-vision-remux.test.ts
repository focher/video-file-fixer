/**
 * Giving a converted Dolby Vision picture its timestamps back.
 *
 * From a real Windows run at 0.8.14. A 58 GB profile-7 remux: `dovi_tool`
 * rewrote the picture as 8.1 over twenty-two minutes, and the remux that
 * followed died 133 milliseconds later with
 *
 *     [matroska] Can't write packet with unknown timestamp
 *     [vost#0:0/copy] Error submitting a packet to the muxer: Invalid argument
 *
 * It was not the film. The same failure reproduces on a three-second file
 * built for the purpose, because `dovi_tool` writes Annex B HEVC — a raw
 * elementary stream, which carries no timing at all — and the Matroska muxer
 * will not take a packet whose pts is unset. Every profile-7 conversion that
 * had to stay in MKV failed this way, always, and only after paying for the
 * conversion in full.
 *
 * The `-r` the command already had does not help: it sets the rate the
 * demuxer declares, and a declared rate is not a timestamp.
 *
 * These tests run ffmpeg rather than reading the arguments, because reading
 * them is exactly what missed this: the old command *looked* like it set the
 * frame rate.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildRepairCommand } from '@shared/plex/command.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { mainAudio, mkv, video } from './fixtures.js'

const run = promisify(execFile)

function which(binary: string): string | undefined {
  for (const dir of [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin']) {
    if (dir && existsSync(join(dir, binary))) return join(dir, binary)
  }
  return undefined
}

const FFMPEG = which('ffmpeg')
const FFPROBE = which('ffprobe')
const hasFfmpeg = Boolean(FFMPEG && FFPROBE)

/** 24000/1001, as the probe hands it over: a float, not a ratio. */
const FILM_RATE = 24000 / 1001

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-dovi-'))
})

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

/** A short film with one picture and one audio track. */
async function buildSource(path: string): Promise<void> {
  await run(FFMPEG!, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=24:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-c:v', 'libx265', '-x265-params', 'log-level=none',
    '-c:a', 'aac', '-f', 'matroska', '-y', path
  ])
}

/** What `dovi_tool` leaves behind: Annex B HEVC, no container, no timing. */
async function buildConverted(from: string, path: string): Promise<void> {
  await run(FFMPEG!, [
    '-hide_banner', '-loglevel', 'error', '-i', from,
    '-map', '0:0', '-c', 'copy', '-bsf:v', 'hevc_mp4toannexb', '-f', 'hevc', '-y', path
  ])
}

async function probe(path: string, entries: string): Promise<string> {
  const { stdout } = await run(FFPROBE!, [
    '-hide_banner', '-loglevel', 'error', '-show_entries', entries, '-of', 'csv=p=0', path
  ])
  return stdout.trim()
}

/**
 * The plan the real failure ran under: the picture is copied, not re-encoded.
 *
 * `convert-dolby-vision-7` hands the rewritten picture over as bytes to carry
 * through — the whole point of it is that the film is not re-encoded — so a
 * plan that transcodes is not this repair, and would hide the fault besides.
 */
function copyingTheVideo<T extends { plan: { videoTranscode?: unknown } }>(result: T): T {
  return { ...result, plan: { ...result.plan, videoTranscode: undefined } }
}

describe.skipIf(!hasFfmpeg)('remuxing a converted Dolby Vision picture', () => {
  const settings = { ...DEFAULT_SETTINGS, allowHevc: true, targetContainer: 'mkv' as const, remuxMkvToMp4: false }

  /** The command the app would build, pointed at real files. */
  async function commandFor(container: 'mkv' | 'mp4'): Promise<{ args: string[]; output: string }> {
    const source = join(dir, 'source.mkv')
    const hevc = join(dir, 'dovi.hevc')
    await buildSource(source)
    await buildConverted(source, hevc)

    const file = mkv(
      [
        video({ index: 0, codec: 'hevc', language: 'eng', frameRate: FILM_RATE }),
        mainAudio({ index: 1, codec: 'aac', language: 'eng' })
      ],
      { path: source, fileName: 'source.mkv' }
    )
    // `remuxMkvToMp4` is what actually moves an MKV source to MP4; the
    // target container alone leaves the planner keeping what it was given.
    const use = { ...settings, targetContainer: container, remuxMkvToMp4: container === 'mp4' }
    const output = join(dir, `out.${container}`)
    const built = buildRepairCommand({
      result: copyingTheVideo(analyzeFile(file, use)),
      settings: use,
      outputPath: output,
      convertedVideo: { streamIndex: 0, path: hevc, frameRate: FILM_RATE }
    })
    // The guard that caught this test lying. A plan that re-encodes makes the
    // encoder produce timestamps, so the mux succeeds whatever the raw stream
    // carried — which is exactly how the first draft of these tests passed
    // with the fix removed.
    expect(built.args).toContain('-c:v')
    expect(built.args[built.args.indexOf('-c:v') + 1]).toBe('copy')
    // And that the container asked for is the container built, or the MP4
    // case below would be a second Matroska test wearing its name.
    expect(built.args[built.args.indexOf('-f') + 1]).toBe(container === 'mp4' ? 'mp4' : 'matroska')
    return { args: built.args, output }
  }

  it('writes an MKV instead of dying on the first packet', async () => {
    const { args, output } = await commandFor('mkv')
    // Fails loudly with ffmpeg's own words if the mux is refused again.
    await run(FFMPEG!, ['-hide_banner', '-nostdin', '-loglevel', 'error', ...args])
    expect(existsSync(output)).toBe(true)
    expect(await probe(output, 'format=nb_streams')).not.toBe('')
  }, 60_000)

  it('gives the picture the film’s own rate, not the raw default of 25', async () => {
    const { args, output } = await commandFor('mkv')
    await run(FFMPEG!, ['-hide_banner', '-nostdin', '-loglevel', 'error', ...args])
    // 24000/1001 exactly. A film left at 25 runs four per cent fast and walks
    // away from its own audio, which is the whole reason a rate is passed.
    expect(await probe(output, 'stream=r_frame_rate')).toContain('24000/1001')
  }, 60_000)

  it('keeps every frame and the audio beside them', async () => {
    const { args, output } = await commandFor('mkv')
    await run(FFMPEG!, ['-hide_banner', '-nostdin', '-loglevel', 'error', ...args])
    const { stdout } = await run(FFPROBE!, [
      '-hide_banner', '-loglevel', 'error', '-count_packets',
      '-show_entries', 'stream=codec_type,nb_read_packets', '-of', 'csv=p=0', output
    ])
    const rows = stdout.trim().split('\n')
    expect(rows.some((r) => r.startsWith('video') && Number(r.split(',')[1]) === 48)).toBe(true)
    expect(rows.some((r) => r.startsWith('audio') && Number(r.split(',')[1]) > 0)).toBe(true)
  }, 60_000)

  /*
   * MP4 never failed, which is why this went unnoticed for so long: that
   * muxer invents timestamps rather than refusing, taking them from the
   * stream's VUI where there is one and from 25 fps where there is not.
   *
   * This test does not prove the second half — a stream built by ffmpeg has
   * a VUI, so it comes out right either way, and the test passes with the
   * filter removed. It is here as a regression guard: the filter must not
   * disturb the container that was already working.
   */
  it('leaves MP4 correct, which it already was', async () => {
    const { args, output } = await commandFor('mp4')
    await run(FFMPEG!, ['-hide_banner', '-nostdin', '-loglevel', 'error', ...args])
    expect(await probe(output, 'stream=r_frame_rate')).toContain('24000/1001')
  }, 60_000)
})

describe('the arguments that carry the timestamps', () => {
  const settings = { ...DEFAULT_SETTINGS, allowHevc: true, targetContainer: 'mkv' as const, remuxMkvToMp4: false }
  const file = mkv([
    video({ index: 0, codec: 'hevc', language: 'eng', frameRate: FILM_RATE }),
    mainAudio({ index: 1, codec: 'aac', language: 'eng' })
  ])

  const built = (converted = true): string[] =>
    buildRepairCommand({
      result: copyingTheVideo(analyzeFile(file, settings)),
      settings,
      outputPath: '/out/film.mkv',
      convertedVideo: converted
        ? { streamIndex: 0, path: '/scratch/dovi.hevc', frameRate: FILM_RATE }
        : undefined
    }).args

  it('scopes the filter to the real picture, never to artwork', () => {
    const args = built()
    const at = args.findIndex((a) => a.startsWith('-bsf:v:'))
    expect(at).toBeGreaterThanOrEqual(0)
    // `-bsf:v` with no ordinal reaches every video output, a poster included.
    expect(args[at]).toBe('-bsf:v:0')
    expect(args[at + 1]).toContain('setts=ts=N/')
  })

  it('leaves an ordinary repair alone', () => {
    expect(built(false).some((a) => a.includes('setts'))).toBe(false)
  })
})
