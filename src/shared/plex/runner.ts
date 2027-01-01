/**
 * Executing repair plans.
 *
 * Each job writes to a temporary file beside its destination and is only
 * promoted into place after ffmpeg exits cleanly *and* the result re-probes
 * successfully. A failed or cancelled job leaves the original untouched.
 */

import { newId } from '../ids.js'
import { formatTaken } from '../time.js'
import { begin, setFact, timed, trace } from '../trace.js'
import type {
  AnalysisResult,
  AppSettings,
  EncoderCapabilities,
  Job,
  JobOutcome,
  JobLogLevel,
  JobMetrics,
  JobPhase,
  JobStage,
  MediaFile,
  MetadataEdit,
  RepairMode,
  SubtitleStream,
  TrackPlanChange
} from '../types.js'
import type { RepairHost } from '../host.js'
import { FfmpegError, runFfmpeg } from './ffmpeg-run.js'
import { adviseOnMuxerRefusal, nameStreamsIn, type OutputStream } from './ffmpeg-streams.js'
import { ProbeError, probeFile } from './probe.js'
import {
  type HeaderUndo,
  sniffArtwork,
  tagsFromRecord,
  undoHeaderWrite,
  writeArtwork,
  writeFreeformRecord,
  writeHeader
} from './itunes-atoms.js'
import { FFMPEG_ACCESS_DENIED, accessDeniedMessage, isAccessDenied, refusedPath } from './access.js'
import { HANDLER_NAMES } from './tracks.js'
import { withQueuedOrder } from '../jobs.js'
import { QtFaststartError, runQtFaststart } from './qt-faststart.js'
import { indexMoveMismatch, isIndexMoveOnly } from './faststart.js'
import {
  buildMp4TagsCommand,
  canWriteWithMp4Tags,
  isArtworkEditOnly,
  isMp4Container,
  isTagEditOnly
} from './mp4-tags.js'
import {
  buildRepairCommand,
  buildSubtitleReadCommand,
  buildSubtitleReadCommands
} from './command.js'
import { listenForSpeech } from '../subtitles/audio.js'
import { classifySubtitleIdentities } from './subtitle-kind.js'
import { rememberSubtitleIdentity } from './subtitle-identity-cache.js'
import { trackChangePhrases } from './track-changes.js'
import { decodeSubtitleBytes, formatSrt, parseCues, type Cue } from '../subtitles/cues.js'
import { analyseSync, applySync } from '../subtitles/sync.js'
import {
  PromoteError,
  SCRATCH_REFUSAL,
  chooseScratch,
  workingFolder,
  cloneToBackup,
  discardTemporary,
  isInBackupFolder,
  promoteFromScratch,
  promoteOutput,
  redirectOutput,
  resolveOutput,
  hex12,
  scratchPathFor,
  temporaryPathFor,
  uniquePath,
  type Promoted
} from './output.js'
import { outputProblem } from './verify.js'
import { Gate, TaskQueue } from './queue.js'
import { CopyRates, adviseCopyBack, type CopyBackAdvice, type CopyRate } from './copy-back.js'
import { REFUSAL_REASON, inPlaceVerdict } from './inplace.js'
import { matroskaPatchesFor, readMatroskaTracks } from './mkv-patch.js'
import { explainProblem } from './naming.js'
import { tagsOf } from './metadata.js'
import { analyzeFile } from './analyze.js'
import { blockingFindings } from './blocked.js'
import { isStaleTemporary } from '../temporary.js'
import type { BackupRecord } from '../backups.js'
import { languageForContainer, languageName, sameLanguage } from '../languages.js'
import { applyPatches, packLanguage, readMp4Tracks, revertPatches, type BytePatch } from './mp4-patch.js'
import { TVDB_CREDIT_LINE, creditsTvdb } from '../metadata/credit.js'
import type { MetadataMatch } from '../metadata/providers/types.js'

export interface RunnerBinaries {
  ffmpegPath: string
  ffprobePath: string
  /** Moves an MP4's index in one pass, when that is the whole repair. */
  qtFaststartPath?: string
  /** Writes tags without rewriting the file; optional. */
  mp4tagsPath?: string
  /** Converts Dolby Vision profile 7 to 8.1; optional. */
  doviToolPath?: string
}

/**
 * What the lookup on the way into the queue settled.
 *
 * The search itself happens before the job exists — it has to, because what it
 * finds is what the name is worked out from — so the job would otherwise have
 * no account of the most consequential thing that happened to it. This is that
 * account, and it is written into the log whether the lookup worked or not.
 * See `auto-metadata`.
 */
export type LookupNote =
  | {
      found: true
      label: string
      why: string
      asked: string
      /**
       * The answer itself, carried only so the log can say who gave it.
       *
       * `label` is a service's own words — for an episode it ends in that
       * service's episode title — and this is the one path on which nobody
       * opens a screen that could carry the credit beside it. So the match
       * comes with the note and `creditsTvdb` reads the provider off it, the
       * same question every other surface asks. Nothing else here reads it.
       *
       * Required, although nothing would break if it were missing — which is
       * exactly the problem. A note built without it credits nobody and says
       * nothing about having done so, so the next caller to construct one of
       * these would have to remember a licence term unprompted. This way the
       * compiler remembers instead: `found: true` means an answer was had,
       * and an answer that cannot be shown to the type system cannot be shown
       * to a person either.
       */
      match: MetadataMatch
    }
  | { found: false; problem: string; asked: string }

/**
 * What became of a picture offered to a header that is already in place.
 *
 * Four answers, because there are four and collapsing any of them put a
 * benign result under a hopeless heading:
 *
 *   * `already-there` — the file carries that exact image byte for byte,
 *     which is the thing that was asked for.
 *   * `no-room` — the picture will not fit beside the header, and only a
 *     rewrite of the whole film could make room. Nothing is wrong with the
 *     file; it simply has nowhere to put a poster. This is the one answer
 *     the run over a selection cannot work out in advance — the other three
 *     it reports for itself, before anything is written — so it is carried
 *     from here, which is where it is discovered.
 *   * `not-written` — the only one that is a fault: the picture has gone,
 *     is empty, is not an image, or the header would not take a write.
 *
 * `ARTWORK_ROW` is the single reading of this, and a fifth answer fails to
 * compile there until it has been classified — the discipline `PLAN_FIELDS`
 * enforces on the plan, for the same reason.
 */
type ArtworkWrite = 'written' | 'already-there' | 'no-room' | 'not-written'

/**
 * How each answer is reported on a repair whose whole content was a picture.
 *
 * Which is the whole of this table's reach, and the thing to hold on to when
 * reading it. A picture that rides along with other work — `tryInPlace`,
 * `tryTagsOnly` — never comes near these rows: both of those discard what
 * `putArtworkInPlace` returned and report on the work they did, so a poster
 * cannot fail a repair that had anything else in it. That is the rule, and
 * it is kept where the return value is thrown away rather than here.
 *
 * Here there was nothing else. So `not-written` is `blocked`, and that is
 * not the rule being broken: the one thing asked for did not happen, and a
 * repair that did nothing it was asked to do has to say so.
 *
 * The other three are not that, and the distinction is the reason for the
 * table. A picture that did not fit leaves a file that plays, needs nothing
 * and is missing only a poster, and a red "nothing can fix this" over it
 * would be saying something false about the film. The row's own sentence,
 * and the line in the log beneath it, say what actually happened; the
 * heading only has to stop saying something false.
 *
 * `whenRenamed` is the same sentence for a repair that also gave the file
 * its new name, and it is required rather than optional on purpose. Two of
 * these say "the file is unchanged", which is a claim about the bytes and
 * reads as a lie the moment "renamed to …" is appended to it — the row came
 * out as "the file is unchanged; renamed to The Show S1E2 - Episode 2.m4v",
 * a sentence arguing with itself, on the commonest file in this library: one
 * that is misnamed and has no padding behind its header. An optional field
 * would have let the next answer default quietly into the same hole, which
 * is the thing this `Record` exists to prevent; where the wording needs no
 * change it is written out again and said so.
 */
const ARTWORK_ROW: Record<ArtworkWrite, { what: string; whenRenamed: string; outcome: JobOutcome }> = {
  written: {
    // Claims nothing about the name, so it stands as it is.
    what: 'artwork written in place — nothing copied',
    whenRenamed: 'artwork written in place — nothing copied',
    outcome: 'repaired'
  },
  'already-there': {
    // "Nothing to write" is about the picture, not about the file.
    what: 'the file already carried this picture — nothing to write',
    whenRenamed: 'the file already carried this picture — nothing to write',
    outcome: 'already-right'
  },
  'no-room': {
    what: 'no room beside the header for a picture; the file is unchanged',
    whenRenamed: 'no room beside the header for a picture; nothing was written into the file',
    outcome: 'already-right'
  },
  'not-written': {
    what: 'no artwork written; the file is unchanged',
    whenRenamed: 'no artwork written; nothing was written into the file',
    outcome: 'blocked'
  }
}

export interface EnqueueOptions {
  result: AnalysisResult
  settings: AppSettings
  mode: RepairMode
  caps?: EncoderCapabilities
  scanRoot?: string
  /** Set when the plan asked to be identified first. See `LookupNote`. */
  lookup?: LookupNote
  /**
   * What the plan was built with besides the file and the settings: a hand
   * edit, or the tags a lookup found. Needed only so the plan can be built
   * again without its video re-encode (see `enqueue`) and come out the same
   * in every other respect.
   */
  edits?: MetadataEdit
}

/**
 * A piece of work that is not a repair, queued the same way.
 *
 * The queue is not a repair queue by nature — it is a list of long things to
 * do to one person's files, one or two at a time, with somewhere to watch
 * them and a way to stop them. Transcribing a film's audio is exactly that
 * and was none of it: it ran inside a dialog, so starting a second one took
 * the first one's screen away and dropped its result on the floor.
 *
 * The work itself stays where it already lives — the bridge owns the subtitle
 * workshop — and only the running of it comes here. So this takes a function
 * rather than a description: the runner provides the slot, the row, the log,
 * the progress and the abort, and knows nothing about subtitles.
 */
export interface TaskJobOptions {
  /** The film it is about; the row is named after it. */
  sourcePath: string
  kind: 'subtitle'
  /** The line under the film's name: "Transcribing the audio". */
  what: string
  /** What goes in the log the moment it is queued. */
  detail?: string
  run: (context: TaskContext) => Promise<TaskResult>
}

export interface TaskContext {
  signal: AbortSignal
  /** Where it has got to, in its own words, with a fraction where there is one. */
  report: (progress: { step?: string; fraction?: number }) => void
  log: (level: JobLogLevel, text: string, detail?: string) => void
}

export interface TaskResult {
  /** The one line the row ends on. */
  message: string
  /** The file that was written, when one was, so the row can be re-read. */
  path?: string
  /** Defaults to `repaired`: something in the file changed. */
  outcome?: JobOutcome
}

export type JobListener = (job: Job) => void

/** What the copies back are doing, and what the link has said about it. */
export interface CopyBackReport {
  /** How many may run at once. */
  width: number
  /** How many are running. */
  running: number
  /** How many finished repairs are waiting their turn. */
  waiting: number
  /** How many files run at once, which caps the width. */
  ceiling: number
  rates: CopyRate[]
  totalWaitMs: number
  howManyWaited: number
  advice?: CopyBackAdvice
}

/**
 * A batch of repairs on its way into the queue.
 *
 * Queueing is not instant. Every file is re-probed first so its plan reflects
 * today's settings rather than whatever was true when it was scanned, and on a
 * remote host that is a round trip each — a few hundred files take a while to
 * all arrive. Cancelling during that stretch has to stop the arrivals too, or
 * the queue fills back up behind the click.
 */
export interface QueueBatch {
  /** Checked between files; once true, the caller stops adding. */
  readonly cancelled: boolean
  /** Done adding, whether it finished or was stopped. */
  finish(): void
}

/** What the subtitle pass needs from whoever called it. */
interface RetimeOptions {
  /**
   * The folder its working files go in — the scratch folder when a repair
   * has one, and the folder the repaired file is being written to otherwise.
   *
   * A parameter and not a thing the pass works out, because the two callers
   * answer it differently and neither answer is "beside the film". The film's
   * own folder may be read-only, and on this app's reason for existing it is.
   */
  workingDirectory: string
  /**
   * Where the repaired file ends up — `outputPath`, which is the path the
   * next probe of this film will use.
   *
   * The classifier writes its verdicts down against this and not against
   * the file it read them out of. On the common repair the two are the same
   * string. Where they differ — a rename, or an output folder of its own —
   * keying on the source would file the answers under a path nothing will
   * ever probe again, and the read would be wasted on exactly the repairs
   * that move a file. A repair that then fails leaves an entry under a path
   * the film never reached, which nothing looks up and the next attempt
   * re-reads: a miss, never a wrong answer.
   */
  destinationPath: string
  /**
   * Read the words and do nothing else, for a caller with no mux to feed a
   * retimed track to. See the note where it is read.
   */
  wordsOnly?: boolean
}

/** Whether this path is an MP4, which is the only container these atoms exist in. */
function toMp4Container(path: string, host: { paths: { extname: (path: string) => string } }): boolean {
  return isMp4Container(host.paths.extname(path))
}

export class RepairRunner {
  private readonly queue: TaskQueue
  /**
   * One copy back to a destination at a time, however many repairs run.
   *
   * The concurrency setting is about how many files are read and muxed at
   * once, and several of those coexist well: they are mostly reading, and a
   * share serves reads to several callers better than it serves one. The
   * copy at the end is the opposite — all write, all to the same place — and
   * two at once make a disk seek between two streams and a share split its
   * upstream in half, so both land later than they would have done in turn.
   */
  private readonly copyGate = new Gate()
  /**
   * What the copies back achieved, by how many ran at once.
   *
   * Kept for the life of the runner rather than per batch: the question it
   * answers — does this destination go faster with two streams or one — is
   * about the link, and the answer from the last ten films is the best
   * evidence about the next one.
   */
  private readonly copyRates = new CopyRates()
  /** How many files run at once, which is the most copies there could be. */
  private concurrency: number
  private readonly jobs = new Map<string, Job>()
  private readonly batches = new Set<{ cancelled: boolean }>()
  /**
   * The working files each running job owns, beyond the one beside its
   * destination that can be worked out from the job itself.
   *
   * A scratch folder puts them somewhere a scan would never think to look,
   * and somewhere another job's sweep could otherwise take them: the quiet
   * period protects a file that is being written, but not one that has been
   * written and is now being read or copied, which on a slow link is longer
   * than the quiet period with the file untouched throughout.
   */
  private readonly writingTo = new Map<string, Set<string>>()

  /**
   * Writes this job has already had refused, before ffmpeg was asked.
   *
   * The backup and the in-place edit both fail softly — each has a fallback,
   * and taking it is the right thing to do when the refusal was about the one
   * file. When the folder is the problem the fallback fails too, and what was
   * learned on the way there is exactly what says why. Kept per job and
   * dropped with the rest of the job's working state.
   */
  private readonly refused = new Map<string, string[]>()

  /** Remember a refused write, for the message if everything else fails too. */
  private noteRefusal(id: string, error: unknown): void {
    const text = error instanceof Error ? error.message : String(error)
    if (!isAccessDenied(text)) return
    this.refused.set(id, [...(this.refused.get(id) ?? []), text])
  }

  /**
   * The retimed subtitle tracks each running job has written, by job.
   *
   * They are inputs to the mux and have to outlive the pass that made them,
   * so the pass cannot remove them and nothing else knew they existed: every
   * repair that retimed a subtitle left a `track-N.srt` and the folder round
   * it behind for good. The job owns them from the moment the pass hands
   * them over, and `sweepRetimed` takes them away however the repair ends.
   */
  private readonly retimedFiles = new Map<string, readonly string[]>()

  /**
   * Remove the retimed tracks once the mux has had them, and the folder.
   *
   * Called from `execute`'s `finally` rather than from anywhere inside the
   * repair, because every way out of a repair ends here: the file promoted,
   * ffmpeg refusing, the Dolby Vision conversion throwing before the mux was
   * ever built, a cancel. The mux is the only thing that reads these, and by
   * the time the repair has returned it has either read them or will never
   * run.
   *
   * The folder is taken from the files themselves rather than carried
   * separately, so there is one fact to keep true instead of two. It is
   * removed only if it comes away empty, which it will not if something
   * failed to delete — and leaving a folder holding somebody's retimed
   * subtitles is the right way to fail.
   */
  private async sweepRetimed(jobId: string): Promise<void> {
    const files = this.retimedFiles.get(jobId)
    this.retimedFiles.delete(jobId)
    if (!files || files.length === 0) return
    const folders = new Set<string>()
    for (const path of files) {
      folders.add(this.host.paths.dirname(path))
      // Traced rather than swallowed, for the same reason the pass traces
      // its own removals: a file left beside somebody's film is invisible
      // until there are a thousand of them.
      await this.host.remove(path).catch((error: unknown) => {
        trace('job', `could not remove ${path}: ${String(error)}`, { ref: jobId })
      })
    }
    for (const folder of folders) {
      await this.host.removeEmptyDirectory(folder).catch(() => undefined)
    }
  }

  /** Say that a job owns a working file, so nothing else sweeps it away. */
  private claim(id: string, path: string): void {
    const owned = this.writingTo.get(id) ?? new Set<string>()
    owned.add(path)
    this.writingTo.set(id, owned)
  }

  constructor(
    private binaries: RunnerBinaries,
    concurrency: number,
    private readonly onUpdate: JobListener,
    /** The machine the files are on; this one unless remote mode is set. */
    private host: RepairHost
  ) {
    this.queue = new TaskQueue(concurrency)
    this.concurrency = concurrency
  }

  /**
   * The temporary files of repairs that are queued or running, which a scan
   * must not mistake for leftovers.
   *
   * A queued job has not chosen yet, so its path beside the destination is
   * the answer; a running one may have been sent to a scratch folder instead,
   * and says so. Both are listed — naming a file that is not there costs
   * nothing, and missing one that is would have a scan delete a repair that
   * is still being written.
   */
  activeTemporaryPaths(): Set<string> {
    const paths = new Set<string>()
    for (const job of this.jobs.values()) {
      if (job.state !== 'queued' && job.state !== 'running') continue
      paths.add(temporaryPathFor(job.outputPath, this.host))
      for (const owned of this.writingTo.get(job.id) ?? []) paths.add(owned)
    }
    return paths
  }

  /**
   * Sweep a scratch folder of files that no repair owns any more.
   *
   * The library's own leftovers turn up in a scan, because they sit among the
   * films. A scratch folder is somewhere else entirely and nothing would ever
   * look in it — so a crash during a repair would leave a full-size file
   * there for good, and a few of those fill the fast disk the folder was
   * chosen for. This runs before a repair uses the folder, which is the one
   * moment the folder is certainly worth the look.
   */
  private async sweepScratch(id: string, directory: string): Promise<void> {
    try {
      const entries = await this.host.list(directory)
      const paths = entries
        .filter((entry) => !entry.isDirectory)
        .map((entry) => this.host.paths.join(directory, entry.name))
      for (const { path } of await this.sweepTemporaries(paths)) {
        this.log(
          id,
          'info',
          `Removed a leftover file from the scratch folder: ${this.host.paths.basename(path)}`,
          'A repair that never finished wrote it. Nothing has touched it since, and no repair running ' +
            'now owns it, so it was taking up room for nothing.'
        )
      }
    } catch {
      /* housekeeping; a folder that cannot be listed is not a failed repair */
    }
  }

  /**
   * Remove the leftovers in a list of paths, and say what was got back.
   *
   * The same rule `sweepScratch` applies, which is why that function is now
   * written in terms of this one: a name only this app gives, nothing this
   * app is writing right now, and nothing touched inside the quiet period —
   * that last one because another session, or another machine on the share,
   * may be part-way through writing it.
   *
   * It exists separately because the scratch folder is not the only place a
   * leftover lands. A repair that is not written through one writes beside
   * the destination, where the leftover sits among the films, and the thing
   * that walks the films is the library scan. `runScan` has always picked
   * them out of its own results — they carry a media extension, so they
   * would otherwise be listed as library files — and removing them is a
   * callback it is handed. The Tauri port carried the declaration over
   * without anything to supply it, so for every release since, the scan has
   * recognised every leftover and removed none.
   *
   * Never throws: a file that cannot be read or cannot be removed is left
   * where it is and not reported as got back.
   */
  async sweepTemporaries(paths: readonly string[]): Promise<{ path: string; bytes: number }[]> {
    const active = this.activeTemporaryPaths()
    const now = Date.now()
    const cleaned: { path: string; bytes: number }[] = []
    for (const path of paths) {
      const stat = await this.host.stat(path).catch(() => undefined)
      if (!stat || stat.isDirectory) continue
      if (!isStaleTemporary(path, stat.modifiedMs, now, active)) continue
      try {
        await this.host.remove(path)
      } catch {
        continue
      }
      cleaned.push({ path, bytes: stat.sizeBytes })
    }
    return cleaned
  }

