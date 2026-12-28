/**
 * The picture a file already in the library should come out carrying.
 *
 * The Arrivals conveyor does this for files on their way in; this is the same
 * thing for the half of the app where somebody picks files and presses
 * Repair. The ladder is `artworkFinder`'s and is not restated here — what is
 * here is the three things the Library has to decide for itself:
 *
 *   * **Where the ladder starts.** At the file's own parent folder, which for
 *     an episode under `Show/Season 02/` the finder walks up from on its own.
 *     Not at the watch folder's series root: that is empty for everybody who
 *     has never switched Arrivals on, and rooting there would leave the
 *     neighbour rung permanently dead for them.
 *   * **Whether to look at all.** Not with the setting off, not for a file on
 *     its way to Matroska, and not for a file that already carries a picture
 *     — unless somebody ticked the box that says to replace it.
 *   * **Where the picture waits.** On disk beside the file, as one hidden
 *     file per repair, handed to the repair as a path and removed when that
 *     repair has ended, however it ended.
 *
 * Nothing here throws and nothing here is worth failing a repair over. Every
 * failure — no credential, a service that refuses, bytes that are not a
 * picture, a disk that will not take the temporary file — comes back as "no
 * picture", and the repair is queued exactly as it is queued today.
 */

import type { RepairHost } from '../host.js'
import { parseImages, type ImageCandidate } from '../metadata/artwork.js'
import type { MetadataMatch } from '../metadata/providers/types.js'
import type { HttpReply, HttpRequest } from '../providers/http.js'
import { authHeader, guessEpisode, readCredential, tmdbUrl } from '../tmdb.js'
import type { AppSettings, ArtworkShape, Job, MediaFile, MetadataEdit } from '../types.js'
import { artworkFinder } from './artwork-source.js'
import { bareNumber, tagsOf } from './metadata.js'
import { looksLikeEpisode } from './naming.js'
import { coverArtStreams } from './tracks.js'

/* ------------------------------------------------------------------ *
 * Who owns a picture, and when it goes
 * ------------------------------------------------------------------ */

/** The states a job does not come back out of, so the picture it held can go. */
function hasEnded(state: Job['state']): boolean {
  return state === 'done' || state === 'failed' || state === 'cancelled' || state === 'skipped'
}

/**
 * Every picture written out for a repair, and nothing else.
 *
 * Separate from the finder because the two have different lives. A finder is
 * a batch's — its cache is what makes forty films in one folder read one
 * sibling — while a picture outlives the batch that staged it by as long as
 * its repair sits in the queue. The repair ends, the picture goes, and the
 * one rule is that there is no exit from a staged picture that does not pass
 * through here: a repair that was never queued, one that failed, one that was
 * cancelled before it started, and the whole app being shut down.
 */
export interface PosterStore {
  /** A picture has been written; this is now the thing that will remove it. */
  keep: (path: string, remove: () => Promise<void>) => void
  /** This repair owns it until it ends. */
  hold: (jobId: string, path: string) => void
  /** A job update: when it says the job has ended, the picture it held goes. */
  noteJob: (job: Job) => void
  /** Remove one picture now, whether or not a repair ever took it. Safe twice. */
  drop: (path: string) => void
}

export function posterStore(): PosterStore {
  /** Every picture written out and not yet removed, with how to remove it. */
  const staged = new Map<string, () => Promise<void>>()
  /** Which repair owns which picture. */
  const held = new Map<string, string>()

  function remove(path: string): void {
    const go = staged.get(path)
    staged.delete(path)
    for (const [id, owned] of held) if (owned === path) held.delete(id)
    if (go) void go().catch(() => undefined)
  }

  return {
    keep(path, go) {
      staged.set(path, go)
    },
    hold(jobId, path) {
      held.set(jobId, path)
    },
    noteJob(job) {
      if (!hasEnded(job.state)) return
      const path = held.get(job.id)
      if (path) remove(path)
    },
    drop: remove
  }
}

/* ------------------------------------------------------------------ *
 * Finding one, and writing it down
 * ------------------------------------------------------------------ */

export interface LibraryArtworkDeps {
  host: Pick<RepairHost, 'list' | 'stat' | 'readRange' | 'paths' | 'writeFile' | 'remove'>
  settings: AppSettings
  /** The one way out to the network; the same one the lookup used. */
  fetch: (request: HttpRequest) => Promise<HttpReply>
  /** Where staged pictures are remembered, which outlives this batch. */
  store: PosterStore
}

