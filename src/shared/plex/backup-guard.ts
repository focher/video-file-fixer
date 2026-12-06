/**
 * Proving the film is still there before throwing its backup away.
 *
 * A backup is the only other copy of the film. Removing one is not undoable,
 * and the reason to keep it at all is that a repair might have gone wrong — so
 * "the retention period is up" is not on its own a reason to destroy the
 * evidence. What makes a backup safe to remove is that the file it was taken
 * from is sitting in the library, whole and readable. That is what this asks,
 * and nothing is removed until it answers yes.
 *
 * Three questions, in order, and all three have to pass:
 *
 *   1. **Is there a counterpart?** A media file in the library folder that is
 *      this backup's film. Found by name first, because a repair keeps the
 *      name and changes at most the extension; by size only when the name has
 *      moved on, and then only when exactly one file is close enough for the
 *      answer not to be a guess. The library folder may hold several copies of
 *      the one film — the loop that filled the backup folders left `Film (3)`
 *      beside `Film` as well — and copies of one film are not an ambiguity
 *      about which film it is, so one of them is picked to stand for it.
 *   2. **Is it the right size?** Within ten per cent of the backup. A repair
 *      that was interrupted, or wrote a header and stopped, leaves something
 *      far smaller — and that is the case this is really for.
 *   3. **Does it read?** Handed to ffprobe. A file of the right length that
 *      cannot be opened is the worst outcome of all, because every cheaper
 *      check passes it.
 *
 * Anything short of a clear yes keeps the backup. A backup kept by mistake
 * costs disk; a backup removed by mistake costs the film.
 *
 * The ten per cent is deliberately narrow, and it has a consequence worth
 * knowing: a real re-encode makes a much smaller file, so the backup of a
 * transcoded film is outside the band and is kept. That is the safe way round
 * — it errs towards keeping — but it means a library repaired by re-encoding
 * will not be cleared out by this, and the reason is reported rather than left
 * for somebody to deduce from a number that did not move.
 */

import type { HostEntry, RepairHost } from '../host.js'
import { isBackupFolderName } from './output.js'

/** How far the film may be from its backup in size and still be it. */
export const SIZE_TOLERANCE = 0.1

/** What a backup is checked against, and how the file is read. */
export interface BackupGuard {
  /** Extensions that count as a film, without the dot. */
  extensions: readonly string[]
  /**
   * Whether this file opens and holds video.
   *
   * Separate from the host so the caller supplies ffprobe, and so a test can
   * answer without one.
   */
  validate: (path: string) => Promise<boolean>
}

export type BackupVerdict =
  | { removable: true; counterpart: string }
  | { removable: false; why: string }

/**
 * The library folder a backup belongs to.
 *
 * Normally the folder holding the backup folder. Backup folders nest, though
 * — a repair wrongly run on a backup left one inside another — and the film
 * those copies came from is not in the backup folder above them, it is in the
 * library folder above all of them. So every backup folder is climbed past,
 * and the first folder that is not one is the answer.
 */
export function libraryFolderOf(backupPath: string, host: RepairHost): string | undefined {
  let folder = host.paths.dirname(backupPath)
  // The backup has to be in a backup folder to begin with. A path that is not
  // is not something this knows how to judge, and silence is the safe answer.
  if (!isBackupFolderName(host.paths.basename(folder))) return undefined

  for (let climbed = 0; climbed < 16; climbed++) {
    const above = host.paths.dirname(folder)
    if (above === folder) return undefined
    if (!isBackupFolderName(host.paths.basename(above))) return above
    folder = above
  }
  return undefined
}

/**
 * The name to compare by: no extension, and no ` (2)` a second backup added.
 *
 * `backupOriginal` keeps the film's name and only adds a counter when that
 * name is already taken in the backup folder. So `Blonde (2022-09-16) (3).m4v`
 * and `Blonde (2022-09-16).m4v` are backups of the same film, and both should
 * find it.
 *
 * Only a trailing counter is stripped, and only one. A film actually called
 * `Film (2)` keeps its name, because what is removed has to be the last thing
 * on the stem and a bare number — which is what the counter is and what a
 * sequel's name is not: that reads `Film 2`, or `Film (2019)`, and a year is
 * not stripped because four digits are left alone.
 */
const COUNTER = / \((\d{1,3})\)$/

export function comparableStem(fileName: string, host: RepairHost): string {
  return stemOf(fileName, host).replace(COUNTER, '').trim().toLowerCase()
}

/** The name without its extension, which is what the counter sits on. */
function stemOf(fileName: string, host: RepairHost): string {
  const extension = host.paths.extname(fileName)
  return extension ? fileName.slice(0, -extension.length) : fileName
}

/** Whether this name carries the counter a second copy of a film is given. */
export function hasCounter(fileName: string, host: RepairHost): boolean {
  return COUNTER.test(stemOf(fileName, host).trim())
}

/**
 * Which of several copies of one film a library should keep.
 *
 * The plainly named one, before any carrying a counter — that is the name the
 * naming pattern asks for and the one Plex is already pointing at — and the
 * largest where that does not decide it, because a copy a repair left half
 * written is the smaller of the two every time.
 */
export function preferredCopy(entries: readonly HostEntry[], host: RepairHost): HostEntry | undefined {
  return [...entries].sort((a, b) => {
    const counted = Number(hasCounter(a.name, host)) - Number(hasCounter(b.name, host))
    return counted !== 0 ? counted : (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0)
  })[0]
}

