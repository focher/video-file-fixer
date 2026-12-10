/**
 * Looking one arrival up, because somebody asked.
 *
 * The automatic pass asks once, at the moment the file settles, and holds
 * anything it cannot be certain of: at four in the morning a guess acted on
 * is a wrong film filed under the right name. A person pressing a button is
 * a different situation. They can see the answer and correct it, and what
 * they want is the best answer there is rather than three to choose between.
 *
 * So the line between knowing and guessing is kept here in the *saying*, not
 * in the doing. A queue that says "I downloaded that file to that path" is
 * reported as fact. A database that matched a release string by name is
 * reported as a name match, with the reason it might be wrong, and these
 * check that the two never read the same.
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
    await run.lookUp(item.id)

    const after = run.items()[0]!
    expect(after.match?.title).toBe('Heat')
    expect(after.log.at(-1)?.text).toContain('Radarr fetched this: Heat (1995)')
    expect(isIdentified(after)).toBe(true)
  })

  it('says so when neither service is set up, rather than failing quietly', async () => {
    const { run, item } = await waiting(
      settings({ radarrUrl: '', radarrApiKey: '', sonarrUrl: '', sonarrApiKey: '' }),
      nothingAnswers
    )
    await run.lookUp(item.id)

    const after = run.items()[0]!
    expect(after.match).toBeUndefined()
    expect(after.log.at(-1)?.text).toContain('Nothing is set up to look this up.')
  })

  /*
   * Radarr and Sonarr answer by path or not at all, so a lookup that cannot
   * be made at all is its own outcome, and saying which service said what is
   * the difference between "it is not there" and "it is down".
   */
  it('says what went wrong when the service could not be searched', async () => {
    const { run, item } = await waiting(settings(), nothingAnswers)
    await run.lookUp(item.id)

    const after = run.items()[0]!
    expect(after.match).toBeUndefined()
    const said = after.log.at(-1)!.text
    expect(said).toContain('Nothing could say what this file is')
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
    await run.lookUp(item.id)

    const after = run.items()[0]!
    expect(after.match).toBeUndefined()
    expect(after.note).toContain('no search found it')
    const said = after.log.at(-1)!.text
    expect(said).toContain('found nothing')
    expect(said).toContain('Identify')
  })

  /*
   * The line this whole thing turns on, and where a button differs from the
   * automatic pass. A provider that returns a film for a search term has
   * matched a string, not a file. The answer is taken — somebody asked for
   * the best one — but the note has to say it was the name that matched and
   * what makes it doubtful, because that is the whole of what the person
   * looking at the row has to go on.
   */
  it('takes the best name match, and says it is only the name that matched', async () => {
    const searched = async (request: HttpRequest): Promise<HttpReply> => {
      if (request.url.includes('/api/v3/queue')) return { status: 200, text: '{"records":[]}' }
      if (request.url.includes('/movie/11'))
        return {
          status: 200,
          text: JSON.stringify({
            id: 11,
            title: 'Some Unclaimed Release',
            release_date: '2011-04-01',
            overview: 'A film nobody downloaded.'
          })
        }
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
    await run.lookUp(item.id)

    const after = run.items()[0]!
    expect(after.match?.title, 'the best match should be applied').toBe('Some Unclaimed Release')
    expect(isIdentified(after)).toBe(true)
    const last = after.log.at(-1)!
    expect(last.level, 'a name match without a year is worth checking').toBe('warn')
    expect(last.text).toContain('matched the name')
    expect(last.text).toContain('worth checking')
    expect(last.text).toContain('no year to confirm')
    expect(last.text).toContain('Some Unclaimed Release (2011)')
  })

  /*
   * The same machinery with the doubt taken out of it: a year in the file
   * name that the one result agrees with. Still a name match, and said as
   * one, but there is nothing here to warn about.
   */
  it('does not warn when the name match has a year to confirm it', async () => {
    const searched = async (request: HttpRequest): Promise<HttpReply> => {
      if (request.url.includes('/api/v3/queue')) return { status: 200, text: '{"records":[]}' }
      if (request.url.includes('/movie/949'))
        return { status: 200, text: JSON.stringify({ id: 949, title: 'Heat', release_date: '1995-12-15' }) }
      return {
        status: 200,
        text: JSON.stringify({ results: [{ id: 949, title: 'Heat', release_date: '1995-12-15', overview: '' }] })
      }
    }
    const { run, item } = await waiting(lookedUpByName(), searched, 'Heat.1995.1080p.mkv')
    await run.lookUp(item.id)

    const after = run.items()[0]!
    expect(after.match?.title).toBe('Heat')
    const last = after.log.at(-1)!
    expect(last.level).toBe('info')
    expect(last.text).toContain('matched the name: Heat (1995)')
    expect(last.text, 'nothing here is doubtful').not.toContain('worth checking')
  })

  it('does nothing at all for an id that is not in the list', async () => {
    const { run } = await waiting(settings(), nothingAnswers)
    const before = run.items()[0]!.log.length
    await run.lookUp('not-an-id')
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
