/**
 * A metadata service that trades a key for a bearer token.
 *
 * TheTVDB works that way and nothing in the metadata layer could until now,
 * so this is the mechanism rather than the service: a fake provider that
 * refuses without a token, signs in when asked, and puts the token in a
 * header, which is where a real one puts it.
 *
 * What is actually at stake is the number of round trips, and which refusals
 * are worth one. So the things proved here are that the retry happens, that
 * it happens once, that the token outlives the request that earned it and
 * reaches the details call as well, that four files looked up at once buy one
 * login between them, that a new key in Settings is not answered with the
 * token the old one bought — and that a refusal meaning "there is no key in
 * Settings" never signs in, because signing in to that would send the empty
 * key the person never pasted. The transport records every request, so each
 * of those is counted rather than inferred.
 *
 * The fake stands in the registry where themoviedb.org sits, because
 * `credentialFor` decides what a provider is handed by its id and this task
 * does not change it: a provider under an id it has never heard of would be
 * passed an empty credential and the key could never change.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { METADATA_PROVIDERS, TMDB_ID, TVDB_ID } from '@shared/metadata/providers/index.js'
import {
  asRecord,
  asText,
  isProblem,
  readJson,
  type HttpReply,
  type HttpRequest,
  type MetadataMatch,
  type MetadataProvider
} from '@shared/metadata/providers/types.js'
import { forgetTokens, metadataSession, type MetadataNet } from '@shared/metadata/service.js'
import type { AppSettings } from '@shared/types.js'

const TOKEN = 'a-token-the-service-minted'

/**
 * One token per key *and* PIN, which is what a real sign-in mints.
 *
 * The two halves of a credential buy two different tokens, and a test that
 * could only count sign-ins would pass on a service that handed the same
 * string back both times.
 */
function tokenFor(pin?: string): string {
  return pin ? `${TOKEN}-bought-with-a-pin` : TOKEN
}

/* ------------------------------------------------------------------ *
 * A service that signs in
 * ------------------------------------------------------------------ */

/**
 * Everything a provider has to be, and only the parts a test needs.
 *
 * `signsIn` is left off for the case that matters most: a provider without
 * the pair must never be retried, however loudly it says a sign-in would
 * help, because there is nothing to sign in with. `hasDetails` is for the
 * second half of a lookup, where a token earned identifying a file is spent.
 *
 * `id` is which registry slot this fake is going to stand in. It matters
 * because `credentialFor` decides what a provider is handed by its id, and
 * only TheTVDB's id is handed a second secret beside the key.
 */
