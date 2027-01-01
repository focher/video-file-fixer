/**
 * The Dolby Vision intermediate goes to the temp folder, not beside the film.
 *
 * `tests/scratch.test.ts` holds `workingFolder` to the right answer. This
 * holds the runner to *asking* it, which is the half that broke.
 *
 * From a real Windows run at 0.8.16. Temp folder and destination were both
 * `C:\Users\USER\Desktop\Media Files`, so `chooseScratch` correctly refused
 * with `same-volume` — staging the output there would buy a second write and
 * save nothing. The conversion took that refusal as its own answer and fell
 * back to the folder the *source* was in: `Z:\seedbox\…`, an SMB share. It
 * wrote for seventeen minutes and forty-two seconds and produced nothing,
 * and the same film had converted fine at 0.8.14 when the intermediate went
 * to the local disk.
 *
 * Nothing on Windows could hit this before 0.8.15, because the platform
 * reported no volume id and the same-volume check could never fire — the fix
 * that gave Windows a volume id is what exposed it. So the regression is
 * invisible to every test that does not pin the path, which is what this is.
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { RepairRunner } from '@shared/plex/runner.js'
import type { AnalysisResult, AppSettings } from '@shared/types.js'
import type { RepairHost } from '@shared/host.js'
import { localHost } from './node-host.js'
import { mainAudio, mkv, video } from './fixtures.js'

const SOURCE = '/share/seedbox/Film (2026)/Film (2026).mkv'
const TEMP = '/local/temp'

/**
 * A repair of a profile-7 film, run far enough to see where the conversion
 * is told to write. The pipeline records its `-o` and then fails, which ends
 * the repair — the path is the whole point and nothing after it matters.
 */
async function pipelineOutput(settings: AppSettings): Promise<string | undefined> {
  let wrote: string | undefined
  const host = {
    ...localHost(),
    kind: 'local',
    stat: async (path: string) =>
      path === SOURCE ? { sizeBytes: 62_337_056_377, modifiedMs: 1_798_667_000_000, isDirectory: false } : undefined,
    exists: async () => true,
    mkdirp: async () => undefined,
    remove: async () => undefined,
    // Both folders on one volume, which is the configuration that broke.
    volume: async () => ({ device: 'one-disk', kind: 'local' }),
    spawnPipeline: (stages: { command: string; args: string[] }[]) => {
      const dovi = stages[stages.length - 1]
      wrote = dovi?.args[dovi.args.indexOf('-o') + 1]
      throw new Error('stop here: the path is what this test is about')
    }
  } as unknown as RepairHost

  const runner = new RepairRunner(
    { ffmpegPath: '/bin/ffmpeg', ffprobePath: '/bin/ffprobe', doviToolPath: '/bin/dovi_tool' },
    1,
    () => undefined,
    host
  )
  // A real analysed file, with the conversion the planner would have asked
  // for bolted on: building an AnalysisResult by hand drifts from the shape
  // the runner expects, and the path under test is far downstream of it.
  const probed = mkv([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })])
  const analysed = analyzeFile({ ...probed, path: SOURCE, fileName: 'Film (2026).mkv' }, settings)
  const result = {
    ...analysed,
    plan: { ...analysed.plan, dolbyVision7To81: { sourceStreamIndex: 0, frameRate: 24000 / 1001 } }
  } as unknown as AnalysisResult

  runner.enqueue({ result, settings, mode: 'force-transcode' })
  // The pipeline throws as soon as it has the path, so this settles quickly.
  for (let waited = 0; wrote === undefined && waited < 5_000; waited += 10) {
    await new Promise((wake) => setTimeout(wake, 10))
  }
  return wrote
}

