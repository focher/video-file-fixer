/**
 * The record of repair backups, and removing them once they expire.
 *
 * Every backup a repair makes is recorded with when it was made, because a
 * moved file keeps the dates it has had for years and cannot say. `prune`
 * removes the ones older than the retention setting, and `removeAll` clears
 * out every backup folder under the library — including ones made before this
 * record existed.
 *
 * Where the list is kept is the shell's business: it hands in something that
 * can load and save, and gets back a registry that knows nothing about
 * filesystems or application directories.
 */

import { expiredBackups, type BackupRecord } from '../backups.js'
import type { RepairHost } from '../host.js'
import { canRemoveBackup, type BackupGuard } from './backup-guard.js'
import { isBackupFolderName } from './output.js'

/** Where the list of backups is kept, which differs per shell. */
export interface BackupStore {
  load: () => Promise<BackupRecord[]>
  save: (records: BackupRecord[]) => Promise<void>
}

export interface PruneResult {
  removed: number
  bytes: number
  /** Backups left alone because the film they came from could not be vouched for. */
  kept?: number
  /** One line per backup kept, saying why. Reported rather than counted away. */
  reasons?: string[]
}

export interface BackupSummary {
  files: string[]
  bytes: number
}

export interface BackupRegistry {
  record: (entry: BackupRecord) => Promise<void>
  /**
   * `guard` is not optional on either of these, deliberately.
   *
   * Both of them delete the only other copy of a film. An argument that can be
   * left out is one that will be, and the shape of the mistake — backups
   * removed without the film being checked for — is exactly the one this is
   * here to make impossible.
   */
  prune: (host: RepairHost, retentionDays: number, guard: BackupGuard, now?: number) => Promise<PruneResult>
  removeAll: (roots: string[], host: RepairHost, guard: BackupGuard) => Promise<PruneResult>
}

/** Remove a backup file, then its folder if that leaves it empty. */
async function removeBackupFile(path: string, host: RepairHost): Promise<void> {
  await host.remove(path)
  const folder = host.paths.dirname(path)
  if (!isBackupFolderName(host.paths.basename(folder))) return
  // Finder leaves a .DS_Store in any folder it has shown; it is not a reason
  // to keep an otherwise empty backup folder.
  const left = await host.list(folder).catch(() => undefined)
  if (left && left.length === 1 && left[0]?.name === '.DS_Store') {
    await host.remove(host.paths.join(folder, '.DS_Store')).catch(() => undefined)
  }
  // Fails, harmlessly, when anything else is still in the folder.
  await host.removeEmptyDirectory(folder).catch(() => undefined)
}

/**
 * Every file in a backup folder under these roots. Folders are walked through
 * the host, so this finds backups the record does not know about too.
 *
 * Backup folders are recognised by shape rather than by the one name this
 * build writes, so the ones an earlier build left are listed as well — they
 * are the same thing and take the same room. A backup folder is collected
 * *through*, not merely from: a repair that was wrongly run on a backup left
 * another backup folder nested inside the first, and those copies are the
 * largest part of the waste when it happened.
 */
export async function findBackups(roots: string[], host: RepairHost, maxDepth = 8): Promise<BackupSummary> {
  const files: string[] = []
  let bytes = 0

  /** Every file at or below a backup folder, however deeply they nest. */
  const collect = async (directory: string, depth: number): Promise<void> => {
    if (depth > maxDepth) return
    for (const entry of await host.list(directory).catch(() => [])) {
      const full = host.paths.join(directory, entry.name)
      if (entry.isDirectory) {
        await collect(full, depth + 1)
      } else {
        files.push(full)
        bytes += entry.sizeBytes ?? 0
      }
    }
  }

  const visit = async (directory: string, depth: number): Promise<void> => {
    if (depth > maxDepth) return
    const entries = await host.list(directory).catch(() => [])
    for (const entry of entries) {
      const full = host.paths.join(directory, entry.name)
      if (!entry.isDirectory) continue
      if (isBackupFolderName(entry.name)) {
        await collect(full, depth + 1)
      } else if (!entry.name.startsWith('.')) {
        await visit(full, depth + 1)
      }
    }
  }
  for (const root of roots) {
    // A root that is itself a file has no folders to look in.
    const info = await host.stat(root)
    if (info?.isDirectory) await visit(root, 0)
  }
  return { files, bytes }
}

