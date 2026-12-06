/**
 * Proving the film is still there before throwing its backup away.
 *
 * Removing a backup is not undoable, and the whole reason to have kept one is
 * that the repair might have gone wrong. So the test is not "has the retention
 * period passed" — it is "is the film this was taken from sitting in the
 * library, whole and readable". Every one of these says what happens when the
 * answer is no, because the answer being no is the case that matters.
 *
 * The library this was written against had 86 backup folders holding 1.6 TB,
 * 85 of them with a second backup folder nested inside. That is the scale of
 * what one wrong answer here deletes.
 */

import { describe, expect, it } from 'vitest'
import {
  canRemoveBackup,
  closeEnough,
  comparableStem,
  hasCounter,
  libraryFolderOf,
  preferredCopy,
  SIZE_TOLERANCE,
  type BackupGuard
} from '@shared/plex/backup-guard.js'
import type { HostEntry, RepairHost } from '../src/shared/host.js'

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

const dir = (name: string): HostEntry => ({ name, isDirectory: true }) as HostEntry
const file = (name: string, sizeBytes: number): HostEntry =>
  ({ name, isDirectory: false, sizeBytes }) as HostEntry

/** A host built from folder → what is directly in it. */
function host(tree: Record<string, HostEntry[]>): RepairHost {
  const find = (path: string): HostEntry | undefined => {
    const folder = POSIX.dirname(path)
    return tree[folder]?.find((entry) => entry.name === POSIX.basename(path))
  }
  return {
    kind: 'local',
    label: 'this machine',
    paths: POSIX as RepairHost['paths'],
    async stat(path: string) {
      if (tree[path]) return { isDirectory: true, sizeBytes: 0, modifiedMs: 0 }
      const entry = find(path)
      return entry ? { isDirectory: false, sizeBytes: entry.sizeBytes ?? 0, modifiedMs: 0 } : undefined
    },
    async list(path: string): Promise<HostEntry[]> {
      return tree[path] ?? []
    }
  } as unknown as RepairHost
}

const guard = (validate: BackupGuard['validate'] = async () => true): BackupGuard => ({
  extensions: ['mkv', 'm4v', 'mp4'],
  validate
})

/* ------------------------------------------------------------------ *
 * The pieces
 * ------------------------------------------------------------------ */

describe('the library folder a backup belongs to', () => {
  const machine = host({})

  it('is the folder holding the backup folder', () => {
    expect(libraryFolderOf('/Movies/Blonde (2022)/.videofilefixer-backups/Blonde.m4v', machine)).toBe(
      '/Movies/Blonde (2022)'
    )
  })

  /*
   * The case the real library was full of. A repair wrongly run on a backup
   * left a backup folder inside a backup folder; the film those copies came
   * from is not in the folder above them, it is above all of them.
   */
  it('climbs past every backup folder, not just the one', () => {
    expect(
      libraryFolderOf(
        '/Movies/Blonde (2022)/.earlierbuild-backups/.videofilefixer-backups/Blonde (2) .m4v',
        machine
      )
    ).toBe('/Movies/Blonde (2022)')
  })

  it('has no answer for a file that is not in a backup folder at all', () => {
    expect(libraryFolderOf('/Movies/Blonde (2022)/Blonde.m4v', machine)).toBeUndefined()
  })
})

describe('the name a backup is matched by', () => {
  const machine = host({})

  it('drops the extension, so a remuxed film still matches', () => {
    expect(comparableStem('Blonde (2022-09-16).mkv', machine)).toBe(
      comparableStem('Blonde (2022-09-16).m4v', machine)
    )
  })

  it('drops the counter a second backup of the same film added', () => {
    expect(comparableStem('Blonde (2022-09-16) (3).m4v', machine)).toBe('blonde (2022-09-16)')
  })

  /*
   * A year is not a counter. Stripping one would make `Blonde (2022)` and
   * `Blonde (2019)` the same film, and the whole point of this is telling one
   * film from another.
   */
  it('leaves a year alone', () => {
    expect(comparableStem('Blonde (2022).m4v', machine)).toBe('blonde (2022)')
    expect(comparableStem('Blonde (2022).m4v', machine)).not.toBe(comparableStem('Blonde (2019).m4v', machine))
  })
})

