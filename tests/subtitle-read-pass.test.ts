/**
 * The pass that reads a film's subtitle tracks, and what it works out from
 * them.
 *
 * Classifying a subtitle track by its cue counts is free, and classifying it
 * by its words costs a read of the film — so the words are only ever read
 * where something is reading them anyway. That makes this one method the
 * whole of the feature's cost: `retimeSubtitles` extracts every track either
 * half of the plan asked for in a single ffmpeg run, and what comes back is
 * classified before the retiming touches it.
 *
 * Three things are pinned here that have each been got wrong in some version
 * of this code. That a plan wanting only the words still runs the pass —
 * every early return in the method was written about retiming, and all three
 * of them used to end the read too. That a classification is written onto the
 * track it was read from and not onto the one beside it. And that a track
 * ffmpeg would not decode keeps the answer its cue count gives, rather than
 * being left blank because the expensive half failed.
 *
 * No real ffmpeg: the binary is stubbed at the host, which is also what lets
 * the extraction be made to fail for one track and succeed for the others.
 */

import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { analyzeEditOnly } from '@shared/plex/edit-only.js'
import { applyPlanFragment } from '@shared/plex/modules/engine.js'
import { RepairRunner } from '@shared/plex/runner.js'
import { formatSrt } from '@shared/subtitles/cues.js'
import type { AnalysisResult, Job, JobLogEntry, MediaFile, RepairPlan, SubtitleStream } from '@shared/types.js'
import type { HostProcess, RepairHost } from '../src/shared/host.js'
import { localHost } from './node-host.js'
import { mainAudio, mkv, subtitle, video } from './fixtures.js'

/* ------------------------------------------------------------------ *
 * The plan field
 * ------------------------------------------------------------------ */

const film = (streams: MediaFile['streams'], path = '/library/Movies/Example (2020)/Example (2020).mkv'): MediaFile =>
  mkv(streams, { path, fileName: path.split('/').pop() })

const ordinary = (): MediaFile => film([video(), mainAudio({ index: 1 }), subtitle({ index: 2, cueCount: 1_800 })])

describe('readSubtitleText, the plan field that asks for the words', () => {
  it('reaches the plan from a module, and two modules both add to it', () => {
    // The merge is one line per field, and a field whose line is missing is
    // a module asking for something that silently never happens.
    const plan = analyzeFile(ordinary(), DEFAULT_SETTINGS).plan
    applyPlanFragment(plan, { readSubtitleText: [2] })
    applyPlanFragment(plan, { readSubtitleText: [3, 4] })
    expect(plan.readSubtitleText).toEqual([2, 3, 4])
  })

  it('is left alone by a module that says nothing about it', () => {
    const plan = analyzeFile(ordinary(), DEFAULT_SETTINGS).plan
    applyPlanFragment(plan, { readSubtitleText: [2] })
    applyPlanFragment(plan, { resyncSubtitles: [3] })
    expect(plan.readSubtitleText).toEqual([2])
  })

  it('starts empty on a fresh plan and on an edit-only one', () => {
    // Absent is not the same as empty anywhere else in this release, but a
    // plan field is a list the runner reads unconditionally, and `[]` is what
    // keeps that read from needing a guard at every call site.
    expect(analyzeFile(ordinary(), DEFAULT_SETTINGS).plan.readSubtitleText).toEqual([])
    expect(
      analyzeEditOnly(ordinary(), DEFAULT_SETTINGS, { tags: { title: 'Dune' }, tracks: {} }).plan.readSubtitleText
    ).toEqual([])
  })
})

/* ------------------------------------------------------------------ *
 * The pass itself
 * ------------------------------------------------------------------ */

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-subtitle-read-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** An SRT of `count` cues two seconds apart, `marked` of them sound description. */
function srt(count: number, marked = 0): string {
  return formatSrt(
    Array.from({ length: count }, (_ignored, i) => ({
      startMs: i * 2000,
      endMs: i * 2000 + 1500,
      text: i < marked ? '[DOOR CREAKS]' : `Line number ${i}.`
    }))
  )
}

/**
 * Speech with irregular gaps in it, so that a correlation against it has one
 * clear winner. Evenly spaced dialogue agrees with itself one gap over, and
 * the measurement rightly refuses to call that an offset.
 */