  /** Told about every backup a repair makes, so it can be expired later. */
  onBackup?: (record: BackupRecord) => void

  private noteBackup(path: string, original: string, clone = false): void {
    try {
      this.onBackup?.({ path, original, createdAt: Date.now(), host: this.host.label, ...(clone ? { clone } : {}) })
    } catch {
      /* the record is housekeeping; it never fails a repair */
    }
  }

  setBinaries(binaries: RunnerBinaries): void {
    this.binaries = binaries
  }

  setHost(host: RepairHost): void {
    this.host = host
  }

  setConcurrency(value: number): void {
    this.queue.setConcurrency(value)
    this.concurrency = Math.max(1, Math.round(value) || 1)
  }

  /**
   * How many finished repairs may be copied back at once, with effect now.
   *
   * Narrowing it does not interrupt a copy already running; see `Gate`.
   */
  setCopyBackWidth(value: number): void {
    const width = Math.max(1, Math.round(value) || 1)
    if (width === this.copyGate.allowed) return
    trace('queue', `copies back at once: ${this.copyGate.allowed} -> ${width}`)
    setFact('copies back at once', String(width))
    this.copyGate.setWidth(width)
  }

  /**
   * What the copies back are doing and what the link has said about it.
   *
   * Read while the queue runs — the advice is only worth anything while
   * there is still something left to copy.
   */
  copyBackReport(now: number = performance.now()): CopyBackReport {
    const rates = this.copyRates.rates(now)
    return {
      width: this.copyGate.allowed,
      running: this.copyRates.runningNow,
      waiting: this.copyGate.waitingCount,
      ceiling: this.concurrency,
      rates,
      totalWaitMs: this.copyRates.totalWaitMs,
      howManyWaited: this.copyRates.howManyWaited,
      advice: adviseCopyBack({
        rates,
        width: this.copyGate.allowed,
        ceiling: this.concurrency,
        totalWaitMs: this.copyRates.totalWaitMs,
        howManyWaited: this.copyRates.howManyWaited
      })
    }
  }

  list(): Job[] {
    return [...this.jobs.values()]
  }

  cancel(id: string): boolean {
    const job = this.jobs.get(id)
    const cancelled = this.queue.cancel(id)
    if (cancelled && job && job.state === 'queued') {
      this.update({ ...job, state: 'cancelled', message: 'Cancelled before starting', finishedAt: Date.now() })
    }
    return cancelled
  }

  /**
   * Say that a batch is being added, so that cancelling can stop it.
   *
   * The caller checks `cancelled` between files and calls `finish()` when it
   * is done either way.
   *
   * Adding does not hold the queue back. Every file is probed on the way in,
   * and a large selection takes a noticeable while to get through — so each
   * repair starts as soon as its own file is in, and the first one is already
   * running while the last is still being looked at. The queue was previously
   * held until the whole batch had arrived, to keep a repair from competing
   * with the remaining probes for the disk; what that actually bought was a
   * queue that sat there doing nothing for the part of the wait people watch.
   */
  beginBatch(): QueueBatch {
    const batch = { cancelled: false }
    this.batches.add(batch)
    return {
      get cancelled(): boolean {
        return batch.cancelled
      },
      finish: () => {
        this.batches.delete(batch)
      }
    }
  }

  /** Stop every batch still being added. */
  private stopBatches(): void {
    for (const batch of this.batches) batch.cancelled = true
    this.batches.clear()
  }

  /**
   * Stop everything: what is running, what is waiting, and what is still
   * arriving.
   *
   * A running repair is aborted and keeps its row, because it got part-way and
   * what it did is worth seeing. The ones that never started are removed
   * outright rather than left as a wall of cancelled rows — "Cancel all" is
   * reached for when a batch was a mistake, and a hundred rows saying so is
   * not a record of anything. Returns the ids that went, so the window can
   * drop exactly those and not a job that began in the meantime.
   *
   * Each one is reported as cancelled on its way out, for the same reason
   * `clearQueued` does it: the row is gone from the queue, but whatever
   * queued the repair is still waiting to hear how it ended.
   */
  cancelAll(): string[] {
    this.stopBatches()
    this.queue.cancelAll()
    const removed: string[] = []
    for (const [id, job] of this.jobs) {
      if (job.state !== 'queued') continue
      this.update({ ...job, state: 'cancelled', message: 'Cancelled before starting', finishedAt: Date.now() })
      this.jobs.delete(id)
      removed.push(id)
    }
    return removed
  }

  /**
   * Forget finished repairs.
   *
   * With `ids`, only those, and only the finished among them: a repair still
   * waiting or running is the one thing in this list that is not a record of
   * something that already happened, and dropping it silently would leave
   * whatever queued it waiting for a message that never comes. Stopping it is
   * what `cancel` is for, and that says so properly.
   */
  clearFinished(ids?: readonly string[]): void {
    const only = ids === undefined ? undefined : new Set(ids)
    for (const [id, job] of this.jobs) {
      if (only && !only.has(id)) continue
      if (isFinished(job.state)) this.jobs.delete(id)
    }
  }

  /**
   * Drop the repairs that have not started.
   *
   * Only those: a running repair is part-way through writing a file, with a
   * temporary beside it and possibly the original already moved aside, and
   * stopping that is what Cancel is for. Finished jobs are the record of what
   * happened, which "Clear finished" removes. Returns how many went.
   *
   * A batch still being added is stopped as well. Without that, clearing a
   * queue that is still filling just makes room for the rest of it.
   *
   * Every repair dropped is reported as cancelled before it goes. Removing it
   * from the list is only half the story: the queue is not the only thing
   * following these jobs, and a watcher that never hears how one ended waits
   * for it for good. An arrival whose conversion was cleared from under it sat
   * on "Converting" permanently, and because that is a working stage it could
   * not be offered to the queue again either — one unsent message, and the
   * file was stuck until the app was restarted.
   */
  clearQueued(): number {
    this.stopBatches()
    let removed = 0
    for (const [id, job] of this.jobs) {
      if (job.state !== 'queued') continue
      this.queue.cancel(id)
      // Before the delete, not after: `update` refuses to speak for a job
      // that is no longer in the list, which is what keeps a late abort from
      // putting a cleared row back.
      this.update({ ...job, state: 'cancelled', message: 'Cancelled before starting', finishedAt: Date.now() })
      this.jobs.delete(id)
      removed++
    }
    return removed
  }

  /**
   * Move a waiting repair to a given place in the queue.
   *
   * `index` counts from the front of what is waiting, so 0 is next out, and it
   * is clamped — dropping something past the bottom of the list means the
   * bottom. Returns the new order of the waiting repairs, which the window
   * applies to the list it is drawing, or `undefined` when nothing moved.
   *
   * Only a queued repair can be moved. What is running is already writing a
   * file, and what has finished is a record of something that happened;
   * neither has a place in an order that is about what happens next.
   */
  moveQueuedTo(id: string, index: number): string[] | undefined {
    const job = this.jobs.get(id)
    if (!job || job.state !== 'queued') return undefined

    const order = this.queue.moveTo(id, index)
    if (!order) return undefined

    // The list the window draws is this map's order, so the two have to move
    // together: a repair that changed places in the queue and stayed put on
    // screen would look like a button that does nothing.
    this.applyQueuedOrder(order)
    return order
  }

  /** The queued repairs, in the order they will be started. */
  queuedOrder(): string[] {
    return this.queue.pendingIds()
  }

  /**
   * Deal the waiting repairs back into the places they hold in the list.
   *
   * A `Map` keeps what is put into it in order and offers no way to reorder
   * it, so it is rebuilt. The queue is tens of rows, not thousands. The rule
   * for which row goes where is the window's rule too, and lives beside it.
   */
  private applyQueuedOrder(order: string[]): void {
    const rows = [...this.jobs.values()]
    const next = withQueuedOrder(rows, (job) => job.state === 'queued', order)

    this.jobs.clear()
    for (const job of next) this.jobs.set(job.id, job)
  }

  /**
   * The last word on a repair that threw where nothing was expecting it to.
   *
   * Everything inside a repair that can go wrong is caught and reported where
   * it happens — but "everything" is a claim about code, and it was wrong. A
   * Dolby Vision conversion with no dovi_tool to run threw before the handler
   * that would have caught it, the queue freed the slot as it should, the
   * caller's promise was discarded, and the row went on saying **Queued**
   * forever. Eight files were picked, seven of them died in a millisecond
   * each, and the queue looked broken: one repair running and nothing behind
   * it ever starting, because there was nothing behind it left alive.
   *
   * So the queue's own task now ends in this. A repair either reports what
   * became of it or this does it for them, and the one outcome a row can no
   * longer have is none at all.
   */
  private reportUnexpected(id: string, error: unknown, signal?: AbortSignal): void {
    const job = this.jobs.get(id)
    // Already said its piece, or dropped from the list by "Clear queue".
    if (!job || isFinished(job.state)) return

    const cancelled = signal?.aborted ?? false
    const text = cancelled ? 'Cancelled' : error instanceof Error ? error.message : String(error)
    trace('job', `ended without reporting itself: ${text}`, { ref: id, outcome: 'failed' })

    this.update({
      ...job,
      state: cancelled ? 'cancelled' : 'failed',
      stage: 'finished',
      message: text,
      finishedAt: Date.now(),
      log: [...job.log, { at: Date.now(), level: cancelled ? 'warn' : 'error', text }]
    })
  }

  /**
   * What a partial repair still owes, kept by job so that every way a job can
   * finish says it — a copy, an edit in place, a tag write, a bare rename —
   * rather than each of them having to remember.
   */
  private readonly leftovers = new Map<string, string>()

  private withLeftover(job: Job): Job {
    const left = this.leftovers.get(job.id)
    if (!left || job.state !== 'done') return job
    const message = job.message ? `${job.message}; ${left}` : left
    // Whatever a finished partial job reports, the leftover is said. A job that
    // wrote nothing ('already-right') or did a rename is still not approved.
    // An outcome that already says something is wrong keeps its own word and
    // gains the sentence.
    if (job.outcome === 'blocked' || job.outcome === 'needs-transcode' || job.outcome === 'report-only') {
      return { ...job, message }
    }
    return { ...job, outcome: 'partly-repaired', message }
  }

  private update(job: Job): void {
    // A job removed from the list stays removed. A task that was already
    // off the queue when it was dropped still reports its abort, and this
    // used to put the row back — the one thing "Clear queue" and "Cancel all"
    // must not do. `enqueue` puts the job in the list before its first update.
    if (!this.jobs.has(job.id)) return
    // Every update is also a sign of life: the queue uses this to tell a job
    // that is working from one whose link has gone quiet.
    const stamped = this.withLeftover({ ...job, updatedAt: Date.now() })
    // Said once, on the way out, and then not kept: the entry has done its work
    // the moment the job stops, and one left per partial job would be a leak.
    if (isFinished(stamped.state)) this.leftovers.delete(stamped.id)
    this.jobs.set(stamped.id, stamped)
    this.onUpdate(stamped)
  }

  /** Move a job to its next step, for the indicator in the queue. */
  private setStage(id: string, stage: JobStage): void {
    const job = this.jobs.get(id)
    if (!job || job.stage === stage) return
    trace('job', `stage ${job.stage ?? 'none'} -> ${stage}`, { ref: id })
    this.update({ ...job, stage })
  }

  /**
   * Note why this repair is copying the file rather than editing it in place.
   *
   * Without this the only visible difference is the time it takes, which is the
   * complaint rather than the explanation.
   */
  private slowPath(id: string, because: string): void {
    this.log(
      id,
      'info',
      'Rewriting the file rather than editing it in place',
      `This repair copies every byte because ${because}.\n\n` +
        'Editing in place is reserved for changes that fit in fixed-width header ' +
        'fields — language tags and default flags — on an MP4 that is being ' +
        'written back over itself.'
    )
  }

  /**
   * Append one step to a job's log and push the update.
   *
   * The log is the job's own account of what happened, kept so a failure can be
   * shared without asking anyone to reproduce it with a console attached.
   */
  private log(id: string, level: JobLogLevel, text: string, detail?: string): void {
    const job = this.jobs.get(id)
    if (!job) return
    this.update({ ...job, log: [...job.log, { at: Date.now(), level, text, detail }] })
  }

  /**
   * Record how long one stage took.
   *
   * Measured rather than inferred: "the remux was slow" is only actionable
   * once it is clear whether the time went on reading the source, on the
   * second pass that moves the MP4 index, or on moving the result across
   * volumes afterwards.
   */
  private addPhase(id: string, phase: JobPhase, ms: number, extra?: { bytes?: number; note?: string }): void {
    const job = this.jobs.get(id)
    if (!job) return
    const metrics: JobMetrics = job.metrics ?? { phases: [] }
    this.update({
      ...job,
      metrics: {
        ...metrics,
        phases: [...metrics.phases.filter((entry) => entry.phase !== phase), { phase, ms: Math.round(ms), ...extra }]
      }
    })
  }

  private mergeMetrics(id: string, patch: Partial<JobMetrics>): void {
    const job = this.jobs.get(id)
    if (!job) return
    this.update({ ...job, metrics: { ...(job.metrics ?? { phases: [] }), ...patch } })
  }

  /** Where the source and the destination live, and whether that is one volume. */
  private async recordVolumes(id: string, sourcePath: string, outputPath: string): Promise<void> {
    try {
      const [source, output] = await Promise.all([this.host.volume(sourcePath), this.host.volume(outputPath)])
      const sameVolume =
        source.device != null && output.device != null ? source.device === output.device : undefined
      this.mergeMetrics(id, { source, output, sameVolume })
    } catch {
      /* diagnostics must never fail a repair */
    }
  }

  /**
   * Queue a repair.
   *
   * Returns the job immediately; progress arrives through the listener. A plan
   * that needs a video re-encode is *skipped* unless the resolved mode for that
   * file is `force-transcode`, which is what keeps "safe remux" safe.
   */
  /**
   * Queue something that is not a repair.
   *
   * Same list, same slots, same Stop button, same log. What it does not get is
   * a repair's shape — there is no plan to describe, no container to change,
   * no backup of a copy that was never made — so the row carries its own line
   * of what it is doing instead of a strategy, and the stage indicator stays
   * out of its way.
   */
  enqueueTask(options: TaskJobOptions): Job {
    const id = newId()
    const base: Job = {
      id,
      kind: options.kind,
      what: options.what,
      sourcePath: options.sourcePath,
      // Nothing is written anywhere else: these jobs change the film itself.
      outputPath: options.sourcePath,
      strategy: 'none',
      mode: 'safe-remux',
      state: 'queued',
      stage: 'waiting',
      host: { kind: this.host.kind, label: this.host.label },
      progress: { fraction: 0 },
      log: [{ at: Date.now(), level: 'info', text: `Queued: ${options.what}`, detail: options.detail }]
    }

    this.jobs.set(id, base)
    trace('job', `queued ${options.what} for ${options.sourcePath}`, { ref: id })
    this.update(base)

    void this.queue.add({
      id,
      run: async (signal) => {
        const queued = this.jobs.get(id)
        if (!queued) return
        this.update({ ...queued, state: 'running', stage: 'planning', startedAt: Date.now() })
        const finished = begin('job', `${options.what} for ${this.host.paths.basename(options.sourcePath)}`, {
          ref: id
        })
        try {
          const outcome = await options.run({
            signal,
            report: ({ step, fraction }) => {
              const running = this.jobs.get(id)
              if (!running || isFinished(running.state)) return
              this.update({
                ...running,
                // The step is the message while it runs; the outcome replaces
                // it at the end. One line that keeps saying something true
                // beats two that have to be read together.
                message: step ?? running.message,
                progress: { ...running.progress, fraction: fraction ?? running.progress.fraction }
              })
            },
            log: (level, text, detail) => this.log(id, level, text, detail)
          })
          const ran = this.jobs.get(id)
          if (!ran) return
          /*
           * How long it took, on the line that stays.
           *
           * These are the long ones — a transcription is tens of minutes —
           * and "how long did that take" is the question asked afterwards,
           * every time. The row's own clock is gone the moment it stops, so
           * the number goes into the sentence that remains.
           */
          const took = ran.startedAt ? ` in ${formatTaken(Date.now() - ran.startedAt)}` : ''
          const message = `${outcome.message}${took}`
          this.update({
            ...ran,
            state: 'done',
            outcome: outcome.outcome ?? 'repaired',
            stage: 'finished',
            outputPath: outcome.path ?? ran.outputPath,
            progress: { ...ran.progress, fraction: 1 },
            message,
            finishedAt: Date.now(),
            log: [...ran.log, { at: Date.now(), level: 'info', text: message }]
          })
          finished()
        } catch (error) {
          finished({ failed: error })
          this.reportUnexpected(id, error, signal)
        }
      }
    })

    return base
  }