describe('how close in size counts as the same film', () => {
  it('allows a tenth either way', () => {
    expect(closeEnough(1000, 1000)).toBe(true)
    expect(closeEnough(1000, 900)).toBe(true)
    expect(closeEnough(1000, 1100)).toBe(true)
  })

  it('refuses anything further', () => {
    expect(closeEnough(1000, 899)).toBe(false)
    expect(closeEnough(1000, 1101)).toBe(false)
  })

  it('refuses a size it does not have', () => {
    expect(closeEnough(0, 1000)).toBe(false)
    expect(closeEnough(1000, 0)).toBe(false)
  })

  it('is the tenth the module says it is', () => {
    expect(SIZE_TOLERANCE).toBe(0.1)
  })
})

/* ------------------------------------------------------------------ *
 * The verdict
 * ------------------------------------------------------------------ */

const BLONDE = '/Movies/Blonde (2022)'
const BACKUPS = `${BLONDE}/.earlierbuild-backups`
const NESTED = `${BACKUPS}/.videofilefixer-backups`
const SIX_GB = 6_194_359_350

/** The folder as it was actually found, film and four copies. */
const library = host({
  '/Movies': [dir('Blonde (2022)')],
  [BLONDE]: [dir('.earlierbuild-backups'), file('Blonde (2022-09-16).m4v', SIX_GB)],
  [BACKUPS]: [
    dir('.videofilefixer-backups'),
    file('Blonde (2022-09-16) (3).m4v', SIX_GB),
    file('Blonde (2022-09-16).m4v', 6_202_813_512)
  ],
  [NESTED]: [
    file('Blonde (2022-09-16) (2).m4v', 6_194_354_085),
    file('Blonde (2022-09-16).m4v', 6_192_442_179)
  ]
})

describe('a backup whose film is sitting beside it', () => {
  it('can go', async () => {
    const verdict = await canRemoveBackup(`${BACKUPS}/Blonde (2022-09-16).m4v`, library, guard())
    expect(verdict).toEqual({ removable: true, counterpart: `${BLONDE}/Blonde (2022-09-16).m4v` })
  })

  it('can go when it is a second backup of the same film', async () => {
    const verdict = await canRemoveBackup(`${BACKUPS}/Blonde (2022-09-16) (3).m4v`, library, guard())
    expect(verdict.removable).toBe(true)
  })

  it('can go when it is nested two backup folders deep', async () => {
    const verdict = await canRemoveBackup(`${NESTED}/Blonde (2022-09-16) (2).m4v`, library, guard())
    expect(verdict).toEqual({ removable: true, counterpart: `${BLONDE}/Blonde (2022-09-16).m4v` })
  })

  it('is read before it goes, not merely counted', async () => {
    const read: string[] = []
    await canRemoveBackup(
      `${BACKUPS}/Blonde (2022-09-16).m4v`,
      library,
      guard(async (path) => {
        read.push(path)
        return true
      })
    )
    expect(read).toEqual([`${BLONDE}/Blonde (2022-09-16).m4v`])
  })
})

