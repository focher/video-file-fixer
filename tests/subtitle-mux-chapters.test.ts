/**
 * Writing a subtitle into a film that has chapters.
 *
 * Reported as "it generated the subtitle, then failed and added nothing, and
 * it worked before". It had always worked, on films with no chapters.
 *
 * ffmpeg does not treat an MP4 chapter track as metadata. It reads it as a
 * stream — codec `bin_data`, tag `text` — so `-map 0` asks for it by name,
 * and the mov muxer has no way to write one back:
 *
 *     [ipod] Tag text incompatible with output codec id '98314' ([0][0][0][0])
 *     [out#0/ipod] Could not write header (incorrect codec parameters ?)
 *     Nothing was written into output file…
 *
 * `98314` is `AV_CODEC_ID_BIN_DATA`. The header is refused before a packet is
 * written, so the output is an empty file and the film is left alone — which
 * is the one good thing about it.
 *
 * The same function went on to be reported twice more, and the other two are
 * here too because they are the same mistake: it was written without the
 * lessons the repair command had already paid for.
 *
 *  - ffmpeg picks its muxer from the extension unless told otherwise, and
 *    `.m4v` selects `ipod`, which has no codec tag for HEVC. Every HEVC film
 *    could be transcribed and then not written.
 *  - a copy into MP4 writes the index at the end by default, so adding a
 *    subtitle to a faststart film moved its index to the back — a track added
 *    to help a remote client, at the cost of what lets one start playing.
 *
 * Real binaries throughout, because every claim here is about what ffmpeg
 * actually does. A stub would have agreed with whatever this file said.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildSubtitleMuxCommand } from '@shared/plex/command.js'
import { probeFile } from '@shared/plex/probe.js'
import { localHost } from './node-host.js'

const run = promisify(execFile)

function find(binary: string): string | undefined {
  for (const dir of [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin']) {
    if (dir && existsSync(join(dir, binary))) return join(dir, binary)
  }
  return undefined
}

const FFMPEG = find('ffmpeg')
const FFPROBE = find('ffprobe')
const enabled = Boolean(FFMPEG && FFPROBE)

let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-submux-'))
})
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

/** A film with two chapters and no subtitles — exactly what was reported. */
async function chaptered(name: string): Promise<string> {
  const plain = join(dir, `plain-${name}`)
  await run(FFMPEG!, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    '-metadata:s:v:0', 'language=eng', '-metadata:s:a:0', 'language=eng',
    '-movflags', '+faststart', '-y', plain
  ])
  const meta = join(dir, `chapters-${name}.txt`)
  await writeFile(
    meta,
    ';FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=One\n'
      + '[CHAPTER]\nTIMEBASE=1/1000\nSTART=1000\nEND=2000\ntitle=Two\n'
  )
  const path = join(dir, name)
  await run(FFMPEG!, [
    '-hide_banner', '-loglevel', 'error',
    '-i', plain, '-i', meta,
    '-map', '0', '-map_metadata', '1', '-map_chapters', '1',
    '-c', 'copy', '-movflags', '+faststart', '-y', path
  ])
  return path
}

async function srt(name: string): Promise<string> {
  const path = join(dir, name)
  await writeFile(path, '1\n00:00:00,000 --> 00:00:01,000\nHello.\n\n2\n00:00:01,000 --> 00:00:02,000\nWorld.\n')
  return path
}

const streams = async (path: string): Promise<{ codec_type: string; codec_name: string }[]> => {
  const { stdout } = await run(FFPROBE!, [
    '-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'json', path
  ])
  return JSON.parse(stdout).streams ?? []
}

const chapterTitles = async (path: string): Promise<string[]> => {
  const { stdout } = await run(FFPROBE!, ['-v', 'error', '-show_chapters', '-of', 'json', path])
  return (JSON.parse(stdout).chapters ?? []).map((one: { tags?: { title?: string } }) => one.tags?.title ?? '')
}

