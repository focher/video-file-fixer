/**
 * Where the subtitle workshop does its work.
 *
 * Two of its steps wrote full-size working files into the folder the film
 * came from, and both were wrong for the same two reasons. The obvious one
 * is speed: a film on a share got a whole WAV of its audio written back
 * across the wire, to be read straight off it again. The quieter one is that
 * the folder is not ours — a library scanner watches it, it may be mounted
 * read only, and a crash left the leftovers there for good, because none of
 * the names matched the shape the sweeper recognises.
 *
 * So: the temp folder when one is set, the film's own folder when none is,
 * and a sweepable name either way.
 */

import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { transcribe, writeSubtitleTracks, type Workshop } from '@shared/subtitles/service.js'
import { isTemporaryName } from '@shared/temporary.js'
import type { AnalysisResult, MediaStream } from '@shared/types.js'
import type { RepairHost } from '@shared/host.js'
import { localHost } from './node-host.js'

let dir: string
let library: string
let scratch: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-subwork-'))
  library = join(dir, 'library')
  scratch = join(dir, 'scratch')
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

/**
 * A host that records every path written into, and never runs a binary.
 *
 * Nothing here needs the mux or the upload to succeed — the question is only
 * which folder the working files were put in, and that is settled before
 * either of them is reached.
 */
function recordingHost(written: string[]): RepairHost {
  const local = localHost()
  return {
    ...local,
    async writeFile(path: string, bytes: Uint8Array) {
      written.push(path)
      return local.writeFile(path, bytes)
    },
    async exec(_command: string, args: readonly string[]) {
      const out = args[args.length - 1]
      if (typeof out === 'string' && out.startsWith('/')) {
        written.push(out)
        await writeFile(out, 'not really audio')
      }
      return { code: 0, stdout: '', stderr: '' }
    },
    spawnProcess() {
      throw new Error('no ffmpeg in this test')
    }
  } as unknown as RepairHost
}

function shop(host: RepairHost, scratchDirectory: string): Workshop {
  return {
    host,
    net: {
      fetch: () => Promise.reject(new Error('no network in this test')),
      // Refused, not unreachable: the question is where the audio was put,
      // and that is settled before the upload is attempted.
      upload: () => Promise.resolve({ status: 503, text: 'no network in this test' })
    },
    settings: { ...DEFAULT_SETTINGS, scratchDirectory, outputPlacement: 'in-place' as const },
    ffmpegPath: '/usr/bin/ffmpeg'
  } as unknown as Workshop
}

const STREAMS: MediaStream[] = [
  { index: 0, kind: 'video', codec: 'h264', disposition: {} },
  { index: 1, kind: 'audio', codec: 'aac', channels: 2, language: 'eng', disposition: { default: true } }
] as unknown as MediaStream[]

describe('writing a subtitle into a film', () => {
  it('writes the working cue files in the temp folder, not beside the film', async () => {
    const written: string[] = []
    const host = recordingHost(written)
    const film = join(library, 'Dune (2021).mkv')
    await host.mkdirp(library)
    await writeFile(film, 'pretend film')

    await writeSubtitleTracks(shop(host, scratch), film, [{ cues: [{ startMs: 0, endMs: 1000, text: 'Hi' }], language: 'eng' }], {
      streams: STREAMS
    })

    const srt = written.filter((path) => path.endsWith('.srt'))
    expect(srt.length).toBe(1)
    expect(host.paths.dirname(srt[0])).toBe(scratch)
    expect(await readdir(library)).toEqual(['Dune (2021).mkv'])
  })

  it('still writes them beside the film when no temp folder is set', async () => {
    const written: string[] = []
    const host = recordingHost(written)
    const film = join(library, 'Dune (2021).mkv')
    await host.mkdirp(library)
    await writeFile(film, 'pretend film')

    await writeSubtitleTracks(shop(host, ''), film, [{ cues: [{ startMs: 0, endMs: 1000, text: 'Hi' }], language: 'eng' }], {
      streams: STREAMS
    })

    const srt = written.filter((path) => path.endsWith('.srt'))
    expect(srt.length).toBe(1)
    expect(host.paths.dirname(srt[0])).toBe(library)
  })

  it('names them so a sweep will recognise them, since a crash leaves them behind', async () => {
    const written: string[] = []
    const host = recordingHost(written)
    const film = join(library, 'Dune (2021).mkv')
    await host.mkdirp(library)
    await writeFile(film, 'pretend film')

    await writeSubtitleTracks(shop(host, scratch), film, [{ cues: [{ startMs: 0, endMs: 1000, text: 'Hi' }], language: 'eng' }], {
      streams: STREAMS
    })

    const srt = written.filter((path) => path.endsWith('.srt'))
    expect(isTemporaryName(srt[0])).toBe(true)
  })
})

function analysis(path: string): AnalysisResult {
  return {
    file: { path, durationSeconds: 120, sizeBytes: 1000, streams: STREAMS, tags: {}, container: 'mkv' },
    primaryLanguage: 'eng'
  } as unknown as AnalysisResult
}

describe('transcribing a film', () => {
  it('pulls the audio out into the temp folder, not the folder the film is in', async () => {
    const written: string[] = []
    const host = recordingHost(written)
    const film = join(library, 'Dune (2021).mkv')
    await host.mkdirp(library)
    await host.mkdirp(scratch)
    await writeFile(film, 'pretend film')

    const workshop = shop(host, scratch)
    workshop.settings = {
      ...workshop.settings,
      transcriptionEngine: 'openai',
      subtitleTranscriptionCredential: 'sk-test'
    }

    await transcribe(workshop, analysis(film))

    const wav = written.filter((path) => path.endsWith('.wav'))
    expect(wav.length).toBeGreaterThan(0)
    for (const path of wav) {
      expect(host.paths.dirname(path)).toBe(scratch)
      expect(isTemporaryName(path)).toBe(true)
    }
    expect(await readdir(library)).toEqual(['Dune (2021).mkv'])
  })

  it('tells two films apart in one temp folder, which sitting beside them used to do', async () => {
    const first: string[] = []
    const second: string[] = []
    await localHost().mkdirp(join(library, 'a'))
    await localHost().mkdirp(join(library, 'b'))
    await localHost().mkdirp(scratch)
    await writeFile(join(library, 'a', 'Film.mkv'), 'one')
    await writeFile(join(library, 'b', 'Film.mkv'), 'two')

    for (const [where, into] of [['a', first], ['b', second]] as const) {
      const host = recordingHost(into)
      const workshop = shop(host, scratch)
      workshop.settings = {
        ...workshop.settings,
        transcriptionEngine: 'openai',
        subtitleTranscriptionCredential: 'sk-test'
      }
      await transcribe(workshop, analysis(join(library, where, 'Film.mkv')))
    }

    const wavOf = (paths: string[]) => paths.filter((path) => path.endsWith('.wav'))
    expect(wavOf(first).length).toBeGreaterThan(0)
    expect(wavOf(first)).not.toEqual(wavOf(second))
  })
})