  enqueue(options: EnqueueOptions): Job {
    const { settings, mode, scanRoot, lookup } = options
    let result = options.result
    const id = newId()

    /*
     * A repair does everything it is allowed to do.
     *
     * A plan that wants a video re-encode in a mode that will not run one used
     * to skip the whole job, so a file with a wrong container, unnamed tracks
     * and a bad language tag got none of it fixed and was told only "Needs a
     * video re-encode". Now the plan is built again without the re-encode and
     * that is run, and the job says what is left.
     *
     * Two things do not take this path. A file that cannot be direct played
     * (`unplayable`) is a defect rather than a preference, so the mode does
     * not get a say and the re-encode runs. And report mode writes nothing,
     * whatever the reason — it is handled below, before any of this matters.
     * A reason of `requested` or `preference`, or none at all, takes the
     * partial path: absence is never read as permission to override the mode.
     *
     * The written file is never an approval. It keeps the finding the
     * re-encode would have answered, so its verdict is not `ok`, the next scan
     * says the same thing, and Arrivals' compliance check still holds it.
     */
    let leftover: string | undefined
    let skipForReencode = false
    if (
      result.plan.requiresTranscode &&
      mode !== 'report' &&
      mode !== 'force-transcode' &&
      result.plan.transcodeReason !== 'unplayable'
    ) {
      const without = analyzeFile(result.file, settings, options.edits, options.caps, { declineReencode: true })
      if (without.plan.strategy === 'none' && !without.plan.rename) {
        // Rewriting a 40 GB film to change nothing is not an improvement.
        skipForReencode = true
      } else {
        leftover = describeWhatRemains(without, result.plan.transcodeReason)
        result = without
      }
    }
    const effective: EnqueueOptions = { ...options, result }
    if (leftover) this.leftovers.set(id, leftover)
    // What the file will say about itself once this job is done: its own tags
    // with whatever the plan is about to write over the top. A naming pattern
    // then sees the title a lookup set in this very job, not the one it is
    // replacing.
    const tags = { ...tagsOf(result.file), ...(result.plan.metadataTags ?? {}) }
    /*
     * A rename is not a repair output.
     *
     * `outputPlacement` says where repaired *bytes* go — beside the original,
     * or in a folder of their own, so the file you had is left as it was. A
     * file whose only fault is its name has no bytes to write and makes no
     * second file, so there is nothing for the setting to place. Resolving it
     * the usual way would aim the rename into the output folder, which would
     * turn renaming a file into moving a film across a disk.
     */
    /** Nothing about the file itself needs doing, so a new name is all a job could be. */
    const nameOnly = result.plan.strategy === 'none'
    const { path: outputPath, problem: namingProblem } = resolveOutput(
      result.file.path,
      result.plan.targetContainer,
      nameOnly ? { ...settings, outputPlacement: 'in-place' } : settings,
      this.host,
      scanRoot,
      tags
    )
    /** The whole job is a new name: nothing is read, copied or rewritten. */
    const renameOnly = nameOnly && outputPath !== result.file.path

    /*
     * Whether this job owes TheTVDB an attribution, asked of every answer the
     * job was built out of.
     *
     * Two of them, because there are two ways an answer gets this far. A
     * repair that identified itself carries the match on its `LookupNote`.
     * Everything else — an arrival, a file named on the metadata screen —
     * carries it on the edit the plan was built from, and that route had no
     * credit at all: Arrivals passes `edits` and never a `lookup`, so the
     * series and episode names in the target path below came from TheTVDB
     * and said nothing about it. `creditsTvdb` is asked once, over both, and
     * is the only thing that decides; see `metadata/credit.ts` for why it is
     * never the naming list that is asked instead.
     */
    const creditTvdb = creditsTvdb([lookup?.found === true ? lookup.match : undefined, options.edits?.match])

    /*
     * And where the line goes, which is wherever the answer is named.
     *
     * A found lookup gets an entry of its own below, saying what this file
     * was matched as, and that is the entry the attribution belongs beside.
     * With no such entry the only place TheTVDB's words appear is the target
     * path in the line below, so the line goes there instead. One copy
     * either way: a licence term printed twice in one log reads as a bug.
     */
    const creditWhenQueued = creditTvdb && lookup?.found !== true

    const base: Job = {
      id,
      sourcePath: result.file.path,
      outputPath,
      strategy: result.plan.strategy,
      mode,
      // What this job was decided from, so the report shows that and not
      // whatever the library row still believes.
      analysis: result,
      state: 'queued',
      stage: 'waiting',
      // Recorded now rather than read from the settings later: remote mode is
      // a setting, and the queue outlives a change to it.
      host: { kind: this.host.kind, label: this.host.label },
      progress: { fraction: 0 },
      log: [
        {
          at: Date.now(),
          level: 'info',
          text: renameOnly ? 'Queued a rename' : `Queued ${describeStrategy(result.plan.strategy)}`,
          detail:
            `source     ${result.file.path}\n` +
            `target     ${outputPath}\n` +
            `container  ${result.file.container} -> ${result.plan.targetContainer}\n` +
            `mode       ${mode}\n` +
            `plan       ${result.plan.costNote}` +
            // Silence here would read as "the pattern did nothing", which is
            // the one thing it never does: it either renamed or it said why.
            (namingProblem && namingProblem.kind !== 'no-template'
              ? `\nnaming     ${explainProblem(namingProblem)}`
              : '') +
            (creditWhenQueued ? `\n\n${TVDB_CREDIT_LINE}` : '')
        }
      ]
    }

    /*
     * What the lookup did, said before anything else about this job.
     *
     * It belongs at the top because it is the reason the rest of the job looks
     * the way it does: the name below came out of this answer, and somebody
     * reading the log a week later needs to see what was matched and on what
     * grounds before they see what it was renamed to.
     *
     * **And it is the one place a service's answer is shown with no screen of
     * its own.** `label` is that service's words — for an episode it ends in
     * its episode title — and a repair that identified itself opens no dialog
     * for the credit to sit in. So where the answer came from TheTVDB the
     * attribution goes into the entry itself, in text, because this log is
     * copied to the clipboard and written into report files where markup
     * cannot follow it. The Jobs panel carries the linked form of the same
     * line off `Job.creditsTvdb`, which is set here.
     */
    if (creditTvdb) base.creditsTvdb = true
    if (lookup) {
      base.log.push(
        lookup.found
          ? {
              at: Date.now(),
              level: 'info',
              text: `Identified as ${lookup.label}`,
              detail:
                `searched   ${lookup.asked}\n` +
                `taken      ${lookup.why}\n\n` +
                'Only an answer with nothing left to choose between is taken without being asked. ' +
                'Anything less certain is left for Edit metadata.' +
                (creditTvdb ? `\n\n${TVDB_CREDIT_LINE}` : '')
            }
          : {
              at: Date.now(),
              level: 'warn',
              text: 'Could not settle what this file is',
              detail: `searched   ${lookup.asked}\n\n${lookup.problem}`
            }
      )
    }

    // In the list before anything reports on it, because `update` will not
    // add a job it has not seen.
    this.jobs.set(id, base)
    // The one line that ties a job id in the rest of the log to a file.
    trace('job', `queued ${result.file.path} (${result.plan.strategy}, mode ${mode})`, { ref: id })

    /*
     * A backup is never repaired, whoever asked.
     *
     * The scan steps over backup folders and will not offer what is in one,
     * so this should not come up. It is here because of what happened when it
     * did: a backup folder written by an earlier build was not recognised as
     * one, the film inside was listed and queued, and repairing it wrote the
     * result back into that folder and moved what had been there into a new
     * backup folder nested inside it. Each round left another full-size copy
     * of the film and fixed nothing, because the file being repaired was not
     * a library file. One folder held five copies of a six-gigabyte film.
     *
     * The scan not offering it is the fix. This is the stop that does not
     * depend on every route into the queue having remembered.
     */
    if (isInBackupFolder(result.file.path)) {
      const job: Job = {
        ...base,
        stage: 'finished',
        state: 'skipped',
        outcome: 'blocked',
        message: 'This is a backup of a repaired file, not a file to repair',
        log: [
          ...base.log,
          {
            at: Date.now(),
            level: 'warn',
            text: 'Skipped: this file is inside a backup folder',
            detail:
              'A backup is the file as it was before a repair, kept so the repair can be undone. ' +
              'Repairing it would write the result back into the backup folder and make a backup of ' +
              'the backup, which costs the size of the film and fixes nothing.\n\n' +
              'Remove all backups, under the library, clears these out.'
          }
        ]
      }
      this.update(job)
      return job
    }

    if (mode === 'report') {
      const job: Job = {
        ...base,
        stage: 'finished',
        state: 'skipped',
        outcome: 'report-only',
        message: 'Report-only mode — nothing was written',
        log: [...base.log, { at: Date.now(), level: 'info', text: 'Skipped: report-only mode' }]
      }
      this.update(job)
      return job
    }

    if (result.plan.strategy === 'none') {
      // A file with nothing wrong with it can still have the wrong *name*,
      // once a naming pattern is set. That is a rename and nothing else — no
      // byte of it changes — so it is worth doing and must not cost what a
      // repair costs.
      if (!renameOnly) {
        /*
         * A lookup that came back unsure is not "nothing to do".
         *
         * Without this the job would end on "already Plex-ready", which is
         * both wrong and the most discouraging thing it could say: the file
         * cannot be named, the app knows exactly why, and the one line the
         * person reads would be the one line that does not mention it.
         */
        const nothing =
          lookup && !lookup.found
            ? {
                outcome: 'blocked' as JobOutcome,
                message: 'Nothing was renamed — what this file is could not be settled',
                text: 'the lookup did not settle what this file is',
                detail: `${lookup.problem}\n\nSearched for ${lookup.asked}.`
              }
            : nothingToDo(result)
        const job: Job = {
          ...base,
          stage: 'finished',
          state: 'skipped',
          outcome: nothing.outcome,
          message: nothing.message,
          log: [
            ...base.log,
            { at: Date.now(), level: 'info', text: `Skipped: ${nothing.text}`, detail: nothing.detail }
          ]
        }
        this.update(job)
        return job
      }

      this.update(base)
      void this.queue.add({
        id,
        run: async (signal) => {
          try {
            await this.justRename(id, result.file.path, outputPath)
          } catch (error) {
            this.reportUnexpected(id, error, signal)
          }
        }
      })
      return base
    }

    if (skipForReencode) {
      const job: Job = {
        ...base,
        stage: 'finished',
        state: 'skipped',
        outcome: 'needs-transcode',
        message: 'Needs a video re-encode, which safe remux will not do. Set this file, folder or watch folder to Force transcode.',
        log: [
          ...base.log,
          {
            at: Date.now(),
            level: 'warn',
            text: 'Skipped: needs a video re-encode',
            detail:
              `mode is "${mode}", which only does lossless work.\n` +
              'Set this file, folder or watch folder to Force transcode to allow the re-encode.'
          }
        ]
      }
      this.update(job)
      return job
    }

    this.update(base)

    void this.queue.add({
      id,
      run: async (signal) => {
        try {
          await this.execute(id, effective, outputPath, signal)
        } catch (error) {
          this.reportUnexpected(id, error, signal)
        }
      }
    })

    return base
  }

  /**
   * Give the file its new name, moving it rather than copying it.
   *
   * A rename within a folder costs nothing and reads nothing: the file keeps
   * its place on disk and only the directory entry changes. Writing the file
   * out under the new name and deleting the old one would read and write every
   * byte to reach the same end, and across a network share that is the entire
   * cost of the job.
   *
   * A different file already sitting at the new name is left exactly where it
   * is, as everywhere else here, and the next free name is taken instead.
   * Returns where the file ended up.
   */
  private async renameTo(id: string, sourcePath: string, outputPath: string): Promise<string> {
    await this.host.mkdirp(this.host.paths.dirname(outputPath))
    const finalPath = await uniquePath(outputPath, this.host)
    await this.host.rename(sourcePath, finalPath)
    if (finalPath !== outputPath) {
      this.log(
        id,
        'warn',
        `A different file was already at ${this.host.paths.basename(outputPath)}, so it was left alone`,
        `kept       ${outputPath}\nrenamed    ${finalPath}\n\n` +
          'Renaming this file was asked for; replacing that one was not, so the next free name was taken.'
      )
    }
    this.log(
      id,
      'info',
      'Renamed the file',
      `from       ${sourcePath}\nto         ${finalPath}\n\n` +
        'Nothing was copied: the file stays exactly where it is on disk and only its name changed.'
    )
    return finalPath
  }

  /**
   * The name, after a repair that wrote into the header and copied nothing.
   *
   * The last thing a header path does, and the one part of it that can fail
   * without failing the repair: the edit is written and verified by the time
   * this runs, so a share that will not take a rename leaves a correctly
   * repaired file under its old name. That is worth saying and is not a red
   * row.
   *
   * One method rather than the same twenty lines on each header path, for
   * the reason `readSubtitleWords` gives: the picture path is the one that
   * had no copy of it, and the hole that left was not a missing rename but a
   * refusal — `tryArtworkOnly` declined any repair whose output path differed
   * from its source, and the ordinary remux that caught it copied the whole
   * film. `resolveOutput` recomputes the name from the naming template on
   * every repair, and the shipped templates are not empty, so on a library
   * of misnamed files that was most of them.
   *
   * Nothing is copied here either. See `renameTo`: the directory entry
   * changes and the bytes stay where they are.
   */
  private async renameAfterHeaderEdit(
    id: string,
    from: string,
    outputPath: string
  ): Promise<{
    finalPath: string
    renamed: boolean
    /**
     * What the job's own line says about the name, which is nothing at all
     * when the name did not change. Handed back with the path rather than
     * worked out again by each caller, because "did it move" and "say that
     * it moved" are one question answered twice.
     */
    notes: string[]
  }> {
    if (outputPath === from) return { finalPath: from, renamed: false, notes: [] }
    this.setStage(id, 'promoting')
    try {
      const finalPath = await this.renameTo(id, from, outputPath)
      return {
        finalPath,
        renamed: true,
        notes: [`renamed to ${this.host.paths.basename(finalPath)}`]
      }
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      this.log(
        id,
        'warn',
        'The file was repaired, but could not be renamed',
        `${why}\n\nThe repair itself is done; the file is still called ${this.host.paths.basename(from)}.`
      )
      return { finalPath: from, renamed: false, notes: ['could not be renamed'] }
    }
  }

  /**
   * A job whose whole content is a new name.
   *
   * The file is already everything Plex wants it to be; the naming pattern
   * says it should be called something else. There is nothing to back up,
   * because nothing is being changed — the same bytes answer to a new name.
   */
  private async justRename(id: string, sourcePath: string, outputPath: string): Promise<void> {
    const queued = this.jobs.get(id)
    if (!queued) return
    this.update({ ...queued, state: 'running', stage: 'promoting', startedAt: Date.now(), command: [] })

    try {
      const finalPath = await this.renameTo(id, sourcePath, outputPath)
      const running = this.jobs.get(id)
      if (!running) return
      const elapsed = running.startedAt ? Date.now() - running.startedAt : 0
      this.addPhase(id, 'promote', elapsed, { note: 'renamed; nothing copied' })
      this.addPhase(id, 'total', elapsed)
      // Re-read: the two lines above are updates of their own, and spreading
      // the snapshot taken before them would throw the measurements away.
      const finished = this.jobs.get(id) ?? running
      this.update({
        ...finished,
        state: 'done',
        outcome: 'renamed',
        stage: 'finished',
        outputPath: finalPath,
        progress: { ...finished.progress, fraction: 1 },
        message: `renamed to ${this.host.paths.basename(finalPath)} — nothing copied`,
        finishedAt: Date.now(),
        log: [...finished.log, { at: Date.now(), level: 'info', text: 'Done' }]
      })
    } catch (error) {
      const running = this.jobs.get(id)
      if (!running) return
      const text = error instanceof Error ? error.message : String(error)
      this.update({
        ...running,
        state: 'failed',
        stage: 'finished',
        message: text,
        finishedAt: Date.now(),
        log: [
          ...running.log,
          { at: Date.now(), level: 'error', text: `Could not rename the file: ${text}` },
          { at: Date.now(), level: 'info', text: 'The file is untouched, under the name it had' }
        ]
      })
    }
  }

  /**
   * The bytes to rewrite in an MP4 header, or `undefined` to copy the file.
   *
   * Language sits in `mdhd` as three five-bit letters packed into two bytes,
   * and the default flag is the low bit of the `tkhd` flags. Both are the
   * same size whatever they say, so nothing after them moves.
   */
  private async mp4Patches(
    id: string,
    result: AnalysisResult,
    changes: readonly TrackPlanChange[]
  ): Promise<BytePatch[] | undefined> {
    const tracks = await readMp4Tracks(result.file.path, this.host)
    if (!tracks) {
      this.slowPath(id, 'the MP4 header could not be read well enough to edit it safely')
      return undefined
    }

    const patches: BytePatch[] = []
    for (const change of changes) {
      const track = tracks[change.streamIndex]
      // The nth trak is ffprobe's nth stream for an MP4. If the file does not
      // line up with what was probed, do nothing clever.
      if (!track || track.index !== change.streamIndex) {
        this.slowPath(id, 'the file on disk no longer lines up with what was scanned')
        return undefined
      }

      if (change.setLanguage != null) {
        // The plan holds the canonical ISO 639-2/B code; `mdhd` wants /T
        // ("fra", not "fre"), which is what MP4 players read.
        const written = languageForContainer(change.setLanguage, 'mp4')
        const packed = packLanguage(written)
        const currentPacked = packLanguage(track.language)
        if (packed == null || currentPacked == null) {
          this.slowPath(id, `a language tag ("${track.language}" or "${change.setLanguage}") is not three letters`)
          return undefined
        }
        if (packed !== currentPacked) {
          // Two bytes, big-endian, without Node's Buffer: this runs in a
          // webview as well.
          const expected = Uint8Array.from([currentPacked >> 8, currentPacked & 0xff])
          const replacement = Uint8Array.from([packed >> 8, packed & 0xff])
          patches.push({
            offset: track.languageOffset,
            expected,
            replacement,
            description: `stream ${change.streamIndex}: language ${track.language} -> ${written}`
          })
        }
      }

      if (change.setDefault != null && change.setDefault !== track.enabled) {
        const header = await this.host.readRange(result.file.path, track.enabledFlagOffset, 1)
        if (header.length !== 1) {
          this.slowPath(id, 'the track header could not be read')
          return undefined
        }
        const currentByte = header[0]
        const nextByte = change.setDefault ? currentByte | 0x01 : currentByte & ~0x01
        if (nextByte !== currentByte) {
          patches.push({
            offset: track.enabledFlagOffset,
            expected: Uint8Array.from([currentByte]),
            replacement: Uint8Array.from([nextByte & 0xff]),
            description: `stream ${change.streamIndex}: default ${track.enabled} -> ${change.setDefault}`
          })
        }
      }
    }

    return patches
  }

  /**
   * The same for a Matroska file, which is most of a disc-ripped library.
   *
   * Narrower than the MP4 side, because EBML leaves out a value that equals
   * its default: a track can simply not say what language it is, and writing
   * one in would make the header longer and move every byte of the film after
   * it. So this writes over what is already there, or refuses and says why.
   */
  private async matroskaPatches(
    id: string,
    result: AnalysisResult,
    changes: readonly TrackPlanChange[]
  ): Promise<BytePatch[] | undefined> {
    const tracks = await readMatroskaTracks(result.file.path, this.host)
    if (!tracks) {
      this.slowPath(id, 'the Matroska header could not be read well enough to edit it safely')
      return undefined
    }

    const plan = matroskaPatchesFor(tracks, changes, result.file)
    if ('refusal' in plan) {
      this.slowPath(id, plan.refusal)
      return undefined
    }
    return plan.patches
  }

  /**
   * Write a metadata-only repair straight into the file.
   *
   * Returns false when the plan is anything more than language tags and
   * default flags, or when the file does not look exactly as expected — in
   * which case the caller falls back to the full remux, which is always safe.
   *
   * The result is re-probed afterwards, as a remux is, and the original bytes
   * go back if it does not say what it should.
   *
   * It takes the signal because of what happens at the end of it: a plan
   * asking for the subtitles' words gets them here too, and that is a pass
   * over the film rather than a header edit. See the call below.
   */
  private async tryInPlace(
    id: string,
    options: EnqueueOptions,
    outputPath: string,
    signal: AbortSignal
  ): Promise<boolean> {
    const { result, settings } = options
    if (this.host.kind === 'remote') {
      this.slowPath(
        id,
        `the file is on ${this.host.label}, and the header edit writes bytes directly — only a full rewrite is run remotely`
      )
      return false
    }
    // A different *name* in the same folder is no reason to rewrite the file:
    // the header edit happens where the file lies and the rename follows it.
    // A different *place* is, because that is a second file, not a move.
    if (settings.outputPlacement !== 'in-place') {
      this.slowPath(id, 'the repaired file is being written somewhere else, not over the original')
      return false
    }

    const verdict = inPlaceVerdict(result)
    if (!verdict.changes) {
      if (verdict.refusal && verdict.refusal !== 'nothing-to-do') {
        this.slowPath(id, REFUSAL_REASON[verdict.refusal])
      }
      return false
    }

    const patches =
      result.file.container === 'matroska'
        ? await this.matroskaPatches(id, result, verdict.changes)
        : await this.mp4Patches(id, result, verdict.changes)
    if (!patches) return false

    if (patches.length === 0) return false

    const job = this.jobs.get(id)
    if (!job) return false
    this.update({ ...job, state: 'running', stage: 'planning', startedAt: job.startedAt ?? Date.now(), command: [] })
    this.log(id, 'info', 'Planned actions', describePlan(result))
    // An instant clone before the edit, where the volume can make one: it
    // shares the file's data, so it costs no time and almost no space.
    let backupPath: string | undefined
    try {
      backupPath = await cloneToBackup(result.file.path, settings, this.host)
    } catch (error) {
      this.noteRefusal(id, error)
      this.log(id, 'warn', 'Could not make an instant backup; editing without one', String(error))
    }
    if (backupPath) {
      this.noteBackup(backupPath, result.file.path, true)
      this.log(
        id,
        'info',
        'Instant backup (APFS clone)',
        `${backupPath}\n\nThe clone shares the original's data on disk, so it was made instantly and uses ` +
          'almost no space until the file changes.'
      )
    }

    this.log(
      id,
      'info',
      `Editing ${patches.length} field${patches.length === 1 ? '' : 's'} in place`,
      `${patches.map((p) => p.description).join('\n')}\n\n` +
        'These are fixed-width fields in the file header, so nothing is copied and no ' +
        'other byte is touched. ' +
        (backupPath
          ? 'The original is kept as an instant clone (above). '
          : settings.keepBackups
            ? 'No backup is kept: this volume cannot make an instant copy, and a full copy would ' +
              'cost far more than the edit. '
            : 'Backups are turned off. ') +
        'The before and after of every field is listed above, and the edit is undone ' +
        'automatically if the file does not read back correctly.'
    )

    try {
      await applyPatches(result.file.path, patches, this.host)
    } catch (error) {
      // Nothing was written, or it was put back. The remux still works —
      // unless this was the folder refusing the write, in which case it will
      // not, and remembering why is what lets the failure say so.
      this.noteRefusal(id, error)
      this.log(id, 'warn', 'Could not edit in place; falling back to a full remux', String(error))
      return false
    }

    try {
      const probed = await probeFile(result.file.path, {
        ffprobePath: this.binaries.ffprobePath,
        host: this.host
      })
      const wrong = verdict.changes.filter((change) => {
        const stream = probed.streams.find((s) => s.index === change.streamIndex)
        if (!stream) return true
        // ffprobe reports the stored /T code; the plan holds /B. Same language.
        if (change.setLanguage != null && !sameLanguage(stream.language, change.setLanguage)) return true
        if (change.setDefault != null && stream.disposition.default !== change.setDefault) return true
        return false
      })
      if (wrong.length > 0) {
        throw new Error(`the file does not read back with the expected ${wrong.length === 1 ? 'value' : 'values'}`)
      }
      this.log(id, 'info', 'Re-probed the file', describeStreams(probed))
    } catch (error) {
      await revertPatches(result.file.path, patches, this.host).catch(() => undefined)
      this.log(id, 'warn', 'Edit did not verify; put the original bytes back', String(error))
      return false
    }

    /*
     * The other thing that goes into this header.
     *
     * An edit can ask for a language tag *and* a new picture, and the tag is
     * the cheaper of the two — so it comes here rather than to the tag path
     * or the picture path, and without this the picture would be silently
     * dropped on its way through. After the verify, so the rebuilt header
     * carries the patched fields; never able to fail the repair, because
     * `putArtworkInPlace` answers everything with a line in the log.
     */
    if (isMp4Container(result.file.extension)) await this.putArtworkInPlace(id, options, result.file.path)

    // After the verify, so the pass reads the file the patches went into.
    await this.readSubtitleWords(id, options, outputPath, signal)

    // The edit is done and verified; the name is the last thing left.
    const named = await this.renameAfterHeaderEdit(id, result.file.path, outputPath)
    const finalPath = named.finalPath

    const running = this.jobs.get(id)
    if (running) {
      const elapsed = running.startedAt ? Date.now() - running.startedAt : 0
      this.addPhase(id, 'in-place-edit', elapsed, {
        note: `${patches.length} field${patches.length === 1 ? '' : 's'} rewritten; nothing copied`
      })
      this.addPhase(id, 'total', elapsed)
      this.mergeMetrics(id, {
        sourceBytes: result.file.sizeBytes,
        durationSeconds: result.file.durationSeconds
      })
      // Re-read: the lines above are updates of their own, and spreading the
      // snapshot taken before them would throw the measurements away.
      const finished = this.jobs.get(id) ?? running
      const seconds = finished.startedAt ? ((Date.now() - finished.startedAt) / 1000).toFixed(1) : '?'
      const notes = [
        'edited in place — nothing copied',
        ...named.notes,
        backupPath
          ? `original kept in ${this.host.paths.join(BACKUP_LABEL, this.host.paths.basename(backupPath))}`
          : undefined
      ].filter(Boolean)
      this.update({
        ...finished,
        state: 'done',
        outcome: 'repaired',
        stage: 'finished',
        outputPath: finalPath,
        progress: { ...finished.progress, fraction: 1 },
        message: notes.join('; '),
        finishedAt: Date.now(),
        log: [...finished.log, { at: Date.now(), level: 'info', text: `Done in ${seconds}s` }]
      })
    }
    return true
  }

