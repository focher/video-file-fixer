/**
 * What an arrival is held with when nothing could say what it is.
 *
 * The hold used to be one fixed sentence naming Radarr and Sonarr, written
 * whether either had been asked and whether the answer was "no such film",
 * "API key rejected" or "no address". These check the note is made of what
 * the services actually said, and names no service that was not asked.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localHost } from './node-host.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { IntakeRun } from '@shared/intake/run.js'
import type { IntakeItem } from '@shared/intake/types.js'
import type { AppSettings } from '@shared/types.js'
import type { HttpReply, HttpRequest } from '@shared/providers/http.js'

let dir: string
let watch: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-refusals-'))
  watch = join(dir, 'downloads')
  await mkdir(watch, { recursive: true })
})

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

function settings(patch: Partial<AppSettings>): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    intakeEnabled: true,
    intakeWatchFolders: [watch],
    intakeMoviesRoot: join(dir, 'Movies'),
    intakeSeriesRoot: join(dir, 'TV Shows'),
    intakeQuietSeconds: 0,
    intakeTakeUnclaimed: true,
    radarrUrl: '',
    radarrApiKey: '',
    sonarrUrl: '',
    sonarrApiKey: '',
    tmdbCredential: '',
    metadataProviders: [],
    ...patch
  }
}

/** One arrival, taken through to wherever it comes to rest. */
async function runToHold(
  appSettings: AppSettings,
  fetch: (request: HttpRequest) => Promise<HttpReply>
): Promise<IntakeItem> {
  await writeFile(join(watch, 'some.unclaimed.release.mkv'), 'not really a film')
  const run = new IntakeRun({
    settings: appSettings,
    host: localHost(),
    ffprobePath: 'ffprobe-that-is-never-run',
    fetch,
    convert: () => undefined,
    onItems: () => undefined,
    onHandled: () => undefined
  })
  for (let round = 0; round < 4; round++) {
    await run.round()
    if (run.items()[0]?.stage === 'held') break
  }
  const item = run.items()[0]
  expect(item?.stage, 'the arrival should have been held').toBe('held')
  return item!
}

describe('what a held arrival says the services answered', () => {
  it('names only the services it could not get an answer from', async () => {
    // Sonarr answers 401; Radarr has no address; TMDB is not configured.
    const item = await runToHold(
      settings({ sonarrUrl: 'http://sonarr.test', sonarrApiKey: 'bad', metadataProviders: ['radarr', 'sonarr'] }),
      async () => ({ status: 401, text: '{}' })
    )
    const said = item.heldFor!.join(' ')
    expect(said).toContain('Sonarr rejected the API key')
    expect(said).toContain('No Radarr address')
    expect(said).not.toContain('Radarr and Sonarr have no download at this path')
  })

  it('never claims a service was consulted when it was not', async () => {
    // Only Radarr is switched on, and it answered "no film of that name".
    const item = await runToHold(
      settings({ radarrUrl: 'http://radarr.test', radarrApiKey: 'key', metadataProviders: ['radarr'] }),
      async (request) =>
        request.url.includes('/api/v3/queue')
          ? { status: 200, text: '{"records":[]}' }
          : { status: 200, text: '[]' }
    )
    expect(item.heldFor!.join(' ')).not.toContain('Sonarr')
  })

  it('says so plainly when every service is simply unaware of the file', async () => {
    const item = await runToHold(
      settings({ tmdbCredential: 'tmdb-key', metadataProviders: ['tmdb'] }),
      async () => ({ status: 200, text: '{"results":[]}' })
    )
    expect(item.note).toContain('Nothing could say what this file is')
    expect(item.heldFor!.join(' ')).toContain('found nothing')
  })

  it('keeps a rejected key when a later service returned names but no path match', async () => {
    const item = await runToHold(
      settings({
        radarrUrl: 'http://radarr.test',
        radarrApiKey: 'bad',
        tmdbCredential: 'tmdb-key',
        metadataProviders: ['radarr', 'tmdb']
      }),
      async (request) =>
        request.url.includes('radarr.test')
          ? { status: 401, text: '{}' }
          : {
              status: 200,
              text: JSON.stringify({
                results: [{ id: 11, title: 'Some Unclaimed Release', release_date: '2011-04-01', overview: '' }]
              })
            }
    )
    const said = item.heldFor!.join(' ')
    expect(said).toContain('Radarr rejected the API key')
    expect(said).toContain('found no match for this path')
    expect(said).not.toContain('found nothing')
  })
})
