/**
 * A metadata service that trades a key for a bearer token.
 *
 * TheTVDB works that way and nothing in the metadata layer could until now,
 * so this is the mechanism rather than the service: a fake provider that
 * refuses without a token, signs in when asked, and puts the token in a
 * header, which is where a real one puts it.
 *
 * What is actually at stake is the number of round trips. Signing in before
 * every lookup would double every request; signing in and then forgetting the
 * token would do the same thing one refusal later. So the four things worth
 * proving are that the retry happens, that it happens once, that the token
 * outlives the request that earned it, and that a new key in Settings is not
 * answered with the token the old one bought. The transport records every
 * request, so each of those is counted rather than inferred.
 *
 * The fake stands in the registry where themoviedb.org sits, because
 * `credentialFor` decides what a provider is handed by its id and this task
 * does not change it: a provider under an id it has never heard of would be
 * passed an empty credential and the key could never change.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { METADATA_PROVIDERS, TMDB_ID } from '@shared/metadata/providers/index.js'
import {
  asRecord,
  asText,
  isProblem,
  readJson,
  type HttpReply,
  type HttpRequest,
  type MetadataProvider
} from '@shared/metadata/providers/types.js'
import { metadataSession, type MetadataNet } from '@shared/metadata/service.js'
import type { AppSettings } from '@shared/types.js'

const TOKEN = 'a-token-the-service-minted'

/* ------------------------------------------------------------------ *
 * A service that signs in
 * ------------------------------------------------------------------ */

/**
 * Everything a provider has to be, and nothing it does not.
 *
 * `signsIn` is left off for the one case that matters most: a provider
 * without the pair must never be retried, however loudly it says a sign-in
 * would help, because there is nothing to sign in with.
 */
function fake(signsIn: boolean): MetadataProvider {
  const provider: MetadataProvider = {
    id: TMDB_ID,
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
      if (reply.status === 401) return { problem: 'Fakedb wants a token.', needsLogin: true }
      if (reply.status !== 200) return { problem: `Fakedb answered ${reply.status}.` }
      const body = readJson(reply, 'Fakedb')
      if (isProblem(body)) return body
      const title = asText(asRecord(body)?.title)
      if (!title) return { problem: 'Fakedb said nothing useful.' }
      return [{ provider: TMDB_ID, id: '1', kind: query.kind, title, pathMatch: false }]
    }
  }

  if (!signsIn) return provider

  return {
    ...provider,
    login(credential) {
      return {
        url: 'https://fakedb.invalid/login',
        method: 'POST',
        body: JSON.stringify({ apikey: credential.apiKey ?? '' })
      }
    },
    readLogin(reply) {
      if (reply.status !== 200) return { problem: 'Fakedb would not accept that key.' }
      const body = readJson(reply, 'Fakedb')
      if (isProblem(body)) return body
      const token = asText(asRecord(asRecord(body)?.data)?.token)
      return token ? { token } : { problem: 'Fakedb signed in and sent no token.' }
    }
  }
}

/**
 * The fake takes themoviedb.org's place for the length of one test.
 *
 * The registry is a module-level list and every caller reads it through
 * `metadataProviderById`, so swapping the entry is the only way to put a
 * provider of this file's own in front of the engine. Put back afterwards,
 * because the rest of the suite expects the real one.
 */
const registry = METADATA_PROVIDERS as MetadataProvider[]
const slot = registry.findIndex((provider) => provider.id === TMDB_ID)
const realProvider = registry[slot]

function install(provider: MetadataProvider): void {
  registry[slot] = provider
}

afterEach(() => {
  registry[slot] = realProvider
})

/* ------------------------------------------------------------------ *
 * The transport
 * ------------------------------------------------------------------ */

interface Recorder extends MetadataNet {
  requests: HttpRequest[]
  urls: string[]
  logins: number
}

/**
 * A service that refuses anything without the token it handed out.
 *
 * `acceptsTheKey` is how a failed sign-in is staged: the key is refused at
 * the login call, which is the only place a service can refuse one.
 */