export interface LibraryArtworkRequest {
  /** The file as it was just probed. */
  file: MediaFile
  /** What the repair will write, so a file on its way to Matroska is not asked about. */
  targetContainer: 'mp4' | 'mkv'
  /** What the plan was built with, for the season number and for `replaceArtwork`. */
  edits?: MetadataEdit
  /** What the batch lookup settled on, when it ran. The database rung needs it. */
  match?: MetadataMatch
}

/** A picture waiting on disk for the repair that will be queued with it. */
export interface StagedArtwork {
  /** What goes into `MetadataEdit.artworkPath`. */
  path: string
  /** Completes "Taking the artwork from …". */
  from: string
}

export function libraryArtwork(deps: LibraryArtworkDeps): {
  stage: (request: LibraryArtworkRequest) => Promise<StagedArtwork | undefined>
} {
  const { host, settings, store } = deps

  /**
   * One finder for the life of this object, which is one batch.
   *
   * Its cache is the whole economy of the feature: a folder of forty films in
   * one series reads one sibling between them rather than forty.
   */
  const finder = artworkFinder({
    host,
    settings,
    ask: (path, shape) => askImages(path, shape),
    get: (url) => fetchImage(url)
  })

  /**
   * One TMDB images call, or nothing at all.
   *
   * Nothing is the answer to every way this can go wrong — no credential, a
   * key the service rejected, a service that is down — because a picture is
   * never worth failing a repair over.
   */
  async function askImages(path: string, shape: ArtworkShape): Promise<readonly ImageCandidate[]> {
    const credential = readCredential(settings.tmdbCredential)
    if (!credential) return []
    const header = authHeader(credential)
    try {
      const reply = await deps.fetch({
        url: tmdbUrl(path, credential),
        headers: header ? { Authorization: header } : undefined
      })
      if (reply.status >= 400) return []
      return parseImages(reply.text ?? '', shape)
    } catch {
      return []
    }
  }

  /** The picture itself, as bytes. Swallows its own failures, for the same reason. */
  async function fetchImage(url: string): Promise<Uint8Array | undefined> {
    try {
      const reply = await deps.fetch({ url, binary: true })
      if (reply.status >= 400) return undefined
      return reply.bytes && reply.bytes.length > 0 ? reply.bytes : undefined
    } catch {
      return undefined
    }
  }

  return {
    async stage(request) {
      const { file, edits } = request
      if (!settings.artwork) return undefined
      /*
       * Matroska has no `covr` and no attached-picture disposition, so a file
       * on its way to one could not be given a picture wherever it came from.
       * Fetching one to throw away is a round trip for nothing.
       */
      if (request.targetContainer !== 'mp4') return undefined

      /*
       * A file that already has a picture keeps it. Whoever put it there knew
       * something this does not, and a new one would replace it rather than
       * join it — so replacing is something to be asked for, by hand, for the
       * one file somebody is looking at.
       */
      const replace = edits?.replaceArtwork === true
      if (coverArtStreams(file).length > 0 && !replace) return undefined

      const directory = host.paths.dirname(file.path)
      const stem = host.paths.basename(file.path, host.paths.extname(file.path))
      const tags = { ...tagsOf(file), ...(edits?.tags ?? {}) }
      const numbered = bareNumber(tags.season_number ?? '')
      const season = /^\d+$/.test(numbered) ? Number(numbered) : guessEpisode(file.fileName)?.season

      const found = await finder
        .find({
          directory,
          stem,
          isEpisode: looksLikeEpisode(tags, file.fileName),
          season,
          match: request.match,
          /*
           * Only when replacing. The file sits in the folder the scan walks,
           * so without this it would find its own picture and write it back,
           * and "replace" would mean nothing at all. For every other repair
           * the file has no picture to find, and leaving this out is what
           * keeps one scan shared across a whole batch.
           */
          exclude: replace ? file.path : undefined
        })
        .catch(() => undefined)
      if (!found || found.artwork.bytes.length === 0) return undefined

      /*
       * The path is handed back only once the bytes are actually in it. A
       * repair given a path to a file that is not there degrades to no
       * picture — which is correct — but handing one over before the write
       * would make that the normal case rather than the unlucky one.
       */
      const path = host.paths.join(directory, `.${stem}.artwork.${found.artwork.kind === 'png' ? 'png' : 'jpg'}`)
      try {
        await host.writeFile(path, found.artwork.bytes)
      } catch {
        return undefined
      }
      store.keep(path, () => host.remove(path))
      return { path, from: found.from }
    }
  }
}
