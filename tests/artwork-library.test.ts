/**
 * Giving a file in the library the picture its folder already uses.
 *
 * Arrivals does this on a conveyor; this is the other half of the app, where
 * somebody selects files and presses Repair. The rules are the same ones —
 * the neighbours first, a database only when nobody is in, and a file that
 * already carries a picture left alone — but three of the decisions are the
 * Library's own and are what these pin down:
 *
 *   - **Where the ladder starts.** At the file's own parent folder. Not at
 *     the watch folder's series root, which is empty for everybody who has
 *     never switched Arrivals on; rooting there would leave the neighbour
 *     rung permanently dead for them, which is the bug this test exists to
 *     keep out.
 *   - **A file that already has one.** Left alone, unless the checkbox on
 *     the metadata screen was ticked — and then the new picture replaces it
 *     rather than joining it, and the file's own picture is not allowed to
 *     answer as its own neighbour.
 *   - **A repair that writes nothing but tags.** There is no ffmpeg command
 *     for a poster to ride in on, so it goes into the header where the file
 *     lies — and where there is no room for it, the tags are written anyway
 *     and the picture is the only thing that did not happen.
 *
 * Over all of it, the rule that outranks every other: **artwork can never
 * hold up a repair.** No neighbour, no credential, a database that is down,
 * a header with no room — each of them is a file repaired exactly as it is
 * repaired today, with no picture.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeEditOnly } from '@shared/plex/edit-only.js'
import { readArtwork } from '@shared/plex/itunes-atoms.js'
import { libraryArtwork, posterStore } from '@shared/plex/library-artwork.js'
import { probeFile } from '@shared/plex/probe.js'
import { RepairRunner } from '@shared/plex/runner.js'
import type { AppSettings, Job, MediaFile, MetadataEdit } from '@shared/types.js'
import type { HttpReply, HttpRequest } from '@shared/providers/http.js'
import { localHost } from './node-host.js'

const execFileAsync = promisify(execFile)

function which(binary: string): string | undefined {
  for (const dir of [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin']) {
    if (dir && existsSync(join(dir, binary))) return join(dir, binary)
  }
  return undefined
}

const FFMPEG = which('ffmpeg')
const FFPROBE = which('ffprobe')
const MP4TAGS = which('mp4tags')
const QT_FASTSTART = which('qt-faststart')
const enabled = Boolean(FFMPEG && FFPROBE)
const tagsOnlyReady = Boolean(enabled && MP4TAGS && QT_FASTSTART)

let dir: string
let library: string

beforeEach(async () => {
  if (!enabled) return
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-library-artwork-'))
  library = join(dir, 'library')
  await mkdir(library, { recursive: true })
})

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

/* ------------------------------------------------------------------ *
 * Files to work on
 * ------------------------------------------------------------------ */

