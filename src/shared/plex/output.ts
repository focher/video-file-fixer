/**
 * Working out where a repaired file should be written.
 */

import type { AppSettings, VolumeInfo } from '../types.js'
import type { RepairHost } from '../host.js'
import { newId } from '../ids.js'
import { nameFor, templateFor, type NamingProblem } from './naming.js'
import { withoutTemporaryPrefix } from '../temporary.js'

/**
 * A tag that is this run of the app and no other.
 *
 * It used to be the process id, which a webview has no notion of. What it has
 * to be is stable for the life of the app — the leftover sweep decides a
 * temporary file is abandoned partly by it not being ours — and different from
 * whatever another copy is using.
 */
let tag: string | undefined
function temporaryTag(): string {
  tag ??= newId().replace(/-/g, '').slice(0, 12)
  return tag
}

/**
 * Every path here is arithmetic on the *host that holds the file*, which is
 * not always this machine: a Windows client repairing a library on a Linux
 * NAS must not build `C:\\`-style paths for it. The host carries both the path
 * rules and the filesystem operations, and defaults to this machine so the
 * local case reads exactly as it did.
 */

export const BACKUP_DIRECTORY = '.videofilefixer-backups'

/**
 * A folder that holds backups of ours — by shape, not by one exact name.
 *
 * `BACKUP_DIRECTORY` is the name this build writes. It is not the only name on
 * disk: the app has been renamed, and every backup folder made before that
 * carries the old name. Matching one literal meant those folders were not
 * recognised as backup folders at all, which had consequences out of all
 * proportion to a name.
 *
 * What happened to a film repaired under an older build and scanned again
 * under this one: the old folder was walked like any other, so the original
 * inside it was listed as a film in its own right. Repairing it put the
 * repaired copy back into that folder and moved what had been there into a
 * *new* backup folder nested inside the old one. Scan again and the repaired
 * copy is listed afresh, so it happens again, and again — `Film (2)`,
 * `Film (3)` — each round another full-size copy of the film and no progress,
 * because the thing being repaired was never a library file.
 *
 * So the test is the shape every one of these folders has and nothing else in
 * a library does: hidden, and named for what it holds. Any hidden folder whose
 * name ends in `-backups` is one of ours, whatever build wrote it and whatever
 * the app was called at the time. A folder somebody else named that way is
 * hidden and announces itself as backups, and stepping over it is the right
 * answer for that too.
 *
 * Folded to lower case because a share need not preserve it.
 */
const BACKUP_FOLDER = /^\..*-backups$/

export function isBackupFolderName(name: string): boolean {
  return BACKUP_FOLDER.test(name.toLowerCase())
}

/**
 * Whether a path lies inside a backup folder of ours.
 *
 * A backup is the file as it was before a repair, kept so the repair can be
 * undone. It is not a library file, and it must never be offered as one: the
 * faults it is reported to have are the very faults that were repaired out of
 * the copy that replaced it, its name is the old name rather than the one the
 * pattern asks for, and repairing it would write a second repaired copy into
 * a folder whose whole purpose is to hold what the repair replaced.
 *
 * The scan steps over these folders when it walks a disk. This is the other
 * half, for everything that does not arrive by walking: a path handed in as a
 * root, a row saved by a build that did walk them, a file dropped on the
 * window. Those routes bypass the walk entirely, and a row that got in by one
 * of them stayed in — "Refresh all" re-scans each row's own path when it has
 * no folder recorded, so the backup kept being found, kept being offered, and
 * could never be fixed.
 *
 * Both separators, because the path may describe another machine's disk: a
 * Windows client scanning a Linux NAS holds `/` paths, and vice versa.
 */
export function isInBackupFolder(path: string): boolean {
  return path.split(/[\\/]/).slice(0, -1).some(isBackupFolderName)
}

/**
 * Extensions that already name the target container.
 *
 * `.m4v` is an MP4 file — Apple's name for one with video in it, and what an
 * iTunes library is full of. Rewriting a repaired `.m4v` to `.mp4` renames
 * every file in such a library for no gain: Plex has to re-match them, and the
 * original is left behind under a different name. So an extension that already
 * fits the target container is kept as it is.
 */
