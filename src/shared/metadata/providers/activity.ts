/**
 * What Radarr and Sonarr have been *doing* with a file, as a way of
 * identifying it.
 *
 * The library call answers "which film is the file at this path?", and for an
 * arrival the answer is almost always no film at all. That is not a failure
 * of the match — it is the truth. The file has just landed in a download
 * folder; the service has not imported it; it is not in the library yet and
 * will not be for minutes or hours. Asking the library about it and taking
 * "no" for an answer means the one moment when this app most needs to know
 * what a file is, is the one moment nothing will say.
 *
 * But the service *does* know. It asked for that release by name, it is
 * watching the client fetch it, and when it finishes it writes a history
 * record saying what it was. Two places, both of them keyed by the name the
 * download client was given:
 *
 * - **the queue**, which carries what is being fetched right now along with
 *   how far it has got, and
 * - **the history**, which carries what was fetched recently, including
 *   everything that has left the queue since.
 *
 * Both are read-only. Nothing here imports, grabs, renames or deletes; every
 * request is a GET, and the service's own importing is none of this app's
 * business.
 */

import type { HttpReply, HttpRequest, MetadataMatch, MetadataQuery, ProviderProblem, ServiceCredential } from './types.js'
import { asArray, asRecord, asText, baseUrl, isProblem, readJson } from './types.js'
import { matchesByName } from './names.js'
import {
  SERVICE_NAME,
  episodeMatch,
  movieMatch,
  readQueue,
  type DownloadService
} from './queue.js'

/**
 * What a service says is happening to this download, in one line.
 *
 * Carried on the match so that a row in the arrivals list can say "Sonarr is
 * still downloading this" rather than only "Sonarr says this is episode 4".
 * The two are different news and the second on its own invites somebody to
 * act on a file that is still being written.
 */
export function describeState(service: DownloadService, state: string, title: string): string {
  const name = SERVICE_NAME[service]
  switch (state) {
    case 'downloading':
      return `${name} is still downloading “${title}”.`
    case 'failed':
      return `${name} reported this download as failed.`
    default:
      return `${name} has finished downloading “${title}”.`
  }
}

/* ------------------------------------------------------------------ *
 * The queue
 * ------------------------------------------------------------------ */

/**
 * Everything in the queue whose name is this file's.
 *
 * `claimFor` beside this picks one claim for the watcher, where the question
 * is whether to touch the file yet. This is the other question — what the
 * file *is* — so every covering claim that names something is handed back and
 * the caller takes the first.
 */
export function readQueueMatches(
  reply: HttpReply,
  service: DownloadService,
  query: MetadataQuery
): MetadataMatch[] | ProviderProblem {
  const claims = readQueue(reply, service)
  if (isProblem(claims)) return claims

  const matches: MetadataMatch[] = []
  for (const claim of claims) {
    if (!matchesByName(query.filePath, [claim.outputPath, claim.title])) continue
    if (!claim.match) continue
    matches.push({
      ...claim.match,
      filePath: query.filePath,
      note: describeState(service, claim.state, claim.title)
    })
  }
  return matches
}

/* ------------------------------------------------------------------ *
 * The history
 * ------------------------------------------------------------------ */

/**
 * The events that mean a download has arrived as a file: the release was
 * fetched, or the client's folder was imported. Every other kind of record
 * (grabs that never fetched, renames, deletions, failures) says something
 * about the library but not about where this file came from.
 *
 * The filter is client-side on the `eventType` string each record carries.
 * Radarr and Sonarr also take an `eventType` query parameter, but as an
 * integer enum whose values are not recorded here; guessing them would
 * silently return nothing.
 */
const DOWNLOAD_EVENTS = new Set([
  'grabbed',
  'downloadFolderImported',
  // A download imported by hand arrives as a folder import, under a name that
  // belongs to each service.
  'movieFolderImported',
  'seriesFolderImported'
])

/**
 * The recent history, newest first.
 *
 * Five hundred records rather than the default ten, for the same reason the
 * queue is asked for two hundred: a busy library turns over more than ten
 * records between two glances at a watch folder, and the ones that fell off
 * the end are exactly the downloads that have just finished — which is to say
 * the ones sitting in the watch folder right now.
 *
 * `include*` is what makes a record worth reading: without it the history
 * says a release name and an id, and the film or episode it was has to be
 * fetched one call at a time.
 */
export function historyRequest(
  service: DownloadService,
  credential: ServiceCredential
): HttpRequest | ProviderProblem {
  const base = baseUrl(credential.url)
  const name = SERVICE_NAME[service]
  if (!base) {
    return { problem: `No ${name} address.`, hint: 'Set one under Connections in Settings.', needsLogin: true }
  }
  if (!credential.apiKey) {
    return { problem: `No ${name} API key.`, hint: `Settings → General → Security in ${name}.`, needsLogin: true }
  }

  const query =
    service === 'radarr'
      ? 'page=1&pageSize=500&sortKey=date&sortDirection=descending&includeMovie=true'
      : 'page=1&pageSize=500&sortKey=date&sortDirection=descending&includeSeries=true&includeEpisode=true'

  return {
    url: `${base}/api/v3/history?${query}`,
    headers: { 'X-Api-Key': credential.apiKey, Accept: 'application/json' }
  }
}

/**
 * Every name one history record knows its download by.
 *
 * `sourceTitle` is the release as the indexer named it. `data` carries where
 * the client dropped it and where the service imported it to, under names
 * that differ between event types and between versions — so all of the ones
 * that have ever meant a path are read, and anything absent is simply absent.
 */
function namesInRecord(record: Record<string, unknown>): (string | undefined)[] {
  const data = asRecord(record.data)
  return [
    asText(record.sourceTitle),
    asText(data?.droppedPath),
    asText(data?.importedPath),
    asText(data?.outputPath),
    asText(data?.path),
    asText(data?.fileName)
  ]
}

/**
 * What the history says this file is.
 *
 * Newest first, and the first record that names something wins: a release
 * that was grabbed, failed, grabbed again and imported leaves four records,
 * and the most recent of them is the one that describes the file on disk.
 */
export function readHistory(
  reply: HttpReply,
  service: DownloadService,
  query: MetadataQuery
): MetadataMatch[] | ProviderProblem {
  const name = SERVICE_NAME[service]
  if (reply.status === 401) {
    return { problem: `${name} rejected the API key.`, hint: 'Check it under Connections in Settings.', needsLogin: true }
  }
  if (reply.status >= 400) return { problem: `${name} answered ${reply.status}.` }

  const body = readJson(reply, name)
  if (isProblem(body)) return body

  const root = asRecord(body)
  const rows = root ? asArray(root.records) : asArray(body)

  const matches: MetadataMatch[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    const record = asRecord(row)
    if (!record) continue
    // A record with no eventType is still read: an older or proxied install
    // may not send one, and dropping it would lose a real answer.
    const event = asText(record.eventType)
    if (event !== undefined && !DOWNLOAD_EVENTS.has(event)) continue
    if (!matchesByName(query.filePath, namesInRecord(record))) continue

    const match = service === 'radarr' ? movieMatch(record) : episodeMatch(record)
    if (!match || seen.has(match.id)) continue
    seen.add(match.id)
    matches.push({
      ...match,
      filePath: query.filePath,
      note: `${name} fetched this as “${asText(record.sourceTitle) ?? match.title}”.`
    })
  }
  return matches
}