  /**
   * Put a picture into a file nothing is going to rewrite.
   *
   * The edits-only path writes the header where the file lies, so there is no
   * ffmpeg command for a poster to ride in on as an input. It goes into the
   * `covr` of the header that is already there, and only where there is
   * already room beside it: `writeArtwork` refuses rather than appending,
   * because a header appended past the end is a header behind the film and
   * the fault this app exists to fix.
   *
   * So the answer is sometimes "no picture", and when it is, the log says so
   * and the repair carries on. Every outcome here — no room, a picture that
   * has gone, a read that failed, bytes that are not an image — is a line in
   * the log and nothing more. It never reports failure to its caller, which
   * is deliberate: the caller's "not written" means "rewrite the whole
   * film", and a poster that did not fit must never mean that.
   *
   * Three answers rather than two, because the caller that reports this to
   * the user needs to tell them apart. A file that already carries exactly
   * this picture is not a failure of any kind — it is the thing that was
   * asked for, already true — and it used to be reported under the one
   * heading that means nothing can ever be done about it.
   */
  private async putArtworkInPlace(
    id: string,
    options: EnqueueOptions,
    path: string,
    noRoomNext = 'It is waiting for a rewrite to carry one in — anything that converts this file will.'
  ): Promise<ArtworkWrite> {
    const from = options.edits?.artworkPath
    if (!from) return 'not-written'
    try {
      const stat = await this.host.stat(from)
      /*
       * A picture may have gone by the time a queued repair runs, and an
       * empty file is not a picture. This used to be the one outcome with no
       * line in the log at all — so the row said blocked and the log said
       * nothing, which is the worst answer available: the user is told
       * something went wrong and given no way to find out what.
       *
       * Nor is a directory. `HostStat` says which, and on macOS a folder
       * stats with a size of its own — so without this the read below
       * throws, and a folder somebody left at the poster's name reads as
       * "the artwork could not be written" rather than as what it is.
       */
      if (!stat || stat.isDirectory || stat.sizeBytes === 0) {
        this.log(
          id,
          'info',
          'No artwork: the picture that was found is no longer there',
          `Nothing was written. It was staged at ${from} and is now ${
            !stat ? 'gone' : stat.isDirectory ? 'a folder' : 'empty'
          }.`
        )
        return 'not-written'
      }
      const bytes = await this.host.readRange(from, 0, stat.sizeBytes)
      const artwork = sniffArtwork(bytes)
      if (!artwork || artwork.bytes.length === 0) {
        this.log(id, 'info', 'No artwork: the picture that was found is not a JPEG or a PNG')
        return 'not-written'
      }
      const written = await writeArtwork(path, artwork, this.host)
      if (written.changed) {
        this.log(id, 'info', 'Wrote the artwork into the header', written.note)
        return 'written'
      }
      if (written.why === 'already-said') {
        this.log(
          id,
          'info',
          'The artwork was already this picture',
          'The file carries the same image byte for byte, so there was nothing to write. Nothing was changed ' +
            'and nothing needed to be.'
        )
        return 'already-there'
      }
      if (written.why === 'no-room') {
        this.log(
          id,
          'info',
          'No artwork: there is no room for it beside the header',
          `${written.note} ${noRoomNext}`
        )
        return 'no-room'
      }
      // The note says which of the remaining three it is — the file is gone,
      // it has no MP4 header, or the header would not read. None of them is
      // "no room", and saying so would send somebody looking for padding.
      this.log(id, 'info', 'No artwork: it could not be written into this file', written.note)
      return 'not-written'
    } catch (error) {
      this.log(id, 'warn', 'The artwork could not be written; the rest of the edit stands', String(error))
      return 'not-written'
    }
  }

  /**
   * A new picture, and nothing else, written where the file lies.
   *
   * The metadata screen's replace box can be the whole of an edit: nothing
   * typed, no track touched, one `covr` to rewrite. `tryTagsOnly` cannot
   * take it — there are no tags, so there is nothing for `mp4tags` to do —
   * and without this it would fall through to the ordinary remux and copy a
   * multi-gigabyte film to change a poster.
   *
   * Returns false for anything it will not do, and the ordinary remux
   * follows. It returns *true* for a picture that would not fit, because
   * there is a real answer in that case and it is already in the log: the
   * file is unchanged, and nothing is going to rewrite it. Falling
   * through to the remux there would be a copy of the film nobody asked for,
   * which is exactly the thing being avoided.
   *
   * It takes the signal for the same reason the other two header paths do:
   * a plan asking for the subtitles' words gets them before this finishes,
   * and that is a pass over the film. See `readSubtitleWords`.
   */
  private async tryArtworkOnly(
    id: string,
    options: EnqueueOptions,
    outputPath: string,
    signal: AbortSignal
  ): Promise<boolean> {
    const { result, settings } = options
    /*
     * Every refusal below hands the job to the ordinary remux, which copies
     * the film to put a poster in it — and that is deliberate here, and only
     * here.
     *
     * This runs for one file somebody is looking at: they opened it, they
     * pasted a picture, and the copy is a cost they chose and can watch
     * finish. It is not what a selection means. A run over four hundred
     * files would be four hundred copies of a library this app is only
     * supposed to read, so that run refuses the same conditions *before* it
     * queues anything and says so on the file's row — see
     * `cannotWriteInPlace` in `library-artwork.ts`. Which is why nothing
     * below has to tell the two apart: a job from that run only ever arrives
     * here having already satisfied them, so the refusals are the single
     * file's and nobody else's.
     */
    if (this.host.kind === 'remote') return false
    /*
     * Writing where the file lies is the whole point; somewhere else is a
     * copy.
     *
     * The destination *name* is not somewhere else. This used to refuse
     * `outputPath !== result.file.path` as well, on the understanding that a
     * different path meant a different folder — and it does not.
     * `resolveOutput` recomputes the stem from the naming template on every
     * repair, and `extensionForName` rewrites the extension of every MP4
     * when `mp4Extension` is set, so a tagged file in a library of misnamed
     * `.m4v` files resolves to a different name in the same folder on the
     * shipped settings. Refusing that sent the commonest file this button is
     * pressed for to the ordinary remux, which copied the film to rename it.
     * A rename is not a copy — see `renameTo` — so the picture goes into the
     * header and the file is renamed afterwards, for nothing.
     */
    if (settings.outputPlacement !== 'in-place') return false
    if (!isMp4Container(result.file.extension)) return false
    if (!isArtworkEditOnly(result)) return false
    // A plan that asks for nothing at all is not this; it is "nothing to do",
    // and `enqueue` has already answered it.
    if (result.plan.strategy === 'none') return false

    const job = this.jobs.get(id)
    if (!job) return false

    /*
     * The ladder found nothing, and this edit was *only* the picture.
     *
     * The `artworkPath` check used to come first, so a plan with nothing in
     * it but a picture that could not be found fell through to the ordinary
     * remux — a copy of the whole film to write exactly nothing into it.
     * That is the one thing this app exists not to do, and it is not an
     * unlucky case: a film with no neighbours and no credential is the
     * commonest way for the ladder to come back empty.
     */
    if (!options.edits?.artworkPath) {
      this.update({ ...job, state: 'running', stage: 'planning', startedAt: job.startedAt ?? Date.now() })
      this.log(
        id,
        'info',
        'No artwork: nothing was found to write',
        'No file beside this one carries a picture, and no database answered with one. The edit asked for a ' +
          'picture and nothing else, so there is nothing left to do and the film was not copied.'
      )
      // Even here, where nothing is written. This job is the whole of what
      // is going to happen to this file, so a rule that asked for the words
      // either gets them now or does not get them at all.
      await this.readSubtitleWords(id, options, outputPath, signal)
      /*
       * And the name, which the plan asked for whether or not a picture was
       * found. "Unchanged" is about the bytes, so it is not said when the
       * name did change — a line reading "the file is unchanged; renamed to
       * …" would be a sentence arguing with itself.
       */
      const named = await this.renameAfterHeaderEdit(id, result.file.path, outputPath)
      this.finishHeaderWrite(
        id,
        named.finalPath,
        [
          // "Unchanged" is about the bytes, and it is the wrong word once
          // the name has changed: "the file is unchanged; renamed to …" is
          // a sentence arguing with itself.
          named.renamed ? 'no artwork was found; nothing was written into the file' : 'no artwork was found; the file is unchanged',
          ...named.notes
        ].join('; '),
        undefined,
        'blocked'
      )
      return true
    }

    this.update({ ...job, state: 'running', stage: 'planning', startedAt: job.startedAt ?? Date.now() })
    this.log(id, 'info', 'Planned actions', describePlan(result))

    // The same instant clone the tag write takes: it shares the file's data,
    // so it costs no time and almost no space.
    let backupPath: string | undefined
    try {
      backupPath = await cloneToBackup(result.file.path, settings, this.host)
    } catch (error) {
      this.log(id, 'warn', 'Could not make an instant backup; writing the picture without one', String(error))
    }
    if (backupPath) this.noteBackup(backupPath, result.file.path, true)

    const written = await this.putArtworkInPlace(
      id,
      options,
      result.file.path,
      // The usual line — "waiting for a rewrite" — points at a button that is
      // not there. This edit asks for a picture and nothing else, so there is
      // no conversion for the picture to ride in on, and a file with nothing
      // else wrong with it is planned as `none` and skipped. Saying so is
      // kinder than implying somebody could press something.
      'Nothing else about this file needs changing, so nothing is going to rewrite it, and only a rewrite could make room.'
    )
    /*
     * Four answers, four rows, read out of one table.
     *
     * It was a chain of comparisons with the last branch catching whatever
     * was left, which is how "no room" came to wear the row that means
     * something is wrong with this file and nothing can be done. `ARTWORK_ROW`
     * is a `Record` over the union instead, so a fifth answer cannot arrive
     * and be swept into the fourth without the compiler saying so first.
     */
    const row = ARTWORK_ROW[written]
    await this.readSubtitleWords(id, options, outputPath, signal)
    // And the name the plan resolved, which on the shipped naming templates
    // differs from the source name for most of a misnamed library. It is the
    // last thing done and the only part of this that may fail without
    // failing the repair: the picture is already in the header by now.
    const named = await this.renameAfterHeaderEdit(id, result.file.path, outputPath)
    this.finishHeaderWrite(
      id,
      named.finalPath,
      // Two of the four rows claim the file is unchanged, which stops being
      // true the moment it has a new name. See `ARTWORK_ROW`.
      [named.renamed ? row.whenRenamed : row.what, ...named.notes].join('; '),
      backupPath,
      row.outcome
    )
    return true
  }

  /**
   * The words, on a repair that is not going to rewrite the film.
   *
   * `readSubtitleText` is `header-safe`, which is right — reading a track's
   * words writes nothing into the film. What was wrong is that all three
   * header paths returned before the subtitle pass was ever reached, so a
   * rule that asked for the words silently did not get them, and the
   * commonest plan on this library is one of the three: an MP4 whose repair
   * writes metadata tags takes `tryTagsOnly`, which runs *ahead* of the
   * in-place edit, and the naming rule asks for the words with an empty
   * `trackChanges` on every file whose subtitle tracks are still undecided
   * — which is every file until something reads one.
   *
   * One method rather than the same call written out three times, because
   * three copies is three chances for the fourth header path somebody adds
   * to be the one that forgets.
   *
   * It is not free, and the rule's own description says so: an instant
   * header edit becomes a pass over the film. The user reaches it only by
   * switching on a rule that ships off, and having switched it on they want
   * the names. A plan that asked for nothing pays nothing — the first line
   * is the whole of the cost on every other repair.
   *
   * **`outputPath` is where the file is going, not where it is.** Both
   * header paths that rename — the in-place edit and the picture — call this
   * *before* the rename, so on a repair that gives the file a new name the
   * path handed in does not exist yet. That is inert today and only today:
   * the first line returns for an empty `readSubtitleText`, and the one plan
   * builder that can reach either path is `analyzeEditOnly`, which sets that
   * field to `[]` and nothing else (`edit-only.ts`). Give an edit-only plan
   * a subtitle to read and this would chase a file that is not there — so
   * whoever does that has to move the rename after this, or hand it
   * `result.file.path`.
   */
  private async readSubtitleWords(
    id: string,
    options: EnqueueOptions,
    outputPath: string,
    signal: AbortSignal
  ): Promise<void> {
    const { result, settings } = options
    if (result.plan.readSubtitleText.length === 0) return
    const scratch = await chooseScratch(outputPath, settings, this.host)
    await this.retimeSubtitles(id, result, settings, signal, {
      workingDirectory: scratch.directory ?? this.host.paths.dirname(outputPath),
      destinationPath: outputPath,
      // There is no ffmpeg run on any of these paths for a retimed track to
      // be an input to, so one would be a file left beside somebody's film.
      wordsOnly: true
    })
  }

  /**
   * End a repair that was written into the header where the file lies.
   *
   * One shape for both of them — the tag write and the picture — so the two
   * report their timings, their backup and their finish in the same words.
   */
  private finishHeaderWrite(
    id: string,
    path: string,
    what: string,
    backupPath?: string,
    outcome: JobOutcome = 'repaired'
  ): void {
    const running = this.jobs.get(id)
    if (!running) return
    const elapsed = running.startedAt ? Date.now() - running.startedAt : 0
    this.addPhase(id, 'in-place-edit', elapsed, { note: what })
    this.addPhase(id, 'total', elapsed)
    const finished = this.jobs.get(id) ?? running
    const seconds = finished.startedAt ? ((Date.now() - finished.startedAt) / 1000).toFixed(1) : '?'
    this.update({
      ...finished,
      state: 'done',
      outcome,
      stage: 'finished',
      outputPath: path,
      progress: { ...finished.progress, fraction: 1 },
      message: [
        what,
        backupPath
          ? `original kept in ${this.host.paths.join(BACKUP_LABEL, this.host.paths.basename(backupPath))}`
          : undefined
      ]
        .filter(Boolean)
        .join('; '),
      finishedAt: Date.now(),
      log: [...finished.log, { at: Date.now(), level: 'info', text: `Done in ${seconds}s` }]
    })
  }

  /**
   * Write the file's own tags without rewriting the file.
   *
   * A title or an episode number is text of any length, so it cannot be slotted
   * into the header the way a language tag can — which is why this used to mean
   * a full remux, reading and writing every byte of a film to change two words.
   * `mp4tags` does it properly: it keeps `free` padding beside the header and
   * rewrites the chunk-offset tables when the header grows, so `mdat` never
   * moves. The same library Subler uses, which is why that app is instant.
   *
   * Narrow on purpose. It runs only when writing tags is the *whole* repair: a
   * plan that also drops a track or re-encodes has to copy the file anyway, and
   * doing both would write the file twice.
   *
   * Returns false for anything it will not do, and the ordinary remux follows.
   *
   * It takes the signal because a plan asking for the subtitles' words gets
   * them before this finishes, and that is a pass over the film. This is the
   * path that matters most for it: it runs ahead of the in-place edit, and a
   * plan of tags plus a read is the commonest shape on a library like this
   * one. See `readSubtitleWords`.
   */
  private async tryTagsOnly(
    id: string,
    options: EnqueueOptions,
    outputPath: string,
    signal: AbortSignal
  ): Promise<boolean> {
    const { result, settings } = options
    const tags = result.plan.metadataTags
    if (!tags || Object.keys(tags).length === 0) return false

    const mp4tags = this.binaries.mp4tagsPath
    if (!mp4tags) return false
    if (this.host.kind === 'remote') return false
    // Writing where the file lies is the whole point; somewhere else is a copy.
    if (settings.outputPlacement !== 'in-place' || outputPath !== result.file.path) return false
    if (!isMp4Container(result.file.extension)) return false
    if (!canWriteWithMp4Tags(tags)) return false

    // Everything else the plan might do needs the file rewritten. Tags have to
    // be all of it.
    if (!isTagEditOnly(result)) return false

    const job = this.jobs.get(id)
    if (!job) return false

    const args = buildMp4TagsCommand(result.file.path, tags)
    if (args.length === 0) return false

    this.update({
      ...job,
      state: 'running',
      stage: 'planning',
      startedAt: job.startedAt ?? Date.now(),
      command: [mp4tags, ...args]
    })
    this.log(id, 'info', 'Planned actions', describePlan(result))

    // The same instant clone the header editor takes: it shares the file's
    // data, so it costs no time and almost no space.
    let backupPath: string | undefined
    try {
      backupPath = await cloneToBackup(result.file.path, settings, this.host)
    } catch (error) {
      this.log(id, 'warn', 'Could not make an instant backup; writing the tags without one', String(error))
    }
    if (backupPath) this.noteBackup(backupPath, result.file.path, true)

    this.log(
      id,
      'info',
      `Writing ${Object.keys(tags).length} tag${Object.keys(tags).length === 1 ? '' : 's'} into the file`,
      `${Object.entries(tags)
        .map(([key, value]) => `${key} = ${value || '(cleared)'}`)
        .join('\n')}\n\n` +
        'Written into the header where the file lies. The film itself is not copied, ' +
        'so this takes about as long on a 40 GB file as on a 40 MB one.'
    )

    try {
      await this.host.exec(mp4tags, args, { timeoutMs: 120_000 })
      // The rating, the cast and the series description, which mp4tags has no
      // flag for. Same file, same header, nothing copied.
      const written = await writeFreeformRecord(result.file.path, tags, this.host)
      if (written?.changed) this.log(id, 'info', 'Wrote the tags mp4tags has no flag for', written.note)
    } catch (error) {
      // Nothing is half-written: mp4tags either rewrites the header or leaves
      // it. The remux still works, so this is a fallback and not a failure.
      this.log(id, 'warn', 'Could not write the tags in place; falling back to a full rewrite', String(error))
      return false
    }

    // The tags are written. The picture is a separate question with its own
    // answer, which is why it has its own `try`: a header with no room for a
    // poster is not a reason to rewrite a forty-gigabyte film.
    await this.putArtworkInPlace(id, options, result.file.path)

    // The same gate the header editor uses: what does the file say now?
    let written: MediaFile
    try {
      written = await probeFile(result.file.path, {
        ffprobePath: this.binaries.ffprobePath,
        host: this.host
      })
      const missing = Object.entries(tags).filter(([key, value]) => {
        const got = Object.entries(written.tags).find(([name]) => name.toLowerCase() === key)?.[1]
        return value.trim() === '' ? got != null && got.trim() !== '' : (got ?? '') !== value
      })
      if (missing.length > 0) {
        throw new Error(`the file does not read back with ${missing.map(([key]) => key).join(', ')}`)
      }
    } catch (error) {
      this.log(id, 'warn', 'The tags did not verify; falling back to a full rewrite', String(error))
      return false
    }

    /*
     * And where is the index now?
     *
     * `mp4tags` keeps `free` padding beside the header so it can grow without
     * moving `mdat`. When what is being written outgrows that padding it does
     * the other thing it can do: it writes the header at the end of the file.
     * Measured, not assumed — a faststart m4v given a title, a year and a
     * summary comes back with its index at the back.
     *
     * Left there, the job reports success and the next scan reports a blocker
     * this repair caused, which is a second pass over the whole film for
     * something that was right before it started. So it is put back here, in
     * the job that moved it, and the file is left no worse than it was found.
     */
    if (result.file.faststart === true && written.faststart === false) {
      this.log(
        id,
        'info',
        'The tags outgrew the padding beside the index, so mp4tags moved the index to the end',
        'Putting it back at the front now, in this job, rather than leaving the next scan to report it.'
      )
      if (!(await this.putIndexBack(id, result.file.path))) {
        // Whatever could not be done cheaply, the ordinary rewrite does as a
        // matter of course: every MP4 this app writes comes out index-first.
        this.log(id, 'warn', 'Could not put the index back on its own; falling back to a full rewrite')
        return false
      }
    }

    // Last, after every way out of this method that falls back to the full
    // rewrite: that rewrite reads the words itself, and reading them twice
    // would be two passes over the film for one answer.
    await this.readSubtitleWords(id, options, outputPath, signal)
    this.finishHeaderWrite(id, result.file.path, 'tags written in place — nothing copied', backupPath)
    return true
  }