const CONTAINER_EXTENSIONS: Record<'mp4' | 'mkv', string[]> = {
  mp4: ['.mp4', '.m4v'],
  mkv: ['.mkv']
}

/**
 * The extension a repaired file gets, from the one it has.
 *
 * Split out from `extensionFor` so the rule can be asked without a host: the
 * check that notices a file is misnamed runs during analysis, where there is
 * no machine to ask about paths, and two copies of this rule would be two
 * answers to "what will this file be called".
 */
export function extensionForName(
  written: string,
  targetContainer: 'mp4' | 'mkv',
  settings: AppSettings
): string {
  const current = written.toLowerCase()

  // Asked for one of the two by name, every MP4 gets it — which is how a
  // library that is half .mp4 and half .m4v is made to agree with itself.
  if (targetContainer === 'mp4' && settings.mp4Extension !== 'keep') {
    return `.${settings.mp4Extension}`
  }

  return CONTAINER_EXTENSIONS[targetContainer].includes(current) ? written : `.${targetContainer}`
}

function extensionFor(
  sourcePath: string,
  targetContainer: 'mp4' | 'mkv',
  settings: AppSettings,
  host: RepairHost
): string {
  return extensionForName(host.paths.extname(sourcePath), targetContainer, settings)
}

/**
 * The final destination for a repaired file, and why it is named that.
 *
 * Reported together because a rename the user did not ask for is alarming and
 * a rename that did not happen is baffling, and both are answered by the same
 * sentence in the job's log.
 */
export interface OutputPath {
  path: string
  /** Why the naming pattern was not used, when it was not. */
  problem?: NamingProblem
}

/** The final destination for a repaired file. */
export function resolveOutputPath(
  sourcePath: string,
  targetContainer: 'mp4' | 'mkv',
  settings: AppSettings,
  host: RepairHost,
  /** Root the source was scanned from, used to mirror the tree in output-dir mode. */
  scanRoot?: string,
  /**
   * What the file will say about itself once the repair is done — its own
   * tags with anything the plan is about to write over the top. A lookup
   * applied in the same job therefore names the file it just retitled.
   */
  tags: Record<string, string> = {}
): string {
  return resolveOutput(sourcePath, targetContainer, settings, host, scanRoot, tags).path
}

export function resolveOutput(
  sourcePath: string,
  targetContainer: 'mp4' | 'mkv',
  settings: AppSettings,
  host: RepairHost,
  scanRoot?: string,
  tags: Record<string, string> = {}
): OutputPath {
  const { join, dirname, basename, extname, isAbsolute, relative } = host.paths
  const dir = dirname(sourcePath)
  const sourceStem = basename(sourcePath, extname(sourcePath))
  const template = templateFor(
    { movie: settings.movieTemplate, episode: settings.episodeTemplate },
    tags,
    basename(sourcePath)
  )
  const named = nameFor(template, tags, sourceStem)
  const stem = named.stem
  const problem = named.problem
  const extension = extensionFor(sourcePath, targetContainer, settings, host)

  switch (settings.outputPlacement) {
    case 'in-place':
      return { path: join(dir, `${stem}${extension}`), problem }

    case 'output-dir': {
      const root = settings.outputDirectory
      if (!root || !isAbsolute(root)) {
        // Misconfigured output directory: fall back to a sibling file rather
        // than writing somewhere surprising.
        return { path: join(dir, `${stem}${settings.outputSuffix}${extension}`), problem }
      }
      const relativeDir = scanRoot ? relative(scanRoot, dir) : ''
      const safeRelative = relativeDir.startsWith('..') ? '' : relativeDir
      return { path: join(root, safeRelative, `${stem}${extension}`), problem }
    }

    case 'sibling':
    default:
      // The suffix stays even with a pattern set: beside the original is the
      // one placement where the name *must* differ from the source, and a
      // pattern that happened to reproduce it would overwrite the file.
      return { path: join(dir, `${stem}${settings.outputSuffix}${extension}`), problem }
  }
}

/**
 * Point an ffmpeg command's output at a scratch file, leaving its input alone.
 *
 * The output is the command's last argument. A repair that writes back over
 * its own source carries that same path as its input too, so only the last
 * occurrence may be rewritten: replacing every match pointed ffmpeg's input at
 * a temporary file that does not exist yet, and failed every in-place repair
 * that kept the container.
 */
