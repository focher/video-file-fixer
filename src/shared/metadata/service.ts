/**
 * Asking the metadata services, in the order of how much they know.
 *
 * The providers beside this describe requests and read replies and perform
 * nothing. This is the part that performs them, and the part that decides who
 * is asked: a provider that identifies a file by where it is comes before one
 * that identifies it by what it is called, because Radarr put the file there
 * and themoviedb.org is being handed `the.movie.2019.1080p.x264.mkv` and asked
 * to guess.
 *
 * Asking in that order is not the same as asking only the first one. Radarr
 * does not have every file — something imported by hand, something Radarr was
 * never told about — and "Radarr has not heard of this" is an ordinary answer
 * and not a failure. So each provider in turn is asked until one answers, and
 * only if none of them does is anything reported as a problem, with what each
 * of them said.
 *
 * A session rather than a function because of the one thing a per-file loop
 * gets catastrophically wrong: Radarr's only way to match a path is to return
 * the whole library, and eighty files would be eighty copies of it. Within one
 * session an identical GET is made once. A library does not change while a
 * dialog is open, and if it did, the answer wanted is the one the rest of the
 * run used.
 */

import type { AppSettings } from '../types.js'
import { askOrder, METADATA_PROVIDERS, metadataProviderById, preferred } from './providers/index.js'
import type {
  HttpReply,
  HttpRequest,
  MetadataMatch,
  MetadataProvider,
  MetadataQuery,
  ProviderProblem,
  ServiceCredential
} from './providers/types.js'
import { isProblem } from './providers/types.js'
import { readRescan, rescanRequest, type RescanService } from './rescan.js'

/** The transport, which is a Tauri command on the other side of this. */
export interface MetadataNet {
  fetch: (request: HttpRequest) => Promise<HttpReply>
}

/** Who answered, and what they said. */
export interface Answer {
  provider: MetadataProvider
  matches: MetadataMatch[]
  /**
   * What the services asked before this one refused, one entry each, named.
   * A service that answered does not erase the ones that could not.
   */
  refusals?: string[]
}

/** A refusal that keeps each service's say apart instead of as one sentence. */
export interface Refused extends ProviderProblem {
  refusals: string[]
}

/**
 * Whatever each service needs to be reached.
 *
 * TMDB's key and token are kept in one field and read apart by
 * `readCredential`, which is why this hands the whole string over rather than
 * trying to tell them apart here.
 */
export function credentialFor(provider: MetadataProvider, settings: AppSettings): ServiceCredential {
  switch (provider.id) {
    case 'radarr':
      return { url: settings.radarrUrl.trim() || undefined, apiKey: settings.radarrApiKey.trim() || undefined }
    case 'sonarr':
      return { url: settings.sonarrUrl.trim() || undefined, apiKey: settings.sonarrApiKey.trim() || undefined }
    case 'tmdb':
      return { apiKey: settings.tmdbCredential.trim() || undefined }
    default:
      return {}
  }
}

/**
 * Which services are to be asked at all.
 *
 * Listed in the order the user set. A service is asked when it is switched on *and* it has what it needs. The
 * second half matters: a Radarr left switched on with its address cleared
 * would otherwise be asked and refuse, once per file, for nothing. `lookUp`
 * still reports the unfinished ones ("No Radarr address."), so that a file
 * nobody can name is told apart from a setting left half done, but it never
 * sends a request to them.
 */
export function askable(settings: AppSettings): string[] {
  const seen = new Set<string>()
  const ids: string[] = []
  for (const id of settings.namingOrder) {
    if (seen.has(id)) continue
    seen.add(id)
    const provider = metadataProviderById(id)
    if (!provider) continue
    const credential = credentialFor(provider, settings)
    if (provider.needs === 'url-and-api-key' && !(credential.url && credential.apiKey)) continue
    if (provider.needs === 'api-key' && !credential.apiKey) continue
    ids.push(provider.id)
  }
  return ids
}

/**
 * Whether anything at all could answer about this kind of thing.
 *
 * The same order `lookUp` asks in, so the gate and the lookup never disagree:
 * Radarr and Sonarr identify a file by where it is, not by what its name looks
 * like, so a film-named file is still worth asking Sonarr about.
 */
