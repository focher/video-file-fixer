/**
 * Asking the metadata services, in the order the user set.
 *
 * The providers are tested against saved replies elsewhere. What is here is
 * the part that asks, and the three things that go wrong if it does so badly:
 *
 * - ignoring the saved order, so a service the user put first is not asked
 *   first;
 * - stopping at the first service, so a film Radarr never imported is reported
 *   as unknown although themoviedb.org has it;
 * - asking per file, so a library listing is fetched eighty times.
 *
 * The transport is a table of saved replies that counts what it was asked, so
 * all three are observable rather than inferred.
 */

import { describe, expect, it } from 'vitest'
import { askable, anythingAskable, metadataSession, type MetadataNet } from '@shared/metadata/service.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { isProblem, type HttpReply, type HttpRequest } from '@shared/metadata/providers/types.js'
import type { AppSettings } from '@shared/types.js'

const FILM = '/Volumes/media/Films/Solaris (1972)/Solaris (1972).mkv'
const EPISODE = '/Volumes/media/TV/Dark/Season 01/Dark - S01E03.mkv'

const EVERYTHING: AppSettings = {
  ...DEFAULT_SETTINGS,
  namingOrder: ['radarr', 'sonarr', 'tmdb'],
  tmdbCredential: 'a-tmdb-key',
  radarrUrl: 'http://nas:7878',
  radarrApiKey: 'a-radarr-key',
  sonarrUrl: 'http://nas:8989',
  sonarrApiKey: 'a-sonarr-key'
}

/** Radarr's reply: the whole library, with the film's own file in it. */
const RADARR = [
  { id: 4, title: 'Stalker', year: 1979, movieFile: { path: '/movies/Stalker (1979)/Stalker (1979).mkv' } },
  {
    id: 11,
    title: 'Solaris',
    year: 1972,
    tmdbId: 593,
    movieFile: { path: '/movies/Solaris (1972)/Solaris (1972).mkv' }
  }
]

const SONARR_SERIES = [{ id: 7, title: 'Dark', year: 2017, tvdbId: 326_852, path: '/tv/Dark' }]

const SONARR_EPISODES = [
  {
    seasonNumber: 1,
    episodeNumber: 3,
    title: 'Past and Present',
    airDate: '2017-12-01',
    episodeFile: { path: '/tv/Dark/Season 01/Dark - S01E03.mkv' }
  }
]

const TMDB_SEARCH = {
  results: [{ id: 593, title: 'Solaris', release_date: '1972-03-20', overview: 'A psychologist is sent up.' }]
}

function transport(table: Record<string, unknown>): MetadataNet & { asked: string[]; posted: unknown[] } {
  const asked: string[] = []
  const posted: unknown[] = []
  return {
    asked,
    posted,
    fetch: async (request: HttpRequest): Promise<HttpReply> => {
      asked.push(request.url)
      if (request.body !== undefined) posted.push(JSON.parse(request.body) as unknown)
      const key = Object.keys(table).find((candidate) => request.url.includes(candidate))
      if (key === undefined) return { status: 404, text: 'no such saved reply' }
      return { status: 200, text: JSON.stringify(table[key]) }
    }
  }
}

describe('which services are worth asking', () => {
  it('leaves out one that is switched on but has nothing to reach it with', () => {
    // A Radarr whose address was cleared would otherwise be asked, and refuse,
    // once per file, for nothing.
    expect(askable({ ...EVERYTHING, radarrUrl: '' })).toEqual(['sonarr', 'tmdb'])
    expect(askable({ ...EVERYTHING, radarrApiKey: '' })).toEqual(['sonarr', 'tmdb'])
  })

  it('leaves out one that is set up but switched off', () => {
    expect(askable({ ...EVERYTHING, namingOrder: ['tmdb'] })).toEqual(['tmdb'])
  })

  it('says when there is nothing at all', () => {
    const nothing = { ...DEFAULT_SETTINGS, namingOrder: [], tmdbCredential: '' }
    expect(anythingAskable(nothing, 'movie')).toBe(false)
    expect(anythingAskable(EVERYTHING, 'movie')).toBe(true)
    // Radarr and Sonarr identify a file by where it is, not by what its name
    // looks like, so either is worth asking whichever way the name reads.
    expect(anythingAskable({ ...EVERYTHING, namingOrder: ['radarr'] }, 'tv')).toBe(true)
    expect(anythingAskable({ ...EVERYTHING, namingOrder: ['sonarr'] }, 'movie')).toBe(true)
    // A service that is not set up still does not count.
    expect(anythingAskable({ ...EVERYTHING, namingOrder: ['sonarr'], sonarrApiKey: '' }, 'movie')).toBe(false)
  })
})

