/**
 * Saying how far through a transcription is.
 *
 * Whisper is the longest thing this app does to one file, and it used to be a
 * single blocking call behind a bar with no fraction in it: the step said
 * "this is the slow part" and then nothing moved, for as long as it took. An
 * indeterminate bar for forty minutes is indistinguishable from a hang, and
 * what people do with a hung transcription is kill it.
 *
 * So Whisper is read while it works. What it prints is not an interface and
 * has moved between builds — which stream it comes out of, and which of the
 * two forms it uses — so both are read, neither is required, and a line that
 * says nothing about progress is simply a line.
 */

import { describe, expect, it } from 'vitest'
import {
  buildWhisperCommand,
  runWhisper,
  whisperProgress,
  WhisperError,
  type WhisperProcess
} from '@shared/subtitles/asr.js'

describe('reading how far Whisper has got', () => {
  it('reads the percentage it prints when asked for one', () => {
    expect(whisperProgress('whisper_print_progress_callback: progress =  41%')).toBeCloseTo(0.41, 5)
    expect(whisperProgress('whisper_print_progress_callback: progress =   0%')).toBe(0)
  })

  /* A bar that reaches the end before the work does is a bar that lies. */
  it('never quite reaches the end on the strength of a printed 100%', () => {
    expect(whisperProgress('progress = 100%')).toBeLessThan(1)
  })

  /*
   * The better signal, and the one that survives a build that ignores `-pp`:
   * the position in the film, which is what the bar is actually about.
   */
  it('reads the position out of a segment line', () => {
    expect(whisperProgress('[00:01:00.000 --> 00:01:30.000]   Some dialogue', 3600)).toBeCloseTo(90 / 3600, 5)
  })

  it('reads the shorter timestamp some builds print', () => {
    expect(whisperProgress('[00:30.000 --> 01:00.000]   Some dialogue', 600)).toBeCloseTo(60 / 600, 5)
  })

  it('says nothing about a segment when nothing said how long the film is', () => {
    expect(whisperProgress('[00:01:00.000 --> 00:01:30.000]   Some dialogue')).toBeUndefined()
    expect(whisperProgress('[00:01:00.000 --> 00:01:30.000]   Some dialogue', 0)).toBeUndefined()
  })

  it('reads nothing out of an ordinary line', () => {
    expect(whisperProgress('whisper_model_load: n_mels = 80', 3600)).toBeUndefined()
    expect(whisperProgress('', 3600)).toBeUndefined()
  })

  it('asks for the progress it then reads', () => {
    const args = buildWhisperCommand({ binary: 'w', modelPath: 'm', audioPath: 'a', outputStem: 'o' })
    expect(args).toContain('-pp')
  })
})

/** A Whisper that prints what it is told to and then exits. */
function fakeWhisper(lines: { out?: string[]; err?: string[] }, code = 0): {
  process: WhisperProcess
  terminated: () => boolean
  finish: () => void
} {
  let onOut: (chunk: string) => void = () => undefined
  let onErr: (chunk: string) => void = () => undefined
  let stopped = false
  let settle: (value: { code: number | null; signalName?: string }) => void = () => undefined
  const closed = new Promise<{ code: number | null; signalName?: string }>((resolve) => {
    settle = resolve
  })
  return {
    process: {
      onStdout: (listener) => {
        onOut = listener
      },
      onStderr: (listener) => {
        onErr = listener
      },
      closed,
      terminate: () => {
        stopped = true
      }
    },
    terminated: () => stopped,
    finish: () => {
      for (const line of lines.out ?? []) onOut(`${line}\n`)
      for (const line of lines.err ?? []) onErr(`${line}\n`)
      settle({ code })
    }
  }
}

describe('watching a run rather than waiting on it', () => {
  it('reports as it goes, and finishes at the end', async () => {
    const seen: number[] = []
    const fake = fakeWhisper({ out: ['progress =  10%', 'progress =  60%'] })
    const run = runWhisper({
      binary: 'whisper-cli',
      args: [],
      spawn: () => fake.process,
      onProgress: (fraction) => seen.push(fraction)
    })
    fake.finish()
    await run
    expect(seen).toEqual([0.1, 0.6, 1])
  })

  /* Whichever stream the build chose; neither is the documented one. */
  it('reads progress off stderr as well as stdout', async () => {
    const seen: number[] = []
    const fake = fakeWhisper({ err: ['[00:00:30.000 --> 00:00:45.000]  Hello'] })
    const run = runWhisper({
      binary: 'w',
      args: [],
      spawn: () => fake.process,
      durationSeconds: 90,
      onProgress: (fraction) => seen.push(fraction)
    })
    fake.finish()
    await run
    expect(seen[0]).toBeCloseTo(45 / 90, 5)
  })

  /* The two signals disagree slightly, and a bar that jumps back reads as a fault. */
  it('never goes backwards', async () => {
    const seen: number[] = []
    const fake = fakeWhisper({ out: ['progress =  60%', 'progress =  20%', 'progress =  70%'] })
    const run = runWhisper({ binary: 'w', args: [], spawn: () => fake.process, onProgress: (f) => seen.push(f) })
    fake.finish()
    await run
    expect(seen).toEqual([0.6, 0.7, 1])
  })

  it('carries what it printed into the failure, so there is something to read', async () => {
    const fake = fakeWhisper({ err: ['whisper_init_from_file: failed to load model'] }, 1)
    const run = runWhisper({ binary: 'w', args: [], spawn: () => fake.process })
    fake.finish()
    await expect(run).rejects.toThrow(/failed to load model/)
  })

  it('stops the process when the run is cancelled', async () => {
    const fake = fakeWhisper({}, null as unknown as number)
    const stop = new AbortController()
    const run = runWhisper({ binary: 'w', args: [], spawn: () => fake.process, signal: stop.signal })
    stop.abort()
    expect(fake.terminated()).toBe(true)
    fake.finish()
    await expect(run).rejects.toBeInstanceOf(WhisperError)
  })

  it('says which binary it could not start', async () => {
    await expect(
      runWhisper({
        binary: '/nowhere/whisper-cli',
        args: [],
        spawn: () => {
          throw new Error('ENOENT')
        }
      })
    ).rejects.toThrow(/\/nowhere\/whisper-cli/)
  })
})
