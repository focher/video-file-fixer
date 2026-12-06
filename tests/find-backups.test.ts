/**
 * Finding the backups a library is carrying.
 *
 * What "Remove all backups" clears, and what the figure beside it counts. It
 * walks the disk rather than reading the record, so it finds backups made by
 * builds that kept no record — which is most of the ones that matter here.
 *
 * Two things it had wrong, both found on a real library. `/Movies/Blonde
 * (2022)` held five copies of a six-gigabyte film: the film, a backup folder
 * written by an earlier build under a different name, two copies inside it,
 * and a *further* backup folder nested inside that one holding two more. The
 * listing matched one folder name exactly, so it saw none of them — and it
 * never looked below a backup folder, so even under the right name it would
 * have missed the nested pair. Thirty-one gigabytes, none of it listed, none
 * of it removable from inside the app.
 */

import { describe, expect, it } from 'vitest'
import { createBackupRegistry, findBackups } from '@shared/plex/backups-store.js'
import type { BackupGuard } from '@shared/plex/backup-guard.js'
import type { BackupRecord } from '@shared/backups.js'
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

/**
 * A host built from a map of folder to what is directly in it.
 *
 * `removed` records what was deleted, which is the only thing worth asserting
 * about a function whose whole job is deleting.
 */
function host(tree: Record<string, HostEntry[]>): RepairHost & { removed: string[] } {
  const removed: string[] = []
  const find = (path: string): HostEntry | undefined =>
    tree[POSIX.dirname(path)]?.find((entry) => entry.name === POSIX.basename(path))
  return {
    kind: 'local',
    label: 'this machine',
    paths: POSIX as RepairHost['paths'],
    removed,
    async stat(path: string) {
      if (tree[path]) return { isDirectory: true, sizeBytes: 0, modifiedMs: 0 }
      const entry = find(path)
      return entry ? { isDirectory: false, sizeBytes: entry.sizeBytes ?? 0, modifiedMs: 0 } : undefined
    },
    async list(path: string): Promise<HostEntry[]> {
      return tree[path] ?? []
    },
    async remove(path: string): Promise<void> {
      removed.push(path)
      const folder = POSIX.dirname(path)
      const entries = tree[folder]
      if (entries) tree[folder] = entries.filter((entry) => entry.name !== POSIX.basename(path))
    },
    async removeEmptyDirectory(path: string): Promise<void> {
      if ((tree[path] ?? []).length === 0) delete tree[path]
    }
  } as unknown as RepairHost & { removed: string[] }
}

const dir = (name: string): HostEntry => ({ name, isDirectory: true }) as HostEntry
const file = (name: string, sizeBytes: number): HostEntry =>
  ({ name, isDirectory: false, sizeBytes }) as HostEntry

/** `/Movies/Blonde (2022)` as it was actually found on disk. */
const BLONDE = '/Movies/Blonde (2022)'
const OLD = `${BLONDE}/.earlierbuild-backups`
const NESTED = `${OLD}/.videofilefixer-backups`

const library = host({
  '/Movies': [dir('Blonde (2022)')],
  [BLONDE]: [dir('.earlierbuild-backups'), file('Blonde (2022-09-16).m4v', 6_194_359_350)],
  [OLD]: [
    dir('.videofilefixer-backups'),
    file('Blonde (2022-09-16) (3).m4v', 6_194_359_350),
    file('Blonde (2022-09-16).m4v', 6_202_813_512)
  ],
  [NESTED]: [
    file('Blonde (2022-09-16) (2).m4v', 6_194_354_085),
    file('Blonde (2022-09-16).m4v', 6_192_442_179)
  ]
})

describe('listing the backups under a library', () => {
  it('finds a backup folder an earlier build named', async () => {
    const { files } = await findBackups(['/Movies'], library)
    expect(files).toContain(`${OLD}/Blonde (2022-09-16).m4v`)
    expect(files).toContain(`${OLD}/Blonde (2022-09-16) (3).m4v`)
  })

  it('goes on down into a backup folder nested inside one', async () => {
    const { files } = await findBackups(['/Movies'], library)
    expect(files).toContain(`${NESTED}/Blonde (2022-09-16).m4v`)
    expect(files).toContain(`${NESTED}/Blonde (2022-09-16) (2).m4v`)
  })

  it('leaves the film itself alone', async () => {
    const { files } = await findBackups(['/Movies'], library)
    expect(files).not.toContain(`${BLONDE}/Blonde (2022-09-16).m4v`)
    expect(files).toHaveLength(4)
  })

  it('counts what clearing them would actually give back', async () => {
    const { bytes } = await findBackups(['/Movies'], library)
    // The four copies, which is everything but the film.
    expect(bytes).toBe(6_194_359_350 + 6_202_813_512 + 6_194_354_085 + 6_192_442_179)
  })

  it('does not wander into an ordinary hidden folder', async () => {
    const withJunk = host({
      '/Movies': [dir('Film')],
      '/Movies/Film': [dir('.AppleDouble'), dir('.videofilefixer-backups'), file('Film.mkv', 10)],
      '/Movies/Film/.AppleDouble': [file('Film.mkv', 1)],
      '/Movies/Film/.videofilefixer-backups': [file('Film.mkv', 9)]
    })
    const { files } = await findBackups(['/Movies'], withJunk)
    expect(files).toEqual(['/Movies/Film/.videofilefixer-backups/Film.mkv'])
  })
})

