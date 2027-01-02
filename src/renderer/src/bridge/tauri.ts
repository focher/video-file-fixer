/**
 * The Tauri backing for `window.videofilefixer`.
 *
 * The UI knows one API, the one `src/preload/index.ts` has always exposed. On
 * Electron the preload script installs it; under Tauri there is no preload, so
 * this installs the same shape over `invoke` instead. Nothing in `App.tsx` or
 * the components can tell the difference, which is the whole point: the port
 * replaces the host, not the app.
 *
 * Two conventions here are worth knowing:
 *
 *   * Shapes stay in TypeScript. Rust returns the stored settings map as-is
 *     and `withDefaults` fills it in here, so adding a setting never means
 *     editing Rust. Same for the command line, which `parseLaunchArgs` reads.
 */

import { invoke } from './ipc.js'
import { setFact, timed, trace } from '@shared/trace.js'
import { listen } from '@tauri-apps/api/event'
import { ask, message as showMessage, open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { check as checkForUpdate } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'
import type { UpdateOffer } from '@shared/updates.js'
import { withDefaults } from '@shared/defaults.js'
import { parseLaunchArgs } from '@shared/launch.js'
import { compareNames } from '@shared/natural-order.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { analyzeEditOnly } from '@shared/plex/edit-only.js'
import { ProbeError, probeFile } from '@shared/plex/probe.js'
import type { BackupGuard } from '@shared/plex/backup-guard.js'
import type { RepairHost } from '@shared/host.js'
import { DOLBY_VISION_HDR10_FILTER } from '@shared/plex/rules.js'
import { runScan, type KnownFile } from '@shared/plex/scan.js'
import { loadLibrary } from '../library.js'
import { RepairRunner, type CopyBackReport, type LookupNote } from '@shared/plex/runner.js'
import { kindOf, lookUpForRepair, wasFound } from '@shared/plex/auto-metadata.js'
import {
  artworkForSelection,
  libraryArtwork,
  posterStore,
  type ArtworkRunReport,
  type ArtworkRunRow
} from '@shared/plex/library-artwork.js'
import { ARTWORK_REFUSED, type StagedPaste, stagePastedArtwork } from '@shared/plex/pasted-artwork.js'
import type { MetadataMatch } from '@shared/metadata/providers/types.js'
import {
  anythingAskable,
  metadataSession,
  nothingCanLookUp,
  type MetadataSession
} from '@shared/metadata/service.js'
import { copyBackWidth } from '@shared/plex/copy-back.js'
import { createBackupRegistry, findBackups } from '@shared/plex/backups-store.js'
import { STAGED_POSTERS_FILE, sweepStagedPosters } from '@shared/plex/staged-posters.js'
import { findDuplicates, removeDuplicates } from '@shared/plex/duplicates.js'
import { repairModeFor } from '@shared/mode.js'
import { withOutput } from '@shared/plex/destination.js'
import { IntakeRun, type Dismissal } from '@shared/intake/run.js'
import { nextRoundDelayMs } from '@shared/intake/watch.js'
import type { IntakeItem } from '@shared/intake/types.js'
import type { BackupRecord } from '@shared/backups.js'
import type {
  AboutInfo,
  AnalysisResult,
  AppSettings,
  EncoderCapabilities,
  EnvironmentInfo,
  HostKeyFingerprint,
  Job,
  MediaFile,
  MediaStream,
  MetadataEdit,
  ModeOverrides,
  OutputOverride,
  RemoteCheck,
  RemoteListing,
  RepairMode,
  RepairRequest,
  RescanResult,
  ScanCompleteEvent,
  ScanProgressEvent
} from '@shared/types.js'
import { hostKeyTools, tauriHost } from './host.js'
import { readEmbeddedArtwork } from '@shared/plex/embedded-artwork.js'
import { testConnection, type ConnectionCheck, type ConnectionId } from '@shared/connections.js'
import type { Artwork } from '@shared/plex/itunes-atoms.js'
import { remoteHost, remoteTargetFor } from '@shared/plex/remote-host.js'
import { checkRemote } from '@shared/plex/remote-check.js'
import { trustHost } from '@shared/plex/hostkey.js'
import { detectEncoders } from '@shared/plex/encoders.js'
import { startDirectory } from '@shared/remote-browse.js'
import {
  checkTiming,
  fetchSubtitle,
  findSubtitles,
  listTranslationModels,
  readEmbedded,
  readSubtitleFile,
  transcribe,
  translate,
  resyncTracks,
  writeSubtitleTracks,
  type Progress,
  type SubtitleNet,
  type Workshop
} from '@shared/subtitles/service.js'
import { applySync, type SyncReport } from '@shared/subtitles/sync.js'
import type { Cue } from '@shared/subtitles/cues.js'
import { formatSrt } from '@shared/subtitles/cues.js'
import { languageName, normalizeLanguage } from '@shared/languages.js'
import type { SpeechInterval } from '@shared/subtitles/silence.js'
import type { HttpReply, HttpRequest, SubtitleCandidate } from '@shared/subtitles/providers/types.js'
import type { UploadRequest } from '@shared/subtitles/asr.js'
import {
  buildAdvice,
  buildsFor,
  whisperBuild,
  whisperModel,
  WHISPER_MODELS,
  type InstalledBuild,
  type InstalledModel,
  type ModelProgress,
  type ResolvedWhisper
} from '@shared/subtitles/models.js'

type Unsubscribe = () => void

/** True when the page is running inside a Tauri window rather than Electron. */
export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/**
 * Subscribe to a Tauri event through the synchronous shape the UI expects.
 *
 * `listen` resolves to its own unsubscribe, which is one turn later than the
 * caller needs it, so unsubscribing before then is remembered and applied when
 * it arrives.
 */
function subscribe<T>(event: string, listener: (payload: T) => void): Unsubscribe {
  let stop: (() => void) | undefined
  let stopped = false

  void listen<T>(event, (message) => listener(message.payload)).then((unlisten) => {
    if (stopped) unlisten()
    else stop = unlisten
  })

  return () => {
    stopped = true
    stop?.()
  }
}

/**
 * Subscribers to something that happens in this page rather than in Rust.
 *
 * Scanning runs here now — the walk and the probe are native calls, but the
 * loop around them is the same TypeScript the Electron build runs in its main
 * process. Its progress therefore never crosses a process boundary, so there
 * is nothing to send and nothing to listen for: the callbacks the UI
 * registered are simply called.
 */
function emitter<T>(): { on: (listener: (value: T) => void) => Unsubscribe; emit: (value: T) => void } {
  const listeners = new Set<(value: T) => void>()
  return {
    on: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    emit: (value) => {
      for (const listener of [...listeners]) listener(value)
    }
  }
}

/**
 * The backup record, kept by Rust in the app's data directory.
 *
 * The rules about expiry and removal are in `@shared/plex/backups-store`; this
 * is only where the list lives.
 */
const backups = createBackupRegistry({
  async load(): Promise<BackupRecord[]> {
    const raw = await invoke<string | null>('data_read', { name: 'backups' })
    if (!raw) return []
    try {
      const parsed = JSON.parse(raw) as unknown
      return Array.isArray(parsed) ? (parsed as BackupRecord[]) : []
    } catch {
      return []
    }
  },
  save: (records) => invoke('data_write', { name: 'backups', contents: JSON.stringify(records, null, 2) })
})

/** The one runner, built when the first repair is asked for. */
let runner: RepairRunner | undefined

const scanProgress = emitter<ScanProgressEvent>()
const scanComplete = emitter<ScanCompleteEvent>()
const jobUpdate = emitter<Job>()
const intakeUpdate = emitter<IntakeItem[]>()

/** Scans that can still be cancelled, by the id the UI gave them. */
const activeScans = new Map<string, AbortController>()

/**
 * Pictures written out for queued repairs, which outlive the batch that
 * staged them.
 *
 * A repair sits in the queue for as long as the queue is long, so the file
 * its poster was written to cannot be removed when the batch that queued it
 * finishes adding. It is removed when the repair itself ends — and every way
 * one can end, including being cancelled before it starts, arrives here as a
 * job update, which is why this is wired to the same emitter the window
 * listens on rather than to the end of anything.
 */
const stagedPosters = posterStore({
  remember: (paths) => {
    void invoke('data_write', {
      name: STAGED_POSTERS_FILE,
      contents: JSON.stringify(paths, null, 2)
    }).catch((error: unknown) => console.warn('Could not write down the staged pictures', error))
  }
})

/**
 * Clear up after a session that did not get to finish, once, at launch.
 *
 * Everything on the list belongs to a window that is gone, so there is no
 * picture on it that somebody is still deciding about: a pasted picture
 * waiting to be saved lives in that window's state, and that state went
 * with it. Which is why this works where a sweep of the library folder
 * could not — beside the film, an orphan and a picture waiting on an unsaved
 * paste are the same bytes under the same name.
 *
 * Not awaited by anything. A leftover poster is a few hundred kilobytes in
 * a hidden file; nothing should wait on removing one, and nothing should
 * fail because it could not be removed.
 */
void (async (): Promise<void> => {
  try {
    const raw = await invoke<string | null>('data_read', { name: STAGED_POSTERS_FILE })
    if (!raw) return
    const parsed: unknown = JSON.parse(raw)
    const paths = Array.isArray(parsed) ? parsed.filter((one): one is string => typeof one === 'string') : []
    if (paths.length === 0) return
    const ready = await toolchain()
    if ('problem' in ready) return
    const removed = await sweepStagedPosters(paths, ready.host)
    trace('app', `swept ${removed.length} staged picture(s) left by an earlier session`)
    await invoke('data_write', { name: STAGED_POSTERS_FILE, contents: '[]' })
  } catch (error) {
    console.warn('Could not sweep the pictures an earlier session staged', error)
  }
})()

/**
 * How far a run over a selection has got, and which of them can be stopped.
 *
 * The same shape the subtitle work uses, and for the same reasons: the work
 * runs in this page so there is no boundary to cross, and a run over four
 * hundred files on a share has to be able to say where it is and be told to
 * stop. The flag is read between files, so Stop takes effect within one file
 * rather than within a selection.
 */
const artworkProgress = emitter<{ runId: string; seen: number; total: number; row: ArtworkRunRow }>()
const artworkRuns = new Map<string, { stopped: boolean }>()

/**
 * Who a file is, for the sake of its artwork and nothing else.
 *
 * The same judgement the single-file repair path makes on its way into the
 * queue: `lookUpForRepair` hands back a match only when the proposal is
 * confident, and anything less comes back as a problem, which here is
 * simply no match. Nothing is written from it — the tags are not touched
 * and the name is not touched — it is handed to the artwork ladder so the
 * rungs above the neighbours have a title to ask about.
 *
 * Nothing here throws, and nothing configured is not an error: a library
 * with no Radarr, no Sonarr and no themoviedb.org key simply has no second
 * rung, and the run reaches the neighbours and stops.
 */
async function identifyForArtwork(
  file: MediaFile,
  settings: AppSettings,
  session: MetadataSession
): Promise<MetadataMatch | undefined> {
  try {
    const kind = kindOf(file)
    if (!anythingAskable(settings, kind)) return undefined
    const outcome = await lookUpForRepair(file, session, kind)
    return wasFound(outcome) ? outcome.match : undefined
  } catch {
    return undefined
  }
}

/**
 * The repair runner, built once and kept.
 *
 * Its binaries, concurrency and host can all change between repairs — they are
 * settings, and the queue outlives them — so an existing runner is updated
 * rather than replaced, which would lose whatever is already queued.
 */
async function ensureRunner(): Promise<RepairRunner> {
  const ready = await toolchain()
  if ('problem' in ready) throw new Error(ready.problem)
  const environment = await environmentFor(ready.settings, false)
  if (!environment.ffmpegPath) throw new Error(environment.problem ?? 'FFmpeg is not available.')

  const binaries = {
    ffmpegPath: environment.ffmpegPath,
    ffprobePath: ready.ffprobePath,
    qtFaststartPath: environment.qtFaststartPath,
    mp4tagsPath: environment.mp4tagsPath,
    doviToolPath: environment.doviToolPath
  }

  if (!runner) {
    runner = new RepairRunner(
      binaries,
      ready.settings.concurrency,
      (job) => {
        jobUpdate.emit(job)
        // A repair that has ended — however it ended — is the end of its
        // poster's usefulness, and leaving it would leave a hidden picture
        // beside every film this app ever repaired.
        stagedPosters.noteJob(job)
        // A finished repair may have made a backup, and is a natural moment to
        // let go of ones that have expired.
        if (job.state === 'done') {
          void backups
            .prune(ready.host, ready.settings.backupRetentionDays, backupGuard(ready))
            .catch((error: unknown) => console.warn('Could not prune backups', error))
        }
      },
      ready.host
    )
    runner.onBackup = (record) => {
      void backups.record(record).catch((error: unknown) => console.warn('Could not record a backup', error))
    }
  } else {
    runner.setBinaries(binaries)
    runner.setConcurrency(ready.settings.concurrency)
    runner.setHost(ready.host)
  }
  runner.setCopyBackWidth(copyBackWidth(ready.settings))
  // The handful of settings that decide how a queue behaves, stated as they
  // are now rather than left to be worked out from a history of changes.
  setFact('files at once', String(ready.settings.concurrency))
  setFact('host', `${ready.host.kind} — ${ready.host.label}`)
  setFact('output', ready.settings.outputPlacement)
  if (ready.settings.scratchDirectory.trim()) {
    setFact('temp folder', ready.settings.scratchDirectory)
    setFact('copies back at once', String(copyBackWidth(ready.settings)))
  }
  setFact('ffmpeg', binaries.ffmpegPath)
  return runner
}

/* ------------------------------------------------------------------ *
 * Watch folders
 *
 * The intake run is the only thing in this app that acts without being asked,
 * so it is kept on a short leash: it exists only while the setting is on, it
 * is stopped the moment the setting goes off, and every round is guarded so a
 * slow one cannot overlap the next.
 *
 * Which source files have already been dealt with is the one thing that has to
 * outlive the window. It is a handful of paths — a watch folder holds tens of
 * files, not thousands — so it lives in localStorage rather than earning a
 * database of its own, and is pruned of anything that is no longer on disk
 * each time it is read.
 * ------------------------------------------------------------------ */

const HANDLED_KEY = 'videofilefixer.intake.handled'

interface HandledFile {
  path: string
  sizeBytes: number
}

function readHandled(): HandledFile[] {
  try {
    const raw = localStorage.getItem(HANDLED_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (entry): entry is HandledFile =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as HandledFile).path === 'string' &&
        typeof (entry as HandledFile).sizeBytes === 'number'
    )
  } catch {
    // A corrupt list means some files are taken a second time, which is
    // recoverable. Refusing to watch at all is not.
    return []
  }
}

