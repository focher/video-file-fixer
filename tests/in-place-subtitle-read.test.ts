/**
 * The words, on the path that does not rewrite the film.
 *
 * `readSubtitleText` is classified `header-safe`, and rightly: reading a
 * track's words writes nothing into the file, so it is no reason to copy one.
 * But `tryInPlace` returned before the subtitle pass was ever reached, so a
 * plan of language tags and default flags — the common shape on a library
 * whose files are otherwise fine — took the header path and read nothing.
 * Between that and the skip for a plan with nothing in it at all, a rule that
 * asks for the words would almost never have got them, and the naming rule
 * would have sat there asking for a read that never happened.
 *
 * The pass itself is covered in `subtitle-read-pass.test.ts`. What is pinned
 * here is that this path calls it, that it says the one thing it has to say
 * when it does — there is no mux here to feed a retimed track to — and that
 * a plan wanting no words still costs nothing.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { RepairRunner } from '@shared/plex/runner.js'
import type { AnalysisResult, AppSettings, Job, MediaFile } from '@shared/types.js'
import type { RepairHost } from '@shared/host.js'
import { localHost } from './node-host.js'
import { isArtworkEditOnly, isTagEditOnly } from '@shared/plex/mp4-tags.js'
import { audio, flags, mkv, mp4, subtitle, video } from './fixtures.js'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-in-place-read-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** Staying in Matroska keeps a container change out of the verdict. */
const settings = (extra: Partial<AppSettings> = {}): AppSettings => ({
  ...DEFAULT_SETTINGS,
  targetContainer: 'mkv',
  outputPlacement: 'in-place',
  ...extra
})

/**
 * A film whose only repair is a default audio flag — a fixed-width field,
 * which is what sends it down the header path — and which carries one text
 * subtitle track nothing has placed yet.
 */
async function film(path: string): Promise<MediaFile> {
  await writeFile(path, 'AAAA not really a film')
  return mkv(
    [
      video({ index: 0, language: 'eng' }),
      audio({ index: 1, codec: 'aac', language: 'eng' }),
      audio({ index: 2, codec: 'aac', language: 'eng' }),
      subtitle({ index: 3, language: 'eng', cueCount: 2_000 })
    ],
    { path, fileName: path.split('/').pop() }
  )
}

/** What ffprobe says about the file afterwards, so the verify is satisfied. */
function probeJson(result: AnalysisResult): string {
  const wanted = new Map(result.plan.trackChanges.map((change) => [change.streamIndex, change]))
  return JSON.stringify({
    format: { format_name: 'matroska,webm', duration: '7200', size: '22' },
    streams: result.file.streams.map((stream) => ({
      index: stream.index,
      codec_type: stream.kind,
      codec_name: stream.codec,
      tags: { language: wanted.get(stream.index)?.setLanguage ?? stream.language },
      disposition: {
        default: (wanted.get(stream.index)?.setDefault ?? stream.disposition.default) ? 1 : 0
      }
    }))
  })
}

interface Asked {
  workingDirectory: string
  wordsOnly?: boolean
}

/**
 * The runner with the two things this test is not about replaced: the header
 * parser, which wants a real Matroska file, and the subtitle pass, which
 * wants a real ffmpeg. The patch is one real byte of a real file, so
 * `applyPatches` and its verify are the genuine articles.
 */
