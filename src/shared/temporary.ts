/**
 * The temporary files a repair writes before it swaps the result into place.
 *
 * ffmpeg writes to `.videofilefixer-<tag>-<name>` beside the destination — or into
 * the scratch folder, when one is set — and the runner deletes it on success,
 * failure and cancel. Only a crash, or quitting mid-repair, leaves one behind
 * — a full-size copy of a movie nobody will ever finish. A scan finds them,
 * since they carry a media extension; they are not library files, and once
 * stale they are removed.
 */

/**
 * Matches the name `temporaryPathFor` gives, not anything a person would.
 *
 * The tag used to be the process id, and this used to read `\d+` to match it.
 * A webview has no process id, so it became twelve hex characters — and this
 * went on matching only the digits, which meant the app stopped recognising
 * its own leftovers: a crashed repair left a full-size copy of a film that
 * nothing would ever sweep, and that the next scan read as a library file.
 * Both forms are matched, so a leftover from an older build is still known.
 */
const TEMPORARY_NAME = /^\.videofilefixer-(?:[0-9a-f]{12}|\d+)-./

/** A repair writes continuously, so a file this recently changed may still be in use. */
export const TEMPORARY_QUIET_MS = 10 * 60 * 1000

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

export function isTemporaryName(path: string): boolean {
  return TEMPORARY_NAME.test(baseName(path))
}

/** The prefix alone, for taking back off a name that already carries one. */
const TEMPORARY_PREFIX = /^\.videofilefixer-(?:[0-9a-f]{12}|\d+)-/

/**
 * A name with one of our prefixes taken off, or the name as it stands.
 *
 * For the step that needs a second temporary beside a file that is already
 * one: qt-faststart reads the repair's own scratch file and writes beside
 * it. Prefixing the prefixed name gave
 *
 *   .videofilefixer-2a32…-.videofilefixer-2a32…-1yv8e3q-Film (2026).m4v
 *
 * which worked, and cost about thirty characters of a Windows path that
 * stops at 260 — on names that are already scene releases. Stripping first
 * and marking the result keeps it to one prefix, which is also the only
 * shape the sweeper above recognises.
 */
export function withoutTemporaryPrefix(name: string): string {
  return name.replace(TEMPORARY_PREFIX, '')
}

/**
 * Whether a temporary file can go: it is not being written by a repair this
 * app is running, and has not changed for long enough that nothing else is
 * writing it either (another session, say, or another machine on a share).
 */
export function isStaleTemporary(
  path: string,
  modifiedMs: number | undefined,
  now: number,
  active: ReadonlySet<string>
): boolean {
  if (!isTemporaryName(path) || active.has(path)) return false
  if (modifiedMs == null || !Number.isFinite(modifiedMs)) return false
  return now - modifiedMs >= TEMPORARY_QUIET_MS
}
