/**
 * Where an arrival's picture is looked for, and who it can be looked up as.
 *
 * Two faults, both of which made the artwork ladder do nothing for exactly
 * the files somebody is sitting in front of.
 *
 * The folder. A file bound for the hold folder had the hold folder read as
 * its neighbourhood — this app's own scratch space, the one place in the tree
 * guaranteed to hold nothing of the kind. Where a file *belongs* is a fact
 * about the file, so the lookup now reads the folder under "Films go in" or
 * "Series go in" that the templates name for its tags, whether or not this
 * run is going to file it there.
 *
 * The title. Every rung but the neighbours asks a service about a particular
 * title, and the conveyor only ever handed over `item.match` — the answer a
 * *service* gave. `identifyBy` deliberately does not write one, because what
 * somebody typed is not a provider's finding. So a file named by hand reached
 * no service at all: Apple was never asked about a film whose title was
 * sitting in the tags. It is asked now, without being credited with anything.
 *
 * Real ffmpeg, because the neighbour it copies from has to be a real file
 * with a real `covr` in it.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localHost } from './node-host.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { readArtwork } from '@shared/plex/itunes-atoms.js'
import { RepairRunner } from '@shared/plex/runner.js'
import { IntakeRun, askableFromTags } from '@shared/intake/run.js'
import { isSettled, type IntakeItem } from '@shared/intake/types.js'
import type { AppSettings, Job } from '@shared/types.js'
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
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-artlookup-'))
  watch = join(dir, 'downloads')
  movies = join(dir, 'library', 'Movies')
  series = join(dir, 'library', 'TV Shows')
  hold = join(dir, 'hold')
  for (const folder of [watch, movies, series, hold]) await mkdir(folder, { recursive: true })
})

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

/** A small film. `poster` puts a real `covr` in its header. */
async function film(path: string, poster?: string): Promise<string> {
  await mkdir(join(path, '..'), { recursive: true })
  await execFileAsync(
    FFMPEG!,
    [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      ...(poster ? ['-i', poster] : []),
      '-map', '0:0', '-map', '1:0', ...(poster ? ['-map', '2:0'] : []),
      '-c:v:0', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      ...(poster ? ['-c:v:1', 'copy', '-disposition:v:1', 'attached_pic'] : []),
      '-metadata:s:v:0', 'language=eng', '-metadata:s:a:0', 'language=eng',
      '-y', path
    ],
    { timeout: 120_000 }
  )
  return path
}

