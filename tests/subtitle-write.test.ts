/**
 * Putting a subtitle into a film, for real.
 *
 * This is the step everything else on the subtitle screen leads to — find a
 * subtitle, transcribe one, translate one, retime one, and then *this*. It had
 * never been run end to end in a test, and it did not work at all: every
 * attempt came back "the tracks could not be written into it", whatever the
 * subtitle was and wherever it came from.
 *
 * The cause was one missing flag, two layers down. The working `.srt` the mux
 * reads its cues from is written with the host's write call, and that call
 * opens without `create` because its other job is patching bytes inside a film
 * that already exists. A file that has never existed cannot be patched, so the
 * open failed, every time. What made it survive this long is that the failure
 * arrived as a string rather than an `Error` and the catch had a branch for
 * that which printed neither the step nor the reason.
 *
 * So there are two things here. The feature works, against real ffmpeg. And
 * the two write calls are told apart, because the distinction between them is
 * the whole bug: `writeFile` makes a file, `writeRange` must still refuse to.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { writeSubtitleTracks, type Workshop } from '@shared/subtitles/service.js'
import type { Cue } from '@shared/subtitles/cues.js'
import type { MediaStream } from '@shared/types.js'
import { localHost } from './node-host.js'

const run = promisify(execFile)

function which(binary: string): string | undefined {
  for (const dir of [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin']) {
    if (dir && existsSync(join(dir, binary))) return join(dir, binary)
  }
  return undefined
}

const FFMPEG = which('ffmpeg')
const FFPROBE = which('ffprobe')
const ready = Boolean(FFMPEG && FFPROBE)

const CUES: Cue[] = [
  { startMs: 500, endMs: 2000, text: 'The sleeper must awaken.' },
  { startMs: 2500, endMs: 4000, text: 'Fear is the mind-killer.' }
]

function shop(): Workshop {
  return {
    host: localHost(),
    net: {
      fetch: () => Promise.reject(new Error('no network in this test')),
      upload: () => Promise.reject(new Error('no network in this test'))
    },
    // Beside the film, so the test is about the mux rather than about scratch
    // folders — and so the working files land where the bug was.
    settings: { ...DEFAULT_SETTINGS, keepBackups: false, scratchDirectory: '', outputPlacement: 'in-place' },
    ffmpegPath: FFMPEG!
  }
}

/** A short film with a video and an audio track and no subtitles. */
async function film(dir: string, name: string): Promise<string> {
  const path = join(dir, name)
  await run(FFMPEG!, ['-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-profile:v', 'main', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-shortest', '-y', path])
  return path
}

/** The subtitle tracks ffprobe can see in a file, with their language tags. */
async function subtitlesIn(path: string): Promise<{ codec: string; language?: string }[]> {
  const { stdout } = await run(FFPROBE!, ['-v', 'error', '-select_streams', 's',
    '-show_entries', 'stream=codec_name:stream_tags=language', '-of', 'json', path])
  const parsed = JSON.parse(stdout) as { streams?: { codec_name: string; tags?: { language?: string } }[] }
  return (parsed.streams ?? []).map((one) => ({ codec: one.codec_name, language: one.tags?.language }))
}

describe.skipIf(!ready)('putting a subtitle into a film', () => {
  it('writes the track, which it could not do at all', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vff-subwrite-'))
    try {
      const path = await film(dir, 'Dune.mp4')
      expect(await subtitlesIn(path), 'the premise: it starts with none').toHaveLength(0)

      const outcome = await writeSubtitleTracks(
        shop(),
        path,
        [{ cues: CUES, language: 'eng' }],
        { streams: [] as MediaStream[] }
      )

      // The message is the test: a failure here used to say nothing useful.
      expect(outcome, 'problem' in (outcome as object) ? JSON.stringify(outcome) : '').not.toHaveProperty('problem')

      const tracks = await subtitlesIn(path)
      expect(tracks).toHaveLength(1)
      // MP4 holds tx3g and nothing else, which is what `mov_text` writes.
      expect(tracks[0].codec).toBe('mov_text')
      expect(tracks[0].language).toBe('eng')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 120_000)

  it('leaves no working files behind', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vff-subwrite-tidy-'))
    try {
      const path = await film(dir, 'Dune.mkv')
      await writeSubtitleTracks(shop(), path, [{ cues: CUES, language: 'eng' }], { streams: [] as MediaStream[] })
      const { readdir } = await import('node:fs/promises')
      expect((await readdir(dir)).filter((name) => name.startsWith('.videofilefixer-'))).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 120_000)

  /* Matroska takes the SRT as it stands, so the text survives verbatim. */
  it('keeps the lines, which is the point of writing them', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vff-subwrite-text-'))
    try {
      const path = await film(dir, 'Dune.mkv')
      const outcome = await writeSubtitleTracks(
        shop(),
        path,
        [{ cues: CUES, language: 'eng' }],
        { streams: [] as MediaStream[] }
      )
      expect(outcome).not.toHaveProperty('problem')

      const out = join(dir, 'read-back.srt')
      await run(FFMPEG!, ['-loglevel', 'error', '-i', path, '-map', '0:s:0', '-y', out])
      const text = await readFile(out, 'utf8')
      expect(text).toContain('The sleeper must awaken.')
      expect(text).toContain('Fear is the mind-killer.')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 120_000)
})

/*
 * The distinction the bug turned on, pinned on the host itself.
 *
 * `writeRange` patches a film's header in place and must keep failing on a
 * file that is not there — a missing film is a bug, not an invitation to
 * create an empty one. `writeFile` is the opposite and exists because of it.
 */
describe('the two ways of writing', () => {
  it('makes a file that was not there, and reads back what went in', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vff-writefile-'))
    try {
      const path = join(dir, 'new.srt')
      await localHost().writeFile(path, new TextEncoder().encode('hello'))
      expect(await readFile(path, 'utf8')).toBe('hello')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('replaces what was there rather than writing over the front of it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vff-writefile-trunc-'))
    try {
      const path = join(dir, 'again.srt')
      const host = localHost()
      await host.writeFile(path, new TextEncoder().encode('a long first version'))
      await host.writeFile(path, new TextEncoder().encode('short'))
      expect(await readFile(path, 'utf8')).toBe('short')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('still refuses to patch a file that is not there', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vff-writerange-'))
    try {
      await expect(
        localHost().writeRange(join(dir, 'missing.mp4'), 0, new TextEncoder().encode('x'))
      ).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
