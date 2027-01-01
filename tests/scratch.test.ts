/**
 * Writing a repair through a scratch folder.
 *
 * The whole point of the feature is speed, and the whole risk of it is that
 * the finished file is now on the wrong volume when the original is about to
 * be moved aside. So these are mostly about the order of operations: nothing
 * touches the original until the copy back is complete and the right size.
 */

import { appendFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localHost } from './node-host.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import {
  BACKUP_DIRECTORY,
  PromoteError,
  chooseScratch,
  promoteFromScratch,
  scratchPathFor,
  workingFolder
} from '@shared/plex/output.js'
import { isTemporaryName } from '@shared/temporary.js'
import type { RepairHost } from '@shared/host.js'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-scratch-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const settings = (patch: Partial<typeof DEFAULT_SETTINGS> = {}) => ({ ...DEFAULT_SETTINGS, ...patch })

describe('scratchPathFor', () => {
  it('tells two files with the same name apart, because one folder holds them all', () => {
    const host = localHost()
    const first = scratchPathFor('/library/Dexter/S01E01.mkv', '/scratch', host)
    const second = scratchPathFor('/library/Fargo/S01E01.mkv', '/scratch', host)
    expect(first).not.toBe(second)
    expect(host.paths.dirname(first)).toBe('/scratch')
    expect(host.paths.dirname(second)).toBe('/scratch')
  })

  it('is the same name every time for the same job, so a scan can be told to spare it', () => {
    const host = localHost()
    expect(scratchPathFor('/library/Dexter/S01E01.mkv', '/scratch', host)).toBe(
      scratchPathFor('/library/Dexter/S01E01.mkv', '/scratch', host)
    )
  })

  it('carries the name a sweep recognises, so a crash does not leave it for ever', () => {
    const path = scratchPathFor('/library/Dexter/S01E01.mkv', '/scratch', localHost())
    expect(isTemporaryName(path)).toBe(true)
  })
})

/**
 * A host that answers about volumes however the test says, and nothing else.
 *
 * `volume` is asked about the folder a path is in, as every real host's is,
 * so the keys here are folders. `missing` names folders that do not exist, so
 * the walk up to a folder that does can be exercised.
 */
function hostWithVolumes(
  devices: Record<string, number | undefined>,
  options: { kind?: 'local' | 'remote'; missing?: string[] } = {}
): RepairHost {
  const local = localHost()
  const longestFirst = Object.entries(devices).sort(([a], [b]) => b.length - a.length)
  return {
    ...local,
    kind: options.kind ?? 'local',
    exists: async (path: string) => !(options.missing ?? []).includes(path),
    volume: async (path: string) => {
      const folder = path.slice(0, path.lastIndexOf('/')) || '/'
      // A real host reads the device id with stat, so a folder that is not
      // there yet has no device — which is the whole reason for the walk up.
      if ((options.missing ?? []).includes(folder)) return { kind: 'unknown' as const }
      const entry = longestFirst.find(
        ([prefix]) => prefix === '/' || folder === prefix || folder.startsWith(`${prefix}/`)
      )
      return { kind: 'unknown' as const, device: entry?.[1] }
    },
    mkdirp: async () => undefined
  } as unknown as RepairHost
}