  private async execute(
    id: string,
    options: EnqueueOptions,
    outputPath: string,
    signal: AbortSignal
  ): Promise<void> {
    const { result } = options
    const current = this.jobs.get(id)
    if (!current) return
    const finishedExecuting = begin('job', `repairing ${this.host.paths.basename(result.file.path)}`, { ref: id })
    try {
      await this.repair(id, options, outputPath, signal, current)
      // A cancel that lands while the file is still being looked at makes
      // `repair` return quietly before it reaches the part that reports one,
      // and the row would go on saying "running" for a repair that is gone.
      const left = this.jobs.get(id)
      if (signal.aborted && left && !isFinished(left.state)) {
        this.update({
          ...left,
          state: 'cancelled',
          message: 'Cancelled',
          finishedAt: Date.now(),
          log: [...left.log, { at: Date.now(), level: 'warn', text: 'Cancelled' }]
        })
      }
      finishedExecuting()
    } catch (error) {
      finishedExecuting({ failed: error })
      throw error
    } finally {
      // Here and not inside the repair, because every way out of a repair
      // passes through this: the mux has either read the retimed tracks by
      // now or will never run. See `sweepRetimed`.
      await this.sweepRetimed(id)
    }
  }

  /** The repair itself; `execute` wraps this so the report can time it. */
  private async repair(
    id: string,
    options: EnqueueOptions,
    outputPath: string,
    signal: AbortSignal,
    current: Job
  ): Promise<void> {
    const { result, settings, caps } = options

    /*
     * Running from here, not from the mux.
     *
     * The row used to go on saying "Queued" until ffmpeg was about to be
     * handed a command, and everything before that — the two checks below, a
     * subtitle pass, and a Dolby Vision conversion that reads the whole film —
     * happened under a word that means "has not started". A profile 7
     * conversion of a 60 GB film is an hour of work spent looking like a file
     * waiting its turn behind something else. The stage says which part of it
     * is happening; the state only has to be true.
     */
    this.update({ ...current, state: 'running', stage: 'connecting', startedAt: Date.now() })

    // Language tags and default flags are fixed-width fields in the moov
    // atom, so they can be written straight into the file. Rewriting 6 GB
    // across a network share to change four bytes is the slowest thing this
    // app does, and for most of a real library it is all a repair amounts to.
    // Reaching the file at all is a step of its own when it is on another
    // machine: an unreachable host hangs here, not in ffmpeg.
    const checkStarted = performance.now()
    // Tags first: a tag edit is the one repair that needs neither a copy nor a
    // header patch, and asking about it before the patcher keeps the patcher's
    // refusal reasons about the things it actually refuses.
    //
    // Both of these run while the row still reads "Queued", because neither
    // has committed to anything yet — which is why they are traced by name. A
    // repair that appears not to have started is usually one of these waiting
    // on a file server, and without this the log shows nothing at all.
    if (
      await timed('job', 'checking whether tags alone would do', () => this.tryTagsOnly(id, options, outputPath, signal), id)
    ) {
      return
    }
    // And the other thing that goes into the header: a picture, where that is
    // the only thing being asked for. Second, so that an edit with tags *and*
    // a picture takes the tag path, which writes both in one go.
    if (
      await timed(
        'job',
        'checking whether the picture alone would do',
        () => this.tryArtworkOnly(id, options, outputPath, signal),
        id
      )
    ) {
      return
    }
    if (
      await timed(
        'job',
        'checking whether the header can be edited in place',
        () => this.tryInPlace(id, options, outputPath, signal),
        id
      )
    ) {
      return
    }
    const checkMs = performance.now() - checkStarted

    // Where this repair writes. Beside the destination unless a scratch
    // folder was set and is worth using, in which case the finished file is
    // copied back afterwards — see `promoteFromScratch`. Decided before
    // anything else writes a byte, because the Dolby Vision conversion and
    // the subtitle pass below both write working files, and one of them is
    // the size of the film's video track.
    const scratch = await chooseScratch(outputPath, settings, this.host)
    if (scratch.directory) await this.sweepScratch(id, scratch.directory)

    // Before the repair, not after: the retimed tracks are inputs to it. The
    // measurement reads the audio from end to end, which is why it is only
    // done when the plan actually asked for it.
    //
    // The working folder is the scratch folder where there is one and the
    // output's own folder otherwise, which is what "beside the file being
    // written" has always meant here and what the code did not do: it wrote
    // beside the *source* film, and on a library kept on a read-only share
    // that is the difference between a repair working and failing.
    const retimedSubtitles = await timed(
      'job',
      'checking subtitle timing',
      () =>
        this.retimeSubtitles(id, result, settings, signal, {
          workingDirectory: scratch.directory ?? this.host.paths.dirname(outputPath),
          destinationPath: outputPath
        }),
      id
    )
    if (signal.aborted) return

    // Likewise an input: the converted Dolby Vision stream is a file on disk
    // by the time ffmpeg is asked to mux anything.
    /** Set when the repair fails, so the conversion survives for a retry. */
    let keepConverted = false
    const convertedVideo = await timed(
      'job',
      'converting Dolby Vision if needed',
      /*
       * The temp folder, then beside the destination — never beside the source.
       *
       * The temp folder rather than `scratch.directory` because the two differ
       * exactly when the temp folder shares a volume with the destination:
       * `chooseScratch` refuses then, since staging the *output* there would
       * buy a second write. This file is not the output — it is written, read
       * once and deleted — so that refusal says nothing about it, and taking
       * it as an answer sent tens of gigabytes to the folder the source is in,
       * over SMB, on the one share the app promises never to write to.
       *
       * And beside the destination when there is no temp folder at all, which
       * is the same answer `retimeSubtitles` gets one call above. That fallback
       * used to be the source film's folder, which is the same bug reached by
       * a different road: a library on a read-only mount has nowhere to put
       * 38 GB, and the repair fails after the conversion rather than before it.
       */
      async () =>
        this.convertDolbyVision7(
          id,
          result,
          signal,
          (await workingFolder(settings, this.host)) ?? this.host.paths.dirname(outputPath)
        ),
      id
    )
    if (signal.aborted) {
      if (convertedVideo) await this.host.remove(convertedVideo.path).catch(() => {})
      return
    }

    // A picture is a nicety and may have gone by the time a queued job runs:
    // a poster that is not there is no poster, never a failed repair. An
    // empty file is the same thing — ffmpeg refuses an input of no bytes, and
    // refusing it here is the difference between no picture and no repair.
    // So is a directory at that name, which on macOS stats with a size:
    // handed to ffmpeg as an input it fails the whole repair over a poster.
    const artworkPath = options.edits?.artworkPath
    const stated = artworkPath ? await this.host.stat(artworkPath).catch(() => undefined) : undefined
    const artworkThere = stated && !stated.isDirectory && stated.sizeBytes > 0

    const { args, encoderLabel, outputs } = buildRepairCommand({
      result,
      settings,
      caps,
      outputPath,
      retimedSubtitles,
      convertedVideo,
      artwork: artworkPath && artworkThere ? { path: artworkPath } : undefined
    })
    // Reassigned by the staging step: from then on this is the file beside
    // the destination, and it is what a failure has to clean up.
    let temporaryPath = scratch.directory
      ? scratchPathFor(outputPath, scratch.directory, this.host)
      : temporaryPathFor(outputPath, this.host)
    const writtenPath = temporaryPath
    this.claim(id, writtenPath)
    const finalArgs = redirectOutput(args, outputPath, temporaryPath)

    const ffmpegCommand = [this.binaries.ffmpegPath, ...finalArgs]
    // When moving the index is the whole repair, qt-faststart does it in one
    // read and one write; ffmpeg would remux and then rewrite the file again.
    const qtFaststartPath = this.binaries.qtFaststartPath
    const qtCommand =
      qtFaststartPath && isIndexMoveOnly(result) ? [qtFaststartPath, result.file.path, temporaryPath] : undefined

    // Re-read rather than reusing the snapshot above: `tryInPlace` logs why it
    // gave up, and spreading the older copy would drop that entry.
    const beforeFfmpeg = this.jobs.get(id) ?? current
    this.update({
      ...beforeFfmpeg,
      state: 'running',
      stage: 'planning',
      // Kept from when the repair actually began, which is before this: a
      // Dolby Vision conversion that ran first is part of what it cost.
      startedAt: beforeFfmpeg.startedAt ?? Date.now(),
      command: qtCommand ?? ffmpegCommand,
      message: encoderLabel ? `Encoding with ${encoderLabel}` : undefined
    })

    this.log(id, 'info', 'Planned actions', describePlan(result))
    const announceFfmpeg = (): void => {
      this.log(
        id,
        'info',
        encoderLabel ? `Running ffmpeg (${encoderLabel})` : 'Running ffmpeg (stream copy)',
        quoteCommand(ffmpegCommand)
      )
      this.log(id, 'info', 'Writing to a temporary file first', writtenPath)
    }

    if (scratch.directory) {
      this.log(
        id,
        'info',
        `Writing into the scratch folder first: ${scratch.directory}`,
        'ffmpeg writes thousands of small blocks, which is the slowest way to use a network share. Writing ' +
          'here instead puts the finished file on a fast disk, and the share then takes one sequential copy ' +
          'of a file that is already whole.\n\nThe original is moved aside first, and is put straight back ' +
          'under its own name if the copy does not finish.'
      )
    } else if (settings.scratchDirectory.trim().length > 0 && scratch.refusal && scratch.refusal !== 'off') {
      this.log(id, 'info', 'The scratch folder was not used for this repair', SCRATCH_REFUSAL[scratch.refusal])
    }

    if (!qtCommand) announceFfmpeg()

    this.addPhase(id, 'in-place-check', checkMs, { note: 'no in-place edit was possible, so the file is rewritten' })
    this.mergeMetrics(id, { sourceBytes: result.file.sizeBytes, durationSeconds: result.file.durationSeconds })

    // Timestamps rather than wrapped calls: each stage is one await in a
    // sequence, and bracketing them individually would bury the sequence.
    this.setStage(id, 'copying')
    // Set once the repaired file is in place. A failure after that is a
    // failure with the repair already done, and must not be reported — or
    // cleaned up after — as though nothing had been touched.
    let promotedTo: string | undefined
    // How to put the header back as ffmpeg wrote it, and whether that was
    // done. Only the append path can be undone cheaply; both are recorded.
    let headerUndo: HeaderUndo | undefined
    let headerPutBack = false

    try {
      // ffmpeg writes the temporary file beside the destination, and it will
      // not create the folder to put it in. An output directory that mirrors
      // the library has a folder per film, so the first repair into a new one
      // asked ffmpeg to open a file in a directory that did not exist yet and
      // it stopped with "No such file or directory" before reading a frame.
      // `promoteOutput` makes the folder too, but that is long after this.
      await this.host.mkdirp(this.host.paths.dirname(temporaryPath))
      // After the folder exists, so the output volume is a real answer rather
      // than "unknown" on the very repair that creates it.
      await this.recordVolumes(id, result.file.path, outputPath)

      let probed: MediaFile | undefined
      let outputBytes: number | undefined
      if (qtCommand) {
        probed = await this.moveIndexWithQtFaststart(id, result, qtCommand, temporaryPath, signal)
        if (probed) {
          outputBytes = probed.sizeBytes
        } else {
          const job = this.jobs.get(id)
          if (job) this.update({ ...job, command: ffmpegCommand, progress: { fraction: 0 } })
          announceFfmpeg()
        }
      }

      if (!probed) {
        try {
          outputBytes = await this.remux(id, result, finalArgs, temporaryPath, signal)
        } catch (error) {
          // ffmpeg names the stream it refused in its own numbering, which
          // appears nowhere else in this app. Translated before it becomes
          // the job's message, so the report says which track it was.
          throw this.nameTheTrack(id, error, outputs, result.file)
        }

        /*
         * The rating, the cast and the series description, written into the
         * header ffmpeg has just finished writing.
         *
         * Here rather than in the ffmpeg arguments because ffmpeg has no way
         * to write them: it drops a key it does not know rather than failing
         * on it, so an edit setting a certificate would come back looking
         * applied and be gone. Before the verify, so that what is checked and
         * what is filed is the finished file.
         */
        if (toMp4Container(temporaryPath, this.host)) {
          try {
            const written = await writeHeader(
              temporaryPath,
              {
                tags: tagsFromRecord(result.plan.metadataTags ?? {}),
                // The chapter track, which has no stream specifier to name it
                // by and so comes out of ffmpeg called `SubtitleHandler`.
                chapterName: HANDLER_NAMES.chapter
              },
              this.host
            )
            if (written.changed) this.log(id, 'info', 'Finished the header ffmpeg could not', written.note)
            headerUndo = written.undo

            /*
             * And where is the index now?
             *
             * ffmpeg's `+faststart` leaves no `free` padding beside the
             * header it has just moved to the front, so there is nowhere for
             * these three tags to go: `writeHeader` takes its other path and
             * puts the new header at the end of the file. Measured, not
             * assumed — a one-second test film written with `+faststart` and
             * given nothing but a rating comes back with its index at the
             * back.
             *
             * So every MP4 this app wrote carrying a rating, a cast or a
             * series description came out with its index at the end: the
             * exact fault `check.mp4-faststart` exists to catch, caused by
             * the repair that was meant to fix it. An episode showed it
             * every time, because the series description is a tag only an
             * episode has.
             *
             * The same answer the in-place path already gives, and for the
             * same reason: put it back here, in the job that moved it,
             * rather than leave the next scan to report a blocker this
             * repair caused and pay for a second pass over the whole film.
             */
            if (written.changed && !written.inPlace) {
              this.log(
                id,
                'info',
                'The tags would not fit beside the index, so they were written past the end of the film',
                'Moving the index back to the front now, in this job, so the file this repair produces is one ' +
                  'a remote client can start playing without fetching all of it.'
              )
              if (await this.putIndexBack(id, temporaryPath)) {
                // The file has been rewritten, so the offsets this recorded
                // point into a file that no longer exists. There is nothing
                // left to undo and nothing that could safely be undone.
                headerUndo = undefined
              } else {
                this.log(
                  id,
                  'warn',
                  'The index could not be moved back, so it is at the end of this file',
                  'The film itself is correct and plays. A remote client will stall on it, and the next scan ' +
                    'will report the index position so it can be fixed on its own.'
                )
              }
            }
          } catch (error) {
            // Not fatal: the film is correct and one tag is missing, which is
            // a better outcome than throwing the repair away over it.
            this.log(id, 'warn', 'Could not write the rating, cast or series description', String(error))
          }
        }

        // Confirm the output is a readable media file with the streams we asked
        // for. ffmpeg can exit 0 having produced something unplayable.
        this.setStage(id, 'verifying')
        const verifyStarted = performance.now()
        try {
          probed = await this.verifyOutput(id, temporaryPath, signal, scratch.directory !== undefined)
        } catch (error) {
          if (signal.aborted || !headerUndo) throw error
          /*
           * The last thing to touch this file was the header write, and the
           * file will now not read. That is either cause or coincidence, and
           * nothing in the log can tell which — so the write is undone and
           * the question asked again. The answer settles it both ways: the
           * file reads, and the repair is saved at the cost of a few tags; or
           * it does not, and ffmpeg's own output was never readable, which is
           * worth saying out loud rather than leaving somebody to deduce it.
           */
          this.log(
            id,
            'warn',
            'The output would not read back, so the header was put back as ffmpeg wrote it',
            `${error instanceof Error ? error.message : String(error)}\n\n` +
              'Writing the rating, cast and series description replaces the file’s header. That is the ' +
              'last thing to have touched this file, which makes it a suspect and not yet a cause. ' +
              'Putting it back and reading again is what tells the two apart.'
          )
          probed = await this.verifyAfterUndo(id, temporaryPath, headerUndo, error, signal, scratch.directory !== undefined)
          headerPutBack = true
        }
        this.addPhase(id, 'verify', performance.now() - verifyStarted)
      }
      this.log(id, 'info', 'Re-probed the output', describeStreams(probed))
      const problem = outputProblem(result.file, probed)
      if (problem) throw new Error(problem)

      // Bring it back from the scratch folder, if that is where it was
      // written. Nothing the original depends on has happened yet, and a copy
      // that fails puts the original back under its own name.
      let scratchPromotion: Promoted | undefined
      if (scratch.directory) {
        this.setStage(id, 'staging')
        const total = probed.sizeBytes
        const staging = this.jobs.get(id)
        if (staging) this.update({ ...staging, progress: { ...staging.progress, fraction: 0 } })

        // How many of these run at once is a setting; one, unless the link
        // was measured and told otherwise. Whether this one had to wait for
        // its turn decides what to do with the queue slot it is holding.
        const atOnce = this.copyGate.allowed
        const waitStarted = performance.now()
        let waitedItsTurn = false
        if (this.copyGate.tryEnter()) {
          // Nothing else is writing, so this job goes straight through — and
          // from here on it only writes. Its slot is worth more to a file
          // that still has to be read, which is what keeps as many reads
          // running as Settings asks for while this copy goes on.
          if (this.queue.releaseSlot(id)) {
            this.log(
              id,
              'info',
              'Started reading the next file while this one is copied back',
              'The rest of this repair is one rename and one copy. It gave its place in the queue up for it, so ' +
                'the number of files being read at once is the number Settings asks for, with this copy ' +
                'alongside them rather than instead of one.'
            )
          }
        } else {
          waitedItsTurn = true
          this.log(
            id,
            'info',
            atOnce === 1
              ? 'Waiting for the copy ahead of this one to finish'
              : `Waiting for a turn: ${atOnce} copies are already running`,
            (atOnce === 1
              ? 'One file is copied back at a time. Two at once make a disk seek between two streams and a ' +
                'share split its upstream in half, and both finish later than they would have done in turn.'
              : `This destination is set to take ${atOnce} copies at once, and that many are running.`) +
              '\n\nNothing is at risk while it waits: the repair is whole in the scratch folder and the ' +
              'original is untouched.'
          )
          const waitingJob = this.jobs.get(id)
          if (waitingJob) this.update({ ...waitingJob, message: 'waiting to copy back' })
          if (!(await this.copyGate.enter(signal))) throw new Error('Cancelled while waiting to copy back')
        }
        // Recorded whenever there was a wait at all, however short. A
        // threshold would hide the very case the measurement is for: a queue
        // whose files each wait a little is a queue that is too wide for the
        // link, and that only shows up when the small waits are counted.
        if (waitedItsTurn) {
          const waitedMs = performance.now() - waitStarted
          this.addPhase(id, 'copy-wait', waitedMs, {
            note: 'another repair was copying to the destination'
          })
          // Counted towards the case for widening: waits are the cost of the
          // current width, and the queue offers to try one more only when
          // they are adding up.
          this.copyRates.waited(waitedMs)
        }

        const stageStarted = performance.now()
        this.copyRates.began(id, stageStarted)
        try {
          const started = this.jobs.get(id)
          if (started) this.update({ ...started, message: undefined })
          this.log(
            id,
            'info',
            'Moving the original aside, then copying the repair into its place',
            `from       ${writtenPath}\ninto       ${outputPath}`
          )
          // The copy *is* the promotion. It writes straight to the name the
          // file will keep, so there is one pass over the link and no
          // second file beside the destination to rename afterwards.
          scratchPromotion = await promoteFromScratch(
            writtenPath,
            outputPath,
            result.file.path,
            settings,
            this.host,
            (copied) => {
              // Every sample, whatever the stage says: this is the only
              // measurement of what the link is carrying, and it is summed
              // across the copies running rather than kept per file.
              this.copyRates.progress(id, copied, performance.now())
              const job = this.jobs.get(id)
              if (!job || job.stage !== 'staging' || !total) return
              this.update({ ...job, progress: { ...job.progress, fraction: Math.min(1, copied / total) } })
            }
          )
        } finally {
          // `total` trues up a copy that finished between two samples; a
          // small file can move every byte without ever being sampled.
          this.copyRates.finished(id, performance.now(), total)
          this.copyGate.leave()
        }
        const stageMs = performance.now() - stageStarted
        this.addPhase(id, 'stage', stageMs, {
          bytes: total,
          note: 'copied out of the scratch folder onto the destination volume'
        })
        const rate = stageMs > 0 && total ? Math.round(total / 1024 / 1024 / (stageMs / 1000)) : undefined
        this.log(
          id,
          'info',
          rate
            ? `Copied it back at about ${rate} MB/s${atOnce > 1 ? `, with ${atOnce} copies allowed at once` : ''}`
            : 'Copied it back',
          "It went straight to the original's own name. The original was moved aside first, and goes back " +
            'under that name if the copy does not finish.'
        )
      }

      this.setStage(id, 'promoting')
      const promoteStarted = performance.now()
      const { finalPath, backupPath, originalLeft } =
        scratchPromotion ??
        (await promoteOutput(temporaryPath, outputPath, result.file.path, settings, this.host))
      promotedTo = finalPath
      if (backupPath) this.noteBackup(backupPath, result.file.path)
      if (settings.outputPlacement === 'in-place' && finalPath !== outputPath) {
        this.log(
          id,
          'warn',
          `A different file was already at ${this.host.paths.basename(outputPath)}, so it was left alone`,
          `kept       ${outputPath}\nrepaired   ${finalPath}\n\n` +
            'Replacing the original was asked for; that file was not. The repaired file took the next free name.'
        )
      }
      if (originalLeft) {
        this.log(
          id,
          'warn',
          'The repaired file is in place, but the original could not be cleared away',
          `${result.file.path}\n\n${originalLeft}\n\nBoth files are there. Nothing was lost.`
        )
      }
      this.addPhase(id, 'promote', performance.now() - promoteStarted, {
        bytes: outputBytes,
        note: backupPath ? 'moved the original into the backup folder, then the output into place' : undefined
      })
      this.log(
        id,
        'info',
        originalLeft
          ? 'Wrote the repaired file beside the original'
          : backupPath
            ? 'Replaced the original (backed up first)'
            : 'Replaced the original',
        backupPath ? `now        ${finalPath}\noriginal   ${backupPath}` : `now        ${finalPath}`
      )

      const notes: string[] = []
      // Writing beside the original, or into an output folder, leaves the
      // source file untouched — so the row it was started from goes on
      // reporting the same faults, correctly. Say where the fixed file went,
      // or "done" next to an unchanged status reads as a repair that failed.
      if (finalPath !== result.file.path) notes.push(`written to ${this.host.paths.basename(finalPath)}`)
      if (backupPath) notes.push(`original kept in ${this.host.paths.join(BACKUP_LABEL, this.host.paths.basename(backupPath))}`)
      if (retimedSubtitles.length > 0) {
        notes.push(`${retimedSubtitles.length} subtitle track${retimedSubtitles.length === 1 ? '' : 's'} retimed`)
      }
      // The film is right and some of its tags are not, which is a different
      // thing from a clean repair and is said rather than left to be noticed.
      if (headerPutBack) notes.push('the rating, cast and series description could not be written')

      const running = this.jobs.get(id)
      if (running) {
        this.addPhase(id, 'total', running.startedAt ? Date.now() - running.startedAt : 0)
        const job = this.jobs.get(id) ?? running
        const seconds = job.startedAt ? ((Date.now() - job.startedAt) / 1000).toFixed(1) : '?'
        this.update({
          ...job,
          state: 'done',
          outcome: 'repaired',
          stage: 'finished',
          outputPath: finalPath,
          progress: { ...job.progress, fraction: 1 },
          message: notes.length > 0 ? notes.join('; ') : undefined,
          finishedAt: Date.now(),
          log: [...job.log, { at: Date.now(), level: 'info', text: `Done in ${seconds}s` }]
        })
      }
    } catch (error) {
      // Worth keeping only for a retry, so not for a cancel: somebody who
      // stopped the repair did not ask to leave a film's worth of scratch
      // behind.
      keepConverted = !signal.aborted
      // A promotion that stopped half way and could not be undone has left the
      // repaired file in its temporary as the only copy beside the library —
      // tidying that away is how a failed move used to become a lost file.
      const stranded = error instanceof PromoteError
      if (!stranded && !promotedTo) await discardTemporary(temporaryPath, this.host)
      const running = this.jobs.get(id)
      if (!running) return
      const cancelled = signal.aborted
      this.addPhase(id, 'total', running.startedAt ? Date.now() - running.startedAt : 0)
      const job = this.jobs.get(id) ?? running
      const text = cancelled
        ? 'Cancelled'
        : (this.connectionLost(error) ??
          this.writeRefused(id, error, temporaryPath) ??
          (error instanceof Error ? error.message : String(error)))

      // ffmpeg's own stderr is the part worth sharing; without it a failure
      // report says only that something went wrong.
      const detail =
        error instanceof FfmpegError
          ? `exit code ${error.exitCode ?? 'unknown'}\n\n${error.stderrTail || '(ffmpeg printed nothing to stderr)'}`
          : // A refused output is reported in one line, and the line ffprobe
            // leads with is seldom the reason. The whole of what it printed
            // goes here, where there is room for it.
            error instanceof ProbeError
            ? error.detail
            : undefined

      this.update({
        ...job,
        state: cancelled ? 'cancelled' : 'failed',
        message: text,
        finishedAt: Date.now(),
        log: [
          ...job.log,
          { at: Date.now(), level: cancelled ? 'warn' : 'error', text, detail },
          // Only what is true is said here. This line used to be fixed, and
          // claimed the original was untouched after it had been moved.
          stranded
            ? {
                at: Date.now(),
                level: 'error',
                text: 'Kept both files where they are; nothing was deleted',
                detail: `original   ${error.backupPath}\nrepaired   ${error.temporaryPath}`
              }
            : promotedTo
              ? { at: Date.now(), level: 'info', text: 'The repaired file is already in place', detail: promotedTo }
              : {
                  at: Date.now(),
                  level: 'info',
                  text: 'Discarded the temporary file; the original is untouched',
                  detail: temporaryPath
                }
        ]
      })
    } finally {
      // No longer being written, however it ended. `activeTemporaryPaths`
      // already ignores a job that is not queued or running, so this changes
      // nothing a sweep sees; it keeps the map from growing by one entry per
      // repair for as long as the app is open.
      this.writingTo.delete(id)
      this.refused.delete(id)
      /*
       * The converted Dolby Vision stream is the size of the film's video,
       * and of no use once the mux has read it — so on success and on cancel
       * it goes, because a scratch file that large left behind is its own
       * kind of bug.
       *
       * A failure is the one case where it is worth more than the space it
       * takes. It cost one pass over the whole film to make and the next
       * attempt at the same file would make exactly the same bytes; keeping
       * it turns a twenty-two minute retry into a mux. It is named from the
       * film, so only that film's next attempt finds it, and a sweep clears
       * it ten minutes after nothing is writing it if there is no next
       * attempt.
       */
      if (convertedVideo && !keepConverted) {
        await this.host.remove(convertedVideo.path).catch(() => {})
      }
    }
  }

