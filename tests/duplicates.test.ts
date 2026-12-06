/**
 * The second copy of a film sitting in the library folder itself.
 *
 * Not a backup — nothing put this one anywhere deliberately. It is the film's
 * own name with a counter on the end, in the film's own folder, and Plex shows
 * it as a second version. The library this was written against had eighteen of
 * them holding 155 GB, every one named `(3)`.
 *
 * What is being deleted here is a whole copy of a film out of the library
 * proper, so most of these say what happens when the two copies cannot be told
 * apart — because that is when keeping both is the only honest answer.
 */

import { describe, expect, it } from 'vitest'
import { findDuplicates, removeDuplicates } from '@shared/plex/duplicates.js'
import type { BackupGuard } from '@shared/plex/backup-guard.js'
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

/** A host over a folder → contents map, which records what it removes. */
function host(tree: Record<string, HostEntry[]>): RepairHost & { removed: string[] } {
  const removed: string[] = []
  return {
    kind: 'local',
    label: 'this machine',
    removed,
    paths: POSIX as RepairHost['paths'],
    async stat(path: string) {
      if (tree[path]) return { isDirectory: true, sizeBytes: 0, modifiedMs: 0 }
      const entry = tree[POSIX.dirname(path)]?.find((candidate) => candidate.name === POSIX.basename(path))
      return entry ? { isDirectory: false, sizeBytes: entry.sizeBytes ?? 0, modifiedMs: 0 } : undefined
    },
    async list(path: string): Promise<HostEntry[]> {
      return tree[path] ?? []
    },
    async remove(path: string): Promise<void> {
      removed.push(path)
      const folder = POSIX.dirname(path)
      tree[folder] = (tree[folder] ?? []).filter((entry) => entry.name !== POSIX.basename(path))
    }
  } as unknown as RepairHost & { removed: string[] }
}

const EXTENSIONS = ['mkv', 'm4v', 'mp4']
const guard = (validate: BackupGuard['validate'] = async () => true): BackupGuard => ({
  extensions: EXTENSIONS,
  validate
})

const SIX_GB = 6_030_000_000

/** A folder as it was actually found: the film, and a `(3)` beside it. */
const doubled = (): RepairHost & { removed: string[] } =>
  host({
    '/Movies': [dir('Dear Comrades! (2020)')],
    '/Movies/Dear Comrades! (2020)': [
      file('Dear Comrades! (2020-09-14).m4v', SIX_GB),
      file('Dear Comrades! (2020-09-14) (3).m4v', SIX_GB)
    ]
  })

/* ------------------------------------------------------------------ *
 * Finding them
 * ------------------------------------------------------------------ */