export function redirectOutput(args: string[], outputPath: string, temporaryPath: string): string[] {
  const redirected = [...args]
  const index = redirected.lastIndexOf(outputPath)
  if (index >= 0) redirected[index] = temporaryPath
  return redirected
}

/**
 * A scratch path beside the destination, so the final rename stays on one
 * volume.
 *
 * Asked twice over the same repair when qt-faststart runs: it wants a file
 * beside the one the mux just wrote, and that one is already a temporary.
 * The tag is fixed for the session, so stripping and re-adding would hand
 * back the input path — which is why the second one is marked rather than
 * merely shortened.
 */
export function temporaryPathFor(outputPath: string, host: RepairHost): string {
  const dir = host.paths.dirname(outputPath)
  const base = host.paths.basename(outputPath)
  const stripped = withoutTemporaryPrefix(base)
  const again = stripped === base ? '' : 'again-'
  return host.paths.join(dir, `.videofilefixer-${temporaryTag()}-${again}${stripped}`)
}

/**
 * Where a repair writes, when a scratch folder is set.
 *
 * One folder holds the scratch files of every job, so the name beside the
 * destination is not enough: two series with the same `S01E01.mkv` in
 * different folders would land on each other. The output path's hash
 * distinguishes them, and — being a hash rather than a counter — gives the
 * same job the same name every time, so a repair retried after a crash
 * reuses the name rather than leaving the first attempt behind.
 */
export function scratchPathFor(outputPath: string, scratchDirectory: string, host: RepairHost): string {
  const base = host.paths.basename(outputPath)
  return host.paths.join(scratchDirectory, `.videofilefixer-${temporaryTag()}-${shortHash(outputPath)}-${base}`)
}

/** FNV-1a, for telling two output paths apart in one folder. Not a checksum. */
function shortHash(value: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(36).padStart(7, '0')
}

/**
 * Twelve hex digits of FNV-1a, for a working file named from what made it.
 *
 * Twelve and hex because that is the shape `isTemporaryName` matches, and a
 * working file a sweep does not recognise is a film-sized leftover nothing
 * will ever remove. Two passes with different offset bases, because one
 * 32-bit pass is eight digits and padding the rest with zeroes would throw
 * away half the width the name has room for. Not a checksum: it answers
 * "same inputs?", not "same bytes?".
 */
export function hex12(value: string): string {
  const pass = (basis: number): number => {
    let hash = basis
    for (let index = 0; index < value.length; index++) {
      hash ^= value.charCodeAt(index)
      hash = Math.imul(hash, 0x01000193) >>> 0
    }
    return hash >>> 0
  }
  return (
    pass(0x811c9dc5).toString(16).padStart(8, '0') + pass(0x01000193).toString(16).padStart(8, '0')
  ).slice(0, 12)
}

/** Why a scratch folder was not used for this repair. */
export type ScratchRefusal =
  /** No scratch folder is set, which is the default. */
  | 'off'
  /** The work runs on the machine that holds the files already. */
  | 'remote'
  /** The setting is not an absolute path, so it names nothing certain. */
  | 'not-absolute'
  /** The folder could not be made, or could not be written to. */
  | 'unusable'
  /** It is on the same volume as the destination, so it would only add a copy. */
  | 'same-volume'

export const SCRATCH_REFUSAL: Record<ScratchRefusal, string> = {
  off: 'No scratch folder is set, so the file is written where it is going.',
  remote:
    'The repair runs on the machine that holds the file, so there is no slow link to write across and a scratch folder would only add a copy.',
  'not-absolute': 'The scratch folder is not an absolute path, so it was ignored.',
  unusable: 'The scratch folder could not be used, so the file is written where it is going.',
  'same-volume':
    'The scratch folder is on the same volume as the destination, so writing there would cost a copy and save nothing.'
}

export interface ScratchChoice {
  /** The folder to write into, when one is to be used. */
  directory?: string
  /** Why not, when it is not. */
  refusal?: ScratchRefusal
}