function writeHandled(entries: readonly HandledFile[]): void {
  try {
    // Capped at the newest few thousand: a watch folder that has seen a
    // hundred thousand files over a year does not need the first ninety.
    localStorage.setItem(HANDLED_KEY, JSON.stringify(entries.slice(-4000)))
  } catch (error) {
    console.warn('Could not remember which arrivals have been dealt with', error)
  }
}

/**
 * Which arrivals somebody has told the app to stop offering.
 *
 * Kept apart from the list above, and for a different length of time. That
 * one is "this has been done"; this one is "do not do this", and the run
 * lets go of an entry itself as soon as the file leaves the watched folders,
 * so nothing here prunes and nothing here expires.
 */
const DISMISSED_KEY = 'videofilefixer.intake.dismissed'

function readDismissed(): Dismissal[] {
  try {
    const raw = localStorage.getItem(DISMISSED_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (entry): entry is Dismissal =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as Dismissal).path === 'string' &&
        typeof (entry as Dismissal).fileName === 'string' &&
        typeof (entry as Dismissal).watchRoot === 'string' &&
        typeof (entry as Dismissal).at === 'number'
    )
  } catch {
    // A corrupt list means some dismissed files are offered again, which
    // somebody can see and redo. Refusing to watch at all is not.
    return []
  }
}

function writeDismissed(entries: readonly Dismissal[]): void {
  try {
    localStorage.setItem(DISMISSED_KEY, JSON.stringify(entries))
  } catch (error) {
    console.warn('Could not remember which arrivals were dismissed', error)
  }
}

let intake: IntakeRun | undefined
let intakeTimer: ReturnType<typeof setTimeout> | undefined
/**
 * Which chain of rounds is the live one.
 *
 * The timer re-arms itself from inside a round, so clearing the handle is
 * not enough to stop it: by the time a round in flight reaches its
 * `finally`, settings may have replaced the chain and set a new handle, and
 * a check on the handle alone would read that as permission to carry on.
 * Two chains means two rounds a tick, each seeing the other's half-written
 * state. The count is bumped whenever the chain is replaced, and a round
 * that finds the number has moved does not re-arm.
 */
let intakeGeneration = 0
let intakeItems: IntakeItem[] = []
/**
 * The intake-shaped part of the settings, as last acted on.
 *
 * Settings save on every keystroke — a text field in Settings writes once per
 * character — and each save asks to re-sync the watcher. Without this, typing
 * a folder name would rebuild the toolchain and restart the timer forty
 * times, and the round in flight would be interrupted by each one.
 */
let intakeSignature = ''

function signatureOf(settings: AppSettings): string {
  return JSON.stringify([
    settings.intakeEnabled,
    settings.intakeWatchFolders,
    settings.intakeMoviesRoot,
    settings.intakeSeriesRoot,
    settings.intakeHoldFolder,
    settings.intakePollSeconds,
    settings.intakeQuietSeconds,
    settings.intakeTakeUnclaimed,
    settings.intakeMode,
    // Arrivals are named by the Output patterns, so a change to one of those
    // changes what the next round writes.
    settings.movieTemplate,
    settings.episodeTemplate,
    settings.radarrUrl,
    settings.radarrApiKey,
    settings.sonarrUrl,
    settings.sonarrApiKey,
    settings.mediaExtensions
  ])
}

function stopIntake(): void {
  if (intakeTimer) clearTimeout(intakeTimer)
  intakeTimer = undefined
  intakeGeneration++
}

/**
 * Build or update the intake run from the settings as they now are.
 *
 * Returns nothing when watch folders are switched off, which is also when the
 * timer is stopped — so turning the setting off is enough to make this feature
 * cease to exist, with no half-running state left behind.
 */
async function ensureIntake(force = false): Promise<IntakeRun | undefined> {
  const current = await settingsFrom(invoke('settings_get'))

  /*
   * A running watcher always hears about every settings change, however
   * small: what a conversion is allowed to do is decided from the whole of
   * the settings, not from the handful of fields in the signature, and a run
   * holding yesterday's copy would convert to yesterday's rules.
   */
  intake?.settingsChanged(current)

  const signature = signatureOf(current)
  // What is expensive is the rest: reading the toolchain, building the run,
  // restarting the timer. None of that changes unless one of these does, and
  // a text field in Settings saves once per keystroke.
  if (!force && signature === intakeSignature) return current.intakeEnabled ? intake : undefined
  intakeSignature = signature

  if (!current.intakeEnabled) {
    stopIntake()
    return undefined
  }

  const ready = await toolchain()
  if ('problem' in ready) return undefined
  const settings = ready.settings

  if (!intake) {
    const run = new IntakeRun({
      settings,
      host: ready.host,
      ffprobePath: ready.ffprobePath,
      capabilities: () => latestCapabilities,
      fetch: (request) => fetchThroughRust(request),
      convert: (result, convertSettings, mode, edits) => {
        // The runner is reached synchronously here on purpose: `convert` is
        // called in the middle of a round, and awaiting a rebuild of the
        // toolchain inside it would let a second round start.
        if (!runner) return undefined
        // `caps` is what the encoder choice is made from: without it a re-encode
        // that was started because a hardware encoder exists runs on the CPU.
        return runner.enqueue({ result, settings: convertSettings, mode, edits, caps: latestCapabilities })
      },
      onItems: (items) => {
        intakeItems = [...items]
        intakeUpdate.emit(intakeItems)
      },
      onHandled: (path, sizeBytes) => {
        const kept = readHandled().filter((entry) => entry.path !== path)
        writeHandled([...kept, { path, sizeBytes }])
      },
      onDismissals: (entries) => writeDismissed(entries)
    })
    run.remember(readHandled())
    run.rememberDismissed(readDismissed())
    intake = run
    // Built here rather than on the first repair: an arrival needs ffmpeg,
    // and discovering that it is missing halfway through a round would fail
    // files rather than saying so once.
    await ensureRunner().catch((error: unknown) => {
      console.warn('Watch folders are on, but the toolchain is not ready', error)
    })
    jobUpdate.on((job) => intake?.noteJob(job))
  } else {
    intake.settingsChanged(settings)
  }

  /*
   * Self-scheduling rather than a fixed interval, so the gap can answer to
   * what the last round cost. `nextRoundDelayMs` holds the rule and the
   * reasoning; the short of it is that a watch folder on a slow share was
   * being re-walked almost continuously.
   */
  const every = Math.max(5, settings.intakePollSeconds) * 1000
  stopIntake()
  const mine = intakeGeneration
  const again = (): void => {
    if (mine !== intakeGeneration) return
    intakeTimer = setTimeout(() => {
      void intake
        ?.round()
        .catch((error: unknown) => console.warn('A watch-folder round failed', error))
        .finally(again)
    }, nextRoundDelayMs(every, intake?.lastRoundMs ?? 0))
  }
  again()

  return intake
}