describe('the order services are asked in', () => {
  it('asks the services in the order that was set, and stops at the first that answers', async () => {
    const net = transport({ '/api/v3/movie': RADARR, 'themoviedb.org': TMDB_SEARCH })
    const session = metadataSession(net, EVERYTHING)

    const answer = await session.lookUp({ kind: 'movie', filePath: FILM, title: 'Solaris', year: '1972' })
    if (isProblem(answer)) throw new Error(answer.problem)

    expect(answer.provider.id).toBe('radarr')
    expect(answer.matches[0].pathMatch).toBe(true)
    expect(answer.matches[0].tmdbId).toBe(593)
    // And themoviedb.org was never troubled with a guess at the title.
    expect(net.asked.some((url) => url.includes('themoviedb'))).toBe(false)
  })

  /*
   * The case the whole of `activity.ts` exists for. A download has just
   * landed in a watch folder: Radarr has not imported it, so its library
   * honestly says no — and its queue is fetching that exact release and knows
   * precisely which film it is. For as long as the library's "no" ended the
   * conversation, the one moment this app most needed an answer was the one
   * moment nothing would give it one.
   */
  it('asks the download queue when the library has not imported the file yet', async () => {
    const arrival = '/Volumes/MEDIA/seedbox/Solaris.1972.1080p.BluRay-GROUP/solaris.mkv'
    const net = transport({
      '/api/v3/movie': [],
      '/api/v3/queue': {
        records: [
          {
            title: 'Solaris.1972.1080p.BluRay-GROUP',
            outputPath: '/data/downloads/Solaris.1972.1080p.BluRay-GROUP',
            status: 'completed',
            trackedDownloadState: 'importPending',
            movie: { id: 11, title: 'Solaris', year: 1972, tmdbId: 593 }
          }
        ]
      },
      'themoviedb.org': TMDB_SEARCH
    })
    const session = metadataSession(net, EVERYTHING)

    const answer = await session.lookUp({ kind: 'movie', filePath: arrival, title: 'Solaris' })
    if (isProblem(answer)) throw new Error(answer.problem)

    expect(answer.provider.id).toBe('radarr')
    expect(answer.matches[0].pathMatch, 'the service fetched it; that is not a guess').toBe(true)
    expect(answer.matches[0].note).toContain('finished downloading')
    // And the history was never needed, because the queue answered.
    expect(net.asked.some((url) => url.includes('/api/v3/history'))).toBe(false)
    expect(net.asked.some((url) => url.includes('themoviedb'))).toBe(false)
  })

  it('asks the history when the download has already left the queue', async () => {
    const arrival = '/Volumes/MEDIA/seedbox/Solaris.1972.1080p.BluRay-GROUP/solaris.mkv'
    const net = transport({
      '/api/v3/movie': [],
      '/api/v3/queue': { records: [] },
      '/api/v3/history': {
        records: [
          {
            eventType: 'downloadFolderImported',
            sourceTitle: 'Solaris.1972.1080p.BluRay-GROUP',
            movie: { id: 11, title: 'Solaris', year: 1972, tmdbId: 593 }
          }
        ]
      },
      'themoviedb.org': TMDB_SEARCH
    })
    const session = metadataSession(net, EVERYTHING)

    const answer = await session.lookUp({ kind: 'movie', filePath: arrival, title: 'Solaris' })
    if (isProblem(answer)) throw new Error(answer.problem)

    expect(answer.provider.id).toBe('radarr')
    expect(answer.matches[0].title).toBe('Solaris')
    expect(net.asked.some((url) => url.includes('themoviedb'))).toBe(false)
  })

  it('falls through to the database for a file the library manager never imported', async () => {
    const net = transport({ '/api/v3/movie': [], 'themoviedb.org': TMDB_SEARCH })
    const session = metadataSession(net, EVERYTHING)

    const answer = await session.lookUp({ kind: 'movie', filePath: '/elsewhere/Solaris.mkv', title: 'Solaris' })
    if (isProblem(answer)) throw new Error(answer.problem)

    // "Radarr has not heard of this" is an ordinary answer, not a failure.
    expect(answer.provider.id).toBe('tmdb')
    expect(answer.matches[0].title).toBe('Solaris')
    expect(answer.matches[0].pathMatch).toBe(false)
  })

  it('reports what every service said, not just the last one', async () => {
    const net = transport({ '/api/v3/movie': [], 'themoviedb.org': { results: [] } })
    const session = metadataSession(net, EVERYTHING)

    const answer = await session.lookUp({ kind: 'movie', filePath: '/elsewhere/Zzz.mkv', title: 'Zzz' })
    if (!isProblem(answer)) throw new Error('expected a problem')

    /*
     * "Radarr has no film at that path" alone reads as a failure of Radarr.
     * Followed by "themoviedb.org found nothing" it is the whole story,
     * and the second half is the one that says the guessed title was wrong.
     */
    expect(answer.problem).toContain('Radarr')
    expect(answer.problem).toContain('themoviedb.org')
  })

  it('says plainly when nothing is set up rather than reporting a failure', async () => {
    const net = transport({})
    const bare = { ...DEFAULT_SETTINGS, namingOrder: [], tmdbCredential: '' }
    const answer = await metadataSession(net, bare).lookUp({ kind: 'movie', title: 'Solaris' })

    expect(isProblem(answer) && answer.needsLogin).toBe(true)
    expect(net.asked).toEqual([])
  })

  it('does not ask Sonarr about a film or Radarr about an episode', async () => {
    const net = transport({ '/api/v3/series': SONARR_SERIES, 'themoviedb.org': { results: [] } })
    await metadataSession(net, EVERYTHING).lookUp({ kind: 'tv', filePath: EPISODE, title: 'Dark', season: 1, episode: 3 })
    expect(net.asked.some((url) => url.includes('/api/v3/movie'))).toBe(false)
  })
})

