/**
 * Asking each service whether it answers, and saying why not.
 *
 * Two things these hold the probes to, and the second is the one that makes
 * the feature worth having.
 *
 * **The right question.** A probe has to be the cheapest call that cannot
 * succeed unless the whole chain works, and it must not cost the user
 * anything. So: the request each one builds is pinned — its address, and the
 * header the credential travels in — because a probe aimed at the wrong path
 * reports a healthy service as broken, and one aimed at a chat endpoint
 * spends money to say "yes".
 *
 * **The right answer.** "It did not work" is what the feature exists to
 * improve on. Every failure mode a person actually hits — a revoked key, a
 * port with something else on it, a host that is not there, a base path a
 * proxy is eating — has to come back as a different sentence, because the
 * whole point is to tell them apart.
 *
 * Nothing here touches a network: the transport is handed in, as it is to
 * every provider in this app.
 */

import { describe, expect, it } from 'vitest'
import {
  CONNECTIONS,
  connectionConfigured,
  testConnection,
  type ConnectionId
} from '@shared/connections.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import type { AppSettings } from '@shared/types.js'
import type { HttpReply, HttpRequest } from '@shared/providers/http.js'

function settings(patch: Partial<AppSettings> = {}): AppSettings {
  return { ...DEFAULT_SETTINGS, ...patch }
}

/** A transport that records what it was asked and answers with one reply. */
function answering(reply: Partial<HttpReply> & { status: number }) {
  const asked: HttpRequest[] = []
  const fetch = async (request: HttpRequest): Promise<HttpReply> => {
    asked.push(request)
    return { text: '', ...reply } as HttpReply
  }
  return { fetch, asked, only: (): HttpRequest => asked[0]! }
}

const SET_UP: Partial<AppSettings> = {
  radarrUrl: 'http://nas.local:7878',
  radarrApiKey: 'radarr-key',
  sonarrUrl: 'http://nas.local:8989/',
  sonarrApiKey: 'sonarr-key',
  bazarrUrl: 'http://nas.local:6767',
  bazarrApiKey: 'bazarr-key',
  tmdbCredential: 'tmdb-key',
  tvdbApiKey: 'tvdb-key',
  openSubtitlesKey: 'os-key',
  openSubtitlesUsername: 'someone',
  openSubtitlesPassword: 'secret',
  transcriptionEngine: 'groq',
  subtitleTranscriptionCredential: 'asr-token',
  translationEngine: 'anthropic',
  subtitleTranslationCredential: 'llm-token'
}

const EVERY_ID = Object.keys(CONNECTIONS) as ConnectionId[]