/**
 * Whether this repair should be written through the scratch folder.
 *
 * Decided before ffmpeg starts, because ffmpeg's output path is the answer.
 * Every refusal is a reason to write straight to the destination — the way
 * the app has always worked — so none of them is a failure.
 */
/**
 * The temp folder, if it is one this machine can actually write into.
 *
 * The part of `chooseScratch` that is about the folder itself rather than
 * about whether staging the output through it would pay. Split out because
 * those are two different questions and only one of them applies to a
 * working file — see `workingFolder`.
 */
async function usableScratch(
  settings: AppSettings,
  host: RepairHost
): Promise<ScratchChoice> {
  const directory = settings.scratchDirectory.trim()
  if (directory.length === 0) return { refusal: 'off' }
  if (host.kind !== 'local') return { refusal: 'remote' }
  if (!host.paths.isAbsolute(directory)) return { refusal: 'not-absolute' }
  try {
    await host.mkdirp(directory)
  } catch {
    return { refusal: 'unusable' }
  }
  return { directory }
}

/**
 * Where to put a large temporary file that is written, read once and deleted.
 *
 * Not the same question as `chooseScratch`, and conflating them cost a user
 * two seventeen-minute failures. That function decides whether to *stage the
 * output* in the temp folder, and refuses when the temp folder is on the
 * same volume as the destination — correctly, because then staging buys a
 * second write and saves nothing.
 *
 * A working file is not the output. Nothing is copied back from it: it is
 * written, read by the next stage and removed. So "the destination is on the
 * same volume" tells us nothing about where it should live, and taking that
 * refusal as an answer sends it to the fallback instead — which for the
 * Dolby Vision intermediate is the folder the *source* is in. When the source
 * is on a network share, as a watch folder usually is, that means writing
 * tens of gigabytes over SMB to the one place the app promises never to
 * write. On Windows this was hidden until 0.8.15 gave the platform a volume
 * id: before that the same-volume check could not fire, so the temp folder
 * was always used and the bug could not happen.
 *
 * So: the temp folder whenever it is usable, whatever the destination is on.
 */
export async function workingFolder(
  settings: AppSettings,
  host: RepairHost
): Promise<string | undefined> {
  return (await usableScratch(settings, host)).directory
}

export async function chooseScratch(
  outputPath: string,
  settings: AppSettings,
  host: RepairHost
): Promise<ScratchChoice> {
  const usable = await usableScratch(settings, host)
  if (!usable.directory) return usable
  const directory = usable.directory

  // Only when both answers are known. Refusing a folder somebody set
  // deliberately on the strength of "we could not tell" is worse than the
  // extra copy it would save. Windows used to be exactly that case and is
  // not since 0.8.15: `host_volume` answers there through
  // GetVolumePathNameW and GetVolumeInformationW, so this check now fires on
  // every platform rather than silently nowhere on one of them.
  try {
    const [scratch, destination] = await Promise.all([
      volumeOfDirectory(directory, host),
      volumeOfDirectory(await nearestExisting(host.paths.dirname(outputPath), host), host)
    ])
    if (scratch.device != null && destination.device != null && scratch.device === destination.device) {
      return { refusal: 'same-volume' }
    }
  } catch {
    /* a volume that cannot be read is not a reason to refuse */
  }

  return { directory }
}

/**
 * Which volume a *folder* is on.
 *
 * Every host's `volume` answers about the folder a file is in, because that
 * is what every caller but this one wants. Naming a file inside the folder is
 * how the same question gets asked about the folder itself.
 */
function volumeOfDirectory(directory: string, host: RepairHost): Promise<VolumeInfo> {
  return host.volume(host.paths.join(directory, 'x'))
}

/**
 * The nearest folder at or above this one that exists.
 *
 * An output directory that mirrors the library has a folder per film, and the
 * first repair into one is asked about a folder that will not exist until the
 * promotion makes it. Its parent is on the same volume, and answers the only
 * question being asked.
 */
async function nearestExisting(directory: string, host: RepairHost): Promise<string> {
  let at = directory
  for (let depth = 0; depth < 64; depth++) {
    if (await host.exists(at)) return at
    const up = host.paths.dirname(at)
    if (up === at) return at
    at = up
  }
  return at
}