describe('finding a film that is in its folder twice', () => {
  it('reports the copy to keep and the copy that is spare', async () => {
    const found = await findDuplicates(['/Movies'], doubled(), EXTENSIONS)
    expect(found.count).toBe(1)
    expect(found.bytes).toBe(SIX_GB)
    expect(found.groups).toHaveLength(1)
    expect(found.groups[0]?.keep.name).toBe('Dear Comrades! (2020-09-14).m4v')
    expect(found.groups[0]?.extra.map((copy) => copy.name)).toEqual([
      'Dear Comrades! (2020-09-14) (3).m4v'
    ])
  })

  it('counts only the spare copies, never the one being kept', async () => {
    const found = await findDuplicates(['/Movies'], doubled(), EXTENSIONS)
    expect(found.bytes).toBe(SIX_GB)
  })

  /*
   * A remux that went wrong leaves the film under two extensions rather than
   * two counters. Same film, same name, same waste.
   */
  it('counts a second copy under another extension', async () => {
    const remuxed = host({
      '/Movies': [dir('Roma (2018)')],
      '/Movies/Roma (2018)': [file('Roma.mkv', 2_330_000_000), file('Roma.m4v', 2_330_000_000)]
    })
    const found = await findDuplicates(['/Movies'], remuxed, EXTENSIONS)
    expect(found.count).toBe(1)
  })

  it('has nothing to say about a folder holding one film', async () => {
    const single = host({
      '/Movies': [dir('Roma (2018)')],
      '/Movies/Roma (2018)': [file('Roma (2018-08-25).m4v', 2_330_000_000)]
    })
    expect((await findDuplicates(['/Movies'], single, EXTENSIONS)).count).toBe(0)
  })

  /*
   * A season folder is full of files that differ only in the episode number.
   * Those are not copies of one thing, and nothing here should think they are.
   */
  it('does not mistake the episodes of a programme for copies', async () => {
    const season = host({
      '/TV': [dir('Barry')],
      '/TV/Barry': [
        file('Barry S1E1 - Chapter One.m4v', 1_690_000_000),
        file('Barry S1E2 - Chapter Two.m4v', 1_700_000_000),
        file('Barry S1E3 - Chapter Three.m4v', 1_680_000_000)
      ]
    })
    expect((await findDuplicates(['/TV'], season, EXTENSIONS)).count).toBe(0)
  })

  /*
   * A backup folder holds copies of the film on purpose, and the loop left
   * several of them in there under counters of their own. Counting those here
   * would offer the same files to two different buttons, each judging them by
   * a different rule — and the rule that understands a backup is the one in
   * `backup-guard`, which checks the film in the library folder above.
   */
  it('leaves the copies inside a backup folder to the part that understands them', async () => {
    const withBackups = host({
      '/Movies': [dir('Roma (2018)')],
      '/Movies/Roma (2018)': [dir('.videofilefixer-backups'), file('Roma (2018-08-25).m4v', 2_330_000_000)],
      '/Movies/Roma (2018)/.videofilefixer-backups': [
        file('Roma (2018-08-25).m4v', 2_330_000_000),
        file('Roma (2018-08-25) (2).m4v', 2_330_000_000)
      ]
    })
    expect((await findDuplicates(['/Movies'], withBackups, EXTENSIONS)).count).toBe(0)
  })

  it('ignores files that are not films', async () => {
    const mixed = host({
      '/Movies': [dir('Roma (2018)')],
      '/Movies/Roma (2018)': [
        file('Roma (2018-08-25).m4v', 2_330_000_000),
        file('Roma (2018-08-25).srt', 40_000),
        file('Roma (2018-08-25) (3).srt', 40_000)
      ]
    })
    expect((await findDuplicates(['/Movies'], mixed, EXTENSIONS)).count).toBe(0)
  })
})

describe('which copy a library keeps', () => {
  it('keeps the plainly named one, counter or not', async () => {
    const found = await findDuplicates(['/Movies'], doubled(), EXTENSIONS)
    expect(found.groups[0]?.keep.name).toBe('Dear Comrades! (2020-09-14).m4v')
  })

  /*
   * Where the name does not decide it, size does — and the larger one, because
   * a copy a repair left half written is the smaller every time.
   */
  it('keeps the larger when both carry a counter', async () => {
    const both = host({
      '/Movies': [dir('Roma (2018)')],
      '/Movies/Roma (2018)': [file('Roma (2).m4v', 2_000_000_000), file('Roma (3).m4v', 2_330_000_000)]
    })
    const found = await findDuplicates(['/Movies'], both, EXTENSIONS)
    expect(found.groups[0]?.keep.name).toBe('Roma (3).m4v')
  })

  /*
   * The plain name wins even when it is the smaller file — but only as far as
   * naming it the keeper. Being much smaller is exactly what stops the other
   * copy being removed, which the removal tests below hold to.
   */
  it('prefers the plain name over the larger counter copy', async () => {
    const uneven = host({
      '/Movies': [dir('Father Figures (2017)')],
      '/Movies/Father Figures (2017)': [
        file('Father Figures (2017-12-21).m4v', 1_050_000_000),
        file('Father Figures (2017-12-21) (3).m4v', 1_940_000_000)
      ]
    })
    const found = await findDuplicates(['/Movies'], uneven, EXTENSIONS)
    expect(found.groups[0]?.keep.name).toBe('Father Figures (2017-12-21).m4v')
  })
})

/* ------------------------------------------------------------------ *
 * Removing them
 * ------------------------------------------------------------------ */

