/**
 * Giving a whole selection its artwork in one go.
 *
 * The Library's other artwork paths are about one file: the ladder stages a
 * picture for a repair somebody queued, or somebody pastes one in on the
 * metadata screen. This is the action over a selection — deliberate, a
 * button, never automatic — and the four things it has to get right are the
 * four these pin down:
 *
 *   - **One finder for the whole batch.** Its folder scan is the whole
 *     economy of the feature: a season of episodes reads one neighbour
 *     between them rather than one each. Counted here as folder reads,
 *     because a run that finished proves nothing about how often it looked.
 *   - **An honest answer per file.** Given a picture, already had one,
 *     nothing found, nothing to put it in, no room. None of the last three
 *     is a failure, and the file is left exactly as it was.
 *   - **A refusal rather than a copy.** A file that could take a picture
 *     only by being rewritten end to end is skipped, with the reason on its
 *     row — because over a selection that is four hundred copies of a
 *     library this app is only supposed to read. One file somebody pasted a
 *     picture into by hand still pays that cost, because they chose it.
 *   - **Bounded and interruptible.** The library is on a share. It reports as
 *     it goes, it stops when asked, and what it has not reached is untouched.
 *   - **Never a reason for anything to fall over.** One file that cannot be
 *     looked at is one file, not the end of the run.
 *
 * Every outcome the run can know is decided before anything is written, so
 * a file it cannot answer for is never queued at all. The one it cannot —
 * no room beside the header — is the writer's answer and nobody else's, so
 * it is pinned here on a real repair of a real file, as is the case it is
 * the opposite of: a picture that fits, going in without a copy.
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
import { HELD_PICTURES, heldPictures } from '@shared/plex/artwork-source.js'
import {
  ARTWORK_REFUSAL_WORDS,
  ARTWORK_RUN_WORDS,
  artworkForSelection,
  artworkRunProblems,
  artworkRunQueued,
  describeArtworkRun,
  posterStore,
  stagedArtworkPathFor,
  type ArtworkRunOutcome,
  type ArtworkRunRow
} from '@shared/plex/library-artwork.js'
import { repairModeFor } from '@shared/mode.js'
import { stagePastedArtwork } from '@shared/plex/pasted-artwork.js'
import { resolveOutputPath } from '@shared/plex/output.js'
import { tagsOf } from '@shared/plex/metadata.js'
import { summarizeOutcomes } from '@shared/jobs.js'
import { probeFile } from '@shared/plex/probe.js'
import { RepairRunner } from '@shared/plex/runner.js'
import type { RepairHost } from '@shared/host.js'
import type { MetadataMatch } from '@shared/metadata/providers/types.js'
import type { AnalysisResult, AppSettings, Job, MediaFile, MetadataEdit, RepairMode } from '@shared/types.js'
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
const enabled = Boolean(FFMPEG && FFPROBE)

let dir: string
let library: string
/** `library/The Show/Season 01`, where most of what is below lives. */
let season: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-artwork-bulk-'))
  library = join(dir, 'library')
  season = join(library, 'The Show', 'Season 01')
  await mkdir(season, { recursive: true })
})

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

/* ------------------------------------------------------------------ *
 * Files to work on
 * ------------------------------------------------------------------ */

/** An episode as the scan hands it over, carrying no picture. */
function episode(number: number, extras: Partial<MediaFile> = {}): MediaFile {
  const fileName = `The Show - S01E0${number}.m4v`
  return mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], {
    faststart: true,
    container: 'mp4',
    extension: '.m4v',
    path: join(season, fileName),
    fileName,
    ...extras
  })
}

/** The same episode, with a poster already muxed into it. */
function episodeWithArtwork(number: number): MediaFile {
  const fileName = `The Show - S01E0${number}.m4v`
  return mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' }), coverArt()], {
    faststart: true,
    container: 'mp4',
    extension: '.m4v',
    path: join(season, fileName),
    fileName
  })
}

/** A JPEG on disk, for an episode to carry. */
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

/** A small, well-formed m4v, with a picture in it where one is given. */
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
 * picture needs more than eight bytes — so a film straight out of `film()`
 * has nowhere to put one, and the writer says so rather than copying it. A
 * file that once carried a poster does have the room, because the header
 * shrinks when the poster goes. This strikes the picture out of the `covr`
 * it arrived with by renaming the box that holds it: four bytes, so not one
 * thing in the file moves, and what is left is a header carrying no picture
 * with room of its own to grow back into.
 *
 * The same trick `artwork-library.test.ts` uses, and for the same reason:
 * without it there is no way to watch a picture actually go into a header.
 */
async function strikePoster(path: string): Promise<void> {
  const bytes = new Uint8Array(await readFile(path))
  const at = Buffer.from(bytes).indexOf(Buffer.from('covr'))
  expect(at, 'the fixture carries a covr').toBeGreaterThan(0)
  expect(Buffer.from(bytes.slice(at + 8, at + 12)).toString('latin1')).toBe('data')
  bytes.set(Buffer.from('free'), at + 8)
  await writeFile(path, bytes)
}

/** The tags the shipped episode pattern needs, so a misnamed file has a name to go to. */
function episodeTags(number: number): Record<string, string> {
  return {
    show: 'The Show',
    season_number: '1',
    episode_id: String(number),
    episode_sort: String(number),
    title: `Episode ${number}`
  }
}

/** The one host every assertion about paths is made through. */
const host = localHost()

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

const KEY = '0123456789abcdef0123456789abcdef'

/**
 * A host that counts the folders it is asked to read.
 *
 * The whole claim about building one finder is a claim about this number: a
 * season read once rather than once per episode. Nothing else in the run
 * lists a folder, so the count is the finder's and nobody else's.
 */
function countingHost(): {
  host: RepairHost
  listed: () => readonly string[]
  /** One per `readArtwork`, which stats the file exactly once. */
  headerReads: (path: string) => number
} {
  const base = localHost()
  const listed: string[] = []
  const statted: string[] = []
  return {
    host: {
      ...base,
      list: (path: string) => {
        listed.push(path)
        return base.list(path)
      },
      stat: (path: string) => {
        statted.push(path)
        return base.stat(path)
      }
    },
    listed: (): readonly string[] => listed,
    headerReads: (path: string): number => statted.filter((one) => one === path).length
  }
}

/** A host that is fine for everything except one file, which it refuses outright. */
function hostThatRefuses(path: string): RepairHost {
  const base = localHost()
  return {
    ...base,
    paths: {
      ...base.paths,
      dirname: (asked: string): string => {
        if (asked === path) throw new Error('the share went away')
        return base.paths.dirname(asked)
      }
    }
  }
}

/* ------------------------------------------------------------------ *
 * tv.apple.com, as it actually answers
 * ------------------------------------------------------------------ */

const APPLE = 'https://uts-api.itunes.apple.com/uts/v3'
const HANDSHAKE = `${APPLE}/configurations?caller=js&v=82&sf=143441&locale=en-US`
const PARAMS =
  'utsk=6e3013c6d6fae3c2%3A%3A%3A%3A%3A%3A235656c069bb0efb&caller=js&sf=143441&v=82&pfm=AppleTV&locale=en-US'
const FILM_ID = 'umc.cmc.6obl95cblvxp3q916q1t66w66'
const POSTER_URL = 'https://is1-ssl.mzstatic.com/image/thumb/Features113/v4/82/45/7a/mzl.xjecalql.png/1600x1600.jpg'

/** The handshake reply, trimmed to the branch the provider reads. */
const CONFIGURATION = JSON.stringify({
  data: {
    applicationProps: {
      requiredParamsMap: {
        Default: {
          utsk: '6e3013c6d6fae3c2::::::235656c069bb0efb',
          caller: 'js',
          sf: '143441',
          v: '82',
          pfm: 'AppleTV',
          locale: 'en-US'
        }
      }
    }
  }
})

const SEARCH = JSON.stringify({
  data: {
    canvas: {
      shelves: [
        {
          items: [
            {
              id: FILM_ID,
              title: '1917',
              type: 'Movie',
              localizedType: 'Film',
              url: 'https://tv.apple.com/us/movie/x',
              releaseDate: 1577232000000
            }
          ]
        }
      ]
    }
  }
})

const DETAILS = JSON.stringify({
  data: {
    content: {
      id: FILM_ID,
      title: '1917',
      type: 'Movie',
      images: {
        contentImageTall: {
          width: 1680,
          height: 3636,
          url: 'https://is1-ssl.mzstatic.com/image/thumb/Features113/v4/82/45/7a/mzl.xjecalql.png/{w}x{h}.{f}'
        }
      }
    }
  }
})

/** Not a real picture, and not one anything here has to decode. */
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00])

/** The film Apple is asked about, as a confident lookup would hand it over. */
const NINETEEN_SEVENTEEN: MetadataMatch = {
  provider: 'tmdb',
  id: '530915',
  kind: 'movie',
  title: '1917',
  year: '2019',
  tmdbId: 530915,
  pathMatch: false
} as MetadataMatch

function kit(appSettings: AppSettings, host: RepairHost = localHost(), apple = false) {
  const asked: string[] = []
  const store = posterStore()
  const fetch = async (request: HttpRequest): Promise<HttpReply> => {
    asked.push(request.url)
    if (!apple) return { status: 404, text: '{}' }
    if (request.url.startsWith(POSTER_URL)) return { status: 200, bytes: JPEG }
    if (request.url.includes('/configurations')) return { status: 200, text: CONFIGURATION }
    if (request.url.includes('/search')) return { status: 200, text: SEARCH }
    if (request.url.startsWith(APPLE)) return { status: 200, text: DETAILS }
    return { status: 404, text: '{}' }
  }
  return { deps: { host, settings: appSettings, fetch, store }, store, asked: (): readonly string[] => asked }
}