function speechBlocks(count: number): { startMs: number; endMs: number }[] {
  const blocks: { startMs: number; endMs: number }[] = []
  let at = 4_000
  for (let i = 0; i < count; i++) {
    const length = 2_000 + ((i * 1_307) % 4_000)
    blocks.push({ startMs: at, endMs: at + length })
    at += length + 1_500 + ((i * 911) % 5_000)
  }
  return blocks
}

/** What `silencedetect` prints for the quiet between those blocks. */
function silenceLines(speech: readonly { startMs: number; endMs: number }[]): string {
  const lines: string[] = []
  let cursor = 0
  for (const block of speech) {
    lines.push(`[silencedetect @ 0x1] silence_start: ${(cursor / 1000).toFixed(3)}`)
    lines.push(`[silencedetect @ 0x1] silence_end: ${(block.startMs / 1000).toFixed(3)} | silence_duration: 1`)
    cursor = block.endMs
  }
  return lines.join('\n')
}

/** A subtitle track that runs `offsetMs` ahead of that speech. */
function cuesRunningEarly(speech: readonly { startMs: number; endMs: number }[], offsetMs: number): string {
  return formatSrt(
    speech.map((block, i) => ({
      startMs: block.startMs - offsetMs,
      endMs: block.endMs - offsetMs,
      text: `Line number ${i}.`
    }))
  )
}

/** Every ffmpeg the pass started, in order. */
interface Started {
  args: string[]
}

/**
 * The real local host with ffmpeg replaced by what ffmpeg would have left
 * behind.
 *
 * The extraction is the only thing faked: the scratch folder, the files and
 * the reads are all real, because the questions here are about which tracks
 * get read and what is made of what comes back. A track named in `texts` is
 * written out; a track that is not gets the empty file ffmpeg leaves when it
 * maps a stream it then cannot decode.
 *
 * `silence` is what the listening run prints on stderr, for the one test
 * that needs a retime actually to happen. Left out, the audio comes back as
 * one unbroken stretch of speech and nothing is ever moved.
 */
function hostWriting(
  texts: ReadonlyMap<number, string>,
  silence?: string
): { host: RepairHost; started: Started[] } {
  const started: Started[] = []
  const host = {
    ...localHost(),
    spawnProcess(_command: string, args: string[]): HostProcess {
      started.push({ args })
      const writes: Promise<void>[] = []
      let mapped: number | undefined
      args.forEach((arg, index) => {
        if (arg === '-map') {
          mapped = Number(args[index + 1]?.split(':')[1])
          return
        }
        if (mapped == null || !arg.endsWith('.srt')) return
        const bytes = new TextEncoder().encode(texts.get(mapped) ?? '')
        writes.push(localHost().writeFile(arg, bytes))
        mapped = undefined
      })
      const listening = args.some((arg) => arg.includes('silencedetect'))
      let stderr: ((chunk: string) => void) | undefined
      return {
        onStdout: () => undefined,
        // Kept rather than ignored, and called after the first await below,
        // by which time the caller has registered it.
        onStderr: (listener) => {
          stderr = listener
        },
        closed: Promise.all(writes).then(() => {
          if (listening && silence != null) stderr?.(silence)
          return { code: 0 }
        }),
        terminate: () => undefined
      }
    }
  } as unknown as RepairHost
  return { host, started }
}

interface Pass {
  run(result: AnalysisResult): Promise<{ streamIndex: number; path: string }[]>
  /** What the job was told, which is how a step that was skipped is seen. */
  log(): JobLogEntry[]
  /** The clean-up the job runs once the mux has had the retimed tracks. */
  sweep(): Promise<void>
}

/**
 * A repair runner wired to that host, and the private pass under test.
 *
 * The job is put in the runner's own list rather than queued, because
 * queueing one starts a repair and the pass is deliberately being called on
 * its own. Everything the runner reports goes through that list, so a job
 * that is in it is also the only way to read what the pass said.
 *
 * `workingDirectory` defaults to the folder these tests put the film in,
 * which keeps every test written before it was a parameter saying what it
 * said. The one test that cares passes somewhere else.
 */
