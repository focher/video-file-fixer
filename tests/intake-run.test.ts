/**
 * The whole passage, on real files.
 *
 * A download appears in a watch folder, Radarr says it is finished, and the
 * file comes out the other end as a tagged m4v in a folder named the way Plex
 * asks for — with the original still sitting untouched where the download
 * client left it. Everything in between is real: real ffmpeg, a real probe, a
 * real repair runner, real renames.
 *
 * The three things worth proving, and the three things this asserts hardest:
 * the source is never touched, nothing reaches the library that the rules
 * refuse, and nothing is done twice.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localHost } from './node-host.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { probeFile } from '@shared/plex/probe.js'
import { RepairRunner } from '@shared/plex/runner.js'
import { IntakeRun } from '@shared/intake/run.js'
import { INTAKE_HOLD_FOLDER } from '@shared/intake/watch.js'
import type { IntakeItem } from '@shared/intake/types.js'
import { isSettled } from '@shared/intake/types.js'
import type { AppSettings, Job } from '@shared/types.js'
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

beforeEach(async () => {
  if (!enabled) return
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-intake-'))
  watch = join(dir, 'downloads')
  movies = join(dir, 'library', 'Movies')
  series = join(dir, 'library', 'TV Shows')
  await mkdir(watch, { recursive: true })
  await mkdir(movies, { recursive: true })
  await mkdir(series, { recursive: true })
})

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

/** An arrival: a small MKV with a couple of tracks and no useful tags. */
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

function settings(patch: Partial<AppSettings> = {}): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    intakeEnabled: true,
    intakeWatchFolders: [watch],
    intakeMoviesRoot: movies,
    intakeSeriesRoot: series,
    intakeQuietSeconds: 0,
    // Plex's own spelling, named here rather than taken from the defaults:
    // these tests are about where a file lands, not about which pattern
    // ships, and the two should not be able to break each other.
    movieTemplate: '{title} ({year})',
    episodeTemplate: '{show} - S{season}E{episode} - {title}',
    intakeTakeUnclaimed: true,
    radarrUrl: 'http://radarr.test',
    radarrApiKey: 'key',
    ...patch
  }
}

/** A Radarr queue answering with one finished download of `outputPath`. */
function radarrSaysReady(outputPath: string, movie: Record<string, unknown>) {
  return async (request: HttpRequest): Promise<HttpReply> => {
    if (!request.url.includes('/api/v3/queue')) return { status: 404, text: '{}' }
    return {
      status: 200,
      text: JSON.stringify({
        records: [
          { title: 'the arrival', outputPath, status: 'completed', trackedDownloadState: 'importPending', movie }
        ]
      })
    }
  }
}

interface Harness {
  run: IntakeRun
  items: () => IntakeItem[]
  handled: { path: string; sizeBytes: number }[]
  settle: () => Promise<IntakeItem[]>
}

function harness(appSettings: AppSettings, fetch: (request: HttpRequest) => Promise<HttpReply>): Harness {
  const host = localHost()
  const handled: { path: string; sizeBytes: number }[] = []
  let latest: IntakeItem[] = []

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
    fetch,
    convert: (result, convertSettings, mode, edits) => runner.enqueue({ result, settings: convertSettings, mode, edits }),
    onItems: (items) => {
      latest = [...items]
    },
    onHandled: (path, sizeBytes) => handled.push({ path, sizeBytes })
  })

  const settle = async (): Promise<IntakeItem[]> => {
    for (let attempt = 0; attempt < 120; attempt++) {
      await run.round()
      const items = run.items()
      if (items.length > 0 && items.every((item) => isSettled(item.stage))) return items
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw new Error(`nothing settled: ${run.items().map((item) => `${item.stage} ${item.note}`).join(' | ')}`)
  }

  return { run, items: () => latest, handled, settle }
}