function fake(options: { signsIn?: boolean; hasDetails?: boolean; id?: string } = {}): MetadataProvider {
  const { signsIn = true, hasDetails = false, id = TMDB_ID } = options

  /** Every refusal this fake can make, which is the whole point of it. */
  function refusal(reply: HttpReply): { problem: string; needsLogin?: boolean; tokenRejected?: true } | undefined {
    if (reply.status === 200) return undefined
    // The service turned the token down. The one refusal worth a sign-in.
    if (reply.status === 401) return { problem: 'Fakedb turned the token down.', tokenRejected: true }
    // No key in Settings at all — the house meaning of `needsLogin`, and the
    // refusal a sign-in must never be attempted for.
    if (reply.status === 403) return { problem: 'No Fakedb key.', needsLogin: true }
    return { problem: `Fakedb answered ${reply.status}.` }
  }

  const provider: MetadataProvider = {
    id,
    name: 'Fakedb',
    site: 'https://fakedb.invalid',
    needs: 'api-key',
    summary: 'A service that wants a bearer token.',
    kinds: ['tv'],
    matchesByPath: false,

    search(query, credential) {
      const url = `https://fakedb.invalid/search?q=${encodeURIComponent(query.title ?? '')}`
      // The token goes in a header, as TheTVDB's does, which is the case
      // worth testing: the refused request and the retry are the same
      // address and differ only here.
      return credential.token ? { url, headers: { Authorization: `Bearer ${credential.token}` } } : { url }
    },

    readSearch(reply, query) {
      const refused = refusal(reply)
      if (refused) return refused
      const body = readJson(reply, 'Fakedb')
      if (isProblem(body)) return body
      const title = asText(asRecord(body)?.title)
      if (!title) return { problem: 'Fakedb said nothing useful.' }
      return [{ provider: id, id: '1', kind: query.kind, title, pathMatch: false }]
    }
  }

  if (hasDetails) {
    provider.details = (match, credential) => {
      const url = `https://fakedb.invalid/episode/${match.id}`
      return credential.token ? { url, headers: { Authorization: `Bearer ${credential.token}` } } : { url }
    }
    provider.readDetails = (reply, match) => {
      const refused = refusal(reply)
      if (refused) return refused
      const body = readJson(reply, 'Fakedb')
      if (isProblem(body)) return body
      const episodeTitle = asText(asRecord(body)?.episodeTitle)
      return episodeTitle ? { ...match, episodeTitle } : { problem: 'Fakedb knows no such episode.' }
    }
  }

  if (!signsIn) return provider

  provider.login = (credential) => ({
    url: 'https://fakedb.invalid/login',
    method: 'POST',
    // The PIN goes in beside the key when there is one, as TheTVDB's own
    // sign-in does, so that a token can be told apart by what bought it.
    body: JSON.stringify(
      credential.password
        ? { apikey: credential.apiKey ?? '', pin: credential.password }
        : { apikey: credential.apiKey ?? '' }
    )
  })
  provider.readLogin = (reply) => {
    if (reply.status !== 200) return { problem: 'Fakedb would not accept that key.' }
    const body = readJson(reply, 'Fakedb')
    if (isProblem(body)) return body
    const token = asText(asRecord(asRecord(body)?.data)?.token)
    return token ? { token } : { problem: 'Fakedb signed in and sent no token.' }
  }

  return provider
}

/**
 * The fake takes themoviedb.org's place for the length of one test.
 *
 * The registry is a module-level list and every caller reads it through
 * `metadataProviderById`, so swapping the entry is the only way to put a
 * provider of this file's own in front of the engine. It is safe because of
 * Vitest's defaults and only because of them: pool `forks` with
 * `isolate: true` gives this file its own process and module registry, and
 * `sequence.concurrent` false keeps these tests from overlapping. Turning
 * either off puts the fake into every other test file in the worker, and
 * since the list is reached through a cast nothing would warn.
 */
const registry = METADATA_PROVIDERS as MetadataProvider[]
const slot = registry.findIndex((provider) => provider.id === TMDB_ID)
if (slot < 0) throw new Error('No themoviedb.org in the registry: this file has nothing to stand in for.')
const realProvider = registry[slot]

/*
 * TheTVDB's slot, for the one thing themoviedb.org's cannot show.
 *
 * `credentialFor` hands a provider what its id says it should get, and
 * `tmdb` is handed a key and nothing else — so a fake standing there can
 * never be given the second secret, and the half of the token cache key
 * that reads it would be untestable from that slot. TheTVDB's id is the one
 * handed a `password`, which is where its subscriber PIN travels.
 */
const tvdbSlot = registry.findIndex((provider) => provider.id === TVDB_ID)
if (tvdbSlot < 0) throw new Error('No TheTVDB in the registry: this file has nothing to stand in for.')
const realTvdb = registry[tvdbSlot]

function install(provider: MetadataProvider): void {
  registry[slot] = provider
}

function installAsTvdb(provider: MetadataProvider): void {
  registry[tvdbSlot] = provider
}

beforeEach(() => {
  registry[slot] = realProvider
  registry[tvdbSlot] = realTvdb
  // The token cache outlives a session on purpose, so without this a test
  // would find a token it never earned, never sign in, and pass while
  // proving nothing.
  forgetTokens()
})

/* ------------------------------------------------------------------ *
 * The transport
 * ------------------------------------------------------------------ */

interface Recorder extends MetadataNet {
  requests: HttpRequest[]
  urls: string[]
  logins: number
  /** Make the token the service has already issued stop working. */
  expireTheToken: () => void
}

/**
 * A service that refuses anything without the token it handed out.
 *
 * `acceptsTheKey` is how a failed sign-in is staged: the key is refused at
 * the login call, which is the only place a service can refuse one.
 * `refuses` is the status for a request that carries no usable token, so a
 * test can ask for the other two refusals — no key in Settings, and a
 * service that is simply broken.
 */