async function runHeaderEdit(result: AnalysisResult, appSettings: AppSettings): Promise<{ edited: boolean; asked: Asked[] }> {
  const host = { ...localHost(), exec: async () => probeJson(result) } as unknown as RepairHost
  const runner = new RepairRunner({ ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' }, 1, () => undefined, host)
  const asked: Asked[] = []
  const internals = runner as unknown as {
    jobs: Map<string, Job>
    matroskaPatches(): Promise<unknown>
    retimeSubtitles(
      jobId: string,
      analysis: AnalysisResult,
      appSettings: AppSettings,
      signal: AbortSignal,
      options: Asked
    ): Promise<unknown[]>
    tryInPlace(id: string, options: unknown, outputPath: string, signal: AbortSignal): Promise<boolean>
  }
  internals.jobs.set('j1', { id: 'j1', state: 'running', log: [] } as unknown as Job)
  internals.matroskaPatches = async () => [
    {
      offset: 0,
      expected: Uint8Array.from([0x41]),
      replacement: Uint8Array.from([0x42]),
      description: 'one byte, so the edit is real'
    }
  ]
  internals.retimeSubtitles = async (_jobId, _analysis, _settings, _signal, options) => {
    asked.push(options)
    return []
  }
  const edited = await internals.tryInPlace(
    'j1',
    { result, settings: appSettings, caps: {} },
    result.file.path,
    new AbortController().signal
  )
  return { edited, asked }
}

describe('a header edit on a plan that also wants the words', () => {
  it('reads them, and says there is no mux to keep a retimed track for', async () => {
    const path = join(dir, 'Example.mkv')
    const result = analyzeFile(
      await film(path),
      settings({ enabledModules: ['check.subtitle-track-names'] })
    )
    expect(result.plan.readSubtitleText, 'the rule asked for the words').toEqual([3])

    const { edited, asked } = await runHeaderEdit(
      result,
      settings({ enabledModules: ['check.subtitle-track-names'] })
    )

    expect(edited, 'the header edit still happened').toBe(true)
    expect(await readFile(path, 'utf8'), 'and it really wrote the byte').toMatch(/^BAAA/)
    expect(asked).toHaveLength(1)
    expect(asked[0]?.wordsOnly).toBe(true)
    expect(asked[0]?.workingDirectory, 'beside the file being written').toBe(dir)
  })

  it('does not open the film when no rule asked for the words', async () => {
    const path = join(dir, 'Example.mkv')
    const result = analyzeFile(await film(path), settings())
    expect(result.plan.readSubtitleText).toEqual([])

    const { edited, asked } = await runHeaderEdit(result, settings())

    expect(edited).toBe(true)
    expect(asked, 'an instant header edit stays instant').toEqual([])
  })
})

/* ------------------------------------------------------------------ *
 * The other two header paths
 * ------------------------------------------------------------------ */

/**
 * An MP4 whose repair is a tag write and a request for the subtitles' words.
 *
 * The plan is assembled rather than analysed because nothing in the rules
 * writes a metadata tag without being asked; what matters is the shape, and
 * the shape is the one a looked-up title produces on a file whose subtitle
 * tracks are still undecided.
 */
async function taggedFilm(path: string, plan: Partial<AnalysisResult['plan']>): Promise<AnalysisResult> {
  await writeFile(path, 'AAAA not really a film')
  const file = mp4(
    [
      video({ index: 0, language: 'eng' }),
      audio({ index: 1, codec: 'aac', language: 'eng', disposition: { ...flags(), default: true } }),
      subtitle({ index: 2, codec: 'mov_text', language: 'eng', cueCount: 2_000 })
    ],
    { path, fileName: path.split('/').pop(), faststart: true }
  )
  const analysed = analyzeFile(file, settings({ targetContainer: 'mp4' }))
  return {
    ...analysed,
    file,
    plan: {
      ...analysed.plan,
      strategy: 'remux',
      targetContainer: 'mp4',
      trackChanges: [],
      resyncSubtitles: [],
      metadataTags: undefined,
      readSubtitleText: [],
      ...plan
    }
  }
}

describe('the plan shape that reaches the tag path', () => {
  it('is a tag edit even while it is asking for the subtitles’ words', async () => {
    /*
     * This is why the first fix missed: `isHeaderOnlyPlan` bars
     * `trackChanges` and `resyncSubtitles` and says nothing about
     * `readSubtitleText`, so a plan of tags plus a read is a tag edit — and
     * `tryTagsOnly` runs ahead of the in-place edit. The naming rule
     * produces exactly this shape, with an empty `trackChanges`, on every
     * file whose subtitle tracks are still undecided.
     */
    const path = join(dir, 'Example.m4v')
    const tagged = await taggedFilm(path, { metadataTags: { title: 'Dune' }, readSubtitleText: [2] })
    expect(isTagEditOnly(tagged)).toBe(true)

    const picture = await taggedFilm(path, { askedFor: ['artwork'], readSubtitleText: [2] })
    expect(isArtworkEditOnly(picture)).toBe(true)
  })
})

/** The runner with the pass recorded, driven through one header path. */
function headerRunner(result: AnalysisResult): {
  runner: RepairRunner
  asked: Asked[]
  internals: {
    jobs: Map<string, Job>
    tryTagsOnly(id: string, options: unknown, outputPath: string, signal: AbortSignal): Promise<boolean>
    tryArtworkOnly(id: string, options: unknown, outputPath: string, signal: AbortSignal): Promise<boolean>
  }
} {
  const host = {
    ...localHost(),
    exec: async () =>
      JSON.stringify({
        format: { format_name: 'mov,mp4,m4a', duration: '7200', size: '22', tags: { title: 'Dune' } },
        streams: result.file.streams.map((stream) => ({
          index: stream.index,
          codec_type: stream.kind,
          codec_name: stream.codec,
          tags: { language: stream.language }
        }))
      })
  } as unknown as RepairHost
  const runner = new RepairRunner(
    { ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', mp4tagsPath: 'mp4tags' },
    1,
    () => undefined,
    host
  )
  const asked: Asked[] = []
  const internals = runner as unknown as {
    jobs: Map<string, Job>
    retimeSubtitles(
      jobId: string,
      analysis: AnalysisResult,
      appSettings: AppSettings,
      signal: AbortSignal,
      options: Asked
    ): Promise<unknown[]>
    tryTagsOnly(id: string, options: unknown, outputPath: string, signal: AbortSignal): Promise<boolean>
    tryArtworkOnly(id: string, options: unknown, outputPath: string, signal: AbortSignal): Promise<boolean>
  }
  internals.jobs.set('j1', { id: 'j1', state: 'running', log: [] } as unknown as Job)
  internals.retimeSubtitles = async (_jobId, _analysis, _settings, _signal, options) => {
    asked.push(options)
    return []
  }
  return { runner, asked, internals }
}

describe('the tag write, which runs ahead of the in-place edit', () => {
  it('reads the words before it finishes', async () => {
    const path = join(dir, 'Example.m4v')
    const result = await taggedFilm(path, { metadataTags: { title: 'Dune' }, readSubtitleText: [2] })
    const { asked, internals } = headerRunner(result)

    const done = await internals.tryTagsOnly(
      'j1',
      { result, settings: settings({ targetContainer: 'mp4' }), caps: {} },
      path,
      new AbortController().signal
    )

    expect(done, 'the tag write still took the whole repair').toBe(true)
    expect(asked).toHaveLength(1)
    expect(asked[0]?.wordsOnly).toBe(true)
  })

  it('leaves an ordinary tag write instant', async () => {
    const path = join(dir, 'Example.m4v')
    const result = await taggedFilm(path, { metadataTags: { title: 'Dune' } })
    const { asked, internals } = headerRunner(result)

    await internals.tryTagsOnly(
      'j1',
      { result, settings: settings({ targetContainer: 'mp4' }), caps: {} },
      path,
      new AbortController().signal
    )

    expect(asked).toEqual([])
  })
})

describe('the picture path', () => {
  it('reads the words even where it found no picture to write', async () => {
    // This job is the whole of what happens to the file, so a rule that
    // asked for the words either gets them here or does not get them.
    const path = join(dir, 'Example.m4v')
    const result = await taggedFilm(path, { askedFor: ['artwork'], readSubtitleText: [2] })
    const { asked, internals } = headerRunner(result)

    const done = await internals.tryArtworkOnly(
      'j1',
      { result, settings: settings({ targetContainer: 'mp4' }), caps: {}, edits: { tracks: {} } },
      path,
      new AbortController().signal
    )

    expect(done).toBe(true)
    expect(asked).toHaveLength(1)
    expect(asked[0]?.wordsOnly).toBe(true)
  })
})