async function settingsFrom(promise: Promise<unknown>): Promise<AppSettings> {
  return withDefaults((await promise) as Partial<AppSettings>)
}

/**
 * What the host's encoders were found to be the last time anyone asked, and
 * nothing before the first time.
 *
 * Kept for the watch-folder run, which is built once and cannot await a probe
 * in the middle of a round. It is written in one place, `environmentFor`, which
 * every answer about the environment goes through — `toolchain()`, and the
 * window's own `environment.get()/refresh()` too, which is how a change of host
 * in Settings reaches it. An answer that says the host is not usable clears it:
 * unknown reads as "no hardware encoder", never as the last host's GPU.
 */
let latestCapabilities: EncoderCapabilities | undefined
/** Which `environmentFor` call wrote last, so a slow answer cannot overwrite a newer one. */
let capabilitiesAsked = 0
let capabilitiesWritten = 0

/** The toolchain and a host to read through, or a reason there is neither. */
async function toolchain(): Promise<
  {
      settings: AppSettings
      host: ReturnType<typeof tauriHost>
      ffprobePath: string
      /** What the machine doing the work can encode: the remote host's, in remote mode. */
      capabilities?: EncoderCapabilities
    }
  | { problem: string }
> {
  const settings = await settingsFrom(invoke('settings_get'))
  const environment = await environmentFor(settings, false)
  if (!environment.ready || !environment.ffprobePath) {
    return { problem: environment.problem ?? 'FFmpeg is not available.' }
  }
  const local = tauriHost(await localPlatform())
  const target = remoteTargetFor(settings)
  return {
    settings,
    host: target ? remoteHost(target, local) : local,
    ffprobePath: environment.ffprobePath,
    capabilities: environment.capabilities
  }
}

/* ------------------------------------------------------------------ *
 * Subtitles
 * ------------------------------------------------------------------ */

/**
 * Progress from a subtitle operation.
 *
 * An emitter rather than a callback for the same reason the scan uses one: the
 * work runs in this page, so there is no boundary to cross, and the UI wants to
 * subscribe once rather than thread a function through every call.
 */
const subtitleProgress = emitter<Progress & { opId: string }>()

/**
 * The one door to the outside for everything subtitle-related.
 *
 * `following` is passed straight through: it tells the native side that this is
 * the second step of a download, which is the only time a link to a service's
 * own download host is followed. Nothing here decides that — the provider does,
 * by answering with a link to follow.
 */
/**
 * The one way this window reaches the network.
 *
 * `net_fetch` takes `following` and takes it as a required argument: it is
 * what decides whether a service's own download host is allowed as well as
 * its API host, so there is no sensible default for Rust to pick. Two of the
 * three callers used to leave it out, and the result was not a wrong answer
 * but no answer at all — Tauri refuses the call with "missing required key
 * following" before it reaches any of this. That broke every metadata lookup,
 * and, silently, the watch folders' Radarr and Sonarr polling.
 *
 * So there is one function that knows the command's shape, and nothing calls
 * `net_fetch` around it.
 */
function fetchThroughRust(request: HttpRequest, following = false): Promise<HttpReply> {
  return invoke<HttpReply>('net_fetch', { request, following })
}

const subtitleNet: SubtitleNet = {
  fetch: (request: HttpRequest, following = false): Promise<HttpReply> =>
    fetchThroughRust(request, following),
  upload: (request: UploadRequest, filePath: string): Promise<HttpReply> =>
    invoke<HttpReply>('net_upload', { request, path: filePath })
}

/** Everything a subtitle operation needs, or a reason it cannot have it. */
async function workshop(): Promise<Workshop | { problem: string }> {
  const settings = await settingsFrom(invoke('settings_get'))
  const resolved = await environmentFor(settings, false)
  if (!resolved.ready || !resolved.ffmpegPath) {
    return { problem: resolved.problem ?? 'FFmpeg is not available.' }
  }
  const local = tauriHost(await localPlatform())
  const target = remoteTargetFor(settings)
  return {
    settings,
    host: target ? remoteHost(target, local) : local,
    net: subtitleNet,
    ffmpegPath: resolved.ffmpegPath,
    // Resolved for every operation rather than cached: it is a short directory
    // read and a few stats, and a build installed a minute ago should be usable
    // without the window being reopened.
    whisperPath: (await invoke<ResolvedWhisper>('whisper_resolve')).path
  }
}

/**
 * Where a subtitle goes when it is saved beside the film rather than into it.
 *
 * The name Plex looks for: the film's own name, the language, `.srt`. A file
 * already at that name is written over, which is the same answer the editor
 * in the dialog gives when somebody picks a name that exists — the alternative
 * is a folder of `.eng (2).srt`.
 */
function sidecarFor(shop: Workshop, mediaPath: string, language: string): string {
  const paths = shop.host.paths
  const stem = paths.basename(mediaPath, paths.extname(mediaPath))
  const tag = normalizeLanguage(language)
  return paths.join(paths.dirname(mediaPath), `${stem}${tag && tag !== 'und' ? `.${tag}` : ''}.srt`)
}

/**
 * How far a model download has got.
 *
 * Rust emits this, so unlike the subtitle progress above it really does cross
 * a boundary: the download is a native stream to a file, and the page only
 * ever hears about it. Subscribed once here rather than per download, because
 * a listener registered when a button is pressed misses the first event.
 */
const modelProgress = emitter<ModelProgress>()
subscribe<ModelProgress>('videofilefixer://model-progress', (progress) => modelProgress.emit(progress))

/**
 * The same, for installing a whisper.cpp build.
 *
 * A separate event rather than a field on the one above: the two can be
 * running at once — fetching a model while a build unpacks is the obvious
 * thing to do on a new machine — and one bar reading the other's bytes would
 * be worse than no bar.
 */
const buildProgress = emitter<ModelProgress>()
subscribe<ModelProgress>('videofilefixer://whisper-progress', (progress) => buildProgress.emit(progress))

/** Which part of an install is happening: downloading, extracting, or done. */
const buildStage = emitter<{ asset: string; stage: 'downloading' | 'extracting' | 'done' }>()
subscribe<{ asset: string; stage: 'downloading' | 'extracting' | 'done' }>(
  'videofilefixer://whisper-stage',
  (update) => buildStage.emit(update)
)

/** Cancellation, one controller per operation id. */
const subtitleRuns = new Map<string, AbortController>()

/**
 * Run one operation, reporting under its id and cleaning up after itself.
 *
 * Every subtitle call goes through this so that the three things every one of
 * them needs — a workshop, a progress channel and a way to be cancelled — are
 * written once rather than eight times.
 */
async function subtitleRun<T>(
  opId: string,
  work: (shop: Workshop, report: (progress: Progress) => void, signal: AbortSignal) => Promise<T>
): Promise<T | { problem: string }> {
  const shop = await workshop()
  if ('problem' in shop) return shop

  const controller = new AbortController()
  subtitleRuns.set(opId, controller)
  try {
    return await work(shop, (progress) => subtitleProgress.emit({ ...progress, opId }), controller.signal)
  } catch (error) {
    return { problem: error instanceof Error ? error.message : String(error) }
  } finally {
    subtitleRuns.delete(opId)
  }
}

/**
 * The speech timeline, kept per file for as long as the window is open.
 *
 * Listening to a film is the expensive half of a timing check and the answer
 * does not change, so checking a second subtitle for the same film — which is
 * exactly what somebody comparing two downloads does — costs nothing. Keyed by
 * path and size together so an edited file is listened to again.
 */
const speechCache = new Map<string, SpeechInterval[]>()

function speechKey(path: string, sizeBytes: number): string {
  return `${path}\u0000${sizeBytes}`
}

async function environment(force: boolean): Promise<EnvironmentInfo> {
  return environmentFor(await settingsFrom(invoke('settings_get')), force)
}

async function environmentFor(settings: AppSettings, force: boolean): Promise<EnvironmentInfo> {
  const ticket = ++capabilitiesAsked
  let info: EnvironmentInfo | undefined
  try {
    info = await resolveEnvironment(settings, force)
    return info
  } finally {
    // A probe that threw is an answer too: the host is unknown, and unknown
    // reads as "no hardware encoder", never as the last host's GPU.
    if (ticket > capabilitiesWritten) {
      capabilitiesWritten = ticket
      latestCapabilities = info?.ready ? info.capabilities : undefined
    }
  }
}

async function resolveEnvironment(settings: AppSettings, force: boolean): Promise<EnvironmentInfo> {
  // Remote mode asks the far end instead: the binaries that matter are the
  // ones on the machine that will do the work, and so are the encoders.
  const target = remoteTargetFor(settings)
  if (target) return remoteEnvironment(settings, target)

  // The binary paths are not passed: Rust reads them from the settings it
  // saved, so what gets run to be tested is what Settings names and nothing a
  // caller could substitute.
  return invoke('environment_resolve', {
    // The probe runs the real filter chain, so the string comes from the one
    // place that defines it rather than being spelled out again in Rust.
    dolbyVisionFilter: DOLBY_VISION_HDR10_FILTER,
    force
  })
}

