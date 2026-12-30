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
import { audio, mkv, subtitle, video } from './fixtures.js'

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
