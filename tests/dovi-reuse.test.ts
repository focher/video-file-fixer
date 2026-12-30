/**
 * Not paying twice for the same Dolby Vision conversion.
 *
 * `dovi_tool` reads the whole film to rewrite profile 7 as 8.1 — twenty-two
 * minutes and 38.53 GB in the run this was written from. The mux after it
 * failed, and the converted stream was deleted in the `finally`, so a retry
 * at the same file would have read the whole film again to arrive at exactly
 * the same bytes.
 *
 * Two halves make the fix: a name derived from the film rather than from the
 * clock, so the next attempt can find it, and keeping it when the repair
 * fails rather than when it is cancelled.
 */

import { describe, expect, it } from 'vitest'
import { hex12 } from '@shared/plex/output.js'
import { isTemporaryName } from '@shared/temporary.js'
import { RepairRunner } from '@shared/plex/runner.js'
import type { AnalysisResult } from '@shared/types.js'
import type { RepairHost } from '@shared/host.js'
import { localHost } from './node-host.js'

/** How the runner builds the identity a conversion is named from. */
const identity = (path: string, size: number, modified: number, stream: number): string =>
  [path, size, modified, stream].join('\u0000')

const nameFor = (id: string): string => `.videofilefixer-${hex12(id)}-dovi.hevc`

describe('naming a converted Dolby Vision stream', () => {
  const film = identity('/library/Film (2026).mkv', 62_337_056_377, 1_798_667_000_000, 0)

  it('gives the same film the same name, so a retry finds the work', () => {
    expect(nameFor(film)).toBe(nameFor(film))
  })

  it('is a name a sweep recognises as ours', () => {
    // A working file the size of a film's video that no sweep matches is a
    // leftover nothing ever removes.
    expect(isTemporaryName(nameFor(film))).toBe(true)
  })

  it('gives a different name to a file that has changed underneath', () => {
    // Size and modification time are in it so an upgraded release, or one
    // still downloading when the first attempt ran, is converted afresh
    // rather than muxed from the previous file's picture.
    const bigger = identity('/library/Film (2026).mkv', 62_337_056_999, 1_798_667_000_000, 0)
    const later = identity('/library/Film (2026).mkv', 62_337_056_377, 1_798_999_000_000, 0)
    expect(nameFor(bigger)).not.toBe(nameFor(film))
    expect(nameFor(later)).not.toBe(nameFor(film))
  })

  it('gives a different name to a different film and a different track', () => {
    expect(nameFor(identity('/library/Other (2026).mkv', 62_337_056_377, 1_798_667_000_000, 0))).not.toBe(
      nameFor(film)
    )
    expect(nameFor(identity('/library/Film (2026).mkv', 62_337_056_377, 1_798_667_000_000, 1))).not.toBe(
      nameFor(film)
    )
  })

  it('does not collide across a realistic library', () => {
    const names = new Set<string>()
    for (let n = 0; n < 5000; n++) {
      names.add(nameFor(identity(`/library/Film ${n} (2026).mkv`, 4_000_000_000 + n, 1_798_000_000_000 + n, 0)))
    }
    expect(names.size).toBe(5000)
  })
})

describe('hex12', () => {
  it('is always twelve hex digits, whatever it is given', () => {
    for (const value of ['', 'a', '/x/\u0000\u0000', 'ü'.repeat(500), '/library/Film (2026).mkv\u00000']) {
      expect(hex12(value)).toMatch(/^[0-9a-f]{12}$/)
    }
  })
})

/*
 * The seam. Everything above is arithmetic on a string; none of it says the
 * runner asks for that name, or that finding the file there stops it reading
 * the film again. A unit passing while nothing calls it is this project's
 * most reliable way of shipping a bug.
 */
describe('the runner, handed a conversion that is already there', () => {
  const source = '/library/Film (2026).mkv'
  const scratch = '/scratch'
  const SIZE = 62_337_056_377
  const MODIFIED = 1_798_667_000_000

  /** The name the naming rules above say this film's conversion must have. */
  const expected = `${scratch}/${nameFor(identity(source, SIZE, MODIFIED, 0))}`

  function harness(converted: { sizeBytes: number; isDirectory?: boolean } | undefined): {
    runner: RepairRunner
    result: AnalysisResult
    spawned: string[]
  } {
    const spawned: string[] = []
    const host = {
      ...localHost(),
      stat: async (path: string) => {
        if (path === source) return { sizeBytes: SIZE, modifiedMs: MODIFIED, isDirectory: false }
        if (path === expected && converted) {
          return { sizeBytes: converted.sizeBytes, isDirectory: converted.isDirectory ?? false }
        }
        return undefined
      },
      spawnPipeline: (stages: { command: string }[]) => {
        spawned.push(stages.map((s) => s.command).join(' | '))
        throw new Error('the pipeline must not run when the conversion is already on disk')
      }
    } as unknown as RepairHost

    const runner = new RepairRunner(
      { ffmpegPath: '/bin/ffmpeg', ffprobePath: '/bin/ffprobe', doviToolPath: '/bin/dovi_tool' },
      1,
      () => undefined,
      host
    )
    const result = {
      file: { path: source, sizeBytes: SIZE, streams: [] },
      plan: { dolbyVision7To81: { sourceStreamIndex: 0, frameRate: 24000 / 1001 } }
    } as unknown as AnalysisResult
    return { runner, result, spawned }
  }

  const convert = async (h: ReturnType<typeof harness>): Promise<{ path: string } | undefined> =>
    (
      h.runner as unknown as {
        convertDolbyVision7: (
          id: string,
          result: AnalysisResult,
          signal: AbortSignal,
          scratchDirectory?: string
        ) => Promise<{ path: string } | undefined>
      }
    ).convertDolbyVision7('job-1', h.result, new AbortController().signal, scratch)

  it('looks for it under the name the film gives, and uses it', async () => {
    const h = harness({ sizeBytes: 38_530_000_000 })
    expect((await convert(h))?.path).toBe(expected)
  })

  it('does not read the film again to produce bytes it already has', async () => {
    const h = harness({ sizeBytes: 38_530_000_000 })
    await convert(h)
    expect(h.spawned).toEqual([])
  })

  it('converts afresh when there is nothing there', async () => {
    const h = harness(undefined)
    // Reaching the pipeline is the whole assertion; the stub refuses to run.
    await expect(convert(h)).rejects.toThrow('must not run')
    expect(h.spawned).toHaveLength(1)
  })

  it('ignores an empty one, which dovi_tool leaves on an empty input', async () => {
    const h = harness({ sizeBytes: 0 })
    await expect(convert(h)).rejects.toThrow('must not run')
  })

  it('ignores a directory sitting at that name', async () => {
    const h = harness({ sizeBytes: 4096, isDirectory: true })
    await expect(convert(h)).rejects.toThrow('must not run')
  })
})
