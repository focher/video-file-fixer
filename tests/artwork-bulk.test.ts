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
 *     nothing found, no room. The last two are not failures, and the file is
 *     left exactly as it was.
 *   - **Bounded and interruptible.** The library is on a share. It reports as
 *     it goes, it stops when asked, and what it has not reached is untouched.
 *   - **Never a reason for anything to fall over.** One file that cannot be
 *     looked at is one file, not the end of the run.
 *
 * The three outcomes the run can know are decided before anything is
 * written, so a file it cannot answer for is never queued at all. The
 * fourth — no room beside the header — is the writer's answer and nobody
 * else's, so it is pinned here on a real repair of a real file.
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
import {
  ARTWORK_RUN_WORDS,
  artworkForSelection,
  artworkRunProblems,
  describeArtworkRun,
  posterStore,
  type ArtworkRunRow
} from '@shared/plex/library-artwork.js'
import { summarizeOutcomes } from '@shared/jobs.js'
import { probeFile } from '@shared/plex/probe.js'
import { RepairRunner } from '@shared/plex/runner.js'
import type { RepairHost } from '@shared/host.js'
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
async function film(path: string, picture?: string): Promise<string> {
  await mkdir(join(path, '..'), { recursive: true })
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
      '-movflags', '+faststart',
      '-y', path
    ],
    { timeout: 120_000 }
  )
  return path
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
function countingHost(): { host: RepairHost; listed: () => readonly string[] } {
  const base = localHost()
  const listed: string[] = []
  return {
    host: {
      ...base,
      list: (path: string) => {
        listed.push(path)
        return base.list(path)
      }
    },
    listed: (): readonly string[] => listed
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

function kit(appSettings: AppSettings, host: RepairHost = localHost()) {
  const asked: string[] = []
  const store = posterStore()
  const fetch = async (request: HttpRequest): Promise<HttpReply> => {
    asked.push(request.url)
    return { status: 404, text: '{}' }
  }
  return { deps: { host, settings: appSettings, fetch, store }, store, asked: (): readonly string[] => asked }
}

/** What the run said about one file, by path. */
function outcomes(rows: readonly ArtworkRunRow[]): Record<string, string> {
  return Object.fromEntries(rows.map((row) => [row.fileName, row.outcome]))
}

/** Run one job to its end, or say where it got to. */
async function run(result: AnalysisResult, appSettings: AppSettings, edits: MetadataEdit | undefined): Promise<Job> {
  let finished: Job | undefined
  const runner = new RepairRunner({ ffmpegPath: FFMPEG!, ffprobePath: FFPROBE! }, 1, (job) => {
    if (job.state === 'done' || job.state === 'failed' || job.state === 'skipped' || job.state === 'cancelled') {
      finished = job
    }
  }, localHost())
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
      join(season, '.The Show - S01E02.artwork.jpg'),
      join(season, '.The Show - S01E03.artwork.jpg'),
      join(season, '.The Show - S01E04.artwork.jpg')
    ])

    // And the bytes in them are the neighbour's, not something near enough.
    for (const row of report.rows) {
      expect(same(new Uint8Array(await readFile(row.artworkPath!)))).toEqual(same(neighbour!.bytes))
    }
    // Nothing else was left in the folder.
    expect((await readdir(season)).sort()).toEqual([
      '.The Show - S01E02.artwork.jpg',
      '.The Show - S01E03.artwork.jpg',
      '.The Show - S01E04.artwork.jpg',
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

  it('says what happened to each file, and does not call "none found" a failure', async () => {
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
      '.The Show - S01E02.artwork.jpg',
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
      '.The Show - S01E02.artwork.jpg',
      '.The Show - S01E03.artwork.jpg',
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

  /** The words the summary is built from, which nothing may quietly drop. */
  it('has a word for every outcome a run can report', () => {
    expect(Object.keys(ARTWORK_RUN_WORDS).sort()).toEqual([
      'already-there',
      'cannot-carry',
      'could-not-look',
      'given',
      'nothing-found'
    ])
  })
})
