/**
 * Unpacking a zip without a tool on the PATH.
 *
 * The Windows build failed on `spawn unzip ENOENT`: extraction tried `tar`,
 * which on the runner's Git Bash is GNU tar and cannot read a zip, and then
 * `unzip`, which that image does not have. Nothing was wrong in the
 * repository, and the archive had already been downloaded and checksummed.
 *
 * So the zip is read in Node now. These tests build real archives with the
 * system's own zip, which is what proves the reader against something this
 * code did not write, and check that it refuses what it does not handle
 * rather than writing a wrong file.
 */

import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, describe, expect, it } from 'vitest'
// @ts-expect-error -- plain ESM helper shared with the build scripts
import { unzipInto } from '../scripts/lib/unzip.mjs'

const run = promisify(execFile)
const roots: string[] = []

/**
 * These build their fixtures with the system's zip, which is the point — the
 * reader is checked against archives it did not write. A machine without the
 * tools skips rather than fails: the thing being tested needs neither.
 */
const hasZipTools = await (async () => {
  try {
    await run('zip', ['-h'])
    await run('unzip', ['-h'])
    return true
  } catch {
    return false
  }
})()

async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'videofilefixer-unzip-'))
  roots.push(dir)
  return dir
}

afterAll(async () => {
  for (const dir of roots) await rm(dir, { recursive: true, force: true })
})

/** A real archive, made by the system's zip rather than by this code. */
async function archiveOf(files: Record<string, string>, flags: string[] = []): Promise<string> {
  const dir = await scratch()
  const source = join(dir, 'source')
  for (const [name, text] of Object.entries(files)) {
    const path = join(source, name)
    await mkdir(join(path, '..'), { recursive: true })
    await writeFile(path, text)
  }
  const archive = join(dir, 'bundle.zip')
  await run('zip', ['-q', '-r', ...flags, archive, '.'], { cwd: source })
  return archive
}

async function names(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...(await names(join(dir, entry.name), name)))
    else out.push(name)
  }
  return out.sort()
}

describe.skipIf(!hasZipTools)('unzipInto', () => {
  it('writes every file back, with its bytes intact', async () => {
    const archive = await archiveOf({
      'bin/ffmpeg.exe': 'MZ' + 'x'.repeat(5000),
      'bin/avcodec-62.dll': 'library',
      'LICENSE.txt': 'GPL'
    })
    const into = await scratch()
    const written = await unzipInto(await readFile(archive), into)

    expect(await names(into)).toEqual(['LICENSE.txt', 'bin/avcodec-62.dll', 'bin/ffmpeg.exe'])
    expect(written).toBe(3)
    expect(await readFile(join(into, 'bin/ffmpeg.exe'), 'utf8')).toBe('MZ' + 'x'.repeat(5000))
    expect(await readFile(join(into, 'LICENSE.txt'), 'utf8')).toBe('GPL')
  })

  it('reads a stored entry as well as a deflated one', async () => {
    // -0 stores without compressing, which is what an archive of already
    // compressed binaries often does for some of its members.
    const archive = await archiveOf({ 'bin/ffprobe.exe': 'stored bytes' }, ['-0'])
    const into = await scratch()
    await unzipInto(await readFile(archive), into)
    expect(await readFile(join(into, 'bin/ffprobe.exe'), 'utf8')).toBe('stored bytes')
  })

  it('matches what the system unzip produces, byte for byte', async () => {
    const archive = await archiveOf({
      'a/one.bin': 'the first'.repeat(400),
      'a/b/two.bin': 'the second'.repeat(7),
      'three.bin': ''
    })
    const ours = await scratch()
    const theirs = await scratch()
    await unzipInto(await readFile(archive), ours)
    await run('unzip', ['-q', '-o', archive, '-d', theirs])

    expect(await names(ours)).toEqual(await names(theirs))
    for (const name of await names(ours)) {
      expect(await readFile(join(ours, name))).toEqual(await readFile(join(theirs, name)))
    }
  })

  it('refuses an entry that would be written outside the folder', async () => {
    // Nothing pinned here does this. It stays true anyway.
    const dir = await scratch()
    const archive = join(dir, 'escape.zip')
    const source = await scratch()
    await writeFile(join(source, 'passwd'), 'root')
    await run('zip', ['-q', archive, 'passwd'], { cwd: source })
    // Rewrite the stored name to one that climbs out.
    const bytes = await readFile(archive)
    const escaped = Buffer.from(bytes)
    let at = escaped.indexOf(Buffer.from('passwd'))
    while (at !== -1) {
      escaped.write('../out', at)
      at = escaped.indexOf(Buffer.from('passwd'), at + 1)
    }
    const into = await scratch()
    await expect(unzipInto(escaped, into)).rejects.toThrow(/outside the folder/)
  })

  it('says so plainly when it is not a zip at all', async () => {
    await expect(unzipInto(Buffer.from('not an archive'), await scratch())).rejects.toThrow(
      /not a zip/
    )
  })

  it('catches an entry whose bytes do not match its checksum', async () => {
    // The archive's own sha256 proves the download; this proves the unpacking.
    const archive = await archiveOf({ 'one.bin': 'A'.repeat(2000) }, ['-0'])
    const bytes = Buffer.from(await readFile(archive))
    const at = bytes.indexOf(Buffer.from('A'.repeat(100)))
    expect(at).toBeGreaterThan(0)
    bytes.write('B', at)
    await expect(unzipInto(bytes, await scratch())).rejects.toThrow(/checksum/)
  })
})