describe('asking once for eighty files', () => {
  it('fetches a library listing once and answers from it after that', async () => {
    const net = transport({ '/api/v3/movie': RADARR, 'themoviedb.org': TMDB_SEARCH })
    const session = metadataSession(net, EVERYTHING)

    /*
     * Radarr's only way to match a path is to return every film it has. Eighty
     * files asked one at a time would be eighty copies of a reply that is a
     * few megabytes for a large library.
     */
    for (let time = 0; time < 5; time += 1) {
      await session.lookUp({ kind: 'movie', filePath: FILM, title: 'Solaris' })
    }
    expect(net.asked.filter((url) => url.includes('/api/v3/movie'))).toHaveLength(1)
  })

  it('asks again once the session is told to forget', async () => {
    const net = transport({ '/api/v3/movie': RADARR })
    const session = metadataSession(net, EVERYTHING)

    await session.lookUp({ kind: 'movie', filePath: FILM })
    session.forget()
    await session.lookUp({ kind: 'movie', filePath: FILM })
    expect(net.asked).toHaveLength(2)
  })
})

describe('filling in what the search did not say', () => {
  it('finds the episode by the file Sonarr imported, not by the numbers in its name', async () => {
    const net = transport({ '/api/v3/series': SONARR_SERIES, '/api/v3/episode': SONARR_EPISODES })
    const session = metadataSession(net, EVERYTHING)

    const answer = await session.lookUp({ kind: 'tv', filePath: EPISODE, title: 'Dark', season: 1, episode: 9 })
    if (isProblem(answer)) throw new Error(answer.problem)

    // Asked about episode 9, because something read the name that way.
    const full = await session.fillIn({ ...answer.matches[0], season: 1, episode: 9, filePath: EPISODE })
    if (isProblem(full)) throw new Error(full.problem)

    // Answered with episode 3, because that is the file Sonarr put there.
    expect(full.episode).toBe(3)
    expect(full.episodeTitle).toBe('Past and Present')
    expect(full.pathMatch).toBe(true)
  })

  /*
   * Radarr is the right answer to *which* film this is and it is never going
   * to be the answer to who is in it. Nobody wants a file identified with
   * certainty and then tagged with half of what Subler would have written, so
   * the credits are fetched from the database under the id Radarr carried —
   * which is not a second guess at the film, it is asking the database to
   * describe the film that has already been decided.
   */
  it('fills in the credits from the database for a match the library made', async () => {
    const net = transport({
      '/api/v3/movie': RADARR,
      'themoviedb.org/3/movie/593': {
        id: 593,
        title: 'Solaris — the database’s own title',
        credits: { cast: [{ name: 'Donatas Banionis' }], crew: [{ name: 'Andrei Tarkovsky', job: 'Director' }] }
      }
    })
    const session = metadataSession(net, EVERYTHING)

    const answer = await session.lookUp({ kind: 'movie', filePath: FILM })
    if (isProblem(answer)) throw new Error(answer.problem)
    const full = await session.fillIn(answer.matches[0])
    if (isProblem(full)) throw new Error(full.problem)

    expect(full.cast).toEqual(['Donatas Banionis'])
    expect(full.directors).toEqual(['Andrei Tarkovsky'])
    // The service that put the file there still owns the answer.
    expect(full.provider).toBe('radarr')
    expect(full.title).toBe('Solaris')
    expect(full.pathMatch).toBe(true)
  })

  /*
   * The credits are the only thing the database is being asked for, and
   * everything else it volunteers is somebody else's answer arriving under
   * the first service's name. The summaries are the ones that matter: they
   * are what `synopsis`, `description` and `sdes` are written from, so a
   * clobbered one is read by anybody who opens the file.
   *
   * An episode makes the point sharply. The database is addressed by the
   * season and episode numbers of the match in hand, and two services do not
   * always count a show the same way — so what comes back can be a real
   * episode of the right series and the wrong instalment. Taking its summary
   * would tag the file with a different episode's plot and still call the
   * answer TheTVDB's.
   */
  it('keeps the summaries of the service that identified it when the database fills in the cast', async () => {
    const net = transport({
      '/v4/series/371980/extended': {
        data: {
          id: 371_980,
          name: 'Severance',
          overview: 'TheTVDB on the series.',
          remoteIds: [{ id: '95396', type: 2, sourceName: 'TheMovieDB.com' }]
        }
      },
      'episodes/default': {
        data: {
          episodes: [
            {
              name: 'Hello, Ms. Cobel',
              overview: 'TheTVDB on the episode.',
              aired: '2025-02-13',
              seasonNumber: 2,
              number: 6
            }
          ]
        }
      },
      'tv/95396?': { id: 95_396, name: 'Severance', overview: 'TMDB on the series.' },
      'season/2/episode/6': {
        name: 'Attila',
        overview: 'TMDB on the episode.',
        air_date: '2025-02-14',
        credits: { cast: [{ name: 'Adam Scott' }] }
      }
    })
    const session = metadataSession(net, {
      ...EVERYTHING,
      namingOrder: ['tvdb', 'tmdb'],
      tvdbApiKey: 'a-tvdb-key'
    })

    const full = await session.fillIn({
      provider: 'tvdb',
      id: '371980',
      kind: 'tv',
      title: 'Severance',
      season: 2,
      episode: 6,
      pathMatch: false
    })
    if (isProblem(full)) throw new Error(full.problem)

    // The database was asked, and answered: this is the one thing it was for.
    expect(full.cast).toEqual(['Adam Scott'])
    expect(full.provider).toBe('tvdb')
    // And neither summary is the database's, although both of its were sent.
    expect(full.overview).toBe('TheTVDB on the episode.')
    expect(full.seriesOverview).toBe('TheTVDB on the series.')
    // Nor the episode's own title and date, which came out of the same call
    // and are addressed by the same numbers. The title is the one that ends
    // up in the file name.
    expect(full.episodeTitle).toBe('Hello, Ms. Cobel')
    expect(full.date).toBe('2025-02-13')
  })

  /*
   * The same hazard arriving through the empty door.
   *
   * A gap is the one case the `??` above would have let the database fill,
   * and for an episode that is no safer than an overwrite: the numbers it is
   * asked with are still this match's, so what comes back is still possibly
   * the wrong instalment's, and it would still be tagged into the file under
   * the identifying service's name.
   *
   * All three of the episode endpoint's answers, because all three are
   * addressed the same way. The title is the one that does the most damage:
   * it becomes `tags.title` and fills `{title}` in the episode naming
   * pattern, so a wrong one is written into the file and into the file's own
   * name.
   *
   * The series' summary is a different question and keeps its fallback.
   * There is no numbering in it to disagree about — it describes the show —
   * so the database under the id the first service carried is describing the
   * same thing.
   */
  it('leaves an episode’s own title, date and synopsis empty rather than taking the database’s', async () => {
    const net = transport({
      '/v4/series/371980/extended': {
        // No `overview`: TheTVDB has nothing to say about the series either.
        data: { id: 371_980, name: 'Severance', remoteIds: [{ id: '95396', type: 2, sourceName: 'TheMovieDB.com' }] }
      },
      // The episode is known by its numbers and by nothing else at all.
      'episodes/default': { data: { episodes: [{ seasonNumber: 2, number: 6 }] } },
      'tv/95396?': { id: 95_396, name: 'Severance', overview: 'TMDB on the series.' },
      'season/2/episode/6': {
        name: 'Attila',
        overview: 'TMDB on some episode or other.',
        air_date: '2025-02-14',
        credits: { cast: [{ name: 'Adam Scott' }] }
      }
    })
    const session = metadataSession(net, { ...EVERYTHING, namingOrder: ['tvdb', 'tmdb'], tvdbApiKey: 'a-tvdb-key' })

    const full = await session.fillIn({
      provider: 'tvdb',
      id: '371980',
      kind: 'tv',
      title: 'Severance',
      season: 2,
      episode: 6,
      pathMatch: false
    })
    if (isProblem(full)) throw new Error(full.problem)

    // The call happened — this is not a test of a lookup that never ran,
    // and the database did send all three of the answers below.
    expect(full.cast).toEqual(['Adam Scott'])
    expect(full.overview).toBeUndefined()
    expect(full.episodeTitle).toBeUndefined()
    expect(full.date).toBeUndefined()
    // The series' summary is not, because the series is not numbered.
    expect(full.seriesOverview).toBe('TMDB on the series.')
  })

  /*
   * And the other half of the same rule. TheTVDB answers about television
   * only, so the film shape of this is a library manager's match — which is
   * what `withCredits` was written for in the first place. There are no
   * numbers in a film for two services to count differently: asked under the
   * id Radarr carried, the database is describing the same film, so a
   * missing synopsis is one it can fill.
   */
  it('lets the database fill in a film’s missing synopsis, where there is nothing to miscount', async () => {
    const net = transport({
      '/api/v3/movie': RADARR,
      'themoviedb.org/3/movie/593': {
        id: 593,
        title: 'Solaris',
        overview: 'TMDB on the film.',
        release_date: '1972-03-20',
        credits: { cast: [{ name: 'Donatas Banionis' }] }
      }
    })
    const session = metadataSession(net, EVERYTHING)

    const answer = await session.lookUp({ kind: 'movie', filePath: FILM })
    if (isProblem(answer)) throw new Error(answer.problem)
    const full = await session.fillIn(answer.matches[0])
    if (isProblem(full)) throw new Error(full.problem)

    expect(full.provider).toBe('radarr')
    expect(full.overview).toBe('TMDB on the film.')
    // And its release date, for the same reason: a film has no instalment
    // number for the two services to count differently.
    expect(full.date).toBe('1972-03-20')
  })

  it('asks nobody else when there is no database set up to ask', async () => {
    const net = transport({ '/api/v3/movie': RADARR })
    const session = metadataSession(net, { ...EVERYTHING, tmdbCredential: '' })

    const answer = await session.lookUp({ kind: 'movie', filePath: FILM })
    if (isProblem(answer)) throw new Error(answer.problem)

    const full = await session.fillIn(answer.matches[0])
    expect(isProblem(full)).toBe(false)
    expect(net.asked).toHaveLength(1)
  })
})

