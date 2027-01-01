/**
 * The picture a file already in the library should come out carrying.
 *
 * The Arrivals conveyor does this for files on their way in; this is the same
 * thing for the half of the app where somebody picks files and presses
 * Repair. The ladder is `artworkFinder`'s and is not restated here — what is
 * here is the three things the Library has to decide for itself:
 *
 *   * **Which folder the neighbour rung reads.** The file's own parent
 *     folder, which for an episode under `Show/Season 02/` the finder walks
 *     up from on its own. Not the watch folder's series root: that is empty
 *     for everybody who has never switched Arrivals on, and rooting there
 *     would leave that rung permanently dead for them.
 *   * **Whether to look at all.** Not with the setting off, not for a file on
 *     its way to Matroska, and not for a file that already carries a picture
 *     — unless somebody ticked the box that says to replace it.
 *   * **Where the picture waits.** On disk beside the file, as one hidden
 *     file per *media file* — not per repair, and not per name without its
 *     extension — handed to the repair as a path and removed when that
 *     repair has ended, however it ended.
 *
 * Nothing here throws and nothing here is worth failing a repair over. Every
 * failure — no credential, a service that refuses, bytes that are not a
 * picture, a disk that will not take the temporary file — comes back as "no
 * picture", and the repair is queued exactly as it is queued today.
 */

import type { HostPaths, RepairHost } from '../host.js'
import type { MetadataMatch } from '../metadata/providers/types.js'
import type { HttpReply, HttpRequest } from '../providers/http.js'
import { guessEpisode } from '../tmdb.js'
import { effectiveMode } from '../mode.js'
import type { AppSettings, Job, MediaFile, MetadataEdit, ModeOverrides, RepairMode } from '../types.js'
import { artworkProviders } from './artwork-providers.js'
import { artworkFinder } from './artwork-source.js'
import { bareNumber, tagsOf } from './metadata.js'
import { isMp4Container } from './mp4-tags.js'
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
 * through here: a repair that was never queued, one that failed, and one
 * that was cancelled before it started.
 *
 * The app being shut down was on that list and did not belong there. This
 * is a Map in a window: quitting takes the Map and leaves the file, and the
 * hidden poster sat beside the film for good. It is on the list again now,
 * by the only route that can keep it there — `remember` writes the paths
 * down as they change and `sweepStagedPosters` clears them at the next
 * launch.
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
  /**
   * Whether a picture is already waiting at this path.
   *
   * Asked by a run over a selection before it stages anything, because the
   * answer is not "no" as often as it looks: somebody may have pasted a
   * picture on the metadata screen a moment ago and not saved it yet, or
   * saved it and be waiting behind a transcode for it to be written. Both
   * of those are a picture somebody chose, waiting at the name this run
   * would write over — and overwriting it would mux a neighbour's poster
   * into the file and report the file as having been given one.
   */
  spokenFor: (path: string) => boolean
}

export interface PosterStoreOptions {
  /**
   * Told the whole list every time it changes, so it can outlive the window.
   *
   * The comment above claims every exit from a staged picture passes through
   * this store, and lists the app shutting down among them. It did not: the
   * store is a Map, and quitting takes the Map and leaves the file. Writing
   * the list down is how that claim becomes true — `sweepStagedPosters`
   * clears it at the next launch, where every path on it is certainly an
   * orphan.
   *
   * The whole list rather than a change, because the consumer is a file and
   * a file is replaced rather than amended. Never awaited and never allowed
   * to throw: a list that could not be written is a leak, and a repair that
   * failed because of one is worse.
   */
  remember?: (paths: string[]) => void
}

