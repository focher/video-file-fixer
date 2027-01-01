/**
 * Giving a file in the library the picture its folder already uses.
 *
 * Arrivals does this on a conveyor; this is the other half of the app, where
 * somebody selects files and presses Repair. The rules are the same ones —
 * the neighbours first, a database only when nobody is in, and a file that
 * already carries a picture left alone — but four of the decisions are the
 * Library's own and are what these pin down:
 *
 *   - **Where the ladder starts.** At the file's own parent folder. Not at
 *     the watch folder's series root, which is empty for everybody who has
 *     never switched Arrivals on; rooting there would leave the neighbour
 *     rung permanently dead for them.
 *   - **A file that already has one.** Left alone, unless the checkbox on
 *     the metadata screen was ticked — and then the new picture replaces it
 *     rather than joining it, the file's own picture is not allowed to
 *     answer as its own neighbour, and ticking the box is a repair all by
 *     itself that does not copy the film.
 *   - **A repair that writes nothing but tags.** There is no ffmpeg command
 *     for a poster to ride in on, so it goes into the header where the file
 *     lies — and where there is no room for it, the tags are written anyway
 *     and the picture is the only thing that did not happen.
 *   - **When not to look at all.** The setting off, a file on its way to
 *     Matroska, and report-only mode, which promises that nothing at all is
 *     written and must not leave a hidden poster beside somebody's film.
 *
 * Over all of it, the rule that outranks every other: **artwork can never
 * hold up a repair.** No neighbour, no credential, a database that is down,
 * a header with no room — each of them is a file repaired exactly as it is
 * repaired today, with no picture.
 *
 * Most of what is below needs no ffmpeg: a `MediaFile` is a fixture and the
 * database rung answers from a stub, so a bare machine still runs them. The
 * ones that are skipped without real binaries are the ones that have to read
 * a real `covr` out of a real file, which is the thing no fixture can fake.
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
import { analyzeFile } from '@shared/plex/analyze.js'
import { analyzeEditOnly } from '@shared/plex/edit-only.js'
import { lookUpForRepair, wasFound } from '@shared/plex/auto-metadata.js'
import { readArtwork } from '@shared/plex/itunes-atoms.js'
import { libraryArtwork, posterStore } from '@shared/plex/library-artwork.js'
import { stagePastedArtwork } from '@shared/plex/pasted-artwork.js'
import { changesAnything, isEmptyEdit } from '@shared/plex/metadata.js'
import { probeFile } from '@shared/plex/probe.js'
import { RepairRunner } from '@shared/plex/runner.js'
import type { MetadataSession } from '@shared/metadata/service.js'
import type { MetadataMatch } from '@shared/metadata/providers/types.js'
import type { AnalysisResult, AppSettings, Job, MediaFile, MetadataEdit } from '@shared/types.js'
import type { HttpReply, HttpRequest } from '@shared/providers/http.js'
import { coverArt, mainAudio, mp4, video } from './fixtures.js'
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

/**
 * A file as the scan hands it over, without going near a disk.
 *
 * Enough for every question about *whether* to look for a picture and
 * *where*; only the questions about reading a real `covr` need real bytes.
 */
function listed(fileName: string, extras: Partial<MediaFile> = {}): MediaFile {
  return mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], {
    faststart: true,
    container: 'mp4',
    extension: '.m4v',
    path: join(library, fileName),
    fileName,
    ...extras
  })
}

/** The same file, with a poster already muxed into it. */
function listedWithArtwork(fileName: string): MediaFile {
  return mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' }), coverArt()], {
    faststart: true,
    container: 'mp4',
    extension: '.m4v',
    path: join(library, fileName),
    fileName
  })
}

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
async function film(
  path: string,
  picture?: string,
  tags: Record<string, string> = {},
  { faststart = true }: { faststart?: boolean } = {}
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
      '-metadata:s:v:0', 'language=eng', '-metadata:s:a:0', 'language=eng',
      ...metadata,
      // Index at the back where a test asks for it: that is the one plan the
      // rules build for a file with nothing else wrong, and it is how to get
      // a repair ffmpeg has to run without dropping a stream to do it.
      ...(faststart ? ['-movflags', '+faststart'] : []),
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

/** Settings with a key in them, for the tests that reach the database rung. */
const KEY = '0123456789abcdef0123456789abcdef'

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
  const posters = libraryArtwork({ host: localHost(), settings: appSettings, fetch, store, overrides: {} })
  return { posters, store, asked: (): readonly string[] => asked }
}

/** Not a real picture, and not one anything here has to decode. */
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00])

/** The one reply TMDB gives when it has a poster. */
const ONE_POSTER = { posters: [{ file_path: '/dune.jpg', aspect_ratio: 0.667 }] }

/** What the bridge builds out of the plan's edits and a staged picture. */
function withPicture(edits: MetadataEdit | undefined, path: string | undefined): MetadataEdit | undefined {
  return path ? { ...(edits ?? {}), artworkPath: path } : edits
}

/** A metadata service that answers with exactly what it is handed. */
function service(matches: MetadataMatch[]): MetadataSession {
  return {
    lookUp: async () => ({ provider: 'tmdb', matches }),
    fillIn: async (one: MetadataMatch) => one,
    tellTheLibrary: async () => undefined,
    forget: () => undefined
  } as unknown as MetadataSession
}

/** What themoviedb.org's own search would have produced for this film. */
function dune(over: Partial<MetadataMatch> = {}): MetadataMatch {
  return { provider: 'tmdb', kind: 'movie', id: '438631', title: 'Dune', year: '2021', tmdbId: 438631, ...over } as MetadataMatch
}

