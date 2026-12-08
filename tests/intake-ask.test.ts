/**
 * Asking Radarr and Sonarr again, because somebody asked.
 *
 * The automatic pass asks once, at the moment the file settles. A download
 * usually lands before the service that fetched it has finished importing, so
 * the answer a minute later is often different from the answer at the time —
 * and asking again is both the cheapest thing to try and the one thing nobody
 * could do from the list.
 *
 * What these hold to is the line between knowing and guessing. A queue saying
 * "I downloaded that file to that path" is knowledge. A search matching a
 * release string by name is a guess, however good it looks, and acting on one
 * is how a library ends up with the wrong film under the right name.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localHost } from './node-host.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { IntakeRun } from '@shared/intake/run.js'
import { isIdentified } from '@shared/intake/types.js'
import type { IntakeItem } from '@shared/intake/types.js'
import type { AppSettings } from '@shared/types.js'
import type { HttpReply, HttpRequest } from '@shared/providers/http.js'

let dir: string
let watch: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-ask-'))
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
    // Left unclaimed, so the file waits rather than being taken and probed.
    // Nothing here converts anything; what is under test is the asking.
    intakeTakeUnclaimed: false,
    radarrUrl: 'http://radarr.test',
    radarrApiKey: 'key',
    // Switched on as somewhere to look things up as well as somewhere to read
    // a download queue; those are two different settings and this needs both.
    metadataProviders: ['radarr', 'sonarr'],
    ...patch
  }
}

/**
 * Settings where the lookup goes somewhere that matches by name.
 *
 * Radarr and Sonarr answer by path: they either hold the file at that path or
 * they do not, and they never hand back a near miss. TMDB is the other kind,
 * and the only way to drive what this does when a search comes back with
 * names that are not this file. Radarr stays set up, because it is still the
 * queue being asked first.
 */
function lookedUpByName(): AppSettings {
  return settings({ metadataProviders: ['tmdb'], tmdbCredential: 'tmdb-key' })
}

/**
 * One arrival, waiting.
 *
 * The bytes are not a video and never need to be: nothing in this file probes
 * anything, which is the whole reason it can run without ffmpeg.
 */
async function waiting(
  appSettings: AppSettings,
  fetch: (request: HttpRequest) => Promise<HttpReply>,
  name = 'some.unclaimed.release.mkv'
): Promise<{ run: IntakeRun; item: IntakeItem; path: string }> {
  const path = join(watch, name)
  await writeFile(path, 'not really a film')
  const run = new IntakeRun({
    settings: appSettings,
    host: localHost(),
    ffprobePath: 'ffprobe-that-is-never-run',
    fetch,
    convert: () => undefined,
    onItems: () => undefined,
    onHandled: () => undefined
  })
  await run.round()
  const item = run.items()[0]
  expect(item, 'the arrival should be listed').toBeDefined()
  expect(item!.stage).toBe('waiting')
  return { run, item: item!, path }
}

const nothingAnswers = async (): Promise<HttpReply> => ({ status: 404, text: '{}' })

/** A Radarr queue that has this exact path, and knows what it is. */
function radarrClaims(outputPath: string) {
  return async (request: HttpRequest): Promise<HttpReply> => {
    if (!request.url.includes('/api/v3/queue')) return { status: 404, text: '{}' }
    return {
      status: 200,
      text: JSON.stringify({
        records: [
          {
            title: 'the arrival',
            outputPath,
            status: 'completed',
            trackedDownloadState: 'importPending',
            movie: { id: 7, title: 'Heat', year: 1995, tmdbId: 949, releaseDate: '1995-12-15' }
          }
        ]
      })
    }
  }
}