/**
 * The operations that read and write the record.
 *
 * They go one at a time: two repairs finishing together must not each write
 * back a list missing the other's backup.
 */
export function createBackupRegistry(store: BackupStore): BackupRegistry {
  let queue: Promise<unknown> = Promise.resolve()
  const serially = <T>(task: () => Promise<T>): Promise<T> => {
    const next = queue.then(task, task)
    queue = next.catch(() => undefined)
    return next
  }

  const record = (entry: BackupRecord): Promise<void> =>
    serially(async () => {
      const records = (await store.load()).filter((existing) => existing.path !== entry.path)
      records.push(entry)
      await store.save(records)
    })

  const prune = (
    host: RepairHost,
    retentionDays: number,
    guard: BackupGuard,
    now = Date.now()
  ): Promise<PruneResult> =>
    serially(async () => {
      const records = await store.load()
      const expired = new Set(expiredBackups(records, now, retentionDays, host.label))
      const kept: BackupRecord[] = []
      const reasons: string[] = []
      let removed = 0
      let bytes = 0
      let spared = 0
      for (const entry of records) {
        if (entry.host !== host.label) {
          kept.push(entry)
          continue
        }
        const info = await host.stat(entry.path)
        if (!info) {
          // Gone from a folder that is still there: removed by hand, so forget
          // it. If the folder is missing too, the drive is probably just not
          // mounted, and the record has to wait for it to come back.
          const folder = host.paths.dirname(host.paths.dirname(entry.path))
          if (!(await host.stat(folder))) kept.push(entry)
          continue
        }
        if (!expired.has(entry)) {
          kept.push(entry)
          continue
        }
        /*
         * Expired is not the same as safe to remove.
         *
         * The retention period says how long somebody might want to undo a
         * repair; it says nothing about whether the repair worked. A film that
         * came out of a repair unreadable is still unreadable a week later, and
         * that week is exactly when its backup gets quietly deleted. The record
         * is kept so the backup can be reconsidered rather than examined again
         * every single launch from scratch.
         */
        const verdict = await canRemoveBackup(entry.path, host, guard)
        if (!verdict.removable) {
          kept.push(entry)
          spared++
          reasons.push(`${entry.path}: ${verdict.why}`)
          continue
        }
        try {
          await removeBackupFile(entry.path, host)
          removed++
          // A clone shares its data with the file, so removing it frees nothing.
          if (!entry.clone) bytes += info.sizeBytes
        } catch (error) {
          console.warn(`Could not remove the backup ${entry.path}`, error)
          kept.push(entry)
        }
      }
      if (kept.length !== records.length) await store.save(kept)
      return { removed, bytes, kept: spared, reasons }
    })

  const removeAll = (roots: string[], host: RepairHost, guard: BackupGuard): Promise<PruneResult> =>
    serially(async () => {
      const { files } = await findBackups(roots, host)
      const reasons: string[] = []
      const gone = new Set<string>()
      let removed = 0
      let spared = 0
      let bytes = 0
      for (const file of files) {
        // Asked per file, not per folder: one folder can hold the backups of
        // several films, and they are not all vouched for by the same answer.
        const verdict = await canRemoveBackup(file, host, guard)
        if (!verdict.removable) {
          spared++
          reasons.push(`${file}: ${verdict.why}`)
          continue
        }
        // Read before removing, so the figure reported is what actually went.
        const size = (await host.stat(file).catch(() => undefined))?.sizeBytes ?? 0
        try {
          await removeBackupFile(file, host)
          removed++
          bytes += size
          gone.add(file)
        } catch (error) {
          console.warn(`Could not remove the backup ${file}`, error)
        }
      }
      const records = await store.load()
      const kept = records.filter((entry) => !(entry.host === host.label && gone.has(entry.path)))
      if (kept.length !== records.length) await store.save(kept)
      return { removed, bytes, kept: spared, reasons }
    })

  return { record, prune, removeAll }
}