/**
 * Copy a finished file out of the scratch folder onto the destination it will
 * keep, with progress.
 *
 * This is the copy the scratch folder trades for: ffmpeg's many small writes
 * across a share become one sequential copy of a file that is already whole.
 * A copy that fails, or that arrives short, takes its own half-written
 * destination with it and leaves everything else alone — so the caller can
 * put back whatever it moved.
 */
async function copyOnto(
  writtenPath: string,
  destination: string,
  host: RepairHost,
  onProgress?: (copiedBytes: number) => void
): Promise<void> {
  const written = await host.stat(writtenPath)
  if (!written) throw new Error(`The repaired file is not at ${writtenPath}`)

  await host.mkdirp(host.paths.dirname(destination))

  // A copy of a film across a slow link is minutes with nothing to show for
  // it, and a bar that does not move is indistinguishable from a repair that
  // has died. The destination's own size is the only honest measure of how
  // far it has got, so it is read once a second — and the wait is a race
  // against stopping, not a sleep, so finishing early costs nothing.
  let stop = (): void => undefined
  const stopped = new Promise<'stop'>((resolve) => {
    stop = () => resolve('stop')
  })
  const watch = onProgress
    ? (async (): Promise<void> => {
        for (;;) {
          const tick = new Promise<'tick'>((resolve) => setTimeout(() => resolve('tick'), 1000))
          if ((await Promise.race([stopped, tick])) === 'stop') return
          const growing = await host.stat(destination).catch(() => undefined)
          if (growing) onProgress(growing.sizeBytes)
        }
      })()
    : undefined

  try {
    await host.copyFile(writtenPath, destination)
  } catch (error) {
    stop()
    await watch
    await discardTemporary(destination, host)
    throw error
  } finally {
    stop()
    await watch
  }

  // The one thing a copy can get wrong without saying so. A short file here
  // is standing where the original stood, so checking costs one stat and is
  // the last chance to refuse before the original is let go of.
  const copied = await host.stat(destination)
  if (!copied || copied.sizeBytes !== written.sizeBytes) {
    await discardTemporary(destination, host)
    throw new Error(
      `The copy out of the scratch folder came up short: ${copied?.sizeBytes ?? 0} bytes of ${written.sizeBytes}.`
    )
  }
}

/** Append " (2)", " (3)" … until the path is free. */
export async function uniquePath(path: string, host: RepairHost): Promise<string> {
  if (!(await host.exists(path))) return path
  const dir = host.paths.dirname(path)
  const ext = host.paths.extname(path)
  const stem = host.paths.basename(path, ext)
  for (let counter = 2; counter < 1000; counter++) {
    const candidate = host.paths.join(dir, `${stem} (${counter})${ext}`)
    if (!(await host.exists(candidate))) return candidate
  }
  throw new Error(`Could not find a free filename near ${path}`)
}

/**
 * Move the original into a backup folder beside it, preserving the name.
 *
 * Returns the backup path, or `undefined` when backups are disabled.
 */
export async function backupOriginal(
  sourcePath: string,
  settings: AppSettings,
  host: RepairHost
): Promise<string | undefined> {
  if (!settings.keepBackups) return undefined
  const backupDir = host.paths.join(host.paths.dirname(sourcePath), BACKUP_DIRECTORY)
  await host.mkdirp(backupDir)
  const target = await uniquePath(host.paths.join(backupDir, host.paths.basename(sourcePath)), host)
  await host.rename(sourcePath, target)
  return target
}

/**
 * Make an instant APFS clone of a file in the backup folder beside it, before
 * the file is edited in place.
 *
 * Returns the backup path, or `undefined` when backups are off or the volume
 * cannot clone — a full copy would cost more than the edit it protects.
 */
export async function cloneToBackup(
  sourcePath: string,
  settings: AppSettings,
  host: RepairHost
): Promise<string | undefined> {
  if (!settings.keepBackups) return undefined
  const backupDir = host.paths.join(host.paths.dirname(sourcePath), BACKUP_DIRECTORY)
  await host.mkdirp(backupDir)
  const target = await uniquePath(host.paths.join(backupDir, host.paths.basename(sourcePath)), host)
  if (!(await host.cloneFile(sourcePath, target))) {
    // The folder may have been created just now for nothing.
    await host.removeEmptyDirectory(backupDir).catch(() => undefined)
    return undefined
  }
  return target
}