function passOver(host: RepairHost, workingDirectory?: string): Pass {
  const runner = new RepairRunner({ ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' }, 1, () => undefined, host)
  const internals = runner as unknown as {
    jobs: Map<string, Job>
    retimeSubtitles(
      jobId: string,
      result: AnalysisResult,
      settings: typeof DEFAULT_SETTINGS,
      signal: AbortSignal,
      options: { workingDirectory: string; wordsOnly?: boolean }
    ): Promise<{ streamIndex: number; path: string }[]>
    sweepRetimed(jobId: string): Promise<void>
  }
  internals.jobs.set('j1', { id: 'j1', state: 'running', log: [] } as unknown as Job)
  return {
    run: (result) =>
      internals.retimeSubtitles('j1', result, DEFAULT_SETTINGS, new AbortController().signal, {
        workingDirectory: workingDirectory ?? dir
      }),
    log: () => internals.jobs.get('j1')?.log ?? [],
    sweep: () => internals.sweepRetimed('j1')
  }
}

/** The same pass, told to read the words and do nothing else. */
function wordsOnlyPass(host: RepairHost, workingDirectory?: string): Pass {
  const runner = new RepairRunner({ ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' }, 1, () => undefined, host)
  const internals = runner as unknown as {
    jobs: Map<string, Job>
    retimeSubtitles(
      jobId: string,
      result: AnalysisResult,
      settings: typeof DEFAULT_SETTINGS,
      signal: AbortSignal,
      options: { workingDirectory: string; wordsOnly?: boolean }
    ): Promise<{ streamIndex: number; path: string }[]>
    sweepRetimed(jobId: string): Promise<void>
  }
  internals.jobs.set('j1', { id: 'j1', state: 'running', log: [] } as unknown as Job)
  return {
    run: (result) =>
      internals.retimeSubtitles('j1', result, DEFAULT_SETTINGS, new AbortController().signal, {
        workingDirectory: workingDirectory ?? dir,
        wordsOnly: true
      }),
    log: () => internals.jobs.get('j1')?.log ?? [],
    sweep: () => internals.sweepRetimed('j1')
  }
}

/** An analysed file whose plan asks for exactly these two things. */
function asking(file: MediaFile, plan: Partial<RepairPlan>): AnalysisResult {
  const analysed = analyzeFile(file, DEFAULT_SETTINGS)
  return { ...analysed, plan: { ...analysed.plan, resyncSubtitles: [], readSubtitleText: [], ...plan } }
}

const subtitlesOf = (result: AnalysisResult): SubtitleStream[] =>
  result.file.streams.filter((stream): stream is SubtitleStream => stream.kind === 'subtitle')

/** What each subtitle track was decided to be, in file order. */
const identitiesOf = (result: AnalysisResult): (string | undefined)[] =>
  subtitlesOf(result).map((stream) => stream.identity)

const confidenceOf = (result: AnalysisResult): (string | undefined)[] =>
  subtitlesOf(result).map((stream) => stream.identityConfidence)

/** Did the pass ask ffmpeg to extract this track? */
const readTrack = (started: Started[], streamIndex: number): boolean =>
  started.some((run) => run.args.some((arg, index) => arg === '-map' && run.args[index + 1] === `0:${streamIndex}`))

/** Did it listen to the audio, which is the expensive half it may skip? */
const listened = (started: Started[]): boolean =>
  started.some((run) => run.args.some((arg) => arg.includes('silencedetect')))

describe('a plan that wants the words and no retiming', () => {
  it('still reads the tracks, and says what they are', async () => {
    const texts = new Map([[2, srt(600, 120)]])
    const { host, started } = hostWriting(texts)
    const result = asking(
      film([video(), mainAudio({ index: 1 }), subtitle({ index: 2, cueCount: 600 })], join(dir, 'Example.mkv')),
      { readSubtitleText: [2] }
    )

    const retimed = await passOver(host).run(result)

    expect(readTrack(started, 2), 'the read happened').toBe(true)
    expect(listened(started), 'and nothing listened to the audio for a retime nobody asked for').toBe(false)
    expect(retimed).toEqual([])
    expect(identitiesOf(result)).toEqual(['sdh'])
    expect(confidenceOf(result)).toEqual(['read'])
  })

  it('leaves nothing behind beside the film', async () => {
    // The tracks are working files, and the only reason one survives this
    // method is that the mux is about to read it. Nothing was retimed here.
    const { host } = hostWriting(new Map([[2, srt(600)]]))
    const result = asking(
      film([video(), mainAudio({ index: 1 }), subtitle({ index: 2, cueCount: 600 })], join(dir, 'Example.mkv')),
      { readSubtitleText: [2] }
    )

    await passOver(host).run(result)

    expect(await readdir(dir)).toEqual([])
  })
})

describe('the retiming gives up and the read does not', () => {
  const withoutAudio = (): MediaFile =>
    film([video(), subtitle({ index: 2, cueCount: 600 })], join(dir, 'Example.mkv'))

  const untimed = (): MediaFile =>
    film([video(), mainAudio({ index: 1 }), subtitle({ index: 2, cueCount: 600 })], join(dir, 'Example.mkv'))

  it('reads the words of a film with no audio track', async () => {
    const { host, started } = hostWriting(new Map([[2, srt(600, 120)]]))
    const result = asking(withoutAudio(), { resyncSubtitles: [2], readSubtitleText: [2] })
    const pass = passOver(host)

    expect(await pass.run(result)).toEqual([])
    expect(readTrack(started, 2)).toBe(true)
    expect(listened(started), 'there is nothing to measure the lines against').toBe(false)
    expect(identitiesOf(result)).toEqual(['sdh'])
    // The retime was asked for and did not happen, which is said; the read
    // happened, and is said separately.
    expect(pass.log().map((entry) => entry.text)).toEqual([
      'Subtitle timing was not checked',
      'Worked out what a subtitle track is for'
    ])
  })

  it('does not open the film at all when the words were never wanted', async () => {
    // The other half of the same rule. A plan that asked only for a retime
    // it cannot have should cost what it cost before any of this existed,
    // which is nothing: no scratch folder, no extraction, no pass over a
    // film to answer a question nobody asked.
    const { host, started } = hostWriting(new Map([[2, srt(600, 120)]]))
    const result = asking(withoutAudio(), { resyncSubtitles: [2] })
    const pass = passOver(host)

    expect(await pass.run(result)).toEqual([])
    expect(started, 'ffmpeg was never started').toEqual([])
    expect(await readdir(dir), 'and nothing was written beside the film').toEqual([])
    expect(identitiesOf(result), 'nothing was read, so nothing was worked out').toEqual([undefined])
    expect(pass.log().map((entry) => entry.text)).toEqual(['Subtitle timing was not checked'])
  })

  it('says nothing about timing nobody asked to check', async () => {
    const { host } = hostWriting(new Map([[2, srt(600, 120)]]))
    const result = asking(withoutAudio(), { readSubtitleText: [2] })
    const pass = passOver(host)

    await pass.run(result)

    expect(pass.log().map((entry) => entry.text)).toEqual(['Worked out what a subtitle track is for'])
  })

  it('reads the words of a film whose duration the probe could not read', async () => {
    const { host, started } = hostWriting(new Map([[2, srt(600, 120)]]))
    const file = { ...untimed(), durationSeconds: 0 }
    const result = asking(file, { resyncSubtitles: [2], readSubtitleText: [2] })

    expect(await passOver(host).run(result)).toEqual([])
    expect(readTrack(started, 2)).toBe(true)
    expect(listened(started)).toBe(false)
    expect(identitiesOf(result)).toEqual(['sdh'])
  })
})

describe('one track retimed and the rest read only for their words', () => {
  it('keeps the track the mux needs and sweeps up the ones nothing will read again', async () => {
    // The shape this becomes once a rule starts asking for the words: one
    // track to move, several to look at. The retimed file is an input to the
    // mux and has to survive; the others are spent the moment they have been
    // read, and leaving them puts a folder of SRTs beside every film the app
    // ever looks at.
    const speech = speechBlocks(60)
    const durationSeconds = Math.ceil((speech[speech.length - 1]!.endMs + 10_000) / 1_000)
    const file = {
      ...film(
        [
          video(),
          mainAudio({ index: 1 }),
          subtitle({ index: 2, language: 'eng', cueCount: 60 }),
          subtitle({ index: 3, language: 'fre', cueCount: 600 }),
          subtitle({ index: 4, language: 'eng', cueCount: 900 })
        ],
        join(dir, 'Example.mkv')
      ),
      durationSeconds
    }
    const early = cuesRunningEarly(speech, 3_000)
    const { host } = hostWriting(
      new Map([
        [2, early],
        [3, srt(600)],
        [4, srt(900)]
      ]),
      silenceLines(speech)
    )
    const result = asking(file, { resyncSubtitles: [2], readSubtitleText: [3, 4] })

    const retimed = await passOver(host).run(result)

    expect(retimed.map((track) => track.streamIndex), 'the track that was out of step was moved').toEqual([2])
    const scratch = dirname(retimed[0]!.path)
    expect((await readdir(scratch)).sort(), 'and it is the only working file left').toEqual(['track-2.srt'])
    expect(await readFile(retimed[0]!.path, 'utf8'), 'rewritten, not the text that went in').not.toEqual(early)
  })
})

/* ------------------------------------------------------------------ *
 * Where the working files go, and when they go away
 * ------------------------------------------------------------------ */

describe('where the working files go', () => {
  it('writes them where the caller says, not beside the film', async () => {
    /*
     * The comment above the folder said "beside the file being written, not
     * beside the film", and the code wrote beside the film. On a library
     * kept on a read-only share — which is what this app is for — that is
     * not an untidiness, it is the repair failing.
     *
     * Asked of a track that is actually retimed, because that is the one
     * file the pass keeps: with nothing kept, the folder is swept on the way
     * out and a test looking afterwards cannot tell where it was.
     */
    const elsewhere = await mkdtemp(join(tmpdir(), 'videofilefixer-subtitle-work-'))
    try {
      const speech = speechBlocks(60)
      const durationSeconds = Math.ceil((speech[speech.length - 1]!.endMs + 10_000) / 1_000)
      const file = {
        ...film(
          [video(), mainAudio({ index: 1 }), subtitle({ index: 2, language: 'eng', cueCount: 60 })],
          join(dir, 'Example.mkv')
        ),
        durationSeconds
      }
      const { host } = hostWriting(new Map([[2, cuesRunningEarly(speech, 3_000)]]), silenceLines(speech))
      const result = asking(file, { resyncSubtitles: [2], readSubtitleText: [] })

      const retimed = await passOver(host, elsewhere).run(result)

      expect(retimed, 'a track was moved, so one working file is kept').toHaveLength(1)
      expect(dirname(dirname(retimed[0]!.path)), 'in the folder the caller named').toBe(elsewhere)
      expect(await readdir(dir), 'and nothing beside the film').toEqual([])
    } finally {
      await rm(elsewhere, { recursive: true, force: true })
    }
  })

  it('leaves nothing in the working folder either, once the words are read', async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), 'videofilefixer-subtitle-work-'))
    try {
      const { host } = hostWriting(new Map([[2, srt(600, 120)]]))
      const result = asking(
        film([video(), mainAudio({ index: 1 }), subtitle({ index: 2, cueCount: 600 })], join(dir, 'Example.mkv')),
        { readSubtitleText: [2] }
      )
      await passOver(host, elsewhere).run(result)
      expect(await readdir(elsewhere)).toEqual([])
    } finally {
      await rm(elsewhere, { recursive: true, force: true })
    }
  })
})