/** A picture, distinguishable by its colour and so by its bytes. */
async function picture(name: string, colour: string): Promise<string> {
  const path = join(dir, name)
  await execFileAsync(
    FFMPEG!,
    ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${colour}:s=200x300:d=1`, '-frames:v', '1', '-y', path],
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
    movieTemplate: '{title} ({year})',
    episodeTemplate: '{show} - S{season}E{episode} - {title}',
    intakeTakeUnclaimed: true,
    ...patch
  }
}

const knowsNothing = async (): Promise<HttpReply> => ({ status: 404, text: '{}' })

interface Harness {
  run: IntakeRun
  settle: () => Promise<IntakeItem[]>
}

/** Unlike the other intake harnesses this one passes `edits` through, which
 *  is what carries the staged poster into the conversion. */
function harness(appSettings: AppSettings, fetch = knowsNothing): Harness {
  const host = localHost()
  let run!: IntakeRun
  const runner = new RepairRunner({ ffmpegPath: FFMPEG!, ffprobePath: FFPROBE! }, 1, (job: Job) => run?.noteJob(job), host)
  run = new IntakeRun({
    settings: appSettings,
    host,
    ffprobePath: FFPROBE!,
    fetch,
    convert: (result, convertSettings, mode, edits) =>
      runner.enqueue({ result, settings: convertSettings, mode, edits }),
    onItems: () => undefined,
    onHandled: () => undefined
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
  return { run, settle }
}

describe.runIf(enabled)('a conversion that stops in the hold folder', () => {
  it('takes its picture from the library folder the film belongs in, not from hold', async () => {
    // The copy already in the library, carrying the poster.
    const poster = await picture('poster.jpg', 'red')
    await mkdir(join(movies, 'Dune (2021)'), { recursive: true })
    await film(join(movies, 'Dune (2021)', 'Dune (2021).m4v'), poster)

    // Something else parked in hold, which must not be read as a neighbour.
    const wrong = await picture('wrong.jpg', 'blue')
    await film(join(hold, 'Dune (2021) (1).m4v'), wrong)

    // And the new copy arriving, which nothing can identify.
    await mkdir(join(watch, 'unknown'), { recursive: true })
    await film(join(watch, 'unknown', 'dune.second.copy.mkv'))

    const kit = harness(settings())
    const [held] = await kit.settle()
    expect(held!.stage, held!.note).toBe('held')

    // Somebody says what it is, and asks for it to be converted.
    await kit.run.identifyBy(held!.id, { tags: { title: 'Dune', date: '2021-09-15' } })
    await kit.run.process(held!.id)
    const [done] = await kit.settle()

    const written = done!.writtenTo
    expect(written, done!.note).toBeDefined()
    expect(existsSync(written!)).toBe(true)

    const carried = await readArtwork(written!, localHost())
    expect(carried, 'the conversion came out carrying a picture').toBeDefined()

    // The one from the library copy, and demonstrably not the one sitting
    // in hold — which is what the old code would have found, if it had
    // found anything at all.
    const fromLibrary = await readArtwork(join(movies, 'Dune (2021)', 'Dune (2021).m4v'), localHost())
    const fromHold = await readArtwork(join(hold, 'Dune (2021) (1).m4v'), localHost())
    expect(fromLibrary, 'the fixture itself has to carry one').toBeDefined()
    expect(fromHold, 'and so does the decoy').toBeDefined()
    expect(carried!.bytes).toEqual(fromLibrary!.bytes)
    expect(carried!.bytes).not.toEqual(fromHold!.bytes)
  }, 180_000)
})

/*
 * The title a hand-identified file is asked about. A pure function, so it is
 * pinned on its own — and the caller is pinned by the test above, which only
 * ever reaches a rung at all because this is what the ladder is handed.
 */
describe('what a hand-identified file can be looked up as', () => {
  it('asks about a film under its own title and year', () => {
    const asked = askableFromTags({ title: 'Dune', date: '2021-09-15', media_type: 'Movie' })
    expect(asked).toMatchObject({ kind: 'movie', title: 'Dune', year: '2021' })
  })

  it('asks about an episode under the series name, which is what a catalogue holds', () => {
    const asked = askableFromTags({
      title: 'Know Your Truth',
      show: 'Barry',
      season_number: '1',
      episode_sort: '8',
      episode_id: '108'
    })
    expect(asked).toMatchObject({ kind: 'tv', title: 'Barry', season: 1 })
  })

  /*
   * A series' tagged date is the episode's air date, not the year the series
   * began — and the year is only ever used to tell two series of the same
   * name apart. Carrying the wrong one would be worse than carrying none.
   */
  it('does not give an episode a year, because the tagged date is the air date', () => {
    const asked = askableFromTags({ show: 'Barry', season_number: '3', episode_sort: '1', date: '2022-04-24' })
    expect(asked?.year).toBeUndefined()
  })

  it('answers nothing when nobody has said what the file is', () => {
    expect(askableFromTags({})).toBeUndefined()
    expect(askableFromTags({ title: '   ' })).toBeUndefined()
  })

  /*
   * It is a question, never a credit. Anything that prints the provider has
   * to be able to tell this from a service's answer.
   */
  it('is not dressed up as a service having answered', () => {
    const asked = askableFromTags({ title: 'Dune', date: '2021-09-15' })
    expect(asked?.provider).toBe('by-hand')
    expect(asked?.pathMatch).toBe(false)
  })
})

/*
 * Nothing in this app may read its own scratch folders as a library, however
 * it is called. The conveyor no longer asks, and this is the net under that.
 */
describe.runIf(enabled)('the ladder refusing this app’s own folders', () => {
  it('takes nothing from a hold folder even when asked to read one', async () => {
    const { artworkFinder } = await import('@shared/plex/artwork-source.js')
    const poster = await picture('decoy.jpg', 'green')
    const holdish = join(movies, '.videofilefixer-hold')
    await mkdir(holdish, { recursive: true })
    await film(join(holdish, 'Dune (2021).m4v'), poster)

    const finder = artworkFinder({
      host: localHost(),
      settings: settings({ artworkOrder: ['neighbours'] }),
      providers: []
    })
    const found = await finder.find({ directory: holdish, stem: 'Dune (2021)', isEpisode: false })
    expect(found, 'the folder is this app’s, so nothing in it is a neighbour').toBeUndefined()
  }, 180_000)
})
