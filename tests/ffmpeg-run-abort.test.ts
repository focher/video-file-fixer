/**
 * `runFfmpeg` and a signal that is already aborted.
 *
 * What this pins is the contract of `runFfmpeg` itself: handed a signal that
 * has already fired, it asks the process it spawned to terminate, and calls
 * `onAbort`. It does not prove the process dies. Whether the terminate request
 * lands depends on the host — the node host used here spawns synchronously, so
 * it does; the packaged app's host starts the process asynchronously and may
 * receive the terminate first, which is not covered here.
 */

import { describe, expect, it } from 'vitest'
import { FfmpegError, runFfmpeg } from '@shared/plex/ffmpeg-run.js'
import type { HostProcess } from '../src/shared/host.js'

function fakeProcess(): { process: HostProcess; terminated: () => number } {
  let terminations = 0
  let finish!: (value: { code: number | null; signalName?: string }) => void
  const closed = new Promise<{ code: number | null; signalName?: string }>((resolve) => {
    finish = resolve
  })
  const process = {
    onStdout: () => {},
    onStderr: () => {},
    closed,
    terminate: () => {
      terminations += 1
      finish({ code: null, signalName: 'SIGTERM' })
    }
  } as unknown as HostProcess
  return { process, terminated: () => terminations }
}

describe('runFfmpeg given a signal that has already been aborted', () => {
  it('asks the process it spawned to terminate, and calls onAbort, instead of letting it run on', async () => {
    const { process, terminated } = fakeProcess()
    let onAbortCalls = 0
    const controller = new AbortController()
    controller.abort()

    await expect(
      runFfmpeg({
        ffmpegPath: 'ffmpeg',
        args: [],
        signal: controller.signal,
        spawn: () => process,
        onAbort: () => {
          onAbortCalls += 1
        }
      })
    ).rejects.toBeInstanceOf(FfmpegError)

    expect(terminated()).toBe(1)
    expect(onAbortCalls).toBe(1)
  })
})