describe('a caller with no mux to feed a retimed track to', () => {
  it('reads the words, moves nothing, and keeps nothing', async () => {
    /*
     * The header-edit path. It writes fixed-width fields where the file
     * lies, so there is no ffmpeg run for a retimed track to be an input
     * to — and a track kept as a mux input by a caller that will never mux
     * is a file left beside somebody's film for good.
     */
    const speech = speechBlocks(60)
    const durationSeconds = Math.ceil((speech[speech.length - 1]!.endMs + 10_000) / 1_000)
    const file = {
      ...film(
        [video(), mainAudio({ index: 1 }), subtitle({ index: 2, language: 'eng', cueCount: 60 })],
        join(dir, 'Example.mkv')
      ),
      durationSeconds
    }
    const { host, started } = hostWriting(
      new Map([[2, cuesRunningEarly(speech, 3_000)]]),
      silenceLines(speech)
    )
    // A plan asking for both, so that the flag and not an empty list is
    // what stops the retiming.
    const result = asking(file, { resyncSubtitles: [2], readSubtitleText: [2] })

    const retimed = await wordsOnlyPass(host).run(result)

    expect(retimed, 'nothing for a mux that is not going to run').toEqual([])
    expect(readTrack(started, 2), 'the words were still read').toBe(true)
    expect(listened(started), 'and the audio was not').toBe(false)
    expect(await readdir(dir), 'nothing left behind').toEqual([])
  })
})