/** A stub identifier that records who it was asked about. */
function identifier(answer: (file: MediaFile) => MetadataMatch | undefined) {
  const asked: string[] = []
  return {
    asked: (): readonly string[] => asked,
    identify: async (file: MediaFile): Promise<MetadataMatch | undefined> => {
      asked.push(file.fileName)
      return answer(file)
    }
  }
}

/** A film in a folder of its own, where `sameFilm` can never find a neighbour. */
async function lone(name: string): Promise<MediaFile> {
  const folder = join(library, name)
  await mkdir(folder, { recursive: true })
  const fileName = `${name}.m4v`
  return mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], {
    faststart: true,
    container: 'mp4',
    extension: '.m4v',
    path: join(folder, fileName),
    fileName
  })
}

/** What the run said about one file, by path. */
function outcomes(rows: readonly ArtworkRunRow[]): Record<string, string> {
  return Object.fromEntries(rows.map((row) => [row.fileName, row.outcome]))
}

/**
 * Run one job to its end, or say where it got to.
 *
 * `mode` is what the bridge worked out for this one repair, not what the
 * Library asked for: `repairModeFor` puts the Library's explicit
 * `'safe-remux'` through the file's own mode first, and report-only wins.
 * Defaulted, because that is what every caller but the Report-only test
 * wants.
 */