function service(options: { acceptsTheKey?: boolean; refuses?: number } = {}): Recorder {
  const { acceptsTheKey = true, refuses = 401 } = options
  const requests: HttpRequest[] = []
  let expired = false
  // What this service has handed out, which is a function of what signed in
  // and not a constant: a sign-in carrying a PIN earns a different token, so
  // that a test can see which of the two a later request was given.
  let issued = tokenFor()

  return {
    requests,
    get urls() {
      return requests.map((request) => request.url)
    },
    get logins() {
      return requests.filter((request) => request.url.endsWith('/login')).length
    },
    expireTheToken: () => {
      expired = true
    },
    fetch: async (request: HttpRequest): Promise<HttpReply> => {
      requests.push(request)
      if (request.url.endsWith('/login')) {
        if (!acceptsTheKey) return { status: 401, text: JSON.stringify({ message: 'no' }) }
        // The same string every time for the same credential, deliberately:
        // a service that keeps one token per key re-issues the one it just
        // turned down.
        expired = false
        issued = tokenFor(asText(asRecord(JSON.parse(request.body ?? '{}'))?.pin))
        return { status: 200, text: JSON.stringify({ data: { token: issued } }) }
      }
      if (!expired && request.headers?.Authorization === `Bearer ${issued}`) {
        return request.url.includes('/episode/')
          ? { status: 200, text: JSON.stringify({ episodeTitle: 'Past and Present' }) }
          : { status: 200, text: JSON.stringify({ title: 'Dark' }) }
      }
      return { status: refuses, text: JSON.stringify({ message: 'sign in' }) }
    }
  }
}

function settingsWithKey(key: string): AppSettings {
  return { ...DEFAULT_SETTINGS, namingOrder: [TMDB_ID], tmdbCredential: key }
}

const SETTINGS = settingsWithKey('the-key')
const DARK = { kind: 'tv', title: 'Dark' } as const
const ANOTHER = { kind: 'tv', title: 'Severance' } as const
const MATCH: MetadataMatch = { provider: TMDB_ID, id: '1', kind: 'tv', title: 'Dark', pathMatch: false }

const SEARCH = 'https://fakedb.invalid/search?q=Dark'
const LOGIN = 'https://fakedb.invalid/login'
const DETAILS = 'https://fakedb.invalid/episode/1'

/* ------------------------------------------------------------------ *
 * When a sign-in is not the answer
 * ------------------------------------------------------------------ */

describe('a refusal that is not worth signing in for', () => {
  it('is not retried when the service cannot sign in at all', async () => {
    install(fake({ signsIn: false }))
    const net = service()

    const answer = await metadataSession(net, SETTINGS).lookUp(DARK)

    expect(isProblem(answer)).toBe(true)
    expect(net.urls).toEqual([SEARCH])
  })

  it('is not retried when it means there is no key in Settings', async () => {
    // The whole of this test. `needsLogin` across the metadata providers
    // means "the credential in Settings is absent or wrong", which a
    // sign-in cannot fix: it would post the empty key the person never
    // pasted and then report that their key was not accepted.
    install(fake())
    const net = service({ refuses: 403 })

    const answer = await metadataSession(net, SETTINGS).lookUp(DARK)

    expect(isProblem(answer) && answer.problem).toContain('No Fakedb key.')
    expect(net.logins).toBe(0)
    expect(net.urls).toEqual([SEARCH])
  })

  it('is not retried when the service is simply broken', async () => {
    install(fake())
    const net = service({ refuses: 503 })

    const answer = await metadataSession(net, SETTINGS).lookUp(DARK)

    expect(isProblem(answer) && answer.problem).toContain('503')
    expect(net.logins).toBe(0)
    expect(net.urls).toEqual([SEARCH])
  })
})

/* ------------------------------------------------------------------ *
 * When it is
 * ------------------------------------------------------------------ */