/** Run one job to its end, or say where it got to. */
async function run(
  result: AnalysisResult,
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
 * When it looks, and when it does not
 * ------------------------------------------------------------------ */

describe('whether the Library goes looking at all', () => {
  it('does nothing at all when the setting is off', async () => {
    const { posters, asked } = kit(settings({ artwork: false, tmdbCredential: KEY }), {
      images: ONE_POSTER,
      image: JPEG
    })
    const staged = await posters.stage({
      file: listed('Dune (2021).m4v'),
      targetContainer: 'mp4',
      mode: 'safe-remux',
      match: dune()
    })

    expect(staged).toBeUndefined()
    expect(asked()).toEqual([])
    expect(await readdir(library)).toEqual([])
  })

  it('asks nothing for a file on its way to Matroska', async () => {
    const { posters, asked } = kit(settings({ tmdbCredential: KEY }), { images: ONE_POSTER, image: JPEG })
    const staged = await posters.stage({
      file: listed('Dune (2021).mkv'),
      targetContainer: 'mkv',
      mode: 'safe-remux',
      match: dune()
    })

    expect(staged).toBeUndefined()
    expect(asked()).toEqual([])
    expect(await readdir(library)).toEqual([])
  })

  /*
   * Report-only mode says, in those words, that nothing was written. A
   * hidden poster beside somebody's film is a thing written — and the repair
   * it would have been staged for is skipped the instant it is queued, so
   * there is nothing for it to be staged for either.
   */
  it('stages nothing in report-only mode, which promises it writes nothing', async () => {
    const { posters, asked } = kit(settings({ tmdbCredential: KEY }), { images: ONE_POSTER, image: JPEG })
    const staged = await posters.stage({
      file: listed('Dune (2021).m4v'),
      targetContainer: 'mp4',
      mode: 'report',
      match: dune()
    })

    expect(staged).toBeUndefined()
    expect(asked(), 'report mode asks nothing of anybody').toEqual([])
    expect(await readdir(library), 'and writes nothing beside the film').toEqual([])
  })

  /*
   * A picture pasted in on the metadata screen arrives here as
   * `edits.artworkPath`, and the ladder's job is then to get out of the way
   * — but to get out of the way by handing it back, not by declining.
   *
   * The caller does two things with what `stage` returns: it puts the path
   * on the edit, and it makes the repair the owner of the file so that it is
   * removed when that repair ends. Declining would leave the path on the
   * edit, which is where the dialog already put it, and nobody owning the
   * hidden file.
   */
  it('hands a pasted picture straight back, and never goes looking', async () => {
    const { posters, asked } = kit(settings({ tmdbCredential: KEY }), { images: ONE_POSTER, image: JPEG })
    const pasted = join(library, '.Dune (2021).m4v.artwork.png')
    const staged = await posters.stage({
      file: listed('Dune (2021).m4v'),
      targetContainer: 'mp4',
      mode: 'safe-remux',
      edits: { artworkPath: pasted },
      match: dune()
    })

    expect(staged).toEqual({ path: pasted, from: 'a picture already chosen for this file' })
    // The regression this exists for: the database had a poster ready and
    // would have answered, and the caller would have written its path over
    // the one somebody chose by hand.
    expect(asked(), 'nobody is asked for a picture that is already chosen').toEqual([])
    expect(await readdir(library), 'and no second poster is written beside the film').toEqual([])
  })

  /*
   * And the other half of that, which is what stops the guard above from
   * being "fixed" by switching the ladder off altogether: with nothing
   * pasted, the same call in the same folder still goes and finds one.
   */
  it('still goes looking when nothing was pasted', async () => {
    const { posters, asked } = kit(settings({ tmdbCredential: KEY }), { images: ONE_POSTER, image: JPEG })
    const staged = await posters.stage({
      file: listed('Dune (2021).m4v'),
      targetContainer: 'mp4',
      mode: 'safe-remux',
      edits: { tags: { title: 'Dune' } },
      match: dune()
    })

    expect(staged?.from).toBe('themoviedb.org')
    expect(asked()).toContain('https://image.tmdb.org/t/p/w780/dune.jpg')
  })

  /*
   * Report-only mode, and the one case where "stage nothing" is the wrong
   * answer.
   *
   * The rule above it is right and stands: report mode writes nothing, so
   * the ladder does not go looking and no poster is written. But a pasted
   * picture was written at paste time, before any run, by somebody who
   * asked for it and watched it appear. Returning nothing for it here would
   * mean no repair ever owned it — and a report-mode job is skipped the
   * instant it is queued, so there would never be another chance. The file
   * would sit beside the film for good.
   *
   * This project has shipped a report-mode write once already. The promise
   * report mode makes is that the *run* changes nothing, and handing the
   * path back writes nothing new: it only says who cleans it up.
   */
  it('hands a pasted picture back even in report mode, so something still owns it', async () => {
    const { posters, asked } = kit(settings({ tmdbCredential: KEY }), { images: ONE_POSTER, image: JPEG })
    const pasted = join(library, '.Dune (2021).m4v.artwork.png')
    const staged = await posters.stage({
      file: listed('Dune (2021).m4v'),
      targetContainer: 'mp4',
      mode: 'report',
      edits: { artworkPath: pasted },
      match: dune()
    })

    expect(staged).toEqual({ path: pasted, from: 'a picture already chosen for this file' })
    expect(asked(), 'report mode still asks nobody for anything').toEqual([])
    expect(await readdir(library), 'and still writes nothing beside the film').toEqual([])
  })

  it('never reads the film it is finding a picture for', async () => {
    /*
     * The film rung matches by stem, so the file being repaired is
     * candidate zero on every film repair: read, found to carry nothing,
     * and moved past — one round trip over the share for an answer already
     * known, and one unit of the read budget. The episode rung has always
     * dropped it by name.
     *
     * And only it. A same-stem file under another extension is a real
     * neighbour — the duplicate shape this app ships a finder for — and its
     * picture belongs on the one being repaired, so it is still read.
     */
    const mine = join(library, 'Dune (2021).m4v')
    const duplicate = join(library, 'Dune (2021).mp4')
    const stub = Uint8Array.from([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70])
    await writeFile(mine, stub)
    await writeFile(duplicate, stub)

    const reads: string[] = []
    const real = localHost()
    const watched = {
      ...real,
      readRange: async (path: string, offset: number, length: number) => {
        reads.push(path)
        return real.readRange(path, offset, length)
      }
    }
    const posters = libraryArtwork({
      host: watched,
      settings: settings(),
      fetch: async () => ({ status: 404 }),
      store: posterStore(),
      overrides: {}
    })
    await posters.stage({
      file: listed('Dune (2021).m4v'),
      targetContainer: 'mp4',
      mode: 'safe-remux'
    })

    expect(reads, 'its own header is not news').not.toContain(mine)
    expect(reads, 'the other copy of the film still is').toContain(duplicate)
  })

  it('leaves a file that already has artwork alone', async () => {
    const { posters, asked } = kit(settings({ tmdbCredential: KEY }), { images: ONE_POSTER, image: JPEG })
    const staged = await posters.stage({
      file: listedWithArtwork('Dune (2021).m4v'),
      targetContainer: 'mp4',
      mode: 'safe-remux',
      match: dune()
    })

    expect(staged).toBeUndefined()
    expect(asked()).toEqual([])
    expect(await readdir(library)).toEqual([])
  })

  it('queues the repair anyway when no artwork could be found', async () => {
    // Nobody in the folder, and a database that is down.
    const { posters, asked } = kit(settings({ tmdbCredential: KEY }), { refuse: true })
    const staged = await posters.stage({
      file: listed('Dune (2021).m4v'),
      targetContainer: 'mp4',
      mode: 'safe-remux',
      match: dune()
    })

    expect(staged, 'the ladder refused').toBeUndefined()
    // Both rungs were climbed: Apple's handshake went unanswered by the
    // transport above, and TMDB refused outright.
    expect(asked(), 'and it did try').toEqual([
      'https://uts-api.itunes.apple.com/uts/v3/configurations?caller=js&v=82&sf=143441&locale=en-US',
      `https://api.themoviedb.org/3/movie/438631/images?api_key=${KEY}`
    ])
    // Nothing was written beside the film for a picture nobody found.
    expect(await readdir(library)).toEqual([])
  })

  /*
   * The same claim through the real runner, with real bytes: a repair whose
   * ladder came back empty is the repair it is today.
   */
  it.skipIf(!tagsOnlyReady)('and the repair itself finishes exactly as it does today', async () => {
    const path = await film(join(library, 'Dune (2021).m4v'))
    const where = settings()
    const edits: MetadataEdit = { tags: { title: 'Dune' } }
    const job = await run(analyzeEditOnly(await probe(path), where, edits), where, withPicture(edits, undefined), {
      mp4tagsPath: MP4TAGS!,
      qtFaststartPath: QT_FASTSTART!
    })

    expect(job.state, said(job)).toBe('done')
    expect((await probe(path)).tags.title).toBe('Dune')
  }, 240_000)
})

/* ------------------------------------------------------------------ *
 * The database rung, and the match that makes it reachable
 * ------------------------------------------------------------------ */

describe('asking themoviedb.org', () => {
  it('carries the match the lookup settled, so there is something to ask about', async () => {
    const outcome = await lookUpForRepair(listed('Dune.2021.1080p.WEB-DL.x264-GROUP.m4v'), service([dune()]), 'movie')
    expect(wasFound(outcome)).toBe(true)
    if (!wasFound(outcome)) return
    // Not a literal written out here: what the app's own lookup hands back.
    expect(outcome.match.tmdbId).toBe(438631)

    const { posters, asked } = kit(settings({ tmdbCredential: KEY }), { images: ONE_POSTER, image: JPEG })
    const staged = await posters.stage({
      file: listed('Dune.2021.1080p.WEB-DL.x264-GROUP.m4v'),
      targetContainer: 'mp4',
      mode: 'safe-remux',
      match: outcome.match
    })

    expect(staged?.from).toBe('themoviedb.org')
    expect(same(new Uint8Array(await readFile(staged!.path)))).toEqual(same(JPEG))
    expect(asked()).toContain('https://image.tmdb.org/t/p/w780/dune.jpg')
  })

  /*
   * The other half, and the one that was unreachable: an edit made by hand
   * means no lookup runs, so unless the match comes in on the edit there is
   * nothing to ask the database about and the rung can never fire.
   */
  it('takes the match off an edit that was made by hand', async () => {
    const outcome = await lookUpForRepair(listed('Dune.2021.m4v'), service([dune()]), 'movie')
    expect(wasFound(outcome)).toBe(true)
    if (!wasFound(outcome)) return
    // What the metadata screen puts on the edit when somebody picks a match.
    const edits: MetadataEdit = { tags: outcome.tags, tracks: {}, match: outcome.match }

    const { posters } = kit(settings({ tmdbCredential: KEY }), { images: ONE_POSTER, image: JPEG })
    const staged = await posters.stage({
      file: listed('Dune.2021.m4v'),
      targetContainer: 'mp4',
      mode: 'safe-remux',
      // Exactly what the bridge passes on the manual path: no lookup ran,
      // so `identified` is undefined and the edit's own match is all there is.
      edits,
      match: edits.match
    })

    expect(staged?.from).toBe('themoviedb.org')
  })

  it('is how the bridge resolves it, on both paths', async () => {
    const source = await readFile(bridge, 'utf8')
    expect(source).toContain('identified = outcome.match')
    expect(source).toContain('match: identified ?? planEdits?.match')
  })

  it('is put on the edit by both metadata screens', async () => {
    expect(await readFile(dialog, 'utf8')).toContain('setIdentified(full)')
    const bulk = fileURLToPath(new URL('../src/renderer/src/components/BulkMetadataDialog.tsx', import.meta.url))
    expect(await readFile(bulk, 'utf8')).toContain('match: found.match')
  })

  /*
   * And dropped the moment the tags stop describing it. The match is a
   * whole provider answer kept so the fetch rung can ask for that film's
   * poster; change the title by hand afterwards and it names a different
   * film from the one on screen, and the rung would write that film's
   * poster in. Rung 1 usually saves it — a film with no neighbours is
   * exactly the case rung 2 exists for.
   */
  it('is dropped by the single screen as soon as a tag is typed', async () => {
    const source = await readFile(dialog, 'utf8')
    expect(source).toContain('setIdentified(undefined)')
    // Every tag field goes through the one writer that drops it, rather
    // than through a `setTags` of its own.
    expect(source).not.toContain('setTags((p) => ({ ...p, [tag.key]: event.target.value }))')
    expect(source.match(/editTag\(tag\.key, event\.target\.value\)/g) ?? []).toHaveLength(3)
  })
})

/* ------------------------------------------------------------------ *
 * A file that already carries one
 * ------------------------------------------------------------------ */

describe('a file that already has artwork', () => {
  /*
   * The file is sitting in the folder the scan walks, and it is the only
   * copy of itself in there. Left in the scan it answers as its own
   * neighbour — the ladder stops on the first rung, the database is never
   * asked, and "replace" writes back the picture it was asked to replace.
   */
  it.skipIf(!enabled)('does not let the file answer as its own neighbour', async () => {
    const mine = await poster(join(dir, 'mine.jpg'), 'green')
    const path = await film(join(library, 'Dune (2021).m4v'), mine)
    const own = await readArtwork(path, localHost())
    expect(own?.bytes.length, 'the premise: it carries one, and nobody else is in').toBeGreaterThan(0)

    const { posters } = kit(settings({ tmdbCredential: KEY }), { images: ONE_POSTER, image: JPEG })
    const staged = await posters.stage({
      file: await probe(path),
      targetContainer: 'mp4',
      mode: 'safe-remux',
      edits: { replaceArtwork: true },
      match: dune()
    })

    expect(staged?.from, 'the database was asked, because nobody was in').toBe('themoviedb.org')
    const bytes = same(new Uint8Array(await readFile(staged!.path)))
    expect(bytes).toEqual(same(JPEG))
    expect(bytes).not.toEqual(same(own!.bytes))
  }, 180_000)

  it.skipIf(!enabled)('replaces it when the user asked', async () => {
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
      mode: 'safe-remux',
      edits: { replaceArtwork: true }
    })

    expect(staged, 'the box was ticked, so a picture was found').toBeDefined()
    const bytes = same(new Uint8Array(await readFile(staged!.path)))
    expect(bytes).toEqual(same(next!.bytes))
    // The one thing it must not do: hand the file back its own picture.
    expect(bytes).not.toEqual(same(own!.bytes))
  }, 180_000)
})

