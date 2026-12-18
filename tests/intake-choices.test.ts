/**
 * Picking the right match by hand, from Arrivals.
 *
 * The automatic pass accepts a path match and nothing else, which is right:
 * at four in the morning a guess acted on is the wrong film filed under the
 * right name. The button a person presses takes the best name match instead
 * and says it is only a name — but "worth checking" is no use to somebody who
 * cannot see what else was on offer.
 *
 * So a lookup that could not be certain keeps the rest of what it found on
 * the row, and picking one of them is a decision: it is said to have been
 * made by hand, and it outranks the guess.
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
import { isEpisodeMatch, tagsFor } from '@shared/metadata/tags.js'

let dir: string
let watch: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-choices-'))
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
    intakeTakeUnclaimed: false,
    metadataProviders: ['tmdb'],
    tmdbCredential: 'tmdb-key',
    ...patch
  }
}

async function waiting(
  appSettings: AppSettings,
  fetch: (request: HttpRequest) => Promise<HttpReply>,
  name: string
): Promise<{ run: IntakeRun; item: IntakeItem }> {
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
  return { run, item: item! }
}

/** A database with three films of roughly the right name, and no path to match. */
function threeFilms(): (request: HttpRequest) => Promise<HttpReply> {
  const details: Record<string, unknown> = {
    '11': { id: 11, title: 'Some Unclaimed Release', release_date: '2011-04-01' },
    '12': { id: 12, title: 'Some Unclaimed Release', release_date: '1979-04-01' },
    '13': { id: 13, title: 'Some Other Film', release_date: '2013-04-01' }
  }
  return async (request: HttpRequest): Promise<HttpReply> => {
    if (request.url.includes('/api/v3/queue')) return { status: 200, text: '{"records":[]}' }
    const one = /\/movie\/(\d+)/.exec(request.url)
    if (one) return { status: 200, text: JSON.stringify(details[one[1]!]) }
    return {
      status: 200,
      text: JSON.stringify({
        results: [
          { id: 11, title: 'Some Unclaimed Release', release_date: '2011-04-01' },
          { id: 12, title: 'Some Unclaimed Release', release_date: '1979-04-01' },
          { id: 13, title: 'Some Other Film', release_date: '2013-04-01' }
        ]
      })
    }
  }
}

describe('choosing between matches by hand', () => {
  it('keeps what else was found when it could not be certain', async () => {
    const { run, item } = await waiting(settings(), threeFilms(), 'some.unclaimed.release.mkv')
    await run.lookUp(item.id)

    const after = run.items()[0]!
    expect(after.match?.title).toBe('Some Unclaimed Release')
    expect(after.choices?.map((one) => one.id)).toEqual(['11', '12', '13'])
  })

  it('takes a different one when somebody picks it, and says a person did', async () => {
    const { run, item } = await waiting(settings(), threeFilms(), 'some.unclaimed.release.mkv')
    await run.lookUp(item.id)
    await run.chooseMatch(item.id, '12')

    const after = run.items()[0]!
    expect(after.match?.id).toBe('12')
    expect(after.match?.year).toBe('1979')
    expect(isIdentified(after)).toBe(true)
    const last = after.log.at(-1)!
    expect(last.level, 'a person looked, so there is nothing left to warn about').toBe('info')
    expect(last.text).toContain('Chosen by hand')
    expect(last.text).toContain('Some Unclaimed Release (1979)')
  })

  it('leaves the other choices on the row, so the pick can be changed again', async () => {
    const { run, item } = await waiting(settings(), threeFilms(), 'some.unclaimed.release.mkv')
    await run.lookUp(item.id)
    await run.chooseMatch(item.id, '12')
    await run.chooseMatch(item.id, '13')

    const after = run.items()[0]!
    expect(after.match?.id).toBe('13')
    expect(after.choices).toHaveLength(3)
  })

  it('ignores an id that was never offered, rather than clearing the match', async () => {
    const { run, item } = await waiting(settings(), threeFilms(), 'some.unclaimed.release.mkv')
    await run.lookUp(item.id)
    await run.chooseMatch(item.id, '999')

    const after = run.items()[0]!
    expect(after.match?.id).toBe('11')
  })

  /*
   * One answer is not a choice. A dropdown holding a single option is a
   * control that does nothing, and on this row it would read as doubt where
   * there is none.
   */
  it('offers nothing to choose when the search found only one thing', async () => {
    const one = async (request: HttpRequest): Promise<HttpReply> => {
      if (request.url.includes('/api/v3/queue')) return { status: 200, text: '{"records":[]}' }
      if (request.url.includes('/movie/949'))
        return { status: 200, text: JSON.stringify({ id: 949, title: 'Heat', release_date: '1995-12-15' }) }
      return { status: 200, text: JSON.stringify({ results: [{ id: 949, title: 'Heat', release_date: '1995-12-15' }] }) }
    }
    const { run, item } = await waiting(settings(), one, 'heat.1995.mkv')
    await run.lookUp(item.id)

    const after = run.items()[0]!
    expect(after.match?.title).toBe('Heat')
    expect(after.choices).toBeUndefined()
  })

  /*
   * A service that fetched this exact file is not guessing, and there is
   * nothing to choose between. Offering a list there would invite somebody to
   * overrule the one answer in the app that is a fact.
   */
  it('offers nothing to choose when the file was matched by its path', async () => {
    const claimed = async (request: HttpRequest): Promise<HttpReply> => {
      if (!request.url.includes('/api/v3/queue')) return { status: 404, text: '{}' }
      return {
        status: 200,
        text: JSON.stringify({
          records: [
            {
              title: 'the arrival',
              outputPath: join(watch, 'heat.1995.mkv'),
              status: 'completed',
              trackedDownloadState: 'importPending',
              movie: { id: 7, title: 'Heat', year: 1995, tmdbId: 949, releaseDate: '1995-12-15' }
            }
          ]
        })
      }
    }
    const { run, item } = await waiting(
      settings({ metadataProviders: ['radarr'], radarrUrl: 'http://radarr.test', radarrApiKey: 'key' }),
      claimed,
      'heat.1995.mkv'
    )
    await run.lookUp(item.id)

    const after = run.items()[0]!
    expect(after.match?.title).toBe('Heat')
    expect(after.choices).toBeUndefined()
  })
})