describe('the retimed tracks the mux has finished with', () => {
  it('are swept by the job, together with the folder holding them', async () => {
    // The pass cannot remove them — they are inputs to a mux that has not
    // run yet — and before this nothing else did, so every repair that
    // retimed a subtitle left a `track-N.srt` and its folder behind for
    // good.
    const speech = speechBlocks(60)
    const durationSeconds = Math.ceil((speech[speech.length - 1]!.endMs + 10_000) / 1_000)
    const file = {
      ...film(
        [video(), mainAudio({ index: 1 }), subtitle({ index: 2, language: 'eng', cueCount: 60 })],
        join(dir, 'Example.mkv')
      ),
      durationSeconds
    }
    const { host } = hostWriting(new Map([[2, cuesRunningEarly(speech, 3_000)]]), silenceLines(speech))
    const result = asking(file, { resyncSubtitles: [2], readSubtitleText: [] })

    const pass = passOver(host)
    const retimed = await pass.run(result)
    expect(retimed, 'a track to sweep').toHaveLength(1)
    const scratch = dirname(retimed[0]!.path)
    expect(await readdir(scratch)).toEqual(['track-2.srt'])

    await pass.sweep()

    expect(await readdir(dir), 'the folder and the track are both gone').toEqual([])
  })

  it('are handed over even when a later track throws part way through', async () => {
    /*
     * The hand-over used to sit after the `try`, and the `catch` ends in
     * `return []` — so a throw part way through the loop skipped it while
     * the `finally` kept every track already retimed, because their indexes
     * are in the keep set. Nobody was ever told those files existed, and
     * since they now live in the scratch folder nothing would have found
     * them either: the scratch sweep steps over directories.
     *
     * The throw here is the write of the second retimed track, which is
     * what a full volume looks like from inside this loop.
     */
    const speech = speechBlocks(60)
    const durationSeconds = Math.ceil((speech[speech.length - 1]!.endMs + 10_000) / 1_000)
    const file = {
      ...film(
        [
          video(),
          mainAudio({ index: 1 }),
          subtitle({ index: 2, language: 'eng', cueCount: 60 }),
          subtitle({ index: 3, language: 'fre', cueCount: 60 })
        ],
        join(dir, 'Example.mkv')
      ),
      durationSeconds
    }
    const early = cuesRunningEarly(speech, 3_000)
    const { host } = hostWriting(
      new Map([
        [2, early],
        [3, early]
      ]),
      silenceLines(speech)
    )
    // Only the retiming writes through the host; the extraction above
    // writes through a local host of its own. So this is the second
    // track's retimed file and nothing else.
    const refusing = {
      ...host,
      writeFile: async (path: string, bytes: Uint8Array): Promise<void> => {
        if (path.endsWith('track-3.srt')) throw new Error('no space left on device')
        await host.writeFile(path, bytes)
      }
    } as unknown as RepairHost
    const result = asking(file, { resyncSubtitles: [2, 3], readSubtitleText: [] })

    const pass = passOver(refusing)
    expect(await pass.run(result), 'the pass gives up and the repair carries the tracks across').toEqual([])
    // Track 2 was written before track 3 threw, and the keep set spared it.
    expect(await readdir(dir), 'so something is on disk to sweep').toHaveLength(1)

    await pass.sweep()

    expect(await readdir(dir), 'and the job knew about it').toEqual([])
  })

  it('is a sweep that does nothing when the pass produced none', async () => {
    const { host } = hostWriting(new Map([[2, srt(600, 120)]]))
    const result = asking(
      film([video(), mainAudio({ index: 1 }), subtitle({ index: 2, cueCount: 600 })], join(dir, 'Example.mkv')),
      { readSubtitleText: [2] }
    )
    const pass = passOver(host)
    await pass.run(result)
    await expect(pass.sweep()).resolves.toBeUndefined()
  })
})

