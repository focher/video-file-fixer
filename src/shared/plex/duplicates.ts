/**
 * Second copies of one film left sitting in a library folder.
 *
 * A backup is a copy the app meant to keep. This is the other kind: a copy
 * nothing meant to keep, sitting in the library folder beside the film it is a
 * copy of, under the name the film already had with a counter stuck on the
 * end. `Film (3).m4v` next to `Film.m4v`.
 *
 * They come from the same loop that filled the backup folders. A repair run on
 * a file that was really a backup wrote its result back where it found it, and
 * the name was taken, so the result got a counter; some of those results were
 * written into the library folder rather than the backup folder, and there
 * they stayed. Plex shows them as a second version of the film, nothing ever
 * cleans them up, and each one is the full size of the film. On the library
 * this was written against there were eighteen of them holding 155 GB.
 *
 * Removing one destroys a whole copy of a film, so it is held to the same
 * standard as removing a backup, and for the same reason: the copy that stays
 * has to be worth more than the one that goes.
 *
 *   1. The copies have to answer to the same name. Size alone is never enough
 *      — a season folder is full of episodes within a few per cent of each
 *      other — so two files are copies of one film only when the name says so.
 *   2. The one that stays is read back by ffprobe before any of the others
 *      goes. If it will not open, every copy stays: one of the others may be
 *      the only one that plays.
 *   3. An extra only goes when it is within ten per cent of the one that
 *      stays. Two copies that differ by more than that are not the same thing
 *      — one has been re-encoded, or one is a repair that stopped — and which
 *      of them anybody wants is not a question this can answer, so both stay
 *      and the reason is reported.
 *
 * Backup folders are left alone here. They are the other button's business and
 * are judged by `backup-guard`.
 */

import type { HostEntry, RepairHost } from '../host.js'
import { closeEnough, comparableStem, preferredCopy, SIZE_TOLERANCE, type BackupGuard } from './backup-guard.js'
import { isBackupFolderName } from './output.js'

export interface DuplicateCopy {
  path: string
  name: string
  bytes: number
}

/** One film, and the copies of it found in a single library folder. */
export interface DuplicateGroup {
  folder: string
  /** The copy the library keeps: plainly named first, largest after that. */
  keep: DuplicateCopy
  /** The copies that say nothing the one being kept does not. */
  extra: DuplicateCopy[]
}

export interface DuplicateSummary {
  groups: DuplicateGroup[]
  /** How many extra copies there are in all — what removal would delete. */
  count: number
  /** What those extras take. The copy being kept is not counted. */
  bytes: number
}

export interface DuplicateRemoval {
  removed: number
  bytes: number
  /** Copies left alone because the pair could not be vouched for. */
  kept: number
  /** One line per copy kept, saying why. */
  reasons: string[]
  /**
   * Exactly which files went.
   *
   * These were library files a moment ago, so they are rows in the library
   * list and records in its store. Saying which ones went is what lets those
   * be dropped instead of left pointing at nothing — a row for a file that no
   * longer exists is offered for repair like any other and fails at the first
   * read.
   */
  paths: string[]
}

/**
 * Every set of same-named copies under these roots.
 *
 * Nothing is read and nothing is removed: this is what a summary is built
 * from, and what somebody is shown before being asked.
 */
export async function findDuplicates(
  roots: string[],
  host: RepairHost,
  extensions: readonly string[],
  maxDepth = 8
): Promise<DuplicateSummary> {
  const wanted = new Set(extensions.map((extension) => extension.toLowerCase().replace(/^\./, '')))
  const groups: DuplicateGroup[] = []

  const inspect = (folder: string, entries: HostEntry[]): void => {
    const films = entries.filter(
      (entry) => !entry.isDirectory && wanted.has(host.paths.extname(entry.name).slice(1).toLowerCase())
    )
    const byStem = new Map<string, HostEntry[]>()
    for (const film of films) {
      const stem = comparableStem(film.name, host)
      const already = byStem.get(stem)
      if (already) already.push(film)
      else byStem.set(stem, [film])
    }
    for (const copies of byStem.values()) {
      if (copies.length < 2) continue
      const keep = preferredCopy(copies, host)
      if (!keep) continue
      const copyOf = (entry: HostEntry): DuplicateCopy => ({
        path: host.paths.join(folder, entry.name),
        name: entry.name,
        bytes: entry.sizeBytes ?? 0
      })
      groups.push({
        folder,
        keep: copyOf(keep),
        extra: copies.filter((entry) => entry !== keep).map(copyOf)
      })
    }
  }

  const visit = async (folder: string, depth: number): Promise<void> => {
    if (depth > maxDepth) return
    const entries = await host.list(folder).catch(() => [])
    inspect(folder, entries)
    for (const entry of entries) {
      // Hidden folders are somebody else's business, and a backup folder is
      // full of copies by design — judging those is `backup-guard`'s job.
      if (!entry.isDirectory || entry.name.startsWith('.') || isBackupFolderName(entry.name)) continue
      await visit(host.paths.join(folder, entry.name), depth + 1)
    }
  }

  for (const root of roots) {
    const info = await host.stat(root)
    if (info?.isDirectory) await visit(root, 0)
  }

  return {
    groups,
    count: groups.reduce((total, group) => total + group.extra.length, 0),
    bytes: groups.reduce(
      (total, group) => total + group.extra.reduce((sum, copy) => sum + copy.bytes, 0),
      0
    )
  }
}

/**
 * Remove the extra copies, once the one being kept has been read back.
 *
 * The keeper is probed once per group rather than once per copy: it is the
 * same file either way, and ffprobe on a film across a share is not free.
 */
export async function removeDuplicates(
  roots: string[],
  host: RepairHost,
  guard: BackupGuard
): Promise<DuplicateRemoval> {
  const { groups } = await findDuplicates(roots, host, guard.extensions)
  const reasons: string[] = []
  const paths: string[] = []
  let removed = 0
  let bytes = 0
  let kept = 0

  for (const group of groups) {
    const readable = await guard.validate(group.keep.path).catch(() => false)
    if (!readable) {
      kept += group.extra.length
      for (const copy of group.extra) {
        reasons.push(
          `${copy.path}: ${group.keep.name} could not be read, and this copy may be the one that plays`
        )
      }
      continue
    }
    for (const copy of group.extra) {
      if (!closeEnough(copy.bytes, group.keep.bytes)) {
        kept++
        reasons.push(
          `${copy.path}: ${group.keep.name} differs from it by more than ${Math.round(SIZE_TOLERANCE * 100)}%, ` +
            'so one of the two has been re-encoded or left half written and they are not the same copy'
        )
        continue
      }
      try {
        await host.remove(copy.path)
        removed++
        bytes += copy.bytes
        paths.push(copy.path)
      } catch (error) {
        kept++
        reasons.push(`${copy.path}: could not be removed (${error instanceof Error ? error.message : String(error)})`)
      }
    }
  }

  return { removed, bytes, kept, reasons, paths }
}