describe('the question each probe asks', () => {
  it('asks Radarr for its status, with the key in the header it reads', async () => {
    const net = answering({ status: 200, text: '{"version":"5.14.0.9383"}' })
    const check = await testConnection('radarr', settings(SET_UP), net.fetch)

    expect(net.only().url).toBe('http://nas.local:7878/api/v3/system/status')
    expect(net.only().headers?.['X-Api-Key']).toBe('radarr-key')
    expect(check.ok).toBe(true)
    // The version is the shortest proof that what answered is what was meant.
    expect(check.detail).toContain('5.14.0.9383')
  })

  /*
   * People paste `http://nas:8989/` as readily as `http://nas:8989`, and a
   * double slash in the middle of every request is a 404 that looks like a
   * wrong address. `baseUrl` already decides this everywhere else.
   */
  it('tidies a trailing slash rather than asking for a doubled path', async () => {
    const net = answering({ status: 200, text: '{"version":"4.0.0"}' })
    await testConnection('sonarr', settings(SET_UP), net.fetch)
    expect(net.only().url).toBe('http://nas.local:8989/api/v3/system/status')
  })

  /*
   * Bazarr's API is not versioned the way the *arrs' are and spells the
   * header differently. Both come from the provider that talks to it, and
   * getting either wrong reports a working Bazarr as broken.
   */
  it('asks Bazarr at its own path, with its own spelling of the header', async () => {
    const net = answering({ status: 200, text: '{"data":{"bazarr_version":"1.4.3"}}' })
    const check = await testConnection('bazarr', settings(SET_UP), net.fetch)

    expect(net.only().url).toBe('http://nas.local:6767/api/system/status')
    expect(net.only().headers?.['X-API-KEY']).toBe('bazarr-key')
    expect(check.ok).toBe(true)
    expect(check.detail).toContain('1.4.3')
  })

  it('asks themoviedb.org for the configuration, which needs no title', async () => {
    const net = answering({ status: 200, text: '{"images":{}}' })
    const check = await testConnection('tmdb', settings(SET_UP), net.fetch)

    expect(net.only().url).toContain('/configuration')
    expect(check.ok).toBe(true)
  })

  it('signs in to TheTVDB, carrying the subscriber PIN when there is one', async () => {
    const net = answering({ status: 200, text: '{"data":{"token":"a-token"}}' })
    const check = await testConnection('tvdb', settings({ ...SET_UP, tvdbPin: '1234' }), net.fetch)

    expect(net.only().method).toBe('POST')
    expect(net.only().url).toContain('/login')
    expect(JSON.parse(String(net.only().body))).toEqual({ apikey: 'tvdb-key', pin: '1234' })
    expect(check.ok).toBe(true)
  })

  it('signs in to OpenSubtitles without downloading anything', async () => {
    const net = answering({ status: 200, text: '{"token":"a-token"}' })
    const check = await testConnection('opensubtitles', settings(SET_UP), net.fetch)

    expect(net.only().url).toContain('login')
    expect(check.ok).toBe(true)
  })

  /*
   * The listing and not a translation. Three of the four places this can
   * point charge for a chat call, and a probe that costs money every time
   * somebody checks a setting is a probe nobody presses.
   */
  it('asks the translation endpoint to list its models, never to translate', async () => {
    const net = answering({ status: 200, text: '{"data":[{"id":"claude-sonnet-5-5"}]}' })
    const check = await testConnection('translation', settings(SET_UP), net.fetch)

    expect(net.only().url).toContain('/models')
    expect(net.only().method ?? 'GET').toBe('GET')
    expect(net.only().body).toBeUndefined()
    expect(check.ok).toBe(true)
    expect(check.detail).toContain('1 model')
  })

  it('asks the speech endpoint the same question, and sends no audio', async () => {
    const net = answering({ status: 200, text: '{"data":[]}' })
    const check = await testConnection('transcription', settings(SET_UP), net.fetch)

    expect(net.only().url).toBe('https://api.groq.com/openai/v1/models')
    expect(net.only().headers?.Authorization).toBe('Bearer asr-token')
    expect(net.only().body).toBeUndefined()
    expect(check.ok).toBe(true)
  })

  it('uses an endpoint somebody typed in place of the default', async () => {
    const net = answering({ status: 200, text: '{"data":[]}' })
    await testConnection(
      'transcription',
      settings({ ...SET_UP, subtitleTranscriptionEndpoint: 'https://speech.internal' }),
      net.fetch
    )
    expect(net.only().url).toBe('https://speech.internal/v1/models')
  })
})

describe('telling one failure from another', () => {
  it('says the key was refused, not that the service is down', async () => {
    const net = answering({ status: 401 })
    const check = await testConnection('radarr', settings(SET_UP), net.fetch)
    expect(check.ok).toBe(false)
    expect(check.detail).toContain('refused the key')
    expect(check.hint).toContain('API key')
  })

  /*
   * The one worth a sentence of its own. Something answered, so the host and
   * the port are right and the user is about to go and check them anyway.
   */
  it('says a 404 means the host is reachable and the path is not', async () => {
    const net = answering({ status: 404 })
    const check = await testConnection('sonarr', settings(SET_UP), net.fetch)
    expect(check.detail).toContain('not at that address')
    expect(check.hint).toContain('proxy')
  })

  it('calls a 5xx a fault at the service’s end', async () => {
    const net = answering({ status: 503 })
    const check = await testConnection('radarr', settings(SET_UP), net.fetch)
    expect(check.detail).toContain('503')
    expect(check.hint).toContain('starting up')
  })

  it('says a connection that never opened is a connection that never opened', async () => {
    const check = await testConnection('radarr', settings(SET_UP), async () => {
      throw new Error('connection refused')
    })
    expect(check.ok).toBe(false)
    expect(check.detail).toContain('connection refused')
    expect(check.hint).toContain('running')
  })

  /*
   * A 200 that is not JSON is a router login page or another service on the
   * same port. Reporting that as "Radarr answered" is the one answer that
   * would send somebody looking in entirely the wrong place.
   */
  it('refuses to call a 200 of something else a success', async () => {
    const net = answering({ status: 200, text: '<html><title>Sign in</title></html>' })
    const check = await testConnection('radarr', settings(SET_UP), net.fetch)
    expect(check.ok).toBe(false)
    expect(check.detail).toContain('was not Radarr')
    expect(check.hint).toContain('port')
  })

  it('says which half of an address-and-key pair is missing', async () => {
    const net = answering({ status: 200 })
    expect((await testConnection('radarr', settings({ radarrApiKey: 'k' }), net.fetch)).detail).toContain('address')
    expect((await testConnection('radarr', settings({ radarrUrl: 'http://x' }), net.fetch)).detail).toContain('key')
    expect(net.asked, 'and asks nothing, having nothing to ask with').toHaveLength(0)
  })

  it('uses the service’s own words when the service refused in its own words', async () => {
    const net = answering({ status: 401, text: '{}' })
    const check = await testConnection('tvdb', settings(SET_UP), net.fetch)
    expect(check.detail).toBe('TheTVDB did not accept that key.')
  })

  it('tells somebody running Whisper locally that there is nothing to connect to', async () => {
    const net = answering({ status: 200 })
    const check = await testConnection('transcription', settings({ transcriptionEngine: 'whisper-local' }), net.fetch)
    expect(check.ok).toBe(false)
    expect(check.hint).toContain('Advanced')
    expect(net.asked).toHaveLength(0)
  })

  it('tells somebody with an empty Ollama to pull a model', async () => {
    const net = answering({ status: 200, text: '{"models":[]}' })
    const check = await testConnection('translation', settings({ translationEngine: 'ollama' }), net.fetch)
    expect(check.ok).toBe(true)
    expect(check.hint).toContain('ollama pull')
  })
})