/* ------------------------------------------------------------------ *
 * Ticking the box is a repair of its own
 * ------------------------------------------------------------------ */

describe('an edit whose only content is the picture', () => {
  it('counts as having asked for something, so Save is offered', () => {
    const file = listedWithArtwork('Dune (2021).m4v')
    const edit: MetadataEdit = { tags: {}, tracks: {}, replaceArtwork: true }
    expect(isEmptyEdit(edit), 'it asks for something').toBe(false)
    expect(changesAnything(edit, file), 'and it differs from the file').toBe(true)
    // Which together are exactly the metadata screen's `worthDoing`.
    expect(!isEmptyEdit(edit) && changesAnything(edit, file)).toBe(true)
  })

  it('is nothing at all when the box is not ticked', () => {
    const file = listedWithArtwork('Dune (2021).m4v')
    const edit: MetadataEdit = { tags: {}, tracks: {} }
    expect(isEmptyEdit(edit)).toBe(true)
    expect(changesAnything(edit, file)).toBe(false)
  })

  it('plans as work rather than as nothing to do', () => {
    const file = listedWithArtwork('Dune (2021).m4v')
    const plan = analyzeEditOnly(file, settings(), { tags: {}, tracks: {}, replaceArtwork: true }).plan
    expect(plan.strategy).not.toBe('none')
    expect(plan.actions[0]?.label).toContain('new artwork')
    expect(plan.askedFor).toContain('the artwork this file already has to be replaced')
    // No tags: there is nothing for mp4tags to do, which is why the runner
    // needs a path of its own for this.
    expect(plan.metadataTags).toBeUndefined()
  })

  /*
   * And where it will not fit, the file is left exactly as it was and the
   * film is not copied on the off chance. What the log says here is *not*
   * what the tag path says: "waiting for a rewrite" would point at a button
   * that does not exist, because this file has nothing else wrong with it
   * and so nothing will ever rewrite it.
   */
  it.skipIf(!enabled)('says so, and copies nothing, when there is no room for it', async () => {
    // Replacing a small picture with a much bigger one: the header would
    // have to grow past the padding behind it.
    const mine = await poster(join(dir, 'mine.jpg'), 'green', '120x180')
    const theirs = await poster(join(dir, 'theirs.jpg'), 'blue', '1400x2100')
    const path = await film(join(library, 'Dune (2021).m4v'), mine)
    const before = await readArtwork(path, localHost())
    const sizeBefore = (await localHost().stat(path))!.sizeBytes

    const where = settings()
    const edits: MetadataEdit = { tags: {}, tracks: {}, replaceArtwork: true, artworkPath: theirs }
    const job = await run(analyzeEditOnly(await probe(path), where, edits), where, edits)

    expect(job.state, said(job)).toBe('done')
    /*
     * Not a repair, because nothing was repaired — and not a fault either.
     * Nothing is wrong with this file: it plays, it needs nothing, and it
     * has nowhere to put a poster without being rewritten end to end. A red
     * "nothing can fix this" over it would be failing a repair over a
     * picture, which is the one thing the artwork path never does.
     */
    expect(job.outcome, 'nothing is wrong with this file, so nothing is blocked').toBe('already-right')
    expect(said(job)).toContain('no room for it beside the header')
    expect(said(job)).toContain('Nothing else about this file needs changing, so nothing is going to rewrite it')
    expect(said(job), 'no promise of a rewrite nobody will perform').not.toContain('waiting for a rewrite')
    expect(job.command, 'and no film was copied to force it in').toBeUndefined()

    // The file is exactly as it was.
    expect(same((await readArtwork(path, localHost()))!.bytes)).toEqual(same(before!.bytes))
    expect((await localHost().stat(path))!.sizeBytes).toBe(sizeBefore)
  }, 240_000)

  /*
   * And the whole of it, for real: tick the box, and the bytes go in without
   * the film being copied.
   */
  it.skipIf(!enabled)('puts the new bytes in without copying the film', async () => {
    // The picture it has is the big one, so the smaller replacement fits in
    // the room the big one is already taking.
    const mine = await poster(join(dir, 'mine.jpg'), 'green', '600x900')
    const theirs = await poster(join(dir, 'theirs.jpg'), 'blue', '200x300')
    const path = await film(join(library, 'Dune (2021).m4v'), mine)
    const before = await readArtwork(path, localHost())
    const sizeBefore = (await localHost().stat(path))!.sizeBytes

    const where = settings()
    const edits: MetadataEdit = { tags: {}, tracks: {}, replaceArtwork: true, artworkPath: theirs }
    const result = analyzeEditOnly(await probe(path), where, edits)
    const job = await run(result, where, edits)

    expect(job.state, said(job)).toBe('done')
    expect(said(job)).toContain('artwork written in place')
    // Not a copy: no ffmpeg command was ever built for this job.
    expect(job.command, 'nothing was run').toBeUndefined()

    const after = await readArtwork(path, localHost())
    expect(same(after!.bytes)).toEqual(same(new Uint8Array(await readFile(theirs))))
    expect(same(after!.bytes)).not.toEqual(same(before!.bytes))
    expect((await probe(path)).faststart, 'the index is still at the front').toBe(true)
    // The film was not rewritten: the header shrank, nothing else moved.
    expect((await localHost().stat(path))!.sizeBytes).toBe(sizeBefore)
  }, 240_000)

  /*
   * The one benign outcome, which used to wear the one hopeless heading.
   *
   * Offering a file the picture it already carries writes nothing, because
   * there is nothing to write — and `putHeader` says so. That answer came
   * back as `changed: false` and nothing else, so it was reported as "there
   * is no room for it beside the header", followed by the line explaining
   * that nothing will ever rewrite this file. Everything is fine, reported
   * as nothing can be done.
   */
  it.skipIf(!enabled)('says the picture was already there, rather than that there was no room', async () => {
    const mine = await poster(join(dir, 'mine.jpg'), 'green', '400x600')
    const path = await film(join(library, 'Dune (2021).m4v'), mine)
    const carried = await readArtwork(path, localHost())
    const sizeBefore = (await localHost().stat(path))!.sizeBytes

    // The same bytes the file already holds, offered back to it.
    const again = join(dir, 'again.jpg')
    await writeFile(again, carried!.bytes)

    const where = settings()
    const edits: MetadataEdit = { tags: {}, tracks: {}, replaceArtwork: true, artworkPath: again }
    const job = await run(analyzeEditOnly(await probe(path), where, edits), where, edits)

    expect(job.state, said(job)).toBe('done')
    expect(job.outcome, 'nothing was wrong, so nothing is blocked').toBe('already-right')
    expect(said(job)).toContain('already this picture')
    expect(said(job), 'the one thing that was never true here').not.toContain('no room')
    expect(job.command, 'and no film was copied').toBeUndefined()

    expect(same((await readArtwork(path, localHost()))!.bytes)).toEqual(same(carried!.bytes))
    expect((await localHost().stat(path))!.sizeBytes).toBe(sizeBefore)
  }, 240_000)

  /*
   * And the outcome that had no words at all. A staged picture can be gone
   * or empty by the time a queued repair runs — the file is a dotfile beside
   * somebody's film and anything may have swept it up — and that produced a
   * red row with not one line in the log to say why.
   */
  it.skipIf(!enabled)('says so when the picture it was given has gone', async () => {
    const mine = await poster(join(dir, 'mine.jpg'), 'green', '400x600')
    const path = await film(join(library, 'Dune (2021).m4v'), mine)

    const where = settings()
    const edits: MetadataEdit = {
      tags: {},
      tracks: {},
      replaceArtwork: true,
      artworkPath: join(dir, 'never-written.jpg')
    }
    const job = await run(analyzeEditOnly(await probe(path), where, edits), where, edits)

    expect(job.state, said(job)).toBe('done')
    expect(job.outcome).toBe('blocked')
    expect(said(job), 'a red row with a silent log is the worst answer available').toContain(
      'the picture that was found is no longer there'
    )
    expect(said(job)).not.toContain('no room')
  }, 240_000)

  /** The same for a staged file that exists and holds nothing. */
  it.skipIf(!enabled)('says so when the picture it was given is empty', async () => {
    const mine = await poster(join(dir, 'mine.jpg'), 'green', '400x600')
    const path = await film(join(library, 'Dune (2021).m4v'), mine)
    const empty = join(dir, 'empty.jpg')
    await writeFile(empty, new Uint8Array())

    const where = settings()
    const edits: MetadataEdit = { tags: {}, tracks: {}, replaceArtwork: true, artworkPath: empty }
    const job = await run(analyzeEditOnly(await probe(path), where, edits), where, edits)

    expect(job.state, said(job)).toBe('done')
    expect(job.outcome).toBe('blocked')
    expect(said(job)).toContain('the picture that was found is no longer there')
  }, 240_000)
})