/**
 * Removing them, which is where the guard actually earns its place.
 *
 * `findBackups` lists; `removeAll` deletes. Between the two sits the question
 * of whether the film each backup was taken from is still in the library and
 * readable — and every backup that cannot answer it is kept, counted and
 * explained rather than quietly skipped.
 */
const noStore = (): { load: () => Promise<BackupRecord[]>; save: () => Promise<void> } => ({
  load: async () => [],
  save: async () => undefined
})

const guard = (validate: BackupGuard['validate'] = async () => true): BackupGuard => ({
  extensions: ['mkv', 'm4v', 'mp4'],
  validate
})

/** The Blonde folder again, rebuilt per test because removing mutates it. */
function blonde(): RepairHost & { removed: string[] } {
  return host({
    '/Movies': [dir('Blonde (2022)')],
    [BLONDE]: [dir('.earlierbuild-backups'), file('Blonde (2022-09-16).m4v', 6_194_359_350)],
    [OLD]: [
      dir('.videofilefixer-backups'),
      file('Blonde (2022-09-16) (3).m4v', 6_194_359_350),
      file('Blonde (2022-09-16).m4v', 6_202_813_512)
    ],
    [NESTED]: [
      file('Blonde (2022-09-16) (2).m4v', 6_194_354_085),
      file('Blonde (2022-09-16).m4v', 6_192_442_179)
    ]
  })
}

describe('removing every backup under a library', () => {
  it('removes all four copies once the film has been read back', async () => {
    const machine = blonde()
    const result = await createBackupRegistry(noStore()).removeAll(['/Movies'], machine, guard())

    expect(result.removed).toBe(4)
    expect(result.kept).toBe(0)
    expect(machine.removed).toHaveLength(4)
    // The film itself is not a backup and was never a candidate.
    expect(machine.removed).not.toContain(`${BLONDE}/Blonde (2022-09-16).m4v`)
  })

  it('says how much it actually gave back', async () => {
    const result = await createBackupRegistry(noStore()).removeAll(['/Movies'], blonde(), guard())
    expect(result.bytes).toBe(6_194_359_350 + 6_202_813_512 + 6_194_354_085 + 6_192_442_179)
  })

  /*
   * The point of the whole exercise. The film is there and the right size, so
   * every cheaper check passes — and it does not open. Four backups of a film
   * nobody can play are the only copies left, and all four stay.
   */
  it('removes nothing at all when the film will not open', async () => {
    const machine = blonde()
    const result = await createBackupRegistry(noStore()).removeAll(
      ['/Movies'],
      machine,
      guard(async () => false)
    )

    expect(result.removed).toBe(0)
    expect(result.bytes).toBe(0)
    expect(result.kept).toBe(4)
    expect(machine.removed).toEqual([])
  })

  it('says why it kept them, one line each', async () => {
    const result = await createBackupRegistry(noStore()).removeAll(
      ['/Movies'],
      blonde(),
      guard(async () => false)
    )
    expect(result.reasons).toHaveLength(4)
    for (const reason of result.reasons ?? []) expect(reason).toContain('could not be read')
  })

  it('judges each backup on its own film, not the folder’s', async () => {
    // Two films in one folder: one readable, one not. One backup each.
    const machine = host({
      '/Movies': [dir('Pair')],
      '/Movies/Pair': [
        dir('.videofilefixer-backups'),
        file('Good.m4v', 1000),
        file('Bad.m4v', 1000)
      ],
      '/Movies/Pair/.videofilefixer-backups': [file('Good.mkv', 1000), file('Bad.mkv', 1000)]
    })
    const result = await createBackupRegistry(noStore()).removeAll(
      ['/Movies'],
      machine,
      guard(async (path) => path.endsWith('Good.m4v'))
    )

    expect(result.removed).toBe(1)
    expect(result.kept).toBe(1)
    expect(machine.removed).toEqual(['/Movies/Pair/.videofilefixer-backups/Good.mkv'])
  })
})