describe('what counts as set up', () => {
  it('needs both halves of an address-and-key service', () => {
    expect(connectionConfigured('radarr', settings({ radarrUrl: 'http://x' }))).toBe(false)
    expect(connectionConfigured('radarr', settings({ radarrApiKey: 'k' }))).toBe(false)
    expect(connectionConfigured('radarr', settings({ radarrUrl: 'http://x', radarrApiKey: 'k' }))).toBe(true)
  })

  it('needs all three of OpenSubtitles’, because signing in is the test', () => {
    expect(connectionConfigured('opensubtitles', settings({ openSubtitlesKey: 'k' }))).toBe(false)
    expect(
      connectionConfigured(
        'opensubtitles',
        settings({ openSubtitlesKey: 'k', openSubtitlesUsername: 'u', openSubtitlesPassword: 'p' })
      )
    ).toBe(true)
  })

  /*
   * The two the obvious rule gets backwards. Ollama is local and needs no
   * key, and is still reached over HTTP — so it is testable. Local Whisper
   * is a pair of files on this disk and is not a connection at all.
   */
  it('counts a keyless local Ollama as testable and local Whisper as not', () => {
    expect(connectionConfigured('translation', settings({ translationEngine: 'ollama' }))).toBe(true)
    expect(
      connectionConfigured('transcription', settings({ transcriptionEngine: 'whisper-local', subtitleTranscriptionCredential: 't' }))
    ).toBe(false)
  })

  /*
   * Everything but translation, and that exception is the shipped default
   * rather than an oversight: a fresh install points translation at Ollama
   * on this machine, which needs no key and so is testable immediately —
   * and a failed test is exactly how somebody finds out Ollama is not
   * running, which is the common case on a machine that has never had it.
   */
  it('counts nothing but the keyless local engine as set up on a fresh install', () => {
    expect(DEFAULT_SETTINGS.translationEngine).toBe('ollama')
    for (const id of EVERY_ID) {
      expect(connectionConfigured(id, settings()), id).toBe(id === 'translation')
    }
  })
})

describe('the policy every probe is held to', () => {
  /*
   * A diagnostic that throws is the one thing it must never do: it is
   * pressed precisely when something is wrong, and an exception out of here
   * reaches the user as a blank panel instead of an explanation.
   */
  it('never throws, whatever the transport does', async () => {
    const throwing = async (): Promise<HttpReply> => {
      throw new Error('the network went away')
    }
    for (const id of EVERY_ID) {
      const check = await testConnection(id, settings(SET_UP), throwing)
      expect(check.ok, id).toBe(false)
      expect(check.detail.length, id).toBeGreaterThan(0)
    }
  })

  it('never throws on a reply that is nonsense', async () => {
    const garbage = answering({ status: 200, text: 'not json, not anything' })
    for (const id of EVERY_ID) {
      const check = await testConnection(id, settings(SET_UP), garbage.fetch)
      expect(typeof check.ok, id).toBe('boolean')
    }
  })

  /** Every id in the registry is answered by something. */
  it('has a probe for every connection it lists', async () => {
    const net = answering({ status: 599 })
    for (const id of EVERY_ID) {
      const check = await testConnection(id, settings(SET_UP), net.fetch)
      expect(check.detail, id).not.toContain('no test for that connection')
    }
  })

  it('describes what each one asks, for the tooltip on its button', () => {
    for (const id of EVERY_ID) {
      expect(CONNECTIONS[id].asks.length, id).toBeGreaterThan(10)
      expect(CONNECTIONS[id].name.length, id).toBeGreaterThan(0)
    }
  })
})