  /**
   * ssh's own failure, told apart from ffmpeg's.
   *
   * 255 is the exit code ssh reserves for its own errors, and ffmpeg does not
   * use it — so a repair that comes back with 255 and nothing on stderr is the
   * link going down, not the encode failing. Saying so is the difference
   * between "try again" and "go and look at the file".
   */
  /**
   * A folder that refused the write, told apart from a film ffmpeg choked on.
   *
   * ffmpeg reports both the same way — a negative exit code and a line of
   * stderr — and the code for a refused write is the errno negated, so this
   * arrives as `ffmpeg exited with code -13`. Said that way it sends somebody
   * to look at the film, which is the one thing that is fine. The folder is
   * named rather than the file because the permission is the folder's, and
   * fixing it fixes everything else in there at the same time.
   *
   * The path ffmpeg printed is preferred over the temporary file's own folder:
   * they are the same in every ordinary case, and where they are not, the one
   * ffmpeg named is the one that said no.
   */
  private writeRefused(id: string, error: unknown, temporaryPath: string): string | undefined {
    const earlier = this.refused.get(id) ?? []
    const text = error instanceof Error ? error.message : String(error)
    const stderr = error instanceof FfmpegError ? error.stderrTail : ''
    const denied =
      (error instanceof FfmpegError && error.exitCode === FFMPEG_ACCESS_DENIED) ||
      isAccessDenied(text) ||
      isAccessDenied(stderr)
    if (!denied) return undefined

    const named = refusedPath(stderr) ?? refusedPath(text)
    const folder = named ? this.host.paths.dirname(named) : this.host.paths.dirname(temporaryPath)
    return accessDeniedMessage(folder, earlier)
  }

  private connectionLost(error: unknown): string | undefined {
    if (this.host.kind !== 'remote') return undefined
    if (!(error instanceof FfmpegError) || error.exitCode !== 255) return undefined
    const detail = error.stderrTail.trim().split('\n')[0]
    return `The connection to ${this.host.label} dropped while the repair was running${detail ? ` (${detail})` : ''}. Nothing was promoted, and the original is untouched.`
  }

  /**
   * The ffmpeg run itself: remux or re-encode into the temporary file, with
   * progress, milestones and the timing of the second pass that moves an MP4
   * index. Resolves with the size of what it wrote.
   */
  private async remux(
    id: string,
    result: AnalysisResult,
    finalArgs: string[],
    temporaryPath: string,
    signal: AbortSignal
  ): Promise<number | undefined> {
    // Progress milestones, so a long copy leaves a trail in the log.
    let loggedMilestone = -1
    let announcedFinalise = false
    const ffmpegStarted = performance.now()
    let lastProgressAt = 0
    let finaliseFrom: number | undefined
    let lastSpeed: string | undefined
    // The last figure ffmpeg gave for what it had written. Held against the
    // file system's own answer below, which does not always agree.
    let lastBytesWritten: number | undefined

    await runFfmpeg({
      ffmpegPath: this.binaries.ffmpegPath,
      args: finalArgs,
      durationSeconds: result.file.durationSeconds,
      expectedBytes: result.file.sizeBytes,
      signal,
      spawn: (command, commandArgs) => this.host.spawnProcess(command, commandArgs),
      // Closing the ssh connection does not reliably stop ffmpeg on the far
      // end; the temporary path is unique to this job, so the host can find
      // and stop exactly that process.
      onAbort: () => void this.host.kill(temporaryPath),
      onProgress: (progress) => {
        const job = this.jobs.get(id)
        if (!job || job.state !== 'running') return
        this.update({ ...job, progress })
        lastProgressAt = performance.now()
        if (progress.speed) lastSpeed = progress.speed
        if (progress.bytesWritten != null) lastBytesWritten = progress.bytesWritten
        // Everything after the last byte is reported is the finalising pass,
        // which is where an MP4 index move hides.
        if (finaliseFrom == null && progress.fraction >= 0.999) {
          finaliseFrom = performance.now()
          // ffmpeg reports nothing during the index move, so the step itself
          // is the only sign that anything is still happening.
          if (result.plan.faststart) this.setStage(id, 'finalising')
        }

        // A multi-gigabyte remux over a network share runs for minutes with
        // nothing to show for it, which is indistinguishable from a hang.
        // Milestones go in the log so the report carries evidence of
        // movement rather than stopping at "writing to a temporary file".
        const milestone = Math.floor(progress.fraction * 10) * 10
        if (milestone > loggedMilestone && milestone < 100) {
          loggedMilestone = milestone
          // ffmpeg reports no position on some sources, and "0:00 of
          // 30:56" reads like a stall; bytes written are always real.
          const position =
            progress.outTimeSeconds > 0
              ? `${formatSeconds(progress.outTimeSeconds)} of ${formatSeconds(result.file.durationSeconds ?? 0)}`
              : progress.bytesWritten
                ? `${formatBytes(progress.bytesWritten)} written`
                : 'in progress'
          const speed = progress.speed ? `  speed ${progress.speed}` : ''
          this.log(id, 'info', `${milestone}% copied`, `${position}${speed}`)
        }

        // The index move is a second pass over the whole file, and ffmpeg
        // reports no progress during it. On a network share it can take as
        // long again as the copy, so say so rather than appearing stuck at
        // 100%.
        if (!announcedFinalise && progress.fraction >= 0.999 && result.plan.faststart) {
          announcedFinalise = true
          this.log(
            id,
            'info',
            'Moving the index to the front',
            'ffmpeg rewrites the whole file to do this and reports no progress while it runs. ' +
              'On a network share it can take about as long as the copy itself.'
          )
        }
      }
    })

    const ffmpegMs = performance.now() - ffmpegStarted
    if (signal.aborted) throw new Error('Cancelled')
    this.log(id, 'info', 'ffmpeg finished cleanly')

    const outputBytes = await this.settledSize(id, temporaryPath, lastBytesWritten)
    this.addPhase(id, 'ffmpeg', ffmpegMs, { bytes: outputBytes })
    this.mergeMetrics(id, {
      outputBytes,
      ffmpegSpeed: lastSpeed,
      mbPerSecond: outputBytes && ffmpegMs > 0 ? outputBytes / (1024 * 1024) / (ffmpegMs / 1000) : undefined
    })

    // The tail after the last progress report is the second pass: for an MP4
    // whose index has to move to the front, it is another run over the whole
    // file with nothing to show for it.
    const tail = finaliseFrom != null ? performance.now() - finaliseFrom : lastProgressAt ? performance.now() - lastProgressAt : 0
    if (tail > 500) {
      this.addPhase(id, 'finalise', tail, {
        note: result.plan.faststart
          ? 'second pass over the file to put the index at the front'
          : 'ffmpeg finishing after the last byte was reported'
      })
    }
    return outputBytes
  }

  /**
   * How big the output actually is, once the file system agrees with ffmpeg.
   *
   * A write to a network share is not finished when the process that made it
   * exits: the redirector still has pages to flush, and until it has, the
   * share answers questions about the file from a view that is behind. A
   * 13 GB remux once came back measured at 4.77 GB a fraction of a second
   * after ffmpeg had reported writing 11.5 GB of it — not a short file, a
   * stale answer, and the repair was condemned on the strength of it.
   *
   * ffmpeg's own running total is the second opinion. It only ever counts
   * bytes it has handed over, and the index move that follows rewrites them
   * rather than adding more, so the finished file cannot honestly be smaller
   * than the last figure ffmpeg gave. Smaller means the share is still
   * catching up, so it is asked again.
   */
  private async settledSize(id: string, path: string, reportedBytes: number | undefined): Promise<number | undefined> {
    let size = (await this.host.stat(path))?.sizeBytes
    if (reportedBytes == null || reportedBytes <= 0) return size

    for (const pause of SETTLE_PAUSES_MS) {
      if ((size ?? 0) >= reportedBytes) return size
      await delay(pause)
      size = (await this.host.stat(path))?.sizeBytes
    }

    if ((size ?? 0) < reportedBytes) {
      this.log(
        id,
        'warn',
        'The file system reports less than ffmpeg says it wrote',
        `ffmpeg wrote   ${formatBytes(reportedBytes)}\non disk        ${formatBytes(size ?? 0)}\n\n` +
          'On a network share this is usually the share still catching up rather than a short file, ' +
          'and the check that follows may fail for the same reason. Repairing to a local disk and ' +
          'moving the result afterwards avoids it.'
      )
    }
    return size
  }

  /**
   * Put the track's own name into an ffmpeg failure, and say what to do.
   *
   * ffmpeg refers to its output in per-type ordinals — `aost#0:2` is the
   * third audio stream it was asked to write — and nothing else in this app
   * numbers anything that way. The command builder knows which input stream
   * each of those came from, so the message is rewritten to name the track
   * the way every other screen names it.
   *
   * Where the failure is the muxer refusing a packet, there is something
   * specific to say as well: that is the track's own data, not the file
   * around it, and the ways out are to leave the track out or to re-encode
   * it. Both are things the app can already do. The stream refused can also
   * be the picture the repair was adding, which is why the heading below says
   * stream and not track.
   */
  private nameTheTrack(
    id: string,
    error: unknown,
    outputs: readonly OutputStream[],
    file: MediaFile
  ): unknown {
    if (!(error instanceof FfmpegError) || error.message === 'Cancelled') return error

    const advice = adviseOnMuxerRefusal(error.stderrTail, outputs, file)
    if (advice) this.log(id, 'warn', 'One stream is what ffmpeg refused', advice)

    const named = nameStreamsIn(error.message, outputs)
    if (named === error.message) return error
    return new FfmpegError(named, error.exitCode, nameStreamsIn(error.stderrTail, outputs))
  }

  /**
   * Probe the output, with a second and third go at it.
   *
   * ffmpeg exiting is not the same as the output being readable. Across a
   * network share the index can be visible while the data behind it is not,
   * and ffprobe asked at that moment reads a file that does not add up: its
   * decoders complain about data that is not there yet and it refuses the
   * file. Waiting a moment and asking again costs seconds against a copy that
   * took a quarter of an hour, and the alternative is throwing that copy away
   * over a question asked too early.
   *
   * A genuinely broken output fails every attempt and is still refused — this
   * buys it a few seconds, not the benefit of the doubt.
   */
  /**
   * Put the header back as ffmpeg wrote it, then ask again whether the file
   * reads.
   *
   * Reached only when the file would not read and a header was written into
   * it. Both outcomes are results rather than guesses, which is the whole
   * point of coming here:
   *
   *   - **It reads now.** The header write broke it. The repair is kept — the
   *     film is ffmpeg's, whole and correct — and the few tags that could not
   *     be written are reported as missing. Throwing away a finished copy of
   *     a film over three strings would be the worse trade by a long way.
   *   - **It still does not read.** Then nothing here did it, and the output
   *     ffmpeg produced was never readable. The original error is what is
   *     raised, because that is the real one, with a line in the log saying
   *     the header has been ruled out.
   *
   * The undo can itself fail — the same share that lost the write can lose
   * this one — and that is reported and then stepped over, since it changes
   * nothing about the verdict being sought.
   */
  private async verifyAfterUndo(
    id: string,
    temporaryPath: string,
    undo: HeaderUndo,
    original: unknown,
    signal: AbortSignal,
    wroteToTempFolder: boolean
  ): Promise<MediaFile> {
    try {
      await undoHeaderWrite(temporaryPath, undo, this.host)
    } catch (error) {
      this.log(id, 'warn', 'Could not put the header back', String(error))
    }

    try {
      const probed = await this.verifyOutput(id, temporaryPath, signal, wroteToTempFolder)
      this.log(
        id,
        'warn',
        'The file reads again with its original header, so the tags are what broke it',
        'The repair itself is good and is being kept. What is missing is the rating, the cast and the ' +
          'series description — everything else ffmpeg was asked for is in the file. This is worth ' +
          'reporting: it is the header writer at fault, not the film and not the disk.'
      )
      return probed
    } catch (error) {
      if (signal.aborted) throw error
      this.log(
        id,
        'error',
        'It still does not read with the original header, so ffmpeg’s own output was unreadable',
        'The header write has been ruled out: the file was put back exactly as ffmpeg left it and ' +
          'still cannot be opened. Look at what ffmpeg read from, and at the link it wrote across.'
      )
      throw original
    }
  }

  private async verifyOutput(
    id: string,
    temporaryPath: string,
    signal: AbortSignal,
    /**
     * Where the file was written, which decides what to say about the retry.
     *
     * The retry exists for one reason: a share can have the index visible
     * before the data behind it is, and ffprobe asked at that moment refuses a
     * file that is perfectly good a second later. Written straight to the
     * destination, that is the likeliest explanation and worth offering.
     *
     * Written to the temp folder it is not, and saying it is sends somebody
     * off to investigate a network that had nothing to do with it — the file
     * never went near the library. The temp folder is somewhere on the machine
     * doing the work and on a different volume from the destination, which is
     * all this knows about it: it is nominated as a fast local disk but
     * nothing checks that, so the wording says what is true rather than
     * asserting the disk is local.
     */
    wroteToTempFolder: boolean
  ): Promise<MediaFile> {
    let lastError: unknown
    for (let attempt = 0; attempt <= VERIFY_RETRY_PAUSES_MS.length; attempt += 1) {
      if (attempt > 0) {
        const pause = VERIFY_RETRY_PAUSES_MS[attempt - 1]
        this.log(
          id,
          'warn',
          `The output did not read back cleanly; trying again in ${Math.round(pause / 1000)}s`,
          `${lastError instanceof Error ? lastError.message : String(lastError)}\n\n` +
            (wroteToTempFolder
              ? 'This went to the temp folder rather than to the library, so the library’s share has nothing ' +
                'to do with it. Unless that folder is itself on a share there is nothing to wait for — but a ' +
                'read costs seconds and the copy cost minutes, so it is asked twice more before being ' +
                'thrown away.'
              : 'A file just written across a network share is not always readable the instant the write ends.')
        )
        await delay(pause)
        if (signal.aborted) throw new Error('Cancelled')
      }
      try {
        const probed = await probeFile(temporaryPath, {
          ffprobePath: this.binaries.ffprobePath,
          host: this.host
        })
        if (attempt > 0) this.log(id, 'info', `The output read back cleanly on attempt ${attempt + 1}`)
        return probed
      } catch (error) {
        if (signal.aborted) throw error
        lastError = error
      }
    }
    throw lastError
  }

