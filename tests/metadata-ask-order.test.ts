/**
 * Who is asked, for a file whose name has been read as a film or an episode.
 *
 * The reading is a guess from the file name. Radarr and Sonarr identify a file
 * by where it is, not by that guess, so both are asked whichever way it went.
 */

import { describe, expect, it } from 'vitest'
import { askOrder } from '@shared/metadata/providers/index.js'
import { anythingAskable, askable, metadataSession, type MetadataNet } from '@shared/metadata/service.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { isProblem, type HttpReply, type HttpRequest } from '@shared/metadata/providers/types.js'
import type { AppSettings } from '@shared/types.js'

describe('askOrder', () => {
  it('asks in the order that was set, not the order the registry prefers', () => {
    expect(askOrder('movie', ['tmdb', 'radarr', 'sonarr']).map((p) => p.id)).toEqual([
      'tmdb',
      'radarr',
      'sonarr'
    ])
  })

  it('asks the other way round when that is the order that was set', () => {
    expect(askOrder('tv', ['sonarr', 'tmdb']).map((p) => p.id)).toEqual(['sonarr', 'tmdb'])
  })

  it('still asks a service that identifies by path about a file read as the other kind', () => {
    expect(askOrder('movie', ['sonarr', 'tmdb']).map((p) => p.id)).toEqual(['sonarr', 'tmdb'])
  })

  it('asks the database once, and a service that identifies by path whatever the guess', () => {
    expect(askOrder('tv', ['tmdb', 'radarr']).map((p) => p.id)).toEqual(['tmdb', 'radarr'])
  })

  it('skips an id no provider answers to', () => {
    expect(askOrder('movie', ['thetvdb', 'tmdb']).map((p) => p.id)).toEqual(['tmdb'])
  })

  it('asks a service named twice only once', () => {
    expect(askOrder('movie', ['tmdb', 'tmdb']).map((p) => p.id)).toEqual(['tmdb'])
  })

  it('treats an emptied list as a deliberate choice rather than a broken setting', () => {
    expect(askOrder('movie', []).map((p) => p.id)).toEqual([])
    expect(anythingAskable({ ...DEFAULT_SETTINGS, namingOrder: [] }, 'movie')).toBe(false)
  })

  it('leaves out a service that is switched off', () => {
    expect(askOrder('movie', ['radarr', 'tmdb']).map((p) => p.id)).toEqual(['radarr', 'tmdb'])
  })

  it('asks the database once, for the kind that was guessed', () => {
    expect(askOrder('tv', ['tmdb']).filter((p) => p.id === 'tmdb')).toHaveLength(1)
  })
})

describe('askable', () => {
  it('offers the services in the order they were set', () => {
    expect(
      askable({
        ...DEFAULT_SETTINGS,
        namingOrder: ['tmdb', 'radarr'],
        tmdbCredential: 'tmdb-key',
        radarrUrl: 'http://nas:7878',
        radarrApiKey: 'a-radarr-key'
      })
    ).toEqual(['tmdb', 'radarr'])
  })

  it('skips an unknown id and a repeated one', () => {
    expect(
      askable({ ...DEFAULT_SETTINGS, namingOrder: ['thetvdb', 'tmdb', 'tmdb'], tmdbCredential: 'k' })
    ).toEqual(['tmdb'])
  })
})

const CONTESTED = '/Volumes/MEDIA/seedbox/Some.Release.1080p-GROUP/some.release.mkv'

const SETTINGS: AppSettings = {
  ...DEFAULT_SETTINGS,
  namingOrder: ['radarr', 'sonarr'],
  radarrUrl: 'http://nas:7878',
  radarrApiKey: 'a-radarr-key',
  sonarrUrl: 'http://nas:8989',
  sonarrApiKey: 'a-sonarr-key'
}

/** A transport that answers by address, so each service can be given its own reply. */
function net(table: Record<string, unknown>): MetadataNet {
  return {
    fetch: async (request: HttpRequest): Promise<HttpReply> => {
      const key = Object.keys(table).find((candidate) => request.url.includes(candidate))
      if (key === undefined) return { status: 404, text: 'no such saved reply' }
      return { status: 200, text: JSON.stringify(table[key]) }
    }
  }
}

const CLAIM = {
  title: 'Some.Release.1080p-GROUP',
  outputPath: '/data/downloads/Some.Release.1080p-GROUP',
  status: 'completed',
  trackedDownloadState: 'importPending'
}