/** A JPEG on disk, for a file to carry. */
async function poster(path: string, colour = 'red', size = '600x900'): Promise<string> {
  await mkdir(join(path, '..'), { recursive: true })
  await execFileAsync(
    FFMPEG!,
    ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${colour}:s=${size}:d=1`,
     '-frames:v', '1', '-q:v', '2', '-y', path],
    { timeout: 120_000 }
  )
  return path
}

/**
 * A small, well-formed m4v, with a picture in it where one is given.
 *
 * Index at the front and both tracks tagged, so nothing about it needs
 * repairing and whatever a test is asking about is the only thing happening.
 */
async function film(path: string, picture?: string, tags: Record<string, string> = {}): Promise<string> {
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
      '-metadata:s:v:0', 'language=eng', '-metadata:s:a:0', 'language=eng',
      ...metadata,
      '-movflags', '+faststart',
      '-y', path
    ],
    { timeout: 120_000 }
  )
  return path
}

/**
 * Room behind the header, which ffmpeg will not leave on its own.
 *
 * `+faststart` leaves eight bytes of `free` behind `moov` and no more, and a
 * picture needs more than eight bytes. A file that once carried a poster has
 * the room, because the header shrinks when the poster goes. This strikes the
 * picture out of the `covr` it arrived with by renaming the box that holds
 * it: four bytes, so not one thing in the file moves, and what is left is a
 * header with no artwork and room of its own to grow back into.
 */
async function strikePoster(path: string): Promise<void> {
  const bytes = new Uint8Array(await readFile(path))
  const at = Buffer.from(bytes).indexOf(Buffer.from('covr'))
  expect(at, 'the fixture carries a covr').toBeGreaterThan(0)
  expect(Buffer.from(bytes.slice(at + 8, at + 12)).toString('latin1')).toBe('data')
  bytes.set(Buffer.from('free'), at + 8)
  await writeFile(path, bytes)
}

function probe(path: string): Promise<MediaFile> {
  return probeFile(path, { ffprobePath: FFPROBE!, host: localHost() })
}

/** The same bytes whichever of the two array kinds they arrived in. */
function same(value: Uint8Array): Uint8Array {
  return Uint8Array.from(value)
}

/* ------------------------------------------------------------------ *
 * The thing under test
 * ------------------------------------------------------------------ */

/**
 * Settings with Arrivals off and its roots unset, which is the state of the
 * app for anybody who has never opened that screen. The Library's ladder has
 * to work from there.
 */
function settings(patch: Partial<AppSettings> = {}): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    intakeEnabled: false,
    intakeWatchFolders: [],
    intakeMoviesRoot: '',
    intakeSeriesRoot: '',
    outputPlacement: 'in-place',
    movieTemplate: '',
    episodeTemplate: '',
    keepBackups: false,
    ...patch
  }
}

interface Net {
  /** What themoviedb.org says when asked for pictures. */
  images?: unknown
  /** The picture itself. */
  image?: Uint8Array
  /** Every request to themoviedb.org fails. */
  refuse?: boolean
}

function kit(appSettings: AppSettings, net: Net = {}) {
  const asked: string[] = []
  const store = posterStore()
  const fetch = async (request: HttpRequest): Promise<HttpReply> => {
    asked.push(request.url)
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
  const posters = libraryArtwork({ host: localHost(), settings: appSettings, fetch, store })
  return { posters, store, asked: (): readonly string[] => asked }
}

/** What the bridge builds out of the plan's edits and a staged picture. */
function withPicture(edits: MetadataEdit | undefined, path: string | undefined): MetadataEdit | undefined {
  return path ? { ...(edits ?? {}), artworkPath: path } : edits
}

/** Run one job to its end, or say where it got to. */
async function run(
  result: ReturnType<typeof analyzeEditOnly>,
  appSettings: AppSettings,
  edits: MetadataEdit | undefined,
  binaries: Record<string, string | undefined> = {}
): Promise<Job> {
  let finished: Job | undefined
  const runner = new RepairRunner(
    { ffmpegPath: FFMPEG!, ffprobePath: FFPROBE!, ...binaries },
    1,
    (job) => {
      if (job.state === 'done' || job.state === 'failed' || job.state === 'skipped' || job.state === 'cancelled') {
        finished = job
      }
    },
    localHost()
  )
  runner.enqueue({ result, settings: appSettings, mode: 'safe-remux', edits })
  for (let waited = 0; !finished && waited < 120_000; waited += 25) {
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  if (!finished) throw new Error('the repair never ended')
  return finished
}

/** Everything one job said, for an assertion about the log. */
function said(job: Job): string {
  return [job.message ?? '', ...job.log.map((one) => one.text), ...job.log.map((one) => one.detail ?? '')].join(' | ')
}

const bridge = fileURLToPath(new URL('../src/renderer/src/bridge/tauri.ts', import.meta.url))
const dialog = fileURLToPath(new URL('../src/renderer/src/components/MetadataDialog.tsx', import.meta.url))

/* ------------------------------------------------------------------ *
 * The picture goes with the repair
 * ------------------------------------------------------------------ */

describe.skipIf(!enabled)('a repair queued from the Library', () => {
  it('folds a poster into the edits a repair is queued with', async () => {
    const picture = await poster(join(dir, 'poster.jpg'))
    // Another copy of the same film, carrying a picture. Plex's edition form,
    // so it is recognisably the same film and not whatever else is in here.
    const neighbour = await film(join(library, 'Dune (2021) - Extended.m4v'), picture)
    const carried = await readArtwork(neighbour, localHost())
    expect(carried?.bytes.length, 'the neighbour carries a picture').toBeGreaterThan(0)

    const path = await film(join(library, 'Dune (2021).m4v'))
    const { posters } = kit(settings())
    const staged = await posters.stage({ file: await probe(path), targetContainer: 'mp4' })

    expect(staged, 'a poster was staged').toBeDefined()
    expect(existsSync(staged!.path), 'the bytes are in it before the path is handed over').toBe(true)
    expect(same(new Uint8Array(await readFile(staged!.path)))).toEqual(same(carried!.bytes))
    expect(staged!.from).toBe('another copy of this film')

    // And that is what goes into the edits the repair is queued with.
    expect(withPicture({ tags: { title: 'Dune' } }, staged!.path)).toEqual({
      tags: { title: 'Dune' },
      artworkPath: staged!.path
    })
  }, 180_000)

  /*
   * The wiring, which no test can reach: the batch loop lives in the Tauri
   * bridge and is built out of `invoke`. What is asserted is the shape of
   * the call — that the staged path is folded into the edits handed to
   * `enqueue`, and that it is staged after the lookup, which is what puts
   * the match in the ladder's hands.
   */
  it('hands the staged path to the runner as part of the edits', async () => {
    const source = await readFile(bridge, 'utf8')
    expect(source).toContain('posters.stage(')
    expect(source).toContain('artworkPath: picture.path')
    expect(source).toContain('edits: withPicture')
    expect(source.indexOf('posters.stage(')).toBeGreaterThan(source.indexOf('lookUpForRepair'))
    expect(source.indexOf('posters.stage(')).toBeLessThan(source.indexOf('edits: withPicture'))
  })

  it('roots the search at the file’s own folder, not the watch folder', async () => {
    const picture = await poster(join(dir, 'poster.jpg'))
    const season = join(library, 'Andor (2022)', 'Season 01')
    const neighbour = await film(join(season, 'Andor - S1E1 - Kassa.m4v'), picture)
    const carried = await readArtwork(neighbour, localHost())
    expect(carried?.bytes.length, 'the neighbour carries a picture').toBeGreaterThan(0)

    const path = await film(join(season, 'Andor - S1E9 - Nobody Listening.m4v'))
    // Arrivals has never been switched on: no watch folder, no series root.
    const where = settings()
    expect(where.intakeSeriesRoot, 'the premise: nothing points at a library').toBe('')
    expect(where.intakeEnabled).toBe(false)

    const { posters } = kit(where)
    const staged = await posters.stage({ file: await probe(path), targetContainer: 'mp4' })

    expect(staged, 'the sibling beside the file answered').toBeDefined()
    expect(same(new Uint8Array(await readFile(staged!.path)))).toEqual(same(carried!.bytes))
    expect(staged!.from).toBe('the other files in Season 1')
  }, 180_000)

  it('never reads the watch folder’s roots to decide where to look', async () => {
    const source = await readFile(
      fileURLToPath(new URL('../src/shared/plex/library-artwork.ts', import.meta.url)),
      'utf8'
    )
    expect(source).not.toContain('intakeSeriesRoot')
    expect(source).not.toContain('intakeMoviesRoot')
  })

  it('queues the repair anyway when no artwork could be found', async () => {
    // Nobody in the folder, and a database that answers nothing useful.
    const path = await film(join(library, 'Dune (2021).m4v'))
    const { posters, asked } = kit(
      settings({ tmdbCredential: '0123456789abcdef0123456789abcdef' }),
      { refuse: true }
    )
    const probed = await probe(path)
    const staged = await posters.stage({
      file: probed,
      targetContainer: 'mp4',
      // The lookup did identify it, so the database rung has everything it
      // needs — and the database is the thing that is down.
      match: { provider: 'tmdb', id: '438631', kind: 'movie', title: 'Dune', year: '2021', tmdbId: 438631, pathMatch: false }
    })

    expect(staged, 'the ladder refused').toBeUndefined()
    expect(asked(), 'and it did try').toEqual(['https://api.themoviedb.org/3/movie/438631/images?api_key=0123456789abcdef0123456789abcdef'])
    // Nothing was written beside the film for a picture nobody found.
    expect((await readdir(library)).filter((name) => name.startsWith('.'))).toEqual([])

    // And the repair is exactly the repair it is today.
    const where = settings()
    const result = analyzeEditOnly(probed, where, { tags: { title: 'Dune' } })
    const job = await run(result, where, withPicture({ tags: { title: 'Dune' } }, staged?.path))
    expect(job.state, said(job)).toBe('done')
    expect((await probe(path)).tags.title).toBe('Dune')
  }, 240_000)

  /*
   * The second rung, and the reason the lookup's match is carried this far.
   * A folder where nobody is in is the ordinary case for a film, and without
   * the match in hand there would be nothing to ask a database about.
   */
  it('asks themoviedb.org about the film the lookup just identified', async () => {
    const picture = new Uint8Array(await readFile(await poster(join(dir, 'fetched.jpg'))))
    const path = await film(join(library, 'Dune (2021).m4v'))
    const { posters, asked } = kit(
      settings({ tmdbCredential: '0123456789abcdef0123456789abcdef' }),
      { images: { posters: [{ file_path: '/dune.jpg', aspect_ratio: 0.667 }] }, image: picture }
    )
    const staged = await posters.stage({
      file: await probe(path),
      targetContainer: 'mp4',
      match: { provider: 'tmdb', id: '438631', kind: 'movie', title: 'Dune', year: '2021', tmdbId: 438631, pathMatch: false }
    })

    expect(staged?.from).toBe('themoviedb.org')
    expect(same(new Uint8Array(await readFile(staged!.path)))).toEqual(same(picture))
    expect(asked()).toContain('https://image.tmdb.org/t/p/w780/dune.jpg')
  }, 180_000)

  it('does nothing at all when the setting is off', async () => {
    const picture = await poster(join(dir, 'poster.jpg'))
    await film(join(library, 'Dune (2021) - Extended.m4v'), picture)
    const path = await film(join(library, 'Dune (2021).m4v'))

    const { posters, asked } = kit(settings({ artwork: false }))
    expect(await posters.stage({ file: await probe(path), targetContainer: 'mp4' })).toBeUndefined()
    expect(asked()).toEqual([])
    expect((await readdir(library)).filter((name) => name.startsWith('.'))).toEqual([])
  }, 180_000)

  it('asks nothing for a file on its way to Matroska', async () => {
    const picture = await poster(join(dir, 'poster.jpg'))
    await film(join(library, 'Dune (2021) - Extended.m4v'), picture)
    const path = await film(join(library, 'Dune (2021).m4v'))

    const { posters } = kit(settings())
    expect(await posters.stage({ file: await probe(path), targetContainer: 'mkv' })).toBeUndefined()
  }, 180_000)
})

/* ------------------------------------------------------------------ *
 * A file that already carries one
 * ------------------------------------------------------------------ */

describe.skipIf(!enabled)('a file that already has artwork', () => {
  it('leaves a file that already has artwork alone', async () => {
    const mine = await poster(join(dir, 'mine.jpg'), 'green')
    const theirs = await poster(join(dir, 'theirs.jpg'), 'blue')
    await film(join(library, 'Dune (2021) - Extended.m4v'), theirs)
    const path = await film(join(library, 'Dune (2021).m4v'), mine)

    const { posters } = kit(settings())
    const probed = await probe(path)
    expect(probed.streams.some((s) => s.disposition.attachedPic), 'the premise: it has one').toBe(true)

    expect(await posters.stage({ file: probed, targetContainer: 'mp4' })).toBeUndefined()
    expect((await readdir(library)).filter((name) => name.startsWith('.'))).toEqual([])
  }, 180_000)

  it('replaces it when the user asked', async () => {
    const mine = await poster(join(dir, 'mine.jpg'), 'green')
    const theirs = await poster(join(dir, 'theirs.jpg'), 'blue')
    const neighbour = await film(join(library, 'Dune (2021) - Extended.m4v'), theirs)
    const path = await film(join(library, 'Dune (2021).m4v'), mine)
    const next = await readArtwork(neighbour, localHost())
    const own = await readArtwork(path, localHost())
    expect(same(next!.bytes), 'the premise: the two differ').not.toEqual(same(own!.bytes))

    const { posters } = kit(settings())
    const staged = await posters.stage({
      file: await probe(path),
      targetContainer: 'mp4',
      edits: { replaceArtwork: true }
    })

    expect(staged, 'the box was ticked, so a picture was found').toBeDefined()
    const bytes = same(new Uint8Array(await readFile(staged!.path)))
    expect(bytes).toEqual(same(next!.bytes))
    // The one thing it must not do: hand the file back its own picture.
    expect(bytes).not.toEqual(same(own!.bytes))
  }, 180_000)

  /*
   * The file is sitting in the folder the scan walks, and it is the only
   * copy of itself in there. Left in the scan it answers as its own
   * neighbour — the ladder stops on the first rung, the database is never
   * asked, and "replace" writes back the picture it was asked to replace.
   */
  it('does not let the file answer as its own neighbour', async () => {
    const fetched = new Uint8Array(await readFile(await poster(join(dir, 'fetched.jpg'), 'yellow')))
    const mine = await poster(join(dir, 'mine.jpg'), 'green')
    const path = await film(join(library, 'Dune (2021).m4v'), mine)
    const own = await readArtwork(path, localHost())
    expect(own?.bytes.length, 'the premise: it carries one, and nobody else is in').toBeGreaterThan(0)

    const { posters } = kit(
      settings({ tmdbCredential: '0123456789abcdef0123456789abcdef' }),
      { images: { posters: [{ file_path: '/dune.jpg', aspect_ratio: 0.667 }] }, image: fetched }
    )
    const staged = await posters.stage({
      file: await probe(path),
      targetContainer: 'mp4',
      edits: { replaceArtwork: true },
      match: { provider: 'tmdb', id: '438631', kind: 'movie', title: 'Dune', year: '2021', tmdbId: 438631, pathMatch: false }
    })

    expect(staged?.from, 'the database was asked, because nobody was in').toBe('themoviedb.org')
    const bytes = same(new Uint8Array(await readFile(staged!.path)))
    expect(bytes).toEqual(same(fetched))
    expect(bytes).not.toEqual(same(own!.bytes))
  }, 180_000)
})

/* ------------------------------------------------------------------ *
 * The repair that writes nothing but tags
 * ------------------------------------------------------------------ */

describe.skipIf(!tagsOnlyReady)('an edit that is the whole repair', () => {
  it('writes it in place when the edit is the only thing being done', async () => {
    const picture = await poster(join(dir, 'poster.jpg'), 'red', '300x450')
    // A file with room behind its header and no picture in it.
    const path = await film(join(library, 'Dune (2021).m4v'), await poster(join(dir, 'big.jpg'), 'blue'))
    await strikePoster(path)
    const probed = await probe(path)
    expect(await readArtwork(path, localHost()), 'the premise: it carries nothing').toBeUndefined()

    const where = settings()
    const edits: MetadataEdit = { tags: { title: 'Dune' }, artworkPath: picture }
    const result = analyzeEditOnly(probed, where, edits)
    const job = await run(result, where, edits, { mp4tagsPath: MP4TAGS!, qtFaststartPath: QT_FASTSTART! })

    expect(job.state, said(job)).toBe('done')
    // mp4tags, not ffmpeg: the film was not copied to put a picture in it.
    expect(job.command?.[0], 'the header was edited where the file lies').toBe(MP4TAGS)

    const after = await probe(path)
    expect(after.tags.title).toBe('Dune')
    expect(after.faststart, 'the index is still at the front').toBe(true)
    const written = await readArtwork(path, localHost())
    expect(same(written!.bytes)).toEqual(same(new Uint8Array(await readFile(picture))))
    expect(said(job)).toContain('Wrote the artwork into the header')
  }, 240_000)

  it('writes the tags anyway when the picture will not fit', async () => {
    // No room: `+faststart` leaves eight bytes behind the header, and a
    // picture needs more than eight bytes.
    const picture = await poster(join(dir, 'poster.jpg'))
    const path = await film(join(library, 'Dune (2021).m4v'))
    const probed = await probe(path)

    const where = settings()
    const edits: MetadataEdit = { tags: { title: 'Dune' }, artworkPath: picture }
    const result = analyzeEditOnly(probed, where, edits)
    const job = await run(result, where, edits, { mp4tagsPath: MP4TAGS!, qtFaststartPath: QT_FASTSTART! })

    expect(job.state, said(job)).toBe('done')
    // The whole of the claim: the tags went in, the picture did not, and the
    // film was not rewritten to make room for it.
    expect(job.command?.[0], 'no fallback to a full rewrite').toBe(MP4TAGS)
    expect((await probe(path)).tags.title).toBe('Dune')
    expect(await readArtwork(path, localHost())).toBeUndefined()
    expect(said(job)).toContain('no room for it beside the header')
    expect(said(job)).toContain('waiting for a rewrite')
  }, 240_000)

  it('writes the tags anyway when the picture has gone', async () => {
    const path = await film(join(library, 'Dune (2021).m4v'))
    const probed = await probe(path)
    const where = settings()
    const edits: MetadataEdit = { tags: { title: 'Dune' }, artworkPath: join(dir, 'never-written.jpg') }
    const job = await run(analyzeEditOnly(probed, where, edits), where, edits, {
      mp4tagsPath: MP4TAGS!,
      qtFaststartPath: QT_FASTSTART!
    })

    expect(job.state, said(job)).toBe('done')
    expect(job.command?.[0]).toBe(MP4TAGS)
    expect((await probe(path)).tags.title).toBe('Dune')
  }, 240_000)
})

/* ------------------------------------------------------------------ *
 * Nothing is left behind
 * ------------------------------------------------------------------ */

describe.skipIf(!enabled)('the file the picture waited in', () => {
  async function stageOne(): Promise<{ store: ReturnType<typeof posterStore>; path: string }> {
    const picture = await poster(join(dir, 'poster.jpg'))
    await film(join(library, 'Dune (2021) - Extended.m4v'), picture)
    const path = await film(join(library, 'Dune (2021).m4v'))
    const { posters, store } = kit(settings())
    const staged = await posters.stage({ file: await probe(path), targetContainer: 'mp4' })
    expect(staged).toBeDefined()
    expect(existsSync(staged!.path)).toBe(true)
    return { store, path: staged!.path }
  }

  it('goes when the repair that held it is done', async () => {
    const { store, path } = await stageOne()
    store.hold('job-1', path)
    store.noteJob({ id: 'job-1', state: 'done' } as Job)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(existsSync(path)).toBe(false)
  }, 180_000)

  it('goes when the repair failed, was skipped, or was cancelled before it started', async () => {
    for (const state of ['failed', 'skipped', 'cancelled'] as const) {
      const { store, path } = await stageOne()
      store.hold(`job-${state}`, path)
      store.noteJob({ id: `job-${state}`, state } as Job)
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(existsSync(path), `a ${state} repair leaves nothing behind`).toBe(false)
      await rm(join(library, 'Dune (2021).m4v'), { force: true })
      await rm(join(library, 'Dune (2021) - Extended.m4v'), { force: true })
    }
  }, 240_000)

  it('stays while the repair is still queued or running', async () => {
    const { store, path } = await stageOne()
    store.hold('job-2', path)
    store.noteJob({ id: 'job-2', state: 'queued' } as Job)
    store.noteJob({ id: 'job-2', state: 'running' } as Job)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(existsSync(path)).toBe(true)
  }, 180_000)

  it('goes when no repair was ever queued for it', async () => {
    const { store, path } = await stageOne()
    // The throw path: `enqueue` refused, so nothing will ever read it.
    store.drop(path)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(existsSync(path)).toBe(false)
  }, 180_000)

  it('is handed to the queue to look after, and dropped when a repair ends', async () => {
    const source = await readFile(bridge, 'utf8')
    expect(source).toContain('stagedPosters.hold(job.id, picture.path)')
    expect(source).toContain('stagedPosters.noteJob(job)')
    expect(source).toContain('stagedPosters.drop(picture.path)')
  })
})

/* ------------------------------------------------------------------ *
 * The control that asks for a replacement
 * ------------------------------------------------------------------ */

describe('the metadata screen', () => {
  it('offers to replace the artwork, off by default and only where there is some', async () => {
    const source = await readFile(dialog, 'utf8')
    expect(source).toContain('Replace the artwork this file already has')
    expect(source).toContain('useState(false)')
    expect(source).toContain('coverArtStreams(file).length > 0')
    // The offer is inside the `hasArtwork` branch: nothing to replace, no box.
    expect(source).toContain('{hasArtwork ? (')
    expect(source.indexOf('{hasArtwork ? (')).toBeLessThan(
      source.indexOf('Replace the artwork this file already has')
    )
  })

  it('puts it on the edit, and only when there is something to replace', async () => {
    const source = await readFile(dialog, 'utf8')
    expect(source).toContain('hasArtwork && replaceArtwork ? { tags, tracks, replaceArtwork: true }')
  })
})
