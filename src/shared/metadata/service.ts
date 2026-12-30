/**
 * Asking the metadata services, in the order the user set.
 *
 * The providers beside this describe requests and read replies and perform
 * nothing. This is the part that performs them. It does not decide the order:
 * `settings.namingOrder` does, and this asks in it.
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
import { credentialFor, isSetUp } from './credentials.js'
import { savedOrder } from './order.js'
import {
  askOrder,
  METADATA_PROVIDERS,
  metadataProviderById,
  preferred,
  RADARR_ID,
  SONARR_ID,
  TMDB_ID
} from './providers/index.js'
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
import { isEpisodeMatch } from './tags.js'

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
 * Which services are to be asked at all.
 *
 * Listed in the order the user set. A service is asked when it is switched
 * on *and* it has what it needs. The second half matters: a Radarr left
 * switched on with its address cleared would otherwise be asked and refuse,
 * once per file, for nothing. `lookUp` still reports the unfinished ones ("No
 * Radarr address."), so that a file nobody can name is told apart from a
 * setting left half done, but it never sends a request to them.
 */
export function askable(settings: AppSettings): string[] {
  const seen = new Set<string>()
  const ids: string[] = []
  // Through `savedOrder`, because this is called from inside the render tree
  // — `anythingAskable` gates two menu items — and a hand-edited
  // `"namingOrder": 7` would be a blank window rather than a swallowed
  // failure. The artwork walk reads its own list the same way.
  for (const id of savedOrder(settings.namingOrder)) {
    if (seen.has(id)) continue
    seen.add(id)
    const provider = metadataProviderById(id)
    if (!provider || !isSetUp(provider.id, settings)) continue
    ids.push(provider.id)
  }
  return ids
}

/**
 * Which library managers a hint should name: the one that knows this kind,
 * or both where the kind is not settled.
 */
export type NamingRemedyFor = 'movie' | 'tv' | 'either'

/**
 * What to do about it, when nothing can work out what a file is.
 *
 * One sentence, written once, because six screens show a version of it and
 * six copies of a sentence drift. It is the *remedy* only: each caller
 * writes its own lead, because "Nothing is set up to look episodes up" and
 * "Nothing is set up to work out which film or episode a file is" are
 * different sentences about different screens.
 *
 * **The tick clause is conditional, and that is the whole point of this
 * being a function.** A fixed "and tick it in the naming list" covered the
 * person holding a key they never ticked and lied to everybody else — and
 * the default `namingOrder` is `['tmdb']`, so on a fresh install
 * themoviedb.org *is* ticked and the only missing thing is the key. That
 * made half the sentence wrong in the commonest state it is ever shown. So
 * each half carries the clause only when the thing it names is not already
 * in the list.
 */