describe.runIf(enabled)('a film with chapters', () => {
  it('reads its chapter track as a data stream, which is the whole trouble', async () => {
    const found = await streams(await chaptered('premise.m4v'))
    expect(found.map((one) => one.codec_type)).toContain('data')
    expect(found.find((one) => one.codec_type === 'data')?.codec_name).toBe('bin_data')
  })

  it('takes a generated subtitle without refusing the header', async () => {
    const film = await chaptered('film.m4v')
    const output = join(dir, 'with-subtitle.m4v')
    const args = buildSubtitleMuxCommand({
      mediaPath: film,
      outputPath: output,
      container: 'mp4',
      subtitleCount: 0,
      tracks: [{ subtitlePath: await srt('cues.srt'), language: 'eng', title: 'English' }]
    })

    await run(FFMPEG!, ['-hide_banner', '-loglevel', 'error', '-y', ...args])

    const written = await streams(output)
    expect(written.filter((one) => one.codec_type === 'subtitle')).toHaveLength(1)
    expect(written.find((one) => one.codec_type === 'subtitle')?.codec_name).toBe('mov_text')
    // An empty file is what the failure produced, so size is worth saying.
    expect((await stat(output)).size).toBeGreaterThan(1000)
  })

  it('keeps the chapters it no longer maps as a stream', async () => {
    const film = await chaptered('kept.m4v')
    const output = join(dir, 'kept-out.m4v')
    const args = buildSubtitleMuxCommand({
      mediaPath: film,
      outputPath: output,
      container: 'mp4',
      subtitleCount: 0,
      tracks: [{ subtitlePath: await srt('kept.srt'), language: 'eng' }]
    })
    await run(FFMPEG!, ['-hide_banner', '-loglevel', 'error', '-y', ...args])

    // Dropped as a stream, carried as metadata, written back by the muxer.
    expect(await chapterTitles(output)).toEqual(['One', 'Two'])
  })

  it('still works on a film that has no chapters at all', async () => {
    // A negative map matching nothing is not an error, but that is ffmpeg's
    // promise rather than this app's, so it is worth one test.
    const plain = join(dir, 'plain.m4v')
    await run(FFMPEG!, [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      '-movflags', '+faststart', '-y', plain
    ])
    const output = join(dir, 'plain-out.m4v')
    const args = buildSubtitleMuxCommand({
      mediaPath: plain,
      outputPath: output,
      container: 'mp4',
      subtitleCount: 0,
      tracks: [{ subtitlePath: await srt('plain.srt'), language: 'eng' }]
    })
    await run(FFMPEG!, ['-hide_banner', '-loglevel', 'error', '-y', ...args])
    expect((await streams(output)).filter((one) => one.codec_type === 'subtitle')).toHaveLength(1)
  })
})

describe.runIf(enabled)('a film the ipod muxer will not take', () => {
  /** HEVC in an `.m4v`, which is most of a modern library. */
  async function hevc(name: string): Promise<string> {
    const path = join(dir, name)
    await run(FFMPEG!, [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24:duration=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1',
      '-c:a', 'aac', '-movflags', '+faststart', '-f', 'mp4', '-y', path
    ])
    return path
  }

  it('takes a subtitle rather than refusing the codec', async () => {
    const film = await hevc('hevc.m4v')
    const output = join(dir, 'hevc-out.m4v')
    await run(FFMPEG!, [
      '-hide_banner', '-loglevel', 'error', '-y',
      ...buildSubtitleMuxCommand({
        mediaPath: film,
        outputPath: output,
        container: 'mp4',
        subtitleCount: 0,
        tracks: [{ subtitlePath: await srt('hevc.srt'), language: 'eng' }]
      })
    ])

    const written = await streams(output)
    expect(written.find((one) => one.codec_type === 'video')?.codec_name).toBe('hevc')
    expect(written.filter((one) => one.codec_type === 'subtitle')).toHaveLength(1)
  })

  it('names the muxer rather than letting the extension choose it', () => {
    const args = buildSubtitleMuxCommand({
      mediaPath: '/films/Heat.m4v',
      outputPath: '/films/.Heat.working.m4v',
      container: 'mp4',
      subtitleCount: 0,
      tracks: [{ subtitlePath: '/tmp/a.srt', language: 'eng' }]
    })
    expect(args[args.indexOf('-f') + 1]).toBe('mp4')
    expect(args.at(-1)).toBe('/films/.Heat.working.m4v')
  })

  it('leaves the index where it found it, at the front', async () => {
    const film = await hevc('keeps-index.m4v')
    expect((await probeFile(film, { ffprobePath: FFPROBE!, host: localHost() })).faststart).toBe(true)

    const output = join(dir, 'keeps-index-out.m4v')
    await run(FFMPEG!, [
      '-hide_banner', '-loglevel', 'error', '-y',
      ...buildSubtitleMuxCommand({
        mediaPath: film,
        outputPath: output,
        container: 'mp4',
        subtitleCount: 0,
        tracks: [{ subtitlePath: await srt('keeps-index.srt'), language: 'eng' }]
      })
    ])

    // A subtitle is added to help a remote client. Moving the index to the
    // back to do it would cost that client more than the subtitle gains it.
    expect((await probeFile(output, { ffprobePath: FFPROBE!, host: localHost() })).faststart).toBe(true)
  })

  it('asks for Matroska by name too, and for no faststart there', () => {
    const args = buildSubtitleMuxCommand({
      mediaPath: '/films/Heat.mkv',
      outputPath: '/films/.Heat.working.mkv',
      container: 'mkv',
      subtitleCount: 0,
      tracks: [{ subtitlePath: '/tmp/a.srt', language: 'eng' }]
    })
    expect(args[args.indexOf('-f') + 1]).toBe('matroska')
    expect(args).not.toContain('-movflags')
  })
})
