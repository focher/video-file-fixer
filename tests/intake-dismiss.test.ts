/**
 * Dismissing an arrival, and letting the dismissal go.
 *
 * "Dismiss" used to mean "drop this row and remember the size the file had",
 * which is a statement about a file's size rather than about the file: a
 * download dismissed while it was still arriving came straight back as soon
 * as it grew, and a restart brought back everything that had been dismissed
 * since the last one. Both of those are the opposite of what the word means.
 *
 * So a dismissal is now its own small, durable fact — and it is let go of at
 * exactly one moment: when the file it is about is no longer in a watched
 * folder. At that point there is nothing left to decline. Holding it any
 * longer would mean a file arriving at the same path next year was refused by
 * a decision nobody remembers making.
 *
 * Nothing here probes anything, so none of it needs ffmpeg.
 */

import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localHost } from './node-host.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { IntakeRun, type Dismissal } from '@shared/intake/run.js'
import { isDismissed } from '@shared/intake/types.js'
import type { IntakeItem } from '@shared/intake/types.js'
import type { AppSettings } from '@shared/types.js'
import type { HttpReply } from '@shared/providers/http.js'

let dir: string
let watch: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-dismiss-'))
  watch = join(dir, 'downloads')
  await mkdir(watch, { recursive: true })
})

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

function settings(patch: Partial<AppSettings> = {}): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    intakeEnabled: true,
    intakeWatchFolders: [watch],
    intakeMoviesRoot: join(dir, 'Movies'),
    intakeSeriesRoot: join(dir, 'TV Shows'),
    intakeQuietSeconds: 0,
    // Nothing is set up to claim a download and nothing may be taken on the
    // quiet period, so every arrival sits at `waiting` and no file is read.
    intakeTakeUnclaimed: false,
    ...patch
  }
}

const nothingAnswers = async (): Promise<HttpReply> => ({ status: 404, text: '{}' })

interface Kit {
  run: IntakeRun
  items: () => IntakeItem[]
  dismissals: () => Dismissal[]
  handled: { path: string; sizeBytes: number }[]
}

function kitFor(appSettings: AppSettings, remembered: readonly Dismissal[] = []): Kit {
  let saved: Dismissal[] = [...remembered]
  const handled: { path: string; sizeBytes: number }[] = []
  const run = new IntakeRun({
    settings: appSettings,
    host: localHost(),
    ffprobePath: 'ffprobe-that-is-never-run',
    fetch: nothingAnswers,
    convert: () => undefined,
    onItems: () => undefined,
    onHandled: (path, sizeBytes) => handled.push({ path, sizeBytes }),
    onDismissals: (entries) => {
      saved = [...entries]
    }
  })
  run.rememberDismissed(remembered)
  return { run, items: () => run.items(), dismissals: () => saved, handled }
}

/** One arrival. The bytes are not a film and never need to be. */
async function arrive(name: string, contents = 'not really a film'): Promise<string> {
  const path = join(watch, name)
  await writeFile(path, contents)
  return path
}

describe('dismissing an arrival', () => {
  it('keeps the row, marked, rather than making it disappear', async () => {
    await arrive('some.release.mkv')
    const kit = kitFor(settings())
    await kit.run.round()

    const [found] = kit.items()
    expect(found).toBeDefined()
    await kit.run.discard(found!.id)

    const [after] = kit.items()
    expect(after, 'the row stays, so the filter has something to show').toBeDefined()
    expect(isDismissed(after!)).toBe(true)
    expect(after!.stage, 'where it had got to is not overwritten').toBe('waiting')
  })

  it('writes the dismissal down, so a restart does not undo it', async () => {
    const path = await arrive('some.release.mkv')
    const kit = kitFor(settings())
    await kit.run.round()
    await kit.run.discard(kit.items()[0]!.id)

    expect(kit.dismissals().map((entry) => entry.path)).toEqual([path])

    // A second session, seeded the way the bridge seeds one.
    const next = kitFor(settings(), kit.dismissals())
    await next.run.round()
    const [item] = next.items()
    expect(item, 'the file is still there, so there is still a row').toBeDefined()
    expect(isDismissed(item!), 'and it is still dismissed').toBe(true)
  })

  /*
   * The bug this replaced. A torrent dismissed at four gigabytes was recorded
   * as "dealt with, at four gigabytes"; it reached five a minute later, which
   * read as a different file, and it was offered again.
   */
  it('stays dismissed when the file goes on growing', async () => {
    const path = await arrive('still.downloading.mkv', 'a')
    const kit = kitFor(settings())
    await kit.run.round()
    await kit.run.discard(kit.items()[0]!.id)

    await writeFile(path, 'a much longer run of bytes than before')
    await kit.run.round()

    const items = kit.items()
    expect(items).toHaveLength(1)
    expect(isDismissed(items[0]!)).toBe(true)
  })

  it('is lifted by hand, and the row carries on from where it was', async () => {
    await arrive('some.release.mkv')
    const kit = kitFor(settings())
    await kit.run.round()
    await kit.run.discard(kit.items()[0]!.id)
    await kit.run.restore(kit.items()[0]!.id)

    expect(isDismissed(kit.items()[0]!)).toBe(false)
    expect(kit.dismissals(), 'and nothing is left written down').toEqual([])
  })

  it('is lifted by asking for a rescan, rather than quietly outranking it', async () => {
    await arrive('some.release.mkv')
    const kit = kitFor(settings())
    await kit.run.round()
    await kit.run.discard(kit.items()[0]!.id)
    await kit.run.retry(kit.items()[0]!.id)

    expect(isDismissed(kit.items()[0]!)).toBe(false)
    expect(kit.dismissals()).toEqual([])
  })
})

describe('letting a dismissal go', () => {
  it('forgets it once the file is no longer in the watched folder', async () => {
    const path = await arrive('some.release.mkv')
    const kit = kitFor(settings())
    await kit.run.round()
    await kit.run.discard(kit.items()[0]!.id)
    expect(kit.dismissals()).toHaveLength(1)

    await unlink(path)
    await kit.run.round()

    expect(kit.dismissals(), 'nothing left to decline').toEqual([])
    expect(kit.items(), 'and no row either').toEqual([])
  })

  it('forgets it when the folder it was in stops being watched', async () => {
    const other = join(dir, 'elsewhere')
    await mkdir(other, { recursive: true })
    await arrive('some.release.mkv')
    const kit = kitFor(settings())
    await kit.run.round()
    await kit.run.discard(kit.items()[0]!.id)

    kit.run.settingsChanged(settings({ intakeWatchFolders: [other] }))
    await kit.run.round()

    expect(kit.dismissals()).toEqual([])
  })

  /*
   * The one that matters most, because getting it wrong is silent. An
   * unmounted share lists as nothing at all, which looks exactly like a
   * folder somebody emptied — and forgetting every dismissal in it would mean
   * the whole lot came back the moment the share did.
   */
  it('keeps it when the folder could not be read at all', async () => {
    await arrive('some.release.mkv')
    const kit = kitFor(settings())
    await kit.run.round()
    await kit.run.discard(kit.items()[0]!.id)

    // The share goes away: the folder itself no longer exists, so listing it
    // throws rather than coming back empty.
    await rm(watch, { recursive: true, force: true })
    await kit.run.round()

    expect(kit.dismissals(), 'a share that did not answer is not a share that is empty').toHaveLength(1)
  })
})
