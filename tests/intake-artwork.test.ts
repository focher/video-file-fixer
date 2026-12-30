/**
 * An arrival leaving the intake looking like the rest of its season.
 *
 * A season folder built over years is consistent with itself and with nothing
 * else: eleven episodes carrying the same poster, or the same still, or
 * nothing at all. A twelfth file arriving with a blank square where the others
 * have a picture is the thing somebody notices, and it is the one part of a
 * finished file nothing in this app used to fill in.
 *
 * So an arrival is given the picture its neighbours already use, and a
 * database is asked only when nobody is in. Two routes, decided by whether
 * there is a rewrite to ride:
 *
 *   - a repair is queued  — the picture is written to a file beside the
 *     staging folder and handed to the conversion, which muxes it in
 *   - nothing to convert  — the picture goes into the finished file's header
 *     where it lies, and only where there is already room for it
 *
 * What these assert hardest is the part that must never be got wrong:
 * **artwork can never hold a file.** Every failure here — no neighbour, a
 * database that is down, a header with no room — degrades to a file with no
 * picture, placed exactly as it is placed today.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localHost } from './node-host.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { readArtwork } from '@shared/plex/itunes-atoms.js'
import { RepairRunner } from '@shared/plex/runner.js'
import { IntakeRun } from '@shared/intake/run.js'
import { isSettled, type IntakeItem } from '@shared/intake/types.js'
import type { AppSettings, Job, MetadataEdit, RepairMode } from '@shared/types.js'
import type { HttpReply, HttpRequest } from '@shared/providers/http.js'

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
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-intake-artwork-'))
  watch = join(dir, 'downloads')
  movies = join(dir, 'library', 'Movies')
  series = join(dir, 'library', 'TV Shows')
  hold = join(dir, 'hold')
  for (const folder of [watch, movies, series]) await mkdir(folder, { recursive: true })
})

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

/* ------------------------------------------------------------------ *
 * Files to work on
 * ------------------------------------------------------------------ */