/* ------------------------------------------------------------------ *
 * And the third thing a poster's name can turn out to be
 * ------------------------------------------------------------------ */

/*
 * Both guards asked only whether the file was there and whether it had any
 * bytes, and on macOS a directory answers yes to both. What follows differs
 * by path: the header write reads the range, throws, and reports the
 * catch-all "the artwork could not be written"; the rewrite hands the
 * directory to ffmpeg as an input and loses the whole repair over a poster.
 */
describe.skipIf(!enabled)('a folder sitting where the picture should be', () => {
  it('is reported as no picture rather than as a write that failed', async () => {
    const mine = await poster(join(dir, 'mine.jpg'), 'green', '400x600')
    const path = await film(join(library, 'Dune (2021).m4v'), mine)
    const folder = join(dir, 'folder.jpg')
    await mkdir(folder, { recursive: true })

    const where = settings()
    const edits: MetadataEdit = { tags: {}, tracks: {}, replaceArtwork: true, artworkPath: folder }
    const job = await run(analyzeEditOnly(await probe(path), where, edits), where, edits)

    expect(job.state, said(job)).toBe('done')
    expect(job.outcome).toBe('blocked')
    expect(said(job)).toContain('the picture that was found is no longer there')
    expect(said(job), 'and which of the three it is').toContain('is now a folder')
    expect(said(job), 'not the catch-all for a read that threw').not.toContain(
      'The artwork could not be written'
    )
  }, 240_000)

  it('does not cost the repair that was carrying it', async () => {
    // The rewrite path: an ordinary repair ffmpeg has to run — the index is
    // at the back — with a poster that is a folder. Handed over as `-i` it
    // fails the whole repair: a film left unrepaired over a picture, which
    // is the one thing this path may not do.
    const path = await film(join(library, 'Dune (2021).m4v'), undefined, {}, { faststart: false })
    const folder = join(dir, 'staged.jpg')
    await mkdir(folder, { recursive: true })

    const where = settings()
    const probed = await probe(path)
    expect(probed.faststart, 'the premise: a repair of its own to do').toBe(false)
    const result = analyzeFile(probed, where)
    const job = await run(result, where, { artworkPath: folder })

    expect(job.state, said(job)).toBe('done')
    expect(job.outcome).toBe('repaired')
    expect((await probe(path)).faststart, 'and it did it').toBe(true)
  }, 240_000)
})