describe('chooseScratch', () => {
  it('is off by default', async () => {
    expect(await chooseScratch('/library/Film.mkv', settings(), localHost())).toEqual({ refusal: 'off' })
  })

  it('uses the folder when it is on another volume from the destination', async () => {
    const host = hostWithVolumes({ '/scratch': 1, '/library': 2 })
    expect(await chooseScratch('/library/Film.mkv', settings({ scratchDirectory: '/scratch' }), host)).toEqual({
      directory: '/scratch'
    })
  })

  /*
   * This used to be a refusal, on the grounds that staging somewhere that
   * shares a volume with the destination buys a second write of the film.
   * It did, while promotion was always a byte copy. Promotion renames when
   * it can now, so the second write is not there to save — and the temp
   * folder is used, which is what setting one asks for.
   */
  it('uses a folder on the same volume, now that promoting it is a rename', async () => {
    const host = hostWithVolumes({ '/': 1 })
    expect(await chooseScratch('/library/Film.mkv', settings({ scratchDirectory: '/scratch' }), host)).toEqual({
      directory: '/scratch'
    })
  })

  it('uses it when the volumes cannot be compared, rather than ignoring a setting on a whole platform', async () => {
    // Windows reports no device id. Refusing on "we could not tell" would make
    // the setting silently do nothing there.
    const host = hostWithVolumes({ '/': undefined })
    expect(await chooseScratch('/library/Film.mkv', settings({ scratchDirectory: '/scratch' }), host)).toEqual({
      directory: '/scratch'
    })
  })

  it('refuses in remote mode, where the work already runs beside the files', async () => {
    const host = hostWithVolumes({ '/scratch': 1, '/library': 2 }, { kind: 'remote' })
    expect(await chooseScratch('/library/Film.mkv', settings({ scratchDirectory: '/scratch' }), host)).toEqual({
      refusal: 'remote'
    })
  })

  it('refuses a relative path, which names nothing certain', async () => {
    const host = hostWithVolumes({ '/library': 2 })
    expect(await chooseScratch('/library/Film.mkv', settings({ scratchDirectory: 'scratch' }), host)).toEqual({
      refusal: 'not-absolute'
    })
  })

  /*
   * The destination no longer enters into it at all. A folder that does not
   * exist yet used to need a walk up to one that did, so its volume could be
   * compared; there is nothing to compare now, and a first repair into a
   * per-film output folder is answered the same as any other.
   */
  it('does not care that the destination folder has not been made yet', async () => {
    const host = hostWithVolumes(
      { '/library': 1, '/library/Output': 1, '/scratch': 1 },
      { missing: ['/library/Output/Film (2020)'] }
    )
    expect(
      await chooseScratch('/library/Output/Film (2020)/Film.mkv', settings({ scratchDirectory: '/scratch' }), host)
    ).toEqual({ directory: '/scratch' })
  })

  it('refuses a folder it cannot make, and the repair goes on without it', async () => {
    const host = {
      ...hostWithVolumes({ '/scratch': 1, '/library': 2 }),
      mkdirp: async () => {
        throw new Error('EACCES')
      }
    } as unknown as RepairHost
    expect(await chooseScratch('/library/Film.mkv', settings({ scratchDirectory: '/scratch' }), host)).toEqual({
      refusal: 'unusable'
    })
  })
})

/**
 * A host on which the scratch folder is a different filesystem.
 *
 * Which is the case the feature is for, and the only one where promotion
 * moves any bytes: `rename` refuses across filesystems, and that refusal is
 * what sends `promoteFromScratch` down the copy path. Everything below that
 * is about what a copy does — how it reports progress, and what it puts
 * back when it fails — needs to be on this host to be testing anything.
 *
 * Renames that stay on one side still work, because moving the original
 * aside and into the backup folder are renames within the library.
 */
const separateVolumes = (host: RepairHost, scratch: string): RepairHost =>
  ({
    ...host,
    rename: async (from: string, to: string) => {
      if (from.startsWith(`${scratch}/`) !== to.startsWith(`${scratch}/`)) {
        throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' })
      }
      await host.rename(from, to)
    }
  }) as unknown as RepairHost