async function remoteEnvironment(
  settings: AppSettings,
  target: ReturnType<typeof remoteTargetFor> & {}
): Promise<EnvironmentInfo> {
  const local = tauriHost(await localPlatform())
  const check = await checkRemote({ ...hostKeyTools(local), local }, target, settings)

  if (!check.ok || !check.ffmpegPath || !check.ffprobePath) {
    return {
      ready: false,
      problem: check.problem ?? `Could not use ffmpeg on ${target.host}.`,
      hint: check.hint,
      remote: { host: target.host, platform: check.platform }
    }
  }

  const far = remoteHost(target, local)
  // The test encodes run on the far end, so what comes back is what that
  // machine can really do — an NVENC card in the NAS, not in this laptop.
  const capabilities = await detectEncoders(check.ffmpegPath, {
    exec: (command, args) => far.exec(command, args, { timeoutMs: 60_000 }),
    platform: check.platform?.toLowerCase().includes('darwin') ? 'darwin' : 'linux'
  })

  return {
    ready: true,
    ffmpegPath: check.ffmpegPath,
    ffprobePath: check.ffprobePath,
    qtFaststartPath: check.qtFaststartPath,
    ffmpegSource: settings.remoteFfmpegPath.trim() ? 'settings' : 'path',
    ffprobeSource: settings.remoteFfprobePath.trim() ? 'settings' : 'path',
    ffmpegVersion: check.ffmpegVersion,
    capabilities,
    remote: { host: target.host, platform: check.platform }
  }
}

/** This machine, as Node names it; asked once and kept. */
let machine: Promise<NativeAbout> | undefined
function localMachine(): Promise<NativeAbout> {
  machine ??= invoke<NativeAbout>('about')
  return machine
}

async function localPlatform(): Promise<string> {
  return (await localMachine()).platform
}

interface NativeAbout {
  version: string
  packaged: boolean
  tauri: string
  webview: string
  platform: string
  arch: string
  systemVersion: string
  userDataPath: string
}

/**
 * Settings the queue reads while it is already running.
 *
 * How many repairs run at once used to be picked up only when the next batch
 * was queued, so changing it did nothing to the run in front of you. It is now
 * handed over as soon as it is saved: raising it starts more straight away,
 * lowering it starts nothing further until enough have finished. Neither
 * touches a repair that is already under way.
 *
 * Everything else the runner holds — binaries, the host — is deliberately left
 * to the next batch, because those decide what a repair *does* and a queue
 * half-run under each would be two different jobs.
 */
function applyToRunningQueue(settings: AppSettings): void {
  runner?.setConcurrency(settings.concurrency)
  // Taking effect while the queue runs is the point: the suggestion to change
  // it is offered from the queue, next to the copies it is about.
  runner?.setCopyBackWidth(copyBackWidth(settings))
}

/**
 * What a backup is checked against before it is removed.
 *
 * Built in one place so the two things that delete backups — the retention
 * prune and Remove all backups — ask the same question. `validate` is a real
 * ffprobe read of the film the backup was taken from: a file of the right
 * length that will not open is the case every cheaper check waves through,
 * and the one where losing the backup costs the film.
 */
function backupGuard(ready: { ffprobePath: string; host: RepairHost; settings: AppSettings }): BackupGuard {
  return {
    extensions: ready.settings.mediaExtensions,
    validate: async (path: string): Promise<boolean> => {
      try {
        const probed = await probeFile(path, { ffprobePath: ready.ffprobePath, host: ready.host })
        // Readable is not enough on its own: ffprobe will happily describe a
        // container that holds nothing. A film has a video track and a length.
        return probed.streams.some((stream) => stream.kind === 'video') && (probed.durationSeconds ?? 0) > 0
      } catch {
        return false
      }
    }
  }
}