/*
 * The episode that came back as a film.
 *
 * `12 12 12 S01E07 …` off a seedbox: Sonarr had never imported it, so no
 * service could match it by path, and the only thing left was a database
 * search by name. TMDB answered with the series — and the season and episode
 * asked about were dropped on the way back, so the match read as a film
 * called "12 12 12", the episode was never fetched, and the file could not be
 * named at all.
 */
describe('an episode nothing has imported', () => {
  function seriesSearch(): (request: HttpRequest) => Promise<HttpReply> {
    return async (request: HttpRequest): Promise<HttpReply> => {
      if (request.url.includes('/api/v3/queue')) return { status: 200, text: '{"records":[]}' }
      if (request.url.includes('/tv/1/season/1/episode/7')) {
        return {
          status: 200,
          text: JSON.stringify({ name: "You're One of Us", air_date: '2026-03-15', overview: 'Seven.' })
        }
      }
      if (/\/tv\/1(\?|$)/.test(request.url)) {
        return { status: 200, text: JSON.stringify({ id: 1, name: '12 12 12', first_air_date: '2026-02-01' }) }
      }
      return {
        status: 200,
        text: JSON.stringify({ results: [{ id: 1, name: '12 12 12', first_air_date: '2026-02-01' }] })
      }
    }
  }

  it('is identified as the episode, not as a film named after the series', async () => {
    const { run, item } = await waiting(
      settings(),
      seriesSearch(),
      "12 12 12 S01E07 You're One of Us Maybe You Always Were 2160p ATVP WEB-DL H 265-playWEB.mkv"
    )
    await run.lookUp(item.id)

    const match = run.items()[0]!.match!
    expect(match.kind).toBe('tv')
    expect(match.season).toBe(1)
    expect(match.episode).toBe(7)
    expect(isEpisodeMatch(match)).toBe(true)
    expect(match.episodeTitle).toBe("You're One of Us")
  })

  it('writes show, season and number rather than a film title', () => {
    const tags = tagsFor({
      provider: 'tmdb',
      id: '1',
      kind: 'tv',
      title: '12 12 12',
      season: 1,
      episode: 7,
      episodeTitle: "You're One of Us",
      pathMatch: false
    })
    expect(tags.show).toBe('12 12 12')
    expect(tags.season_number).toBe('1')
    expect(tags.title).toBe("You're One of Us")
  })
})