describe('promoteFromScratch', () => {
  /** A host that records every copy it is asked to make. */
  const recording = (host: RepairHost, copies: { from: string; to: string }[]): RepairHost =>
    ({
      ...host,
      copyFile: async (from: string, to: string) => {
        copies.push({ from, to })
        await host.copyFile(from, to)
      }
    }) as unknown as RepairHost

  /*
   * The case that used to be refused outright.
   *
   * A temp folder on the destination's own volume was turned down, because
   * promotion was a byte copy and staging there cost a second full write of
   * the film. It is a rename now, so staging costs nothing and the folder
   * somebody configured is used. Asserted as "no bytes moved", which is the
   * whole claim.
   */
  it('moves rather than copies when the scratch folder is on the same volume', async () => {
    const host = localHost()
    const scratch = join(dir, 'scratch')
    const library = join(dir, 'library')
    await host.mkdirp(scratch)
    await host.mkdirp(library)
    const source = join(library, 'Film.mkv')
    await writeFile(source, 'the original')
    const written = scratchPathFor(source, scratch, host)
    await writeFile(written, 'the repair')

    const copies: { from: string; to: string }[] = []
    const promoted = await promoteFromScratch(written, source, source, settings(), recording(host, copies))

    expect(copies).toEqual([])
    expect(promoted.finalPath).toBe(source)
    expect(await readFile(source, 'utf8')).toBe('the repair')
    // Nothing of it is left in the scratch folder.
    expect(await readdir(scratch)).toEqual([])
  })

  it('copies straight to the original’s own name, with no temporary beside it', async () => {
    const host = separateVolumes(localHost(), join(dir, 'scratch'))
    const scratch = join(dir, 'scratch')
    const library = join(dir, 'library')
    await host.mkdirp(scratch)
    await host.mkdirp(library)
    const source = join(library, 'Film.mkv')
    await writeFile(source, 'the original')
    const written = scratchPathFor(source, scratch, host)
    await writeFile(written, 'the repair')

    const copies: { from: string; to: string }[] = []
    const promoted = await promoteFromScratch(written, source, source, settings(), recording(host, copies))

    // The point of the change: one copy, and its destination is the real
    // filename. A copy to `.videofilefixer-…-Film.mkv` followed by a rename writes
    // the same bytes but puts a name on the share that is not the film's, and
    // costs a second pass over the directory on a volume that may refuse it.
    expect(copies).toHaveLength(1)
    expect(copies[0].to).toBe(source)
    expect(promoted.finalPath).toBe(source)
    expect(await readFile(source, 'utf8')).toBe('the repair')
  })

  it('moves the original into the backup folder before the copy starts', async () => {
    const host = separateVolumes(localHost(), join(dir, 'scratch'))
    const scratch = join(dir, 'scratch')
    const library = join(dir, 'library')
    await host.mkdirp(scratch)
    await host.mkdirp(library)
    const source = join(library, 'Film.mkv')
    await writeFile(source, 'the original')
    const written = scratchPathFor(source, scratch, host)
    await writeFile(written, 'the repair')

    // What the original's own name holds at the moment the copy begins.
    let nameWhenCopyStarted: string | undefined
    const watching = {
      ...host,
      copyFile: async (from: string, to: string) => {
        nameWhenCopyStarted = await readFile(source, 'utf8').catch(() => undefined)
        await host.copyFile(from, to)
      }
    } as unknown as RepairHost

    const promoted = await promoteFromScratch(written, source, source, settings(), watching)

    // Nothing was sitting at the name when the copy began: the original had
    // already been moved, so the copy never wrote over a film.
    expect(nameWhenCopyStarted).toBeUndefined()
    expect(promoted.backupPath).toBe(join(library, BACKUP_DIRECTORY, 'Film.mkv'))
    expect(await readFile(promoted.backupPath as string, 'utf8')).toBe('the original')
    expect(await readFile(source, 'utf8')).toBe('the repair')
    // The scratch folder is a fast disk with limited room; leaving a film in
    // it after the copy is how it fills up.
    expect(await readdir(scratch)).toEqual([])
  })

  it('moves the original aside and deletes it afterwards when backups are off', async () => {
    const host = separateVolumes(localHost(), join(dir, 'scratch'))
    const scratch = join(dir, 'scratch')
    const library = join(dir, 'library')
    await host.mkdirp(scratch)
    await host.mkdirp(library)
    const source = join(library, 'Film.mkv')
    await writeFile(source, 'the original')
    const written = scratchPathFor(source, scratch, host)
    await writeFile(written, 'the repair')

    let besideDuringCopy: string[] = []
    const watching = {
      ...host,
      copyFile: async (from: string, to: string) => {
        besideDuringCopy = await readdir(library)
        await host.copyFile(from, to)
      }
    } as unknown as RepairHost

    const promoted = await promoteFromScratch(written, source, source, settings({ keepBackups: false }), watching)

    // With no backup folder to move it into, the original still moves rather
    // than being written over — it is the only way back from a failed copy.
    expect(besideDuringCopy.filter((name) => isTemporaryName(name))).toHaveLength(1)
    expect(promoted.backupPath).toBeUndefined()
    expect(await readFile(source, 'utf8')).toBe('the repair')
    // …and it does not survive the repair.
    expect(await readdir(library)).toEqual(['Film.mkv'])
  })

  it('puts the original back under its own name when the copy fails', async () => {
    const host = separateVolumes(localHost(), join(dir, 'scratch'))
    const scratch = join(dir, 'scratch')
    const library = join(dir, 'library')
    await host.mkdirp(scratch)
    await host.mkdirp(library)
    const source = join(library, 'Film.mkv')
    await writeFile(source, 'the original')
    const written = scratchPathFor(source, scratch, host)
    await writeFile(written, 'the repair')

    const failing = {
      ...host,
      copyFile: async (_from: string, to: string) => {
        await writeFile(to, 'half a')
        throw new Error('Operation not permitted')
      }
    } as unknown as RepairHost

    await expect(promoteFromScratch(written, source, source, settings(), failing)).rejects.toThrow(
      /Operation not permitted/
    )

    // The original is back where it started, under its own name, and the
    // half-written copy is gone. The backup folder made for it goes too.
    expect(await readFile(source, 'utf8')).toBe('the original')
    expect(await readdir(library)).toEqual(['Film.mkv'])
    // The repair is still in the scratch folder for the caller to deal with.
    expect(await readFile(written, 'utf8')).toBe('the repair')
  })

  it('puts the original back when the copy fails and backups are off', async () => {
    const host = separateVolumes(localHost(), join(dir, 'scratch'))
    const scratch = join(dir, 'scratch')
    const library = join(dir, 'library')
    await host.mkdirp(scratch)
    await host.mkdirp(library)
    const source = join(library, 'Film.mkv')
    await writeFile(source, 'the original')
    const written = scratchPathFor(source, scratch, host)
    await writeFile(written, 'the repair')

    const failing = {
      ...host,
      copyFile: async () => {
        throw new Error('the share went away')
      }
    } as unknown as RepairHost

    await expect(
      promoteFromScratch(written, source, source, settings({ keepBackups: false }), failing)
    ).rejects.toThrow(/the share went away/)

    // Backups off is the case with no second copy anywhere, so losing the
    // original here would lose the film outright.
    expect(await readFile(source, 'utf8')).toBe('the original')
    expect(await readdir(library)).toEqual(['Film.mkv'])
    expect(await readFile(written, 'utf8')).toBe('the repair')
  })

  it('refuses a short copy and puts the original back', async () => {
    const host = separateVolumes(localHost(), join(dir, 'scratch'))
    const scratch = join(dir, 'scratch')
    const library = join(dir, 'library')
    await host.mkdirp(scratch)
    await host.mkdirp(library)
    const source = join(library, 'Film.mkv')
    await writeFile(source, 'the original')
    const written = scratchPathFor(source, scratch, host)
    await writeFile(written, 'the whole film')

    const truncating = {
      ...host,
      // A disk that fills up part way through, which is the failure this
      // check exists for: `cp` can stop short and the copy still "finishes".
      copyFile: async (_from: string, to: string) => {
        await writeFile(to, 'the whole')
      }
    } as unknown as RepairHost

    await expect(promoteFromScratch(written, source, source, settings(), truncating)).rejects.toThrow(
      /came up short/
    )
    expect(await readFile(source, 'utf8')).toBe('the original')
    expect(await readdir(library)).toEqual(['Film.mkv'])
    expect(await readFile(written, 'utf8')).toBe('the whole film')
  })

  it('says where both files are when the original cannot be put back either', async () => {
    const host = separateVolumes(localHost(), join(dir, 'scratch'))
    const scratch = join(dir, 'scratch')
    const library = join(dir, 'library')
    await host.mkdirp(scratch)
    await host.mkdirp(library)
    const source = join(library, 'Film.mkv')
    await writeFile(source, 'the original')
    const written = scratchPathFor(source, scratch, host)
    await writeFile(written, 'the repair')

    const stuck = {
      ...host,
      copyFile: async () => {
        throw new Error('the share went away')
      },
      rename: async (from: string, to: string) => {
        if (from.includes(BACKUP_DIRECTORY)) throw new Error('and it is still gone')
        await host.rename(from, to)
      }
    } as unknown as RepairHost

    // Nothing was deleted, so the error has to carry where everything is
    // rather than leaving the user to find a film in a hidden folder.
    const error = await promoteFromScratch(written, source, source, settings(), stuck).catch((e) => e)
    expect(error).toBeInstanceOf(PromoteError)
    expect(error.backupPath).toBe(join(library, BACKUP_DIRECTORY, 'Film.mkv'))
    expect(error.temporaryPath).toBe(written)
    expect(await readFile(error.backupPath, 'utf8')).toBe('the original')
  })

  it('does not move anything when the repair has a name of its own', async () => {
    const host = separateVolumes(localHost(), join(dir, 'scratch'))
    const scratch = join(dir, 'scratch')
    const library = join(dir, 'library')
    await host.mkdirp(scratch)
    await host.mkdirp(library)
    const source = join(library, 'Film.avi')
    const output = join(library, 'Film.mkv')
    await writeFile(source, 'the original')
    const written = scratchPathFor(output, scratch, host)
    await writeFile(written, 'the repair')

    let sourceDuringCopy: string | undefined
    const watching = {
      ...host,
      copyFile: async (from: string, to: string) => {
        sourceDuringCopy = await readFile(source, 'utf8').catch(() => undefined)
        await host.copyFile(from, to)
      }
    } as unknown as RepairHost

    const promoted = await promoteFromScratch(written, output, source, settings(), watching)

    // A different container means the two names cannot collide, so the
    // original stays exactly where it is until the copy has arrived whole.
    expect(sourceDuringCopy).toBe('the original')
    expect(promoted.finalPath).toBe(output)
    expect(await readFile(output, 'utf8')).toBe('the repair')
    expect(promoted.backupPath).toBe(join(library, BACKUP_DIRECTORY, 'Film.avi'))
  })

  it('leaves the original alone entirely when writing to an output folder', async () => {
    const host = separateVolumes(localHost(), join(dir, 'scratch'))
    const scratch = join(dir, 'scratch')
    const library = join(dir, 'library')
    const elsewhere = join(dir, 'repaired')
    await host.mkdirp(scratch)
    await host.mkdirp(library)
    const source = join(library, 'Film.mkv')
    const output = join(elsewhere, 'Film.mkv')
    await writeFile(source, 'the original')
    const written = scratchPathFor(output, scratch, host)
    await writeFile(written, 'the repair')

    const promoted = await promoteFromScratch(
      written,
      output,
      source,
      settings({ outputPlacement: 'output-dir' }),
      host
    )

    expect(promoted.finalPath).toBe(output)
    expect(promoted.backupPath).toBeUndefined()
    expect(await readFile(source, 'utf8')).toBe('the original')
    expect(await readdir(library)).toEqual(['Film.mkv'])
  })

  it('reports how much has been copied, so a long copy does not look like a hang', { timeout: 20_000 }, async () => {
    const host = separateVolumes(localHost(), join(dir, 'scratch'))
    const scratch = join(dir, 'scratch')
    const library = join(dir, 'library')
    await host.mkdirp(scratch)
    await host.mkdirp(library)
    const source = join(library, 'Film.mkv')
    await writeFile(source, 'x')
    const written = scratchPathFor(source, scratch, host)
    await writeFile(written, 'x'.repeat(4000))

    // A copy that takes its time, as one across a share does. The watcher
    // polls the destination once a second, so a copy has to outlive a poll
    // for there to be anything to report.
    const slow = {
      ...host,
      copyFile: async (_from: string, to: string) => {
        for (let sent = 0; sent < 4000; sent += 1000) {
          await appendFile(to, 'x'.repeat(1000))
          await new Promise((resolve) => setTimeout(resolve, 800))
        }
      }
    } as unknown as RepairHost

    const seen: number[] = []
    await promoteFromScratch(written, source, source, settings(), slow, (copied) => seen.push(copied))

    expect(seen.length).toBeGreaterThan(0)
    // Never more than the file, and never going backwards.
    expect(seen.every((bytes) => bytes > 0 && bytes <= 4000)).toBe(true)
    expect([...seen].sort((a, b) => a - b)).toEqual(seen)
  })

  it('stops watching the moment the copy is done, rather than sleeping out the poll', async () => {
    const host = separateVolumes(localHost(), join(dir, 'scratch'))
    const scratch = join(dir, 'scratch')
    const library = join(dir, 'library')
    await host.mkdirp(scratch)
    await host.mkdirp(library)
    const source = join(library, 'Film.mkv')
    await writeFile(source, 'the original')
    const written = scratchPathFor(source, scratch, host)
    await writeFile(written, 'small')

    // A poll every second that was waited out would add a second to every
    // repair that uses a scratch folder, for nothing.
    const started = Date.now()
    await promoteFromScratch(written, source, source, settings(), host, () => undefined)
    expect(Date.now() - started).toBeLessThan(500)
  })
})