describe('the runner, converting Dolby Vision with the output staged nowhere', () => {
  it('writes the intermediate into the temp folder, not beside the film', async () => {
    // Destination and temp folder on one volume: chooseScratch refuses, and
    // the conversion must not read that as "there is no temp folder".
    const wrote = await pipelineOutput({
      ...DEFAULT_SETTINGS,
      scratchDirectory: TEMP,
      outputPlacement: 'in-place'
    })
    expect(wrote).toBeDefined()
    expect(wrote?.startsWith(`${TEMP}/`), `wrote to ${wrote}`).toBe(true)
    // The specific thing that happened: tens of gigabytes onto the share the
    // film was read from, which the app promises never to write to.
    expect(wrote).not.toContain('/share/seedbox')
  })

  it('falls back beside the destination when no temp folder is set', async () => {
    /*
     * The same bug by the other road.
     *
     * With no temp folder at all the conversion used to write beside the
     * *source* film, which for a library on a read-only mount is nowhere it
     * can write — and for this user's setup is the SMB share again. Beside
     * the destination is the answer `retimeSubtitles` has always given, and
     * now the only one either of them gives.
     */
    const wrote = await pipelineOutput({
      ...DEFAULT_SETTINGS,
      scratchDirectory: '',
      outputPlacement: 'output-dir',
      outputDirectory: '/local/library'
    })
    expect(wrote).toBeDefined()
    expect(wrote?.startsWith('/local/library/'), `wrote to ${wrote}`).toBe(true)
    expect(wrote).not.toContain('/share/seedbox')
  })

  it('writes beside the film only when that is where the film is going', async () => {
    // In-place with no temp folder: the destination folder *is* the source
    // folder, so this is the destination rule agreeing, not the old fallback.
    const wrote = await pipelineOutput({
      ...DEFAULT_SETTINGS,
      scratchDirectory: '',
      outputPlacement: 'in-place'
    })
    expect(wrote).toBe(`/share/seedbox/Film (2026)/${wrote?.split('/').pop()}`)
  })
})

/**
 * When both programs claim success and no file appears.
 *
 * The hardest of the three outcomes to reason about, and the one that used
 * to report nothing but its own conclusion: the non-zero-exit branch printed
 * what the programs said and this one did not. A user reached it after
 * seventeen minutes and forty-two seconds and learned only that it had
 * happened.
 */
describe('a conversion that exits cleanly and writes nothing', () => {
  async function failure(stderr: string): Promise<string> {
    const host = {
      ...localHost(),
      kind: 'local',
      stat: async (path: string) =>
        path === SOURCE
          ? { sizeBytes: 62_337_056_377, modifiedMs: 1_798_667_000_000, isDirectory: false }
          : undefined,
      exists: async () => true,
      mkdirp: async () => undefined,
      remove: async () => undefined,
      volume: async () => ({ device: 'one-disk', kind: 'local' }),
      spawnPipeline: () => {
        const listeners: ((chunk: string) => void)[] = []
        return {
          onStderr: (listener: (chunk: string) => void) => listeners.push(listener),
          onStdout: () => undefined,
          terminate: () => undefined,
          // Say it, then exit 0 having written no file at all.
          closed: Promise.resolve().then(() => {
            for (const listener of listeners) listener(stderr)
            return { code: 0 }
          })
        }
      }
    } as unknown as RepairHost

    const runner = new RepairRunner(
      { ffmpegPath: '/bin/ffmpeg', ffprobePath: '/bin/ffprobe', doviToolPath: '/bin/dovi_tool' },
      1,
      () => undefined,
      host
    )
    const result = {
      file: { path: SOURCE, sizeBytes: 62_337_056_377, streams: [] },
      plan: { dolbyVision7To81: { sourceStreamIndex: 0, frameRate: 24000 / 1001 } }
    } as unknown as AnalysisResult

    try {
      await (
        runner as unknown as {
          convertDolbyVision7: (
            id: string,
            result: AnalysisResult,
            signal: AbortSignal,
            scratchDirectory?: string
          ) => Promise<unknown>
        }
      ).convertDolbyVision7('job-1', result, new AbortController().signal, TEMP)
      return '(it did not throw)'
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  it('repeats what the programs printed, rather than only its own conclusion', async () => {
    const message = await failure('Error: failed to write output: Input/output error')
    expect(message).toContain('produced nothing')
    expect(message).toContain('failed to write output: Input/output error')
  })

  it('says where it was trying to write, which is the other half of the answer', async () => {
    // The run this came from wrote to a network share without meaning to;
    // the path is what makes that visible rather than a mystery.
    expect(await failure('')).toContain(TEMP)
  })
})
