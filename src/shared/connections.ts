/**
 * Asking each service, right now, whether it answers — and saying why not.
 *
 * Settings could already tell you whether a box had something in it. It could
 * not tell you whether the something was right, and those are the two
 * questions people actually have: the address has a typo, the key was revoked
 * last month, the container is not running, the reverse proxy wants a path
 * prefix, the subscriber PIN belongs to a different account. Every one of
 * those reads in Settings as a service that is set up, and every one of them
 * shows up later as a file that did not get a poster or a subtitle, three
 * screens away from the field that caused it.
 *
 * So each connection gets a button that asks it. One request, the cheapest
 * one the service offers, with the credential that is in the boxes at that
 * moment.
 *
 * **What a probe is allowed to be.** The cheapest call that cannot succeed
 * without the whole chain working: address resolves, TLS is accepted, the
 * path is right, the credential is accepted. A status endpoint where there is
 * one, a sign-in where the service signs in, a model listing where there is
 * nothing else — never a search for a title, and never anything that costs
 * the user money or writes anything down. A probe that passes means the next
 * real request will reach the same place.
 *
 * **What it answers with.** `ProviderProblem`'s two fields, which the whole
 * app already speaks: what happened, and what to do about it. The providers
 * write far better refusals than anything invented here would be — "TheTVDB
 * did not accept that key" is theirs — so where a provider has a reply
 * reader, its words are used and not paraphrased.
 *
 * **Nothing here throws.** A probe is a diagnostic: a service that is down is
 * the answer, not an error. Every failure — no address, a refused key, a
 * connection that never opened, a body that is not JSON — comes back as a
 * check that did not pass, carrying whatever can be said about why.
 *
 * Nothing performs a request. The transport is handed in, the same way every
 * provider in this app is given one, so this file can be tested without a
 * network and the bridge keeps the single way out.
 */

import { ASR_SERVICES, asrService } from './subtitles/asr.js'
import { joinEndpoint, llmEngine, modelsRequest, readModels } from './subtitles/llm.js'
import { openSubtitles } from './subtitles/providers/opensubtitles.js'
import { metadataProviderById } from './metadata/providers/index.js'
import { credentialFor, isSetUp } from './metadata/credentials.js'
import { baseUrl } from './metadata/providers/types.js'
import { authHeader, readCredential, tmdbUrl } from './tmdb.js'
import { isProblem, type HttpReply, type HttpRequest, type ProviderProblem } from './providers/http.js'
import type { AppSettings } from './types.js'

export type ConnectionId =
  | 'radarr'
  | 'sonarr'
  | 'bazarr'
  | 'tmdb'
  | 'tvdb'
  | 'opensubtitles'
  | 'transcription'
  | 'translation'

export interface Connection {
  id: ConnectionId
  /** What the section calls it, so the button and the fields agree. */
  name: string
  /**
   * What the probe actually asks, in one line.
   *
   * Shown as the button's tooltip. People are reasonably wary of a button
   * that talks to a paid service, and "asks it to list its models" is the
   * answer to the question they are about to ask.
   */
  asks: string
}

export const CONNECTIONS: Record<ConnectionId, Connection> = {
  radarr: { id: 'radarr', name: 'Radarr', asks: 'Asks Radarr for its status, which needs the address and the key.' },
  sonarr: { id: 'sonarr', name: 'Sonarr', asks: 'Asks Sonarr for its status, which needs the address and the key.' },
  bazarr: { id: 'bazarr', name: 'Bazarr', asks: 'Asks Bazarr for its status, which needs the address and the key.' },
  tmdb: { id: 'tmdb', name: 'themoviedb.org', asks: 'Asks for the configuration, the one call that needs no title.' },
  tvdb: { id: 'tvdb', name: 'TheTVDB', asks: 'Signs in with the key and the PIN, which is the whole of the credential.' },
  opensubtitles: {
    id: 'opensubtitles',
    name: 'OpenSubtitles',
    asks: 'Signs in with the key, the username and the password. Nothing is downloaded.'
  },
  transcription: {
    id: 'transcription',
    name: 'Speech-to-text',
    asks: 'Asks the speech endpoint to list its models. No audio is sent and nothing is transcribed.'
  },
  translation: {
    id: 'translation',
    name: 'Translation',
    asks: 'Asks the endpoint to list its models. Nothing is translated, so nothing is spent.'
  }
}

