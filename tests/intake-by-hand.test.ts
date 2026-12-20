/**
 * Finishing by hand what the automatic pass could not.
 *
 * Most of what sits in the hold list is there for one reason: nothing could
 * say what the file was. Radarr had no download at that path and the name it
 * arrived under matched nothing, so it was never converted at all — and until
 * there was a way to say "this is Dune", the only answer was to rename the
 * file on disk and wait for the next round.
 *
 * So: the library's own metadata screen, pointed at the arrival, and then a
 * conversion that produces the m4v the rules want and parks it in the hold
 * folder. What these assert hardest is the part that is easy to get wrong —
 * **the source is still never touched**, and a conversion somebody asked for
 * is never filed into the library on their behalf, however well it passes.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localHost } from './node-host.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { probeFile } from '@shared/plex/probe.js'
import { RepairRunner } from '@shared/plex/runner.js'
import { IntakeRun, describeTags, looksLikeEpisodeTags, type Dismissal } from '@shared/intake/run.js'
import type { IntakeItem } from '@shared/intake/types.js'
import { isSettled } from '@shared/intake/types.js'
import type { AppSettings, Job, MetadataEdit } from '@shared/types.js'
import type { HttpReply } from '@shared/providers/http.js'

const execFileAsync = promisify(execFile)

function which(binary: string): string | undefined {
  for (const dir of [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin']) {
    if (dir && existsSync(join(dir, binary))) return join(dir, binary)
  }
  return undefined
}

const FFMPEG = which('ffmpeg')
const FFPROBE = which('ffprobe')
const enabled = Boolean(FFMPEG && FFPROBE)

let dir: string
let watch: string
let movies: string
let series: string
let hold: string

beforeEach(async () => {
  if (!enabled) return
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-byhand-'))
  watch = join(dir, 'downloads')
  movies = join(dir, 'library', 'Movies')
  series = join(dir, 'library', 'TV Shows')
  hold = join(dir, 'hold')
  for (const folder of [watch, movies, series]) await mkdir(folder, { recursive: true })
})

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

/** An arrival whose name says nothing anything could look up. */
async function arrive(folder: string, name: string, extra: string[] = []): Promise<string> {
  await mkdir(folder, { recursive: true })
  const path = join(folder, name)
  await execFileAsync(
    FFMPEG!,
    [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      '-metadata:s:v:0', 'language=eng', '-metadata:s:a:0', 'language=eng',
      ...extra,
      '-y', path
    ],
    { timeout: 120_000 }
  )
  return path
}

/** The same, with a second audio track to take away again. */
async function arriveWithTwoAudio(folder: string, name: string): Promise<string> {
  await mkdir(folder, { recursive: true })
  const path = join(folder, name)
  await execFileAsync(
    FFMPEG!,
    [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1',
      '-map', '0:v:0', '-map', '1:a:0', '-map', '2:a:0',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      '-metadata:s:v:0', 'language=eng',
      '-metadata:s:a:0', 'language=eng',
      '-metadata:s:a:1', 'language=fra',
      '-y', path
    ],
    { timeout: 120_000 }
  )
  return path
}

/** An arrival in a codec no stream copy can rescue. */
async function arriveAsMpeg4(folder: string, name: string): Promise<string> {
  await mkdir(folder, { recursive: true })
  const path = join(folder, name)
  await execFileAsync(
    FFMPEG!,
    [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:v', 'mpeg4', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      '-metadata:s:v:0', 'language=eng', '-metadata:s:a:0', 'language=eng',
      '-y', path
    ],
    { timeout: 120_000 }
  )
  return path
}

function settings(patch: Partial<AppSettings> = {}): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    intakeEnabled: true,
    intakeWatchFolders: [watch],
    intakeMoviesRoot: movies,
    intakeSeriesRoot: series,
    intakeHoldFolder: hold,
    intakeQuietSeconds: 0,
    // Plex's own spelling, named here rather than taken from the defaults:
    // these tests are about where a file lands, not about which pattern
    // ships, and the two should not be able to break each other.
    movieTemplate: '{title} ({year})',
    episodeTemplate: '{show} - S{season}E{episode} - {title}',
    intakeTakeUnclaimed: true,
    ...patch
  }
}

/** Nothing on the network knows anything: the case this feature is for. */
const knowsNothing = async (): Promise<HttpReply> => ({ status: 404, text: '{}' })