describe('a backup whose film cannot be vouched for', () => {
  it('is kept when the film will not open', async () => {
    const verdict = await canRemoveBackup(
      `${BACKUPS}/Blonde (2022-09-16).m4v`,
      library,
      guard(async () => false)
    )
    expect(verdict.removable).toBe(false)
    expect(verdict).toMatchObject({ why: expect.stringContaining('could not be read') })
  })

  /*
   * The worst case, and the reason ffprobe is worth the time: a repair that
   * wrote the right number of bytes and produced something no player opens.
   * Every cheaper check passes it, and the backup is the only good copy.
   */
  it('is kept when the film is the right size and still unreadable', async () => {
    const verdict = await canRemoveBackup(
      `${BACKUPS}/Blonde (2022-09-16).m4v`,
      library,
      guard(async () => false)
    )
    expect(verdict.removable).toBe(false)
  })

  it('is kept when the film is gone from the library folder', async () => {
    const emptied = host({
      '/Movies': [dir('Blonde (2022)')],
      [BLONDE]: [dir('.videofilefixer-backups')],
      [`${BLONDE}/.videofilefixer-backups`]: [file('Blonde (2022-09-16).m4v', SIX_GB)]
    })
    const verdict = await canRemoveBackup(
      `${BLONDE}/.videofilefixer-backups/Blonde (2022-09-16).m4v`,
      emptied,
      guard()
    )
    expect(verdict.removable).toBe(false)
    expect(verdict).toMatchObject({ why: expect.stringContaining('may be the only copy') })
  })

  it('is kept when the film is a fraction of the size — a repair that stopped', async () => {
    const truncated = host({
      '/Movies': [dir('Blonde (2022)')],
      [BLONDE]: [dir('.videofilefixer-backups'), file('Blonde (2022-09-16).m4v', 48_000)],
      [`${BLONDE}/.videofilefixer-backups`]: [file('Blonde (2022-09-16).m4v', SIX_GB)]
    })
    const verdict = await canRemoveBackup(
      `${BLONDE}/.videofilefixer-backups/Blonde (2022-09-16).m4v`,
      truncated,
      guard()
    )
    expect(verdict.removable).toBe(false)
    expect(verdict).toMatchObject({ why: expect.stringContaining('smaller') })
  })

  /*
   * A re-encoded film is legitimately much smaller than its backup, and this
   * cannot tell that from a repair that stopped half way. Keeping it is the
   * safe answer and the reason says so, rather than leaving somebody to work
   * out why the number did not move.
   */
  it('is kept when the film was re-encoded, and says that is what it may be', async () => {
    const transcoded = host({
      '/Movies': [dir('Blonde (2022)')],
      [BLONDE]: [dir('.videofilefixer-backups'), file('Blonde (2022-09-16).m4v', SIX_GB / 2)],
      [`${BLONDE}/.videofilefixer-backups`]: [file('Blonde (2022-09-16).m4v', SIX_GB)]
    })
    const verdict = await canRemoveBackup(
      `${BLONDE}/.videofilefixer-backups/Blonde (2022-09-16).m4v`,
      transcoded,
      guard()
    )
    expect(verdict.removable).toBe(false)
    expect(verdict).toMatchObject({ why: expect.stringContaining('re-encoded') })
  })
})

/**
 * A season folder holds one backup folder for all of its episodes, and
 * episodes of one programme are within a tenth of each other constantly.
 * Matching on size alone would be a coin toss with the episode on it.
 */
describe('a backup in a folder full of other films', () => {
  const season = host({
    '/TV': [dir('Stick')],
    '/TV/Stick': [
      dir('.videofilefixer-backups'),
      file('Stick S2E4.m4v', 2_000_000_000),
      file('Stick S2E5.m4v', 2_010_000_000),
      file('Stick S2E6.m4v', 1_990_000_000)
    ],
    '/TV/Stick/.videofilefixer-backups': [
      file('Stick S2E5.mkv', 2_015_000_000),
      file('Episode renamed since.mkv', 2_005_000_000)
    ]
  })

  it('finds its own episode by name, not whichever is nearest in size', async () => {
    const verdict = await canRemoveBackup('/TV/Stick/.videofilefixer-backups/Stick S2E5.mkv', season, guard())
    expect(verdict).toEqual({ removable: true, counterpart: '/TV/Stick/Stick S2E5.m4v' })
  })

  it('refuses to guess when the name has moved on and several sizes fit', async () => {
    const verdict = await canRemoveBackup(
      '/TV/Stick/.videofilefixer-backups/Episode renamed since.mkv',
      season,
      guard()
    )
    expect(verdict.removable).toBe(false)
    expect(verdict).toMatchObject({ why: expect.stringContaining('more than one') })
  })
})