/** What a test came back with. */
export interface ConnectionCheck {
  ok: boolean
  /** One line. On success, what answered; on failure, what went wrong. */
  detail: string
  /** What to do about it. Only ever set on a failure, and not always then. */
  hint?: string
}

/**
 * Whether there is anything to test yet.
 *
 * The button is drawn disabled rather than hidden when this is false: a
 * greyed button beside an empty box says "this is how you will check it",
 * where no button at all says nothing. The sentence under the fields already
 * explains what is missing, so this does not repeat it.
 *
 * For the two engine-backed rows it is a different question from "is a key
 * set" — a local Ollama needs none, and the local Whisper build is not a
 * connection at all.
 */
export function connectionConfigured(id: ConnectionId, settings: AppSettings): boolean {
  switch (id) {
    case 'translation': {
      const engine = llmEngine(settings.translationEngine)
      if (!engine) return false
      return !engine.needsKey || settings.subtitleTranslationCredential.trim() !== ''
    }
    case 'transcription': {
      // The local build runs no requests, so there is nothing here to test.
      if (settings.transcriptionEngine === 'whisper-local') return false
      return settings.subtitleTranscriptionCredential.trim() !== ''
    }
    case 'opensubtitles':
      return (
        settings.openSubtitlesKey.trim() !== '' &&
        settings.openSubtitlesUsername.trim() !== '' &&
        settings.openSubtitlesPassword.trim() !== ''
      )
    case 'bazarr':
      return settings.bazarrUrl.trim() !== '' && settings.bazarrApiKey.trim() !== ''
    default:
      // The three that are also naming providers answer out of the one
      // registry that knows which fields hold their credential.
      return isSetUp(id, settings)
  }
}

type Fetch = (request: HttpRequest) => Promise<HttpReply>

/** A failure in the shape everything here answers in. */
function failed(detail: string, hint?: string): ConnectionCheck {
  return { ok: false, detail, hint }
}

function fromProblem(problem: ProviderProblem): ConnectionCheck {
  return { ok: false, detail: problem.problem, hint: problem.hint }
}

/**
 * What a status code means when the body has nothing better to say.
 *
 * Deliberately short of inventing a diagnosis. 404 on a status endpoint is
 * very often a reverse proxy serving the wrong thing at that path, and
 * saying so is worth more than "not found" — but it is said as the likely
 * cause rather than as the finding, because a wrong port number looks
 * identical from here.
 */
function fromStatus(name: string, status: number): ConnectionCheck {
  if (status === 401 || status === 403) {
    return failed(`${name} refused the key.`, 'Check the API key, and that it belongs to this server.')
  }
  if (status === 404) {
    return failed(
      `${name} answered, but not at that address.`,
      'Something is listening, so the host and port are reachable. Check the rest of the address — a base path, or a proxy sending it somewhere else.'
    )
  }
  if (status >= 500) {
    return failed(`${name} answered ${status}, which is a fault at its end.`, 'Check that the service has finished starting up.')
  }
  return failed(`${name} answered ${status}.`)
}

/** Whatever went wrong below the reply: no route, no DNS, TLS, a refused socket. */
function fromThrow(name: string, error: unknown): ConnectionCheck {
  const why = error instanceof Error ? error.message : String(error)
  return failed(
    `Could not reach ${name}: ${why}`,
    'Check the address and that the service is running. A host name that resolves nowhere, a closed port and a certificate that is not trusted all look like this.'
  )
}

/**
 * Radarr, Sonarr and Bazarr: the three with a server of their own.
 *
 * One status endpoint each, which is what their own installers check. The
 * version comes back in the reply and is worth showing: it is the shortest
 * possible proof that the thing that answered is the thing that was meant,
 * and not a router's login page returning 200 to everything.
 */