/* ------------------------------------------------------------------ *
 * An edit that is a tag and a picture at once
 * ------------------------------------------------------------------ */

describe.skipIf(!enabled)('an edit that patches the header and brings a picture', () => {
  /*
   * A language tag is patched into fixed-width fields where the file lies,
   * which is cheaper than either of the other two header paths and is
   * therefore the one such an edit takes. The picture has to go with it:
   * dropping it there would mean an edit that asked for two things and did
   * one, without saying so.
   */
  it('writes both, and copies nothing', async () => {
    const mine = await poster(join(dir, 'mine.jpg'), 'green', '600x900')
    const theirs = await poster(join(dir, 'theirs.jpg'), 'blue', '200x300')
    const path = await film(join(library, 'Dune (2021).m4v'), mine)
    const probed = await probe(path)
    const audio = probed.streams.find((one) => one.kind === 'audio')!
    expect(audio.language, 'the premise: it says English today').toBe('eng')

    const where = settings()
    const edits: MetadataEdit = {
      tags: {},
      tracks: { [audio.index]: { language: 'fra' } },
      replaceArtwork: true,
      artworkPath: theirs
    }
    const job = await run(analyzeEditOnly(probed, where, edits), where, edits)

    expect(job.state, said(job)).toBe('done')
    expect(said(job)).toContain('edited in place')
    // The header patcher runs no binary at all, so it records an empty one.
    expect(job.command ?? [], 'nothing was run').toEqual([])

    const after = await probe(path)
    // Stored as the /B code, which is the same language under another name.
    expect(['fra', 'fre']).toContain(after.streams.find((one) => one.kind === 'audio')?.language)
    expect(same((await readArtwork(path, localHost()))!.bytes)).toEqual(
      same(new Uint8Array(await readFile(theirs)))
    )
  }, 240_000)
})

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
    const staged = await posters.stage({
      file: await probe(path),
      targetContainer: 'mp4',
      mode: 'safe-remux'
    })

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
    const staged = await posters.stage({
      file: await probe(path),
      targetContainer: 'mp4',
      mode: 'safe-remux'
    })

    expect(staged, 'the sibling beside the file answered').toBeDefined()
    expect(same(new Uint8Array(await readFile(staged!.path)))).toEqual(same(carried!.bytes))
    expect(staged!.from).toBe('the other files in Season 1')
  }, 180_000)
})