describe('a service that signs in', () => {
  it('signs in when the token is turned down, and asks again with the new one', async () => {
    install(fake())
    const net = service()

    const answer = await metadataSession(net, SETTINGS).lookUp(DARK)

    expect(isProblem(answer)).toBe(false)
    expect(!isProblem(answer) && answer.matches[0]?.title).toBe('Dark')
    expect(net.urls).toEqual([SEARCH, LOGIN, SEARCH])
    expect(net.requests[0]?.headers).toBeUndefined()
    expect(net.requests[2]?.headers?.Authorization).toBe(`Bearer ${TOKEN}`)
  })

  it('keeps the token for the next file rather than signing in again', async () => {
    install(fake())
    const net = service()
    const session = metadataSession(net, SETTINGS)

    await session.lookUp(DARK)
    const second = await session.lookUp(ANOTHER)

    expect(isProblem(second)).toBe(false)
    expect(net.logins).toBe(1)
    // Not merely "no second login": the second file's very first request
    // carries the token, which is what saves the round trip.
    expect(net.urls).toEqual([SEARCH, LOGIN, SEARCH, 'https://fakedb.invalid/search?q=Severance'])
    expect(net.requests[3]?.headers?.Authorization).toBe(`Bearer ${TOKEN}`)
  })

  it('keeps the token for the next dialog, which is a new session', async () => {
    // A session is thrown away when the dialog that opened it closes. If the
    // cache went with it, somebody tagging files one at a time would sign in
    // once per file and the cache would be worth nothing.
    install(fake())
    const first = service()
    await metadataSession(first, SETTINGS).lookUp(DARK)
    expect(first.logins).toBe(1)

    const second = service()
    const answer = await metadataSession(second, SETTINGS).lookUp(DARK)

    expect(isProblem(answer)).toBe(false)
    expect(second.logins).toBe(0)
    expect(second.urls).toEqual([SEARCH])
  })

  it('signs in again, with the new key, once the key in Settings has changed', async () => {
    install(fake())
    const first = service()
    await metadataSession(first, settingsWithKey('the-old-key')).lookUp(DARK)
    expect(first.logins).toBe(1)

    const second = service()
    const answer = await metadataSession(second, settingsWithKey('the-new-key')).lookUp(DARK)

    expect(isProblem(answer)).toBe(false)
    expect(second.logins).toBe(1)
    // And it is the new key that was sent, which is the reason there was a
    // second login at all.
    const sent = asRecord(JSON.parse(second.requests[1]?.body ?? '{}'))
    expect(sent?.apikey).toBe('the-new-key')
  })

  it('reports a sign-in that was refused, and does not ask again', async () => {
    install(fake())
    const net = service({ acceptsTheKey: false })

    const answer = await metadataSession(net, SETTINGS).lookUp(DARK)

    expect(isProblem(answer) && answer.problem).toContain('would not accept that key')
    expect(net.urls).toEqual([SEARCH, LOGIN])
  })

  it('buys one sign-in between four files looked up at once', async () => {
    // The bulk screen runs four lookups over one session. Each builds its own
    // credential before any of them has a token, so without one sign-in
    // shared between them the first sweep of a run sends four logins and
    // throws three of the tokens away.
    install(fake())
    const net = service()
    const session = metadataSession(net, SETTINGS)

    const answers = await Promise.all(
      ['Dark', 'Severance', 'Andor', 'Chernobyl'].map((title) => session.lookUp({ kind: 'tv', title }))
    )

    expect(answers.every((answer) => !isProblem(answer))).toBe(true)
    expect(net.logins).toBe(1)
  })

  it('gets through even when the service hands back the token it just refused', async () => {
    // A service that keeps one token per key re-issues the same string, so
    // the retry is byte for byte the request that was refused — and the
    // session remembers GETs by what they are, so the refusal would be
    // handed straight back to it.
    install(fake())
    const net = service()
    const session = metadataSession(net, SETTINGS)

    await session.lookUp(DARK)
    net.expireTheToken()
    const second = await session.lookUp(ANOTHER)

    expect(isProblem(second)).toBe(false)
    expect(net.urls.slice(3)).toEqual([
      'https://fakedb.invalid/search?q=Severance',
      LOGIN,
      'https://fakedb.invalid/search?q=Severance'
    ])
  })
})

/* ------------------------------------------------------------------ *
 * The second secret
 * ------------------------------------------------------------------ */

