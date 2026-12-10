/**
 * Telling "you are not allowed to write here" apart from "this film is broken".
 *
 * These two failures arrive looking identical. ffmpeg reports a folder it may
 * not write in exactly the way it reports a corrupt stream — a negative exit
 * code and a line of stderr — and the code it uses is the errno negated, so a
 * read-only folder comes back as `ffmpeg exited with code -13`. That sentence
 * sends somebody to look at the film, which is the one place the problem is
 * not. A whole series was once reported eighty-nine times over as an ffmpeg
 * failure when every one of them was a share the user had no write access to.
 *
 * What makes it worth a module of its own is that the app is usually told
 * twice before ffmpeg ever runs: the instant backup cannot create its folder,
 * and the in-place edit cannot open the file for writing. Both are caught,
 * logged as warnings and stepped over, because both have a fallback — and the
 * fallback then fails for the same reason nobody has yet said out loud. The
 * recognisers here are what let those earlier refusals be remembered and the
 * final message name the real cause.
 */

/**
 * The words an operating system uses when it refuses access, in the form they
 * reach here.
 *
 * Rust's `io::Error` prints "Access is denied. (os error 5)" on Windows and
 * "Permission denied (os error 13)" on Unix; ffmpeg prints "Permission
 * denied"; macOS adds "Operation not permitted" for a file the sandbox or a
 * flag protects. The numbers are deliberately not matched: errno 5 is EIO on
 * Unix and a disk fault is not this.
 */
const REFUSED = /permission denied|access is denied|operation not permitted/i

/** ffmpeg's exit code for EACCES, which it reports as the errno negated. */
export const FFMPEG_ACCESS_DENIED = -13

/** Whether this text is an operating system refusing a write. */
export function isAccessDenied(text: string): boolean {
  return REFUSED.test(text)
}

/**
 * The path that was refused, where the message names one.
 *
 * Three forms, because three different layers report it: ffmpeg opening its
 * output, and the host's own `mkdirp` and open-for-writing. Each pattern is
 * anchored on the text that follows the path rather than on the path itself,
 * so a Windows drive letter's colon cannot cut the match short.
 */
export function refusedPath(text: string): string | undefined {
  const patterns = [
    /Error opening output (.+?): (?:Permission denied|Access is denied)/i,
    /could not create (.+?): (?:Permission denied|Access is denied)/i,
    /could not open (.+?) for writing: (?:Permission denied|Access is denied)/i
  ]
  for (const pattern of patterns) {
    const found = pattern.exec(text)
    if (found) return found[1].trim()
  }
  return undefined
}

/**
 * What to say instead of an exit code.
 *
 * It names the folder, not the file, because that is where the permission
 * lives and changing it is what fixes every other file in there at the same
 * time. `earlier` is what the app was told before ffmpeg ran: quoted when
 * there is any, since two independent refusals at two different layers are
 * the difference between a diagnosis and a guess.
 */
export function accessDeniedMessage(folder: string, earlier: readonly string[] = []): string {
  const confirmed =
    earlier.length > 0
      ? ' The app was already refused there once before ffmpeg ran, for the same reason.'
      : ''
  return (
    `Access to ${folder} was refused, so nothing can be written there.${confirmed} ` +
    'This is the folder’s permissions rather than anything about the file — check who owns it, ' +
    'and on a network share check the permissions the share itself grants.'
  )
}
