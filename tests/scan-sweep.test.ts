/**
 * The leftover a crashed repair leaves in the library, and who removes it.
 *
 * A repair writes `.videofilefixer-<tag>-<name>` beside the destination and
 * deletes it on success, failure and cancel. Only a crash, or quitting
 * mid-repair, leaves one behind — and what it leaves is a full-size copy of
 * a film. `runScan` has always recognised them and kept them out of the
 * library list; removing them is a separate callback, and the port to Tauri
 * carried the callback's declaration over without the thing that supplies
 * it. So since that port the scan has recognised every leftover and removed
 * none, and the line of feedback the window has for saying so could never
 * fire.
 *
 * Two claims here: the runner's sweep removes the right files and spares the
 * rest, and the scan is actually given it.
 */

import { readFile, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RepairRunner } from '@shared/plex/runner.js'
import { TEMPORARY_QUIET_MS } from '@shared/temporary.js'
import { localHost } from './node-host.js'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-sweep-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function runner(): RepairRunner {
  return new RepairRunner({ ffmpegPath: '/usr/bin/ffmpeg', ffprobePath: '/usr/bin/ffprobe' }, 1, () => undefined, localHost())
}

/** A file, aged so the quiet period has passed. */
async function old(name: string, bytes = 'x'.repeat(64)): Promise<string> {
  const path = join(dir, name)
  await writeFile(path, bytes)
  const when = new Date(Date.now() - TEMPORARY_QUIET_MS - 60_000)
  await utimes(path, when, when)
  return path
}

/** A file written just now, which a repair may still be writing. */
async function fresh(name: string): Promise<string> {
  const path = join(dir, name)
  await writeFile(path, 'x')
  return path
}

describe('sweeping what a crashed repair left', () => {
  it('removes a stale temporary and says how much it got back', async () => {
    const leftover = await old('.videofilefixer-a1b2c3d4e5f6-Dune (2021).mkv')
    const size = (await stat(leftover)).size

    const cleaned = await runner().sweepTemporaries([leftover])

    expect(cleaned).toEqual([{ path: leftover, bytes: size }])
    expect(existsSync(leftover)).toBe(false)
  })

  it('leaves one that changed a moment ago, because something may still be writing it', async () => {
    const busy = await fresh('.videofilefixer-a1b2c3d4e5f6-Dune (2021).mkv')

    expect(await runner().sweepTemporaries([busy])).toEqual([])
    expect(existsSync(busy)).toBe(true)
  })

  it('leaves a film alone, whatever else it is asked about', async () => {
    const film = await old('Dune (2021).mkv')

    expect(await runner().sweepTemporaries([film])).toEqual([])
    expect(existsSync(film)).toBe(true)
  })

  it('leaves a file that is gone by the time it looks', async () => {
    expect(await runner().sweepTemporaries([join(dir, '.videofilefixer-a1b2c3d4e5f6-Gone.mkv')])).toEqual([])
  })
})

describe('how the bridge wires it up', () => {
  /*
   * The callback is optional in `ScanRequest`, so a caller that never passes
   * one type-checks perfectly and the scan quietly cleans nothing. That is
   * exactly what happened, for every release since the Tauri port. The shape
   * of the call is what this asserts, because the bridge is built out of
   * `invoke` and cannot be run here.
   */
  it('gives the scan something to clean with', async () => {
    const source = await readFile(
      fileURLToPath(new URL('../src/renderer/src/bridge/tauri.ts', import.meta.url)),
      'utf8'
    )
    expect(source).toContain('cleanTemporaries:')
    expect(source).toContain('sweepTemporaries(')
    expect(source.indexOf('cleanTemporaries:')).toBeGreaterThan(source.indexOf('void runScan({'))
  })
})