describe('the order of operations, end to end', () => {
  it('writes to the scratch folder, moves the original to the backup folder, then copies into its place', async () => {
    const host = separateVolumes(localHost(), join(dir, 'scratch'))
    const scratch = join(dir, 'scratch')
    const library = join(dir, 'library')
    await host.mkdirp(scratch)
    await host.mkdirp(library)
    const source = join(library, 'Film.mkv')
    await writeFile(source, 'the original')

    // 1. the repair is written into the scratch folder
    const written = scratchPathFor(source, scratch, host)
    await writeFile(written, 'the repair')
    expect(await readFile(source, 'utf8')).toBe('the original')

    const order: string[] = []
    const narrating = {
      ...host,
      rename: async (from: string, to: string) => {
        // After the rename, so the cross-volume attempt promotion makes
        // before falling back to a copy is not recorded as a move: it threw
        // and nothing went anywhere. That it is attempted at all is the
        // subject of the same-volume test above.
        await host.rename(from, to)
        order.push(`rename ${from.includes(BACKUP_DIRECTORY) ? 'from' : 'to'} the backup folder`)
      },
      copyFile: async (from: string, to: string) => {
        order.push(to === source ? 'copy onto the original’s name' : `copy to ${to}`)
        await host.copyFile(from, to)
      }
    } as unknown as RepairHost

    const promoted = await promoteFromScratch(written, source, source, settings(), narrating)

    // 2. the original is renamed into the backup folder, 3. the new version
    // is copied directly to where the original was, under its own name.
    expect(order).toEqual(['rename to the backup folder', 'copy onto the original’s name'])
    expect(promoted.finalPath).toBe(source)
    expect(await readFile(source, 'utf8')).toBe('the repair')
    // 4. the backup is kept, for the retention rules to deal with later.
    expect(promoted.backupPath).toBe(join(library, BACKUP_DIRECTORY, 'Film.mkv'))
    expect(await readFile(promoted.backupPath as string, 'utf8')).toBe('the original')
    expect(await readdir(scratch)).toEqual([])
  })

  it('keeps no backup when none is configured', async () => {
    const host = separateVolumes(localHost(), join(dir, 'scratch'))
    const scratch = join(dir, 'scratch')
    const library = join(dir, 'library')
    await host.mkdirp(scratch)
    await host.mkdirp(library)
    const source = join(library, 'Film.mkv')
    await writeFile(source, 'the original')

    const written = scratchPathFor(source, scratch, host)
    await writeFile(written, 'the repair')
    const promoted = await promoteFromScratch(written, source, source, settings({ keepBackups: false }), host)

    expect(promoted.backupPath).toBeUndefined()
    expect(await readFile(source, 'utf8')).toBe('the repair')
    expect(await readdir(library)).toEqual(['Film.mkv'])
    expect(await readdir(scratch)).toEqual([])
  })
})