describe('a film too short for the measurement to mean anything', () => {
  it('is left alone, which is only true while the measurement is told the right units', async () => {
    // Under two minutes a handful of lines align convincingly with almost
    // anything, so `analyseSync` declines outright. The floor is worked out
    // from the duration it is handed — pass it milliseconds and a 100-second
    // film reads as a 28-hour one, the floor never bites, and a repair moves
    // subtitles on evidence the measurement itself says is worthless.
    const speech = speechBlocks(8)
    const file = {
      ...film(
        [video(), mainAudio({ index: 1 }), subtitle({ index: 2, language: 'eng', cueCount: 8 })],
        join(dir, 'Example.mkv')
      ),
      durationSeconds: 100
    }
    const { host } = hostWriting(new Map([[2, cuesRunningEarly(speech, 3_000)]]), silenceLines(speech))
    const result = asking(file, { resyncSubtitles: [2] })
    const pass = passOver(host)

    expect(await pass.run(result), 'nothing was moved').toEqual([])
    expect(pass.log().map((entry) => entry.text)).toContain('Subtitle track 2 was left as it is')
  })
})

describe('a track read only for its words', () => {
  it('is not measured against the audio, whatever else the pass is doing', async () => {
    // The track in `resyncSubtitles` is the only one the plan asked to move.
    // A track read to find out what it is must come through this untouched,
    // because the pass's output is the list of files the mux writes back
    // into the film.
    //
    // A film short enough that the sync measurement declines to answer —
    // the audio is still listened to, and under two minutes there is not
    // enough dialogue for a correlation to mean anything — so what is under
    // test is which tracks it is asked about rather than what it makes of
    // them.
    const file = {
      ...film(
        [
          video(),
          mainAudio({ index: 1 }),
          subtitle({ index: 2, language: 'eng', cueCount: 600 }),
          subtitle({ index: 3, language: 'fre', cueCount: 600 })
        ],
        join(dir, 'Example.mkv')
      ),
      durationSeconds: 100
    }
    const { host } = hostWriting(
      new Map([
        [2, srt(600)],
        [3, srt(600)]
      ])
    )
    const result = asking(file, { resyncSubtitles: [2], readSubtitleText: [3] })
    const pass = passOver(host)

    expect(await pass.run(result)).toEqual([])

    const left = pass.log().filter((entry) => entry.text.includes('was left as it is'))
    expect(left.map((entry) => entry.text)).toEqual(['Subtitle track 2 was left as it is'])
  })
})