export function anythingAskable(settings: AppSettings, kind: MetadataQuery['kind']): boolean {
  return askOrder(kind, askable(settings)).length > 0
}

/**
 * One run of lookups, sharing what it has already fetched.
 *
 * Held for as long as a dialog is open and thrown away with it. Only requests
 * with no body are remembered — everything here is a GET, and a request that
 * carried one would be an instruction rather than a question.
 */
/**
 * A refusal with the service's name on it, unless it says so already.
 *
 * Every provider's own messages name the service, because they are shown on
 * their own as well — so prefixing unconditionally gives "The Movie Database:
 * TMDB answered 503."
 */
function named(name: string, id: string, problem: string): string {
  const already = problem.toLowerCase()
  return already.includes(name.toLowerCase()) || already.includes(id.toLowerCase())
    ? problem
    : `${name}: ${problem}`
}

/** Each thing a service refused, named, from a refusal that may hold several. */
function refusalsOf(provider: MetadataProvider, answer: ProviderProblem & { refusals?: string[] }): string[] {
  return (answer.refusals ?? [answer.problem]).map((one) => named(provider.name, provider.id, one))
}

/** What was told to whom, for the one line a job's log gets. */
export interface Announced {
  service: RescanService
  /** The service's name, for saying so on screen. */
  name: string
  /** What the service calls the film or series it is going to look at again. */
  title: string
}

export interface MetadataSession {
  lookUp: (query: MetadataQuery) => Promise<Answer | Refused | ProviderProblem>
  fillIn: (match: MetadataMatch) => Promise<MetadataMatch | ProviderProblem>
  /** See `tellTheLibrary` on the returned object. */
  tellTheLibrary: (
    kind: MetadataQuery['kind'],
    filePath: string
  ) => Promise<Announced | ProviderProblem | undefined>
  forget: () => void
}