/**
 * A promotion that stopped half way and could not be put back.
 *
 * Everything else `promoteOutput` throws leaves the disk as it found it: the
 * original where it was and the repaired file still in its temporary. This is
 * the one case where that is not true, so it carries where both files are —
 * and the caller must not tidy the temporary away, because it is now the only
 * copy of the file in the folder it belongs in.
 */
export class PromoteError extends Error {
  constructor(
    message: string,
    public readonly temporaryPath: string,
    public readonly backupPath: string
  ) {
    super(message)
    this.name = 'PromoteError'
  }
}

export interface Promoted {
  /** Where the repaired file ended up. */
  finalPath: string
  /** Where the original went, when it was kept. */
  backupPath?: string
  /**
   * Set when the repaired file is in place but the original could not be
   * moved or removed afterwards, with the reason. Both files exist; nothing
   * was lost, and the repair is not a failure.
   */
  originalLeft?: string
}

/**
 * Promote the finished temporary file to its destination.
 *
 * The rule the ordering follows: **the original is never the first thing to
 * go.** It used to be — moved aside or deleted, and only then was the repaired
 * file renamed into place — so a rename that failed (a destination held open,
 * a share that dropped) came after the point of no return, and the cleanup
 * that followed removed the repaired file as well. With backups off that left
 * nothing at all.
 *
 *   - Replacing a file under its own name with backups off is one rename,
 *     which swaps the two atomically: there is no moment with neither.
 *   - With backups on the original has to move first, since both cannot hold
 *     the name. If the repaired file then will not go in, the original is put
 *     straight back.
 *   - When the container changes the two have different names, so the
 *     repaired file goes in beside the original and the original is dealt
 *     with afterwards. If that fails there are two files, not none.
 *
 * Nothing that was not asked about is touched. A different file already
 * sitting at the destination — repairing `Movie.mkv` when a separate
 * `Movie.mp4` exists — is left exactly where it is, and the repaired file takes
 * the next free name. Replacing the original was asked for; that file was not.
 */