/** A JPEG on disk, for a file to carry. */
async function poster(path: string, size = '1000x1500'): Promise<string> {
  await mkdir(join(path, '..'), { recursive: true })
  await execFileAsync(
    FFMPEG!,
    ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=red:s=${size}:d=1`,
     '-frames:v', '1', '-q:v', '2', '-y', path],
    { timeout: 120_000 }
  )
  return path
}

/** An arrival in a container that has to be converted: the repair route. */
async function arrive(folder: string, name: string): Promise<string> {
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
      '-y', path
    ],
    { timeout: 120_000 }
  )
  return path
}

/**
 * A film that already passes: the `strategy === 'none'` route.
 *
 * Its index is at the front, its tracks are tagged, and it already says
 * exactly what the lookup is going to say about it — so the analysis finds
 * nothing to do and there is no rewrite for a picture to ride in on.
 */
async function finished(
  path: string,
  tags: Record<string, string>,
  picture?: string,
  { audio = 'eng' }: { audio?: string } = {}
): Promise<string> {
  await mkdir(join(path, '..'), { recursive: true })
  const metadata = Object.entries(tags).flatMap(([key, value]) => ['-metadata', `${key}=${value}`])
  await execFileAsync(
    FFMPEG!,
    [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      ...(picture ? ['-i', picture] : []),
      '-map', '0:v', '-map', '1:a', ...(picture ? ['-map', '2:v'] : []),
      '-c:v:0', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      ...(picture ? ['-c:v:1', 'copy', '-disposition:v:1', 'attached_pic'] : []),
      // The audio's language is a parameter for one reason: a film whose
      // video says English and whose only audio track does not is the
      // cheapest file the rules cannot repair and have to hand back.
      '-metadata:s:v:0', 'language=eng', '-metadata:s:a:0', `language=${audio}`,
      ...metadata,
      '-movflags', '+faststart',
      '-y', path
    ],
    { timeout: 120_000 }
  )
  return path
}

/** The tags a minimal film lookup produces, which this file already carries. */
const FILM_TAGS = { title: 'Dune', date: '2021-09-15', media_type: '9', hd_video: '0' }

/**
 * Room behind the header, which ffmpeg will not leave on its own.
 *
 * `+faststart` leaves eight bytes of `free` behind `moov` and no more, and a
 * picture needs more than eight bytes — so every small file ffmpeg writes is a
 * file with no room, which is the *refusal* case and not this one. A file that
 * once carried a poster has the room, because the header shrinks when the
 * poster goes. This strikes the picture out of the `covr` it arrived with by
 * renaming the box that holds it: four bytes, so not one thing in the file
 * moves, and what is left is a header with no artwork and several tens of
 * kilobytes of itself to grow back into.
 */
async function strikePoster(path: string): Promise<void> {
  const bytes = new Uint8Array(await readFile(path))
  const at = Buffer.from(bytes).indexOf(Buffer.from('covr'))
  expect(at, 'the fixture carries a covr').toBeGreaterThan(0)
  expect(Buffer.from(bytes.slice(at + 8, at + 12)).toString('latin1')).toBe('data')
  bytes.set(Buffer.from('free'), at + 8)
  await writeFile(path, bytes)
}

/* ------------------------------------------------------------------ *
 * The run
 * ------------------------------------------------------------------ */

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
    sonarrUrl: 'http://sonarr.test',
    sonarrApiKey: 'key',
    radarrUrl: 'http://radarr.test',
    radarrApiKey: 'key',
    ...patch
  }
}

/** One queue row, claiming a file and saying what it is. */
function filmClaim(path: string): Record<string, unknown> {
  return {
    outputPath: path,
    title: 'Dune 2021 1080p',
    status: 'completed',
    movie: { id: 7, title: 'Dune', year: 2021, releaseDate: '2021-09-15', tmdbId: 438631 }
  }
}

function episodeClaim(path: string): Record<string, unknown> {
  return {
    outputPath: path,
    title: 'Andor S01E09',
    status: 'completed',
    series: { id: 3, title: 'Andor', year: 2022, tmdbId: 83867 },
    episode: { seasonNumber: 1, episodeNumber: 9, title: 'Nobody Listening', airDate: '2022-11-16' }
  }
}

interface Net {
  /** The one row either queue answers with. */
  claim?: Record<string, unknown>
  /** What themoviedb.org says when asked for pictures. */
  images?: unknown
  /** The picture itself. */
  image?: Uint8Array
  /** Every request to themoviedb.org fails. */
  refuse?: boolean
}

interface Kit {
  run: IntakeRun
  /** Round until something is true, or say where everything got to. */
  until: (done: () => boolean, label: string) => Promise<void>
  settle: () => Promise<IntakeItem[]>
  /** What the conversion was handed, when a stub is standing in for it. */
  handed: () => { settings: AppSettings; mode: RepairMode; edits?: MetadataEdit } | undefined
  /** Every URL the run asked for. */
  asked: () => readonly string[]
}

function harness(appSettings: AppSettings, net: Net = {}, real = false, convertThrows = false): Kit {
  const host = localHost()
  const asked: string[] = []
  let handed: { settings: AppSettings; mode: RepairMode; edits?: MetadataEdit } | undefined
  let run!: IntakeRun

  const fetch = async (request: HttpRequest): Promise<HttpReply> => {
    asked.push(request.url)
    if (request.url.includes('/api/v3/queue')) {
      // Each service answers only for what it would have fetched: Radarr has
      // never heard of an episode, and a queue row with no film in it is how
      // it says so.
      const mine = request.url.includes('radarr') ? net.claim?.movie : net.claim?.series
      return { status: 200, text: JSON.stringify({ records: mine ? [net.claim] : [] }) }
    }
    if (request.url.startsWith('https://api.themoviedb.org/')) {
      if (net.refuse) throw new Error('themoviedb.org is not answering')
      return { status: 200, text: JSON.stringify(net.images ?? {}) }
    }
    if (request.url.startsWith('https://image.tmdb.org/')) {
      if (net.refuse || !net.image) return { status: 404 }
      return { status: 200, bytes: net.image }
    }
    return { status: 404, text: '{}' }
  }

  const runner = real
    ? new RepairRunner({ ffmpegPath: FFMPEG!, ffprobePath: FFPROBE! }, 1, (job: Job) => run?.noteJob(job), host)
    : undefined

  run = new IntakeRun({
    settings: appSettings,
    host,
    ffprobePath: FFPROBE!,
    fetch,
    convert: (result, convertSettings, mode, edits) => {
      handed = { settings: convertSettings, mode, edits }
      if (convertThrows) throw new Error('the queue would not take it')
      if (runner) return runner.enqueue({ result, settings: convertSettings, mode, edits })
      // A job that never finishes: these tests are about what was handed over.
      return {
        id: 'stub-job',
        sourcePath: result.file.path,
        outputPath: result.file.path,
        strategy: result.plan.strategy,
        mode,
        state: 'running',
        progress: { fraction: 0 },
        log: []
      }
    },
    onItems: () => undefined,
    onHandled: () => undefined
  })

  const until = async (done: () => boolean, label: string): Promise<void> => {
    for (let attempt = 0; attempt < 150; attempt++) {
      await run.round()
      if (done()) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error(`${label}: ${run.items().map((one) => `${one.stage} ${one.note}`).join(' | ')}`)
  }

  const settle = async (): Promise<IntakeItem[]> => {
    await until(() => {
      const items = run.items()
      return items.length > 0 && items.every((item) => isSettled(item.stage))
    }, 'nothing settled')
    return run.items()
  }

  return { run, until, settle, handed: () => handed, asked: () => asked }
}

/** The same bytes whichever of the two array kinds they arrived in. */
function bytes(value: Uint8Array): Uint8Array {
  return Uint8Array.from(value)
}

/** Everything one item said, for an assertion about the note. */
function said(item: IntakeItem): string {
  return [item.note, ...item.log.map((one) => one.text)].join(' | ')
}

/* ------------------------------------------------------------------ *
 * A repair carries the picture in
 * ------------------------------------------------------------------ */

describe.skipIf(!enabled)('an arrival that has to be converted', () => {
  it('hands the conversion a poster taken from the season', async () => {
    const picture = await poster(join(dir, 'poster.jpg'))
    const neighbour = await finished(
      join(series, 'Andor (2022)', 'Season 01', 'Andor - S1E1 - Kassa.m4v'),
      { title: 'Kassa' },
      picture
    )
    const carried = await readArtwork(neighbour, localHost())
    expect(carried?.bytes.length, 'the neighbour carries a picture').toBeGreaterThan(0)

    const source = await arrive(watch, 'Andor.S01E09.1080p.WEB.mkv')
    const kit = harness(settings(), { claim: episodeClaim(source) })
    await kit.until(() => kit.handed() !== undefined, 'nothing was queued')

    const path = kit.handed()!.edits?.artworkPath
    expect(path, 'a poster was handed to the conversion').toBeDefined()
    expect(existsSync(path!)).toBe(true)
    expect(bytes(await readFile(path!))).toEqual(bytes(carried!.bytes))
    expect(said(kit.run.items()[0]!)).toContain('the artwork from the other files in Season 1')
  }, 180_000)

  /*
   * The whole claim, end to end and through real ffmpeg: the file that comes
   * out of the intake carries the picture the rest of its season carries.
   * Everything either side of this is an assertion about an intention; this
   * is the only one that reads the finished file.
   */
  it('and the file it places is carrying it', async () => {
    const picture = await poster(join(dir, 'poster.jpg'))
    const neighbour = await finished(
      join(series, 'Andor (2022)', 'Season 01', 'Andor - S1E1 - Kassa.m4v'),
      { title: 'Kassa' },
      picture
    )
    const carried = await readArtwork(neighbour, localHost())

    const source = await arrive(watch, 'Andor.S01E09.1080p.WEB.mkv')
    const kit = harness(settings(), { claim: episodeClaim(source) }, true)
    const [done] = await kit.settle()

    expect(done!.stage, said(done!)).toBe('done')
    const placed = join(series, 'Andor (2022)', 'Season 01', 'Andor - S1E9 - Nobody Listening.m4v')
    expect(done!.writtenTo).toBe(placed)
    expect(bytes((await readArtwork(placed, localHost()))!.bytes)).toEqual(bytes(carried!.bytes))

    // The picture was the conversion's, and the conversion has ended.
    const staging = join(series, '.videofilefixer-intake')
    const left = existsSync(staging) ? await readdir(staging) : []
    expect(left, 'nothing of the picture is left behind').toEqual([])
  }, 180_000)

  /*
   * And when queueing throws rather than declining. A poster written out for
   * a conversion that never happened has no reader and nothing that will
   * ever come back for it, so it would have sat beside the library for good.
   */
  it('takes the picture back when the conversion cannot be queued at all', async () => {
    const picture = await poster(join(dir, 'poster.jpg'))
    await finished(
      join(series, 'Andor (2022)', 'Season 01', 'Andor - S1E1 - Kassa.m4v'),
      { title: 'Kassa' },
      picture
    )

    const source = await arrive(watch, 'Andor.S01E09.1080p.WEB.mkv')
    const kit = harness(settings(), { claim: episodeClaim(source) }, false, true)
    await kit
      .until(() => kit.handed() !== undefined, 'nothing was queued')
      .catch(() => undefined)

    const staged = kit.handed()?.edits?.artworkPath
    expect(staged, 'the premise: a poster was staged and handed over').toBeDefined()
    // Removing it is fire-and-forget, as every cleanup here is: nothing is
    // ever made to wait on a poster. So this waits instead of assuming.
    for (let waited = 0; existsSync(staged!) && waited < 5_000; waited += 25) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    expect(existsSync(staged!), 'and taken back when the queue refused it').toBe(false)
  }, 180_000)

  it('does nothing at all when the setting is off', async () => {
    const picture = await poster(join(dir, 'poster.jpg'))
    await finished(
      join(series, 'Andor (2022)', 'Season 01', 'Andor - S1E1 - Kassa.m4v'),
      { title: 'Kassa' },
      picture
    )
    const source = await arrive(watch, 'Andor.S01E09.1080p.WEB.mkv')
    const kit = harness(settings({ artwork: false }), { claim: episodeClaim(source) })
    await kit.until(() => kit.handed() !== undefined, 'nothing was queued')

    expect(kit.handed()!.edits?.artworkPath).toBeUndefined()
    const staging = join(series, '.videofilefixer-intake')
    const left = existsSync(staging) ? await readdir(staging) : []
    expect(left.filter((name) => name.endsWith('.jpg') || name.endsWith('.png'))).toEqual([])
    expect(said(kit.run.items()[0]!)).not.toContain('the artwork from')
  }, 180_000)

  /*
   * The one that matters most. A season nobody is in and a database that is
   * down is the ordinary case, not the exception, and the arrival has to
   * finish exactly as it finishes today: converted, judged, and in the
   * library, with no picture and nothing said that is not true.
   */
  it('places the file anyway when no artwork could be found', async () => {
    const source = await arrive(watch, 'Andor.S01E09.1080p.WEB.mkv')
    const kit = harness(
      settings({ tmdbCredential: '0123456789abcdef0123456789abcdef' }),
      { claim: episodeClaim(source), refuse: true },
      true
    )
    const [done] = await kit.settle()

    expect(done!.stage, said(done!)).toBe('done')
    const placed = join(series, 'Andor (2022)', 'Season 01', 'Andor - S1E9 - Nobody Listening.m4v')
    expect(done!.writtenTo).toBe(placed)
    expect(existsSync(placed)).toBe(true)
    expect(await readArtwork(placed, localHost())).toBeUndefined()
  }, 180_000)
})

/* ------------------------------------------------------------------ *
 * Nothing to convert: into the header where it lies
 * ------------------------------------------------------------------ */

describe.skipIf(!enabled)('an arrival that is already in the right shape', () => {
  it('writes it into the header when there is nothing to convert', async () => {
    const picture = await poster(join(dir, 'poster.jpg'))
    const fetched = new Uint8Array(await readFile(picture))
    const source = await finished(join(watch, 'Dune (2021).m4v'), FILM_TAGS, picture)
    await strikePoster(source)
    const before = await stat(source)

    const kit = harness(
      settings({ tmdbCredential: '0123456789abcdef0123456789abcdef' }),
      {
        claim: filmClaim(source),
        images: { posters: [{ file_path: '/best.jpg', aspect_ratio: 0.667 }] },
        image: fetched
      },
      true
    )
    const [done] = await kit.settle()

    expect(done!.stage, said(done!)).toBe('done')
    const placed = join(movies, 'Dune (2021)', 'Dune (2021).m4v')
    expect(done!.writtenTo).toBe(placed)
    expect(bytes((await readArtwork(placed, localHost()))!.bytes)).toEqual(bytes(fetched))
    expect(said(done!)).toContain('themoviedb.org')

    // The one rule the whole intake rests on: the source is never written to.
    const after = await stat(source)
    expect(after.size).toBe(before.size)
    expect(after.mtimeMs).toBe(before.mtimeMs)
    expect(await readArtwork(source, localHost())).toBeUndefined()

    // Asked for through the one builder that knows how a key travels.
    expect(
      kit.asked().some((url) =>
        url.startsWith('https://api.themoviedb.org/3/movie/438631/images?api_key=')
      ),
      kit.asked().join(' ')
    ).toBe(true)
  }, 180_000)

  /*
   * The picture a held arrival was waiting for.
   *
   * It is parked whole — the bytes, not a path — because the finished file
   * is the copy `place` has yet to make. Held is `place` not happening, and
   * nothing cleared it there: an overnight batch that held thirty arrivals
   * kept thirty JPEGs alive for the life of the process, with no way out
   * but somebody pressing Retry or Discard on each row.
   */
  it('lets go of the picture it was holding when the file is held', async () => {
    const picture = await poster(join(dir, 'poster.jpg'))
    const fetched = new Uint8Array(await readFile(picture))
    // Already in the right shape, so there is no conversion and the picture
    // waits. And not placeable: the video says English and the only audio
    // track is French, which is for somebody to decide and not for this.
    const source = await finished(join(watch, 'Dune (2021).m4v'), FILM_TAGS, picture, { audio: 'fra' })
    await strikePoster(source)

    const kit = harness(
      settings({ tmdbCredential: '0123456789abcdef0123456789abcdef' }),
      {
        claim: filmClaim(source),
        images: { posters: [{ file_path: '/best.jpg', aspect_ratio: 0.667 }] },
        image: fetched
      },
      true
    )
    const [held] = await kit.settle()

    expect(held!.stage, said(held!)).toBe('held')
    const waiting = (kit.run as unknown as { pendingArtwork: Map<string, unknown> }).pendingArtwork
    expect(waiting.size, 'a few hundred kilobytes of JPEG with no reader left').toBe(0)
  }, 180_000)

  it('leaves a file that already has artwork alone', async () => {
    const picture = await poster(join(dir, 'poster.jpg'))
    const other = await poster(join(dir, 'other.jpg'), '800x1200')
    const source = await finished(join(watch, 'Dune (2021).m4v'), FILM_TAGS, picture)
    const carried = await readArtwork(source, localHost())
    expect(carried?.bytes.length).toBeGreaterThan(0)

    const kit = harness(
      settings({ tmdbCredential: '0123456789abcdef0123456789abcdef' }),
      {
        claim: filmClaim(source),
        images: { posters: [{ file_path: '/best.jpg', aspect_ratio: 0.667 }] },
        image: new Uint8Array(await readFile(other))
      },
      true
    )
    const [done] = await kit.settle()

    expect(done!.stage, said(done!)).toBe('done')
    const placed = join(movies, 'Dune (2021)', 'Dune (2021).m4v')
    expect(bytes((await readArtwork(placed, localHost()))!.bytes)).toEqual(bytes(carried!.bytes))
    // Nothing was looked for, because the file was not short of a picture.
    expect(kit.asked().some((url) => url.startsWith('https://api.themoviedb.org/3/movie'))).toBe(false)
  }, 180_000)

  /*
   * A header with no room beside it cannot take a picture, and making room
   * would move the header behind the film — which is the fault this app
   * exists to fix. So nothing is written, the file is placed as it is, and
   * the row says why rather than leaving somebody to wonder.
   */
  it('says so in the note when it had to leave the picture out', async () => {
    const picture = await poster(join(dir, 'poster.jpg'))
    const source = await finished(join(watch, 'Dune (2021).m4v'), FILM_TAGS)
    const before = await readFile(source)

    const kit = harness(
      settings({ tmdbCredential: '0123456789abcdef0123456789abcdef' }),
      {
        claim: filmClaim(source),
        images: { posters: [{ file_path: '/best.jpg', aspect_ratio: 0.667 }] },
        image: new Uint8Array(await readFile(picture))
      },
      true
    )
    const [done] = await kit.settle()

    expect(done!.stage, said(done!)).toBe('done')
    const placed = join(movies, 'Dune (2021)', 'Dune (2021).m4v')
    expect(said(done!)).toContain('waiting for a rewrite')
    expect(await readArtwork(placed, localHost())).toBeUndefined()
    // Not one byte written into it, rather than a half-written header.
    expect(bytes(await readFile(placed))).toEqual(bytes(before))
  }, 180_000)
})