export function posterStore(options: PosterStoreOptions = {}): PosterStore {
  /** Every picture written out and not yet removed, with how to remove it. */
  const staged = new Map<string, () => Promise<void>>()
  /** Which repair owns which picture. */
  const held = new Map<string, string>()

  function changed(): void {
    try {
      options.remember?.([...staged.keys()])
    } catch {
      /* the list is a safety net; failing to write it never fails a repair */
    }
  }

  function remove(path: string): void {
    const go = staged.get(path)
    staged.delete(path)
    for (const [id, owned] of held) if (owned === path) held.delete(id)
    if (go) void go().catch(() => undefined)
    changed()
  }

  return {
    keep(path, go) {
      staged.set(path, go)
      changed()
    },
    hold(jobId, path) {
      held.set(jobId, path)
    },
    noteJob(job) {
      if (!hasEnded(job.state)) return
      const path = held.get(job.id)
      if (path) remove(path)
    },
    drop: remove,
    spokenFor: (path) => staged.has(path)
  }
}

/**
 * Where a picture waits for the repair it was staged for.
 *
 * One hidden file beside the media, named after it, so that anything left
 * behind by a crash is obviously this app's and obviously about that film.
 * It is shared with the paste on the metadata screen deliberately: one name
 * per media file means one thing to clean up, whichever half of the app put
 * it there.
 *
 * **The whole file name, extension included.** It used to be the stem, on
 * the understanding that one film in one folder meant one repair — which
 * was true while a picture came from one file's own metadata screen and
 * stopped being true the moment a whole selection could be given artwork at
 * once. `Dune (2021).m4v` and `Dune (2021).mp4` are a shape this app ships
 * a duplicate finder for, and under the old name they waited on one file
 * between them: two repairs queued holding the same path, the first to end
 * took it away, and the second — a file with nothing wrong with it — was
 * reported as a red row. The extension is the thing that tells the two
 * apart, so the extension is in the name.
 */
export function stagedArtworkPathFor(filePath: string, kind: 'jpeg' | 'png', paths: HostPaths): string {
  const directory = paths.dirname(filePath)
  return paths.join(directory, `.${paths.basename(filePath)}.artwork.${kind === 'png' ? 'png' : 'jpg'}`)
}

/* ------------------------------------------------------------------ *
 * Finding one, and writing it down
 * ------------------------------------------------------------------ */

export interface LibraryArtworkDeps {
  /**
   * `kind` is here for one question and it is not about finding a picture:
   * a run over a selection has to know whether the films are on this machine
   * before it stages anything, because on another machine the only way a
   * picture goes in is a full rewrite. See `cannotWriteInPlace`.
   */
  host: Pick<RepairHost, 'kind' | 'list' | 'stat' | 'readRange' | 'paths' | 'writeFile' | 'remove'>
  settings: AppSettings
  /** The one way out to the network; the same one the lookup used. */
  fetch: (request: HttpRequest) => Promise<HttpReply>
  /** Where staged pictures are remembered, which outlives this batch. */
  store: PosterStore
  /**
   * The per-path repair modes, which the settings do not carry.
   *
   * Required rather than optional, and that is the point of it. The run
   * used to have no way to ask what mode a file was in — it had the
   * settings, and the overrides live apart from them — so it staged a
   * picture for a file in Report only and counted it as given, while the
   * repair it queued took the file's own mode and wrote nothing. A banner
   * that said a film had been given a picture it did not get.
   *
   * An optional field would have closed it only for the callers that
   * remembered. `{}` is a perfectly good value here; leaving it out is not.
   */
  overrides: ModeOverrides
}

export interface LibraryArtworkRequest {
  /** The file as it was just probed. */
  file: MediaFile
  /** What the repair will write, so a file on its way to Matroska is not asked about. */
  targetContainer: 'mp4' | 'mkv'
  /** The mode this repair will run in. Report mode writes nothing, including this. */
  mode: RepairMode
  /** What the plan was built with, for the season number and for `replaceArtwork`. */
  edits?: MetadataEdit
  /** What the batch lookup settled on, when it ran. The service rungs need it. */
  match?: MetadataMatch
  /**
   * How to find out, for a caller that has not looked the file up.
   *
   * Handed straight to the ladder, which calls it at most once and only if
   * a rung that needs a match is actually reached. The run over a selection
   * is the one caller that has this rather than a `match`: it would rather
   * not pay for a lookup, and whether it has to is the order's business and
   * not its own. See `ArtworkRequest.identify`.
   */
  identify?: () => Promise<MetadataMatch | undefined>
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
  const finder = artworkFinder({ host, settings, providers: artworkProviders(settings, deps.fetch) })