describe('a file both services claim', () => {
  it('lets the matched entity decide the kind when both services claim the file', async () => {
    const session = metadataSession(
      net({
        'nas:7878/api/v3/movie': [],
        'nas:7878/api/v3/queue': {
          records: [{ ...CLAIM, movie: { id: 11, title: 'Solaris', year: 1972, tmdbId: 593 } }]
        },
        'nas:8989/api/v3/series': [],
        'nas:8989/api/v3/queue': {
          records: [
            {
              ...CLAIM,
              series: { id: 7, title: 'Dark', year: 2017, tvdbId: 326_852 },
              episode: { seasonNumber: 1, episodeNumber: 3, title: 'Past and Present' }
            }
          ]
        }
      }),
      SETTINGS
    )

    const answer = await session.lookUp({ kind: 'movie', filePath: CONTESTED })
    expect(isProblem(answer)).toBe(false)
    if (isProblem(answer)) return
    expect(answer.matches[0].kind).toBe('movie')
    expect(answer.matches[0].pathMatch).toBe(true)
  })

  it('finds the episode when the name was read as a film and only Sonarr has it', async () => {
    const session = metadataSession(
      net({
        'nas:7878/': [],
        'nas:8989/api/v3/series': [],
        'nas:8989/api/v3/queue': {
          records: [
            {
              ...CLAIM,
              series: { id: 7, title: 'Dark', year: 2017, tvdbId: 326_852 },
              episode: { seasonNumber: 1, episodeNumber: 3, title: 'Past and Present' }
            }
          ]
        }
      }),
      SETTINGS
    )
    const answer = await session.lookUp({ kind: 'movie', filePath: CONTESTED })
    if (isProblem(answer)) throw new Error(answer.problem)
    expect(answer.provider.id).toBe('sonarr')
    expect(answer.matches[0].kind).toBe('tv')
  })
})

describe('a file neither service knows', () => {
  it('reports that each found nothing, without blaming either for the other kind', async () => {
    const session = metadataSession(
      net({
        'nas:7878/api/v3/movie': [],
        'nas:7878/api/v3/queue': { records: [] },
        'nas:7878/api/v3/history': { records: [] },
        'nas:8989/api/v3/series': [],
        'nas:8989/api/v3/queue': { records: [] },
        'nas:8989/api/v3/history': { records: [] }
      }),
      SETTINGS
    )
    const answer = await session.lookUp({ kind: 'movie', filePath: CONTESTED })
    if (!isProblem(answer)) throw new Error('expected a problem')
    expect(answer.problem).not.toContain('only knows about')
    // Radarr's own "no film at that path" is its ordinary answer for the kind it knows.
    expect(answer.problem).toContain('Radarr’s library has no film of that name.')
    expect(answer.problem).toContain('Sonarr found nothing.')
  })
})

describe('a service switched on but not finished being set up', () => {
  it('is reported, by name, without any request being sent to it', async () => {
    const requested: string[] = []
    const session = metadataSession(
      {
        fetch: async (request: HttpRequest): Promise<HttpReply> => {
          requested.push(request.url)
          return { status: 200, text: JSON.stringify(request.url.includes('/movie') ? [] : { records: [] }) }
        }
      },
      { ...SETTINGS, radarrUrl: '', radarrApiKey: '' }
    )
    const answer = await session.lookUp({ kind: 'movie', filePath: CONTESTED })
    if (!isProblem(answer)) throw new Error('expected a problem')
    expect(answer.problem).toContain('No Radarr address.')
    expect(answer.problem).toContain('Sonarr found nothing.')
    expect(answer.needsLogin).toBe(false)
    expect(requested.length).toBeGreaterThan(0)
    expect(requested.every((url) => url.includes('nas:8989'))).toBe(true)
  })

  it('still says nothing is set up when no service has what it needs', async () => {
    const session = metadataSession(net({}), { ...SETTINGS, radarrUrl: '', radarrApiKey: '', sonarrUrl: '', sonarrApiKey: '' })
    const answer = await session.lookUp({ kind: 'movie', filePath: CONTESTED })
    if (!isProblem(answer)) throw new Error('expected a problem')
    expect(answer.problem).toBe('Nothing is set up to look this up.')
  })

  it('carries an earlier refusal along with a later service that answered', async () => {
    const session = metadataSession(
      {
        fetch: async (request: HttpRequest): Promise<HttpReply> => {
          if (request.url.includes('nas:7878')) return { status: 401, text: '{}' }
          if (request.url.includes('api.themoviedb.org'))
            return {
              status: 200,
              text: JSON.stringify({ results: [{ id: 1, title: 'Some Release', release_date: '2011-01-01' }] })
            }
          return { status: 200, text: JSON.stringify(request.url.includes('/series') ? [] : { records: [] }) }
        }
      },
      { ...SETTINGS, namingOrder: ['radarr', 'sonarr', 'tmdb'], tmdbCredential: 'tmdb-key' }
    )
    const answer = await session.lookUp({ kind: 'movie', filePath: CONTESTED, title: 'Some Release' })
    if (isProblem(answer)) throw new Error('expected an answer')
    expect(answer.matches.length).toBeGreaterThan(0)
    expect(answer.refusals?.join(' ')).toContain('Radarr rejected the API key')
  })
})