async function run(
  result: AnalysisResult,
  appSettings: AppSettings,
  edits: MetadataEdit | undefined,
  on: RepairHost = localHost(),
  mode: RepairMode = 'safe-remux'
): Promise<Job> {
  let finished: Job | undefined
  const runner = new RepairRunner({ ffmpegPath: FFMPEG!, ffprobePath: FFPROBE! }, 1, (job) => {
    if (job.state === 'done' || job.state === 'failed' || job.state === 'skipped' || job.state === 'cancelled') {
      finished = job
    }
  }, on)
  runner.enqueue({ result, settings: appSettings, mode, edits })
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

const app = fileURLToPath(new URL('../src/renderer/src/App.tsx', import.meta.url))

/* ------------------------------------------------------------------ *
 * The run itself
 * ------------------------------------------------------------------ */

describe('giving a whole selection its artwork', () => {
  it.skipIf(!enabled)('gives a picture to every file in the selection that has none', async () => {
    // One episode in the season carries a picture; the other three do not.
    const art = await poster(join(dir, 'poster.jpg'))
    await film(join(season, 'The Show - S01E01.m4v'), art)
    for (const number of [2, 3, 4]) await film(join(season, `The Show - S01E0${number}.m4v`))
    const neighbour = await readArtwork(join(season, 'The Show - S01E01.m4v'), localHost())
    expect(neighbour, 'the premise: one neighbour carries a picture').toBeDefined()

    const files = await Promise.all([2, 3, 4].map((number) => probe(join(season, `The Show - S01E0${number}.m4v`))))
    const { deps } = kit(settings())
    const report = await artworkForSelection(deps, files)

    expect(report.rows.map((row) => row.outcome)).toEqual(['given', 'given', 'given'])
    expect(report.stopped).toBe(false)
    expect(report.notReached).toBe(0)
    // Exactly where each picture came from, and exactly where it waits.
    expect(report.rows.map((row) => row.from)).toEqual([
      'the other files in Season 1',
      'the other files in Season 1',
      'the other files in Season 1'
    ])
    expect(report.rows.map((row) => row.artworkPath)).toEqual([
      join(season, '.The Show - S01E02.m4v.artwork.jpg'),
      join(season, '.The Show - S01E03.m4v.artwork.jpg'),
      join(season, '.The Show - S01E04.m4v.artwork.jpg')
    ])

    // And the bytes in them are the neighbour's, not something near enough.
    for (const row of report.rows) {
      expect(same(new Uint8Array(await readFile(row.artworkPath!)))).toEqual(same(neighbour!.bytes))
    }
    // Nothing else was left in the folder.
    expect((await readdir(season)).sort()).toEqual([
      '.The Show - S01E02.m4v.artwork.jpg',
      '.The Show - S01E03.m4v.artwork.jpg',
      '.The Show - S01E04.m4v.artwork.jpg',
      'The Show - S01E01.m4v',
      'The Show - S01E02.m4v',
      'The Show - S01E03.m4v',
      'The Show - S01E04.m4v'
    ])
  }, 240_000)

  it('leaves a file that already has one alone', async () => {
    const { host, listed } = countingHost()
    const { deps, asked } = kit(settings({ tmdbCredential: KEY }), host)
    const report = await artworkForSelection(deps, [episodeWithArtwork(1)])

    expect(outcomes(report.rows)).toEqual({ 'The Show - S01E01.m4v': 'already-there' })
    expect(report.rows[0].artworkPath, 'nothing was staged for it').toBeUndefined()
    // Not merely "no picture written": nothing was looked at on its behalf.
    expect(listed(), 'no folder was read').toEqual([])
    expect(asked(), 'and nothing was asked of anybody').toEqual([])
    expect(await readdir(season)).toEqual([])
  })

  /*
   * The economy of the whole feature, counted rather than observed.
   *
   * Six episodes of one season share one key in the finder's cache, so the
   * show folder and the season folder are each read once for all six. A
   * finder per file reads them six times each, which over a share is the
   * difference between a pause and the unresponsive window this ceiling
   * exists for.
   */
  it('builds the finder once for the whole batch', async () => {
    for (const number of [1, 2, 3, 4, 5, 6]) {
      await writeFile(join(season, `The Show - S01E0${number}.m4v`), new Uint8Array())
    }
    const { host, listed } = countingHost()
    const { deps } = kit(settings(), host)
    const report = await artworkForSelection(deps, [1, 2, 3, 4, 5, 6].map((number) => episode(number)))

    // The run did happen: six files, every one of them answered for.
    expect(report.rows).toHaveLength(6)
    expect(report.rows.map((row) => row.outcome)).toEqual(Array(6).fill('nothing-found'))
    // And the season was walked exactly once for all six.
    expect(listed()).toEqual([join(library, 'The Show'), season])
  })

  it.skipIf(!enabled)('says what happened to each file, and does not call "none found" a failure', async () => {
    const art = await poster(join(dir, 'poster.jpg'))
    await film(join(season, 'The Show - S01E01.m4v'), art)
    await film(join(season, 'The Show - S01E02.m4v'))
    // A film of its own, in its own folder, with nobody beside it.
    const alone = join(library, 'Dune (2021)')
    await mkdir(alone, { recursive: true })
    await film(join(alone, 'Dune (2021).m4v'))

    const given = await probe(join(season, 'The Show - S01E02.m4v'))
    const nothing = await probe(join(alone, 'Dune (2021).m4v'))
    const carrying = await probe(join(season, 'The Show - S01E01.m4v'))
    const matroska = { ...nothing, container: 'matroska' as const, extension: '.mkv' }

    const { deps } = kit(settings())
    const report = await artworkForSelection(deps, [given, carrying, nothing, matroska])

    expect(report.rows.map((row) => row.outcome)).toEqual([
      'given',
      'already-there',
      'nothing-found',
      'cannot-carry'
    ])
    expect(describeArtworkRun(report)).toBe(
      '1 given a picture · 1 already had one · 1 nothing found · 1 cannot carry one'
    )
    // The sentence a person reads says nothing went wrong, because nothing did.
    expect(describeArtworkRun(report)).not.toMatch(/fail|error|could not|problem|blocked/i)
    expect(artworkRunProblems(report), 'none of these is a failure').toEqual([])
    // The two that found nothing are left exactly as they were.
    expect(await readdir(alone)).toEqual(['Dune (2021).m4v'])
    expect((await readdir(season)).sort()).toEqual([
      '.The Show - S01E02.m4v.artwork.jpg',
      'The Show - S01E01.m4v',
      'The Show - S01E02.m4v'
    ])
  }, 240_000)

  /*
   * And the fourth answer, which only the writer can give.
   *
   * No room beside the header is not a fault in the file and not a repair
   * that went wrong: the film plays, it simply has nowhere to put a poster
   * without being rewritten end to end, and a picture is never worth that.
   * So the row is not a red one — which is the whole of the claim, stated
   * in the app's own words through the summary the Jobs tab builds.
   */
  it.skipIf(!enabled)('says there was no room without calling it a failure', async () => {
    const mine = await poster(join(dir, 'mine.jpg'), 'green', '120x180')
    const theirs = await poster(join(dir, 'theirs.jpg'), 'blue', '1400x2100')
    const path = await film(join(library, 'Dune (2021).m4v'), mine)
    const before = await readArtwork(path, localHost())
    const sizeBefore = (await localHost().stat(path))!.sizeBytes

    const where = settings()
    const edits: MetadataEdit = { replaceArtwork: true, artworkPath: theirs }
    const job = await run(analyzeEditOnly(await probe(path), where, edits), where, edits)

    expect(job.state, said(job)).toBe('done')
    expect(job.outcome, 'nothing is wrong with this file, so nothing is blocked').toBe('already-right')
    expect(said(job)).toContain('no room for it beside the header')
    expect(job.message).toBe('no room beside the header for a picture; the file is unchanged')
    expect(job.command, 'and no film was copied to force it in').toBeUndefined()
    // The app's own summary of the run calls it neither a failure nor a worry.
    expect(summarizeOutcomes([job]).map((group) => [group.key, group.tone])).toEqual([['already-right', 'neutral']])
    // The file is exactly as it was.
    expect(same((await readArtwork(path, localHost()))!.bytes)).toEqual(same(before!.bytes))
    expect((await localHost().stat(path))!.sizeBytes).toBe(sizeBefore)
  }, 240_000)

  it.skipIf(!enabled)('stops when asked, and leaves the rest untouched', async () => {
    const art = await poster(join(dir, 'poster.jpg'))
    await film(join(season, 'The Show - S01E01.m4v'), art)
    for (const number of [2, 3, 4, 5]) await film(join(season, `The Show - S01E0${number}.m4v`))

    const files = await Promise.all([2, 3, 4, 5].map((number) => probe(join(season, `The Show - S01E0${number}.m4v`))))
    const { deps } = kit(settings())
    const seen: { at: number; of: number; fileName: string }[] = []
    let stop = false
    const report = await artworkForSelection(deps, files, {
      onProgress: (at, of, row) => {
        seen.push({ at, of, fileName: row.fileName })
        // Two files in, somebody presses the button.
        if (at === 2) stop = true
      },
      stopped: () => stop
    })

    // It reported as it went, rather than once at the end.
    expect(seen).toEqual([
      { at: 1, of: 4, fileName: 'The Show - S01E02.m4v' },
      { at: 2, of: 4, fileName: 'The Show - S01E03.m4v' }
    ])
    expect(report.stopped).toBe(true)
    expect(report.notReached).toBe(2)
    expect(report.rows.map((row) => row.fileName)).toEqual(['The Show - S01E02.m4v', 'The Show - S01E03.m4v'])
    // The two it never reached have nothing beside them.
    expect((await readdir(season)).sort()).toEqual([
      '.The Show - S01E02.m4v.artwork.jpg',
      '.The Show - S01E03.m4v.artwork.jpg',
      'The Show - S01E01.m4v',
      'The Show - S01E02.m4v',
      'The Show - S01E03.m4v',
      'The Show - S01E04.m4v',
      'The Show - S01E05.m4v'
    ])
  }, 240_000)

  it('carries on past a file that throws', async () => {
    const files = [episode(1), episode(2), episode(3)]
    const { deps } = kit(settings(), hostThatRefuses(files[1].path))
    const report = await artworkForSelection(deps, files)

    expect(outcomes(report.rows)).toEqual({
      'The Show - S01E01.m4v': 'nothing-found',
      'The Show - S01E02.m4v': 'could-not-look',
      'The Show - S01E03.m4v': 'nothing-found'
    })
    expect(report.rows[1].problem).toBe('the share went away')
    expect(report.stopped, 'one bad file is not a reason to stop').toBe(false)
    expect(report.notReached).toBe(0)
    // And it is the one outcome that is a failure, unlike the other three.
    expect(artworkRunProblems(report).map((row) => row.fileName)).toEqual(['The Show - S01E02.m4v'])
  })

  it('does nothing at all with the setting off', async () => {
    const { host, listed } = countingHost()
    const { deps, asked } = kit(settings({ artwork: false, tmdbCredential: KEY }), host)
    const report = await artworkForSelection(deps, [episode(1), episode(2)])

    expect(report.rows).toEqual([])
    expect(report.notReached).toBe(2)
    expect(report.stopped).toBe(false)
    expect(listed(), 'not one folder read').toEqual([])
    expect(asked(), 'not one request made').toEqual([])
    expect(await readdir(season), 'not one file written').toEqual([])

    /*
     * And the button is held to the same answer. It is gated on the artwork
     * setting and on nothing else — in particular not on a themoviedb.org
     * key, which the ladder has not needed since Apple went in ahead of it.
     */
    const source = await readFile(app, 'utf8')
    const item = source.slice(source.indexOf("key: 'artwork'"), source.indexOf("key: 'metadata'"))
    expect(item, 'the Bulk menu has an artwork item').toContain("key: 'artwork'")
    expect(item).toContain('disabled: !settings || !settings.artwork')
    expect(item, 'never gated on a key the ladder does not use').not.toContain('tmdbCredential')
  })

  /* ---------------------------------------------------------------- *
   * Past the neighbours
   * ---------------------------------------------------------------- */

  /*
   * The rung that makes this feature more than "copy what the folder uses".
   *
   * `sameFilm` matches only another edition of the same film, so a
   * selection of distinct films has no neighbours at all — and a series
   * nobody has given a picture to yet is exactly the folder somebody
   * presses this for. Both are answered by Apple, and only once something
   * has said which film or episode the file is.
   */
  it('reaches past the neighbours when a lookup says who this is', async () => {
    const file = await lone('1917 (2019)')
    const where = settings()
    expect(where.tmdbCredential, 'the premise: no key anywhere').toBe('')

    const { deps, asked } = kit(where, localHost(), true)
    const who = identifier(() => NINETEEN_SEVENTEEN)
    const report = await artworkForSelection(deps, [file], { identify: who.identify })

    expect(report.rows.map((row) => row.outcome)).toEqual(['given'])
    expect(report.rows[0].from).toBe('tv.apple.com')
    expect(report.rows[0].artworkPath).toBe(join(library, '1917 (2019)', '.1917 (2019).m4v.artwork.jpg'))
    expect(same(new Uint8Array(await readFile(report.rows[0].artworkPath!)))).toEqual(same(JPEG))
    // Asked about this file, once, and only after the neighbours came up empty.
    expect(who.asked()).toEqual(['1917 (2019).m4v'])
    // The whole conversation, in order, and themoviedb.org is not in it.
    expect(asked()).toEqual([
      HANDSHAKE,
      `${APPLE}/search?${PARAMS}&searchTerm=1917`,
      `${APPLE}/movies/${FILM_ID}?${PARAMS}`,
      POSTER_URL
    ])
  })

  it('leaves a file alone when the lookup is not confident', async () => {
    const file = await lone('Dune (2021)')
    // What `lookUpForRepair` hands back for an answer it will not write
    // without being asked: no match at all.
    const { deps, asked } = kit(settings(), localHost(), true)
    const who = identifier(() => undefined)
    const report = await artworkForSelection(deps, [file], { identify: who.identify })

    expect(report.rows.map((row) => row.outcome)).toEqual(['nothing-found'])
    expect(report.rows[0].artworkPath).toBeUndefined()
    expect(artworkRunProblems(report), 'an unsure answer is not a failure').toEqual([])
    expect(describeArtworkRun(report)).toBe('1 nothing found')
    // It was asked, and having had no answer it asked nobody else.
    expect(who.asked()).toEqual(['Dune (2021).m4v'])
    expect(asked(), 'no service was asked about a film nobody had named').toEqual([])
    expect(await readdir(join(library, 'Dune (2021)')), 'and nothing was written beside it').toEqual([])
  })

  it.skipIf(!enabled)('looks up only the files the neighbours could not answer for', async () => {
    const art = await poster(join(dir, 'poster.jpg'))
    await film(join(season, 'The Show - S01E01.m4v'), art)
    for (const number of [2, 3]) await film(join(season, `The Show - S01E0${number}.m4v`))
    const episodes = await Promise.all([2, 3].map((number) => probe(join(season, `The Show - S01E0${number}.m4v`))))
    const orphan = await lone('1917 (2019)')

    const { deps } = kit(settings(), localHost(), true)
    const who = identifier(() => NINETEEN_SEVENTEEN)
    const report = await artworkForSelection(deps, [...episodes, orphan], { identify: who.identify })

    expect(report.rows.map((row) => row.outcome)).toEqual(['given', 'given', 'given'])
    expect(report.rows.map((row) => row.from)).toEqual([
      'the other files in Season 1',
      'the other files in Season 1',
      'tv.apple.com'
    ])
    // Counted, not inferred: the two the season answered for cost nothing.
    expect(who.asked()).toEqual(['1917 (2019).m4v'])
  }, 240_000)

  /*
   * The order is the owner's, and this run is where it was being ignored.
   *
   * The run used to walk the ladder twice — once with the match withheld,
   * which could only reach the neighbours, then a lookup, then again with
   * the match in hand. The first phase *was* the neighbour rung by
   * construction, so somebody with a folder of bad stills who dragged
   * "Files next door" below "Apple TV" got the neighbour's still anyway,
   * and a report saying so two clicks from the setting that said
   * otherwise. Switching the neighbours off worked; demoting them did not.
   *
   * Both halves in one test, over the same folder, because the claim is a
   * difference between two orders and nothing else differs.
   */
  it.skipIf(!enabled)('takes the picture from whichever source the order puts first', async () => {
    const art = await poster(join(dir, 'poster.jpg'))
    await film(join(season, 'The Show - S01E01.m4v'), art)
    await film(join(season, 'The Show - S01E02.m4v'))
    const wanting = (): Promise<MediaFile> => probe(join(season, 'The Show - S01E02.m4v'))

    // As shipped: the neighbour answers and nobody is looked up or asked.
    const shipped = kit(settings(), localHost(), true)
    const first = identifier(() => NINETEEN_SEVENTEEN)
    const before = await artworkForSelection(shipped.deps, [await wanting()], { identify: first.identify })
    expect(before.rows.map((row) => row.from)).toEqual(['the other files in Season 1'])
    expect(first.asked(), 'the economy: a neighbour that answers costs no lookup').toEqual([])
    expect(shipped.asked()).toEqual([])
    shipped.store.drop(before.rows[0].artworkPath!)

    // Demoted: Apple goes first, and it is asked even though the very same
    // neighbour is still sitting there with a picture in it.
    const demoted = kit(settings({ artworkOrder: ['apple', 'neighbours', 'tmdb'] }), localHost(), true)
    const second = identifier(() => NINETEEN_SEVENTEEN)
    const after = await artworkForSelection(demoted.deps, [await wanting()], { identify: second.identify })
    expect(after.rows.map((row) => row.outcome)).toEqual(['given'])
    expect(after.rows.map((row) => row.from)).toEqual(['tv.apple.com'])
    expect(second.asked()).toEqual(['The Show - S01E02.m4v'])
    expect(demoted.asked()).toContain(`${APPLE}/search?${PARAMS}&searchTerm=1917`)
  }, 240_000)

  /*
   * The run reaches a library manager, and only when the order says to.
   *
   * The bulk path builds its own finder (`libraryArtwork`) from the same
   * register, so a source that works through `artworkFinder` in a unit test
   * can still be unreachable from the button somebody actually presses.
   * Both halves here, over the same file: with Radarr in the order it is
   * asked and the row says where the picture came from; with the shipped
   * order it is never reached, however completely it is configured — which
   * is the state every machine that already has settings is in.
   */
  it('reaches Radarr from a run when the order holds it, and never otherwise', async () => {
    const RADARR = 'http://nas:7878'
    const MOVIE = JSON.stringify({
      id: 15,
      tmdbId: 530915,
      images: [{ coverType: 'poster', url: '/MediaCover/15/poster.jpg' }]
    })
    const arr = (patch: Partial<AppSettings>): AppSettings =>
      settings({ radarrUrl: RADARR, radarrApiKey: 'r-key', ...patch })
    const net = (asked: string[]) => async (request: HttpRequest): Promise<HttpReply> => {
      asked.push(request.url)
      if (request.url.startsWith(`${RADARR}/api/v3/movie`)) return { status: 200, text: `[${MOVIE}]` }
      if (request.url.startsWith(`${RADARR}/api/v3/mediacover/`)) return { status: 200, bytes: JPEG }
      return { status: 404, text: '{}' }
    }

    const ticked: string[] = []
    const withRadarr = await artworkForSelection(
      { host: localHost(), settings: arr({ artworkOrder: ['neighbours', 'radarr'] }), fetch: net(ticked), store: posterStore() },
      [await lone('A (2001)')],
      { identify: identifier(() => NINETEEN_SEVENTEEN).identify }
    )
    expect(withRadarr.rows.map((row) => row.outcome)).toEqual(['given'])
    expect(withRadarr.rows.map((row) => row.from)).toEqual(['Radarr'])
    expect(ticked).toEqual([`${RADARR}/api/v3/movie?tmdbId=530915`, `${RADARR}/api/v3/mediacover/15/poster.jpg`])

    const untouched: string[] = []
    const shipped = await artworkForSelection(
      { host: localHost(), settings: arr({}), fetch: net(untouched), store: posterStore() },
      [await lone('B (2002)')],
      { identify: identifier(() => NINETEEN_SEVENTEEN).identify }
    )
    expect(shipped.rows.map((row) => row.outcome)).toEqual(['nothing-found'])
    expect(untouched.join(' '), 'a source nobody ticked was asked anyway').not.toContain(RADARR)
  })

  /*
   * And the other way the two phases cost something: the lookup fired
   * whenever phase one came up empty, with nothing asking whether the order
   * still held a rung that could spend the answer. Somebody who unticks
   * both services to get folder matching and nothing else paid one full
   * naming lookup, one at a time, for every file whose folder had no
   * readable neighbour — which for distinct films is all of them.
   */
  it('looks nobody up when the order has no service left in it', async () => {
    const films = await Promise.all(['A (2001)', 'B (2002)', 'C (2003)'].map((name) => lone(name)))
    const { deps, asked } = kit(settings({ artworkOrder: ['neighbours'] }), localHost(), true)
    const who = identifier(() => NINETEEN_SEVENTEEN)
    const report = await artworkForSelection(deps, films, { identify: who.identify })

    expect(report.rows.map((row) => row.outcome)).toEqual(['nothing-found', 'nothing-found', 'nothing-found'])
    expect(who.asked(), 'three round trips for an answer with nowhere to go').toEqual([])
    expect(asked()).toEqual([])
  })

  it('stops when asked, between lookups', async () => {
    const files = await Promise.all(['A (2001)', 'B (2002)', 'C (2003)', 'D (2004)'].map((name) => lone(name)))
    const { deps } = kit(settings(), localHost(), true)
    const who = identifier(() => NINETEEN_SEVENTEEN)
    let stop = false
    const report = await artworkForSelection(deps, files, {
      identify: who.identify,
      onProgress: (at) => {
        if (at === 2) stop = true
      },
      stopped: () => stop
    })

    expect(report.stopped).toBe(true)
    expect(report.notReached).toBe(2)
    expect(report.rows.map((row) => row.fileName)).toEqual(['A (2001).m4v', 'B (2002).m4v'])
    // The lookup is inside a file's turn, so exactly the files that had a
    // turn were looked up — and the two that never started were not asked
    // about, which is the expensive half.
    expect(who.asked()).toEqual(['A (2001).m4v', 'B (2002).m4v'])
    expect(await readdir(join(library, 'C (2003)'))).toEqual([])
    expect(await readdir(join(library, 'D (2004)'))).toEqual([])
    expect((await readdir(join(library, 'A (2001)'))).sort()).toEqual(['.A (2001).m4v.artwork.jpg'])
  })

  /* ---------------------------------------------------------------- *
   * One picture waiting per file, not per name
   * ---------------------------------------------------------------- */

  /*
   * Two files of the same film in one folder, which is a shape this app
   * ships a duplicate finder for.
   *
   * The staged picture used to be named from the stem alone, so both of
   * these waited on one file. Two repairs then queued holding the same
   * path, the first to end took it away, and the second — a file with
   * nothing wrong with it — came back as a red row.
   */
  it.skipIf(!enabled)('gives two copies of one film a picture each, not one between them', async () => {
    const art = await poster(join(dir, 'poster.jpg'))
    await film(join(library, 'Dune (2021) - Extended.m4v'), art)
    await film(join(library, 'Dune (2021).m4v'))
    await film(join(library, 'Dune (2021).mp4'))
    const carried = await readArtwork(join(library, 'Dune (2021) - Extended.m4v'), localHost())

    const files = await Promise.all([
      probe(join(library, 'Dune (2021).m4v')),
      probe(join(library, 'Dune (2021).mp4'))
    ])
    const { deps, store } = kit(settings())
    const report = await artworkForSelection(deps, files)

    expect(report.rows.map((row) => row.outcome)).toEqual(['given', 'given'])
    // Two files, two pictures, two names — not one name twice.
    expect(report.rows.map((row) => row.artworkPath)).toEqual([
      join(library, '.Dune (2021).m4v.artwork.jpg'),
      join(library, '.Dune (2021).mp4.artwork.jpg')
    ])
    expect((await readdir(library)).sort()).toEqual([
      '.Dune (2021).m4v.artwork.jpg',
      '.Dune (2021).mp4.artwork.jpg',
      'Dune (2021) - Extended.m4v',
      'Dune (2021).m4v',
      'Dune (2021).mp4',
      // The empty season folder every test in this file starts with.
      'The Show'
    ])
    for (const row of report.rows) {
      expect(same(new Uint8Array(await readFile(row.artworkPath!)))).toEqual(same(carried!.bytes))
    }

    /*
     * And the consequence that made it a red row: one repair ending must
     * not take the other's picture with it. Held and reconciled exactly as
     * the bridge does it.
     */
    store.hold('job-1', report.rows[0].artworkPath!)
    store.hold('job-2', report.rows[1].artworkPath!)
    store.noteJob({ id: 'job-1', state: 'done' } as unknown as Job)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(await readdir(library), 'the second repair still has its picture').toContain(
      '.Dune (2021).mp4.artwork.jpg'
    )
  }, 240_000)

  /*
   * A picture somebody pasted in, waiting for the repair they saved.
   *
   * The run calls the ladder with no edit, so the guard that hands a chosen
   * picture straight back cannot fire here — the bulk run has no edit to
   * hand it. What it does have is the store, which knows a picture is
   * already waiting at that name, and that is the question worth asking.
   */
  it.skipIf(!enabled)('leaves a file alone when a picture is already waiting for it', async () => {
    const art = await poster(join(dir, 'poster.jpg'))
    await film(join(season, 'The Show - S01E01.m4v'), art)
    await film(join(season, 'The Show - S01E02.m4v'))
    const file = await probe(join(season, 'The Show - S01E02.m4v'))

    const { deps, store, asked } = kit(settings())
    // The paste, staged and registered exactly as the bridge does it.
    const pasted = Uint8Array.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x08])
    const staged = await stagePastedArtwork(localHost(), file.path, { kind: 'jpeg', bytes: pasted })
    expect('path' in staged, 'the premise: a picture is waiting').toBe(true)
    const waiting = (staged as { path: string }).path
    store.keep(waiting, () => localHost().remove(waiting))

    const report = await artworkForSelection(deps, [file])

    expect(report.rows.map((row) => row.outcome)).toEqual(['spoken-for'])
    expect(report.rows[0].artworkPath, 'nothing of its own was staged').toBeUndefined()
    expect(describeArtworkRun(report)).toBe('1 already waiting on one')
    expect(artworkRunProblems(report), 'and leaving it alone is not a failure').toEqual([])
    // The bytes somebody pasted are the bytes still there.
    expect(same(new Uint8Array(await readFile(waiting)))).toEqual(same(pasted))
    expect(asked(), 'and nothing was asked on its behalf').toEqual([])
    expect((await readdir(season)).sort()).toEqual([
      '.The Show - S01E02.m4v.artwork.jpg',
      'The Show - S01E01.m4v',
      'The Show - S01E02.m4v'
    ])
  }, 240_000)

  /*
   * And the same for a PNG, which is not the rare half of this.
   *
   * A staged picture is named after the bytes it holds, so one file has two
   * possible names and the run has to ask about both. On this platform the
   * clipboard almost never hands over a JPEG — a picture copied out of a
   * browser or a preview arrives as PNG — so `.artwork.png` is the name a
   * paste most often takes, and a guard that only asked about `.artwork.jpg`
   * would be a guard that missed the common case.
   */
  it.skipIf(!enabled)('leaves a file alone when the picture waiting for it is a PNG', async () => {
    const art = await poster(join(dir, 'poster.jpg'))
    await film(join(season, 'The Show - S01E01.m4v'), art)
    await film(join(season, 'The Show - S01E02.m4v'))
    const file = await probe(join(season, 'The Show - S01E02.m4v'))

    const { deps, store, asked } = kit(settings())
    // An eight-byte PNG signature and nothing else; nothing here decodes it.
    const pasted = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const staged = await stagePastedArtwork(localHost(), file.path, { kind: 'png', bytes: pasted })
    expect(staged).toEqual({ path: join(season, '.The Show - S01E02.m4v.artwork.png') })
    const waiting = (staged as { path: string }).path
    store.keep(waiting, () => localHost().remove(waiting))

    const report = await artworkForSelection(deps, [file])

    expect(report.rows.map((row) => row.outcome)).toEqual(['spoken-for'])
    expect(report.rows[0].artworkPath).toBeUndefined()
    expect(same(new Uint8Array(await readFile(waiting)))).toEqual(same(pasted))
    expect(asked()).toEqual([])
    // In particular, no second picture under the other of the two names.
    expect((await readdir(season)).sort()).toEqual([
      '.The Show - S01E02.m4v.artwork.png',
      'The Show - S01E01.m4v',
      'The Show - S01E02.m4v'
    ])
  }, 240_000)

  /* ---------------------------------------------------------------- *
   * What the run holds while it runs
   * ---------------------------------------------------------------- */

  /*
   * The finder's cache used to keep whole posters, one per film or per
   * show and season, for the life of the run — so a selection across
   * twenty shows held twenty pictures. What is kept now is the decision;
   * the bytes are a bounded cache in front of it.
   */
  it('keeps no more than a few pictures however many shows a run crosses', () => {
    const picture = { kind: 'jpeg' as const, bytes: JPEG }
    const store = heldPictures(HELD_PICTURES)
    for (let n = 0; n < HELD_PICTURES + 3; n++) store.put(`/shows/${n}.m4v`, picture)

    expect(HELD_PICTURES, 'a few, stated as a number something can hold still').toBe(4)
    expect(store.size()).toBe(HELD_PICTURES)
    // The three oldest are gone and the four newest are there, exactly.
    expect(store.get('/shows/0.m4v')).toBeUndefined()
    expect(store.get('/shows/2.m4v')).toBeUndefined()
    expect(store.get('/shows/3.m4v')).toBe(picture)
    expect(store.get('/shows/6.m4v')).toBe(picture)

    // Reading one moves it to the front, so the thing in use is not the
    // thing evicted: `3` was the oldest until it was read just now.
    store.put('/shows/7.m4v', picture)
    expect(store.get('/shows/3.m4v'), 'the one just used survives').toBe(picture)
    expect(store.get('/shows/4.m4v'), 'the one not used does not').toBeUndefined()
    expect(store.size()).toBe(HELD_PICTURES)
  })

  /*
   * And the half that must not have been paid for it: the folder scan is
   * what the shared finder exists for, and bounding the bytes must not cost
   * one extra read of a folder.
   */
  it.skipIf(!enabled)('still reads each season once, and reads a picture again only once evicted', async () => {
    const art = await poster(join(dir, 'poster.jpg'))
    const shows: string[] = []
    for (let n = 1; n <= HELD_PICTURES + 2; n++) {
      const folder = join(library, `Show ${n}`, 'Season 01')
      await film(join(folder, `Show ${n} - S01E01.m4v`), art)
      for (const number of [2, 3]) await film(join(folder, `Show ${n} - S01E0${number}.m4v`))
      shows.push(folder)
    }
    const first = await Promise.all(shows.map((folder, n) => probe(join(folder, `Show ${n + 1} - S01E02.m4v`))))
    const again = await probe(join(shows[0], 'Show 1 - S01E03.m4v'))

    const { host, listed, headerReads } = countingHost()
    const { deps } = kit(settings(), host)
    // Every show once, then back to the first — which by then is five shows
    // ago and so no longer held.
    const report = await artworkForSelection(deps, [...first, again])

    expect(report.rows.map((row) => row.outcome)).toEqual(Array(shows.length + 1).fill('given'))
    // The economy is exactly as it was: two folders read per show, once.
    expect(listed()).toEqual(shows.flatMap((folder) => [join(folder, '..'), folder]))
    // And the picture of the show we came back to was read a second time,
    // which is what "not kept" means and what the folder count is not.
    expect(headerReads(join(shows[0], 'Show 1 - S01E01.m4v'))).toBe(2)
    expect(headerReads(join(shows[shows.length - 1], `Show ${shows.length} - S01E01.m4v`))).toBe(1)
  }, 240_000)

  /*
   * The banner is not worth a run. `onProgress` is somebody else's code and
   * is called outside the per-file guard, so without one of its own a
   * listener that throws comes back out of a function whose whole contract
   * is that it does not — taking the caller's cleanup with it and leaving a
   * hidden picture beside every film it had got to.
   */
  it.skipIf(!enabled)('is not brought down by a progress listener that throws', async () => {
    const art = await poster(join(dir, 'poster.jpg'))
    await film(join(season, 'The Show - S01E01.m4v'), art)
    for (const number of [2, 3, 4]) await film(join(season, `The Show - S01E0${number}.m4v`))
    const files = await Promise.all([2, 3, 4].map((number) => probe(join(season, `The Show - S01E0${number}.m4v`))))

    const { deps } = kit(settings())
    const seen: number[] = []
    const report = await artworkForSelection(deps, files, {
      onProgress: (at) => {
        seen.push(at)
        throw new Error('the banner blew up')
      }
    })

    // It ran to the end, and it answered for every file.
    expect(seen).toEqual([1, 2, 3])
    expect(report.rows.map((row) => row.outcome)).toEqual(['given', 'given', 'given'])
    expect(report.stopped).toBe(false)
    expect(report.notReached).toBe(0)
    // And the caller got its report, so it can hand every picture to a
    // repair or take it away again. Nothing is orphaned.
    expect((await readdir(season)).sort()).toEqual([
      '.The Show - S01E02.m4v.artwork.jpg',
      '.The Show - S01E03.m4v.artwork.jpg',
      '.The Show - S01E04.m4v.artwork.jpg',
      'The Show - S01E01.m4v',
      'The Show - S01E02.m4v',
      'The Show - S01E03.m4v',
      'The Show - S01E04.m4v'
    ])
  }, 240_000)


  /* ---------------------------------------------------------------- *
   * What the run will not do
   * ---------------------------------------------------------------- */

  /*
   * The promise on the button, held to by the only thing that can hold it.
   *
   * "Write it into the header without copying the film" is true of a file
   * the writer will take and false of every file it refuses, because a
   * refusal there falls through to the ordinary remux — a full copy of a
   * film, to put a poster in it, over a library this app is only supposed
   * to read. So the run refuses first, before anything is queued, and these
   * four pin both halves: the files it does queue are written in place, and
   * the files it will not are left alone with a reason on the row.
   */
  it.skipIf(!enabled)('writes the picture into every header it queued, and copies no film', async () => {
    const art = await poster(join(dir, 'poster.jpg'), 'red', '200x300')
    await film(join(season, 'the.show.s01e01.1080p-GROUP.m4v'), art, episodeTags(1))
    // The other four carry no picture and have the room for one, which is
    // what a file that once had a poster looks like. See `strikePoster`.
    const big = await poster(join(dir, 'big.jpg'), 'blue', '900x1350')
    const sources: string[] = []
    for (const number of [2, 3, 4, 5]) {
      const made = await film(join(season, `the.show.s01e0${number}.1080p-GROUP.m4v`), big, episodeTags(number))
      await strikePoster(made)
      sources.push(made)
    }

    /*
     * The shipped naming templates, and files misnamed against them.
     *
     * Everything else in this file runs on `settings()`, which clears both
     * templates — and that is the one settings shape in which the output
     * name can never differ from the source name, so it is the one shape in
     * which this test cannot fail. The shipped templates are not empty, and
     * a library of misnamed files is what this app is for, so the ordinary
     * case is that every one of these resolves to a different name.
     *
     * `tryArtworkOnly` used to refuse exactly that and hand the job to the
     * ordinary remux, which copied the whole film to rename it. Four hundred
     * selected files, four hundred copies, on the tagged-but-picture-less
     * subset this button is aimed at.
     */
    const where = settings({
      movieTemplate: DEFAULT_SETTINGS.movieTemplate,
      episodeTemplate: DEFAULT_SETTINGS.episodeTemplate
    })
    const files = await Promise.all(sources.map((path) => probe(path)))
    const neighbour = await readArtwork(join(season, 'the.show.s01e01.1080p-GROUP.m4v'), localHost())
    expect(neighbour, 'the premise: one neighbour carries a picture').toBeDefined()
    // The premise stated rather than assumed, because the whole regression
    // lives in these two names being different.
    const destinations = files.map((file) =>
      resolveOutputPath(file.path, 'mp4', where, localHost(), undefined, tagsOf(file))
    )
    for (const [index, file] of files.entries()) {
      expect(await readArtwork(file.path, localHost()), 'the four carry no picture').toBeUndefined()
      expect(destinations[index], 'the premise: the pattern renames every one of them').not.toBe(file.path)
      expect(host.paths.dirname(destinations[index]), 'and renames it where it lies').toBe(season)
    }

    const { deps } = kit(where)
    const report = await artworkForSelection(deps, files)
    expect(report.rows.map((row) => row.outcome)).toEqual(['given', 'given', 'given', 'given'])
    // Every one of them is queued: the run refused none of these.
    expect(artworkRunQueued(report)).toHaveLength(4)

    // Queued exactly as the Library queues them: the picture and nothing
    // else, as an instruction rather than an opinion about the file.
    for (const [index, row] of artworkRunQueued(report).entries()) {
      const edits: MetadataEdit = { setArtwork: true, artworkPath: row.artworkPath }
      const job = await run(analyzeEditOnly(await probe(row.path), where, edits), where, edits)

      expect(job.state, said(job)).toBe('done')
      expect(job.outcome).toBe('repaired')
      // The app's own words for the path that touches only the header, and
      // the proof behind them: ffmpeg was never handed a command.
      expect(job.command, 'no film was copied to put a poster in it').toBeUndefined()
      expect(job.message).toBe(
        `artwork written in place — nothing copied; renamed to ${host.paths.basename(destinations[index])}`
      )
      // It really did move, and it moved rather than being written twice.
      expect(job.outputPath).toBe(destinations[index])
      expect(existsSync(row.path), 'the old name is gone, not left beside a copy').toBe(false)
      // And the picture really went in: the neighbour's bytes, in the file.
      expect(same((await readArtwork(destinations[index], localHost()))!.bytes)).toEqual(same(neighbour!.bytes))
    }

    // Four films in, four films out. Nothing was duplicated.
    expect((await readdir(season)).filter((name) => name.endsWith('.m4v')).sort()).toEqual(
      ['the.show.s01e01.1080p-GROUP.m4v', ...destinations.map((path) => host.paths.basename(path))].sort()
    )
  }, 240_000)

  /*
   * No room, and a new name, in the same job — which is the ordinary file on
   * this library, not a corner.
   *
   * `+faststart` leaves eight bytes behind the header, so a film that never
   * carried a poster has nowhere to put one; and the naming templates ship
   * non-empty, so a misnamed file is renamed. Both at once is most of a real
   * selection, and the row came out saying "the file is unchanged; renamed
   * to …" — a sentence arguing with itself. The rename is right and stays;
   * the words are what had to give.
   *
   * The test above this one covers the other half, where nothing is renamed
   * and "unchanged" is exactly the right word.
   */
  it.skipIf(!enabled)('does not call a file unchanged in the same breath as renaming it', async () => {
    const art = await poster(join(dir, 'poster.jpg'), 'red', '200x300')
    await film(join(season, 'the.show.s01e01.1080p-GROUP.m4v'), art, episodeTags(1))
    // No picture ever, so no room for one: this is a file as ffmpeg leaves it.
    const path = await film(join(season, 'the.show.s01e02.1080p-GROUP.m4v'), undefined, episodeTags(2))

    const where = settings({
      movieTemplate: DEFAULT_SETTINGS.movieTemplate,
      episodeTemplate: DEFAULT_SETTINGS.episodeTemplate
    })
    const probed = await probe(path)
    const destination = resolveOutputPath(path, 'mp4', where, localHost(), undefined, tagsOf(probed))
    expect(destination, 'the premise: the pattern renames it').not.toBe(path)

    const { deps } = kit(where)
    const report = await artworkForSelection(deps, [probed])
    expect(report.rows.map((row) => row.outcome)).toEqual(['given'])

    const edits: MetadataEdit = { setArtwork: true, artworkPath: report.rows[0].artworkPath }
    const job = await run(analyzeEditOnly(await probe(path), where, edits), where, edits)

    expect(job.state, said(job)).toBe('done')
    // Still not a fault: the file plays and is missing only a poster.
    expect(job.outcome, 'nothing is wrong with this file, so nothing is blocked').toBe('already-right')
    expect(job.command, 'and no film was copied to force it in').toBeUndefined()
    expect(job.message).toBe(
      `no room beside the header for a picture; nothing was written into the file; ` +
        `renamed to ${host.paths.basename(destination)}`
    )
    expect(job.message, 'the one word that would now be false').not.toContain('the file is unchanged')
    // Renamed, and still carrying nothing — which is the whole claim.
    expect(job.outputPath).toBe(destination)
    expect(existsSync(path), 'the old name is gone').toBe(false)
    expect(await readArtwork(destination, localHost()), 'and no picture went in').toBeUndefined()
  }, 240_000)

  /*
   * The same sentence again, on the other row that carries it.
   *
   * `ARTWORK_ROW['no-room']` is not the only place "the file is unchanged"
   * had to be dropped for a rename. A repair whose whole content was a
   * picture, reaching the runner with no picture to write — the ladder came
   * back empty inside `enqueue`, which is the commonest way for a film with
   * no neighbours and no credential to arrive — says "no artwork was found"
   * and takes the same rename, from the same naming pattern, in the same
   * job. That row was written twice in `tryArtworkOnly` rather than through
   * the table, so the table's discipline does not reach it and only the
   * `no-room` twin was pinned. Changing its renamed half back to "the file
   * is unchanged" passed every test in this file.
   *
   * Nothing in a run over a selection queues this: a `nothing-found` row is
   * never handed to `enqueue`. It is the single file's path — the metadata
   * screen, and the conveyor — and the words are the same words.
   */
  it.skipIf(!enabled)('does not call a file unchanged in the same breath as renaming it, with no picture found', async () => {
    // No neighbour carrying anything, and no picture on the edit: the
    // repair is asked for artwork and arrives holding none.
    const path = await film(join(season, 'the.show.s01e02.1080p-GROUP.m4v'), undefined, episodeTags(2))

    const where = settings({
      movieTemplate: DEFAULT_SETTINGS.movieTemplate,
      episodeTemplate: DEFAULT_SETTINGS.episodeTemplate
    })
    const probed = await probe(path)
    const destination = resolveOutputPath(path, 'mp4', where, localHost(), undefined, tagsOf(probed))
    expect(destination, 'the premise: the pattern renames it').not.toBe(path)

    const edits: MetadataEdit = { setArtwork: true }
    const job = await run(analyzeEditOnly(probed, where, edits), where, edits)

    expect(job.state, said(job)).toBe('done')
    // The one thing it was asked for did not happen, so this one is red.
    expect(job.outcome, 'the whole of the edit was a picture, and none went in').toBe('blocked')
    expect(job.command, 'and no film was copied over it').toBeUndefined()
    expect(job.message).toBe(
      `no artwork was found; nothing was written into the file; renamed to ${host.paths.basename(destination)}`
    )
    expect(job.message, 'the one word that would now be false').not.toContain('the file is unchanged')
    // Renamed, and still carrying nothing — which is the whole claim.
    expect(job.outputPath).toBe(destination)
    expect(existsSync(path), 'the old name is gone').toBe(false)
    expect(await readArtwork(destination, localHost()), 'and no picture went in').toBeUndefined()
  }, 240_000)

  /*
   * A share that will not take the rename, which must not become a copy.
   *
   * The rename is the last thing the picture path does and the only part of
   * it that can fail after the edit is written, so a failure here leaves a
   * correctly repaired file under its old name. That is worth saying and is
   * not a red row — and above all it is not a reason to fall back on
   * rewriting the film, which is what would make the failure cost sixty
   * gigabytes instead of a sentence.
   */
  it.skipIf(!enabled)('keeps the picture when the rename fails, and still copies nothing', async () => {
    const art = await poster(join(dir, 'poster.jpg'), 'red', '200x300')
    await film(join(season, 'the.show.s01e01.1080p-GROUP.m4v'), art, episodeTags(1))
    const big = await poster(join(dir, 'big.jpg'), 'blue', '900x1350')
    const path = await film(join(season, 'the.show.s01e02.1080p-GROUP.m4v'), big, episodeTags(2))
    await strikePoster(path)

    const where = settings({
      movieTemplate: DEFAULT_SETTINGS.movieTemplate,
      episodeTemplate: DEFAULT_SETTINGS.episodeTemplate
    })
    const { deps } = kit(where)
    const report = await artworkForSelection(deps, [await probe(path)])
    expect(report.rows.map((row) => row.outcome)).toEqual(['given'])

    const refusing: RepairHost = {
      ...localHost(),
      rename: () => Promise.reject(new Error('the share is read-only'))
    }
    const edits: MetadataEdit = { setArtwork: true, artworkPath: report.rows[0].artworkPath }
    const job = await run(analyzeEditOnly(await probe(path), where, edits), where, edits, refusing)

    expect(job.state, said(job)).toBe('done')
    expect(job.outcome, 'the repair itself worked, so this is not a red row').toBe('repaired')
    expect(job.command, 'and nothing fell back on copying the film').toBeUndefined()
    expect(job.message).toBe('artwork written in place — nothing copied; could not be renamed')
    expect(said(job)).toContain('The file was repaired, but could not be renamed')
    // The file is where it was, with the picture it was given.
    expect(job.outputPath).toBe(path)
    expect(existsSync(path)).toBe(true)
    expect(await readArtwork(path, localHost())).toBeDefined()
  }, 240_000)

  /*
   * The name and the bytes disagreeing, which on a library this size they do.
   *
   * It is the container, not the extension, that decides whether there is a
   * `covr` to write into — so a file called `.mp4` that a probe reads as
   * something else used to pass the run's own check, get a picture staged
   * beside it, and reach a repair whose plan was not a header edit at all.
   * That repair copied the film.
   */
  it.skipIf(!enabled)('skips what cannot carry a picture, and gives the rest theirs', async () => {
    const art = await poster(join(dir, 'poster.jpg'))
    await film(join(season, 'The Show - S01E01.m4v'), art)
    await film(join(season, 'The Show - S01E02.m4v'))
    await film(join(season, 'The Show - S01E03.m4v'))

    const second = await probe(join(season, 'The Show - S01E02.m4v'))
    const third = await probe(join(season, 'The Show - S01E03.m4v'))
    const matroska = {
      ...third,
      container: 'matroska' as const,
      extension: '.mkv',
      path: join(season, 'The Show - S01E04.mkv'),
      fileName: 'The Show - S01E04.mkv'
    }
    const mislabelled = {
      ...third,
      container: 'other' as const,
      extension: '.mp4',
      path: join(season, 'The Show - S01E05.mp4'),
      fileName: 'The Show - S01E05.mp4'
    }

    const { deps } = kit(settings())
    const report = await artworkForSelection(deps, [second, matroska, mislabelled, third])

    expect(outcomes(report.rows)).toEqual({
      'The Show - S01E02.m4v': 'given',
      'The Show - S01E04.mkv': 'cannot-carry',
      'The Show - S01E05.mp4': 'cannot-carry',
      'The Show - S01E03.m4v': 'given'
    })
    // Nothing was staged for either of the two, so neither can be queued.
    expect(report.rows.map((row) => row.artworkPath)).toEqual([
      join(season, '.The Show - S01E02.m4v.artwork.jpg'),
      undefined,
      undefined,
      join(season, '.The Show - S01E03.m4v.artwork.jpg')
    ])
    // And the two that could take one still got it: one file's refusal is
    // one file's, not the run's.
    expect((await readdir(season)).sort()).toEqual([
      '.The Show - S01E02.m4v.artwork.jpg',
      '.The Show - S01E03.m4v.artwork.jpg',
      'The Show - S01E01.m4v',
      'The Show - S01E02.m4v',
      'The Show - S01E03.m4v'
    ])
  }, 240_000)

  /*
   * A library on another machine, where there is no header write at all:
   * every repair there writes the whole film out again. Four hundred films
   * copied across a network to gain a poster is the shape of this bug at
   * its worst, so the run does not start.
   */
  it('refuses a selection on another machine, and writes nothing at all', async () => {
    const { host, listed } = countingHost()
    const { deps, asked } = kit(settings({ tmdbCredential: KEY }), { ...host, kind: 'remote' })
    const report = await artworkForSelection(deps, [episode(1), episode(2), episode(3)])

    expect(report.rows.map((row) => row.outcome)).toEqual(['another-machine', 'another-machine', 'another-machine'])
    // The reason is on each row, in words of its own.
    expect(report.rows.map((row) => row.problem)).toEqual(Array(3).fill(ARTWORK_REFUSAL_WORDS['another-machine']))
    expect(report.rows[0].problem).toContain('writes the whole film out again')
    expect(describeArtworkRun(report)).toBe('3 on another machine')
    // Refused before the ladder, not after: nothing was read, asked or written.
    expect(report.rows.map((row) => row.artworkPath)).toEqual([undefined, undefined, undefined])
    expect(listed(), 'not one folder read').toEqual([])
    expect(asked(), 'not one request made').toEqual([])
    expect(await readdir(season), 'not one file written').toEqual([])
    /*
     * And so there is nothing for the caller to queue, which is the whole
     * point — asserted through the function the Library actually calls
     * rather than by grepping the renderer for the shape of a filter
     * expression, which reformatting breaks and a logic change does not.
     * The grep below is only that the Library still calls it.
     */
    expect(artworkRunQueued(report), 'a refused file is never queued').toEqual([])
    const source = await readFile(app, 'utf8')
    expect(source, 'and the Library decides what to queue through it').toContain('artworkRunQueued(report)')
  })

  /*
   * The same refusal for the one reason somebody can undo, which is why it
   * is counted apart from the other: a repair written beside the original,
   * or into a folder of its own, is a copy of the film by definition.
   */
  it('refuses a selection when repairs are written somewhere other than over the original', async () => {
    const { host, listed } = countingHost()
    const { deps, asked } = kit(settings({ outputPlacement: 'sibling' }), host)
    const report = await artworkForSelection(deps, [episode(1), episode(2)])

    expect(report.rows.map((row) => row.outcome)).toEqual(['not-in-place', 'not-in-place'])
    expect(report.rows.map((row) => row.problem)).toEqual(Array(2).fill(ARTWORK_REFUSAL_WORDS['not-in-place']))
    // Actionable, and it says precisely what to change.
    expect(report.rows[0].problem).toContain('Settings \u2192 Output')
    expect(describeArtworkRun(report)).toBe('2 would have had to be copied')
    expect(report.rows.map((row) => row.artworkPath)).toEqual([undefined, undefined])
    expect(listed(), 'not one folder read').toEqual([])
    expect(asked(), 'not one request made').toEqual([])
    expect(await readdir(season), 'not one file written').toEqual([])
  })

  /*
   * Where the refusal sits in the sequence, which nothing above reaches.
   *
   * `oneFileInTheRun` asks four questions in an order it is explicit about:
   * cannot-carry, already-there, spoken-for, and only then whether this run
   * may write at all. `artworkRunProblems`' doc states it as a promise — "a
   * refused run still reports its `already-there`, `spoken-for` and
   * `cannot-carry` rows one by one" — and the README says it too.
   *
   * Nothing held it. Both tests above select plain `episode(n)` files: none
   * carries a picture, none is a Matroska, none is waiting on one. So the
   * per-file answers and the refusal never coexist in one run, no fixture
   * reaches two points in the sequence at once, and moving
   * `cannotWriteInPlace` to the top of the function — which turns all four
   * of these rows into `another-machine` — passed all 82 tests in this file.
   *
   * This is the run where they do coexist. Each of the three keeps its own
   * answer; only the file nothing else could answer for is refused.
   */
  it('reports a refused run’s per-file answers one by one, not as refusals', async () => {
    const { host, listed } = countingHost()
    const { deps, asked, store } = kit(settings({ tmdbCredential: KEY }), { ...host, kind: 'remote' })

    const carries = episodeWithArtwork(1)
    const matroska: MediaFile = {
      ...episode(2),
      container: 'matroska',
      extension: '.mkv',
      path: join(season, 'The Show - S01E02.mkv'),
      fileName: 'The Show - S01E02.mkv'
    }
    const waitingOn = episode(3)
    // A paste in the store and nothing on disk, which is what `spokenFor`
    // asks about: the picture is spoken for whether or not it has landed.
    store.keep(stagedArtworkPathFor(waitingOn.path, 'jpeg', host.paths), () => Promise.resolve())
    // The one file this run has no answer of its own for.
    const plain = episode(4)

    const report = await artworkForSelection(deps, [carries, matroska, waitingOn, plain])

    expect(outcomes(report.rows)).toEqual({
      'The Show - S01E01.m4v': 'already-there',
      'The Show - S01E02.mkv': 'cannot-carry',
      'The Show - S01E03.m4v': 'spoken-for',
      'The Show - S01E04.m4v': 'another-machine'
    })
    // The refusal's sentence is on the refused row and on no other: a file
    // the run could answer for is not carrying a reason it was skipped.
    expect(report.rows.map((row) => row.problem)).toEqual([
      undefined,
      undefined,
      undefined,
      ARTWORK_REFUSAL_WORDS['another-machine']
    ])
    // And the banner counts them apart rather than saying "4 on another machine".
    expect(describeArtworkRun(report)).toBe(
      '1 already had one · 1 already waiting on one · 1 cannot carry one · 1 on another machine'
    )
    // Refused before the ladder, as the other two tests say, and the three
    // answers above it are cheaper still: nothing was read or asked for any
    // of the four.
    expect(report.rows.map((row) => row.artworkPath)).toEqual([undefined, undefined, undefined, undefined])
    expect(listed(), 'not one folder read').toEqual([])
    expect(asked(), 'not one request made').toEqual([])
    expect(await readdir(season), 'not one file written').toEqual([])
    expect(artworkRunQueued(report), 'and nothing at all to queue').toEqual([])
  })

  /*
   * Report only, pressed anyway: the two halves of the run disagreeing.
   *
   * This pins what the app does today, and it is not what the app should
   * do. See §8.2 of the artwork design for the decision that closes it.
   *
   * The staging half ignores the file's mode: `oneFileInTheRun` hands
   * `stage` a literal `'safe-remux'`, so the Report-only guard in the
   * ladder can never fire on this path and the row comes out `given`. The
   * queue half does not ignore it: the Library enqueues with an explicit
   * `'safe-remux'` and the bridge puts that through `repairModeFor`, where
   * report-only wins over anything explicit — so the repair is skipped and
   * nothing is written.
   *
   * The result is a banner that says a file was given a picture when
   * nothing went into it. Nothing is damaged and nothing is left behind;
   * the report is simply false, and the strings that asserted the write
   * were corrected rather than the behaviour. When somebody fixes the
   * behaviour this test is what goes red, which is the point of it: the
   * first `expect` below is the claim to overturn.
   */
  it.skipIf(!enabled)('counts a Report-only file as given a picture, and then writes nothing into it', async () => {
    const art = await poster(join(dir, 'poster.jpg'), 'red', '200x300')
    await film(join(season, 'The Show - S01E01.m4v'), art)
    const path = await film(join(season, 'The Show - S01E02.m4v'))

    // Report only for everything, which the run cannot see in any case:
    // `LibraryArtworkDeps` carries the settings but no mode overrides.
    const where = settings({ defaultMode: 'report' })
    const { deps } = kit(where)
    const report = await artworkForSelection(deps, [await probe(path)])

    // The staging half, as it behaves today.
    expect(report.rows.map((row) => row.outcome), 'the claim this test exists to overturn').toEqual(['given'])
    expect(describeArtworkRun(report)).toBe('1 given a picture')
    const waiting = join(season, '.The Show - S01E02.m4v.artwork.jpg')
    expect(report.rows[0].artworkPath).toBe(waiting)
    expect(existsSync(waiting), 'a hidden poster written beside a Report-only film').toBe(true)
    expect(artworkRunQueued(report), 'and queued like any other').toHaveLength(1)

    // The queue half, through the seam the bridge uses on every repair.
    const runAs = repairModeFor(path, {}, where.defaultMode, 'safe-remux')
    expect(runAs, 'report-only wins over the mode the Library asked for').toBe('report')

    const edits: MetadataEdit = { setArtwork: true, artworkPath: report.rows[0].artworkPath }
    const job = await run(analyzeEditOnly(await probe(path), where, edits), where, edits, localHost(), runAs)

    expect(job.state, said(job)).toBe('skipped')
    expect(job.outcome).toBe('report-only')
    expect(job.message).toBe('Report-only mode \u2014 nothing was written')
    expect(job.command, 'and no film copied either').toBeUndefined()
    // The whole of the gap, in one line: counted as given, and empty.
    expect(await readArtwork(path, localHost()), 'nothing went into the file').toBeUndefined()
  }, 240_000)

  /*
   * The two sentences that made this a bug rather than a surprise.
   *
   * "Without copying the film" was printed on the button and in the banner
   * while the run behind them queued repairs that copied films — the refusal
   * fell through to the ordinary remux and nothing said so. A user-visible
   * string that asserts more than the code does is the shape this defect
   * keeps coming back in, so both halves are held here: the promise stays,
   * and beside it the sentence that makes it true.
   */
  it('says on the button what the run will not do', async () => {
    const source = await readFile(app, 'utf8')
    const item = source.slice(source.indexOf("key: 'artwork'"), source.indexOf("key: 'metadata'"))
    // The hint itself, not the comment above it: a comment explaining the
    // promise is not the promise, and a test that reads one passes while the
    // sentence on the screen says something else.
    const hint = /hint: '([^']*)'/.exec(item)?.[1]
    expect(hint, 'the artwork item has a hint').toBeDefined()
    expect(hint, 'the promise is still made, because it is now kept').toContain('without copying the film')
    expect(hint, 'and the hint says what is given up to keep it').toContain('is skipped rather than copied')
    /*
     * And how much the run then tells them, which the sentence used to
     * overstate as "which and why". `artworkRunProblems` filters to
     * `could-not-look`, so the only outcome named file by file is the one
     * this sentence does not list. The three it does list get a count
     * each, and then a sentence per refusal rather than per file. That the
     * banner does exactly this is pinned on the rendered banner, in
     * `tests/dom/artwork-run-banner.test.tsx`.
     */
    expect(hint, 'the run says how many, not which').not.toContain('says which and why')
    expect(hint).toContain('how many of each and why')
    /*
     * The three it names are the three the run actually refuses. The first
     * version of this sentence said "any file that could only take one by
     * being copied", which was false for a file the writer finds no room in
     * — queued and reported, not skipped — and false for a misnamed file,
     * which is renamed rather than copied.
     */
    for (const refusal of ['on another machine', 'not an MP4', 'written somewhere else']) {
      expect(hint, `the hint names ${refusal}`).toContain(refusal)
    }
    expect(hint, 'and claims nothing about the rest').not.toContain('Any file')
    /*
     * And the rename, which the hint is the last chance to mention.
     *
     * Not a new behaviour — the ordinary remux renamed these files too —
     * but until the picture path learned to rename, it was gated behind a
     * full copy per file, which is slow enough to watch and stop. Instant,
     * it renames a whole library before anybody can react, and the trailing
     * clause is what keeps it from reading as a power this button alone has.
     */
    /*
     * And which files those are, which is where the sentence was wrong.
     *
     * It read "every file it does not skip", whose own list of skips is
     * the three refusals above it — so a file the sources had no picture
     * for was not skipped by that reckoning, and was promised a rename it
     * never gets. `artworkRunQueued` filters to `given`, so a repair, and
     * with it the rename, exists only for the files a picture was found
     * for. The hint has to say that and say what becomes of the rest.
     */
    expect(hint, 'the rename is scoped to the files a picture was found for').not.toContain(
      'Every file it does not skip'
    )
    expect(hint, 'and the hint says what happens to the others').toContain(
      'nothing is found for is left exactly as it was'
    )
    expect(hint, 'the hint says the files are renamed').toContain('renamed to your naming pattern')
    expect(hint, 'and that this is what every repair does').toContain('as any repair does')
    // Not of a file whose name the pattern already agrees with, and not at
    // all for somebody who has cleared the pattern — for whom "leave names
    // alone" is a real answer and nothing is renamed.
    expect(hint, 'and only where it changes the name').toContain('where that changes the name')
    /*
     * The banner's half of this moved out of `App.tsx` and into
     * `ArtworkRunBanner`, and with it out of a source-text assertion: that
     * each refusal is named by itself — so the one somebody can undo is not
     * counted in with the one they cannot — is now pressed on the rendered
     * banner in `tests/dom/artwork-run-banner.test.tsx`, which can tell a
     * sentence on the screen from a sentence in the file.
     */
  })

  /*
   * And the other half of the rule, which is the half that keeps it from
   * being a loss of function.
   *
   * Somebody who opens one film and pastes a picture into it has chosen the
   * copy and can watch it finish. The refusal above belongs to the run over
   * a selection and must not leak into the single file, so this pins the
   * single file doing exactly what the run will not: paying for the rewrite
   * and coming out carrying the picture.
   */
  it.skipIf(!enabled)('still copies the film for one picture somebody pasted by hand', async () => {
    const art = await poster(join(dir, 'theirs.jpg'), 'blue', '600x900')
    const path = await film(join(library, 'Dune (2021).m4v'))
    // The setting that makes the run refuse, left on for the one file.
    const where = settings({ outputPlacement: 'sibling', outputSuffix: ' (fixed)' })
    const edits: MetadataEdit = { setArtwork: true, artworkPath: art }
    const job = await run(analyzeEditOnly(await probe(path), where, edits), where, edits)

    expect(job.state, said(job)).toBe('done')
    expect(job.command, 'the single file pays the copy it was asked for').toBeDefined()
    expect(job.outputPath, 'and it lands where the setting says').toBe(join(library, 'Dune (2021) (fixed).m4v'))
    // The picture went in, which is the thing the copy was for.
    expect(await readArtwork(job.outputPath!, localHost())).toBeDefined()
    // The original is untouched, picture and all.
    expect(await readArtwork(path, localHost())).toBeUndefined()
  }, 240_000)

  /*
   * The seam, which is the thing this task was for.
   *
   * `artworkRunProblems` was exported, had six tests of its own and was
   * reviewed clean while nothing in `src/` called it — the second dead
   * export in two releases. Its home is `ArtworkRunBanner`, whose own tests
   * live in `tests/dom/artwork-run-banner.test.tsx` and press on the
   * rendered list; what a document test cannot answer is whether the app
   * ever mounts the component, which is the half that was wrong. So that is
   * asserted here, and only as identifiers — which a reformat cannot move
   * and a deletion cannot leave behind.
   */
  it('mounts the banner that lists them, so the list is on a screen somebody sees', async () => {
    const source = await readFile(app, 'utf8')
    expect(source, 'the Library imports the banner').toContain("from './components/ArtworkRunBanner.js'")
    expect(source, 'and renders it').toContain('<ArtworkRunBanner')
    const banner = await readFile(
      fileURLToPath(new URL('../src/renderer/src/components/ArtworkRunBanner.tsx', import.meta.url)),
      'utf8'
    )
    expect(banner, 'and the banner is what calls the extractor').toContain('artworkRunProblems(report)')
  })

  /*
   * Not that the `Record` has a key for every outcome — the compiler says
   * that and says it better. That the sentence somebody reads uses every
   * one of them, that no two of them read as the same thing, and that the
   * four which are not faults do not sound like faults.
   */
  it('says every outcome in words of its own, and only one of them sounds like a fault', () => {
    const every = Object.keys(ARTWORK_RUN_WORDS) as ArtworkRunOutcome[]
    const rows: ArtworkRunRow[] = every.map((outcome, n) => ({
      path: join(library, `${n}.m4v`),
      fileName: `${n}.m4v`,
      outcome
    }))
    const line = describeArtworkRun({ rows, stopped: false, notReached: 0 })

    // Every outcome reaches the sentence; none can be counted and unsaid.
    expect(line).toBe(
      '1 given a picture · 1 already had one · 1 already waiting on one · 1 nothing found · 1 cannot carry one · ' +
        '1 on another machine · 1 would have had to be copied · 1 could not be looked at'
    )
    // And no two of them read as the same thing.
    expect(new Set(Object.values(ARTWORK_RUN_WORDS)).size).toBe(every.length)
    // The one that is a fault is the only one that sounds like one.
    const faulty = every.filter((outcome) => /could not|fail|error|problem/i.test(ARTWORK_RUN_WORDS[outcome]))
    expect(faulty).toEqual(['could-not-look'])
    expect(artworkRunProblems({ rows, stopped: false, notReached: 0 }).map((row) => row.outcome)).toEqual([
      'could-not-look'
    ])
  })
})