  return {
    async stage(request) {
      const { file, edits } = request
      /*
       * A picture already chosen, which outranks the ladder entirely.
       *
       * `artworkPath` is already set two ways: somebody pasted a picture on
       * the metadata screen, or a run over a selection resolved one and is
       * now queueing the repair to carry it in. Looking anyway would find a
       * neighbour's poster and the caller would write it over the answer
       * already settled — the one outcome nobody could want, and most
       * likely in exactly the case the paste exists for: a file with no
       * picture, in a folder whose neighbours have one that is wrong.
       *
       * The sentence it hands back says only that, because only that is
       * true of both. It reaches the batch log, and calling a picture the
       * run found a minute ago "pasted in by hand" was a false line in
       * somebody's record of what happened to their files.
       *
       * It is handed straight back rather than merely declined, because the
       * caller does two things with what this returns: it puts the path on
       * the edit, and it makes the repair the *owner* of the file, so that
       * the picture is removed when that repair ends. Declining would leave
       * the path on the edit and nobody owning the file.
       *
       * And it is first, before every other guard, for that second reason
       * alone. Report-only mode writes nothing and so stages nothing — but
       * this picture was written at paste time, before any run, and if this
       * returned nothing for it there would be no repair to clean it up and
       * the file would sit beside the film for good. Handing it back writes
       * nothing new and is the only thing that gives it an owner.
       */
      if (edits?.artworkPath) return { path: edits.artworkPath, from: 'a picture already chosen for this file' }
      if (!settings.artwork) return undefined
      /*
       * Matroska has no `covr` and no attached-picture disposition, so a file
       * on its way to one could not be given a picture wherever it came from.
       * Fetching one to throw away is a round trip for nothing.
       */
      if (request.targetContainer !== 'mp4') return undefined
      /*
       * Report-only mode promises that nothing is written. A hidden poster
       * beside somebody's film is a thing written, whatever becomes of it
       * afterwards, and the repair it was staged for is skipped the instant
       * it is queued — so there is nothing to stage it for either.
       */
      if (request.mode === 'report') return undefined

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

      const isEpisode = looksLikeEpisode(tags, file.fileName)

      const found = await finder
        .find({
          directory,
          stem,
          isEpisode,
          season,
          /*
           * Whose episode this is, where the file or the edit says. Under a
           * flat `TV Shows/` folder the season number alone would let a
           * neighbour from a different series answer, and a wrong poster is
           * worse than none. Absent, the rung behaves as it always did.
           */
          show: tags.show || guessEpisode(file.fileName)?.show,
          match: request.match,
          identify: request.identify,
          /*
           * The file sits in the folder the scan walks, and it is not one of
           * its own neighbours.
           *
           * When replacing, saying so is the whole of what "replace" means:
           * without it the scan finds the file's own picture and writes it
           * straight back.
           *
           * For a film it is said every time. The film rung matches by stem,
           * so the file is candidate zero on every film repair — read, found
           * to carry nothing, and moved past, which is one round trip over a
           * share for an answer already known. The episode rung has always
           * dropped it by name and this is the same rule.
           *
           * Said by name rather than by stem, because the stem does not
           * identify it: `Dune (2021).m4v` and `Dune (2021).mp4` sit beside
           * each other in a library this app ships a duplicate finder for,
           * and the one not being repaired is a real neighbour whose picture
           * belongs on the other.
           *
           * It is still left out for an episode that is not replacing, and
           * that is what keeps one scan shared across a whole season: the
           * episode cache key is the show and the season, so an exclusion
           * per file would be a scan per file. A film's key is its own stem
           * already, so saying it there shares nothing that was not already
           * unshared.
           */
          exclude: replace || !isEpisode ? file.path : undefined
        })
        .catch(() => undefined)
      if (!found || found.artwork.bytes.length === 0) return undefined

      /*
       * The path is handed back only once the bytes are actually in it. A
       * repair given a path to a file that is not there degrades to no
       * picture — which is correct — but handing one over before the write
       * would make that the normal case rather than the unlucky one.
       */
      const path = stagedArtworkPathFor(file.path, found.artwork.kind, host.paths)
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

/* ------------------------------------------------------------------ *
 * A whole selection at once
 * ------------------------------------------------------------------ */

/**
 * What became of one file in a run over a selection.
 *
 * Every answer the Library owes somebody who pressed the button but one,
 * and every one of them is known before anything is written — which is the
 * point of deciding them here rather than in the queue. A file this run
 * cannot answer for is never queued at all, so it is left exactly as it was
 * rather than queued for a repair that will report having done nothing, or
 * worse, copy the film to do it.
 *
 * The one that is not here, **no room beside the header**, cannot be: it is
 * the writer's, discovered while putting the bytes in, and it comes back on
 * the job the picture was handed to. See `ArtworkWrite` in `runner.ts`.
 *
 * `another-machine` and `not-in-place` are neither. They are refusals: the
 * file could take a picture, and this run will not give it one, because the
 * only way left to put it in is to write the whole film out again. One file
 * somebody has open may still be worth that, by hand, from the metadata
 * screen — it is a cost they chose and can watch finish. Four hundred files
 * chosen with one click is four hundred copies of a library this app is
 * only supposed to read, so the run stops before the queue rather than
 * after it. `tryArtworkOnly` in `runner.ts` is the thing that would
 * otherwise do it, and it is left alone for the single file's sake.
 *
 * Only `could-not-look` is a failure. `nothing-found` and `cannot-carry`
 * are ordinary answers about an ordinary file — the ladder had nothing to
 * say, or there is no slot in the container to say it into — and reporting
 * either as a fault would put a red mark against a file that plays
 * perfectly and is missing nothing but a picture. The two refusals are not
 * faults in the file either, and are not counted as ones; they carry a
 * `problem` of their own because, unlike the rest, there is something to
 * read and in one case something to change.
 */
export type ArtworkRunOutcome =
  /** A picture was found and written out; a repair will carry it in. */
  | 'given'
  /** The file already carries one. Nothing was asked and nothing was read. */
  | 'already-there'
  /**
   * A picture is already waiting beside it — pasted in, or staged for a
   * repair that has not run yet. Left alone: it is somebody's choice, and
   * writing over it would report a file as given a picture it did not get.
   */
  | 'spoken-for'
  /** The ladder had no answer. The file is untouched. */
  | 'nothing-found'
  /** Not an MP4: no `covr`, nowhere to put a picture. The file is untouched. */
  | 'cannot-carry'
  /**
   * This file, or a folder above it, is set to Report only. Nothing was
   * asked, nothing was staged and nothing will be queued.
   *
   * Report only means nothing is written into the file, and a hidden poster
   * staged beside it is a write. Pressing the button is the instruction, but
   * the instruction the file already carries is the narrower one and it is
   * the one that holds — exactly as `repairModeFor` has it for every other
   * path in the app.
   */
  | 'report-only'
  /**
   * The film is on another machine, where a repair only ever writes it out
   * again whole. Refused rather than queued. The file is untouched.
   */
  | 'another-machine'
  /**
   * Repairs are set to be written somewhere other than over the original, so
   * the picture could only go in as a copy of the film. Refused rather than
   * queued, and the one refusal somebody can undo from Settings.
   */
  | 'not-in-place'
  /** The one failure: this file could not be looked at. The rest still were. */
  | 'could-not-look'

/**
 * How each outcome is said, in one place.
 *
 * A `Record` over the union rather than a chain of comparisons, so that an
 * outcome added to the union fails to compile here instead of quietly going
 * unnamed in the sentence somebody reads — the same discipline `PLAN_FIELDS`
 * enforces on the plan. Written without a count of the members on purpose:
 * it read "a sixth outcome" while the union had eight, two of them added by
 * the release that left the number alone. The order is the order they are
 * counted in.
 */
export const ARTWORK_RUN_WORDS: Record<ArtworkRunOutcome, string> = {
  given: 'given a picture',
  'already-there': 'already had one',
  'spoken-for': 'already waiting on one',
  'nothing-found': 'nothing found',
  'cannot-carry': 'cannot carry one',
  'report-only': 'set to Report only',
  'another-machine': 'on another machine',
  'not-in-place': 'would have had to be copied',
  'could-not-look': 'could not be looked at'
}

/** The two outcomes that are this app declining to work, not a fact about the file. */
export type ArtworkRefusal = Extract<ArtworkRunOutcome, 'another-machine' | 'not-in-place'>

/**
 * Why each refusal happened, in the words somebody reads.
 *
 * Written once because it is said twice: on every row the run refused, which
 * is what a list of those rows shows, and once over the whole run, which is
 * where somebody actually reads it. Two copies of a sentence this long drift.
 *
 * Neither of them blames the file, because neither is the file's doing. One
 * says where somebody's library is and the other says what to change.
 */
export const ARTWORK_REFUSAL_WORDS: Record<ArtworkRefusal, string> = {
  'another-machine':
    'A repair on another machine only ever writes the whole film out again, and a picture is not worth ' +
    'copying a film for.',
  'not-in-place':
    'Repairs are set to be written somewhere other than over the original, so a picture could only go in as a ' +
    'copy of the whole film. Set Settings \u2192 Places \u2192 “Write repaired files” to “Replace the original” ' +
    'and run this again.'
}

/** Whether this outcome is one of the refusals, which are said apart from the rest. */
export function isArtworkRefusal(outcome: ArtworkRunOutcome): outcome is ArtworkRefusal {
  return outcome in ARTWORK_REFUSAL_WORDS
}

export interface ArtworkRunRow {
  path: string
  fileName: string
  outcome: ArtworkRunOutcome
  /** Completes "Taking the artwork from …". Only for `given`. */
  from?: string
  /** The picture waiting on disk, for the repair to be queued with. Only for `given`. */
  artworkPath?: string
  /**
   * Why this file was passed over, in words somebody can act on.
   *
   * Set on `could-not-look`, and on the two refusals — the rows that are not
   * an ordinary answer about an ordinary file. Nothing else carries one,
   * because for everything else `ARTWORK_RUN_WORDS` is already the whole of
   * what there is to say.
   */
  problem?: string
}

export interface ArtworkRunReport {
  /** One row per file the run reached, in the order it reached them. */
  rows: ArtworkRunRow[]
  /** True when it was asked to stop before it had looked at everything. */
  stopped: boolean
  /** How many of the selection it never reached, and so never touched. */
  notReached: number
}

/**
 * Go through a selection, find each file a picture, and say what happened.
 *
 * The whole of the resolving half of the Library's artwork button. It does
 * not write into anybody's film: it stages pictures beside them and hands
 * back what it staged, and the caller queues one artwork-only repair per
 * `given` row — the same repair, through the same writer, that one file
 * gets from the metadata screen.
 *
 * **One finder for the whole run**, which is the economy of the feature and
 * not a detail: a season of forty episodes shares one folder scan, so it
 * reads one neighbour between them rather than forty. Building it here,
 * once, is the only reason this function exists rather than the caller
 * looping over `libraryArtwork(...).stage`.
 *
 * **Bounded and interruptible**, because this library is on a share and the
 * window has gone unresponsive before. One file at a time, so exactly one
 * picture is ever in memory and each is on disk before the next is fetched;
 * `onProgress` after every file rather than a count at the end; and
 * `stopped` asked before every file, so pressing the button stops it within
 * one file rather than within a selection.
 *
 * Nothing here throws. A file that cannot be looked at is one row saying so
 * and a run that carries on, because the alternative — one unreadable file
 * ending a run over four hundred — is the failure mode this is for.
 */
export async function artworkForSelection(
  deps: LibraryArtworkDeps,
  files: readonly MediaFile[],
  options: {
    /** Called after each file, with how many have been looked at of how many. */
    onProgress?: (seen: number, total: number, row: ArtworkRunRow) => void
    /** Asked before each file. True stops the run where it stands. */
    stopped?: () => boolean
    /**
     * Who this file is, asked only when the ladder needs to know.
     *
     * Without it the run can only ever answer from the files next door:
     * every other rung asks a service *about a particular title*, and a
     * file nobody has identified has no title to ask about. For a selection
     * of distinct films that is the whole feature — `sameFilm` matches only
     * another edition of the same film, so distinct films have no
     * neighbours at all — and for a series whose first episode has no
     * picture yet it is the whole folder.
     *
     * Handed to the ladder rather than called here, so that *when* it is
     * worth asking follows `artworkOrder` and not this function's control
     * flow. It is called at most once per file, lazily, and a run whose
     * order has no service rung left in it never calls it at all.
     *
     * It must hand back a match **only when it is confident**. An uncertain
     * answer is `undefined` and the file stays `nothing-found`, because a
     * wrong poster written into somebody's film is worse than no poster.
     * `lookUpForRepair` already draws that line and is what the bridge
     * passes in.
     */
    identify?: (file: MediaFile) => Promise<MetadataMatch | undefined>
  } = {}
): Promise<ArtworkRunReport> {
  const rows: ArtworkRunRow[] = []
  /*
   * With the setting off, nothing: not a folder read, not a request, not a
   * row. Reported as "never reached" rather than as a selection of refusals,
   * because the run did not happen at all and a list of five hundred files
   * that were each individually declined says the opposite.
   */
  if (!deps.settings.artwork) return { rows, stopped: false, notReached: files.length }

  const picker = libraryArtwork(deps)
  let seen = 0
  for (const file of files) {
    if (options.stopped?.()) return { rows, stopped: true, notReached: files.length - seen }
    seen += 1
    const row = await oneFileInTheRun(deps, picker, file, options.identify)
    rows.push(row)
    /*
     * Outside this file's own `try`, and so needing one of its own.
     *
     * A listener that throws would otherwise come back out of here — which
     * the paragraph above says cannot happen — and take the caller's
     * cleanup with it, orphaning every picture staged so far beside
     * somebody's films. Somebody else's banner is not worth that, and a
     * run that has done its work is not failed by the reporting of it.
     */
    try {
      options.onProgress?.(seen, files.length, row)
    } catch {
      // Nothing. There is nowhere to report a failure to report.
    }
  }
  return { rows, stopped: false, notReached: 0 }
}

/**
 * Why a picture could not go into this film where it lies, if it could not.
 *
 * The two of `tryArtworkOnly`'s refusals that are the run's to know rather
 * than the file's: both are the same for every file in the selection, and
 * both mean the only way left to put a picture in is to write the whole film
 * out again. Asked before the ladder is walked, so that a file about to be
 * refused never has a hidden picture staged beside it for nothing.
 *
 * Two answers rather than one count, because they are different things to be
 * told: where somebody's library is, and a setting they can change.
 *
 * `tryArtworkOnly`'s other two conditions are not asked here because they
 * are about the file rather than the run. It wants an MP4, which is
 * `cannot-carry` in `oneFileInTheRun`; and it wants a plan that is the
 * picture and nothing else, which follows from that one, because the repair
 * this run queues is built by `analyzeEditOnly` out of an edit asking for a
 * picture and nothing else.
 */
function cannotWriteInPlace(deps: LibraryArtworkDeps): Pick<ArtworkRunRow, 'outcome' | 'problem'> | undefined {
  const refusal: ArtworkRefusal | undefined =
    deps.host.kind === 'remote'
      ? 'another-machine'
      : deps.settings.outputPlacement !== 'in-place'
        ? 'not-in-place'
        : undefined
  return refusal ? { outcome: refusal, problem: ARTWORK_REFUSAL_WORDS[refusal] } : undefined
}

/** One file's turn, which never throws however it goes. */
async function oneFileInTheRun(
  deps: LibraryArtworkDeps,
  picker: { stage: (request: LibraryArtworkRequest) => Promise<StagedArtwork | undefined> },
  file: MediaFile,
  identify?: (file: MediaFile) => Promise<MetadataMatch | undefined>
): Promise<ArtworkRunRow> {
  const where = { path: file.path, fileName: file.fileName }
  try {
    /*
     * Asked before anything is read, and separately from the ladder's own
     * two guards, because the answers are different sentences. `stage`
     * declines a Matroska file and a file that already has a picture with
     * the same silence, and somebody reading a list of four hundred rows
     * needs to know which of the two their file was.
     *
     * The container as well as the name it goes by, because the two
     * disagree — a file called `.mp4` whose bytes a probe reads as something
     * else is a real shape on a library this size — and it is the container
     * that decides whether there is a `covr` to write into. The name alone
     * let such a file through to a repair whose plan was not a header edit
     * at all, and that repair copied the film.
     */
    if (!isMp4Container(file.extension) || file.container !== 'mp4') return { ...where, outcome: 'cannot-carry' }
    if (coverArtStreams(file).length > 0) return { ...where, outcome: 'already-there' }
    /*
     * A picture already waiting at the name this would write over.
     *
     * The ladder has a guard for a picture somebody chose, and it cannot
     * fire here: it reads `edits.artworkPath`, and a run over a selection
     * has no edit to give it — the pasted picture is in the store, not in
     * anything this was handed. So the store is asked instead, which is
     * also the better question, because it is true of a paste nobody has
     * saved yet as well as one waiting behind a queue.
     *
     * Both kinds, because the name carries the picture's own extension and
     * this does not yet know what it would find.
     */
    const waiting = (['jpeg', 'png'] as const).map((kind) =>
      stagedArtworkPathFor(file.path, kind, deps.host.paths)
    )
    if (waiting.some((path) => deps.store.spokenFor(path))) return { ...where, outcome: 'spoken-for' }
    /*
     * And then whether this run may write a picture at all.
     *
     * After the three answers above, so that a file this run can already
     * answer for is reported as that answer: a selection that already had
     * its pictures reads as having had them, not as four hundred refusals.
     * Before the ladder, so that nothing is fetched or staged for a file
     * that is not going to be queued.
     *
     * Which is as narrow as it goes, and not as narrow as "the files it
     * would otherwise have given a picture to". Whether the ladder would
     * have found one is only knowable by asking, and asking is the cost
     * this refusal exists to avoid — so a file nothing would have been
     * found for is refused too, under a sentence about the run rather than
     * about that file.
     */
    const refusal = cannotWriteInPlace(deps)
    if (refusal) return { ...where, ...refusal }
    /*
     * And then this file's own mode, which is the last thing asked before
     * anything is fetched.
     *
     * Pressing the button is an instruction, and so is setting a file or a
     * folder to Report only. The narrower one holds, which is what
     * `repairModeFor` says on every other path in the app: report-only wins
     * over an explicit mode, because otherwise the setting is a suggestion.
     *
     * This used to be the other way round and only by accident. `stage` was
     * handed a literal `'safe-remux'`, so the ladder's own Report-only
     * guard could not fire here; the row came out `given` and the repair
     * the caller queued then took the file's real mode and wrote nothing.
     * Forty files in a Report-only folder were counted as given a picture
     * and none of them got one.
     *
     * Per file rather than once for the run, because an override is per
     * path: one episode set to Report only in a season that is not should
     * be the only one passed over.
     */
    if (effectiveMode(file.path, deps.overrides, deps.settings.defaultMode) === 'report') {
      return { ...where, outcome: 'report-only' }
    }
    /*
     * One walk of the ladder, with the lookup *inside* it.
     *
     * This used to be two: the ladder first with no match, which could only
     * answer from the neighbours, then a lookup, then the ladder again with
     * the answer. That worked exactly as long as the neighbours were first
     * by construction. Once the order became a setting it was a second
     * opinion about order living in this function, and it won: whatever
     * `artworkOrder` said, the folder was read first and the services came
     * after. Somebody who demoted the neighbours below Apple got the
     * neighbour's picture anyway, with the report saying so two clicks from
     * the setting that said otherwise.
     *
     * So the ladder is handed the *means* to identify rather than the
     * answer, and decides for itself whether the question is worth asking.
     * The economy that split bought is kept and made conditional on the
     * same setting: under the shipped order a season where one episode has
     * a picture still costs no lookups at all, because the walk returns at
     * the neighbour rung and never reaches one that needs a title. Put a
     * service first and it costs one, which is what asking for a service
     * first means.
     */
    const staged = await picker.stage({
      file,
      targetContainer: 'mp4',
      mode: 'safe-remux',
      identify: identify ? () => identify(file) : undefined
    })
    if (!staged) return { ...where, outcome: 'nothing-found' }
    return { ...where, outcome: 'given', from: staged.from, artworkPath: staged.path }
  } catch (error) {
    return { ...where, outcome: 'could-not-look', problem: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * The rows a repair is queued for, which is only ever the one kind.
 *
 * The run stages pictures and says what happened; the caller turns this list
 * into jobs. It lives here rather than in the Library's own callback so that
 * it can be tested without a window: the claim "a file this run refused is
 * never queued" is the whole of the Primary Directive on this path, and it
 * used to be pinned by grepping the renderer's source for the shape of a
 * filter expression — which reformatting breaks and a logic change does not.
 *
 * `artworkPath` as well as the outcome, because the two are set together and
 * a `given` row without one would queue a repair with no picture to carry.
 */
export function artworkRunQueued(report: ArtworkRunReport): ArtworkRunRow[] {
  return report.rows.filter((row) => row.outcome === 'given' && row.artworkPath !== undefined)
}

/**
 * The rows that are a failure, which is only ever the one kind.
 *
 * `ArtworkRunBanner` lists these, one line each, and it is the only list the
 * run has. The question that keeps being asked of this filter is whether the
 * two refusals belong in it, since they are the other rows carrying a
 * `problem` somebody can read. They do not, and the reason is what a list is
 * for rather than what a row contains.
 *
 * A refusal is run-wide by construction: `cannotWriteInPlace` asks where the
 * library is and where repairs are written, and neither is a fact about any
 * one file. It is asked last, after the three per-file answers, so a refused
 * run still reports its `already-there`, `spoken-for` and `cannot-carry`
 * rows one by one; everything the run had no answer for yet is refused,
 * including the files the ladder would have come back empty for, because
 * finding that out is the cost the refusal exists to avoid. Those rows
 * carry one sentence between them, identical on every one, so a line each
 * repeats that sentence as many times as there are files and says nothing
 * the count above them did not. It is said once for the run instead, in the
 * banner.
 *
 * `could-not-look` is the opposite: it is a file that could not be read, for
 * a reason the file carries, and over a library of this size the reasons do
 * not agree. Which files those were is the whole of the information, and
 * there is nowhere else to get it.
 *
 * The other five outcomes are ordinary answers about an ordinary file and
 * are not listed at all — see `ArtworkRunOutcome`.
 */
export function artworkRunProblems(report: ArtworkRunReport): ArtworkRunRow[] {
  return report.rows.filter((row) => row.outcome === 'could-not-look')
}

/**
 * What the run did, in one line, in the order the outcomes are declared.
 *
 * Empty outcomes are left out, so a run where every file was given a
 * picture says that and nothing else.
 */
export function describeArtworkRun(report: ArtworkRunReport): string {
  const counted = (Object.keys(ARTWORK_RUN_WORDS) as ArtworkRunOutcome[])
    .map((outcome) => ({ outcome, count: report.rows.filter((row) => row.outcome === outcome).length }))
    .filter((one) => one.count > 0)
    .map((one) => `${one.count} ${ARTWORK_RUN_WORDS[one.outcome]}`)
  if (counted.length === 0) return 'nothing was looked at'
  return counted.join(' · ')
}