describe('removing the spare copy', () => {
  it('removes it once the copy being kept has been read back', async () => {
    const machine = doubled()
    const result = await removeDuplicates(['/Movies'], machine, guard())
    expect(result).toMatchObject({ removed: 1, bytes: SIX_GB, kept: 0 })
    expect(machine.removed).toEqual(['/Movies/Dear Comrades! (2020)/Dear Comrades! (2020-09-14) (3).m4v'])
  })

  it('never removes the copy it is keeping', async () => {
    const machine = doubled()
    await removeDuplicates(['/Movies'], machine, guard())
    expect(machine.removed).not.toContain('/Movies/Dear Comrades! (2020)/Dear Comrades! (2020-09-14).m4v')
  })

  it('reads the copy being kept, not the one going', async () => {
    const machine = doubled()
    const read: string[] = []
    await removeDuplicates(
      ['/Movies'],
      machine,
      guard(async (path) => {
        read.push(path)
        return true
      })
    )
    expect(read).toEqual(['/Movies/Dear Comrades! (2020)/Dear Comrades! (2020-09-14).m4v'])
  })

  /*
   * The whole point of keeping two copies around this long: if the one being
   * kept will not open, the spare may be the only one that plays.
   */
  it('keeps both when the copy it would have kept will not open', async () => {
    const machine = doubled()
    const result = await removeDuplicates(['/Movies'], machine, guard(async () => false))
    expect(result).toMatchObject({ removed: 0, kept: 1 })
    expect(machine.removed).toEqual([])
    expect(result.reasons[0]).toContain('could not be read')
  })

  /*
   * Hobbs & Shaw in the real library: 10.78 GB beside 5.88 GB under one name.
   * One of them has been re-encoded, and which one anybody wants is not a
   * question a size can answer.
   */
  it('keeps both when they differ by more than a tenth, and says why', async () => {
    const uneven = host({
      '/Movies': [dir('Hobbs & Shaw (2019)')],
      '/Movies/Hobbs & Shaw (2019)': [
        file('Hobbs & Shaw (2019-08-01).m4v', 10_780_000_000),
        file('Hobbs & Shaw (2019-08-01) (3).m4v', 5_880_000_000)
      ]
    })
    const result = await removeDuplicates(['/Movies'], uneven, guard())
    expect(result).toMatchObject({ removed: 0, bytes: 0, kept: 1 })
    expect(uneven.removed).toEqual([])
    expect(result.reasons[0]).toContain('re-encoded')
  })

  it('removes the one that matches and keeps the one that does not', async () => {
    const three = host({
      '/Movies': [dir('Roma (2018)')],
      '/Movies/Roma (2018)': [
        file('Roma.m4v', 2_330_000_000),
        file('Roma (2).m4v', 2_330_000_000),
        file('Roma (3).m4v', 900_000_000)
      ]
    })
    const result = await removeDuplicates(['/Movies'], three, guard())
    expect(result).toMatchObject({ removed: 1, kept: 1 })
    expect(three.removed).toEqual(['/Movies/Roma (2018)/Roma (2).m4v'])
  })

  it('counts a copy it could not delete as kept, with the reason', async () => {
    const machine = doubled()
    const readOnly = {
      ...machine,
      remove: async (): Promise<void> => {
        throw new Error('Operation not permitted')
      }
    } as unknown as RepairHost
    const result = await removeDuplicates(['/Movies'], readOnly, guard())
    expect(result).toMatchObject({ removed: 0, bytes: 0, kept: 1 })
    expect(result.reasons[0]).toContain('Operation not permitted')
  })

  /*
   * The caller needs to know which files went: they were library rows a
   * moment ago, and a row pointing at a file that is no longer there is
   * offered for repair like any other.
   */
  it('says exactly which files went', async () => {
    const machine = doubled()
    const result = await removeDuplicates(['/Movies'], machine, guard())
    expect(result.paths).toEqual(['/Movies/Dear Comrades! (2020)/Dear Comrades! (2020-09-14) (3).m4v'])
  })

  it('names no path for a copy it kept', async () => {
    const machine = doubled()
    const result = await removeDuplicates(['/Movies'], machine, guard(async () => false))
    expect(result.paths).toEqual([])
  })

  it('has nothing to do when no film is doubled up', async () => {
    const single = host({
      '/Movies': [dir('Roma (2018)')],
      '/Movies/Roma (2018)': [file('Roma (2018-08-25).m4v', 2_330_000_000)]
    })
    const result = await removeDuplicates(['/Movies'], single, guard())
    expect(result).toEqual({ removed: 0, bytes: 0, kept: 0, reasons: [], paths: [] })
    expect(single.removed).toEqual([])
  })
})