/**
 * The library folder itself can hold the film twice.
 *
 * The same loop that filled the backup folders left `Film (3)` beside `Film`
 * in eighteen folders of the library this was written against. Two files
 * answering to one name are copies of one film, not two different films, so
 * this is not the ambiguity the season-folder case refuses — and treating it
 * as one meant the backups in exactly those folders could never be cleared.
 */
describe('a backup whose film is in the library folder twice', () => {
  const twice = (plainBytes: number, counterBytes: number): RepairHost =>
    host({
      '/Movies': [dir('Blonde (2022)')],
      [BLONDE]: [
        dir('.videofilefixer-backups'),
        file('Blonde (2022-09-16).m4v', plainBytes),
        file('Blonde (2022-09-16) (3).m4v', counterBytes)
      ],
      [`${BLONDE}/.videofilefixer-backups`]: [file('Blonde (2022-09-16).m4v', SIX_GB)]
    })
  const backup = `${BLONDE}/.videofilefixer-backups/Blonde (2022-09-16).m4v`

  it('can go, and is vouched for by the plainly named copy', async () => {
    const verdict = await canRemoveBackup(backup, twice(SIX_GB, SIX_GB), guard())
    expect(verdict).toEqual({ removable: true, counterpart: `${BLONDE}/Blonde (2022-09-16).m4v` })
  })

  /*
   * Which copy is asked to vouch for the film matters. If the plainly named
   * one is a repair that stopped, the whole copy beside it is the one that
   * proves the film survived — and reading the stub instead would keep a
   * backup that was safe to remove.
   */
  it('is vouched for by the whole copy when the plain one is a stub', async () => {
    const verdict = await canRemoveBackup(backup, twice(48_000, SIX_GB), guard())
    expect(verdict).toEqual({ removable: true, counterpart: `${BLONDE}/Blonde (2022-09-16) (3).m4v` })
  })

  it('is kept when neither copy is the right size', async () => {
    const verdict = await canRemoveBackup(backup, twice(48_000, 51_000), guard())
    expect(verdict.removable).toBe(false)
    expect(verdict).toMatchObject({ why: expect.stringContaining('smaller') })
  })

  it('is kept when the copy vouching for it will not open', async () => {
    const verdict = await canRemoveBackup(backup, twice(SIX_GB, SIX_GB), guard(async () => false))
    expect(verdict.removable).toBe(false)
    expect(verdict).toMatchObject({ why: expect.stringContaining('could not be read') })
  })
})

describe('picking between copies of one film', () => {
  const machine = host({})

  it('knows the counter a second copy carries', () => {
    expect(hasCounter('Blonde (2022-09-16) (3).m4v', machine)).toBe(true)
    expect(hasCounter('Blonde (2022-09-16).m4v', machine)).toBe(false)
  })

  /* A year in the name is not a counter, and a film is not a copy of itself. */
  it('does not read a year as a counter', () => {
    expect(hasCounter('Blonde (2022).m4v', machine)).toBe(false)
  })

  it('takes the plainly named copy first', () => {
    const picked = preferredCopy([file('Blonde (3).m4v', 9), file('Blonde.m4v', 1)], machine)
    expect(picked?.name).toBe('Blonde.m4v')
  })

  it('takes the larger when the name does not decide it', () => {
    const picked = preferredCopy([file('Blonde (2).m4v', 1), file('Blonde (3).m4v', 9)], machine)
    expect(picked?.name).toBe('Blonde (3).m4v')
  })

  it('has no answer for nothing at all', () => {
    expect(preferredCopy([], machine)).toBeUndefined()
  })
})