/* ------------------------------------------------------------------ *
 * Telling the library manager the file has been replaced
 * ------------------------------------------------------------------ */

describe('telling the library a file has been replaced', () => {
  /** What Radarr answers a command with. */
  const ACCEPTED = { id: 901, name: 'RescanMovie', status: 'queued' }

  it('names the film by the path the service still knows, and asks for a rescan', async () => {
    const net = transport({ '/api/v3/movie': RADARR, '/api/v3/command': ACCEPTED })
    const session = metadataSession(net, EVERYTHING)

    /*
     * The source path, not the repaired one. Radarr's record still points at
     * the `.mkv` that has just been replaced, so that is the only path it can
     * be found by; after the rescan it will know about the `.mp4`.
     */
    const told = await session.tellTheLibrary('movie', FILM)
    if (told === undefined || isProblem(told)) throw new Error('expected an announcement')

    expect(told).toEqual({ service: 'radarr', name: 'Radarr', title: 'Solaris' })
    expect(net.posted).toEqual([{ name: 'RescanMovie', movieId: 11 }])
  })

  it('asks Sonarr about an episode, by the series the file is under', async () => {
    const net = transport({ '/api/v3/series': SONARR_SERIES, '/api/v3/command': { id: 902, status: 'queued' } })
    const told = await metadataSession(net, EVERYTHING).tellTheLibrary('tv', EPISODE)
    if (told === undefined || isProblem(told)) throw new Error('expected an announcement')

    expect(told.service).toBe('sonarr')
    expect(net.posted).toEqual([{ name: 'RescanSeries', seriesId: 7 }])
  })

  it('says nothing, and writes nothing, for a file no manager has heard of', async () => {
    const net = transport({ '/api/v3/movie': RADARR })
    const told = await metadataSession(net, EVERYTHING).tellTheLibrary('movie', '/elsewhere/Solaris.mkv')

    // Not a failure: a file imported by hand is an ordinary thing to have.
    expect(told).toBeUndefined()
    expect(net.posted).toEqual([])
  })

  it('never acts on a database match, which is a guess at a name', async () => {
    /*
     * A rescan is a write. themoviedb.org can say a film of roughly this name
     * exists; it cannot say which film is on this disk, and its id would mean
     * nothing to Radarr anyway. Three things stop it and any one would do: it
     * cannot match a path, it is never handed a title here to match on
     * instead, and it has no rescan command for the compiler to accept. What
     * is asserted is the outcome — nothing is asked and nothing is written.
     */
    const net = transport({ 'themoviedb.org': TMDB_SEARCH, '/api/v3/command': ACCEPTED })
    const onlyTmdb = { ...EVERYTHING, namingOrder: ['tmdb'] }
    expect(await metadataSession(net, onlyTmdb).tellTheLibrary('movie', FILM)).toBeUndefined()
    expect(net.asked).toEqual([])
  })

  it('reports a refusal rather than swallowing it', async () => {
    // A library quietly left out of date is the thing this exists to prevent,
    // so a command that was not accepted has to be worth saying out loud.
    const net = transport({ '/api/v3/movie': RADARR })
    const told = await metadataSession(net, EVERYTHING).tellTheLibrary('movie', FILM)
    expect(told !== undefined && isProblem(told) && told.problem).toContain('404')
  })

  it('reuses the library listing a lookup already fetched', async () => {
    const net = transport({ '/api/v3/movie': RADARR, '/api/v3/command': ACCEPTED })
    const session = metadataSession(net, EVERYTHING)

    await session.lookUp({ kind: 'movie', filePath: FILM })
    await session.tellTheLibrary('movie', FILM)
    expect(net.asked.filter((url) => url.includes('/api/v3/movie'))).toHaveLength(1)
  })
})