describe('what comes back, written onto the track it came from', () => {
  it('classifies each track from its own words, and keeps the count-only answer for a track that would not read', async () => {
    // Three tracks, one ffmpeg refuses. The refusal costs that track the
    // answer only words can give and nothing else: its cue count still says
    // it is far too small to be the file's full English track.
    const file = film(
      [
        video(),
        mainAudio({ index: 1 }),
        subtitle({ index: 2, language: 'eng', cueCount: 600 }),
        subtitle({ index: 3, language: 'fre', cueCount: 80 }),
        subtitle({ index: 4, language: 'eng', cueCount: 900 })
      ],
      join(dir, 'Example.mkv')
    )
    // 120 of 600 cues bracketed on one, none on the other, and nothing at all
    // for the French track.
    const { host, started } = hostWriting(
      new Map([
        [2, srt(600, 120)],
        [4, srt(900)]
      ])
    )
    const result = asking(file, { readSubtitleText: [2, 3, 4] })

    await passOver(host).run(result)

    expect(started.length, 'one run of ffmpeg for all three').toBe(1)
    expect(identitiesOf(result)).toEqual(['sdh', 'forced', 'full'])
    expect(confidenceOf(result)).toEqual(['read', 'counted', 'read'])
  })

  it('hands the classifier the film’s length, so a read that stopped early is refused', async () => {
    // Two tracks the container gave no cue count for, whose extractions both
    // came back with the same thirteen minutes of a two-hour film. Identical
    // cues at identical times is a duplicate by every test the classifier
    // has, and dropping a track is the one thing it must not get wrong — the
    // only thing that says these reads are not whole tracks is the duration,
    // which the runner has and the classifier cannot work out for itself.
    const file = film(
      [
        video(),
        subtitle({ index: 2, language: 'eng', cueCount: undefined }),
        subtitle({ index: 3, language: 'eng', cueCount: undefined })
      ],
      join(dir, 'Example.mkv')
    )
    expect(file.durationSeconds, 'the premise: a two-hour film').toBe(7_200)
    const openingAct = srt(400)
    const { host } = hostWriting(
      new Map([
        [2, openingAct],
        [3, openingAct]
      ])
    )
    const result = asking(file, { readSubtitleText: [2, 3] })

    await passOver(host).run(result)

    expect(identitiesOf(result)).toEqual([undefined, undefined])
  })

  it('reads a track asked for by both halves of the plan once', async () => {
    // No audio track, so the method stops after the read: what is under test
    // is the list of tracks ffmpeg is given, and measuring the lines against
    // speech is a different half with a real film's worth of work in it.
    const file = film(
      [
        video(),
        subtitle({ index: 2, language: 'eng', cueCount: 600 }),
        subtitle({ index: 3, language: 'eng', cueCount: 900 })
      ],
      join(dir, 'Example.mkv')
    )
    const { host, started } = hostWriting(
      new Map([
        [2, srt(600, 120)],
        [3, srt(900)]
      ])
    )
    const result = asking(file, { resyncSubtitles: [2], readSubtitleText: [2, 3] })

    await passOver(host).run(result)

    const mapped = started[0]?.args.filter((arg) => arg === '-map').length
    expect(mapped, 'two tracks, named once each').toBe(2)
    expect(identitiesOf(result)).toEqual(['sdh', 'full'])
  })
})