/**
 * Where a large working file goes.
 *
 * This used to be a different question from where the output is staged, and
 * the difference cost two seventeen-minute failures. `chooseScratch` refused
 * a temp folder on the destination's own volume — correctly, while promoting
 * out of it was a byte copy — and the Dolby Vision conversion read that
 * refusal as "there is no temp folder" and fell back to the folder the
 * *source* was in. The source was a watch folder on an SMB share, so the app
 * wrote a 38 GB working file over the network into the one place it promises
 * never to write.
 *
 * The two questions have since become one. Promotion renames when it can, so
 * there is nothing for the output to save by being staged elsewhere, and both
 * answers are now simply "the temp folder, if there is a usable one". These
 * hold them to agreeing.
 */
describe('where a working file goes, as against where the output is staged', () => {
  it('uses the temp folder when the destination is on the same volume', async () => {
    const host = localHost()
    const inside = join(dir, 'out.mkv')
    const where = settings({ scratchDirectory: dir })

    // The destination is inside the temp folder itself, so certainly the
    // same volume. This is the user's own configuration: output placement
    // in-place, temp folder and destination both the one Desktop folder.
    expect(await chooseScratch(inside, where, host)).toEqual({ directory: dir })
    expect(await workingFolder(where, host)).toBe(dir)
  })

  it('gives the same answer as chooseScratch, whatever the destination', async () => {
    const host = localHost()
    for (const scratchDirectory of [dir, '', 'relative/path']) {
      const where = settings({ scratchDirectory })
      expect(await workingFolder(where, host)).toBe((await chooseScratch('/elsewhere/Film.mkv', where, host)).directory)
    }
  })

  it('refuses the same things chooseScratch refuses about the folder itself', async () => {
    const host = localHost()
    expect(await workingFolder(settings({ scratchDirectory: '' }), host)).toBeUndefined()
    expect(await workingFolder(settings({ scratchDirectory: 'relative/path' }), host)).toBeUndefined()
  })

  it('declines when the work is not running on this machine', async () => {
    // A pipeline of two programs only runs locally, so a local temp folder
    // is no use to a repair happening somewhere else.
    const remote = { ...localHost(), kind: 'ssh' } as unknown as RepairHost
    expect(await workingFolder(settings({ scratchDirectory: dir }), remote)).toBeUndefined()
  })

  it('still answers when the destination is on a different volume', async () => {
    // The ordinary case, where chooseScratch says yes too.
    const host = localHost()
    const where = settings({ scratchDirectory: dir })
    expect(await workingFolder(where, host)).toBe(dir)
  })
})