/**
 * A transport that throws.
 *
 * Every refusal in this module is returned, and every caller is written
 * against that. One that is thrown instead goes straight past all of it — and
 * the screen that awaits a lookup without a catch does not show an error, it
 * shows nothing, for ever.
 *
 * This is not hypothetical. `net_fetch` grew a required `following` argument
 * and two of its three callers were not updated, so every lookup rejected
 * before reaching the network: the bulk screen printed the raw exception and
 * the one-file screen sat on "Looking…" until it was closed.
 */
describe('when the transport itself fails', () => {
  const settings: AppSettings = { ...DEFAULT_SETTINGS, tmdbCredential: 'a'.repeat(32), namingOrder: ['tmdb'] }
  const throwing = { fetch: () => Promise.reject(new Error('missing required key following')) }

  it('reports a lookup as a refusal rather than throwing', async () => {
    const answer = await metadataSession(throwing, settings).lookUp({ kind: 'movie', title: 'Dune' })
    expect(isProblem(answer)).toBe(true)
    expect(isProblem(answer) && answer.problem).toContain('could not be reached')
    // The underlying reason survives, which is the half that says what to fix.
    expect(isProblem(answer) && answer.problem).toContain('missing required key following')
  })

  it('names the service that could not be reached', async () => {
    const answer = await metadataSession(throwing, settings).lookUp({ kind: 'movie', title: 'Dune' })
    expect(isProblem(answer) && answer.problem).toContain('themoviedb.org')
  })

  it('reports a details call as a refusal too', async () => {
    const full = await metadataSession(throwing, settings).fillIn({
      provider: 'tmdb',
      id: '438631',
      kind: 'movie',
      title: 'Dune',
      pathMatch: false
    })
    expect(isProblem(full)).toBe(true)
  })
})