/*
 * A PIN added to a key that has already been used.
 *
 * The token cache is keyed by the service, the key *and* the second secret,
 * and the last of those three is the one with nothing holding it in place:
 * the service layer would still compile, and every other test here would
 * still pass, with it deleted. What it costs is this — somebody who signs in
 * with a key, then pastes the subscriber PIN that key actually needs, goes on
 * being handed the token the key alone earned until the app is restarted, and
 * nothing on screen says why TheTVDB is still refusing them.
 *
 * It is staged in TheTVDB's slot rather than themoviedb.org's because only
 * TheTVDB's id is handed a `password` by `credentialFor`; see the note there.
 */
describe('a key with a PIN added to it', () => {
  const tvdbSettings = (apiKey: string, pin: string): AppSettings => ({
    ...DEFAULT_SETTINGS,
    namingOrder: [TVDB_ID],
    tvdbApiKey: apiKey,
    tvdbPin: pin
  })

  it('signs in again, and is handed a different token from the one the key alone bought', async () => {
    installAsTvdb(fake({ id: TVDB_ID }))

    const first = service()
    await metadataSession(first, tvdbSettings('the-key', '')).lookUp(DARK)
    expect(first.logins).toBe(1)
    expect(first.requests[2]?.headers?.Authorization).toBe(`Bearer ${tokenFor()}`)

    const second = service()
    const answer = await metadataSession(second, tvdbSettings('the-key', '4321')).lookUp(DARK)

    expect(isProblem(answer)).toBe(false)
    expect(second.logins).toBe(1)
    // The PIN went with the key, which is why there was a second sign-in.
    const sent = asRecord(JSON.parse(second.requests[1]?.body ?? '{}'))
    expect(sent?.apikey).toBe('the-key')
    expect(sent?.pin).toBe('4321')
    // And the token spent afterwards is the one that sign-in minted, not the
    // one the key alone did. Counting sign-ins alone would not show this.
    expect(second.requests[2]?.headers?.Authorization).toBe(`Bearer ${tokenFor('4321')}`)
  })

  it('keeps both, so clearing the PIN again does not buy a third sign-in', async () => {
    // Two cache entries rather than one overwritten: somebody who pastes a
    // PIN, finds their key never needed one and clears it again is handed
    // back the token they already had.
    installAsTvdb(fake({ id: TVDB_ID }))

    await metadataSession(service(), tvdbSettings('the-key', '')).lookUp(DARK)
    await metadataSession(service(), tvdbSettings('the-key', '4321')).lookUp(DARK)

    const third = service()
    const answer = await metadataSession(third, tvdbSettings('the-key', '')).lookUp(DARK)

    expect(isProblem(answer)).toBe(false)
    expect(third.logins).toBe(0)
    expect(third.requests[0]?.headers?.Authorization).toBe(`Bearer ${tokenFor()}`)
  })
})

/* ------------------------------------------------------------------ *
 * The rest of a lookup
 * ------------------------------------------------------------------ */

describe('filling a match in', () => {
  it('signs in for the details call as well', async () => {
    // The details call is where the episode's own title, summary and cast
    // come from. A 401 read as "nothing more to say" tags the file with the
    // search reply alone, for ever, and says nothing went wrong.
    install(fake({ hasDetails: true }))
    const net = service()

    const filled = await metadataSession(net, SETTINGS).fillIn(MATCH)

    expect(isProblem(filled)).toBe(false)
    expect(!isProblem(filled) && filled.episodeTitle).toBe('Past and Present')
    expect(net.urls).toEqual([DETAILS, LOGIN, DETAILS])
  })

  it('spends the token the lookup earned instead of signing in twice', async () => {
    install(fake({ hasDetails: true }))
    const net = service()
    const session = metadataSession(net, SETTINGS)

    const answer = await session.lookUp(DARK)
    expect(isProblem(answer)).toBe(false)
    const filled = await session.fillIn(MATCH)

    expect(!isProblem(filled) && filled.episodeTitle).toBe('Past and Present')
    expect(net.logins).toBe(1)
    expect(net.urls).toEqual([SEARCH, LOGIN, SEARCH, DETAILS])
    expect(net.requests[3]?.headers?.Authorization).toBe(`Bearer ${TOKEN}`)
  })
})
