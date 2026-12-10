/**
 * A folder nobody is allowed to write in, reported as that.
 *
 * From eighty-six repair reports off one Windows machine: sixty-nine of them
 * failed, every one in the same folder on a network share, and every one of
 * the sixty-nine said
 *
 *     ffmpeg exited with code -13
 *
 * which sends a person to look at the film. The film was fine. The folder was
 * read-only, and the app had been told so twice before ffmpeg ever started —
 * once when the backup could not make its folder and once when the in-place
 * edit could not open the file for writing. Both are caught and stepped over
 * on purpose, because both have a fallback; the fallback then failed for the
 * reason neither of them had said out loud.
 *
 * ffmpeg's exit code for a refused write is the errno negated, which is why
 * -13 and not something that reads like a permission. These check that the
 * app says what it already knows.
 */

import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { accessDeniedMessage, isAccessDenied, refusedPath } from '@shared/plex/access.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import type { Job } from '@shared/types.js'
import { probeFile } from '@shared/plex/probe.js'
import { RepairRunner } from '@shared/plex/runner.js'
import { localHost } from './node-host.js'

const execFileAsync = promisify(execFile)

function find(binary: string): string | undefined {
  for (const dir of [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin']) {
    if (dir && existsSync(join(dir, binary))) return join(dir, binary)
  }
  return undefined
}

const FFMPEG = find('ffmpeg')
const FFPROBE = find('ffprobe')
/*
 * Root is allowed to write in a folder with the write bit off, so the whole
 * premise of the folder tests disappears when the suite runs as root. They
 * skip rather than pass for the wrong reason.
 */
const enabled = Boolean(FFMPEG && FFPROBE && process.getuid?.() !== 0)

let dir: string
const locked: string[] = []

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-denied-'))
})
afterAll(async () => {
  // Put the write bit back first, or nothing can clear the folders away.
  for (const folder of locked) await chmod(folder, 0o755).catch(() => undefined)
  await execFileAsync('chmod', ['-R', 'u+w', dir]).catch(() => undefined)
  if (dir) await rm(dir, { recursive: true, force: true })
})

/*
 * The real strings, copied out of the reports. Rust prints an `io::Error` one
 * way on Windows and another on Unix, and ffmpeg prints a third; all three
 * reach the same code, so all three are pinned here.
 */
const WINDOWS_FFMPEG =
  '[out#0/mp4 @ 000001ec7287d040] Error opening output Z:\\TV Shows\\Barney Miller\\' +
  '.videofilefixer-db8a701d6e13-Barney Miller S1E1 - Ramon.m4v: Permission denied\n' +
  'Error opening output files: Permission denied'
const WINDOWS_MKDIR =
  'could not create Z:\\TV Shows\\Barney Miller\\.videofilefixer-backups: Access is denied. (os error 5)'
const WINDOWS_OPEN =
  'could not open Z:\\TV Shows\\Barney Miller\\Barney Miller.s01e01.Ramon.m4v for writing: ' +
  'Access is denied. (os error 5)'

