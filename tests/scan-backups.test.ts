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
import { isBackupFolderName, isInBackupFolder } from '@shared/plex/output.js'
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

/**
 * The failure this was written for, as it was found on a real library.
 *
 * `/Movies/Blonde (2022)` held five copies of a six-gigabyte film — thirty-one
 * gigabytes for one title. The folder that made it is hidden and named
 * `-backups`, but it was written by a build from before the app was renamed,
 * so the one name this build matches did not match it. The scan walked in,
 * listed the original as a film of its own, and a repair wrote the result back
 * into that folder and moved what had been there into a *new* backup folder
 * nested inside it. The next scan found the result and did it again:
 * `Film (2)`, `Film (3)`, a full copy each round, nothing ever fixed.
 *
 * So the test is the shape rather than the name. Anything hidden and named
 * `-backups` is a backup folder, whatever wrote it.
 */
describe('a backup folder an earlier build named', () => {
  const inside = '/Volumes/MEDIA/Movies/Blonde (2022)/.earlierbuild-backups/Blonde (2022-09-16).m4v'
  const nested =
    '/Volumes/MEDIA/Movies/Blonde (2022)/.earlierbuild-backups/.videofilefixer-backups/Blonde (2022-09-16) (2).m4v'

  it('is recognised by its shape, not by the name this build writes', () => {
    expect(isBackupFolderName('.videofilefixer-backups')).toBe(true)
    expect(isBackupFolderName('.earlierbuild-backups')).toBe(true)
    // A share need not keep the case it was given.
    expect(isBackupFolderName('.VideoFileFixer-Backups')).toBe(true)
  })

  it('is not so wide that it takes in an ordinary folder', () => {
    // Hidden, but not backups. Backups, but not hidden. Neither is ours.
    expect(isBackupFolderName('.AppleDouble')).toBe(false)
    expect(isBackupFolderName('Movies')).toBe(false)
    expect(isBackupFolderName('my-backups')).toBe(false)
    expect(isBackupFolderName('.videofilefixer-backups-old')).toBe(false)
  })

  it('keeps what is in it out of a scan', () => {
    expect(isInBackupFolder(inside)).toBe(true)
  })

  it('keeps out the backups of backups a repair of one left behind', () => {
    expect(isInBackupFolder(nested)).toBe(true)
  })

  it('does not take the film beside it with them', () => {
    expect(isInBackupFolder('/Volumes/MEDIA/Movies/Blonde (2022)/Blonde (2022-09-16).m4v')).toBe(false)
  })

  it('is dropped by the scan, both of it and the one nested inside it', async () => {
    const { probed, foundPaths } = await scan([
      '/Volumes/MEDIA/Movies/Blonde (2022)/Blonde (2022-09-16).m4v',
      inside,
      nested
    ])
    expect(probed).toEqual(['/Volumes/MEDIA/Movies/Blonde (2022)/Blonde (2022-09-16).m4v'])
    expect(foundPaths).toEqual(['/Volumes/MEDIA/Movies/Blonde (2022)/Blonde (2022-09-16).m4v'])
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