async function manager(
  id: 'radarr' | 'sonarr' | 'bazarr',
  settings: AppSettings,
  fetch: Fetch
): Promise<ConnectionCheck> {
  const name = CONNECTIONS[id].name
  const url = baseUrl(
    id === 'radarr' ? settings.radarrUrl : id === 'sonarr' ? settings.sonarrUrl : settings.bazarrUrl
  )
  const key = (id === 'radarr' ? settings.radarrApiKey : id === 'sonarr' ? settings.sonarrApiKey : settings.bazarrApiKey).trim()
  if (!url) return failed(`No ${name} address.`, `Paste the address ${name} is served at, including the port.`)
  if (!key) return failed(`No ${name} key.`, `Copy the API key from ${name} under Settings → General.`)

  // Bazarr's own API is not versioned the way the *arrs' are, and it spells
  // the header differently; both are the provider's spelling, not a guess.
  const path = id === 'bazarr' ? '/api/system/status' : '/api/v3/system/status'
  const headers: Record<string, string> =
    id === 'bazarr'
      ? { 'X-API-KEY': key, Accept: 'application/json' }
      : { 'X-Api-Key': key, Accept: 'application/json' }

  try {
    const reply = await fetch({ url: `${url}${path}`, headers })
    if (reply.status >= 400) return fromStatus(name, reply.status)
    let version: string | undefined
    try {
      const body = JSON.parse(reply.text ?? '') as Record<string, unknown>
      const data = (body.data ?? body) as Record<string, unknown>
      const said = data.version ?? data.bazarr_version
      version = typeof said === 'string' ? said : undefined
    } catch {
      // A 200 that is not JSON is something else answering on that port —
      // a proxy's own page is the usual one, and it is not this service.
      return failed(
        `Something answered at that address, but it was not ${name}.`,
        'Check the port. A reverse proxy or another service on the same host answers like this.'
      )
    }
    return { ok: true, detail: version ? `${name} ${version} answered.` : `${name} answered.` }
  } catch (error) {
    return fromThrow(name, error)
  }
}

/**
 * themoviedb.org.
 *
 * `/configuration` is the one call that needs no title and no id, which
 * makes it the whole of the credential test and nothing else. The key and
 * the read access token go to different places in the request, and
 * `tmdbUrl`/`authHeader` already make that decision everywhere else.
 */
async function tmdb(settings: AppSettings, fetch: Fetch): Promise<ConnectionCheck> {
  const credential = readCredential(settings.tmdbCredential)
  if (!credential) {
    return failed('No themoviedb.org key.', 'Paste either an API key or a read access token; both work.')
  }
  try {
    const header = authHeader(credential)
    const reply = await fetch({
      url: tmdbUrl('/configuration', credential),
      headers: header ? { Authorization: header } : undefined
    })
    if (reply.status === 401) {
      return failed(
        'themoviedb.org did not accept that key.',
        'Check it against your account — an API key and a read access token are different strings, and either is fine here.'
      )
    }
    if (reply.status >= 400) return fromStatus('themoviedb.org', reply.status)
    return { ok: true, detail: 'themoviedb.org accepted the key.' }
  } catch (error) {
    return fromThrow('themoviedb.org', error)
  }
}

/**
 * The two that sign in, driven through their own `login`/`readLogin`.
 *
 * Signing in *is* the credential test for both, and both already write the
 * refusals for it — including the ones this could not guess at, like a
 * TheTVDB subscriber PIN that belongs to another account. Rewriting those
 * sentences here would be a second opinion that drifts.
 */
async function signIn(
  id: 'tvdb' | 'opensubtitles',
  settings: AppSettings,
  fetch: Fetch
): Promise<ConnectionCheck> {
  const name = CONNECTIONS[id].name
  const provider = id === 'tvdb' ? metadataProviderById('tvdb') : openSubtitles
  if (!provider?.login || !provider.readLogin) {
    return failed(`${name} cannot be tested from here.`)
  }

  const credential =
    id === 'tvdb'
      ? credentialFor(metadataProviderById('tvdb')!, settings)
      : {
          apiKey: settings.openSubtitlesKey.trim() || undefined,
          username: settings.openSubtitlesUsername.trim() || undefined,
          password: settings.openSubtitlesPassword.trim() || undefined
        }

  const request = provider.login(credential)
  if (isProblem(request)) return fromProblem(request)

  try {
    const answer = provider.readLogin(await fetch(request))
    if (isProblem(answer)) return fromProblem(answer)
    return { ok: true, detail: `${name} signed in.` }
  } catch (error) {
    return fromThrow(name, error)
  }
}