interface Harness {
  run: IntakeRun
  settle: () => Promise<IntakeItem[]>
  /** The dismissal list as the app would have written it down. */
  dismissals: () => readonly Dismissal[]
}

function harness(appSettings: AppSettings): Harness {
  const host = localHost()
  let written: readonly Dismissal[] = []
  let run!: IntakeRun
  const runner = new RepairRunner(
    { ffmpegPath: FFMPEG!, ffprobePath: FFPROBE! },
    1,
    (job: Job) => run?.noteJob(job),
    host
  )
  run = new IntakeRun({
    settings: appSettings,
    host,
    ffprobePath: FFPROBE!,
    fetch: knowsNothing,
    convert: (result, convertSettings, mode) => runner.enqueue({ result, settings: convertSettings, mode }),
    onItems: () => undefined,
    onHandled: () => undefined,
    onDismissals: (entries) => {
      written = entries
    }
  })

  const settle = async (): Promise<IntakeItem[]> => {
    for (let attempt = 0; attempt < 150; attempt++) {
      await run.round()
      const items = run.items()
      if (items.length > 0 && items.every((item) => isSettled(item.stage))) return items
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw new Error(`nothing settled: ${run.items().map((one) => `${one.stage} ${one.note}`).join(' | ')}`)
  }
  return { run, settle, dismissals: () => written }
}

/** An arrival nothing can identify, held, ready for somebody to say what it is. */
async function heldUnknown(kit: Harness, name = 'what.even.is.this.mkv'): Promise<IntakeItem> {
  await arrive(join(watch, 'unknown'), name)
  const [item] = await kit.settle()
  expect(item!.stage, item!.note).toBe('held')
  return item!
}

/* ------------------------------------------------------------------ *
 * Reading tags somebody set
 * ------------------------------------------------------------------ */

describe('what a set of hand-written tags describes', () => {
  it('is an episode when it has a series and a season', () => {
    expect(looksLikeEpisodeTags({ show: 'Barry', season_number: '1', episode_id: '8' })).toBe(true)
  })

  /*
   * A season on its own is not an episode, and neither is a series name on
   * its own. Either way the episode template could not be filled in, so
   * calling it an episode would only move the refusal somewhere less clear.
   */
  it('is not an episode when half of that is missing', () => {
    expect(looksLikeEpisodeTags({ show: 'Barry' })).toBe(false)
    expect(looksLikeEpisodeTags({ season_number: '1' })).toBe(false)
    expect(looksLikeEpisodeTags({ title: 'Dune', date: '2021-09-15' })).toBe(false)
  })

  it('reads back the way the list will show it', () => {
    expect(describeTags({ title: 'Dune', date: '2021-09-15' })).toBe('Dune (2021)')
    expect(describeTags({ show: 'Barry', season_number: '1', episode_id: '8', title: 'berkman > block' })).toBe(
      'Barry S1E8 — berkman > block'
    )
  })

  it('has nothing to say about tags with no title at all', () => {
    expect(describeTags({})).toBe('')
  })
})

/* ------------------------------------------------------------------ *
 * The passage
 * ------------------------------------------------------------------ */

describe.runIf(enabled)('an arrival finished by hand', () => {
  it('converts it into the hold folder under the name the details give it', async () => {
    const kit = harness(settings())
    const item = await heldUnknown(kit)
    const source = item.sourcePath
    const before = await stat(source)

    await kit.run.identifyBy(item.id, { tags: { title: 'Dune', date: '2021-09-15' } })
    await kit.run.process(item.id)
    const [done] = await kit.settle()

    expect(done!.stage, done!.note).toBe('held')
    const written = done!.writtenTo!
    expect(written).toBe(join(hold, 'Dune (2021).m4v'))
    expect(existsSync(written)).toBe(true)

    const probed = await probeFile(written, { ffprobePath: FFPROBE!, host: localHost() })
    expect(probed.container).toBe('mp4')
    expect(probed.tags.title ?? probed.tags.TITLE).toBe('Dune')

    /* The rule the whole feature rests on, and the one it would be easiest to break here. */
    const after = await stat(source)
    expect(existsSync(source)).toBe(true)
    expect(after.size).toBe(before.size)
    expect(after.mtimeMs).toBe(before.mtimeMs)
  }, 180_000)

  /*
   * The point of the hold folder. Somebody asked for a file, not for a
   * filing — and the reason they are doing this by hand is usually that the
   * automatic pass got it wrong, so putting it straight into the library
   * would be the same mistake with a better name on it.
   */
  it('does not put it in the library, however well it passes', async () => {
    const kit = harness(settings())
    const item = await heldUnknown(kit)
    await kit.run.identifyBy(item.id, { tags: { title: 'Dune', date: '2021-09-15' } })
    await kit.run.process(item.id)
    const [done] = await kit.settle()

    expect(done!.stage).toBe('held')
    expect(done!.writtenTo!.startsWith(hold)).toBe(true)
    expect(await readdir(movies)).toEqual([])
  }, 180_000)

  /*
   * Dealt with, and written down as dealt with.
   *
   * The source stays in the watch folder — it is not ours to move — so
   * without this the next restart finds an untouched file nothing has a
   * record of and offers it again, and the person who already converted it
   * gets to convert it twice. Placing a file records it the same way; this is
   * the other ending, and it used to record nothing at all.
   */
  it('writes the source onto the dismissal list, so it is not offered again', async () => {
    const kit = harness(settings())
    const item = await heldUnknown(kit)
    await kit.run.identifyBy(item.id, { tags: { title: 'Dune', date: '2021-09-15' } })
    await kit.run.process(item.id)
    const [done] = await kit.settle()

    expect(done!.stage).toBe('held')
    expect(done!.dismissedAt, 'the row says so').toBeDefined()
    expect(kit.dismissals().map((one) => one.path), 'and so does the list').toEqual([item.sourcePath])
    expect(done!.log.map((note) => note.text).join(' ')).toContain('hold folder')
  }, 180_000)

  /*
   * The dismissal is about the source, and placing the converted file is the
   * opposite of leaving it alone. Left in place it would outrank the record
   * of a file that is now in the library, and the row would come back after a
   * restart saying it had been dismissed.
   */
  it('lifts that dismissal when the held file is placed anyway', async () => {
    const kit = harness(settings())
    const item = await heldUnknown(kit)
    await kit.run.identifyBy(item.id, { tags: { title: 'Dune', date: '2021-09-15' } })
    await kit.run.process(item.id)
    const [held] = await kit.settle()
    expect(kit.dismissals()).toHaveLength(1)

    await kit.run.release(held!.id)
    const [placed] = await kit.settle()

    expect(placed!.stage).toBe('done')
    expect(placed!.dismissedAt).toBeUndefined()
    expect(kit.dismissals()).toEqual([])
  }, 180_000)

  it('says it passed the rules, rather than leaving “held” to be read as broken', async () => {
    const kit = harness(settings())
    const item = await heldUnknown(kit)
    await kit.run.identifyBy(item.id, { tags: { title: 'Dune', date: '2021-09-15' } })
    await kit.run.process(item.id)
    const [done] = await kit.settle()
    expect(done!.heldFor?.[0]).toContain('passes the rules')
  }, 180_000)

  it('parks an episode under the hold folder too, named by the episode pattern', async () => {
    const kit = harness(settings())
    const item = await heldUnknown(kit, 'some.show.mkv')
    await kit.run.identifyBy(item.id, {
      tags: { show: 'Barry', season_number: '1', episode_id: '8', episode_sort: '8', title: 'know your truth' }
    })
    await kit.run.process(item.id)
    const [done] = await kit.settle()

    expect(done!.stage, done!.note).toBe('held')
    expect(done!.writtenTo).toBe(join(hold, 'Barry - S1E8 - know your truth.m4v'))
    expect(existsSync(done!.writtenTo!)).toBe(true)
  }, 180_000)

  /*
   * With no hold folder set, a held file is parked beside the library it
   * would have joined. An episode identified by hand has no match to read
   * that from — only the tags somebody typed — and reading it wrongly parks
   * the episode under the films root, where nobody would think to look.
   */
  it('parks a hand-identified episode beside the series library when no hold folder is set', async () => {
    const kit = harness(settings({ intakeHoldFolder: '' }))
    const item = await heldUnknown(kit, 'some.show.mkv')
    await kit.run.identifyBy(item.id, {
      tags: { show: 'Barry', season_number: '1', episode_id: '8', episode_sort: '8', title: 'know your truth' }
    })
    await kit.run.process(item.id)
    const [done] = await kit.settle()

    expect(done!.stage, done!.note).toBe('held')
    expect(done!.writtenTo).toBe(
      join(series, '.videofilefixer-hold', 'Barry - S1E8 - know your truth.m4v')
    )
  }, 180_000)

  /*
   * Watch folders can be set to lossless conversions only, so that nothing
   * starts an eight-hour encode at four in the morning unasked. A conversion
   * somebody is standing in front of asking for is asked, and it was asked
   * for a file that passes the rules — which for a codec no remux can fix
   * means re-encoding it.
   */
  it('re-encodes when the rules need it, even where the automatic pass would not', async () => {
    const kit = harness(settings({ intakeMode: 'safe-remux' }))
    await arriveAsMpeg4(join(watch, 'unknown'), 'old.codec.mkv')
    const [arrived] = await kit.settle()

    // The automatic pass got as far as holding it: nothing could name it.
    expect(arrived!.stage).toBe('held')

    await kit.run.identifyBy(arrived!.id, { tags: { title: 'Dune', date: '2021-09-15' } })
    await kit.run.process(arrived!.id)
    const [done] = await kit.settle()

    expect(done!.stage, done!.note).toBe('held')
    // Re-encoded to whatever the rules ask for, which is not what it arrived as.
    const out = await probeFile(done!.writtenTo!, { ffprobePath: FFPROBE!, host: localHost() })
    expect(out.streams.find((stream) => stream.kind === 'video')?.codec).not.toBe('mpeg4')
    expect(done!.heldFor?.[0]).toContain('passes the rules')
  }, 180_000)

  /*
   * A track the viewer said to drop is a track they do not want in the file
   * they are about to keep. The conversion is the only chance to honour that,
   * since nothing will touch the source and the hold copy is the output.
   */
  it('honours a track the viewer removed on the metadata screen', async () => {
    const kit = harness(settings())
    await arriveWithTwoAudio(join(watch, 'unknown'), 'two.audio.mkv')
    const [item] = await kit.settle()

    const probed = await probeFile(item!.sourcePath, { ffprobePath: FFPROBE!, host: localHost() })
    const audio = probed.streams.filter((stream) => stream.kind === 'audio')
    expect(audio).toHaveLength(2)
    const french = audio.find((stream) => stream.language !== 'eng')
    expect(french, JSON.stringify(audio)).toBeDefined()

    const edit: MetadataEdit = {
      tags: { title: 'Dune', date: '2021-09-15' },
      tracks: { [french!.index]: { remove: true } }
    }
    await kit.run.identifyBy(item!.id, edit)
    await kit.run.process(item!.id)
    const [done] = await kit.settle()

    const out = await probeFile(done!.writtenTo!, { ffprobePath: FFPROBE!, host: localHost() })
    const left = out.streams.filter((stream) => stream.kind === 'audio')
    expect(left).toHaveLength(1)
    expect(left[0]!.language).toBe('eng')
  }, 180_000)
})

/* ------------------------------------------------------------------ *
 * Refusing, and saying why
 * ------------------------------------------------------------------ */

describe.runIf(enabled)('a conversion that cannot be asked for yet', () => {
  it('refuses when nothing has said what the file is', async () => {
    const kit = harness(settings())
    const item = await heldUnknown(kit)
    await kit.run.process(item.id)

    const after = kit.run.items()[0]!
    expect(after.stage).toBe('held')
    expect(after.log.at(-1)?.text).toContain('Nothing says what this file is')
  }, 180_000)

  /*
   * A title is what the film template is made of. Converting under the name
   * it arrived with is exactly what the whole intake refuses to do, and doing
   * it here because somebody pressed a button would be no better.
   */
  it('refuses when the details cannot fill the naming pattern', async () => {
    const kit = harness(settings())
    const item = await heldUnknown(kit)
    await kit.run.identifyBy(item.id, { tags: { date: '2021-09-15' } })
    await kit.run.process(item.id)

    const after = kit.run.items()[0]!
    expect(after.stage).toBe('held')
    expect(after.log.at(-1)?.text).toContain('cannot be named yet')
  }, 180_000)

  it('records what was said without writing anything to the file', async () => {
    const kit = harness(settings())
    const item = await heldUnknown(kit)
    const before = await stat(item.sourcePath)

    await kit.run.identifyBy(item.id, { tags: { title: 'Dune', date: '2021-09-15' } })

    const after = kit.run.items()[0]!
    expect(after.edit?.tags?.title).toBe('Dune')
    expect(after.log.at(-1)?.text).toContain('Dune (2021)')
    const unchanged = await stat(item.sourcePath)
    expect(unchanged.size).toBe(before.size)
    expect(unchanged.mtimeMs).toBe(before.mtimeMs)
  }, 180_000)
})