describe('a second repair that reads a different track', () => {
  /**
   * Track 2 is settled from its own words on the first pass; the second
   * pass reads only track 3, whose parsed cues raise the yardstick the
   * forced test measures against.
   */
  const twoTracks = (): MediaFile =>
    film(
      [
        video(),
        mainAudio({ index: 1 }),
        subtitle({ index: 2, language: 'eng', cueCount: 600 }),
        // No cue count, so the second pass sizes it from what it parses.
        subtitle({ index: 3, language: 'fre', cueCount: undefined })
      ],
      join(dir, 'Example.mkv')
    )

  it('does not demote an answer already read from the track’s own words', async () => {
    const file = twoTracks()
    const first = asking(file, { readSubtitleText: [2] })
    await passOver(hostWriting(new Map([[2, srt(600, 120)]])).host).run(first)
    expect(identitiesOf(first), 'the premise: settled from its words').toEqual(['sdh', undefined])
    expect(confidenceOf(first)).toEqual(['read', undefined])

    // The same film again, reading the other track. 600 cues is under 15% of
    // the 5,000 this pass parses out of track 3, so the ladder would answer
    // `forced` for track 2 — from a count, about a track it never opened.
    const second = { ...first, plan: { ...first.plan, readSubtitleText: [3] } }
    await passOver(hostWriting(new Map([[3, srt(5_000)]])).host).run(second)

    expect(identitiesOf(second)).toEqual(['sdh', 'full'])
    expect(confidenceOf(second)).toEqual(['read', 'read'])
  })

  it('still replaces an answer when it has read that track again', async () => {
    const file = twoTracks()
    const first = asking(file, { readSubtitleText: [2] })
    await passOver(hostWriting(new Map([[2, srt(600, 120)]])).host).run(first)
    expect(identitiesOf(first)).toEqual(['sdh', undefined])

    // This time the words of track 2 come back without the sound
    // descriptions, which is new evidence about that track rather than a
    // guess made in its absence.
    const second = { ...first, plan: { ...first.plan, readSubtitleText: [2] } }
    await passOver(hostWriting(new Map([[2, srt(600)]])).host).run(second)

    expect(identitiesOf(second)[0]).toBe('full')
  })
})