export function howToSetUpNaming(settings: AppSettings, about: NamingRemedyFor): string {
  const order = savedOrder(settings.namingOrder)
  const key =
    order.includes(TMDB_ID)
      ? 'Paste a themoviedb.org key under Settings → Connections'
      : 'Paste a themoviedb.org key under Settings → Connections and tick it in the naming list'
  const whose =
    about === 'movie' ? 'Radarr’s' : about === 'tv' ? 'Sonarr’s' : 'Radarr’s or Sonarr’s'
  // Named but unticked, for either of the two where both are named: the
  // clause is advice about the ones being offered, and offering two while
  // only one of them needs ticking is better than leaving it out and
  // stranding somebody on the other.
  const managers = about === 'movie' ? [RADARR_ID] : about === 'tv' ? [SONARR_ID] : [RADARR_ID, SONARR_ID]
  const services = managers.every((id) => order.includes(id))
    ? `add ${whose} address and key under Settings → Connections`
    : `add ${whose} address and key under Settings → Connections and tick it in the naming list under Settings → Actions`
  return `${key}, or ${services}.`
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
 * What to tell somebody who cannot look *this kind of thing* up.
 *
 * The lead and the remedy together, because a provider that answers about
 * one kind and not the other is now an ordinary state and the two halves
 * have to agree about which kind they are talking about. TheTVDB is the
 * first naming provider that is `kinds: ['tv']` with no path matching of its
 * own: a person holding a TheTVDB key and no themoviedb.org key looks
 * episodes up perfectly and cannot look a film up at all. Before it, any
 * provider being set up made both kinds askable, so every gate in the
 * renderer could ask the question once and share the answer — and the three
 * that did were left offering a control that could never be pressed.
 *
 * Asking it is still the caller's business: this writes the sentence, and
 * only `anythingAskable` decides whether it is owed. A screen that covers
 * both kinds at once keeps writing its own lead, because "nothing can look
 * anything up" is a different sentence about a different situation.
 */
export function nothingCanLookUp(settings: AppSettings, kind: MetadataQuery['kind']): string {
  return kind === 'tv'
    ? `Nothing is set up to look episodes up. ${howToSetUpNaming(settings, 'tv')}`
    : `Nothing is set up to look films up. ${howToSetUpNaming(settings, 'movie')}`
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
 * their own as well — so prefixing unconditionally gives "themoviedb.org:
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

/**
 * Sign-in tokens, held for this run of the app and never written down.
 *
 * A token lasts about a day and a login spends nothing, so caching it in
 * memory is worth it to avoid a round trip per file; writing it to settings
 * would put a bearer token on disk beside the key that produced it, for no
 * gain over signing in again. It lives outside `metadataSession` because a
 * session is thrown away with the dialog that opened it, and a token earned
 * naming one file is good for the next dialog too.
 */
const tokenCache = new Map<string, string>()

/**
 * The sign-ins happening right now, so that four askers share one.
 *
 * The bulk screen looks four files up at once over one session, and each of
 * them builds its own credential before any of them has a token — so without
 * this the first sweep of a run sends four logins, keeps the last token to
 * land and throws the other three away. A service that invalidates the
 * previous token as it issues the next one would hand three of the four a
 * token that was dead on arrival.
 */
const signingIn = new Map<string, Promise<string | ProviderProblem>>()

/**
 * What a cached token belongs to: the service, and the key it was minted
 * from.
 *
 * The key is half of it on purpose. A token is what the service gave back for
 * one particular key, so somebody who pastes a new one in Settings — because
 * the old one was revoked, or was somebody else's — must not go on being
 * handed the token the old key earned. Keyed by the service alone, the only
 * way out of that would be to restart the app.
 *
 * The second secret is in it for the same reason. TheTVDB's subscriber PIN is
 * carried as `password` and is the other half of what the sign-in sends, so a
 * PIN added or changed against an unchanged key mints a different token; left
 * out of this, that person would keep being handed the one their key alone
 * earned until the app was restarted.
 *
 * The address is deliberately not in it. The one service that signs in lives
 * at an address written into this app, so the key identifies the account
 * completely. A self-hosted service that signed in would change that — two
 * servers reached with one key would share a token that only one of them
 * issued — and that is the day this takes `credential.url` as well.
 */
function tokenKey(provider: MetadataProvider, credential: ServiceCredential): string {
  return `${provider.id}\u0000${credential.apiKey ?? ''}\u0000${credential.password ?? ''}`
}

/**
 * Throw away every token, as though the app had just started.
 *
 * For tests, which would otherwise have to keep their keys apart by
 * convention: a cache that outlives a session is the whole point of it, and
 * a test that found a token it did not earn would pass while proving
 * nothing.
 */
export function forgetTokens(): void {
  tokenCache.clear()
  signingIn.clear()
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

/**
 * What makes two GETs the same question, for the session's memory of them.
 *
 * The address alone is not enough once a service signs in. The request that
 * was refused for want of a token and the retry that carries one are the same
 * address and differ only in a header, so remembering the first by address
 * alone would hand the refusal straight back to the retry and the sign-in
 * would never be worth anything. Folding the headers in costs no sharing:
 * every lookup in a session is built from the same credential, so the only
 * time two requests to one address differ in their headers is the time they
 * are genuinely different questions.
 *
 * The key therefore contains the user's keys and tokens in plain text, since
 * that is what a credential header is. It is a map key inside one closure and
 * must stay one: it is never to be logged, reported or put in a message.
 */
function asked(request: HttpRequest): string {
  const headers = Object.entries(request.headers ?? {}).sort(([one], [other]) => one.localeCompare(other))
  return [request.url, ...headers.map(([name, value]) => `${name}: ${value}`)].join('\u0000')
}

export function metadataSession(net: MetadataNet, settings: AppSettings): MetadataSession {
  const inFlight = new Map<string, Promise<HttpReply>>()

  const fetch = (request: HttpRequest): Promise<HttpReply> => {
    if (request.body !== undefined || (request.method ?? 'GET') !== 'GET') return net.fetch(request)
    const key = asked(request)
    const known = inFlight.get(key)
    if (known) return known
    const started = net.fetch(request)
    inFlight.set(key, started)
    return started
  }

  /**
   * Forget one remembered GET, so that asking it again really asks it.
   *
   * Only the sign-in needs this, and it needs it for a case that looks
   * impossible until it happens: a service that keeps one token per key
   * re-issues the *same* string, so the retry is byte for byte the request
   * that was refused and the memory above would answer it with that refusal
   * for ever.
   */
  const forgetRequest = (request: HttpRequest): void => {
    inFlight.delete(asked(request))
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

  /**
   * One service being talked to: what it is talked to with, and how to renew
   * it.
   *
   * The credential is a field rather than a value because a sign-in replaces
   * it, and every request is built from whatever is in this field at the
   * moment it is built. That is the whole trick: if a sign-in kept the token
   * privately, the next request of the same conversation would be built
   * without one, earn another refusal and sign in again — one wasted round
   * trip per request, for ever.
   */
  interface Talking {
    provider: MetadataProvider
    credential: ServiceCredential
    /** Absent for a service that does not sign in, which is all but one. */
    signIn?: () => Promise<ProviderProblem | undefined>
  }

  /**
   * Take up the conversation with one service.
   *
   * Everything that talks to a provider starts here — the lookup, the details
   * call, the rescan — so that there is one answer to "where does the token
   * come from" rather than one per caller. A token earned naming a file is
   * picked up here by the details call that follows it, and by the next file.
   */
  function talkingTo(provider: MetadataProvider): Talking {
    const talking: Talking = { provider, credential: credentialFor(provider, settings) }
    const key = tokenKey(provider, talking.credential)
    const known = tokenCache.get(key)
    if (known) talking.credential = { ...talking.credential, token: known }

    const login = provider.login
    const readLogin = provider.readLogin
    if (!login || !readLogin) return talking

    const trade = async (): Promise<string | ProviderProblem> => {
      const request = login(talking.credential)
      if (isProblem(request)) return request
      const reply = await perform(request, provider.name)
      if (isProblem(reply)) return reply
      const signedIn = readLogin(reply)
      if (isProblem(signedIn)) return signedIn
      // Written here rather than by whoever awaits this, so that a token is
      // in the cache the instant it exists and a latecomer cannot miss it.
      tokenCache.set(key, signedIn.token)
      return signedIn.token
    }

    talking.signIn = async (): Promise<ProviderProblem | undefined> => {
      // Somebody else's sign-in may have landed since this credential was
      // built, in which case the answer is already bought and paid for.
      const fresh = tokenCache.get(key)
      if (fresh !== undefined && fresh !== talking.credential.token) {
        talking.credential = { ...talking.credential, token: fresh }
        return undefined
      }

      let attempt = signingIn.get(key)
      if (!attempt) {
        attempt = trade()
        signingIn.set(key, attempt)
        const done = (): void => {
          if (signingIn.get(key) === attempt) signingIn.delete(key)
        }
        void attempt.then(done, done)
      }

      const token = await attempt
      if (isProblem(token)) return token
      talking.credential = { ...talking.credential, token }
      return undefined
    }

    return talking
  }

  /**
   * One request and the reading of it — with the one sign-in a service that
   * wants a token is allowed to need.
   *
   * The sign-in is reactive because it is the only honest way round: nothing
   * here knows whether a token has expired, and asking for a fresh one before
   * every lookup would double every request. So the request is made, and a
   * refusal saying the service turned the token down buys exactly one attempt
   * at signing in and then the same request again. A login that itself fails
   * is the answer; there is never a second one for one step.
   *
   * `tokenRejected` and not `needsLogin`, which in this folder means the key
   * in Settings is missing or wrong and is refused without a request being
   * made at all: see `ProviderProblem`.
   *
   * Generic in what is read, because a lookup reads a list of matches, a
   * details call reads one match and a rescan reads an acknowledgement, and
   * all three want the same sign-in.
   */
  async function step<T>(
    talking: Talking,
    build: () => HttpRequest | ProviderProblem,
    read: (reply: HttpReply) => T | ProviderProblem
  ): Promise<T | ProviderProblem> {
    let sent: HttpRequest | undefined

    const once = async (): Promise<T | ProviderProblem> => {
      const request = build()
      if (isProblem(request)) return request
      sent = request
      const reply = await perform(request, talking.provider.name)
      if (isProblem(reply)) return reply
      return read(reply)
    }

    const first = await once()
    if (!isProblem(first) || !first.tokenRejected || !talking.signIn) return first
    const refused = await talking.signIn()
    if (refused) return refused
    // The retry may be the very same request — same address, same header —
    // if the service handed back the token it had just turned down, so the
    // session's memory of it has to go before it is asked again.
    if (sent) forgetRequest(sent)
    // `build` reads the credential the conversation holds, which the sign-in
    // has just replaced, so the request carries the token without being told.
    return once()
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
    const talking = talkingTo(provider)
    const refusals: string[] = []

    // The library lists one kind of thing. Asked about the other kind, a
    // service has nothing to say there, which is not a refusal and is not
    // reported as one; its queue and history match by path, and are still asked.
    if (provider.kinds.includes(query.kind)) {
      const found = await step(
        talking,
        () => provider.search(query, talking.credential),
        (reply) => provider.readSearch(reply, query)
      )
      if (!isProblem(found) && found.length > 0) return { provider, matches: found }
      if (isProblem(found)) refusals.push(found.problem)
    }

    for (const extra of provider.also ?? []) {
      const more = await step(
        talking,
        () => extra.request(query, talking.credential),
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
        hint: howToSetUpNaming(settings, 'either'),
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
     * is made, so naming them does not claim a call that never happened: a
     * provider with nothing to be reached with refuses as it builds, and the
     * sign-in cannot turn that into a request either, because it answers only
     * to `tokenRejected` and only a reply can set that.
     */
    const already = new Set(asking.map((provider) => provider.id))
    const unfinished = savedOrder(settings.namingOrder).filter((id) => !already.has(id))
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
   *
   * Through the same conversation a lookup uses, so a service that signs in
   * is signed in here too. It has to be: a token earned identifying the file
   * is what these two calls are made with, and a token that ran out between
   * the dialog opening and the user picking a match is the ordinary case. An
   * episode identified and then tagged with no title, no summary and no cast,
   * because a 401 was read as "nothing more to say", is the failure this
   * shape prevents.
   */
  async function fillIn(match: MetadataMatch): Promise<MetadataMatch | ProviderProblem> {
    const provider = METADATA_PROVIDERS.find((candidate) => candidate.id === match.provider)
    if (!provider) return { problem: `${match.provider} is not a service this version knows about.` }

    const talking = talkingTo(provider)
    let filled = match

    const details = provider.details
    const readDetails = provider.readDetails
    if (details && readDetails) {
      const read = await step(
        talking,
        () => details(filled, talking.credential),
        (reply) => readDetails(reply, filled)
      )
      if (isProblem(read)) return read
      filled = read
    }

    /*
     * The second call, where there is one. A refusal here is not a failure of
     * the lookup: it is a provider saying there is nothing more to ask, which
     * is the ordinary answer for a film.
     */
    const enrich = provider.enrich
    const readEnrich = provider.readEnrich
    if (enrich && readEnrich) {
      const read = await step(
        talking,
        () => enrich(filled, talking.credential),
        (reply) => readEnrich(reply, filled)
      )
      if (!isProblem(read)) filled = read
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
    /*
     * The three answers that come out of the database's *episode* endpoint,
     * which is the one call in this merge addressed by number rather than by
     * id — and therefore the one that can be about the wrong thing.
     *
     * The id is a fact: the identifying service carried it, and asked under
     * it the database is describing the same film or the same series. The
     * season and episode numbers are not. They are *this* match's numbers,
     * and two services do not always count a show the same way — anime,
     * aired against DVD — so where they disagree the episode that comes back
     * is a real episode of the right series and the wrong instalment. Taking
     * anything of it would be the substitution this whole list exists to
     * stop, arriving through the empty door instead of the full one.
     *
     * So on an episode match all three take nothing. A summary goes into
     * `synopsis`, `description` and `sdes`; a date into the air date; and
     * `episodeTitle` is the worst of them, because it becomes `tags.title`
     * and fills `{title}` in the episode naming pattern — the wrong
     * instalment's name would be written into the file and into the file's
     * own name, under the identifying service's provider id. An episode
     * nobody has a title or a synopsis for carries none, which is honest; a
     * possibly-wrong one is not.
     *
     * Everything left in the list below keeps its fallback. The year, the
     * genres, the network, the certificate, the studios and the series' own
     * summary all describe the show or the film rather than an instalment of
     * it, and there is no numbering in any of them to miscount.
     *
     * The people are the exception, and are deliberately not guarded. Cast,
     * directors, producers, writers and composers come through `...filled`
     * from the same episode call and are addressed by the same numbers, so
     * a mis-ordered series can hand over the wrong instalment's guest stars.
     * They are taken anyway, for two reasons: fetching them is the entire
     * purpose of this function, and the guard above means it only runs at
     * all when the identifying service returned no cast of its own — so the
     * choice here is between a possibly-imperfect cast list and none. For a
     * summary or a title, none was the better answer; for the people it is
     * not. A regular cast is the same in every episode regardless, and it is
     * only the guest list that can be wrong.
     */
    const episodeAddressed: Pick<MetadataMatch, 'overview' | 'episodeTitle' | 'date'> = isEpisodeMatch(match)
      ? { overview: match.overview, episodeTitle: match.episodeTitle, date: match.date }
      : {
          overview: match.overview ?? filled.overview,
          episodeTitle: match.episodeTitle ?? filled.episodeTitle,
          date: match.date ?? filled.date
        }

    return {
      ...filled,
      provider: match.provider,
      id: match.id,
      title: match.title,
      pathMatch: match.pathMatch,
      filePath: match.filePath,
      note: match.note,
      year: match.year ?? filled.year,
      genres: match.genres?.length ? match.genres : filled.genres,
      network: match.network ?? filled.network,
      certification: match.certification ?? filled.certification,
      studios: match.studios?.length ? match.studios : filled.studios,
      seriesOverview: match.seriesOverview ?? filled.seriesOverview,
      // The three above, and last so that neither `...filled` nor anything
      // in this list can quietly put one of them back.
      ...episodeAddressed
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

      // The same conversation everything else uses, so that a service which
      // signs in is signed in for the write as well. Neither of the two that
      // get here signs in today; what matters is that the rule has one
      // statement and a third library manager cannot miss it.
      const talking = talkingTo(provider)
      // Narrowed by the guard above, and taken as a value because a closure
      // does not keep what the guard knew about a property.
      const service: RescanService = provider.id
      const started = await step(
        talking,
        () => rescanRequest(service, talking.credential, id),
        (reply) => readRescan(reply, service)
      )
      if (isProblem(started)) return started
      return { service, name: provider.name, title: match.title }
    }

    return undefined
  }

  return { lookUp, fillIn, tellTheLibrary, forget: () => inFlight.clear() }
}
