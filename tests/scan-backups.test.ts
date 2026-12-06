/**
 * A backup is never a library file.
 *
 * A repair keeps the original in a `.videofilefixer-backups` folder beside
 * where it was, so the repair can be undone. That copy must never be offered
 * as something to fix. Its faults are precisely the faults that were repaired
 * out of the file that replaced it; its name is the old name rather than the
 * one the pattern asks for; and repairing it would write a second repaired
 * copy into the folder whose whole job is to hold what the repair replaced.
 * A backup taken more than once is `Film (2).mkv`, `Film (3).mkv`, which is
 * how a list of them gives itself away on screen.
 *
 * The walk has always stepped over these folders, and that was taken to be
 * enough. It is not: a path handed in directly is never walked. "Refresh all"
 * re-scans each library row by its own path when no folder is recorded against
 * it — so a backup that reached the library once was found again by name every
 * time, listed with faults nothing could fix, and could not be got rid of.
 *
 * So the scan drops them at the door, whatever host found them and however the
 * path arrived.
 */

import { describe, expect, it } from 'vitest'
import { isInBackupFolder } from '@shared/plex/output.js'
import { runScan } from '@shared/plex/scan.js'
import { DEFAULT_SETTINGS } from '../src/shared/defaults.js'
import type { HostStat, ProbeHost } from '../src/shared/host.js'

const POSIX = {
  sep: '/',
  join: (...parts: string[]): string => parts.join('/').replace(/\/+/g, '/'),
  dirname: (path: string): string => path.replace(/\/[^/]*$/, '') || '/',
  basename: (path: string): string => path.split('/').pop() ?? '',
  extname: (path: string): string => {
    const name = path.split('/').pop() ?? ''
    const dot = name.lastIndexOf('.')
    return dot > 0 ? name.slice(dot) : ''
  },
  isAbsolute: (path: string): boolean => path.startsWith('/')
}

/** A host where ffprobe always fails, so a probed file is visible from outside. */
function host(): ProbeHost & { probed: string[] } {
  const probed: string[] = []
  return {
    kind: 'local',
    label: 'this machine',
    paths: POSIX as ProbeHost['paths'],
    probed,
    async stat(path: string): Promise<HostStat | undefined> {
      if (path === '/media') return { isDirectory: true, sizeBytes: 0, modifiedMs: 0 }
      return { isDirectory: false, sizeBytes: 1, modifiedMs: 1 }
    },
    async exec(_binary: string, args: string[]): Promise<string> {
      probed.push(args[args.length - 1])
      throw new Error('not probed in this test')
    }
  } as unknown as ProbeHost & { probed: string[] }
}

/** What a scan makes of a list of paths the host says it found. */
async function scan(found: string[]): Promise<{ probed: string[]; foundPaths: string[] }> {
  const machine = host()
  const complete = await runScan({
    scanId: 's1',
    inputPaths: ['/media'],
    settings: { ...DEFAULT_SETTINGS, concurrency: 1 },
    host: machine,
    ffprobePath: '/usr/bin/ffprobe',
    findMedia: async () => found,
    known: new Map(),
    signal: new AbortController().signal,
    onProgress: () => undefined
  })
  return { probed: machine.probed, foundPaths: complete.foundPaths }
}

describe('recognising a backup', () => {
  it('knows one by the folder it is in', () => {
    expect(isInBackupFolder('/media/Film/.videofilefixer-backups/Film.mkv')).toBe(true)
    expect(isInBackupFolder('/media/Film/Film.mkv')).toBe(false)
  })

  it('knows one on a Windows path, and on a Linux path seen from Windows', () => {
    // The path may describe another machine's disk entirely: a Windows client
    // scanning a NAS holds `/` paths, and a Mac browsing a share holds `\`.
    expect(isInBackupFolder('Z:\\TV Shows\\Stick\\.videofilefixer-backups\\Stick S2E4.mkv')).toBe(true)
    expect(isInBackupFolder('Z:\\TV Shows\\Stick\\Stick S2E4.mkv')).toBe(false)
  })

  it('finds it however deep the file sits under one', () => {
    expect(isInBackupFolder('/media/.videofilefixer-backups/Season 1/Film.mkv')).toBe(true)
  })

  /*
   * The folder's own name is not a file in it. Nothing should ever hand this
   * a directory, but reading the last segment as though it were one would
   * make a *file* named `.videofilefixer-backups` disappear, and a file may
   * be named anything at all.
   */
  it('does not take the name itself for a folder it is inside', () => {
    expect(isInBackupFolder('/media/.videofilefixer-backups')).toBe(false)
  })

  it('is not fooled by a name that merely starts the same', () => {
    expect(isInBackupFolder('/media/.videofilefixer-backups-old/Film.mkv')).toBe(false)
    expect(isInBackupFolder('/media/My .videofilefixer-backups/Film.mkv')).toBe(false)
  })
})

describe('a scan that is handed a backup', () => {
  it('never reads it and never reports it', async () => {
    const { probed, foundPaths } = await scan([
      '/media/Film/Film.mkv',
      '/media/Film/.videofilefixer-backups/Film.mkv',
      '/media/Film/.videofilefixer-backups/Film (2).mkv',
      '/media/Film/.videofilefixer-backups/Film (3).mkv'
    ])

    // Not probed: the backups cost nothing, not even a round trip.
    expect(probed).toEqual(['/media/Film/Film.mkv'])
    // Not found either, which is what keeps them out of the library.
    expect(foundPaths).toEqual(['/media/Film/Film.mkv'])
  })

  /*
   * The case that made this necessary. "Refresh all" hands the scan a row's
   * own path when no folder is recorded against it, and a path handed in that
   * way is taken as given — there is no folder to walk and so no folder to
   * step over.
   */
  it('drops it even when it is the only thing the scan was pointed at', async () => {
    const { probed, foundPaths } = await scan(['/media/Film/.videofilefixer-backups/Film (2).mkv'])
    expect(probed).toEqual([])
    expect(foundPaths).toEqual([])
  })

  it('still reads the ordinary files beside it', async () => {
    const { foundPaths } = await scan([
      '/media/A/.videofilefixer-backups/A.mkv',
      '/media/A/A.mkv',
      '/media/B/B.mkv'
    ])
    expect(foundPaths).toEqual(['/media/A/A.mkv', '/media/B/B.mkv'])
  })
})