/** Whether two sizes are close enough to be the same film. */
export function closeEnough(backupBytes: number, filmBytes: number): boolean {
  if (!(backupBytes > 0) || !(filmBytes > 0)) return false
  return Math.abs(filmBytes - backupBytes) / backupBytes <= SIZE_TOLERANCE
}

/**
 * Whether this backup can go.
 *
 * Reports why not rather than just refusing, because "nothing was removed" is
 * the one answer somebody will not accept without a reason — and the reasons
 * here are all things they can act on.
 */
export async function canRemoveBackup(
  backupPath: string,
  host: RepairHost,
  guard: BackupGuard
): Promise<BackupVerdict> {
  const folder = libraryFolderOf(backupPath, host)
  if (!folder) return { removable: false, why: 'could not work out which folder this is a backup from' }

  const backup = await host.stat(backupPath).catch(() => undefined)
  if (!backup) return { removable: false, why: 'the backup itself could not be read' }

  const entries = await host.list(folder).catch(() => undefined)
  if (!entries) return { removable: false, why: `could not read ${folder}` }

  const wanted = new Set(guard.extensions.map((extension) => extension.toLowerCase().replace(/^\./, '')))
  const films = entries.filter(
    (entry) => !entry.isDirectory && wanted.has(host.paths.extname(entry.name).slice(1).toLowerCase())
  )
  if (films.length === 0) {
    return { removable: false, why: `no film is left in ${folder} — this backup may be the only copy` }
  }

  /*
   * By name first. A repair keeps the film's name and changes at most the
   * extension, so this is the identification; size is then a check on it
   * rather than the thing doing the identifying.
   */
  const stem = comparableStem(host.paths.basename(backupPath), host)
  const named = films.filter((entry) => comparableStem(entry.name, host) === stem)

  /*
   * Several files in the library folder can answer to the same name, and when
   * they do they are copies of one film rather than two different films. The
   * loop that filled the backup folders left its copies in the library folder
   * too — `Film (3).m4v` sitting beside `Film.m4v` — and a container change
   * that went wrong leaves `Film.mkv` beside `Film.m4v`. Refusing to choose
   * between them would mean never clearing a single backup out of the folders
   * that need it most, and the choice is not the risky kind: the name says
   * they are the same film, and whichever is picked still has to be the right
   * size and still has to be read back before anything is removed.
   *
   * The duplicates themselves are waste, and `findDuplicates` is what deals
   * with them. This only has to pick the copy that stands for the film.
   */
  let film: HostEntry | undefined
  if (named.length > 0) {
    // Among copies of the one film, prefer one that is actually the right
    // size, so a half-written `Film.m4v` cannot speak for a whole `Film (3)`.
    const fits = named.filter((entry) => closeEnough(backup.sizeBytes, entry.sizeBytes ?? 0))
    film = preferredCopy(fits.length > 0 ? fits : named, host)
  } else {
    /*
     * By size, only when the name has moved on — a naming pattern renamed the
     * film after the backup was taken — and only when one file is close enough.
     *
     * The ambiguity this refuses is real and common: a season folder holds one
     * backup folder for every episode in it, and episodes of one programme are
     * within ten per cent of each other all the time. Picking any of them would
     * be a coin toss with the film on it. Unlike the case above, nothing here
     * says these are the same film — only that they are the same size.
     */
    const sized = films.filter((entry) => closeEnough(backup.sizeBytes, entry.sizeBytes ?? 0))
    if (sized.length === 0) {
      return {
        removable: false,
        why: `nothing in ${folder} matches this backup by name, or comes within ${Math.round(
          SIZE_TOLERANCE * 100
        )}% of its size`
      }
    }
    if (sized.length > 1) {
      return {
        removable: false,
        why: `more than one file in ${folder} could be this backup’s film, and guessing is not worth the risk`
      }
    }
    film = sized[0]
  }
  if (!film) {
    return { removable: false, why: `nothing in ${folder} matches this backup by name or by size` }
  }
  const filmPath = host.paths.join(folder, film.name)
  const filmBytes = film.sizeBytes ?? (await host.stat(filmPath).catch(() => undefined))?.sizeBytes ?? 0

  if (!closeEnough(backup.sizeBytes, filmBytes)) {
    const percent = Math.round(SIZE_TOLERANCE * 100)
    return {
      removable: false,
      why:
        `${film.name} is ${describeDifference(backup.sizeBytes, filmBytes)} than its backup, more than the ` +
        `${percent}% allowed. A re-encoded film is legitimately much smaller, and so is one a repair left ` +
        'half written; this cannot tell them apart, so the backup is kept.'
    }
  }

  if (!(await guard.validate(filmPath).catch(() => false))) {
    return {
      removable: false,
      why: `${film.name} is the right size but could not be read — the backup is the better copy and is kept`
    }
  }

  return { removable: true, counterpart: filmPath }
}

/** "32% smaller" / "12% larger", for saying which way a size is wrong. */
function describeDifference(backupBytes: number, filmBytes: number): string {
  if (!(backupBytes > 0)) return 'a different size'
  const ratio = Math.abs(filmBytes - backupBytes) / backupBytes
  const percent = Math.max(1, Math.round(ratio * 100))
  return `${percent}% ${filmBytes < backupBytes ? 'smaller' : 'larger'}`
}