  /**
   * Put the index back at the front, after writing tags moved it to the end.
   *
   * One pass with qt-faststart and a rename over the original. It is not the
   * instant edit the tag write was — the film is read and written once — but
   * the alternative is a file that was faststart before the repair and is not
   * after it, and the second repair the next scan would ask for costs exactly
   * the same pass. Doing it here means one job, which is what was asked for.
   *
   * False for anything it will not do, so the caller can fall back to the
   * ordinary rewrite, which writes every MP4 index-first anyway.
   */
  private async putIndexBack(id: string, path: string): Promise<boolean> {
    const qtFaststartPath = this.binaries.qtFaststartPath
    if (!qtFaststartPath) return false

    const before = await probeFile(path, { ffprobePath: this.binaries.ffprobePath, host: this.host })
    const temporaryPath = temporaryPathFor(path, this.host)
    const started = performance.now()
    try {
      await runQtFaststart({
        qtFaststartPath,
        input: path,
        output: temporaryPath,
        spawn: (binary, binaryArgs) => this.host.spawnProcess(binary, binaryArgs)
      })
    } catch (error) {
      await discardTemporary(temporaryPath, this.host)
      this.log(
        id,
        'warn',
        'qt-faststart could not move the index back',
        error instanceof QtFaststartError
          ? `${error.message}${error.outputTail ? `\n\n${error.outputTail}` : ''}`
          : String(error)
      )
      return false
    }

    /*
     * The same two questions the main path asks of it: did it write anything
     * — it exits 0 having written nothing when the last atom is not the index
     * — and does what it wrote still hold the same streams and the same tags
     * as what went in.
     */
    let moved: MediaFile
    try {
      const info = await this.host.stat(temporaryPath).catch(() => undefined)
      if (!info) throw new Error('it wrote no output')
      moved = await probeFile(temporaryPath, { ffprobePath: this.binaries.ffprobePath, host: this.host })
      const mismatch = indexMoveMismatch(before, moved)
      if (mismatch) throw new Error(mismatch)
      if (moved.faststart !== true) throw new Error('the index is still not at the front')
    } catch (error) {
      await discardTemporary(temporaryPath, this.host)
      this.log(id, 'warn', 'The moved index did not verify; leaving the file as it is', String(error))
      return false
    }

    // Beside the file it replaces, so this is a rename on one volume and the
    // tagged header that was just written is never at risk of being half
    // overwritten by a copy.
    await this.host.rename(temporaryPath, path)
    this.addPhase(id, 'qt-faststart', performance.now() - started, {
      bytes: moved.sizeBytes,
      note: 'index put back at the front after the tag write moved it'
    })
    this.log(id, 'info', 'The index is back at the front; the file needs no second repair')
    return true
  }

  /**
   * Move the index with qt-faststart, when that is the whole repair.
   *
   * Resolves with the re-probed output when it worked. When it did not — it
   * failed, declined (it exits 0 without writing anything when the last atom
   * is not `moov`), or wrote something that does not match the source — the
   * temporary file is discarded and it resolves with nothing, so the caller
   * falls back to ffmpeg. Only cancellation throws.
   */
  private async moveIndexWithQtFaststart(
    id: string,
    result: AnalysisResult,
    command: string[],
    temporaryPath: string,
    signal: AbortSignal
  ): Promise<MediaFile | undefined> {
    const [qtFaststartPath, input] = command as [string, string, string]
    this.log(id, 'info', 'Moving the index with qt-faststart (one pass, no remux)', quoteCommand(command))
    this.log(id, 'info', 'Writing to a temporary file first', temporaryPath)

    const sourceBytes = result.file.sizeBytes
    let loggedMilestone = -1
    const started = performance.now()
    let problem: string | undefined

    try {
      await runQtFaststart({
        qtFaststartPath,
        input,
        output: temporaryPath,
        signal,
        spawn: (binary, binaryArgs) => this.host.spawnProcess(binary, binaryArgs),
        onAbort: () => void this.host.kill(temporaryPath),
        // It reports nothing while it runs; the output growing is the progress.
        onTick: () => {
          void this.host
            .stat(temporaryPath)
            .then((info) => {
              const job = this.jobs.get(id)
              if (!info || !job || job.state !== 'running' || !sourceBytes) return
              const fraction = Math.min(0.99, info.sizeBytes / sourceBytes)
              this.update({ ...job, progress: { fraction, bytesWritten: info.sizeBytes } })
              const milestone = Math.floor(fraction * 10) * 10
              if (milestone > loggedMilestone && milestone < 100) {
                loggedMilestone = milestone
                this.log(id, 'info', `${milestone}% copied`, `${formatBytes(info.sizeBytes)} written`)
              }
            })
            .catch(() => undefined)
        }
      })
    } catch (error) {
      if (signal.aborted) throw new Error('Cancelled')
      problem =
        error instanceof QtFaststartError
          ? `${error.message}${error.outputTail ? `\n\n${error.outputTail}` : ''}`
          : error instanceof Error
            ? error.message
            : String(error)
    }
    const ms = performance.now() - started
    if (signal.aborted) throw new Error('Cancelled')

    let probed: MediaFile | undefined
    if (!problem) {
      const info = await this.host.stat(temporaryPath).catch(() => undefined)
      // A refusal exits 0 having written nothing; its reason is in the output.
      if (!info) problem = 'it wrote no output (it declines files whose last top-level atom is not the index)'
    }
    if (!problem) {
      this.setStage(id, 'verifying')
      const verifyStarted = performance.now()
      try {
        probed = await probeFile(temporaryPath, {
          ffprobePath: this.binaries.ffprobePath,
          host: this.host
        })
        problem = indexMoveMismatch(result.file, probed)
      } catch (error) {
        problem = `the output could not be read back (${error instanceof Error ? error.message : String(error)})`
      }
      this.addPhase(id, 'verify', performance.now() - verifyStarted)
    }

    if (problem || !probed) {
      await discardTemporary(temporaryPath, this.host)
      this.log(id, 'warn', 'qt-faststart could not move the index; using ffmpeg instead', problem)
      this.setStage(id, 'copying')
      return undefined
    }

    const outputBytes = probed.sizeBytes
    this.addPhase(id, 'qt-faststart', ms, {
      bytes: outputBytes,
      note: 'one read and one write; no remux and no second pass'
    })
    this.mergeMetrics(id, {
      outputBytes,
      mbPerSecond: outputBytes && ms > 0 ? outputBytes / (1024 * 1024) / (ms / 1000) : undefined
    })
    this.log(id, 'info', 'qt-faststart finished; the index is now at the front')
    return probed
  }

  /**
   * Measure the planned subtitle tracks against the audio and retime them.
   *
   * Returns the tracks whose cues actually moved, as `.srt` files for the
   * repair command to map in place of the originals. A track already in step
   * is not in the list: the repair copies it across untouched, which is both
   * faster and the only honest thing to do with a subtitle that was right.
   *
   * Nothing here is fatal. A measurement that cannot be made — no speech
   * found, a track ffmpeg will not decode, a film too short to correlate —
   * leaves the track exactly as it was and says so in the log. A repair is not
   * worth failing over a subtitle.
   */
  /**
   * Rewrite a Dolby Vision profile 7 video stream as single-layer profile 8.1.
   *
   * Two programs, wired together: ffmpeg copies the video track out of the
   * film as a raw HEVC elementary stream, and `dovi_tool` reads that stream,
   * discards the enhancement layer and rewrites the RPU. The picture is never
   * decoded by either of them, so this costs one read of the file rather than
   * the hours a re-encode would.
   *
   * They are piped rather than run one after the other, which is the whole
   * reason `spawnPipeline` exists. With a file between them a 60 GB remux
   * would need 55 GB of scratch for the extracted stream *before* the
   * conversion had written anything, on top of the 55 GB the converted stream
   * takes and the 60 GB the output takes. Piped, the first of those three
   * never exists.
   *
   * Nothing here is fatal, and that is deliberate: the plan that asked for
   * this also lists the Dolby Vision finding as answered, so a conversion that
   * cannot run has to stop the repair rather than quietly produce a file that
   * still has the problem. It therefore throws, and the caller reports it like
   * any other failure, with the original untouched.
   */
  private async convertDolbyVision7(
    jobId: string,
    result: AnalysisResult,
    signal: AbortSignal,
    /**
     * Where the converted stream is written. Required, and never the source
     * film's folder: that folder is frequently the read-only share a library
     * is mounted from, and this file is tens of gigabytes.
     */
    workingDirectory: string
  ): Promise<{ streamIndex: number; path: string; frameRate?: number } | undefined> {
    const spec = result.plan.dolbyVision7To81
    if (!spec || signal.aborted) return undefined

    const doviToolPath = this.binaries.doviToolPath
    if (!doviToolPath) {
      // Said to somebody running the app, not building it: the advice used to
      // be to run a build script, which is no use inside an installed copy.
      throw new Error(
        'Converting Dolby Vision profile 7 needs dovi_tool, which this build does not have. ' +
          'Turn the conversion off in Settings \u2192 Rules (on the \u201CDolby Vision fallback\u201D rule) to repair the file as it is, ' +
          'or update to a build that ships it.'
      )
    }
    const spawnPipeline = this.host.spawnPipeline
    if (!spawnPipeline) {
      throw new Error(
        `The file is on ${this.host.label}, and converting Dolby Vision profile 7 needs two programs piped ` +
          'together — which only runs on this machine. Copy the file here, or turn the conversion off ' +
          'in Settings \u2192 Rules (on the \u201CDolby Vision fallback\u201D rule).'
      )
    }

    this.setStage(jobId, 'dolby-vision')
    const started = performance.now()

    const paths = this.host.paths
    // The scratch folder when there is one — this is exactly the kind of file
    // it is for. Otherwise beside the film being read rather than beside the
    // output, because this is a working file and the folder the output goes
    // in may not exist yet.
    //
    // The digits come first so the name is one a sweep recognises. This file
    // is the size of a film's video track, and ffmpeg goes on reading it long
    // after the last byte is written — long enough, over a slow link, for
    // another job's sweep to think it abandoned, which is why it is claimed.
    /*
     * Named from what went into it, not from the clock.
     *
     * A timestamp made every attempt a new file, so a repair that failed
     * after the conversion threw the conversion away and the retry paid for
     * it again — twenty-two minutes and 38 GB, in the run this was written
     * from. The name is now the source path, its size, its modification time
     * and the stream being converted, so the same film gives the same name
     * and a different or edited film gives a different one. Twelve hex
     * digits, because that is the shape a sweep recognises as ours.
     */
    const stamp = await this.host.stat(result.file.path).catch(() => undefined)
    const identity = [
      result.file.path,
      stamp?.sizeBytes ?? result.file.sizeBytes,
      stamp?.modifiedMs ?? '',
      spec.sourceStreamIndex
    ].join('\u0000')
    const converted = paths.join(workingDirectory, `.videofilefixer-${hex12(identity)}-dovi.hevc`)
    this.claim(jobId, converted)

    /*
     * One already there, from an attempt that got this far and then failed.
     *
     * Only a non-empty one counts, for the same reason the check after the
     * run does: `dovi_tool` exits 0 on an empty input, and a zero-byte video
     * track muxes into a film with no picture. A partial write cannot be
     * told from a complete one by size alone — but the only way to leave a
     * partial one is a crash mid-conversion, and the sweep clears those
     * within ten minutes of nothing writing them.
     */
    const already = await this.host.stat(converted).catch(() => undefined)
    if (already && !already.isDirectory && already.sizeBytes > 0) {
      this.log(
        jobId,
        'info',
        'Reusing the Dolby Vision stream converted earlier',
        `${converted}\n${(already.sizeBytes / (1024 * 1024 * 1024)).toFixed(2)} GB, converted on a previous ` +
          'attempt at this same file and kept when that attempt failed. Converting it again would read the ' +
          'whole film to arrive at the same bytes.'
      )
      return { streamIndex: spec.sourceStreamIndex, path: converted, frameRate: spec.frameRate }
    }

    this.log(
      jobId,
      'info',
      'Converting the Dolby Vision stream to profile 8.1',
      'The enhancement layer is discarded and the metadata rewritten. The picture is copied through, not ' +
        're-encoded.\n\nThis needs room for about the size of the film\u2019s video track, for as long as the ' +
        `repair runs, in ${workingDirectory}.`
    )

    const stages = [
      {
        command: this.binaries.ffmpegPath,
        args: [
          '-nostdin',
          '-v',
          'error',
          '-i',
          result.file.path,
          '-map',
          `0:${spec.sourceStreamIndex}`,
          '-c:v',
          'copy',
          // dovi_tool reads Annex B; an MP4 source carries length-prefixed
          // NAL units, and without this it sees nothing it recognises.
          '-bsf:v',
          'hevc_mp4toannexb',
          '-f',
          'hevc',
          '-'
        ]
      },
      {
        command: doviToolPath,
        // Mode 2 is "convert the RPU to be profile 8.1 compatible"; --discard
        // drops the enhancement layer, which is what makes the result single
        // layer rather than simply relabelled.
        args: ['-m', '2', 'convert', '--discard', '-', '-o', converted]
      }
    ]

    const process = spawnPipeline(stages)
    const errors: string[] = []
    process.onStderr((chunk) => {
      errors.push(chunk)
      // Only the tail is worth keeping: dovi_tool draws a progress bar.
      if (errors.length > 40) errors.splice(0, errors.length - 40)
    })

    /*
     * Say how far it has got, by looking at what it has written.
     *
     * Neither program will tell us. ffmpeg's progress goes down the pipe into
     * dovi_tool, and dovi_tool draws a bar for a terminal rather than
     * reporting to a caller. So the file itself is asked, every few seconds.
     *
     * No percentage, because there is no honest denominator: the result is
     * the video track without its enhancement layer, and how much smaller
     * that is than the film is exactly what the conversion is deciding. A
     * number climbing is the truth; a percentage would be a guess that stops
     * at seventy.
     *
     * It is also a sign of life. A running repair that reports nothing for
     * twenty seconds is marked as having gone quiet, and this one reported
     * nothing for the length of a feature film.
     */
    let watching = true
    const watch = async (): Promise<void> => {
      while (watching && !signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, CONVERT_REPORT_MS))
        if (!watching || signal.aborted) return
        const soFar = (await this.host.stat(converted).catch(() => undefined))?.sizeBytes
        if (soFar == null) continue
        const job = this.jobs.get(jobId)
        if (!job || job.state !== 'running') continue
        this.update({
          ...job,
          progress: { ...job.progress, bytesWritten: soFar },
          message: `Converting Dolby Vision — ${formatBytes(soFar)} written`
        })
      }
    }
    void watch()

    const onAbort = (): void => process.terminate()
    signal.addEventListener('abort', onAbort, { once: true })
    let ended: { code: number | null; signalName?: string }
    try {
      ended = await process.closed
    } finally {
      watching = false
      signal.removeEventListener('abort', onAbort)
    }

    if (signal.aborted) {
      await this.host.remove(converted).catch(() => {})
      return undefined
    }

    if (ended.code !== 0) {
      await this.host.remove(converted).catch(() => {})
      const tail = errors.join('').trim()
      throw new Error(
        `Converting the Dolby Vision stream failed (exit ${ended.code ?? 'unknown'})` +
          (tail ? `: ${tail.slice(-800)}` : '.')
      )
    }

    // dovi_tool exits 0 on an empty input, so the file is checked rather than
    // assumed: muxing a zero-byte video track would produce a file with no
    // picture and ffmpeg would not necessarily complain.
    const info = await this.host.stat(converted).catch(() => undefined)
    if (!info || info.sizeBytes === 0) {
      await this.host.remove(converted).catch(() => {})
      /*
       * What the programs said, which this used to throw away.
       *
       * The branch above prints the stderr tail and this one did not, so the
       * case where both programs claim success and no file appears — the
       * hardest of the three to reason about — was the one that reported
       * nothing but its own conclusion. A user spent seventeen minutes and
       * forty-two seconds reaching it and learned only that it had happened.
       */
      const tail = errors.join('').trim()
      throw new Error(
        'Converting the Dolby Vision stream produced nothing. The file has not been touched.' +
          (tail ? ` Both programs reported success; what they printed was: ${tail.slice(-800)}` : '') +
          ` Nothing was written to ${converted}.`
      )
    }

    const elapsed = performance.now() - started
    this.addPhase(jobId, 'dolby-vision', elapsed, { bytes: info.sizeBytes })
    this.log(
      jobId,
      'info',
      `Converted the Dolby Vision stream in ${(elapsed / 1000).toFixed(1)}s`,
      `${converted}\n${(info.sizeBytes / (1024 * 1024 * 1024)).toFixed(2)} GB of single-layer HEVC, muxed back in ` +
        'place of the original track.'
    )

    return { streamIndex: spec.sourceStreamIndex, path: converted, frameRate: spec.frameRate }
  }

  /**
   * One pass over the film for everything the plan wants out of its subtitle
   * tracks: the words, and where the lines fall against the audio.
   *
   * Two jobs in one method because they are one read. `resyncSubtitles` names
   * the tracks to measure against the audio and move; `readSubtitleText`
   * names the tracks whose words are wanted so the app can say what each one
   * is for. Both are answered by the same ffmpeg run, which writes every
   * track it is given out as SRT in a single pass, so a track in both lists
   * is read once and a track in either costs the same as a track in both.
   *
   * Which is why the retiming's own reasons to give up do not stop the read.
   * A film with no audio track, or none the probe could time, cannot have its
   * subtitles measured against anything — and its subtitle tracks can still
   * be read and still say what they are. Those two conditions used to end the
   * method; now they end the half they are about.
   *
   * Nothing here rebuilds the plan, and that is deliberate rather than
   * incidental. `buildRepairCommand` runs after this and works from a plan
   * built before it, so a classification arriving now improves the panel and
   * the next repair's plan, never the one the user has already approved. The
   * accepted cost is that a file's subtitle names can take two repairs.
   */
  private async retimeSubtitles(
    jobId: string,
    result: AnalysisResult,
    settings: AppSettings,
    signal: AbortSignal,
    options: RetimeOptions
  ): Promise<{ streamIndex: number; path: string }[]> {
    /*
     * `wordsOnly` is the header-edit path saying it can use nothing a
     * retiming produces. `inplace.ts` already refuses a plan carrying
     * `resyncSubtitles`, so today this list is empty there anyway — the flag
     * is what keeps that from mattering. A retimed track the caller cannot
     * mux is kept by the sweep below, as a mux input, and then never read:
     * a file left beside somebody's film for ever by a repair that had no
     * way to use it.
     */
    const wanted = options.wordsOnly ? [] : result.plan.resyncSubtitles
    // The union, in plan order: one run of ffmpeg reads whatever either half
    // asked for, and a track both asked for is read once. A `Set` because the
    // two lists overlap by design — a rule that wants a track retimed usually
    // wants to know what it is.
    const toRead = [...new Set([...wanted, ...result.plan.readSubtitleText])]
    if (toRead.length === 0 || signal.aborted) return []

    const paths = this.host.paths
    const duration = result.file.durationSeconds ?? 0
    const audio = result.file.streams.find((stream) => stream.kind === 'audio')
    const canRetime = audio != null && duration > 0
    if (!canRetime) {
      // Said only where a retime was actually asked for: a pass reading the
      // words of a file with no audio has had nothing taken away from it, and
      // announcing a check nobody wanted is how a log stops being read.
      if (wanted.length > 0) {
        this.log(
          jobId,
          'info',
          'Subtitle timing was not checked',
          !audio
            ? 'There is no audio track to compare the lines against.'
            : 'The file does not report a duration, and the comparison needs one.'
        )
      }
      // And with no words wanted there is nothing else for this pass to do.
      // Reading the tracks out would still classify them, but a plan that
      // asked only for a retime it cannot have should cost what it used to,
      // which is a pass over the film that never starts.
      if (result.plan.readSubtitleText.length === 0) return []
    }

    this.setStage(jobId, 'subtitles')
    const started = performance.now()

    // The tracks come out where the caller says the working files go, not
    // beside the film: these are working files, and the folder the film is
    // in may be read-only or somebody else's. On this library it is.
    const scratch = paths.join(options.workingDirectory, `.videofilefixer-subtitles-${Date.now()}`)
    const targets = toRead.map((streamIndex) => ({
      streamIndex,
      outputPath: paths.join(scratch, `track-${streamIndex}.srt`)
    }))

    const retimed: { streamIndex: number; path: string }[] = []
    let identified = 0
    try {
      await this.host.mkdirp(scratch)
      const read = await this.readSubtitleTracks(jobId, result.file.path, targets, signal)
      if (read.length === 0 || signal.aborted) return []

      // Before the retiming, because the retiming rewrites these same files:
      // classifying afterwards would be measuring our own output. The text is
      // also what the retiming parses its cues from, so each track is read
      // off the disk once.
      const texts = new Map<number, string>()
      for (const target of read) {
        const text = await this.readTrackText(target.outputPath)
        if (text != null) texts.set(target.streamIndex, text)
      }
      identified = this.classifySubtitles(jobId, result.file, texts, options.destinationPath)
      // Spelled out rather than asking `canRetime` again, because this is
      // also what tells the compiler the audio track is there.
      if (audio == null || duration <= 0 || wanted.length === 0 || signal.aborted) return []

      const speech = await listenForSpeech({
        ffmpegPath: this.binaries.ffmpegPath,
        sourcePath: result.file.path,
        streamIndex: audio.index,
        durationSeconds: duration,
        spawn: (command, args) => this.host.spawnProcess(command, args),
        signal,
        onAbort: () => void this.host.kill(result.file.path).catch(() => undefined)
      })
      if (signal.aborted) return []

      const asked = new Set(wanted)
      for (const target of read) {
        // A track read only for its words is left exactly as it was found.
        if (!asked.has(target.streamIndex)) continue
        const cues = cuesIn(texts.get(target.streamIndex))
        if (cues.length === 0) continue

        // Seconds, which is what the parameter is and what the Subtitles
        // panel's own call passes. This read `duration * 1000`, so every
        // measurement a repair ever made was taken against a timeline a
        // thousand times too long: the buckets it paints are sized from it,
        // so a two-hour film allocated hundreds of megabytes per pass and
        // spent minutes correlating emptiness, the "too short to measure"
        // floor could never bite, and the share of the film with speech in
        // it — which is reported to the user — came out a thousandth of what
        // it is.
        const report = analyseSync(cues, speech, duration, {
          toleranceMs: settings.subtitleSyncToleranceMs
        })
        // `mismatched` is the subtitle for another cut of the film, and
        // `unknown` means the measurement could not be made. Moving the lines
        // on either verdict would be guessing with somebody's file.
        if (report.state !== 'offset' && report.state !== 'drifting') {
          this.log(
            jobId,
            'info',
            `Subtitle track ${target.streamIndex} was left as it is`,
            `${report.summary} (${report.confidence} confidence)`
          )
          continue
        }
        if (report.confidence === 'poor') {
          this.log(
            jobId,
            'warn',
            `Subtitle track ${target.streamIndex} looks out of step, but not clearly enough to move`,
            `${report.summary}\n\nIt was carried across unchanged. The Subtitles panel can retime it by hand.`
          )
          continue
        }

        const moved = applySync(cues, report)
        await this.writeText(target.outputPath, formatSrt(moved))
        retimed.push({ streamIndex: target.streamIndex, path: target.outputPath })
        this.log(jobId, 'info', `Retimed subtitle track ${target.streamIndex}`, report.summary)
      }
    } catch (error) {
      if (!signal.aborted) {
        this.log(
          jobId,
          'warn',
          'Subtitle timing could not be checked',
          `${describeFfmpegFailure(error)}\n\nThe tracks were carried across as they are; nothing was lost.`
        )
      }
      return []
    } finally {
      // Both halves, because either can be the whole of what this pass was
      // for and "0 of 0 retimed" says nothing about a read that worked.
      this.addPhase(jobId, 'subtitles', performance.now() - started, {
        note: `${identified} identified, ${retimed.length} of ${wanted.length} retimed`
      })
      // A retimed track is an input to the mux and has to survive until it
      // runs. Everything else here is spent the moment it has been read, and
      // a pass that read a film's words to find out what its tracks are would
      // otherwise leave a folder of them beside every film it ever looked at.
      // So the kept set is the retimed tracks and never the whole pass: a
      // film with one track retimed and four read is the common shape once a
      // rule starts asking for the words.
      //
      // Kept until the mux has read them, not kept for good: the job owns
      // them from the moment this returns, and `sweepRetimed` removes them
      // and this folder however the repair ends.
      //
      // Handed over here, inside the `finally`, and not after it. The
      // `catch` above ends in `return []`, so a throw part way through the
      // loop — a full volume under `writeText`, anything in `analyseSync`
      // — skipped the hand-over entirely while the sweep below kept every
      // track already retimed, because their indexes are in `keep`. The
      // job was never told those files existed, and now that they live in
      // the scratch folder nothing would ever have found them: the scratch
      // sweep steps over directories. `retimed` holds whatever got written
      // whichever way this ends, which is exactly what has to be swept.
      if (retimed.length > 0) {
        this.retimedFiles.set(
          jobId,
          retimed.map((track) => track.path)
        )
      }
      const keep = new Set(retimed.map((track) => track.streamIndex))
      for (const target of targets) {
        if (keep.has(target.streamIndex)) continue
        // Traced rather than swallowed: a failure here is a file left beside
        // somebody's film, which is invisible until there are a thousand of
        // them, and it is not worth a line in the job log.
        await this.host.remove(target.outputPath).catch((error: unknown) => {
          trace('job', `could not remove ${target.outputPath}: ${String(error)}`, { ref: jobId })
        })
      }
      // Silently, because the expected failure is the folder still holding a
      // retimed track somebody is about to mux.
      await this.host.removeEmptyDirectory(scratch).catch(() => undefined)
    }

    return retimed
  }

  /** Cut the chosen tracks out to .srt, together if possible, singly if not. */
  private async readSubtitleTracks(
    jobId: string,
    sourcePath: string,
    targets: readonly { streamIndex: number; outputPath: string }[],
    signal: AbortSignal
  ): Promise<{ streamIndex: number; outputPath: string }[]> {
    // One run over the film reads all of them: ffmpeg reads an input once and
    // demuxes it to as many outputs as it is given.
    try {
      await runFfmpeg({
        ffmpegPath: this.binaries.ffmpegPath,
        args: buildSubtitleReadCommand(sourcePath, targets),
        signal,
        spawn: (binary, binaryArgs) => this.host.spawnProcess(binary, binaryArgs)
      })
      return [...targets]
    } catch (error) {
      if (signal.aborted) return []
      // One track ffmpeg will not decode fails the whole run, and the run
      // cannot say which. Trying them separately costs a read each, which only
      // happens when something is already wrong.
      this.log(
        jobId,
        'info',
        'Reading the subtitle tracks in one pass did not work, so they are being read one at a time',
        describeFfmpegFailure(error)
      )
      const done: { streamIndex: number; outputPath: string }[] = []
      const byOutput = new Map(targets.map((target) => [target.outputPath, target]))
      for (const command of buildSubtitleReadCommands(sourcePath, targets)) {
        if (signal.aborted) break
        const target = byOutput.get(command.outputPath)
        if (!target) continue
        try {
          await runFfmpeg({
            ffmpegPath: this.binaries.ffmpegPath,
            args: command.args,
            signal,
            spawn: (binary, binaryArgs) => this.host.spawnProcess(binary, binaryArgs)
          })
          done.push(target)
        } catch (singleError) {
          this.log(
            jobId,
            'warn',
            `Subtitle track ${target.streamIndex} could not be read`,
            `${describeFfmpegFailure(singleError)}\n\nIt is carried across exactly as it is: its timing was not ` +
              'checked, and what it is for was not worked out from its words.'
          )
        }
      }
      return done
    }
  }

  /**
   * A track ffmpeg has just written out, as text; nothing when there is
   * none to be had.
   *
   * The bytes rather than the cues, because the two things that want this
   * want different halves of it: the retiming wants the cues, and the
   * classifier wants the words as they were written. Decoding is done once
   * here — `decodeSubtitleBytes` is the guesswork that makes a non-UTF-8
   * track readable, and doing it twice on one file would be two chances to
   * guess differently.
   *
   * An empty file is nothing rather than an empty string: ffmpeg writes one
   * for a track it mapped and could not decode, and that is the absence of
   * an answer, not the answer that the track is empty.
   */
  private async readTrackText(path: string): Promise<string | undefined> {
    try {
      const stat = await this.host.stat(path)
      if (!stat || stat.sizeBytes === 0) return undefined
      const bytes = await this.host.readRange(path, 0, stat.sizeBytes)
      return decodeSubtitleBytes(bytes)
    } catch {
      return undefined
    }
  }

  /**
   * Work out what each of this file's subtitle tracks is for, and write the
   * answer onto the tracks themselves.
   *
   * Every subtitle track of the file goes in, not only the ones text came
   * back for, because the ladder is a question about the file: the forced
   * test measures each track against the largest, and the duplicate test
   * compares tracks with each other. Handing it a subset would quietly lower
   * the yardstick, which is the one mistake `classifySubtitleIdentities`
   * exists to prevent a caller from making — so the ladder is called once,
   * with everything, and nothing here reproduces its order.
   *
   * A track with no text is classified on its container's cue count like any
   * other, which is why a track ffmpeg refused to decode comes out of this
   * with the answer a scan would have given it rather than with nothing.
   *
   * The answers are written onto the streams in place and also written down
   * on the shelf in `subtitle-identity-cache.ts`, under the path the film
   * will be at when this repair is over rather than the one it was read
   * from — see `RetimeOptions.destinationPath`. It is the shelf that
   * makes them travel. The streams belong to this job's own `AnalysisResult`
   * — the row in the library is holding the scan's probe, which is a
   * different object, and mutating one in place would not re-render React
   * even if it were the same one. Every route that builds a plan re-probes
   * first, so without the shelf these verdicts would last until this method
   * returned and the next repair would ask for the words all over again.
   *
   * Nothing is written into the film — Task 7's rule does that, from a plan
   * built before this ran.
   */
  private classifySubtitles(
    jobId: string,
    file: MediaFile,
    texts: ReadonlyMap<number, string>,
    destinationPath: string
  ): number {
    const subtitles = file.streams.filter((stream): stream is SubtitleStream => stream.kind === 'subtitle')
    if (subtitles.length === 0) return 0

    const verdicts = classifySubtitleIdentities(
      subtitles.map((stream) => ({ stream, text: texts.get(stream.index) })),
      { durationSeconds: file.durationSeconds }
    )

    const said: string[] = []
    subtitles.forEach((stream, index) => {
      const verdict = verdicts[index]
      /*
       * An answer already settled from this track's own words is not
       * replaced by a pass that had none to improve on it.
       *
       * Every subtitle track of the file goes through the ladder, including
       * the ones this pass never extracted, and for those the answer comes
       * off the container's cue count. That is the right answer when there
       * was nothing better, and the wrong one when there was: a track read
       * as `sdh` during one repair would come back `forced`, or nothing at
       * all, after a second repair that happened to read a different track.
       * The names this app writes are read back as truth by the next scan,
       * so a verdict going backwards is worse than one arriving late.
       *
       * The test is whether text came back for this track now, not what the
       * new confidence says: a `read` verdict can be earned on a sibling's
       * words, and a sibling cannot overrule what this track itself said.
       */
      const keepOlder = stream.identityConfidence === 'read' && !texts.has(stream.index)
      if (!keepOlder) {
        // Assigned either way, so that a pass which has just looked and
        // cannot say overwrites an older answer rather than leaving it
        // standing.
        stream.identity = verdict?.identity
        stream.identityConfidence = verdict?.identityConfidence
      }

      /*
       * Written down after the assignment and for every track, settled or
       * not, because the shelf has to agree with the stream in both
       * directions: a verdict the words produced is kept so the next probe
       * of this file finds it, and a track this pass has just looked at and
       * cannot place has its old entry removed, so an answer the classifier
       * has withdrawn cannot come back off the shelf. A track whose earlier
       * read was kept is written down again, which costs nothing and keeps
       * it from being the first thing evicted.
       */
      rememberSubtitleIdentity(destinationPath, stream)

      if (keepOlder || !verdict) return
      said.push(
        `track ${stream.index}  ${languageName(stream.language)}  ${verdict.identity} (${verdict.identityConfidence})`
      )
    })

    if (said.length > 0) {
      this.log(
        jobId,
        'info',
        `Worked out what ${said.length === 1 ? 'a subtitle track is' : `${said.length} subtitle tracks are`} for`,
        `${said.join('\n')}\n\nNothing was written into the file. A track settled by reading its words is named ` +
          'by the next repair, which plans with the answer in hand.'
      )
    }
    return said.length
  }

  private async writeText(path: string, text: string): Promise<void> {
    // `writeFile`, not `writeRange`: a retimed track is a file that has never
    // existed, and the patch call does not make one.
    await this.host.writeFile(path, new TextEncoder().encode(text))
  }
}