describe('how the bridge wires it up', () => {
  it('never reads the watch folder’s roots to decide where to look', async () => {
    const source = await readFile(
      fileURLToPath(new URL('../src/shared/plex/library-artwork.ts', import.meta.url)),
      'utf8'
    )
    expect(source).not.toContain('intakeSeriesRoot')
    expect(source).not.toContain('intakeMoviesRoot')
  })

  /*
   * The batch loop lives in the Tauri bridge and is built out of `invoke`,
   * so what is asserted is the shape of the call: the staged path is folded
   * into the edits handed to `enqueue`, and it is staged after the lookup,
   * which is what puts the match in the ladder's hands.
   */
  it('hands the staged path to the runner as part of the edits', async () => {
    const source = await readFile(bridge, 'utf8')
    expect(source).toContain('posters.stage(')
    expect(source).toContain('artworkPath: picture.path')
    expect(source).toContain('edits: withPicture')
    expect(source.indexOf('posters.stage(')).toBeGreaterThan(source.indexOf('lookUpForRepair'))
    expect(source.indexOf('posters.stage(')).toBeLessThan(source.indexOf('edits: withPicture'))
  })

  /*
   * The seam the ladder's own tests cannot reach.
   *
   * `artworkFinder` refuses a neighbour from another series, and that
   * refusal is tested thoroughly — but only ever by handing the finder a
   * `show` directly. Whether anything in `src/` ever hands it one is a
   * different question, and nothing asked it. A caller that stopped
   * passing `show` would leave every one of those tests green and put a
   * Landman poster into an episode of Yellowstone.
   *
   * So this goes through `libraryArtwork` with a flat `TV Shows/` folder
   * holding two series, which is the shape the filter exists for. Under
   * `Show/Season NN/` the folder is already one show and the filter has
   * nothing to do.
   */
  it.skipIf(!enabled)('tells the ladder whose episode it is, so a flat folder cannot cross series', async () => {
    const art = await poster(join(dir, 'poster.jpg'), 'red', '200x300')
    // One series with a picture, one without, side by side in one folder.
    await film(join(library, 'Landman - S01E01.m4v'), art)
    const wanted = await film(join(library, 'Yellowstone - S01E02.m4v'))

    const { posters, asked } = kit(settings())
    const staged = await posters.stage({
      file: await probe(wanted),
      targetContainer: 'mp4',
      mode: 'safe-remux'
    })

    expect(staged, 'a neighbour from another series is not this episode’s poster').toBeUndefined()
    expect(asked(), 'and with no match to ask about, no service was troubled').toEqual([])
  })

  it.skipIf(!enabled)('still takes a neighbour from the same series in that flat folder', async () => {
    const art = await poster(join(dir, 'poster.jpg'), 'red', '200x300')
    await film(join(library, 'Yellowstone - S01E01.m4v'), art)
    const wanted = await film(join(library, 'Yellowstone - S01E02.m4v'))

    const { posters } = kit(settings())
    const staged = await posters.stage({
      file: await probe(wanted),
      targetContainer: 'mp4',
      mode: 'safe-remux'
    })

    expect(staged?.from, 'the same-series neighbour answered').toBe('the other files in Season 1')
    expect(staged?.path).toBeDefined()
  })

  it('stages against the mode the repair will actually run in', async () => {
    const source = await readFile(bridge, 'utf8')
    expect(source).toContain('const runAs = repairModeFor(')
    expect(source).toContain('mode: runAs,')
    // One answer, used for both: a picture staged for one mode and a repair
    // queued in another is how report mode came to write a file.
    expect(source.match(/repairModeFor\(/g)?.length).toBe(1)
  })
})

/* ------------------------------------------------------------------ *
 * Nothing is left behind
 * ------------------------------------------------------------------ */

describe('the file the picture waited in', () => {
  async function stageOne(): Promise<{ store: ReturnType<typeof posterStore>; path: string }> {
    const { posters, store } = kit(settings({ tmdbCredential: KEY }), { images: ONE_POSTER, image: JPEG })
    const staged = await posters.stage({
      file: listed('Dune (2021).m4v'),
      targetContainer: 'mp4',
      mode: 'safe-remux',
      match: dune()
    })
    expect(staged).toBeDefined()
    expect(existsSync(staged!.path)).toBe(true)
    return { store, path: staged!.path }
  }

  /** Give the removal, which is deliberately not awaited, a turn to happen. */
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50))

  it('goes when the repair that held it is done', async () => {
    const { store, path } = await stageOne()
    store.hold('job-1', path)
    store.noteJob({ id: 'job-1', state: 'done' } as Job)
    await settle()
    expect(existsSync(path)).toBe(false)
  })

  it('goes when the repair failed, was skipped, or was cancelled before it started', async () => {
    for (const state of ['failed', 'skipped', 'cancelled'] as const) {
      const { store, path } = await stageOne()
      store.hold(`job-${state}`, path)
      store.noteJob({ id: `job-${state}`, state } as Job)
      await settle()
      expect(existsSync(path), `a ${state} repair leaves nothing behind`).toBe(false)
    }
  })

  it('stays while the repair is still queued or running', async () => {
    const { store, path } = await stageOne()
    store.hold('job-2', path)
    store.noteJob({ id: 'job-2', state: 'queued' } as Job)
    store.noteJob({ id: 'job-2', state: 'running' } as Job)
    await settle()
    expect(existsSync(path)).toBe(true)
  })

  it('goes when no repair was ever queued for it', async () => {
    const { store, path } = await stageOne()
    // The throw path: `enqueue` refused, so nothing will ever read it.
    store.drop(path)
    await settle()
    expect(existsSync(path)).toBe(false)
  })

  /*
   * The one that nearly got away.
   *
   * `enqueue` finishes some jobs where it stands and reports them *before*
   * it returns — a file in a backup folder, report mode, a plan with nothing
   * to do, one needing a re-encode a safe remux will not do. The update that
   * would have cleaned the picture up has therefore already been and gone by
   * the time there is anything to own it, and the poster used to stay beside
   * the film for good.
   */
  it('goes when the repair was finished the moment it was queued', async () => {
    const { store, path } = await stageOne()
    const inBackup = listed('Dune (2021).m4v', {
      path: join(library, '.videofilefixer-backups', 'Dune (2021).m4v')
    })
    const runner = new RepairRunner(
      { ffmpegPath: '/nonexistent/ffmpeg', ffprobePath: '/nonexistent/ffprobe' },
      1,
      (job) => store.noteJob(job),
      localHost()
    )
    const job = runner.enqueue({
      result: analyzeFile(inBackup, settings()),
      settings: settings(),
      mode: 'safe-remux'
    })
    expect(job.state, 'the premise: it was over before enqueue returned').toBe('skipped')

    // What the bridge does, in the order it does it.
    store.hold(job.id, path)
    store.noteJob(job)
    await settle()
    expect(existsSync(path), 'the poster went with it').toBe(false)
  })

  /*
   * The whole chain for a pasted picture in report-only mode, end to end,
   * because that is the one combination where nothing ever runs and the
   * question "what removes it?" has to have an answer.
   *
   * The picture is written at paste time, which is before and independent of
   * any run — the user asked for it and watched it appear, so that part is
   * not report mode's business. What report mode must not do is leave it
   * there. It is reconstructed here in the order the app does it: stage the
   * paste, register the removal as the bridge does, queue a report-mode
   * repair, hold, reconcile.
   */
  it('takes a pasted picture away again when the run was report-only', async () => {
    const host = localHost()
    const film = listed('Dune (2021).m4v')
    await writeFile(film.path, 'not really a film')
    const store = posterStore()

    // What `metadata.stageArtwork` does on the bridge, both halves of it.
    const staged = await stagePastedArtwork(host, film.path, { bytes: JPEG, kind: 'jpeg' })
    expect(staged).toEqual({ path: join(library, '.Dune (2021).m4v.artwork.jpg') })
    if (!('path' in staged)) return
    store.keep(staged.path, () => host.remove(staged.path))
    expect(existsSync(staged.path), 'the premise: the paste wrote it').toBe(true)

    const runner = new RepairRunner(
      { ffmpegPath: '/nonexistent/ffmpeg', ffprobePath: '/nonexistent/ffprobe' },
      1,
      (job) => store.noteJob(job),
      host
    )
    const job = runner.enqueue({
      result: analyzeFile(film, settings()),
      settings: settings(),
      mode: 'report',
      edits: { artworkPath: staged.path, setArtwork: true }
    })
    expect(job.state, 'the premise: report mode is over before enqueue returns').toBe('skipped')

    store.hold(job.id, staged.path)
    store.noteJob(job)
    await settle()
    expect(existsSync(staged.path), 'report-only leaves nothing beside the film').toBe(false)
    expect(await readdir(library), 'and nothing else either').toEqual(['Dune (2021).m4v'])

    // The one link above that is the bridge's and not this file's: the
    // removal has to be registered at paste time, or `noteJob` would have
    // nothing to call and the chain would end one step short.
    expect(await readFile(bridge, 'utf8')).toContain(
      "if ('path' in staged) stagedPosters.keep(staged.path, () => host.remove(staged.path))"
    )
  })

  it('is handed to the queue to look after, and reconciled at once', async () => {
    const source = await readFile(bridge, 'utf8')
    expect(source).toContain('stagedPosters.hold(job.id, picture.path)')
    expect(source).toContain('stagedPosters.drop(picture.path)')
    // `noteJob` right after `hold`, for a job that already ended.
    const hold = source.indexOf('stagedPosters.hold(job.id, picture.path)')
    const after = source.indexOf('stagedPosters.noteJob(job)', hold)
    expect(after, 'the reconciling call follows the hold').toBeGreaterThan(hold)
    // And on every later update, which is the ordinary case.
    expect(source.indexOf('stagedPosters.noteJob(job)')).toBeLessThan(hold)
  })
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
 * The control that asks for a replacement
 * ------------------------------------------------------------------ */

describe('the metadata screen', () => {
  it('offers to replace the artwork, off by default and only where there is some', async () => {
    const source = await readFile(dialog, 'utf8')
    expect(source).toContain('Replace the artwork this file already has')
    expect(source).toContain('useState(false)')
    expect(source).toContain('coverArtStreams(file).length > 0')
    // The offer is inside the `hasArtwork` branch: nothing to replace, no box.
    expect(source).toContain('{!canCarryArtwork ? null : hasArtwork ? (')
    expect(source.indexOf('{!canCarryArtwork ? null : hasArtwork ? (')).toBeLessThan(
      source.indexOf('Replace the artwork this file already has')
    )
  })

  it('puts it on the edit, and only when there is something to replace', async () => {
    const source = await readFile(dialog, 'utf8')
    expect(source).toContain('...(hasArtwork && canCarryArtwork && replaceArtwork ? { replaceArtwork: true } : {})')
  })

  /*
   * And the other half of the same control. A file with no picture had no
   * box at all — correctly, there is nothing to *replace* — which meant an
   * empty edit, both Save buttons disabled, and Repair planning nothing to
   * do. The file somebody most wants to give a picture to was the one file
   * that could never be given one.
   */
  it('offers to give a file with no artwork one, in place of the replace box', async () => {
    const source = await readFile(dialog, 'utf8')
    expect(source).toContain('Give this file artwork')
    // The other arm of the same conditional: one box or the other, never both.
    expect(source).toContain('{!canCarryArtwork ? null : hasArtwork ? (')
    expect(source.indexOf('Replace the artwork this file already has')).toBeLessThan(
      source.indexOf('Give this file artwork')
    )
    expect(source).toContain('...(!hasArtwork && canCarryArtwork && setArtwork ? { setArtwork: true } : {})')
  })

  /*
   * And not on a container with nowhere to put one. Matroska has no `covr`,
   * the ladder declines a file on its way to one, and an edit asking for a
   * picture there is a plan the runner takes down the ordinary remux: the
   * whole film copied, nothing written into it. The box has to be behind a
   * container test, and so does the field it sets.
   */
  it('offers neither box for a container that cannot carry a picture', async () => {
    const source = await readFile(dialog, 'utf8')
    expect(source).toContain('const canCarryArtwork = isMp4Container(file.extension)')
    // One gate in front of both arms, rather than one arm each. A Matroska
    // file can carry an `attached_pic` track, so `hasArtwork` is true for
    // one and the replace box had the same gap the give box did.
    expect(source).toContain('{!canCarryArtwork ? null : hasArtwork ? (')
    expect(source).toContain('...(hasArtwork && canCarryArtwork && replaceArtwork ? { replaceArtwork: true } : {})')
    expect(source).toContain('...(!hasArtwork && canCarryArtwork && setArtwork ? { setArtwork: true } : {})')
    // And nothing reaches either box from behind the gate.
    expect(source).not.toContain('...(hasArtwork && replaceArtwork ? { replaceArtwork: true } : {})')
    expect(source).not.toContain('...(!hasArtwork && setArtwork ? { setArtwork: true } : {})')
  })
})

/* ------------------------------------------------------------------ *
 * Giving a file with no picture one
 * ------------------------------------------------------------------ */

describe('an edit whose only content is a first picture', () => {
  it('counts as having asked for something, so Save is offered', () => {
    const file = listed('Dune (2021).m4v')
    const edit: MetadataEdit = { tags: {}, tracks: {}, setArtwork: true }
    expect(isEmptyEdit(edit), 'it asks for something').toBe(false)
    expect(changesAnything(edit, file), 'and it differs from the file').toBe(true)
    // Which together are exactly the metadata screen's `worthDoing`, and
    // which were both false before — so both buttons were disabled.
    expect(!isEmptyEdit(edit) && changesAnything(edit, file)).toBe(true)
  })

  it('plans as work rather than as nothing to do', () => {
    const file = listed('Dune (2021).m4v')
    const plan = analyzeEditOnly(file, settings(), { tags: {}, tracks: {}, setArtwork: true }).plan
    expect(plan.strategy).not.toBe('none')
    expect(plan.actions[0]?.label).toContain('new artwork')
    expect(plan.askedFor).toContain('this file to be given artwork')
    expect(plan.metadataTags, 'and nothing for mp4tags to do').toBeUndefined()
  })

  /*
   * The whole of it, for real: a file with no picture, a neighbour that has
   * one, and the bytes go in without the film being copied.
   */
  it.skipIf(!enabled)('writes the neighbour’s picture in without copying the film', async () => {
    const theirs = await poster(join(dir, 'theirs.jpg'), 'blue', '200x300')
    await film(join(library, 'Dune (2021) - Extended.m4v'), theirs)
    // A film with room behind its header and no picture of its own: what a
    // file that once carried one looks like, which is how the room gets there.
    const mine = await poster(join(dir, 'mine.jpg'), 'green', '600x900')
    const path = await film(join(library, 'Dune (2021).m4v'), mine)
    await strikePoster(path)
    expect(await readArtwork(path, localHost()), 'the premise: it carries nothing').toBeUndefined()
    const sizeBefore = (await localHost().stat(path))!.sizeBytes

    const where = settings()
    const { posters } = kit(where)
    const probed = await probe(path)
    const staged = await posters.stage({ file: probed, targetContainer: 'mp4', mode: 'safe-remux' })
    expect(staged?.from, 'the neighbour answered').toBe('another copy of this film')

    const edits: MetadataEdit = { tags: {}, tracks: {}, setArtwork: true, artworkPath: staged!.path }
    const job = await run(analyzeEditOnly(probed, where, edits), where, edits)

    expect(job.state, said(job)).toBe('done')
    expect(job.outcome).toBe('repaired')
    expect(said(job)).toContain('artwork written in place')
    expect(job.command, 'nothing was run and nothing was copied').toBeUndefined()

    const after = await readArtwork(path, localHost())
    expect(same(after!.bytes)).toEqual(same(new Uint8Array(await readFile(theirs))))
    expect((await localHost().stat(path))!.sizeBytes).toBe(sizeBefore)
  }, 240_000)

  /*
   * And where the ladder comes back with nothing, which for a film with no
   * neighbours and no credential is the ordinary case. The edit was only
   * the picture, so there is nothing left to do — and the one thing that
   * must not happen is a copy of the film to write nothing into it.
   */
  it.skipIf(!enabled)('copies nothing when no picture could be found', async () => {
    const mine = await poster(join(dir, 'mine.jpg'), 'green', '600x900')
    const path = await film(join(library, 'Dune (2021).m4v'), mine)
    await strikePoster(path)
    const sizeBefore = (await localHost().stat(path))!.sizeBytes

    const where = settings()
    const { posters } = kit(where)
    const probed = await probe(path)
    expect(
      await posters.stage({ file: probed, targetContainer: 'mp4', mode: 'safe-remux' }),
      'the premise: nobody is in and there is no key'
    ).toBeUndefined()

    const edits: MetadataEdit = { tags: {}, tracks: {}, setArtwork: true }
    const job = await run(analyzeEditOnly(probed, where, edits), where, edits)

    expect(job.state, said(job)).toBe('done')
    expect(said(job)).toContain('No artwork: nothing was found to write')
    expect(job.command, 'no film was copied to write nothing into it').toBeUndefined()
    expect((await localHost().stat(path))!.sizeBytes).toBe(sizeBefore)
  }, 240_000)
})