/*
 * The report that prompted this: a Russian film in a folder named (1981)
 * that themoviedb.org has under 2012. The year goes into the search as a
 * filter, so the search came back empty and the log said "themoviedb.org
 * found nothing" — which reads as "that film is not in the database" when
 * what happened was that the question had the wrong year in it.
 */
describe('a year the file name got wrong', () => {
  const RUSSIAN = 'Со мною вот что происходит'

  /** TMDB's own behaviour: a year that does not match filters everything out. */
  function narrowing(found: unknown[]): MetadataNet & { asked: string[] } {
    const asked: string[] = []
    return {
      asked,
      fetch: async (request: HttpRequest): Promise<HttpReply> => {
        asked.push(request.url)
        const results = /[?&]year=/.test(request.url) ? [] : found
        return { status: 200, text: JSON.stringify({ results }) }
      }
    }
  }

  const ONLY_TMDB: AppSettings = { ...EVERYTHING, namingOrder: ['tmdb'] }
  const FOUND = [{ id: 42, title: RUSSIAN, release_date: '2012-10-18', overview: 'Thirty-first of December.' }]

  it('asks again without the year when the year found nothing', async () => {
    const net = narrowing(FOUND)
    const session = metadataSession(net, ONLY_TMDB)

    const answer = await session.lookUp({ kind: 'movie', filePath: FILM, title: RUSSIAN, year: '1981' })
    if (isProblem(answer)) throw new Error(answer.problem)

    expect(answer.matches[0].id).toBe('42')
    expect(net.asked).toHaveLength(2)
    expect(net.asked.filter((url) => /[?&]year=/.test(url))).toHaveLength(1)
  })

  it('leaves the narrow search alone when it answered', async () => {
    const net: MetadataNet & { asked: string[] } = {
      asked: [],
      fetch: async (request: HttpRequest): Promise<HttpReply> => {
        net.asked.push(request.url)
        return { status: 200, text: JSON.stringify(TMDB_SEARCH) }
      }
    }
    const session = metadataSession(net, ONLY_TMDB)

    const answer = await session.lookUp({ kind: 'movie', filePath: FILM, title: 'Solaris', year: '1972' })
    if (isProblem(answer)) throw new Error(answer.problem)
    expect(net.asked).toHaveLength(1)
  })

  it('does not ask twice when there was no year to drop', async () => {
    // The second search is the first one over again, and the session serves
    // it from the reply it already has rather than fetching it twice.
    const net = narrowing([])
    const session = metadataSession(net, ONLY_TMDB)

    await session.lookUp({ kind: 'movie', filePath: FILM, title: RUSSIAN })
    expect(net.asked).toHaveLength(1)
  })

  it('still says nothing was found when neither search found anything', async () => {
    const net = narrowing([])
    const session = metadataSession(net, ONLY_TMDB)

    const answer = await session.lookUp({ kind: 'movie', filePath: FILM, title: RUSSIAN, year: '1981' })
    expect(isProblem(answer)).toBe(true)
    if (isProblem(answer)) expect(answer.problem).toContain('found nothing')
  })
})