describe('recognising a refused write', () => {
  it('knows the words every layer uses for it', () => {
    expect(isAccessDenied(WINDOWS_FFMPEG)).toBe(true)
    expect(isAccessDenied(WINDOWS_MKDIR)).toBe(true)
    expect(isAccessDenied(WINDOWS_OPEN)).toBe(true)
    expect(isAccessDenied('could not open /films/a.m4v for writing: Permission denied (os error 13)')).toBe(true)
  })

  /*
   * The one that matters most, because a disk going bad must not be dressed
   * up as a permission someone can go and change. errno 5 is EIO on Unix and
   * "access denied" only on Windows, so the numbers are not matched at all.
   */
  it('does not call a broken file or a bad disk a permission problem', () => {
    expect(isAccessDenied('Invalid data found when processing input')).toBe(false)
    expect(isAccessDenied('could not read /films/a.m4v: Input/output error (os error 5)')).toBe(false)
    expect(isAccessDenied('No space left on device')).toBe(false)
  })

  /*
   * A Windows path has a colon in it three characters along. A pattern that
   * stopped at the first colon would name the drive and nothing else.
   */
  it('pulls the whole path out, drive letter and all', () => {
    expect(refusedPath(WINDOWS_FFMPEG)).toBe(
      'Z:\\TV Shows\\Barney Miller\\.videofilefixer-db8a701d6e13-Barney Miller S1E1 - Ramon.m4v'
    )
    expect(refusedPath(WINDOWS_MKDIR)).toBe('Z:\\TV Shows\\Barney Miller\\.videofilefixer-backups')
    expect(refusedPath(WINDOWS_OPEN)).toBe('Z:\\TV Shows\\Barney Miller\\Barney Miller.s01e01.Ramon.m4v')
    expect(refusedPath('Invalid data found when processing input')).toBeUndefined()
  })

  it('names the folder, and says it is the folder rather than the file', () => {
    const said = accessDeniedMessage('Z:\\TV Shows\\Barney Miller')
    expect(said).toContain('Z:\\TV Shows\\Barney Miller')
    expect(said).toContain('permissions')
    expect(said).not.toContain('-13')
  })

  it('says so when it had already been refused once before ffmpeg ran', () => {
    expect(accessDeniedMessage('/films', [WINDOWS_MKDIR])).toContain('already refused there once')
  })
})

describe.runIf(enabled)('a repair into a folder the user cannot write', () => {
  /**
   * A film in a folder of its own with the write bit taken off it — the same
   * shape as the share that prompted this, and with the same plan: untagged
   * audio, so the app tries the instant backup and the in-place edit first
   * and is refused by both on the way to ffmpeg.
   */
  async function lockedFolder(name: string): Promise<string> {
    const folder = join(dir, name)
    await mkdir(folder, { recursive: true })
    const path = join(folder, `${name}.m4v`)
    await execFileAsync(FFMPEG!, [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24:duration=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      '-movflags', '+faststart',
      '-y', path
    ])
    /*
     * The file as well as the folder. A folder with the write bit off still
     * lets an existing file be written on Unix — only the folder's own list
     * of names is protected — where a Windows share that refuses the user
     * refuses both. The file is what the in-place edit opens, so without this
     * the edit succeeds and the case under test never happens.
     */
    await chmod(path, 0o444)
    await chmod(folder, 0o555)
    locked.push(folder)
    return path
  }

  async function repair(path: string): Promise<Job> {
    const probed = await probeFile(path, { ffprobePath: FFPROBE!, host: localHost() })
    const result = analyzeFile(probed, DEFAULT_SETTINGS)
    let finished: Job | undefined
    const runner = new RepairRunner(
      { ffmpegPath: FFMPEG!, ffprobePath: FFPROBE! },
      1,
      (job) => {
        if (job.state === 'done' || job.state === 'failed' || job.state === 'skipped') finished = job
      },
      localHost()
    )
    runner.enqueue({ result, settings: DEFAULT_SETTINGS, mode: 'safe-remux' })
    for (let waited = 0; !finished && waited < 60_000; waited += 50) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    if (!finished) throw new Error('the repair did not finish')
    return finished
  }

  it('says the folder refused the write instead of quoting an exit code', async () => {
    const path = await lockedFolder('Locked')
    const job = await repair(path)

    expect(job.state).toBe('failed')
    expect(job.message).toContain(join(dir, 'Locked'))
    expect(job.message).toContain('refused')
    expect(job.message).toContain('permissions')
    // The sentence that sent sixty-nine people to look at a film that was fine.
    expect(job.message).not.toMatch(/exited with code/)
    // And the film is still there, untouched, which it always was.
    expect(existsSync(path)).toBe(true)
  }, 90_000)

  it('reaches back to the refusals it stepped over before ffmpeg ran', async () => {
    const path = await lockedFolder('Locked Again')
    const job = await repair(path)

    expect(job.message).toContain('already refused there once')
  }, 90_000)
})