function service(options: { acceptsTheKey?: boolean; status?: number } = {}): Recorder {
  const { acceptsTheKey = true, status = 401 } = options
  const requests: HttpRequest[] = []

  return {
    requests,
    get urls() {
      return requests.map((request) => request.url)
    },
    get logins() {
      return requests.filter((request) => request.url.endsWith('/login')).length
    },
    fetch: async (request: HttpRequest): Promise<HttpReply> => {
      requests.push(request)
      if (request.url.endsWith('/login')) {
        return acceptsTheKey
          ? { status: 200, text: JSON.stringify({ data: { token: TOKEN } }) }
          : { status: 401, text: JSON.stringify({ message: 'no' }) }
      }
      if (request.headers?.Authorization === `Bearer ${TOKEN}`) {
        return { status: 200, text: JSON.stringify({ title: 'Dark' }) }
      }
      return { status, text: JSON.stringify({ message: 'sign in' }) }
    }
  }
}

/**
 * A key of this test's own.
 *
 * The token cache is module-level on purpose — a token earned naming one file
 * is good for the next dialog too — so two tests sharing a key would share a
 * token, and whichever ran second would never sign in.
 */
let keys = 0
function settingsWithAFreshKey(): AppSettings {
  keys += 1
  return { ...DEFAULT_SETTINGS, namingOrder: [TMDB_ID], tmdbCredential: `key-${keys}` }
}

const DARK = { kind: 'tv', title: 'Dark' } as const
const ANOTHER = { kind: 'tv', title: 'Severance' } as const

/* ------------------------------------------------------------------ *
 * The tests
 * ------------------------------------------------------------------ */

describe('a service that cannot sign in', () => {
  it('is not retried, however much it says a sign-in would help', async () => {
    install(fake(false))
    const net = service()

    const answer = await metadataSession(net, settingsWithAFreshKey()).lookUp(DARK)

    expect(isProblem(answer)).toBe(true)
    expect(net.urls).toHaveLength(1)
    expect(net.logins).toBe(0)
  })

  it('is not retried when the refusal says nothing about signing in', async () => {
    // The provider here *can* sign in. The refusal is what decides, and a
    // service that is merely broken is not a service that wants a token.
    install(fake(true))
    const net = service({ status: 503 })

    const answer = await metadataSession(net, settingsWithAFreshKey()).lookUp(DARK)

    expect(isProblem(answer) && answer.problem).toContain('503')
    expect(net.logins).toBe(0)
    expect(net.urls).toHaveLength(1)
  })
})

describe('a service that signs in', () => {
  it('signs in on a refusal and asks again with the token', async () => {
    install(fake(true))
    const net = service()

    const answer = await metadataSession(net, settingsWithAFreshKey()).lookUp(DARK)

    expect(isProblem(answer)).toBe(false)
    expect(!isProblem(answer) && answer.matches[0]?.title).toBe('Dark')
    expect(net.urls).toEqual([
      'https://fakedb.invalid/search?q=Dark',
      'https://fakedb.invalid/login',
      'https://fakedb.invalid/search?q=Dark'
    ])
    expect(net.requests[0]?.headers).toBeUndefined()
    expect(net.requests[2]?.headers?.Authorization).toBe(`Bearer ${TOKEN}`)
  })

  it('keeps the token for the next file rather than signing in again', async () => {
    install(fake(true))
    const net = service()
    const session = metadataSession(net, settingsWithAFreshKey())

    await session.lookUp(DARK)
    const second = await session.lookUp(ANOTHER)

    expect(isProblem(second)).toBe(false)
    expect(net.logins).toBe(1)
    // Not merely "no second login": the second file's very first request
    // carries the token, which is what saves the round trip.
    expect(net.urls).toEqual([
      'https://fakedb.invalid/search?q=Dark',
      'https://fakedb.invalid/login',
      'https://fakedb.invalid/search?q=Dark',
      'https://fakedb.invalid/search?q=Severance'
    ])
    expect(net.requests[3]?.headers?.Authorization).toBe(`Bearer ${TOKEN}`)
  })

  it('signs in again once the key in Settings is a different key', async () => {
    install(fake(true))
    const first = service()
    await metadataSession(first, settingsWithAFreshKey()).lookUp(DARK)
    expect(first.logins).toBe(1)

    const second = service()
    const answer = await metadataSession(second, settingsWithAFreshKey()).lookUp(DARK)

    expect(isProblem(answer)).toBe(false)
    expect(second.logins).toBe(1)
  })

  it('reports a sign-in that was refused, and does not ask again', async () => {
    install(fake(true))
    const net = service({ acceptsTheKey: false })

    const answer = await metadataSession(net, settingsWithAFreshKey()).lookUp(DARK)

    expect(isProblem(answer) && answer.problem).toContain('would not accept that key')
    expect(net.urls).toEqual(['https://fakedb.invalid/search?q=Dark', 'https://fakedb.invalid/login'])
  })
})