export function metadataSession(net: MetadataNet, settings: AppSettings): MetadataSession {
  const inFlight = new Map<string, Promise<HttpReply>>()

  const fetch = (request: HttpRequest): Promise<HttpReply> => {
    if (request.body !== undefined || (request.method ?? 'GET') !== 'GET') return net.fetch(request)
    const key = request.url
    const known = inFlight.get(key)
    if (known) return known
    const started = net.fetch(request)
    inFlight.set(key, started)
    return started
  }

  /**
   * A transport that throws is a service that did not answer.
   *
   * Everything else here reports a refusal by returning one, and every caller
   * is written against that. A `fetch` that rejects instead went straight
   * past all of it: the bulk screen showed the raw exception, and the
   * one-file screen — which awaits this without a catch — simply sat on
   * "Looking…" for ever, because the state it was waiting for was never set.
   *
   * That is not a hypothetical. `net_fetch` grew a required argument and two
   * of its three callers were not updated, so every lookup rejected before
   * reaching the network, and the only visible symptom on one screen was
   * nothing happening at all.
   */
  async function perform(request: HttpRequest, name: string): Promise<HttpReply | ProviderProblem> {
    try {
      return await fetch(request)
    } catch (error) {
      return { problem: `${name} could not be reached: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  /** One request and the reading of it, as a refusal or a list. */
  async function step(
    provider: MetadataProvider,
    build: () => HttpRequest | ProviderProblem,
    read: (reply: HttpReply) => MetadataMatch[] | ProviderProblem
  ): Promise<MetadataMatch[] | ProviderProblem> {
    const request = build()
    if (isProblem(request)) return request
    const reply = await perform(request, provider.name)
    if (isProblem(reply)) return reply
    return read(reply)
  }

  /**
   * Everything one service can be asked, in order, until one of them answers.
   *
   * The library first, because for a file that has been imported it is both
   * the cheapest answer and the most certain one — and because in that case
   * nothing after it is asked at all. Then whatever else the service keeps
   * about its own activity: a queue that is fetching this release right now,
   * a history that fetched it ten minutes ago. That is the whole reason this
   * is a list. A file in a watch folder has never been imported, so the
   * library's honest answer is "no", and for as long as "no" ended the
   * conversation there was nothing to identify an arrival with.
   */
  async function ask(provider: MetadataProvider, query: MetadataQuery): Promise<Answer | Refused> {
    const credential = credentialFor(provider, settings)
    const refusals: string[] = []

    // The library lists one kind of thing. Asked about the other kind, a
    // service has nothing to say there, which is not a refusal and is not
    // reported as one; its queue and history match by path, and are still asked.
    if (provider.kinds.includes(query.kind)) {
      const found = await step(
        provider,
        () => provider.search(query, credential),
        (reply) => provider.readSearch(reply, query)
      )
      if (!isProblem(found) && found.length > 0) return { provider, matches: found }
      if (isProblem(found)) refusals.push(found.problem)
    }

    for (const extra of provider.also ?? []) {
      const more = await step(
        provider,
        () => extra.request(query, credential),
        (reply) => extra.read(reply, query)
      )
      if (!isProblem(more) && more.length > 0) return { provider, matches: more }
      // A refusal from one of these is worth keeping but not worth repeating:
      // "No Radarr address" three times over says nothing three times.
      if (isProblem(more) && !refusals.includes(more.problem)) refusals.push(more.problem)
    }

    // Nothing anywhere, and nothing refused: the service simply has not heard
    // of this, which is an ordinary answer and the caller's to report.
    if (refusals.length === 0) return { provider, matches: [] }
    return { problem: refusals.join(' '), refusals }
  }

  async function lookUp(query: MetadataQuery): Promise<Answer | Refused | ProviderProblem> {
    const asking = askOrder(query.kind, askable(settings))
    if (asking.length === 0) {
      return {
        problem: 'Nothing is set up to look this up.',
        hint: 'Paste a themoviedb.org key under Metadata, or switch on Radarr or Sonarr under Services.',
        needsLogin: true
      }
    }

    const refusals: string[] = []
    for (const provider of asking) {
      const answer = await ask(provider, query)
      if (isProblem(answer)) {
        refusals.push(...refusalsOf(provider, answer))
        continue
      }
      if (answer.matches.length > 0) return { ...answer, refusals }
      refusals.push(`${provider.name} found nothing.`)
    }

    /*
     * A service switched on but missing its address or key is never asked, so
     * it would otherwise vanish from the account of what was tried. Saying
     * "No Radarr address" is the difference between a file nobody can name
     * and a setting left half done. These asks are refused before any request
     * is made, so naming them does not claim a call that never happened.
     */
    const asked = new Set(asking.map((provider) => provider.id))
    const unfinished = settings.namingOrder.filter((id) => !asked.has(id))
    for (const provider of askOrder(query.kind, unfinished)) {
      const answer = await ask(provider, query)
      if (isProblem(answer)) refusals.push(...refusalsOf(provider, answer))
    }

    /*
     * Every refusal, not the last one. "Radarr has no film at that path" on
     * its own reads as a failure of Radarr; followed by "themoviedb.org found
     * nothing" it is the whole story, and the second line is the one that says
     * the title guessed out of the file name was wrong.
     */
    return {
      problem: refusals.join(' '),
      refusals,
      // Only worth offering when every service that could have answered said
      // it was not set up properly, rather than that it had not heard of this.
      needsLogin: false
    }
  }

  /**
   * Everything the search did not say: an episode's own title, a film's
   * genres.
   *
   * A provider without a `details` call has already said everything it knows,
   * which is an answer and not a gap — so the match comes back unchanged
   * rather than as a failure.
   */
  async function fillIn(match: MetadataMatch): Promise<MetadataMatch | ProviderProblem> {
    const provider = METADATA_PROVIDERS.find((candidate) => candidate.id === match.provider)
    if (!provider) return { problem: `${match.provider} is not a service this version knows about.` }

    let filled = match
    if (provider.details && provider.readDetails) {
      const request = provider.details(filled, credentialFor(provider, settings))
      if (isProblem(request)) return request
      const reply = await perform(request, provider.name)
      if (isProblem(reply)) return reply
      const read = provider.readDetails(reply, filled)
      if (isProblem(read)) return read
      filled = read
    }

    /*
     * The second call, where there is one. A refusal here is not a failure of
     * the lookup: it is a provider saying there is nothing more to ask, which
     * is the ordinary answer for a film.
     */
    if (provider.enrich && provider.readEnrich) {
      const request = provider.enrich(filled, credentialFor(provider, settings))
      if (!isProblem(request)) {
        const reply = await perform(request, provider.name)
        if (!isProblem(reply)) {
          const read = provider.readEnrich(reply, filled)
          if (!isProblem(read)) filled = read
        }
      }
    }

    return (await withCredits(filled)) ?? filled
  }

  /**
   * The credits, from the database, for a match a library manager made.
   *
   * Radarr and Sonarr are the right answer to *which* film this is — they put
   * the file there — and they are not asked who is in it, because they do not
   * know. Nobody wants a file identified with certainty and tagged with half
   * of what Subler would have written, so where the library manager carried a
   * TMDB id through, the rest is fetched from TMDB under that id.
   *
   * Under the id, which matters: this is not a second guess at what the file
   * is. The film has already been decided by the service that downloaded it,
   * and this only asks the database to describe the film it was told about.
   */
  async function withCredits(match: MetadataMatch): Promise<MetadataMatch | undefined> {
    if (match.provider === 'tmdb' || match.tmdbId == null) return undefined
    if (match.cast !== undefined) return undefined
    const tmdb = METADATA_PROVIDERS.find((candidate) => candidate.id === 'tmdb')
    if (!tmdb || !askable(settings).includes('tmdb')) return undefined

    const asTmdb: MetadataMatch = { ...match, provider: 'tmdb', id: String(match.tmdbId) }
    const filled = await fillIn(asTmdb)
    if (isProblem(filled)) return undefined

    /*
     * The library manager's answer stays the answer. Only the fields it had
     * nothing to say about are taken, so a title Radarr has corrected is not
     * quietly replaced by the database's, and the match still says who made
     * it and carries that service's own id.
     */
    return {
      ...filled,
      provider: match.provider,
      id: match.id,
      title: match.title,
      pathMatch: match.pathMatch,
      filePath: match.filePath,
      note: match.note,
      year: match.year ?? filled.year,
      date: match.date ?? filled.date,
      genres: match.genres?.length ? match.genres : filled.genres,
      network: match.network ?? filled.network,
      certification: match.certification ?? filled.certification,
      studios: match.studios?.length ? match.studios : filled.studios,
      episodeTitle: match.episodeTitle ?? filled.episodeTitle
    }
  }

  /**
   * Tell the library manager that the file it owns has been replaced.
   *
   * The integration that matters most and is least visible. Video File Fixer repairs
   * `Dune (2021).mkv` into `Dune (2021).mp4` and moves the original into the
   * backup folder. Radarr's database still says the film is the `.mkv`: it
   * reports the film as missing, and on its next search it downloads a
   * replacement for a film sitting right where it left it.
   *
   * It is asked with the *source* path, not the repaired one, and that is the
   * point: Radarr's record still points at the old file, so matching on the
   * path it knows is what finds the film at all. After the rescan it will know
   * about the new one.
   *
   * Only a provider that matched the file itself is told, because only that
   * one has an id that means this film. A database match is a guess at a name
   * and a rescan is a write; a guess is not grounds for one.
   *
   * `undefined` means there was nothing to tell — no library manager is set up
   * for this kind of file, or none of them has heard of it. That is the usual
   * case for somebody who runs neither, and is not a failure.
   */
  async function tellTheLibrary(
    kind: MetadataQuery['kind'],
    filePath: string
  ): Promise<Announced | ProviderProblem | undefined> {
    for (const provider of preferred(kind, askable(settings))) {
      // The two that have a rescan command, which is also the two that know
      // where a file is. A database has neither.
      if (provider.id !== 'radarr' && provider.id !== 'sonarr') continue

      const answer = await ask(provider, { kind, filePath })
      if (isProblem(answer)) continue

      /*
       * Only the match made against the file itself. Both of these already
       * answer with just that one when they are asked by path — this is the
       * line that keeps the rule true if either of them ever stops.
       */
      const match = answer.matches.find((one) => one.pathMatch)
      const id = Number(match?.id)
      if (!match || !Number.isInteger(id)) continue

      const credential = credentialFor(provider, settings)
      const request = rescanRequest(provider.id, credential, id)
      if (isProblem(request)) return request

      const reply = await perform(request, provider.name)
      if (isProblem(reply)) return reply
      const started = readRescan(reply, provider.id)
      if (isProblem(started)) return started
      return { service: provider.id, name: provider.name, title: match.title }
    }

    return undefined
  }

  return { lookUp, fillIn, tellTheLibrary, forget: () => inFlight.clear() }
}