describe('asking the services about one arrival', () => {
  /*
   * The whole point of the button: the first round asked and got nothing,
   * because the file landed before Radarr had finished importing it. A minute
   * later the queue has the answer, and asking again is what finds it.
   */
  it('takes what a queue says about this exact path as fact', async () => {
    let imported = false
    const claiming = radarrClaims(join(watch, 'heat.1995.mkv'))
    const fetch = async (request: HttpRequest): Promise<HttpReply> =>
      imported ? claiming(request) : nothingAnswers()

    const { run, item } = await waiting(settings(), fetch, 'heat.1995.mkv')
    expect(item.match, 'the first round should have found nothing').toBeUndefined()

    imported = true
    await run.askServices(item.id)

    const after = run.items()[0]!
    expect(after.match?.title).toBe('Heat')
    expect(after.log.at(-1)?.text).toContain('Radarr says this is Heat')
    expect(isIdentified(after)).toBe(true)
  })

  it('says so when neither service is set up, rather than failing quietly', async () => {
    const { run, item } = await waiting(
      settings({ radarrUrl: '', radarrApiKey: '', sonarrUrl: '', sonarrApiKey: '' }),
      nothingAnswers
    )
    await run.askServices(item.id)

    const after = run.items()[0]!
    expect(after.match).toBeUndefined()
    expect(after.log.at(-1)?.text).toContain('Neither Radarr nor Sonarr is set up')
  })

  /*
   * Radarr and Sonarr answer by path or not at all, so a lookup that cannot
   * be made at all is its own outcome, and saying which service said what is
   * the difference between "it is not there" and "it is down".
   */
  it('says what went wrong when the service could not be searched', async () => {
    const { run, item } = await waiting(settings(), nothingAnswers)
    await run.askServices(item.id)

    const after = run.items()[0]!
    expect(after.match).toBeUndefined()
    const said = after.log.at(-1)!.text
    expect(said).toContain('Nothing claims this file')
    expect(said).toContain('Radarr')
    expect(said).toContain('Identify')
  })

  /*
   * "Found nothing" is not "went wrong", and the note has to carry which of
   * the two it was: one is a file nobody can name, the other is a service to
   * go and fix.
   */
  it('says nothing matched, and where to go next', async () => {
    const empty = async (request: HttpRequest): Promise<HttpReply> => {
      if (request.url.includes('/api/v3/queue')) return { status: 200, text: '{"records":[]}' }
      return { status: 200, text: '{"results":[]}' }
    }
    const { run, item } = await waiting(lookedUpByName(), empty)
    await run.askServices(item.id)

    const after = run.items()[0]!
    expect(after.match).toBeUndefined()
    const said = after.log.at(-1)!.text
    expect(said).toContain('no search found it')
    expect(said).toContain('found nothing')
    expect(said).toContain('Identify')
  })

  /*
   * The line this whole thing turns on. A provider that returns a film for a
   * search term has matched a string, not a file — and a name close enough to
   * search by is not a name close enough to rename by. The closest few are
   * worth saying, because somebody can recognise one; none of them is taken.
   */
  it('does not take a name-only match as an answer', async () => {
    const searched = async (request: HttpRequest): Promise<HttpReply> => {
      if (request.url.includes('/api/v3/queue')) return { status: 200, text: '{"records":[]}' }
      return {
        status: 200,
        text: JSON.stringify({
          results: [
            { id: 11, title: 'Some Unclaimed Release', release_date: '2011-04-01', overview: '' },
            { id: 12, title: 'Some Other Film', release_date: '2013-04-01', overview: '' }
          ]
        })
      }
    }
    const { run, item } = await waiting(lookedUpByName(), searched)
    await run.askServices(item.id)

    const after = run.items()[0]!
    expect(after.match, 'a name match must not be taken as the answer').toBeUndefined()
    expect(isIdentified(after)).toBe(false)
    const said = after.log.at(-1)!.text
    expect(said).toContain('Nothing claims this file')
    expect(said).toContain('Some Unclaimed Release')
    expect(said).toContain('Identify')
  })

  it('does nothing at all for an id that is not in the list', async () => {
    const { run } = await waiting(settings(), nothingAnswers)
    const before = run.items()[0]!.log.length
    await run.askServices('not-an-id')
    expect(run.items()[0]!.log).toHaveLength(before)
  })
})

describe('whether anything has said what a file is', () => {
  const base: IntakeItem = {
    id: 'x',
    sourcePath: '/downloads/a.mkv',
    fileName: 'a.mkv',
    watchRoot: '/downloads',
    seenAt: 0,
    stage: 'held',
    since: 0,
    note: '',
    log: []
  }

  it('is no, for a file nothing has matched', () => {
    expect(isIdentified(base)).toBe(false)
  })

  it('is yes, for a film somebody typed a title for', () => {
    expect(isIdentified({ ...base, edit: { tags: { title: 'Heat' } } })).toBe(true)
  })

  it('is yes, for an episode named by its series', () => {
    expect(isIdentified({ ...base, edit: { tags: { show: 'Barry', season_number: '1' } } })).toBe(true)
  })

  /* An edit that only set a genre has said nothing about which film it is. */
  it('is no, for an edit that named nothing', () => {
    expect(isIdentified({ ...base, edit: { tags: { genre: 'Crime', title: '' } } })).toBe(false)
  })
})