export async function promoteOutput(
  temporaryPath: string,
  outputPath: string,
  sourcePath: string,
  settings: AppSettings,
  host: RepairHost
): Promise<Promoted> {
  await host.mkdirp(host.paths.dirname(outputPath))

  if (settings.outputPlacement !== 'in-place') {
    // Never clobber an unrelated file that happens to sit at the destination.
    const finalPath = await uniquePath(outputPath, host)
    await host.rename(temporaryPath, finalPath)
    return { finalPath }
  }

  if (outputPath === sourcePath) {
    if (!settings.keepBackups) {
      await host.rename(temporaryPath, outputPath)
      return { finalPath: outputPath }
    }

    const backupPath = await backupOriginal(sourcePath, settings, host)
    if (!backupPath) throw new Error(`Could not back up ${sourcePath}`)
    try {
      await host.rename(temporaryPath, outputPath)
    } catch (error) {
      try {
        await host.rename(backupPath, sourcePath)
      } catch {
        const reason = error instanceof Error ? error.message : String(error)
        throw new PromoteError(
          `The repaired file could not be moved into place (${reason}), and the original could not be put back. ` +
            `Nothing was deleted: the original is at ${backupPath} and the repaired file is at ${temporaryPath}.`,
          temporaryPath,
          backupPath
        )
      }
      // The folder may have been created just now for nothing.
      await host.removeEmptyDirectory(host.paths.dirname(backupPath)).catch(() => undefined)
      throw error
    }
    return { finalPath: outputPath, backupPath }
  }

  const finalPath = await uniquePath(outputPath, host)
  await host.rename(temporaryPath, finalPath)

  try {
    if (settings.keepBackups) {
      return { finalPath, backupPath: await backupOriginal(sourcePath, settings, host) }
    }
    if (await host.exists(sourcePath)) await host.remove(sourcePath)
    return { finalPath }
  } catch (error) {
    return { finalPath, originalLeft: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Move a file out of its own name, so that a copy can be given that name.
 *
 * Used when backups are off and there is therefore no backup folder to move
 * the original into. It still moves rather than being written over: the copy
 * that follows may fail, and this is the only way back.
 */
async function moveAside(sourcePath: string, host: RepairHost): Promise<string> {
  const aside = await uniquePath(temporaryPathFor(sourcePath, host), host)
  await host.rename(sourcePath, aside)
  return aside
}

/**
 * Promote a file written in a scratch folder, by copying it to the name it
 * will keep.
 *
 * The order is the one the scratch folder exists for: **the original moves
 * first, and the repaired file is copied straight to the original's own path
 * and name.** There is no intermediate copy beside the destination to rename
 * afterwards — the copy is the promotion. One pass over the link, one file
 * written, and the name that appears on the share is the real one from the
 * first byte.
 *
 * Nothing is written over. The original is moved out of the way first — into
 * the backup folder when backups are kept, and to a temporary name beside it
 * when they are not, which is deleted once the copy is known good. Either
 * way there is a way back, and a copy that fails takes its own half-written
 * destination with it and puts the original back under its own name.
 *
 * Where the destination name is free — a different container, or an output
 * folder — nothing has to move at all, and the original is dealt with after
 * the copy has arrived whole.
 */
export async function promoteFromScratch(
  writtenPath: string,
  outputPath: string,
  sourcePath: string,
  settings: AppSettings,
  host: RepairHost,
  onProgress?: (copiedBytes: number) => void
): Promise<Promoted> {
  await host.mkdirp(host.paths.dirname(outputPath))

  // The destination is somewhere else entirely; the original is not involved.
  if (settings.outputPlacement !== 'in-place') {
    const finalPath = await uniquePath(outputPath, host)
    await copyOnto(writtenPath, finalPath, host, onProgress)
    await discardTemporary(writtenPath, host)
    return { finalPath }
  }

  // A different container, so the repaired file has a name of its own and
  // nothing has to move before it lands.
  if (outputPath !== sourcePath) {
    const finalPath = await uniquePath(outputPath, host)
    await copyOnto(writtenPath, finalPath, host, onProgress)
    await discardTemporary(writtenPath, host)
    try {
      if (settings.keepBackups) {
        return { finalPath, backupPath: await backupOriginal(sourcePath, settings, host) }
      }
      if (await host.exists(sourcePath)) await host.remove(sourcePath)
      return { finalPath }
    } catch (error) {
      return { finalPath, originalLeft: error instanceof Error ? error.message : String(error) }
    }
  }

  // Replacing the original under its own name: both cannot hold it, so the
  // original goes first — a rename on one volume, which is instant.
  const aside = settings.keepBackups
    ? await backupOriginal(sourcePath, settings, host)
    : await moveAside(sourcePath, host)
  if (!aside) throw new Error(`Could not move ${sourcePath} aside`)

  try {
    await copyOnto(writtenPath, outputPath, host, onProgress)
  } catch (error) {
    try {
      await host.rename(aside, sourcePath)
    } catch {
      const reason = error instanceof Error ? error.message : String(error)
      throw new PromoteError(
        `The repaired file could not be copied into place (${reason}), and the original could not be put back. ` +
          `Nothing was deleted: the original is at ${aside} and the repaired file is at ${writtenPath}.`,
        writtenPath,
        aside
      )
    }
    // The backup folder may have been created just now for nothing.
    if (settings.keepBackups) {
      await host.removeEmptyDirectory(host.paths.dirname(aside)).catch(() => undefined)
    }
    throw error
  }

  // Only once the copy is known good. A scratch file left behind is swept
  // later; one deleted early is a repair thrown away.
  await discardTemporary(writtenPath, host)

  if (!settings.keepBackups) {
    // The copy beside the original was only ever the way back.
    await discardTemporary(aside, host)
    return { finalPath: outputPath }
  }
  return { finalPath: outputPath, backupPath: aside }
}

/** Remove a partially written temporary file; failures here are not fatal. */
export async function discardTemporary(temporaryPath: string, host: RepairHost): Promise<void> {
  try {
    await host.remove(temporaryPath)
  } catch {
    /* best effort */
  }
}