/**
 * The translation endpoint, asked to list its models.
 *
 * The listing rather than a one-word translation, for two reasons that point
 * the same way: a chat call costs money at three of the four places this can
 * point, and a listing proves the address and the key without depending on a
 * model name that may be wrong for a reason of its own. Somebody whose key
 * is fine and whose model is a typo should be told that by the model picker,
 * which reads this same call.
 */
async function translation(settings: AppSettings, fetch: Fetch): Promise<ConnectionCheck> {
  const engine = llmEngine(settings.translationEngine)
  if (!engine) return failed('No translation engine is chosen.', 'Choose one under Settings → Actions.')
  const key = settings.subtitleTranslationCredential.trim()
  if (engine.needsKey && key === '') {
    return failed(`No key for ${engine.name}.`, 'Paste the key for the service the engine points at.')
  }
  const endpoint = settings.subtitleTranslationEndpoint.trim() || engine.defaultEndpoint

  const request = modelsRequest({
    shape: engine.id,
    endpoint,
    model: settings.subtitleTranslationModel?.trim() || engine.defaultModel,
    apiKey: key || undefined
  })
  if (isProblem(request)) return fromProblem(request)

  try {
    const reply = await fetch(request)
    if (reply.status >= 400) return fromStatus(engine.name, reply.status)
    const models = readModels(engine.id, reply)
    if (isProblem(models)) return fromProblem(models)
    return {
      ok: true,
      detail:
        models.length > 0
          ? `${engine.name} answered with ${models.length} model${models.length === 1 ? '' : 's'}.`
          : `${engine.name} answered, but has no models to offer.`,
      hint: models.length === 0 && engine.id === 'ollama' ? 'Pull a model with `ollama pull`.' : undefined
    }
  } catch (error) {
    return fromThrow(engine.name, error)
  }
}

/**
 * The speech endpoint, asked the same question.
 *
 * Every service here is OpenAI-shaped — that is the whole of why there are
 * two of them rather than one — so one listing call covers both. The local
 * Whisper build is not a connection: it is two files on this disk, and
 * whether they are there is Advanced's business and already shown there.
 */
async function transcription(settings: AppSettings, fetch: Fetch): Promise<ConnectionCheck> {
  if (settings.transcriptionEngine === 'whisper-local') {
    return failed(
      'Whisper runs on this machine, so there is nothing to connect to.',
      'Where the binary and the model are is set under Settings → Advanced, which says whether it found them.'
    )
  }
  const service = asrService(settings.transcriptionEngine)
  if (!service) {
    return failed(
      'No speech-to-text service is chosen.',
      `Choose one under Settings → Actions: ${ASR_SERVICES.map((one) => one.name).join(' or ')}.`
    )
  }
  const key = settings.subtitleTranscriptionCredential.trim()
  if (key === '') return failed(`No key for ${service.name}.`, `Paste the API token from your ${service.name} account.`)
  const endpoint = settings.subtitleTranscriptionEndpoint.trim() || service.defaultEndpoint

  try {
    const reply = await fetch({
      url: joinEndpoint(endpoint, '/v1/models'),
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }
    })
    if (reply.status >= 400) return fromStatus(service.name, reply.status)
    return { ok: true, detail: `${service.name} accepted the token.` }
  } catch (error) {
    return fromThrow(service.name, error)
  }
}

/**
 * Ask one service whether it answers.
 *
 * The single entry point, so the bridge has one thing to call and the panel
 * one shape to render. An id nothing answers to is a failure rather than a
 * throw, for the same reason everything else here is.
 */
export async function testConnection(
  id: ConnectionId,
  settings: AppSettings,
  fetch: Fetch
): Promise<ConnectionCheck> {
  switch (id) {
    case 'radarr':
    case 'sonarr':
    case 'bazarr':
      return manager(id, settings, fetch)
    case 'tmdb':
      return tmdb(settings, fetch)
    case 'tvdb':
    case 'opensubtitles':
      return signIn(id, settings, fetch)
    case 'translation':
      return translation(settings, fetch)
    case 'transcription':
      return transcription(settings, fetch)
    default:
      return failed('There is no test for that connection.')
  }
}