function buildApi() {
  return {
    settings: {
      get: (): Promise<AppSettings> => settingsFrom(invoke('settings_get')),
      update: async (patch: Partial<AppSettings>): Promise<AppSettings> => {
        const settings = await settingsFrom(invoke('settings_update', { patch }))
        applyToRunningQueue(settings)
        // Watch folders follow the setting rather than a start button, so
        // every save is where that is acted on.
        void ensureIntake().catch((error: unknown) => console.warn('Could not apply the watch-folder settings', error))
        return settings
      },
      reset: async (): Promise<AppSettings> => {
        const settings = await settingsFrom(invoke('settings_reset'))
        applyToRunningQueue(settings)
        void ensureIntake().catch((error: unknown) => console.warn('Could not apply the watch-folder settings', error))
        return settings
      }
    },
    tmdb: {
      /**
       * Fetch one address from themoviedb.org.
       *
       * Goes through Rust, which checks the host: the page itself is allowed
       * to talk to this app and nothing else, and widening that would widen it
       * for everything the page could be made to do.
       */
      get: (url: string, bearer?: string): Promise<string> => invoke('tmdb_get', { url, bearer })
    },

    /**
     * The door the metadata providers describe requests through.
     *
     * The same one the subtitle providers use, and for the same reason: the
     * page is allowed to talk to this app and to nothing else, so every
     * request leaves from Rust against an address either written into the
     * binary or named in Settings. A provider cannot be pointed anywhere its
     * own module does not already name, and naming Radarr on one port does not
     * let anything reach a different service on another.
     */
    metadata: {
      fetch: (request: HttpRequest): Promise<HttpReply> => fetchThroughRust(request),

      /**
       * The picture this file carries, as bytes, or nothing.
       *
       * One header read and nothing else. `readEmbeddedArtwork` picks the
       * reader the container calls for — `covr` out of an MP4's `moov`, the
       * `cover.jpg` attachment out of a Matroska segment — and both of them
       * work by range reads and never touch the film, so this is affordable
       * over a share. Deliberately *only* this: the source ladder walks a
       * folder and then goes out to Apple and the databases behind it, and
       * none of that belongs behind a click on a row.
       *
       * A file with no picture, a header that does not hold up, a container
       * neither reader knows, a share that went away: all of them are "no
       * picture". Nothing here is worth an error in a pane somebody opened
       * to read the track list.
       */
      artwork: async (path: string): Promise<Artwork | undefined> => {
        try {
          const settings = await settingsFrom(invoke('settings_get'))
          const local = tauriHost(await localPlatform())
          const target = remoteTargetFor(settings)
          const host = target ? remoteHost(target, local) : local
          return await readEmbeddedArtwork(path, host)
        } catch {
          return undefined
        }
      },

      /**
       * The mirror of `artwork`: a picture handed in, written down, and
       * named back as a path.
       *
       * The metadata screen has no host of its own — it reads the file's
       * picture through one call and this is the other direction, for a
       * picture somebody pasted in. It writes to the same hidden file beside
       * the media the ladder stages into, by the same name, and registers it
       * with the same store, so a pasted poster and a found one are cleaned
       * up by the same code when the repair they were staged for ends.
       *
       * Nothing here throws. A volume that will not take the file comes back
       * as the refusal `stagePastedArtwork` worded, which the dialog shows:
       * the ladder may shrug at a failed write because nobody asked it to
       * run, but a paste is a deliberate act and silence is the wrong answer.
       */
      stageArtwork: async (path: string, artwork: Artwork): Promise<StagedPaste> => {
        try {
          const settings = await settingsFrom(invoke('settings_get'))
          const local = tauriHost(await localPlatform())
          const target = remoteTargetFor(settings)
          const host = target ? remoteHost(target, local) : local
          const staged = await stagePastedArtwork(host, path, artwork)
          if ('path' in staged) stagedPosters.keep(staged.path, () => host.remove(staged.path))
          return staged
        } catch {
          return { problem: ARTWORK_REFUSED.notStaged }
        }
      },

      /**
       * Throw away a picture that was staged and then not used.
       *
       * A paste writes the file the moment it happens, so that the preview
       * on screen is the bytes that would actually be written rather than a
       * promise about them. Close the dialog without saving and nobody will
       * ever read it, and a hidden poster left beside a film for every
       * paste somebody thought better of is litter — the same litter the
       * batch loop is careful about when a repair fails to queue.
       */
      dropArtwork: (path: string): void => stagedPosters.drop(path),

      /** How far the run started under this id has got. */
      onArtworkProgress: artworkProgress.on,

      /**
       * Stop the run started under this id, between files.
       *
       * Not an abort: the file being looked at now is finished properly, so
       * a picture is never half-written beside somebody's film. What it
       * guarantees is that nothing after it is touched at all.
       */
      stopArtworkRun: (runId: string): void => {
        const run = artworkRuns.get(runId)
        if (run) run.stopped = true
      },

      /**
       * Find a picture for every file in a selection that has none.
       *
       * The resolving half of the Library's artwork button, and only that
       * half: it stages pictures beside the films and says what happened to
       * each file. The caller queues one artwork-only repair per `given`
       * row, which is how the bytes actually go in — through the same
       * writer, with the same instant backup, that one file gets from the
       * metadata screen.
       *
       * One `artworkForSelection`, so one finder, so one folder scan for a
       * whole season. Report mode is not consulted: pressing the button is
       * the instruction, exactly as pressing Save on the metadata screen is.
       *
       * `identify` is what lets the run reach past the neighbours. One
       * session for the batch, so two episodes of one series ask the
       * service about it once; only the files the neighbours could not
       * answer for are looked up; and `lookUpForRepair` hands back a match
       * only when it is confident, so an uncertain answer leaves the file
       * exactly as it was rather than giving it somebody else's poster.
       *
       * Matching is what wants Radarr, Sonarr or a themoviedb.org key —
       * and whether a match is wanted at all is `artworkOrder`'s business,
       * not this function's: the ladder asks for one when it reaches a
       * source that needs one and never before. Which is why the button is
       * gated on the artwork switch and nothing else. The files next door
       * and Apple TV each need nothing set up, so with nothing configured
       * the run still works, wherever the order puts them.
       */
      giveArtwork: async (files: MediaFile[], runId: string): Promise<ArtworkRunReport> => {
        const run = { stopped: false }
        artworkRuns.set(runId, run)
        try {
          const ready = await toolchain()
          if ('problem' in ready) throw new Error(ready.problem)
          // The per-path modes, which the settings do not carry. Without
          // them the run cannot tell a Report-only file from any other and
          // counts it as given a picture it never gets.
          const overrides = await invoke<ModeOverrides>('overrides_get')
          const session = metadataSession({ fetch: fetchThroughRust }, ready.settings)
          return await timed('batch', `artwork for ${files.length} files`, () =>
            artworkForSelection(
              {
                host: ready.host,
                settings: ready.settings,
                fetch: (request: HttpRequest) => fetchThroughRust(request),
                store: stagedPosters,
                overrides
              },
              files,
              {
                onProgress: (seen, total, row) => artworkProgress.emit({ runId, seen, total, row }),
                stopped: () => run.stopped,
                identify: (file) => identifyForArtwork(file, ready.settings, session)
              }
            )
          )
        } finally {
          artworkRuns.delete(runId)
        }
      }
    },

    subtitles: {
      /** Progress for every operation, tagged with the id it was started under. */
      onProgress: subtitleProgress.on,

      /** Stop one, by the id it was started under. */
      cancel: (opId: string): void => subtitleRuns.get(opId)?.abort(),

      /**
       * Write the subtitle out as a file of its own, wherever the user says.
       *
       * Everything else on that screen puts the subtitle *inside* the film,
       * which is the better answer for a library — one file to move, nothing
       * to lose. It is not the only answer. A sidecar costs no rewrite at all,
       * Plex reads one perfectly well, and a transcription somebody wants to
       * correct by hand has to come out of the film to be edited. So the
       * screen offers both, and this is the other one: no mux, no backup, no
       * copy of the film, just the text where it was asked for.
       */
      saveAsFile: async (suggestedName: string, contents: string): Promise<string | undefined> => {
        const path = await saveDialog({
          title: 'Save the subtitle',
          defaultPath: suggestedName,
          filters: [{ name: 'SubRip subtitle', extensions: ['srt'] }]
        })
        if (!path) return undefined
        return invoke<string>('save_text', { path, contents })
      },

      /**
       * Queue a transcription instead of running it here.
       *
       * Whisper on a feature is tens of minutes. Run from the dialog it was
       * tied to the dialog: opening the subtitle screen for a second film
       * replaced the first one's screen, which was the only thing listening
       * for the result — so the run carried on burning a GPU with nowhere to
       * put what it produced. It belongs in the queue for the same reasons a
       * repair does, and now it is one: it waits its turn, it reports where
       * it has got to, Stop stops it, and starting another is just another
       * row.
       *
       * The whole errand is the job, end to end — listen, write the track in,
       * or save it beside the film — because a job that stops half way and
       * waits to be collected is the problem this is fixing.
       */
      queueTranscription: async (
        result: AnalysisResult,
        options: { translateToEnglish?: boolean; as: 'track' | 'file' }
      ): Promise<Job> => {
        const active = await ensureRunner()
        const what = options.translateToEnglish
          ? 'Transcribing the audio, in English'
          : 'Transcribing the audio'
        return active.enqueueTask({
          kind: 'subtitle',
          sourcePath: result.file.path,
          what,
          detail:
            `file       ${result.file.path}\n` +
            `produces   ${options.as === 'file' ? 'an .srt beside the film' : 'a new subtitle track in the film'}`,
          run: async ({ signal, report, log }) => {
            const shop = await workshop()
            if ('problem' in shop) throw new Error(shop.problem)
            const written = await transcribe(shop, result, {
              translateToEnglish: options.translateToEnglish,
              signal,
              report
            })
            if ('problem' in written) {
              throw new Error(written.hint ? `${written.problem}\n\n${written.hint}` : written.problem)
            }
            const lines = written.cues.length.toLocaleString()
            log('info', `${lines} lines of ${languageName(written.language)}`, written.how)

            if (options.as === 'file') {
              const beside = sidecarFor(shop, result.file.path, written.language)
              await shop.host.writeFile(beside, new TextEncoder().encode(formatSrt(written.cues)))
              return { message: `Saved ${shop.host.paths.basename(beside)} — ${lines} lines`, path: beside }
            }

            const put = await writeSubtitleTracks(
              shop,
              result.file.path,
              [
                {
                  cues: written.cues,
                  language: written.language,
                  title: languageName(written.language)
                }
              ],
              { streams: result.file.streams, signal, report }
            )
            if ('problem' in put) throw new Error(put.problem)
            return {
              message: `Added a ${languageName(written.language)} track — ${lines} lines`,
              path: put.path
            }
          }
        })
      },

      /**
       * The same for a translation, which is the other slow one.
       *
       * Either a track already in the film, read when its turn comes, or a
       * subtitle already on screen, handed over as cues. The result is always
       * *added*: the track it was made from is left exactly as it is.
       */
      queueTranslation: async (request: {
        result: AnalysisResult
        from: string
        to: string
        /** Into the film as a new track, or out as an .srt beside it. */
        as: 'track' | 'file'
        /** The track to read when the job starts; left out when `cues` is given. */
        streamIndex?: number
        cues?: Cue[]
        /** Where it came from, for the log. */
        origin: string
      }): Promise<Job> => {
        const active = await ensureRunner()
        return active.enqueueTask({
          kind: 'subtitle',
          sourcePath: request.result.file.path,
          what: `Translating into ${languageName(request.to)}`,
          detail:
            `file       ${request.result.file.path}\n` +
            `from       ${request.origin}\n` +
            `produces   ${
              request.as === 'file'
                ? `a ${languageName(request.to)} .srt beside the film`
                : `a new ${languageName(request.to)} track in the film`
            }`,
          run: async ({ signal, report, log }) => {
            const shop = await workshop()
            if ('problem' in shop) throw new Error(shop.problem)

            let cues = request.cues
            if (!cues) {
              if (request.streamIndex === undefined) throw new Error('Nothing was given to translate.')
              report({ step: `Reading track ${request.streamIndex}` })
              const read = await readEmbedded(shop, request.result.file.path, request.streamIndex, signal)
              if ('problem' in read) throw new Error(read.problem)
              cues = read
            }

            const done = await translate(shop, cues, request.from, request.to, { signal, report })
            if ('problem' in done) throw new Error(done.problem)
            const lines = done.cues.length.toLocaleString()
            log('info', `${lines} lines translated`, done.how)
            if (done.untranslated.length > 0) {
              log(
                'warn',
                `${done.untranslated.length} line${done.untranslated.length === 1 ? '' : 's'} kept the original wording`,
                'The model would not translate them, even on a retry. They are in the track as they were rather than blank.'
              )
            }

            if (request.as === 'file') {
              const beside = sidecarFor(shop, request.result.file.path, request.to)
              await shop.host.writeFile(beside, new TextEncoder().encode(formatSrt(done.cues)))
              return { message: `Saved ${shop.host.paths.basename(beside)} — ${lines} lines`, path: beside }
            }

            /*
             * Added, never over the top of what it came from.
             *
             * No `replaceStreamIndex` here, and nothing that could put one
             * here: a translation is a second opinion, and writing it over
             * the track it was made from would leave nothing to compare it
             * against.
             */
            const put = await writeSubtitleTracks(
              shop,
              request.result.file.path,
              [
                {
                  cues: done.cues,
                  language: request.to,
                  title: languageName(request.to)
                }
              ],
              { streams: request.result.file.streams, signal, report }
            )
            if ('problem' in put) throw new Error(put.problem)
            return { message: `Added a ${languageName(request.to)} track — ${lines} lines`, path: put.path }
          }
        })
      },

      search: (opId: string, result: AnalysisResult) =>
        subtitleRun(opId, (shop, report) => findSubtitles(shop, result, report)),

      /**
       * `mediaPath` is not decoration. A service that fetches the subtitle
       * into the film's own folder hands nothing back, so the only way to read
       * what it fetched is to know which film it was fetched for.
       */
      fetch: (opId: string, candidate: SubtitleCandidate, mediaPath: string) =>
        subtitleRun(opId, (shop, report, signal) => fetchSubtitle(shop, candidate, mediaPath, report, signal)),

      /** An .srt the user picked, read as cues so it can go into the film. */
      readFile: (opId: string, path: string) => subtitleRun(opId, (shop) => readSubtitleFile(shop, path)),

      readTrack: (opId: string, mediaPath: string, streamIndex: number) =>
        subtitleRun(opId, (shop, _report, signal) => readEmbedded(shop, mediaPath, streamIndex, signal)),

      check: (opId: string, result: AnalysisResult, cues: Cue[]) =>
        subtitleRun(opId, async (shop, report, signal) => {
          const key = speechKey(result.file.path, result.file.sizeBytes)
          const checked = await checkTiming(shop, result, cues, {
            speech: speechCache.get(key),
            signal,
            report
          })
          if (!('problem' in checked)) speechCache.set(key, checked.speech)
          return checked
        }),

      transcribe: (opId: string, result: AnalysisResult, options: { translateToEnglish?: boolean } = {}) =>
        subtitleRun(opId, (shop, report, signal) =>
          transcribe(shop, result, {
            ...options,
            speech: speechCache.get(speechKey(result.file.path, result.file.sizeBytes)),
            signal,
            report
          })
        ),

      translate: (opId: string, cues: Cue[], fromLanguage: string, toLanguage: string) =>
        subtitleRun(opId, (shop, report, signal) =>
          translate(shop, cues, fromLanguage, toLanguage, { signal, report })
        ),

      /** Apply a timing report to a cue list; arithmetic, so no round trip. */
      retime: (cues: Cue[], report: SyncReport): Cue[] => applySync(cues, report),

      /**
       * Put a subtitle into the film: replacing a track, or adding one.
       *
       * The streams go across because the native side has no opinion about
       * them — the renderer already holds the analysis, and the new track's
       * ordinal is arithmetic on it.
       */
      write: (
        opId: string,
        mediaPath: string,
        cues: Cue[],
        language: string,
        options: {
          streams: MediaStream[]
          replaceStreamIndex?: number
          /** Both flags, because writing one of them clears the other. */
          forced?: boolean
          default?: boolean
          title?: string
        }
      ) =>
        subtitleRun(opId, (shop) =>
          writeSubtitleTracks(
            shop,
            mediaPath,
            [
              {
                cues,
                language,
                replaceStreamIndex: options.replaceStreamIndex,
                forced: options.forced,
                default: options.default,
                title: options.title
              }
            ],
            { streams: options.streams }
          )
        ),

      /**
       * Measure the chosen tracks against the audio and correct what is out of
       * step, in one pass over the film.
       *
       * The whole of what was asked for: pick the tracks, press the button,
       * and the film comes back with its subtitles in time. What comes back
       * says what each verdict was and which tracks actually moved.
       */
      resync: (opId: string, result: AnalysisResult, streamIndexes: number[]) =>
        subtitleRun(opId, (shop) => resyncTracks(shop, result, streamIndexes)),

      /** What the chosen translation endpoint has, for the model picker. */
      models: (opId: string) => subtitleRun(opId, (shop) => listTranslationModels(shop)),

      /**
       * The Whisper models: what there is, what is here, and fetching one.
       *
       * The catalogue is static data rather than a call — it is compiled in —
       * and the download is the one thing here that is genuinely native: it
       * streams to a file, hashes as it goes, and reports progress through the
       * emitter above.
       */
      whisper: {
        catalogue: WHISPER_MODELS,

        /** Where fetched models are kept, created if it is not there yet. */
        directory: (): Promise<string> => invoke('model_directory'),

        /** Which models are already on this machine. */
        installed: (): Promise<InstalledModel[]> => invoke('models_installed'),

        onProgress: modelProgress.on,

        /**
         * Fetch one, by file name.
         *
         * The size and the hash come from the catalogue here rather than from
         * the caller: a download is only worth having if it is checked, and
         * the only thing that knows what to check it against is the entry.
         * `undefined` back means it was cancelled.
         */
        download: async (file: string): Promise<{ path: string } | { cancelled: true } | { problem: string }> => {
          const model = whisperModel(file)
          if (!model) return { problem: `${file} is not one of the models Video File Fixer knows.` }
          try {
            const path = await invoke<string | null>('model_download', {
              file: model.file,
              sha256: model.sha256,
              sizeBytes: model.sizeBytes
            })
            return path ? { path } : { cancelled: true }
          } catch (error) {
            return { problem: error instanceof Error ? error.message : String(error) }
          }
        },

        /** Stop a download. Takes effect within one chunk. */
        cancel: (file: string): Promise<void> => invoke('model_cancel', { file }),

        remove: (file: string): Promise<void> => invoke('model_remove', { file }),

        /* ---------- the program that reads them ---------- */

        /**
         * The builds that will run on this machine, best first.
         *
         * Both halves of the machine's name go in: the catalogue files builds
         * under `<platform>-<arch>`, and `win32` on its own matches nothing.
         */
        builds: async (): Promise<ReturnType<typeof buildsFor>> => {
          const about = await localMachine()
          return buildsFor(about.platform, about.arch)
        },

        /** What to say instead, on a machine with no build to offer. */
        advice: async (): Promise<string> => buildAdvice((await localMachine()).platform),

        /** Which `whisper-cli` this machine will run, and where it came from. */
        resolve: (): Promise<ResolvedWhisper> => invoke('whisper_resolve'),

        /** Builds already unpacked into the app's own folder. */
        builtins: (): Promise<InstalledBuild[]> => invoke('whisper_installed'),

        onInstallProgress: buildProgress.on,
        onInstallStage: buildStage.on,

        /**
         * Download and unpack one build, by id.
         *
         * The tag, the asset, the size and the hash come from the catalogue
         * here rather than from the caller, for the same reason the model's do.
         * What comes back is the path of the `whisper-cli` inside it.
         */
        install: async (id: string): Promise<{ path: string } | { cancelled: true } | { problem: string }> => {
          const build = whisperBuild(id)
          if (!build) return { problem: `${id} is not one of the builds Video File Fixer knows.` }
          try {
            const path = await invoke<string | null>('whisper_install', {
              tag: build.tag,
              asset: build.asset,
              sha256: build.sha256,
              sizeBytes: build.sizeBytes
            })
            return path ? { path } : { cancelled: true }
          } catch (error) {
            return { problem: error instanceof Error ? error.message : String(error) }
          }
        },

        /** Stop an install that is still downloading. */
        cancelInstall: (id: string): Promise<void> => {
          const build = whisperBuild(id)
          return build ? invoke('whisper_cancel', { asset: build.asset }) : Promise.resolve()
        },

        removeBuild: (name: string): Promise<void> => invoke('whisper_remove', { name })
      }
    },

    overrides: {
      get: (): Promise<ModeOverrides> => invoke('overrides_get'),
      set: (path: string, mode: RepairMode | null): Promise<ModeOverrides> =>
        invoke('overrides_set', { path, mode })
    },
    environment: {
      get: (): Promise<EnvironmentInfo> => environment(false),
      refresh: (): Promise<EnvironmentInfo> => environment(true)
    },
    /**
     * Asking one service whether it answers, with the keys as they stand.
     *
     * The settings are read back off disk rather than taken from the panel,
     * which is the same thing every other call here does and is also the
     * honest question: the panel writes as you type, so what is on disk is
     * what the next real lookup will use. A test that passed against an
     * unsaved box would be a test of nothing.
     *
     * One request each, out through the same Rust transport every provider
     * uses — so a test that passes proves the path a lookup will take, proxy
     * settings and certificate store included, rather than the path a
     * browser would have taken.
     */
    connections: {
      test: async (id: ConnectionId): Promise<ConnectionCheck> => {
        try {
          const settings = await settingsFrom(invoke('settings_get'))
          return await testConnection(id, settings, fetchThroughRust)
        } catch (error) {
          // A diagnostic that throws is the one thing it must never do: the
          // button exists for the case where something is wrong.
          return { ok: false, detail: error instanceof Error ? error.message : String(error) }
        }
      }
    },

    remote: {
      check: async (): Promise<RemoteCheck> => {
        const settings = await settingsFrom(invoke('settings_get'))
        // Testing is useful before the switch is on, so the target is built as
        // though it were.
        const target = remoteTargetFor({ ...settings, remoteEnabled: true })
        if (!target) return { ok: false, host: settings.remoteHost, missing: [], found: [], problem: 'Enter the host to connect to first.' }
        const local = tauriHost(await localPlatform())
        return checkRemote({ ...hostKeyTools(local), local }, target, settings)
      },
      list: async (path?: string): Promise<RemoteListing> => {
        const settings = await settingsFrom(invoke('settings_get'))
        const target = remoteTargetFor({ ...settings, remoteEnabled: true })
        if (!target) return { path: '/', entries: [], problem: 'Enter the host to connect to first.' }
        const local = tauriHost(await localPlatform())
        const far = remoteHost(target, local)

        let directory = startDirectory(path, settings.remoteDefaultPath)
        try {
          // Neither a path nor a default folder means "wherever this account
          // starts", which is somewhere to begin even if it is rarely the library.
          if (!directory) directory = (await far.exec('sh', ['-c', 'echo "$HOME"'])).trim() || '/'
          const extensions = new Set(settings.mediaExtensions.map((ext) => ext.toLowerCase().replace(/^\./, '')))
          const entries = (await far.list(directory))
            // Dot-entries are Video File Fixer's own backups, caches and system
            // clutter; a library folder is not hidden.
            .filter((entry) => !entry.name.startsWith('.'))
            .map((entry) => ({
              name: entry.name,
              path: far.paths.join(directory, entry.name),
              isDirectory: entry.isDirectory,
              sizeBytes: entry.sizeBytes,
              isMedia: !entry.isDirectory && extensions.has(far.paths.extname(entry.name).slice(1).toLowerCase())
            }))
            .sort((a, b) => (a.isDirectory === b.isDirectory ? compareNames(a.name, b.name) : a.isDirectory ? -1 : 1))
          return {
            path: directory,
            parent: directory === '/' ? undefined : far.paths.dirname(directory),
            entries
          }
        } catch (error) {
          return {
            path: directory || '/',
            entries: [],
            problem: error instanceof Error ? error.message : String(error)
          }
        }
      },
      // `shown` is what was on screen when the button was pressed: only a key
      // with one of those fingerprints is recorded.
      trustHost: async (shown: HostKeyFingerprint[]): Promise<RemoteCheck> => {
        const settings = await settingsFrom(invoke('settings_get'))
        const target = remoteTargetFor({ ...settings, remoteEnabled: true })
        if (!target) return { ok: false, host: settings.remoteHost, missing: [], found: [], problem: 'Enter the host to connect to first.' }
        const local = tauriHost(await localPlatform())
        const tools = { ...hostKeyTools(local), local }

        const trusted = await trustHost(tools, target, shown)
        if (!trusted.ok) {
          return {
            ok: false,
            host: target.host,
            missing: [],
            found: [],
            problem: trusted.problem,
            hint: trusted.hint,
            fingerprints: trusted.fingerprints
          }
        }
        // Recording the key is only worth doing to get past it, so the
        // connection is tested again in the same step.
        const check = await checkRemote(tools, target, settings)
        return { ...check, fingerprints: check.fingerprints ?? trusted.fingerprints }
      },
      pickKeyFile: async (): Promise<string | undefined> => {
        const picked = await openDialog({
          title: 'Choose a private key',
          multiple: false,
          directory: false
        })
        return picked ?? undefined
      }
    },
    dialog: {
      /**
       * Ask a yes/no question, and wait for the answer.
       *
       * Here rather than `window.confirm`, which this app must never call
       * again. The dialog plugin replaces that global with an **async**
       * version — it returns a Promise, not a boolean — and a Promise is
       * always truthy, so every `if (!window.confirm(...))` guard in a Tauri
       * window silently does nothing. Clear list cleared the list before the
       * question was answered, and Remove all backups deleted every original
       * whatever the answer was.
       *
       * A bridge method rather than a note in the style guide, so the mistake
       * is not available to make: the renderer has no `window.confirm` to
       * reach for.
       */
      confirm: (text: string, title?: string): Promise<boolean> =>
        ask(text, { title, kind: 'warning' }),
      /** Tell them something, and wait until they have seen it. */
      say: async (text: string, title?: string): Promise<void> => {
        await showMessage(text, { title })
      },

      // Files and folders are two dialogs, not one. The native picker is in
      // one mode or the other — `directory: false` is a file picker that will
      // not let a folder be chosen at all — so an app that offers only this
      // one cannot be pointed at a library, which is the ordinary case.
      pickPaths: async (): Promise<string[]> => {
        const picked = await openDialog({ multiple: true, directory: false })
        return picked ?? []
      },
      pickFolders: async (): Promise<string[]> => {
        // `multiple` so several libraries can be added at once; each is walked
        // to its full depth by the scan, which is what makes this the normal
        // way in rather than a shortcut. `recursive` widens the scope granted
        // over what was picked to everything beneath it — the walk itself runs
        // in Rust and is not bound by that scope, but anything later reached
        // for through a plugin would be.
        const picked = await openDialog({ multiple: true, directory: true, recursive: true })
        return picked ?? []
      },
      pickDirectory: async (): Promise<string | undefined> => {
        const picked = await openDialog({ directory: true, multiple: false })
        return picked ?? undefined
      },
      /** One subtitle file, to be put into a film as a track. */
      pickSubtitle: async (): Promise<string | undefined> => {
        const picked = await openDialog({
          title: 'Choose a subtitle file',
          multiple: false,
          directory: false,
          filters: [{ name: 'Subtitles', extensions: ['srt', 'vtt', 'ass', 'ssa'] }]
        })
        return picked ?? undefined
      },
      pickBinary: async (name: 'ffmpeg' | 'ffprobe' | 'whisper' | 'whisper-model'): Promise<string | undefined> => {
        const picked = await openDialog({
          title: name === 'whisper-model' ? 'Choose a Whisper model file' : `Choose ${name}`,
          multiple: false,
          directory: false
        })
        return picked ?? undefined
      }
    },
    scan: {
      start: async (paths: string[], scanId: string): Promise<string> => {
        const controller = new AbortController()
        activeScans.set(scanId, controller)

        const ready = await toolchain()
        if ('problem' in ready) {
          scanComplete.emit({
            scanId,
            inputPaths: paths,
            errors: [{ path: paths[0] ?? '', message: ready.problem }],
            foundPaths: [],
            // Nothing was looked at, so nothing in the library should be dropped.
            cancelled: true
          })
          activeScans.delete(scanId)
          return scanId
        }

        // What has already been probed, so the scan can leave untouched files
        // alone. Read here rather than handed in: the library is this window's
        // own database, and threading thousands of entries through the bridge
        // to give them straight back would be work for its own sake.
        const known = new Map<string, KnownFile>()
        try {
          for (const entry of await loadLibrary()) {
            known.set(entry.path, { sizeBytes: entry.file.sizeBytes, modifiedMs: entry.file.modifiedMs })
          }
        } catch (error) {
          // A library that cannot be read is not a reason to refuse to scan;
          // it only means everything is read again, as it used to be.
          console.error('Could not read the library, so everything will be probed', error)
        }

        // Deliberately not awaited: the UI records the id and then watches the
        // events, exactly as it does under Electron.
        void runScan({
          scanId,
          inputPaths: paths,
          settings: ready.settings,
          host: ready.host,
          ffprobePath: ready.ffprobePath,
          capabilities: ready.capabilities,
          // Called on the host, not taken off it: a remote host's `findMedia`
          // reaches for the rest of the host to do its work, and a bare
          // reference arrives with nothing to reach for. This is why a scan in
          // remote mode found nothing at all.
          findMedia: (roots, extensions, recursive) => ready.host.findMedia(roots, extensions, recursive),
          known,
          signal: controller.signal,
          onProgress: (event) => scanProgress.emit(event),
          /*
           * What a crashed repair left among the films.
           *
           * The scan has always picked these out of its own results, since
           * they carry a media extension and would otherwise be listed as
           * library files. Removing them is this callback, and the port to
           * Tauri brought its declaration across without anything to supply
           * it — so every release since has recognised every leftover and
           * removed none, while the window kept a line of feedback for
           * saying how much it got back that could not fire.
           *
           * Through the runner because the runner is the only thing that
           * knows which of them a repair is writing right now.
           */
          cleanTemporaries: async (paths) => (await ensureRunner()).sweepTemporaries(paths)
        })
          .then((complete) => scanComplete.emit(complete))
          .catch((error: unknown) => {
            scanComplete.emit({
              scanId,
              inputPaths: paths,
              errors: [{ path: paths[0] ?? '', message: error instanceof Error ? error.message : String(error) }],
              foundPaths: [],
              cancelled: true
            })
          })
          .finally(() => activeScans.delete(scanId))

        return scanId
      },
      rescanFile: async (path: string): Promise<RescanResult> => {
        const ready = await toolchain()
        if ('problem' in ready) return { error: ready.problem }
        // An in-place repair that changed container renames the file, so the
        // path the row was built from may no longer exist. Say so rather than
        // reporting it as unreadable.
        if (!(await ready.host.stat(path))) return { missing: true }
        try {
          const probed = await probeFile(path, { ffprobePath: ready.ffprobePath, host: ready.host })
          return { result: { ...analyzeFile(probed, ready.settings, undefined, ready.capabilities), scannedAt: Date.now() } }
        } catch (error) {
          return {
            error:
              error instanceof ProbeError
                ? error.message
                : error instanceof Error
                  ? error.message
                  : String(error)
          }
        }
      },
      cancel: async (scanId: string): Promise<boolean> => {
        const controller = activeScans.get(scanId)
        controller?.abort()
        return controller != null
      },
      onProgress: (listener: (event: ScanProgressEvent) => void): Unsubscribe => scanProgress.on(listener),
      onComplete: (listener: (event: ScanCompleteEvent) => void): Unsubscribe => scanComplete.on(listener)
    },
    backups: {
      summary: async (roots: string[]): Promise<{ count: number; bytes: number }> => {
        const ready = await toolchain()
        if ('problem' in ready) throw new Error(ready.problem)
        const { files, bytes } = await findBackups(roots, ready.host)
        return { count: files.length, bytes }
      },
      removeAll: async (
        roots: string[]
      ): Promise<{ removed: number; bytes: number; kept?: number; reasons?: string[] }> => {
        const ready = await toolchain()
        if ('problem' in ready) throw new Error(ready.problem)
        return backups.removeAll(roots, ready.host, backupGuard(ready))
      }
    },
    /*
     * The other kind of extra copy: not a backup the app kept, but a second
     * copy of a film sitting in the library folder itself. Kept apart from
     * `backups` deliberately — removing one of these deletes a file out of the
     * library proper, which is a different thing to agree to.
     */
    duplicates: {
      summary: async (roots: string[]): Promise<{ count: number; bytes: number }> => {
        const ready = await toolchain()
        if ('problem' in ready) throw new Error(ready.problem)
        const { count, bytes } = await findDuplicates(roots, ready.host, ready.settings.mediaExtensions)
        return { count, bytes }
      },
      removeExtras: async (
        roots: string[]
      ): Promise<{ removed: number; bytes: number; kept: number; reasons: string[]; paths: string[] }> => {
        const ready = await toolchain()
        if ('problem' in ready) throw new Error(ready.problem)
        return removeDuplicates(roots, ready.host, backupGuard(ready))
      }
    },
    jobs: {
      enqueue: async (
        requests: RepairRequest[],
        mode?: RepairMode,
        /** Where this run writes, when that is not what Settings says. */
        output?: OutputOverride
      ): Promise<Job[]> => {
        const active = await ensureRunner()
        // Opened before the first slow step, so that cancelling during the
        // setup counts too and not only once files start arriving.
        const batch = active.beginBatch()
        try {
          const overrides = await invoke<ModeOverrides>('overrides_get')
          const ready = await toolchain()
          if ('problem' in ready) throw new Error(ready.problem)
          const environment = await environmentFor(ready.settings, false)
          // One copy, made once: every file in this batch goes to the same
          // place, and re-deriving it per file would let a settings change
          // land halfway through a batch.
          const settings = withOutput(ready.settings, output)
          /*
           * One finder for the batch, for the one reason it is worth having:
           * its cache. A folder of forty films in one series reads one
           * sibling between them rather than forty, and a season with
           * nothing in it is walked once.
           */
          const posters = libraryArtwork({
            host: ready.host,
            settings,
            fetch: (request: HttpRequest) => fetchThroughRust(request),
            store: stagedPosters,
            overrides
          })

          const jobs: Job[] = []
          const refused: string[] = []
          for (const [index, request] of requests.entries()) {
            if (batch.cancelled) break
            /*
             * One file's failure is one file's failure.
             *
             * This used to be bare. Probing reaches the disk, so a file that
             * has been moved, unmounted or locked since the scan throws here —
             * and the throw took the whole batch with it: every file after it
             * was never queued, and nothing said so, because the click that
             * started it had nothing left to report to. The rest of the
             * selection simply did not happen.
             */
            try {
              // Analysed now, with today's settings, so the plan matches what
              // the table shows rather than whatever was true when it was
              // scanned.
              const probed = await timed(
                'batch',
                `probing ${request.file.path} (${index + 1} of ${requests.length})`,
                () =>
                  probeFile(request.file.path, {
                    ffprobePath: ready.ffprobePath,
                    host: ready.host
                  })
              )
              // Checked again: the probe is the slow part, and a file probed
              // before the click must not be queued after it.
              if (batch.cancelled) break
              // `edits` is set when this came from the metadata screen: the
              // plan then includes what was asked for by hand. With
              // `editsOnly`, the plan is that edit and nothing else — the
              // rules are not asked, because the edit is often the fact
              // that changes their answer.
              let analysed =
                request.editsOnly && request.edits
                  ? analyzeEditOnly(probed, settings, request.edits)
                  : analyzeFile(probed, settings, request.edits, environment.capabilities)

              /*
               * The lookup, and then the analysis again on top of it.
               *
               * This is what makes identifying and renaming one repair rather
               * than two. The tags the search returns are folded into the
               * same `edits` a person would have typed, the file is analysed
               * again with them in hand, and everything downstream — the name
               * the pattern produces, the tags the job writes, where the
               * output lands — is worked out from a file that now says what
               * it is. Nothing about the runner has to know a lookup happened
               * except the log, which says so.
               *
               * It deliberately does not run for an edit somebody made by
               * hand: that edit is the answer to this very question, already
               * given, and searching again would be second-guessing it.
               */
              let lookupNote: LookupNote | undefined
              // What the plan was built with, kept so a repair that may not
              // re-encode can build it again without the re-encode.
              let planEdits = request.edits
              // Kept whole, not for the tags — those are already in
              // `planEdits` — but because the artwork ladder's second rung
              // asks the same service a second question about the same thing.
              let identified: MetadataMatch | undefined
              if (analysed.plan.lookup && !request.edits) {
                const kind = kindOf(probed)
                if (!anythingAskable(settings, kind)) {
                  lookupNote = { found: false, asked: probed.fileName, problem: nothingCanLookUp(settings, kind) }
                } else {
                  const session = metadataSession({ fetch: fetchThroughRust }, settings)
                  const outcome = await timed('batch', `looking up ${probed.fileName}`, () =>
                    lookUpForRepair(probed, session, kind)
                  )
                  if (wasFound(outcome)) {
                    // The match travels with the note so the log can credit
                    // the service that answered; see `LookupNote`.
                    lookupNote = {
                      found: true,
                      label: outcome.label,
                      why: outcome.why,
                      asked: probed.fileName,
                      match: outcome.match
                    }
                    planEdits = { tags: outcome.tags }
                    identified = outcome.match
                    analysed = analyzeFile(probed, settings, planEdits, environment.capabilities)
                  } else {
                    lookupNote = { found: false, problem: outcome.problem, asked: outcome.asked }
                  }
                }
              }

              if (batch.cancelled) break

              /*
               * The picture, after the lookup and before the queue.
               *
               * Here because this is the one moment both halves of the
               * ladder have what they need: the file's own folder, which the
               * neighbour rung walks, and the match the lookup just settled,
               * which the database rung asks about. It is written to a file
               * beside the film and handed over as a path, exactly as a
               * retimed subtitle is — and it is never a reason not to queue
               * the repair.
               */
              // Worked out before the picture, not inside `enqueue`: report
              // mode writes nothing, and a poster beside the film would be
              // something written.
              const runAs = repairModeFor(probed.path, overrides, settings.defaultMode, mode)
              /*
               * A picture already chosen comes back out of this too — a
               * paste on the metadata screen, or one the run over a
               * selection resolved before queueing this repair. The ladder
               * hands a chosen one straight back rather than looking, so
               * everything below — the path on the edit, the repair owning
               * the file, the cleanup when it ends — is one path for a
               * found picture and a given one alike.
               */
              const picture = await timed('batch', `artwork for ${probed.fileName}`, () =>
                posters.stage({
                  file: probed,
                  targetContainer: analysed.plan.targetContainer,
                  mode: runAs,
                  edits: planEdits,
                  match: identified ?? planEdits?.match
                })
              )
              const withPicture = picture ? { ...(planEdits ?? {}), artworkPath: picture.path } : planEdits

              let job: Job
              try {
                job = active.enqueue({
                  result: analysed,
                  settings,
                  mode: runAs,
                  caps: environment.capabilities,
                  scanRoot: request.scanRoot,
                  lookup: lookupNote,
                  edits: withPicture
                })
              } catch (error) {
                // Nothing will ever read it, and a poster left beside a film
                // for every repair that failed to queue is litter.
                if (picture) stagedPosters.drop(picture.path)
                throw error
              }
              // From here the repair owns it, and it goes when that repair
              // ends — done, failed, skipped or cancelled before it started.
              if (picture) {
                stagedPosters.hold(job.id, picture.path)
                /*
                 * And asked straight away whether it has already ended.
                 *
                 * `enqueue` finishes some jobs where it stands — a file in a
                 * backup folder, a plan with nothing to do, one that needs a
                 * re-encode a safe remux will not do — and reports them
                 * before it returns, which is before there was anything here
                 * to own the picture. Without this the update that would
                 * have cleaned up has already been and gone, and the poster
                 * stays beside the film for good.
                 */
                stagedPosters.noteJob(job)
                trace('batch', `taking the artwork for ${probed.fileName} from ${picture.from}`)
              }
              jobs.push(job)
            } catch (error) {
              const why = error instanceof Error ? error.message : String(error)
              refused.push(`${request.file.path}: ${why}`)
              trace('batch', `could not queue ${request.file.path}`, { outcome: 'failed', detail: why })
            }
          }
          if (refused.length > 0) {
            trace('batch', `${refused.length} of ${requests.length} files could not be queued`, {
              detail: refused.join('\n')
            })
          }
          trace('batch', `queued ${jobs.length} of ${requests.length}${batch.cancelled ? ' (cancelled part-way)' : ''}`)
          return jobs
        } finally {
          batch.finish()
        }
      },
      list: (): Promise<Job[]> => Promise.resolve(runner?.list() ?? []),
      cancel: async (id: string): Promise<boolean> => runner?.cancel(id) ?? false,
      /** Resolves to the ids dropped before starting, for the window to remove. */
      cancelAll: async (): Promise<string[]> => runner?.cancelAll() ?? [],
      clearFinished: async (ids?: readonly string[]): Promise<void> => runner?.clearFinished(ids),
      clearQueued: async (): Promise<number> => runner?.clearQueued() ?? 0,
      /**
       * Move a waiting repair to a place in the queue, counting from the front
       * of what is waiting.
       *
       * Resolves to the new order of the waiting repairs, which the window
       * applies to the list it is drawing.
       */
      move: async (id: string, index: number): Promise<string[] | undefined> => runner?.moveQueuedTo(id, index),
      onUpdate: (listener: (job: Job) => void): Unsubscribe => jobUpdate.on(listener),
      /**
       * What the copies back out of the scratch folder are doing, and what
       * this destination has said about how many should run at once.
       *
       * Read rather than pushed: the runner lives in this window, so there is
       * no round trip to make, and the queue only wants it while it is on
       * screen with something running.
       */
      copyBack: (): CopyBackReport | undefined => runner?.copyBackReport()
    },
    intake: {
      /**
       * Start watching, or stop, according to the settings as they now are.
       *
       * Called once when the window opens and again whenever settings change,
       * so there is one answer to "is this running" and it is the setting.
       */
      sync: async (): Promise<boolean> => {
        const run = await ensureIntake(true)
        if (run) void run.round().catch((error: unknown) => console.warn('A watch-folder round failed', error))
        return run !== undefined
      },
      list: (): Promise<IntakeItem[]> => Promise.resolve(intakeItems),
      /** Go round now, rather than waiting for the timer. */
      poll: async (): Promise<void> => {
        const run = await ensureIntake()
        await run?.round()
      },
      /**
       * Say what an arrival is, without touching it.
       *
       * The source file belongs to whatever put it in the watch folder, so
       * this writes nothing: it records the edit against the item, and the
       * conversion is what uses it.
       */
      identify: async (id: string, edit: MetadataEdit): Promise<void> => intake?.identifyBy(id, edit),
      /** Find out what this file is, now, and write the answer onto the row. */
      lookUp: async (id: string): Promise<void> => {
        const run = await ensureIntake()
        await run?.lookUp(id)
      },
      /** Take one of the other matches the lookup found, because somebody picked. */
      chooseMatch: async (id: string, matchId: string): Promise<void> => intake?.chooseMatch(id, matchId),
      /** Convert it into the hold folder, under the name its details give it. */
      process: async (id: string): Promise<void> => {
        const run = await ensureIntake()
        await run?.process(id)
      },
      release: async (id: string): Promise<void> => intake?.release(id),
      retry: async (id: string): Promise<void> => intake?.retry(id),
      discard: async (id: string): Promise<void> => intake?.discard(id),
      /** Take it back out of the dismissed pile, and carry on where it was. */
      restore: async (id: string): Promise<void> => intake?.restore(id),
      clearSettled: async (): Promise<void> => intake?.clearSettled(),
      onUpdate: (listener: (items: IntakeItem[]) => void): Unsubscribe => intakeUpdate.on(listener)
    },

    shell: {
      reveal: (path: string): Promise<void> => revealItemInDir(path),
      fileMenu: (path: string): Promise<void> => invoke('file_context_menu', { path })
    },
    app: {
      initialPaths: async (): Promise<string[]> => {
        const argv = await invoke<string[]>('launch_args')
        const launch = parseLaunchArgs(argv)
        for (const problem of launch.problems) console.error(`videofilefixer: ${problem}`)
        return launch.volumes
      },
      about: async (): Promise<AboutInfo> => {
        const native = await invoke<NativeAbout>('about')
        return {
          version: native.version,
          packaged: native.packaged,
          tauri: native.tauri,
          webview: native.webview,
          platform: native.platform,
          arch: native.arch,
          systemVersion: native.systemVersion,
          userDataPath: native.userDataPath
        }
      },
      saveText: async (suggestedName: string, contents: string): Promise<string | undefined> => {
        const path = await saveDialog({ defaultPath: suggestedName })
        if (!path) return undefined
        return invoke<string>('save_text', { path, contents })
      },
      /**
       * Updates, from the releases page this app is published to.
       *
       * The whole chain already existed and nothing ever asked: the plugin is
       * registered, the public key and the endpoint are in `tauri.conf.json`,
       * and the release workflow signs a `latest.json` every time. These two
       * calls are what was missing.
       *
       * Split in two deliberately. `check` is cheap, safe at any moment, and
       * tells the UI what to offer; `install` replaces the binary and ends
       * the process, and must never run while a repair is in flight. The gate
       * on that is in `@shared/updates.js`, where it can be tested, and the
       * caller is responsible for honouring it — a bridge method is the wrong
       * place for a rule about jobs it cannot see.
       */
      checkForUpdate: async (): Promise<UpdateOffer | undefined> => {
        const found = await checkForUpdate()
        if (!found) return undefined
        return { version: found.version, date: found.date, notes: found.body }
      },
      /**
       * Download the update, install it, and restart into it.
       *
       * Does not return on success: the installer ends this process. The
       * progress callback is fed the fraction downloaded where the platform
       * reports a content length, and nothing where it does not — hence the
       * optional, rather than a number that would be invented.
       */
      installUpdate: async (onProgress?: (fraction: number | undefined) => void): Promise<void> => {
        const found = await checkForUpdate()
        if (!found) throw new Error('The update is no longer being offered')
        let total = 0
        let soFar = 0
        await found.downloadAndInstall((event) => {
          if (event.event === 'Started') {
            total = event.data.contentLength ?? 0
            onProgress?.(total > 0 ? 0 : undefined)
          } else if (event.event === 'Progress') {
            soFar += event.data.chunkLength
            onProgress?.(total > 0 ? Math.min(1, soFar / total) : undefined)
          } else if (event.event === 'Finished') {
            onProgress?.(1)
          }
        })
        // Windows' installer ends the app itself, so this is reached on the
        // platforms where it does not. Harmless where it is not reached.
        await relaunch()
      },
      onShowAbout: (listener: () => void): Unsubscribe => subscribe('videofilefixer://show-about', listener),
      onOpenPaths: (listener: (paths: string[]) => void): Unsubscribe =>
        subscribe<string[]>('videofilefixer://open-paths', listener),
      /**
       * Paths dropped on the window.
       *
       * Tauri handles the drop itself when the window has drag-and-drop
       * enabled, so the page never sees a `drop` event carrying files. Kept
       * apart from `onOpenPaths` because a drop means something different in
       * remote mode, where a local path is no use.
       */
      onDroppedPaths: (listener: (paths: string[]) => void): Unsubscribe =>
        subscribe<{ paths?: string[] }>('tauri://drag-drop', (payload) => {
          if (payload?.paths?.length) listener(payload.paths)
        }),
      /** Whether a file is being dragged over the window, for the highlight. */
      onDragState: (listener: (active: boolean) => void): Unsubscribe => {
        const stops = [
          subscribe('tauri://drag-enter', () => listener(true)),
          subscribe('tauri://drag-leave', () => listener(false)),
          subscribe('tauri://drag-drop', () => listener(false))
        ]
        return () => {
          for (const stop of stops) stop()
        }
      }
    },
  }

}

/** The shape the whole UI is written against. */
export type VideoFileFixerApi = ReturnType<typeof buildApi>

export function installTauriBridge(): void {
  // Copy Path on the right-click menu: the menu is native, the clipboard is
  // the webview's.
  void subscribe<string>('videofilefixer://copy-path', (path) => {
    void navigator.clipboard?.writeText(path)
  })

  window.videofilefixer = buildApi()
}