describe.runIf(enabled)('an arrival, end to end', () => {
  it('converts it, tags it, names it and files it away', async () => {
    const folder = join(watch, 'Dune.2021.1080p.BluRay.x264-GROUP')
    const source = await arrive(folder, 'dune.2021.mkv')
    const before = await stat(source)

    const kit = harness(
      settings(),
      radarrSaysReady(folder, { id: 7, title: 'Dune', year: 2021, tmdbId: 438631, releaseDate: '2021-09-15' })
    )
    const [item] = await kit.settle()

    expect(item.stage, item.note).toBe('done')

    // Where Plex asks for it: a folder of its own, named the same as the film.
    const placed = join(movies, 'Dune (2021)', 'Dune (2021).m4v')
    expect(item.writtenTo).toBe(placed)
    expect(existsSync(placed)).toBe(true)

    // Converted into an m4v and tagged from what Radarr said it was.
    const probed = await probeFile(placed, { ffprobePath: FFPROBE!, host: localHost() })
    expect(probed.container).toBe('mp4')
    expect(probed.tags.title ?? probed.tags.TITLE).toBe('Dune')

    /* The one rule the whole feature rests on. */
    const after = await stat(source)
    expect(existsSync(source)).toBe(true)
    expect(after.size).toBe(before.size)
    expect(after.mtimeMs).toBe(before.mtimeMs)

    // Nothing is left behind in the staging folder.
    const leftovers = await readdir(join(movies, '.videofilefixer-intake')).catch(() => [])
    expect(leftovers).toEqual([])
  }, 180_000)

  /*
   * There were two sets of naming patterns until 0.7.6 — one under Output for
   * repairs, one under Watch folders for arrivals — so the same film could be
   * called two different things depending on which door it came in through.
   * There is one now, and this is the test that says which.
   */
  it('names an arrival with the Output pattern, not one of its own', async () => {
    const folder = join(watch, 'Dune.2021.1080p.BluRay.x264-GROUP')
    await arrive(folder, 'dune.2021.mkv')

    const kit = harness(
      settings({ movieTemplate: '{title} [{year}]' }),
      radarrSaysReady(folder, { id: 7, title: 'Dune', year: 2021, tmdbId: 438631, releaseDate: '2021-09-15' })
    )
    const [item] = await kit.settle()

    expect(item.stage, item.note).toBe('done')
    expect(item.writtenTo).toBe(join(movies, 'Dune [2021]', 'Dune [2021].m4v'))
  }, 180_000)

  it('files an episode under its series and season', async () => {
    const folder = join(watch, 'Barry.S01E08.1080p.WEB')
    await arrive(folder, 'barry.s01e08.mkv')

    const fetch = async (request: HttpRequest): Promise<HttpReply> => {
      if (!request.url.includes('/api/v3/queue')) return { status: 404, text: '{}' }
      // Sonarr's queue, with the series and the episode included.
      return {
        status: 200,
        text: JSON.stringify({
          records: [
            {
              title: 'Barry S01E08',
              outputPath: folder,
              status: 'completed',
              trackedDownloadState: 'importPending',
              series: { id: 3, title: 'Barry', year: 2018 },
              episode: { seasonNumber: 1, episodeNumber: 8, title: 'Know Your Truth', airDate: '2018-04-29' }
            }
          ]
        })
      }
    }

    const kit = harness(
      settings({ radarrUrl: '', radarrApiKey: '', sonarrUrl: 'http://sonarr.test', sonarrApiKey: 'key' }),
      fetch
    )
    const [item] = await kit.settle()

    expect(item.stage, item.note).toBe('done')
    expect(item.writtenTo).toBe(
      join(series, 'Barry (2018)', 'Season 01', 'Barry - S1E8 - Know Your Truth.m4v')
    )
    expect(existsSync(item.writtenTo!)).toBe(true)
  }, 180_000)

  /** Sonarr's queue, answering with one finished episode of Barry. */
  function sonarrSaysReady(folder: string, season: number, episode: number) {
    return async (request: HttpRequest): Promise<HttpReply> => {
      if (!request.url.includes('/api/v3/queue')) return { status: 404, text: '{}' }
      return {
        status: 200,
        text: JSON.stringify({
          records: [
            {
              title: `Barry S0${season}E0${episode}`,
              outputPath: folder,
              status: 'completed',
              trackedDownloadState: 'importPending',
              series: { id: 3, title: 'Barry', year: 2018 },
              episode: {
                seasonNumber: season,
                episodeNumber: episode,
                title: 'Know Your Truth',
                airDate: '2018-04-29'
              }
            }
          ]
        })
      }
    }
  }

  const sonarr = { radarrUrl: '', radarrApiKey: '', sonarrUrl: 'http://sonarr.test', sonarrApiKey: 'key' }

  /*
   * `Show/Season NN/` is what Plex asks for and what this writes into a
   * series folder that is not there yet. Into one that is there and keeps
   * every episode loose, it was writing a second layout beside the first and
   * splitting the show across both. Plex reads either, so nothing stopped
   * working — the library was simply half each, and putting it back is a job
   * by hand.
   */
  it('joins the episodes already loose in a series folder rather than starting a Season 01 beside them', async () => {
    const show = join(series, 'Barry (2018)')
    await mkdir(show, { recursive: true })
    await arrive(show, 'Barry - S1E7 - The Audition.m4v')

    const folder = join(watch, 'Barry.S01E08.1080p.WEB')
    await arrive(folder, 'barry.s01e08.mkv')

    const kit = harness(settings(sonarr), sonarrSaysReady(folder, 1, 8))
    const [item] = await kit.settle()

    expect(item.stage, item.note).toBe('done')
    expect(item.writtenTo).toBe(join(show, 'Barry - S1E8 - Know Your Truth.m4v'))
    expect(existsSync(join(show, 'Season 01')), 'no second layout beside the first').toBe(false)
  }, 180_000)

  /*
   * And the other way round, which is the reason the test above cannot just
   * be "use the folder that exists": a folder with season folders in it says
   * what was intended, whatever else is loose in it.
   */
  it('keeps using season folders when the series folder already has one', async () => {
    const show = join(series, 'Barry (2018)')
    await mkdir(join(show, 'Season 01'), { recursive: true })
    await arrive(join(show, 'Season 01'), 'Barry - S1E7 - The Audition.m4v')
    // A stray loose file as well, which on its own would read as flat.
    await arrive(show, 'Barry - S1E1 - Chapter One.m4v')

    const folder = join(watch, 'Barry.S01E08.1080p.WEB')
    await arrive(folder, 'barry.s01e08.mkv')

    const kit = harness(settings(sonarr), sonarrSaysReady(folder, 1, 8))
    const [item] = await kit.settle()

    expect(item.stage, item.note).toBe('done')
    expect(item.writtenTo).toBe(join(show, 'Season 01', 'Barry - S1E8 - Know Your Truth.m4v'))
  }, 180_000)

  /*
   * A folder is not evidence of a layout. `Barry (2018)/` holding a poster
   * and nothing else says somebody made the folder, not that they keep
   * episodes loose in it — and the first episode filed into it decides the
   * layout for every one after, so guessing wrong here is the expensive
   * guess. Three things have to hold, and "holds media directly" is one.
   */
  it('still uses a season folder when the series folder is there but holds no episodes', async () => {
    const show = join(series, 'Barry (2018)')
    await mkdir(show, { recursive: true })
    await writeFile(join(show, 'poster.jpg'), 'not an episode')

    const folder = join(watch, 'Barry.S01E08.1080p.WEB')
    await arrive(folder, 'barry.s01e08.mkv')

    const kit = harness(settings(sonarr), sonarrSaysReady(folder, 1, 8))
    const [item] = await kit.settle()

    expect(item.stage, item.note).toBe('done')
    expect(item.writtenTo).toBe(join(show, 'Season 01', 'Barry - S1E8 - Know Your Truth.m4v'))
  }, 180_000)

  /*
   * The answer to "what if it comes out wrong". Nothing reaches the library
   * that the rules would flag the moment it was scanned.
   */
  it('holds a file the rules refuse, in the hold folder, with the reasons', async () => {
    const folder = join(watch, 'Loud.2020.1080p')
    /*
     * A file with no audio at all.
     *
     * It used to be a FLAC one, on the reasoning that FLAC cannot live in MP4
     * so the container could never change. That is no longer a refusal: an
     * arrival is converted into an m4v and audio MP4 cannot store is now
     * re-encoded on the way, so that file converts cleanly and is filed. No
     * audio is a refusal nothing can lift, which is what this test needs —
     * the claim is that the hold exists, not that FLAC in particular trips it.
     */
    await arrive(folder, 'loud.2020.mkv', ['-an'])

    const kit = harness(
      settings({ compatibilityAudio: 'off' }),
      radarrSaysReady(folder, { id: 9, title: 'Loud', year: 2020, releaseDate: '2020-01-01' })
    )
    const [item] = await kit.settle()

    expect(item.stage, item.note).toBe('held')
    expect(item.heldFor?.length).toBeGreaterThan(0)
    // Nothing of it is in the library proper.
    expect(existsSync(join(movies, 'Loud (2020)'))).toBe(false)
  }, 180_000)

  /*
   * The other half of the same change: an arrival whose audio MP4 cannot
   * store is no longer held. It is re-encoded on the way into the m4v and
   * filed, which is the point of the container winning.
   */
  it('files an arrival whose audio MP4 cannot store, re-encoding it on the way', async () => {
    const folder = join(watch, 'Quiet.2019.1080p')
    await arrive(folder, 'quiet.2019.mkv', ['-c:a', 'flac'])

    const kit = harness(
      settings({ compatibilityAudio: 'off' }),
      radarrSaysReady(folder, { id: 11, title: 'Quiet', year: 2019, releaseDate: '2019-01-01' })
    )
    const [item] = await kit.settle()

    expect(item.stage, item.note).toBe('done')
    expect(item.writtenTo).toBe(join(movies, 'Quiet (2019)', 'Quiet (2019).m4v'))
    expect(existsSync(item.writtenTo!)).toBe(true)
    expect(item.converted?.streams.filter((s) => s.kind === 'audio').map((s) => s.codec)).toEqual(['aac'])
  }, 180_000)

  /*
   * Where the work happens, which is the point of configuring a temp folder.
   *
   * An arrival used to be converted straight onto the library volume and
   * read back from there to be checked — all of it across the network, on
   * the reasoning that placing it afterwards would then be a rename. The
   * move at the end is one sequential pass either way; the conversion is
   * thousands of writes. So the work now happens in the temp folder, the
   * check happens there, and the film crosses once, at the end, after it
   * has passed.
   */
  it('converts and checks in the temp folder, and writes to the library only once it has passed', async () => {
    const temp = join(dir, 'fast')
    await mkdir(temp, { recursive: true })
    const folder = join(watch, 'Quiet.2019.1080p')
    await arrive(folder, 'quiet.2019.mkv', ['-c:a', 'flac'])

    const kit = harness(
      settings({ scratchDirectory: temp }),
      radarrSaysReady(folder, { id: 12, title: 'Quiet', year: 2019, releaseDate: '2019-01-01' })
    )
    const [item] = await kit.settle()

    expect(item.stage, item.note).toBe('done')
    expect(item.writtenTo).toBe(join(movies, 'Quiet (2019)', 'Quiet (2019).m4v'))
    expect(existsSync(item.writtenTo!)).toBe(true)

    // Nothing was staged on the library volume: the old `.videofilefixer-intake`
    // folder under the movies root is not created at all.
    expect(existsSync(join(movies, '.videofilefixer-intake'))).toBe(false)

    // And the temp folder is left clean — the staged copy moved out of it
    // rather than being left behind.
    const leftovers = existsSync(join(temp, '.videofilefixer-intake'))
      ? await readdir(join(temp, '.videofilefixer-intake'))
      : []
    expect(leftovers).toEqual([])
  }, 180_000)

  it('does not take the same download twice', async () => {
    const folder = join(watch, 'Dune.2021.1080p.BluRay.x264-GROUP')
    await arrive(folder, 'dune.2021.mkv')

    const kit = harness(
      settings(),
      radarrSaysReady(folder, { id: 7, title: 'Dune', year: 2021, releaseDate: '2021-09-15' })
    )
    await kit.settle()
    expect(kit.handled).toHaveLength(1)

    // The source is still there, as it always is. A second pass must see it
    // and leave it alone rather than writing "Dune (2021) (2)".
    kit.run.clearSettled()
    await kit.run.round()
    expect(kit.run.items()).toEqual([])
    const placedFolder = await readdir(join(movies, 'Dune (2021)'))
    expect(placedFolder).toEqual(['Dune (2021).m4v'])
  }, 180_000)

  it('waits while the download is still running, and takes nothing', async () => {
    const folder = join(watch, 'Dune.2021.1080p.BluRay.x264-GROUP')
    await arrive(folder, 'dune.2021.mkv')

    const stillGoing = async (request: HttpRequest): Promise<HttpReply> => {
      if (!request.url.includes('/api/v3/queue')) return { status: 404, text: '{}' }
      return {
        status: 200,
        text: JSON.stringify({
          records: [{ title: 'Dune', outputPath: folder, status: 'downloading', trackedDownloadState: 'downloading' }]
        })
      }
    }

    const kit = harness(settings(), stillGoing)
    await kit.run.round()
    await kit.run.round()

    const [item] = kit.run.items()
    expect(item.stage).toBe('waiting')
    expect(item.note).toContain('still downloading')
    expect(existsSync(join(movies, 'Dune (2021)'))).toBe(false)
  }, 180_000)

  it('holds a file nothing can identify, and leaves it where it is', async () => {
    const source = await arrive(watch, 'who.knows.what.this.is.mkv')

    // Nothing configured to ask, and nothing claiming it: it settles on the
    // quiet period and then there is nobody to say what it is.
    const kit = harness(
      settings({ radarrUrl: '', radarrApiKey: '', namingOrder: [] }),
      async () => ({ status: 404, text: '{}' })
    )
    const [item] = await kit.settle()

    expect(item.stage).toBe('held')
    expect(item.heldFor?.join(' ')).toContain('Nothing could say what this file is')
    expect(existsSync(source)).toBe(true)
    // Held before anything was converted, so there is nothing in hold either.
    expect(existsSync(join(movies, INTAKE_HOLD_FOLDER))).toBe(false)
    // And nothing has been decided about it, so it keeps being offered.
    expect(item.dismissedAt, 'nothing was converted, so nothing was dealt with').toBeUndefined()
  }, 180_000)

  /*
   * The other kind of hold: the automatic pass converted the file and the
   * rules still say no. A film with no audio track at all is the cheapest
   * way to arrange one — a blocker no repair answers, so the remux happens,
   * the finding survives it, and the m4v stops in the hold folder.
   *
   * This used to leave the watch folder holding an untouched original with
   * nothing recorded against it, so the next restart offered it and
   * converted it all over again. Recording it as dealt with is what closes
   * that loop, and it was being done only for conversions somebody had asked
   * for by hand — which is the smaller half of the files this happens to.
   */
  it('records a file it converted and then held, so it is not offered again', async () => {
    const folder = join(watch, 'Silent.2019.1080p.BluRay.x264-GROUP')
    await mkdir(folder, { recursive: true })
    const source = join(folder, 'silent.2019.mkv')
    await execFileAsync(
      FFMPEG!,
      [
        '-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-metadata:s:v:0', 'language=eng',
        '-y', source
      ],
      { timeout: 120_000 }
    )
    const before = await stat(source)

    const kit = harness(
      settings(),
      radarrSaysReady(folder, { id: 9, title: 'Silent', year: 2019, tmdbId: 1, releaseDate: '2019-05-01' })
    )
    const [item] = await kit.settle()

    expect(item.stage, item.note).toBe('held')
    expect(item.heldFor?.join(' ')).toContain('audio')

    // There is a converted file, and it is not the source — which is the
    // condition the dismissal turns on, and it is true the moment the row
    // is held.
    expect(item.writtenTo, 'the conversion produced something').toBeDefined()
    expect(item.writtenTo).not.toBe(item.sourcePath)
    expect(item.dismissedAt, 'so the arrival is written down as dealt with').toBeDefined()
    expect(item.log.map((note) => note.text).join(' ')).toContain('will not be offered again')

    /*
     * And then it lands in the hold folder. That move is deliberately not
     * awaited by `hold` — a film crossing volumes must not block the round —
     * so this waits for it rather than reading the staging path back.
     */
    let parked: string | undefined
    for (let attempt = 0; attempt < 100; attempt++) {
      const now = kit.items().find((one) => one.sourcePath === item.sourcePath)
      if (now?.writtenTo?.includes(INTAKE_HOLD_FOLDER)) {
        parked = now.writtenTo
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    expect(parked, 'the converted file reaches the hold folder').toBeDefined()
    expect(existsSync(parked!)).toBe(true)

    // The whole point of the dismissal: the original is untouched, and the
    // row is still there to be read and acted on.
    const after = await stat(source)
    expect(after.size).toBe(before.size)
    expect(after.mtimeMs).toBe(before.mtimeMs)
  }, 180_000)

  /*
   * An arrival that is already right needs no conversion, only a name and a
   * home — and it cannot be renamed into place, because the source is not
   * ours to move. This is the one copy the feature makes on purpose.
   */
  it('copies an already-correct file into place rather than moving it', async () => {
    const folder = join(watch, 'Ready.2019.1080p')
    // Already an m4v, already carrying the tags the lookup would write, and
    // already something the rules have nothing to say about. All that is left
    // to do with it is give it a name and a home.
    const source = await arrive(folder, 'ready.2019.m4v', [
      '-movflags', '+faststart',
      '-metadata', 'title=Ready',
      '-metadata', 'date=2019-06-01',
      // `stik`. A lookup writes it for certain — it has just answered that
      // question — so a file that is genuinely already right says it too.
      '-metadata', 'media_type=9',
      // `hdvd`, read off the film rather than out of a database. This one is
      // 160x120, so it is standard definition and says so.
      '-metadata', 'hd_video=0'
    ])
    const before = await stat(source)

    const kit = harness(
      settings(),
      radarrSaysReady(folder, { id: 11, title: 'Ready', year: 2019, releaseDate: '2019-06-01' })
    )
    const [item] = await kit.settle()

    expect(item.stage, item.note).toBe('done')
    expect(item.log.some((note) => note.text.includes('nothing to convert'))).toBe(true)
    expect(item.writtenTo).toBe(join(movies, 'Ready (2019)', 'Ready (2019).m4v'))
    expect(existsSync(item.writtenTo!)).toBe(true)

    // Copied, not moved: the download client still has its file.
    expect(existsSync(source)).toBe(true)
    expect((await stat(source)).size).toBe(before.size)
  }, 180_000)

  it('ignores a sample left beside the film', async () => {
    const folder = join(watch, 'Dune.2021.1080p.BluRay.x264-GROUP')
    await arrive(folder, 'dune.2021.mkv')
    await arrive(join(folder, 'Sample'), 'sample.mkv')

    const kit = harness(
      settings(),
      radarrSaysReady(folder, { id: 7, title: 'Dune', year: 2021, releaseDate: '2021-09-15' })
    )
    const items = await kit.settle()
    expect(items).toHaveLength(1)
    expect(items[0].fileName).toBe('dune.2021.mkv')
  }, 180_000)
})
