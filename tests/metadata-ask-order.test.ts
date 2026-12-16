/**
 * Who is asked, for a file whose name has been read as a film or an episode.
 *
 * The reading is a guess from the file name. Radarr and Sonarr identify a file
 * by where it is, not by that guess, so both are asked whichever way it went.
 */

import { describe, expect, it } from 'vitest'
import { askOrder } from '@shared/metadata/providers/index.js'
import { metadataSession, type MetadataNet } from '@shared/metadata/service.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { isProblem, type HttpReply, type HttpRequest } from '@shared/metadata/providers/types.js'
import type { AppSettings } from '@shared/types.js'

describe('askOrder', () => {
  it('asks Sonarr about a file the name reads as a film', () => {
    const ids = askOrder('movie', ['radarr', 'sonarr', 'tmdb']).map((p) => p.id)
    expect(ids).toEqual(['radarr', 'sonarr', 'tmdb'])
  })

  it('asks Radarr about a file the name reads as an episode', () => {
    const ids = askOrder('tv', ['radarr', 'sonarr', 'tmdb']).map((p) => p.id)
    expect(ids).toEqual(['sonarr', 'radarr', 'tmdb'])
  })

  it('leaves out a service that is switched off', () => {
    expect(askOrder('movie', ['radarr', 'tmdb']).map((p) => p.id)).toEqual(['radarr', 'tmdb'])
  })

  it('asks the database once, for the kind that was guessed', () => {
    expect(askOrder('tv', ['tmdb']).filter((p) => p.id === 'tmdb')).toHaveLength(1)
  })
})

const CONTESTED = '/Volumes/MEDIA/seedbox/Some.Release.1080p-GROUP/some.release.mkv'

const SETTINGS: AppSettings = {
  ...DEFAULT_SETTINGS,
  metadataProviders: ['radarr', 'sonarr'],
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