/**
 * A track's text as cues, or none at all.
 *
 * The `try` is the same promise the classifier makes and for the same
 * reason: this runs inside a repair, on text decoded by guesswork out of a
 * film, and a parser that raised would take the repair with it. A track
 * nothing can be read out of is one that is carried across untouched.
 */
function cuesIn(text: string | undefined): Cue[] {
  if (text == null) return []
  try {
    return parseCues(text).cues
  } catch {
    return []
  }
}

/** What went wrong, in whatever detail the failure carried. */
function describeFfmpegFailure(error: unknown): string {
  if (error instanceof FfmpegError) {
    return `exit code ${error.exitCode ?? 'unknown'}\n\n${error.stderrTail}`
  }
  return error instanceof Error ? error.message : String(error)
}

/**
 * How long to let a network share catch up with a finished write.
 *
 * Short, and only paid when the share and ffmpeg disagree: a local disk
 * answers correctly first time and never waits at all.
 */
/**
 * How often a Dolby Vision conversion says how far it has got.
 *
 * One `stat` of a file being written, which costs nothing even across a
 * share. Often enough that a row never looks dead, rarely enough that an
 * hour of it is a few hundred updates rather than a few hundred thousand.
 */
const CONVERT_REPORT_MS = 3000

const SETTLE_PAUSES_MS = [500, 1500, 3000]

/**
 * How long to wait before asking again whether the output reads back.
 *
 * Measured against the thing it protects: a remux of a large file over a slow
 * link runs for minutes, so a few seconds spent making sure before discarding
 * it is not a cost worth optimising.
 */
const VERIFY_RETRY_PAUSES_MS = [2000, 5000]

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const BACKUP_LABEL = '.videofilefixer-backups'

/**
 * Why a file with no plan is being put down untouched.
 *
 * "Already Plex-ready" is only one of the reasons, and it is the wrong one for
 * a file whose scan found a blocker — a Dolby Vision profile 7 file came back
 * from Force transcode saying it was already Plex-ready, directly underneath
 * the blocker that says it is not. The queue is where that claim is read, so
 * the queue is where it has to be true.
 */
function nothingToDo(result: AnalysisResult): {
  message: string
  text: string
  detail?: string
  outcome: JobOutcome
} {
  /*
   * An instruction that turned out to be already true.
   *
   * This is not "the file is fine", and saying so was actively misleading:
   * somebody sets a video track to English, the queue answers "Already
   * Plex-ready", and the only sane reading of that is that the app lost the
   * edit. What actually happened is that the row the edit was typed against
   * was as old as the last scan, the job read the file again on its way in,
   * and the file already said English. That is worth saying in those words.
   */
  const askedFor = result.plan.askedFor
  if (askedFor && askedFor.length > 0) {
    const one = askedFor.length === 1
    return {
      outcome: 'already-right',
      message: one
        ? 'Nothing to write — the file already says what you asked for'
        : 'Nothing to write — the file already says all of it',
      text: 'the file already says what was asked',
      detail:
        `You asked for:\n${askedFor.map((line) => `  • ${line}`).join('\n')}\n\n` +
        'The file was read again on its way into the queue and it already says ' +
        (one ? 'so' : 'all of that') +
        ', so nothing was written and the file was not touched. The list has been corrected to match what ' +
        'the file actually holds — it was showing what the last scan found, which is what the edit was ' +
        'typed against.'
    }
  }

  const blocking = blockingFindings(result)
  if (blocking.length > 0) {
    const lead = blocking[0]
    const rest = blocking.length > 1 ? ` (and ${blocking.length - 1} more)` : ''
    return {
      outcome: 'blocked',
      message: `No repair fixes this — ${lead.title}${rest}`,
      text: `nothing here is automatically repairable — ${lead.title}${rest}`,
      detail:
        blocking.map((finding) => `${finding.title}\n    ${finding.detail}`).join('\n\n') +
        '\n\nThe file was not touched. Open its row in the library for what you can do about this.'
    }
  }

  if (result.findings.length > 0) {
    return {
      outcome: 'already-right',
      message: 'Nothing to change — the notes on this file need no repair',
      text: 'nothing to change',
      detail:
        (result.findings.length === 1
          ? '1 note was recorded for this file, and it does not call for the file to be rewritten.'
          : `${result.findings.length} notes were recorded for this file, none of which call for the file ` +
            'to be rewritten.')
    }
  }

  return { outcome: 'already-right', message: 'Already Plex-ready — nothing to change', text: 'already Plex-ready' }
}

/**
 * What a partial repair says is left, built from what the rebuilt plan did not
 * address rather than from the reason it was rebuilt.
 *
 * The findings answered by the declined re-encode are named together, then
 * anything else the plan could not fix for its own reasons, so a file with a
 * 10-bit finding and a preference says both and a file with a blocker no
 * repair addresses does not read as merely waiting on an encode.
 */
function describeWhatRemains(
  rebuilt: AnalysisResult,
  reason: AnalysisResult['plan']['transcodeReason']
): string {
  const name = (findings: readonly { title: string }[]): string => {
    const titles = [...new Set(findings.map((finding) => finding.title))]
    const shown = titles.slice(0, 3).join('; ')
    return titles.length > 3 ? `${shown}; and ${titles.length - 3} more` : shown
  }
  const needsEncode = rebuilt.plan.unresolved.filter((finding) => finding.remedy === 'transcode')
  const other = rebuilt.plan.unresolved.filter((finding) => finding.remedy !== 'transcode')

  const parts: string[] = []
  if (needsEncode.length > 0) {
    parts.push(
      `still needs a video re-encode, which this mode will not do (${name(needsEncode)}) — ` +
        'set this file, folder or watch folder to Force transcode'
    )
  } else {
    // The plan asked for an encode without a finding to name it, which is what
    // a rule of the user's own does.
    parts.push(
      `still needs a video re-encode (${
        reason === 'requested' ? 'a rule of yours asks for it' : 'the video is not in the preferred encoding'
      }), which this mode will not do — set this file, folder or watch folder to Force transcode`
    )
  }
  if (other.length > 0) parts.push(`also still needs attention: ${name(other)}`)
  return parts.join('; ')
}

/** Whether a job has reached a state it will not move out of. */
function isFinished(state: Job['state']): boolean {
  return state === 'done' || state === 'failed' || state === 'cancelled' || state === 'skipped'
}

/** Bytes written so far, for progress lines when ffmpeg reports no position. */
function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

/** `1856` -> `30:56`, for progress lines in the job log. */
function formatSeconds(total: number): string {
  if (!Number.isFinite(total) || total <= 0) return '0:00'
  const whole = Math.floor(total)
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor((whole % 3600) / 60)
  const seconds = whole % 60
  const mm = hours > 0 ? String(minutes).padStart(2, '0') : String(minutes)
  return `${hours > 0 ? `${hours}:` : ''}${mm}:${String(seconds).padStart(2, '0')}`
}

/* ------------------------------------------------------------------ *
 * Log formatting
 * ------------------------------------------------------------------ */

function describeStrategy(strategy: AnalysisResult['plan']['strategy']): string {
  switch (strategy) {
    case 'remux':
      return 'remux (stream copy)'
    case 'transcode-audio':
      return 'remux plus an added AAC track'
    case 'transcode-video':
      return 'video re-encode'
    default:
      return 'no-op'
  }
}

/** The plan as the user would read it, so a report explains itself. */
function describePlan(result: AnalysisResult): string {
  const lines = result.plan.actions.map((action) => `• ${action.label} — ${action.detail}`)
  if (result.plan.trackChanges.length > 0) {
    lines.push('', 'Track changes:')
    for (const change of result.plan.trackChanges) {
      // The shared enumeration rather than a fourth copy of it: a log that
      // lists three of a change's five instructions is how a repair comes to
      // look as though it did something it was never asked to do.
      const bits = trackChangePhrases(change)
      lines.push(`  stream ${change.streamIndex} (${change.kind}): ${bits.join(', ')} — ${change.reason}`)
    }
  }
  if (result.plan.unresolved.length > 0) {
    lines.push('', 'Not addressed by this plan:')
    for (const finding of result.plan.unresolved) lines.push(`  ${finding.severity}: ${finding.title}`)
  }
  return lines.join('\n')
}

/** Compact stream listing used to confirm the output after a repair. */
function describeStreams(file: AnalysisResult['file']): string {
  return file.streams
    .map((stream) => {
      const flags = [
        stream.disposition.default ? 'default' : undefined,
        stream.disposition.forced ? 'forced' : undefined
      ].filter(Boolean)
      const suffix = flags.length > 0 ? ` [${flags.join(',')}]` : ''
      return `  ${stream.index} ${stream.kind.padEnd(10)} ${stream.codec} ${stream.language}${suffix}`
    })
    .join('\n')
}

/** Render a command so it can be pasted back into a shell unchanged. */
export function quoteCommand(parts: string[]): string {
  return parts.map((part) => (/[\s"'$`\\]/.test(part) ? JSON.stringify(part) : part)).join(' ')
}
