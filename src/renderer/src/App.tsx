import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AboutInfo,
  AnalysisResult,
  EncoderCapabilities,
  AppSettings,
  EnvironmentInfo,
  Job,
  MetadataEdit,
  ModeOverrides,
  OutputOverride,
  RepairMode,
  RepairRequest,
  ScanError
} from '@shared/types.js'
import { withQueuedOrder } from '@shared/jobs.js'
import { resolveMode } from '@shared/mode.js'
import { newId } from '@shared/ids.js'
import { formatStopwatch } from '@shared/time.js'
import { compareNames } from '@shared/natural-order.js'
import { isLatest, newLedger, noteWrite, reconcile } from '@shared/settings-writes.js'
import { DEFAULT_SORT, nextSort, sortResults, type SortState } from '@shared/sort.js'
import ResultsTable from './components/ResultsTable.js'
import FileDetail from './components/FileDetail.js'
import type { Artwork } from '@shared/plex/itunes-atoms.js'
import { FilterMenu, HidePassed, SearchBox } from './components/LibraryControls.js'
import MenuButton from './components/MenuButton.js'
import BulkMetadataDialog from './components/BulkMetadataDialog.js'
import MetadataDialog from './components/MetadataDialog.js'
import BulkTracksDialog from './components/BulkTracksDialog.js'
import IntakePanel from './components/IntakePanel.js'
import type { IntakeItem } from '@shared/intake/types.js'
import { ACTIVE_STAGES, isDismissed } from '@shared/intake/types.js'
import type { IntakeSortKey, IntakeSortState } from '@shared/intake/sort.js'
import { DEFAULT_INTAKE_SORT, nextIntakeSort, sortArrivals } from '@shared/intake/sort.js'
import type { SettingsSectionId } from '@shared/settings-sections.js'
import RepairDialog from './components/RepairDialog.js'
import { summarizeRepair, type RepairSummary } from '@shared/bulk.js'
import { looksLikeEpisode } from '@shared/plex/naming.js'
import { isInBackupFolder } from '@shared/plex/output.js'
import { tagsOf } from '@shared/plex/metadata.js'
import {
  ARTWORK_REFUSAL_WORDS,
  artworkRunQueued,
  describeArtworkRun,
  isArtworkRefusal,
  type ArtworkRefusal,
  type ArtworkRunReport
} from '@shared/plex/library-artwork.js'
import {
  anythingAskable,
  howToSetUpNaming,
  metadataSession,
  nothingCanLookUp,
  type MetadataSession
} from '@shared/metadata/service.js'
import { isProblem, type HttpRequest } from '@shared/metadata/providers/types.js'
import type { FileStatus, ResultFacet } from '@shared/plex/facets.js'
import { countFacets, countStatuses, fileStatus, filterResults, matchesStatus } from '@shared/plex/facets.js'
import AboutDialog from './components/AboutDialog.js'
import WhatsNewDialog from './components/WhatsNewDialog.js'
import SubtitleDialog from './components/SubtitleDialog.js'
import RemoteBrowser from './components/RemoteBrowser.js'
import JobsPanel from './components/JobsPanel.js'
import SettingsPanel from './components/SettingsPanel.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { actionableSelection, pruneSelection, selectThrough } from '@shared/selection.js'
import { latestNotes, notesSince, type ReleaseNote } from '@shared/release-notes.js'
import { formatBytes } from './format.js'
import { readPref, readText, writePref, writeText } from './prefs.js'

const OUTPUT_OVERRIDES_KEY = 'videofilefixer.outputOverrides'

function readOutputOverrides(): Record<string, OutputOverride> {
  try {
    const raw = localStorage.getItem(OUTPUT_OVERRIDES_KEY)
    return raw ? (JSON.parse(raw) as Record<string, OutputOverride>) : {}
  } catch {
    return {}
  }
}
import {
  codecFilterActive,
  countCodecs,
  emptyCodecFilter,
  filterByCodec,
  type CodecFilter
} from '@shared/plex/codecs.js'
import {
  clearLibrary as clearStoredLibrary,
  entryFromResult,
  isWithin,
  loadLibrary,
  matchesSearch,
  probesWorthKeeping,
  stalePaths,
  unsupportedPickMessage,
  unsupportedPicks,
  writeLibrary,
  type LibraryEntry
} from './library.js'

type Tab = 'library' | 'jobs' | 'intake' | 'settings'

/**
 * Analysis per stored entry, recomputed only when the entry or the settings
 * object changes. Re-analysing a few thousand files on every row refresh would
 * be noticeable; a settings change re-analyses everything, which is the point.
 */
const analysisCache = new WeakMap<
  LibraryEntry,
  { settings: AppSettings; capabilities?: EncoderCapabilities; result: AnalysisResult }
>()

function analyzeEntry(
  entry: LibraryEntry,
  settings: AppSettings,
  capabilities?: EncoderCapabilities
): AnalysisResult {
  const cached = analysisCache.get(entry)
  if (cached && cached.settings === settings && cached.capabilities === capabilities) return cached.result
  const result: AnalysisResult = {
    ...analyzeFile(entry.file, settings, undefined, capabilities),
    scannedAt: entry.scannedAt,
    scanRoot: entry.scanRoot
  }
  analysisCache.set(entry, { settings, capabilities, result })
  return result
}

/** The summary tiles, each also a filter. */
const STATUS_TILES: { key: FileStatus; label: string; tone: string; hint: string }[] = [
  { key: 'passed', label: 'Passed', tone: 'ok', hint: 'Show only files with nothing to do' },
  { key: 'fixable', label: 'Fixable', tone: 'info', hint: 'Show only files a lossless remux fixes' },
  { key: 'reencode', label: 'Re-encode', tone: 'warn', hint: 'Show only files that need their video re-encoded' },
  { key: 'manual', label: 'Blocked', tone: 'fail', hint: 'Show only files no automatic repair can fix' }
]

function readSort(): SortState {
  try {
    const raw = localStorage.getItem('videofilefixer.sort')
    if (!raw) return DEFAULT_SORT
    const parsed = JSON.parse(raw) as SortState
    // Anything written by an older build, or by hand, falls back rather than
    // leaving the table sorted by a column that no longer exists.
    return parsed.key && parsed.direction ? parsed : DEFAULT_SORT
  } catch {
    return DEFAULT_SORT
  }
}

function readArrivalSort(): IntakeSortState {
  try {
    const raw = localStorage.getItem('videofilefixer.sort.arrivals')
    if (!raw) return DEFAULT_INTAKE_SORT
    const parsed = JSON.parse(raw) as IntakeSortState
    return parsed.key && parsed.direction ? parsed : DEFAULT_INTAKE_SORT
  } catch {
    return DEFAULT_INTAKE_SORT
  }
}

/**
 * How many files one refusal skipped, and why, or nothing if it skipped none.
 *
 * One sentence for the whole run rather than one per row: the reason is the
 * same for every file it refused — a setting, or where the library is — and
 * four hundred copies of it is a wall of text saying one thing four hundred
 * times. The rows keep their own copy for anything that lists them.
 */
function artworkSkipped(report: ArtworkRunReport, outcome: ArtworkRefusal): string {
  const skipped = report.rows.filter((row) => row.outcome === outcome).length
  if (skipped === 0) return ''
  const them = skipped === 1 ? '1 file was' : `${skipped} files were`
  return `${them} skipped rather than copied. ${ARTWORK_REFUSAL_WORDS[outcome]} `
}

/** The folders to re-scan for "Refresh all": every scan root, minus any inside another. */
function refreshRoots(entries: Iterable<LibraryEntry>): string[] {
  const roots = new Set<string>()
  // A row with no folder recorded is re-scanned by its own path, which hands
  // the scan a file rather than a folder to walk — and a file handed in like
  // that is taken as given. That is how a backup, once in the library, stayed
  // in it. The scan drops them too; this keeps one from being asked for.
  for (const entry of entries) {
    if (isInBackupFolder(entry.path)) continue
    roots.add(entry.scanRoot ?? entry.path)
  }
  const sorted = [...roots].sort((a, b) => a.length - b.length)
  const kept: string[] = []
  for (const root of sorted) if (!kept.some((outer) => isWithin(root, outer))) kept.push(root)
  return kept
}

export default function App(): React.JSX.Element {
  const [tab, setTab] = useState<Tab>('library')
  const [settings, setSettings] = useState<AppSettings>()
  // Per-file and per-folder mode overrides, kept in the main process.
  const [overrides, setOverrides] = useState<ModeOverrides>({})
  const [environment, setEnvironment] = useState<EnvironmentInfo>()
  const [about, setAbout] = useState<AboutInfo>()
  const [aboutOpen, setAboutOpen] = useState(false)
  const [whatsNew, setWhatsNew] = useState<ReleaseNote[]>([])
  const [browsingRemote, setBrowsingRemote] = useState(false)
  // Every file ever scanned, by path; mirrored to IndexedDB.
  const [library, setLibrary] = useState<Map<string, LibraryEntry>>(new Map())
  const [libraryLoaded, setLibraryLoaded] = useState(false)
  const [query, setQuery] = useState('')
  const [scanErrors, setScanErrors] = useState<ScanError[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  /*
   * The last row ticked by hand, which is what a shift-click measures from.
   *
   * Kept beside the selection rather than inside it: it is not part of what is
   * ticked, it is where the next run would start. Nothing clears it when the
   * row leaves the list — `selectThrough` finds no anchor on screen and
   * falls back to an ordinary toggle, which is the right answer anyway.
   */
  const [selectAnchor, setSelectAnchor] = useState<string>()
  /** The row whose details are open in the panel beside the list. */
  const [openPath, setOpenPath] = useState<string>()
  /**
   * The file the subtitle workshop is open on, and whether it is out of the
   * way.
   *
   * Here rather than in the detail panel, because the work outlives the
   * screen it was started from. Transcribing a feature takes longer than
   * anybody will sit looking at one row, and the panel unmounts the moment
   * another file is opened, the panel is closed, or the tab is changed —
   * which used to take a running Whisper with it and throw the result away
   * when it arrived. Held up here, the dialog survives all three and can be
   * put away and brought back. See `SubtitleDialog`'s `minimised`.
   */
  const [subtitleWork, setSubtitleWork] = useState<AnalysisResult>()
  const [subtitlesAside, setSubtitlesAside] = useState(false)
  const [subtitleBusy, setSubtitleBusy] =
    useState<{ what: string; step: string; fraction?: number; startedAt: number }>()
  /**
   * The clock on the bar, ticking only while there is something to time.
   *
   * A transcription left running in the background is exactly the case the
   * bar exists for, and "how long has this been going" is the question being
   * asked of it.
   */
  const [subtitleNow, setSubtitleNow] = useState(() => Date.now())
  useEffect(() => {
    if (!subtitleBusy) return undefined
    setSubtitleNow(Date.now())
    const timer = setInterval(() => setSubtitleNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [subtitleBusy?.startedAt])
  /**
   * Where one file's repair goes, when that is not what Settings says.
   *
   * Kept here rather than in the settings file because it belongs to a path
   * that may not exist tomorrow: a destination set on a file that has since
   * been moved or repaired is not worth carrying forward, and the settings
   * file is not the place to accumulate dead paths.
   */
  const [outputOverrides, setOutputOverrides] = useState<Record<string, OutputOverride>>(() => readOutputOverrides())
  const outputOverridesRef = useRef(outputOverrides)
  outputOverridesRef.current = outputOverrides
  // The paths a bulk metadata lookup is open for; undefined when it is not.
  const [lookingUp, setLookingUp] = useState<string[] | undefined>()
  /** Paths the bulk track editor is open over, if it is open. */
  const [editingTracks, setEditingTracks] = useState<string[] | undefined>()
  /** What the watch folders have picked up, newest first. */
  const [intake, setIntake] = useState<IntakeItem[]>([])
  /** A section Settings is being sent to, when something sent it there. */
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>()
  const [facets, setFacets] = useState<Set<ResultFacet>>(new Set())
  const [codecs, setCodecs] = useState<CodecFilter>(emptyCodecFilter)
  const [status, setStatus] = useState<FileStatus>()
  const [hidePassed, setHidePassed] = useState(() => readPref('hidePassed'))
  const [sort, setSort] = useState<SortState>(readSort)
  const [scanning, setScanning] = useState(false)
  const [scanProgress, setScanProgress] = useState<{ processed: number; total: number; currentPath?: string }>()
  const [jobs, setJobs] = useState<Job[]>([])
  const [dragging, setDragging] = useState(false)
  const [refreshing, setRefreshing] = useState<Set<string>>(new Set())
  const [removingBackups, setRemovingBackups] = useState(false)
  const [removingDuplicates, setRemovingDuplicates] = useState(false)
  /**
   * The run over a selection that is giving files artwork, while it runs.
   *
   * Held here rather than inside a dialog because it has none: the action
   * is a menu item and a banner, and the banner is where both the count and
   * the Stop live. `id` is what Stop is addressed to, so a run that has
   * already ended cannot be stopped by a click that arrived late.
   */
  const [artworkRun, setArtworkRun] = useState<{ id: string; seen: number; total: number }>()
  /** What the last one did, per file, until it is dismissed. */
  const [artworkReport, setArtworkReport] = useState<ArtworkRunReport>()
  /** Why the last one could not start at all, which is never one file's fault. */
  const [artworkProblem, setArtworkProblem] = useState<string>()
  /** The arrival whose file is being read, before its metadata screen opens. */
  const [identifyingArrival, setIdentifyingArrival] = useState<string>()
  /** Which arrivals are ticked, for Bulk to act on. */
  const [selectedArrivals, setSelectedArrivals] = useState<Set<string>>(new Set())
  /** The arrivals list's own anchor, for the same reason as the library's. */
  const [arrivalAnchor, setArrivalAnchor] = useState<string>()
  /** Which column the arrivals list is ordered by. */
  const [arrivalSort, setArrivalSort] = useState<IntakeSortState>(readArrivalSort)
  /*
   * Whether the dismissed arrivals are shown.
   *
   * Stored the way round that makes the default right: a preference that is
   * missing reads as false, and what should happen when nobody has said is
   * that a dismissed arrival stays out of the way.
   */
  const [showDismissed, setShowDismissed] = useState(() => readPref('showDismissed'))
  /** The arrival being identified, and the reading the screen is built from. */
  const [arrivalEdit, setArrivalEdit] = useState<{ id: string; result: AnalysisResult }>()
  // Leftover repair temporaries the last scan removed, for a line of feedback.
  const [cleaned, setCleaned] = useState<{ path: string; bytes: number }[]>([])
  /**
   * The repair waiting to be confirmed, with everything needed to start it.
   *
   * Held rather than recomputed when the dialog answers: the files were probed
   * and counted as they are now, and re-deriving them on Start would let the
   * table change underneath the question that was answered.
   */
  const [confirming, setConfirming] = useState<{
    requests: RepairRequest[]
    summary: RepairSummary
    mode?: RepairMode
    mayRename: boolean
    /** A destination already set on the file, which the dialog starts from. */
    output?: OutputOverride
  }>()

  const scanIdRef = useRef<string | undefined>(undefined)
  // Read by the scan-complete listener, registered once.
  const libraryRef = useRef(library)
  libraryRef.current = library
  // Read inside `repair`, which is created once so the rows keep their handler.
  const overridesRef = useRef(overrides)
  overridesRef.current = overrides
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  // Read inside `refreshFile`, which must not re-create itself on every job
  // update or every row would lose its handler mid-repair.
  const jobsByPathRef = useRef<Map<string, Job>>(new Map())
  // Read inside `repair`, created once, to say what a bulk repair will do.
  const resultsByPathRef = useRef<Map<string, AnalysisResult>>(new Map())

  /*
   * Telling Radarr and Sonarr that a file they own has been replaced.
   *
   * One session for a run of repairs rather than one per file: a library
   * manager's only way to match a path is to hand back everything it has, and
   * forty files would be forty copies of it. It is thrown away once the queue
   * is empty, so a film added to Radarr while the app sits open is still found
   * the next time something is repaired.
   */
  const announcerRef = useRef<MetadataSession>(undefined)
  const announcedRef = useRef<Set<string>>(new Set())
  /** Jobs that wrote an edit on its own, whose file should be read again. */
  const rescanAfterRef = useRef<Set<string>>(new Set())
  const jobsRef = useRef<Job[]>([])

  // The About menu item, which the main process routes here rather than to
  // the native panel — that one can show a version and nothing else.
  useEffect(() => window.videofilefixer.app.onShowAbout(() => setAboutOpen(true)), [])

  /* --- bootstrap ------------------------------------------------------ */

  useEffect(() => {
    void (async () => {
      const [loadedSettings, loadedOverrides, loadedAbout, entries] = await Promise.all([
        window.videofilefixer.settings.get(),
        window.videofilefixer.overrides.get(),
        window.videofilefixer.app.about(),
        loadLibrary().catch((error: unknown) => {
          console.error('Could not open the library database', error)
          return [] as LibraryEntry[]
        })
      ])
      console.info(`Loaded ${entries.length} file${entries.length === 1 ? '' : 's'} from the library`)
      setSettings(loadedSettings)
      setOverrides(loadedOverrides)
      // Held from startup rather than fetched when the panel opens: the
      // version belongs in every diagnostic report too.
      setAbout(loadedAbout)
      // The release notes, once per version. The version is recorded as soon
      // as it has been worked out rather than when the dialog closes: a quit
      // before reading them is still having been shown them, and the same
      // notes opening again every launch would be worse than missing them.
      setWhatsNew(notesSince(readText('lastSeenVersion'), loadedAbout.version))
      writeText('lastSeenVersion', loadedAbout.version)
      /*
       * Backups saved by an older build are dropped on the way in, and taken
       * out of the database so they do not come back.
       *
       * The scan walks past a backup folder and always has. These rows got in
       * before that was true, or by a route that does not walk at all, and
       * once in they stayed: every row with no folder recorded against it is
       * re-scanned by its own path, so the backup was found again each time.
       * On screen it was a film with faults that could not be repaired — the
       * faults had already been repaired out of the copy that replaced it —
       * and a second, third and fourth backup of the same film reading
       * `Film (2)`, `Film (3)` sat beside it saying the same thing.
       */
      const backups = entries.filter((entry) => isInBackupFolder(entry.path)).map((entry) => entry.path)
      const kept = entries.filter((entry) => !isInBackupFolder(entry.path))
      if (backups.length > 0) {
        void writeLibrary([], backups).catch((error: unknown) =>
          console.error('Could not forget the backups in the library', error)
        )
      }

      // Merged rather than replaced: a scan started from the command line may
      // already have streamed fresher entries in while the database opened.
      setLibrary((previous) => {
        const next = new Map(kept.map((entry) => [entry.path, entry]))
        for (const [path, entry] of previous) next.set(path, entry)
        return next
      })
      setLibraryLoaded(true)
      // Capability detection runs test encodes, so it lands after the UI.
      setEnvironment(await window.videofilefixer.environment.get())
    })()
  }, [])

  useEffect(() => {
    // Scanned files stream in one progress event each. They are batched for a
    // moment before reaching the table and IndexedDB: with several probes in
    // flight, re-sorting a large library on every file would be wasted work,
    // and a quarter-second batch still reads as live.
    let pending: LibraryEntry[] = []
    let flushTimer: ReturnType<typeof setTimeout> | undefined

    /** Merge the buffered entries, and delete `remove`, in state and in one IDB transaction. */
    const flush = (remove: string[] = []): void => {
      clearTimeout(flushTimer)
      flushTimer = undefined
      const put = pending
      pending = []
      if (put.length === 0 && remove.length === 0) return
      setLibrary((previous) => {
        const next = new Map(previous)
        for (const path of remove) next.delete(path)
        for (const entry of put) next.set(entry.path, entry)
        return next
      })
      void writeLibrary(put, remove).catch((error: unknown) => console.error('Could not save the scan', error))
    }

    const offProgress = window.videofilefixer.scan.onProgress((event) => {
      if (event.scanId !== scanIdRef.current) return
      if (event.result) {
        pending.push(entryFromResult(event.result))
        flushTimer ??= setTimeout(() => flush(), 250)
      }
      setScanProgress({ processed: event.processed, total: event.total, currentPath: event.currentPath })
    })
    const offComplete = window.videofilefixer.scan.onComplete((event) => {
      if (event.scanId !== scanIdRef.current) return
      // Files a completed scan no longer finds under its folders are dropped.
      // `libraryRef` may not yet hold the latest streamed entries, but those
      // were all found by this scan, so they could never be stale anyway.
      const remove = stalePaths(libraryRef.current.keys(), event.inputPaths, event.foundPaths, event.cancelled)
      flush(remove)
      setSelected((previous) => {
        const next = new Set(previous)
        for (const path of remove) next.delete(path)
        return next
      })
      setScanErrors(event.errors)
      setCleaned(event.cleaned ?? [])
      setScanning(false)
      setScanProgress(undefined)
    })
    /*
     * Watch folders report their own list rather than being polled for it.
     *
     * `sync` is what actually starts or stops the watcher: it reads the
     * setting and acts on it, so this is both the subscription and the switch
     * being thrown for the first time when the window opens.
     */
    const offIntake = window.videofilefixer.intake.onUpdate((items) => setIntake(items))
    void window.videofilefixer.intake
      .sync()
      .catch((error: unknown) => console.warn('Could not start watching folders', error))
    void window.videofilefixer.intake
      .list()
      .then((items) => setIntake(items))
      .catch(() => undefined)

    const offJob = window.videofilefixer.jobs.onUpdate((job) => {
      setJobs((previous) => {
        const index = previous.findIndex((entry) => entry.id === job.id)
        const next = index < 0 ? [...previous, job] : previous.with(index, job)
        jobsRef.current = next
        return next
      })
      void announceRepair(job)
      void rescanAfterEdit(job)
    })
    return () => {
      flush()
      offProgress()
      offComplete()
      offJob()
      offIntake()
    }
  }, [])

  /**
   * Tell the library manager that a repaired file is not where it was.
   *
   * Video File Fixer repairs `Dune (2021).mkv` into `Dune (2021).mp4` and moves the
   * original into the backup folder. Radarr's record still points at the
   * `.mkv`: the film reads as missing, and on its next search Radarr downloads
   * a replacement for a film sitting exactly where it left it. One rescan
   * command fixes that, and it is the same thing "Manual Import" runs.
   *
   * Asked with the *source* path, because that is the one the service still
   * knows. Asked only once per job, because a job reports itself many times
   * and a rescan is a write. Silent when nothing is set up, which is the usual
   * case and not a failure — but a refusal from a service that *is* set up is
   * written into the job's log, since a library quietly left out of date is
   * exactly the thing this exists to prevent.
   */
  const announceRepair = useCallback(async (job: Job): Promise<void> => {
    if (job.state !== 'done') return
    // A partly repaired file was still written, so the library manager's record of it is just as stale.
    if (job.outcome !== 'repaired' && job.outcome !== 'renamed' && job.outcome !== 'partly-repaired') return
    if (announcedRef.current.has(job.id)) return

    const settings = settingsRef.current
    const entry = libraryRef.current.get(job.sourcePath)
    if (!settings || !entry) return

    const kind = looksLikeEpisode(tagsOf(entry.file), entry.file.fileName) ? 'tv' : 'movie'
    if (!anythingAskable(settings, kind)) return

    // Marked before the request, not after: a second update for the same job
    // arrives while this one is still in flight.
    announcedRef.current.add(job.id)

    announcerRef.current ??= metadataSession(
      { fetch: (request: HttpRequest) => window.videofilefixer.metadata.fetch(request) },
      settings
    )

    try {
      const told = await announcerRef.current.tellTheLibrary(kind, job.sourcePath)
      if (told === undefined) return
      setJobs((previous) => {
        const index = previous.findIndex((entry) => entry.id === job.id)
        if (index < 0) return previous
        const existing = previous[index]
        const text = isProblem(told)
          ? `Could not tell the library manager about this: ${told.problem}`
          : `${told.name} told to look at ${told.title} again`
        const next = previous.with(index, {
          ...existing,
          log: [...existing.log, { at: Date.now(), level: isProblem(told) ? 'warn' : 'info', text }]
        })
        jobsRef.current = next
        return next
      })
    } finally {
      // Once nothing is left to repair, the library listing this was answered
      // from is no longer the freshest thing available.
      if (!jobsRef.current.some((entry) => entry.state === 'queued' || entry.state === 'running')) {
        announcerRef.current?.forget()
        announcerRef.current = undefined
      }
    }
  }, [])

  /* --- actions --------------------------------------------------------- */

  /**
   * Start a scan.
   *
   * Asking for a new folder clears the filters first. They belong to the view
   * the user was just looking at, and leaving a status tile or a chip on means
   * the files they asked to see arrive into a list that is hiding them — which
   * reads as the scan having done nothing. Re-scanning what is already in the
   * library is the opposite case: that is a refresh of the current view, so it
   * keeps them.
   */
  const startScan = useCallback(async (paths: string[], keepFilters = false) => {
    if (paths.length === 0) return
    if (!keepFilters) {
      setStatus(undefined)
      setFacets(new Set())
      setQuery('')
    }
    // The id is generated here and recorded synchronously, so events for this
    // scan are never discarded because the await had not resolved yet.
    const scanId = crypto.randomUUID()
    scanIdRef.current = scanId
    setScanning(true)
    setScanErrors([])
    setScanProgress({ processed: 0, total: 0 })
    setTab('library')
    await window.videofilefixer.scan.start(paths, scanId)
  }, [])

  /**
   * Forget every scanned file.
   *
   * The filters go with the rows they were narrowing: leaving a status tile or
   * a chip on an empty library would make the next scan arrive into a list
   * that is already hiding it. Nothing on disk is touched — this empties
   * Video File Fixer's record of what it has looked at, and a fresh scan rebuilds it.
   */
  const clearLibrary = useCallback(async () => {
    setLibrary(new Map())
    setSelected(new Set())
    // The panel is the one piece of this screen that outlives its row on
    // purpose — `openResult` holds a `lastOpen` ref so a refresh does not
    // flicker it shut. Emptying the list is not that case, and without this
    // the panel stayed open against a file the app had just forgotten.
    setOpenPath(undefined)
    setStatus(undefined)
    setFacets(new Set())
    setQuery('')
    setScanErrors([])
    await clearStoredLibrary().catch((error: unknown) =>
      console.error('Could not clear the library', error)
    )
  }, [])

  // Scan anything the app was launched with, and anything opened later from
  // Finder or a second launch.
  useEffect(() => {
    void (async () => {
      const paths = await window.videofilefixer.app.initialPaths()
      if (paths.length > 0) await startScan(paths)
    })()
    return window.videofilefixer.app.onOpenPaths((paths) => void startScan(paths))
  }, [startScan])

  /**
   * Open a picker and scan what comes back.
   *
   * `kind` is here because the native dialog cannot do both at once: a file
   * picker will not let a folder be chosen, and a folder picker will not let a
   * file be chosen. Two ways in is the price of that, and the folder is the
   * one that leads, since a library is the ordinary thing to point this at.
   */
  const choosePaths = useCallback(
    async (kind: 'files' | 'folders') => {
      // The native dialog can only see this machine, so remote mode gets its own
      // browser — picking a local folder while the work runs elsewhere would
      // scan a path that does not exist there. That browser does both, so there
      // is nothing for `kind` to choose between.
      if (settingsRef.current?.remoteEnabled) {
        setBrowsingRemote(true)
        return
      }
      if (kind === 'folders') {
        await startScan(await window.videofilefixer.dialog.pickFolders())
        return
      }

      // Picked by hand, one file at a time, so a file the scan would drop is
      // said out loud rather than dropped. The picker shows every file on
      // purpose — it is the only way to point at something and be told why it
      // is not listed — and this is the telling.
      const picked = await window.videofilefixer.dialog.pickPaths()
      if (picked.length === 0) return
      // No list at all means settings have not arrived yet, and `unsupportedPicks`
      // refuses nothing on an empty list: the scan decides, as it always did.
      const extensions = settingsRef.current?.mediaExtensions ?? []
      const refused = unsupportedPicks(picked, extensions)
      if (refused.length > 0) {
        await window.videofilefixer.dialog.say(
          unsupportedPickMessage(refused, extensions),
          refused.length === 1 ? 'That file was not added' : 'Those files were not added'
        )
      }
      // Whatever was usable still goes in: picking six films and one trailer
      // should add the six.
      const usable = picked.filter((path) => !refused.includes(path))
      if (usable.length > 0) await startScan(usable)
    },
    [startScan]
  )

  const cancelScan = useCallback(async () => {
    if (scanIdRef.current) await window.videofilefixer.scan.cancel(scanIdRef.current)
    setScanning(false)
    setScanProgress(undefined)
  }, [])

  /** Set, or with `null` clear, the override on one file or folder. */
  const setMode = useCallback(async (path: string, mode: RepairMode | null) => {
    setOverrides(await window.videofilefixer.overrides.set(path, mode))
  }, [])

  /**
   * Re-probe what will run the work, once the setting has settled.
   *
   * A refresh is an ssh round trip to the remote host and a set of test
   * encodes locally. A toggle is one deliberate change and can have it at
   * once; a text field produces one change per keystroke, and probing a
   * half-typed hostname only produces a slow failure, so those wait until the
   * typing stops.
   */
  const refreshTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const refreshEnvironment = useCallback((delay: number) => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current)
    refreshTimer.current = setTimeout(() => {
      void (async () => setEnvironment(await window.videofilefixer.environment.refresh()))()
    }, delay)
  }, [])

  /** Settings are saved as they are typed; see `@shared/settings-writes`. */
  const settingWrites = useRef(newLedger())

  const updateSettings = useCallback(
    async (patch: Partial<AppSettings>) => {
      // On screen first, then to the store.
      //
      // Every field in Settings is controlled by this state, so its value has
      // to change in the same tick as the keystroke that caused it. Waiting
      // for the write to come back left the value a round trip behind what had
      // just been typed, and React puts the value it holds back onto the
      // element — which in a text box moves the caret to the end. Typing into
      // the middle of a URL or a path jumped to the end on every character.
      const write = noteWrite(settingWrites.current, patch)
      setSettings((previous) => (previous ? { ...previous, ...patch } : previous))

      // Verdicts are recomputed from the stored probes against the new settings
      // (see `results`), so nothing needs re-scanning.
      let stored: AppSettings
      try {
        stored = await window.videofilefixer.settings.update(patch)
      } catch (error) {
        // The screen is showing something that was never saved. Put back what
        // the store actually holds — unless a later keystroke is already on
        // its way, which will answer for itself.
        if (isLatest(settingWrites.current, write)) {
          const saved = await window.videofilefixer.settings.get().catch(() => undefined)
          if (saved) setSettings(saved)
        }
        throw error
      }
      setSettings((previous) =>
        previous ? reconcile(settingWrites.current, previous, stored, write) : stored
      )
      // Anything that changes *which* ffmpeg runs, or where, means the
      // environment on screen is about to be wrong.
      const typedKeys = [
        'ffmpegPath',
        'ffprobePath',
        'remoteHost',
        'remotePort',
        'remoteFfmpegPath',
        'remoteFfprobePath'
      ] as const
      if ('remoteEnabled' in patch) refreshEnvironment(0)
      else if (typedKeys.some((key) => key in patch)) refreshEnvironment(600)
    },
    [refreshEnvironment]
  )

  /**
   * Re-analyse a single row in place.
   *
   * An in-place repair that changes container renames the file, so when the
   * original path is gone we follow the finished job to the new one and the row
   * tracks the repaired file rather than disappearing.
   */
  /** Where a finished repair of `path` actually wrote its file, if it finished. */
  const finishedOutputFor = useCallback((path: string): string | undefined => {
    const job = jobsByPathRef.current.get(path)
    return job?.state === 'done' ? job.outputPath : undefined
  }, [])

  const refreshFile = useCallback(
    async (path: string) => {
      setRefreshing((previous) => new Set(previous).add(path))
      try {
        let targetPath = path
        let response = await window.videofilefixer.scan.rescanFile(path)

        if (response.missing) {
          const moved = finishedOutputFor(path)
          if (moved && moved !== path) {
            targetPath = moved
            response = await window.videofilefixer.scan.rescanFile(moved)
          }
        }

        if (response.result) {
          // A re-probe takes a moment, and nothing stops the list being
          // cleared meanwhile: Clear list is live during a refresh, which does
          // not set `scanning`. Writing the row back then would undo the clear
          // in the table and in IndexedDB, so a file the library no longer
          // holds is dropped rather than re-added.
          if (!libraryRef.current.has(path)) return
          const scanRoot = libraryRef.current.get(path)?.scanRoot
          const entries = [entryFromResult(response.result, scanRoot)]
          const remove = targetPath !== path ? [path] : []

          // A repair set to write beside the original, or into an output
          // folder, leaves the source exactly as it was: re-scanning it finds
          // the same faults, and the row rightly keeps saying so. The repaired
          // file is a different file, and nothing had ever put it in the
          // library — so the fix the user just ran was nowhere on screen, and
          // the row's "done" badge sat next to a status that had not budged.
          const output = finishedOutputFor(path)
          if (output && output !== targetPath) {
            const made = await window.videofilefixer.scan.rescanFile(output)
            if (made.result) entries.push(entryFromResult(made.result, scanRoot))
          }

          setLibrary((previous) => {
            const next = new Map(previous)
            for (const gone of remove) next.delete(gone)
            for (const added of entries) next.set(added.path, added)
            return next
          })
          void writeLibrary(entries, remove).catch((error: unknown) => console.error('Could not save the scan', error))
          if (targetPath !== path) {
            setSelected((previous) => {
              if (!previous.has(path)) return previous
              const next = new Set(previous)
              next.delete(path)
              next.add(targetPath)
              return next
            })
          }
          setScanErrors((previous) => previous.filter((entry) => entry.path !== path))
          return
        }

        if (response.missing) {
          setLibrary((previous) => {
            const next = new Map(previous)
            next.delete(path)
            return next
          })
          void writeLibrary([], [path]).catch((error: unknown) => console.error('Could not save the scan', error))
          setSelected((previous) => {
            const next = new Set(previous)
            next.delete(path)
            return next
          })
          return
        }

        if (response.error) {
          const message = response.error
          setScanErrors((previous) => [...previous.filter((entry) => entry.path !== path), { path, message }])
        }
      } finally {
        setRefreshing((previous) => {
          const next = new Set(previous)
          next.delete(path)
          return next
        })
      }
    },
    // `finishedOutputFor` reads a ref and never changes, so this stays the one
    // handler every row keeps hold of for the life of the app.
    [finishedOutputFor]
  )

  /**
   * Re-analyse just the chosen files, a few at a time. Goes through the same
   * per-row refresh rather than a scan, which would reset each file's scan root
   * to its own folder and lose the folder it was originally found under.
   */
  const refreshSelected = useCallback(
    async (paths: string[]) => {
      let cursor = 0
      const worker = async (): Promise<void> => {
        while (cursor < paths.length) await refreshFile(paths[cursor++])
      }
      await Promise.all(Array.from({ length: Math.min(4, paths.length) }, worker))
    },
    [refreshFile]
  )

  /** Re-scan every folder in the library. */
  const refreshAll = useCallback(async () => {
    await startScan(refreshRoots(libraryRef.current.values()), true)
  }, [startScan])

  /*
   * A ticked row that is no longer in the list is a ghost.
   *
   * Dismiss and Clear finished both take rows away, and a selection that
   * still counts them reports a number nobody can see and acts on nothing.
   * Pruned here rather than in each of the handlers, so a row that vanishes
   * for a reason nobody thought of is handled too.
   */
  useEffect(() => {
    setSelectedArrivals((previous) => {
      if (previous.size === 0) return previous
      const present = new Set(intake.map((item) => item.id))
      const next = new Set([...previous].filter((id) => present.has(id)))
      return next.size === previous.size ? previous : next
    })
  }, [intake])

  /**
   * Open the metadata screen against a file that has arrived.
   *
   * The screen is built from a reading of the file, so the file is read first
   * — the same probe the library rows are made of. It is read and nothing
   * more: an arrival belongs to whatever put it there, and the details set
   * here are kept against the item rather than written into it.
   */
  const identifyArrival = useCallback(
    async (id: string) => {
      const item = intake.find((one) => one.id === id)
      if (!item) return
      setIdentifyingArrival(id)
      try {
        const response = await window.videofilefixer.scan.rescanFile(item.sourcePath)
        if (!response.result) {
          await window.videofilefixer.dialog.say(
            `${item.fileName} could not be read. It may still be arriving, or it may not be a video file.`
          )
          return
        }
        setArrivalEdit({ id, result: response.result })
      } catch (error) {
        await window.videofilefixer.dialog.say(
          `Could not read ${item.fileName}: ${error instanceof Error ? error.message : String(error)}`
        )
      } finally {
        setIdentifyingArrival(undefined)
      }
    },
    [intake]
  )

  /**
   * Queue repairs. The stored probe goes along with each path; the main process
   * re-probes any file that has changed on disk since it was scanned.
   *
   * `mode` forces one mode on the whole batch. Left out, each file uses its own
   * mode — its override, its folder's, or the global default — which is what
   * the per-folder settings are for.
   *
   * A batch that would re-encode video asks first, saying how many files are
   * re-encoded and how many only remuxed: a re-encode takes hours across a
   * library and is not undone by a click.
   */
  const repair = useCallback(
    async (paths: string[], mode?: RepairMode) => {
      const requests = paths.flatMap((path) => {
        const entry = libraryRef.current.get(path)
        return entry ? [{ file: entry.file, scanRoot: entry.scanRoot }] : []
      })
      if (requests.length === 0) return
      // Say what each file will actually get: Force transcode only re-encodes
      // the files that need it, and the rest are remuxed as usual.
      const analysed = requests.flatMap((request) => {
        const result = resultsByPathRef.current.get(request.file.path)
        return result ? [result] : []
      })
      const summary = summarizeRepair(
        analysed,
        overridesRef.current,
        settingsRef.current?.defaultMode ?? 'safe-remux',
        mode
      )
      const settings = settingsRef.current
      const mayRename =
        (settings?.movieTemplate.trim() ?? '') !== '' || (settings?.episodeTemplate.trim() ?? '') !== ''
      // Anything that re-encodes asks first — one file included, which used to
      // start hours of work from a single click — and the question it asks is
      // where the result goes, not only whether to go ahead.
      // A destination set on a file applies to repairs of that file. Only for
      // one at a time: a selection of twenty with four different destinations
      // is one job queue that cannot honour all of them, and quietly picking
      // one would be worse than ignoring them all.
      const output = requests.length === 1 ? outputOverridesRef.current[requests[0].file.path] : undefined

      if (summary.reencode > 0) {
        setConfirming({ requests, summary, mode, mayRename, output })
        return
      }
      await startRepair(requests, mode, output)
    },
    []
  )

  /**
   * Take what the queue just read back into the table.
   *
   * A file is probed again as it is queued, so by the time a batch is in the
   * list the library holds a staler picture of every file in it than the queue
   * does. Rows that have moved on — repaired in an earlier run, edited by
   * something else — are corrected here, which is what stops a file already
   * put right from being offered for the same repair for ever.
   *
   * One write for the batch, not one per file.
   */
  const absorbProbes = useCallback((queued: Job[]): void => {
    const fresh = probesWorthKeeping(queued, (path) => libraryRef.current.has(path))
    if (fresh.length === 0) return

    const now = Date.now()
    const entries: LibraryEntry[] = []
    for (const { path, file } of fresh) {
      const known = libraryRef.current.get(path)
      if (!known) continue
      entries.push({ ...known, file, scannedAt: now })
    }
    if (entries.length === 0) return

    setLibrary((previous) => {
      const next = new Map(previous)
      for (const entry of entries) next.set(entry.path, entry)
      return next
    })
    void writeLibrary(entries, []).catch((error: unknown) =>
      console.error('Could not save what the queue probed', error)
    )
  }, [])

  /**
   * Queue a repair that has been asked about, or needed no asking.
   *
   * `output` is this run's destination when it is not the standing one; it is
   * handed straight to the bridge, which puts it in the settings those jobs
   * are queued with and nowhere else.
   */
  const startRepair = useCallback(
    async (requests: RepairRequest[], mode?: RepairMode, output?: OutputOverride) => {
      // Switched before the files are queued, not after. Each one is re-probed
      // on its way in, so a large batch takes a while to arrive — and it is
      // worth watching, because each repair starts as its own file lands
      // rather than waiting for the last one. The first rows are already
      // running, with Cancel all in reach, while the rest are still arriving.
      setTab('jobs')
      absorbProbes(await window.videofilefixer.jobs.enqueue(requests, mode, output))
    },
    [absorbProbes]
  )

  /**
   * Write metadata somebody set by hand.
   *
   * Queued as a safe remux rather than in the file's own mode: this was asked
   * for outright, and a file sitting in Report only is not a reason to drop an
   * instruction on the floor. The dialog has already shown what it will do.
   */
  /**
   * Queue what somebody typed on the metadata screen.
   *
   * `onlyThis` writes that edit and nothing else — for a language tag or a
   * flag, a few bytes written where the file lies rather than a copy of the
   * film. The row is then read again on its own, because the edit is often
   * the fact the rest of the rules are decided from: a video track that now
   * says it is Japanese may want a different audio track playing, and first.
   */
  const applyMetadata = useCallback(async (path: string, edits: MetadataEdit, onlyThis = false) => {
    const entry = libraryRef.current.get(path)
    if (!entry) {
      /*
       * The row went away between the dialog opening and Save being
       * pressed — rescanned, removed, the share unmounted.
       *
       * The dialog has already handed its edit over by this point and has
       * stopped owning any picture staged for it, on the understanding that
       * a repair now does. This is the one path where no repair ever will,
       * so without this the hidden file stays beside the film with nothing
       * left that knows it is there.
       */
      if (edits.artworkPath) window.videofilefixer.metadata.dropArtwork(edits.artworkPath)
      return
    }
    /*
     * An edit saved on its own does not move you to the queue.
     *
     * A repair is worth watching: it runs for minutes and there is a Cancel
     * all within reach. Writing a language tag is two bytes and a fraction of
     * a second, and being thrown to a different tab for it — where the job has
     * usually finished before the tab has finished rendering — reads as the
     * app having gone somewhere rather than having done something. The row
     * you were looking at carries the job's own badge and re-reads itself when
     * it is done, which is where the answer belongs.
     */
    if (!onlyThis) setTab('jobs')
    let queued: Job[] = []
    try {
      queued = await window.videofilefixer.jobs.enqueue(
        [{ file: entry.file, scanRoot: entry.scanRoot, edits, editsOnly: onlyThis }],
        'safe-remux'
      )
      absorbProbes(queued)
      if (onlyThis) for (const job of queued) rescanAfterRef.current.add(job.id)
    } finally {
      /*
       * The same guard the run over a selection has, for the same reason.
       *
       * The queue is what takes ownership of a staged picture, and
       * `enqueue` can come back short — a file moved, unmounted or locked
       * since the dialog opened is reported as refused and queued for
       * nothing. The vanished-row path above is covered; this one was not,
       * and it used to leave a hidden file beside the film. It is worse
       * than litter now: a picture waiting there makes the run over a
       * selection report that file `spoken-for` for the rest of the
       * session, so nobody can give it a picture at all without
       * restarting, and nothing on screen says why.
       */
      if (edits.artworkPath && !queued.some((job) => job.sourcePath === path)) {
        window.videofilefixer.metadata.dropArtwork(edits.artworkPath)
      }
    }
  }, [absorbProbes])

  /**
   * Read a file again once its own edit has been written.
   *
   * The point of saving an edit on its own is that what the file needs is a
   * different question afterwards, so the answer on screen has to be the one
   * from after. Done per job rather than for every repair: an ordinary repair
   * has already decided everything it was going to.
   */
  const rescanAfterEdit = useCallback(
    async (job: Job): Promise<void> => {
      if (!rescanAfterRef.current.has(job.id)) return
      if (job.state === 'queued' || job.state === 'running') return
      // Dropped first: a job reports itself more than once after it finishes.
      rescanAfterRef.current.delete(job.id)
      if (job.state !== 'done') return
      await refreshFile(job.sourcePath)
    },
    [refreshFile]
  )

  /**
   * The same thing for a whole selection, queued in one go.
   *
   * `onlyThis` has the same meaning it has for one file and matters more here:
   * a video language set across four hundred films is four hundred two-byte
   * header writes, where folding each one into a full repair would be four
   * hundred remuxes of a library.
   */
  const applyMetadataMany = useCallback(
    async (edits: { path: string; edit: MetadataEdit }[], onlyThis = false) => {
      const items = edits.flatMap(({ path, edit }) => {
        const entry = libraryRef.current.get(path)
        return entry ? [{ file: entry.file, scanRoot: entry.scanRoot, edits: edit, editsOnly: onlyThis }] : []
      })
      if (items.length === 0) return
      // A batch is worth watching however cheap each one is: there are
      // hundreds of them, and Cancel all is on that tab.
      setTab('jobs')
      const queued = await window.videofilefixer.jobs.enqueue(items, 'safe-remux')
      absorbProbes(queued)
      if (onlyThis) for (const job of queued) rescanAfterRef.current.add(job.id)
    },
    [absorbProbes]
  )

  /**
   * Give every selected file that has none a picture.
   *
   * Two halves, deliberately. The first resolves: one pass over the
   * selection, one finder for the lot of it, a picture written out beside
   * each film it found one for, and a row saying what happened to every
   * file. The second queues: one artwork-only repair per file that was
   * given a picture, which is what actually puts the bytes in — through the
   * same writer, with the same instant backup, that one file gets from the
   * metadata screen.
   *
   * Only the files that were given a picture are queued. A file the ladder
   * had no answer for, and a file that already carries one, are left
   * exactly as they were rather than queued for a repair whose whole
   * content would be a row saying it did nothing.
   *
   * Nothing is written during the first half that nobody owns afterwards.
   * A picture staged for a file whose row went away, and one staged for a
   * file the queue never reached because somebody pressed Cancel all, are
   * both dropped at the end — the queue is what takes ownership, and what
   * it did not take has to go.
   */
  const giveArtwork = useCallback(
    async (paths: string[]) => {
      const files = paths.flatMap((path) => {
        const entry = libraryRef.current.get(path)
        return entry ? [entry.file] : []
      })
      if (files.length === 0) return
      const id = newId()
      setArtworkReport(undefined)
      setArtworkProblem(undefined)
      setArtworkRun({ id, seen: 0, total: files.length })

      let report: ArtworkRunReport | undefined
      try {
        report = await window.videofilefixer.metadata.giveArtwork(files, id)
      } finally {
        setArtworkRun(undefined)
      }
      setArtworkReport(report)

      const given = artworkRunQueued(report)
      const items = given.flatMap((row) => {
        const entry = libraryRef.current.get(row.path)
        return entry
          ? [
              {
                file: entry.file,
                scanRoot: entry.scanRoot,
                edits: { setArtwork: true, artworkPath: row.artworkPath },
                editsOnly: true
              }
            ]
          : []
      })

      let queued: Job[] = []
      try {
        if (items.length > 0) {
          setTab('jobs')
          queued = await window.videofilefixer.jobs.enqueue(items, 'safe-remux')
          absorbProbes(queued)
          // The edit is a picture and nothing else, so the row's own verdict
          // is unchanged by it — but the picture is, and the row shows it.
          for (const job of queued) rescanAfterRef.current.add(job.id)
        }
      } finally {
        const owned = new Set(queued.map((job) => job.sourcePath))
        for (const row of given) {
          if (!owned.has(row.path) && row.artworkPath) window.videofilefixer.metadata.dropArtwork(row.artworkPath)
        }
      }
    },
    [absorbProbes]
  )

  /** How far the run has got, while it is going. */
  useEffect(
    () =>
      window.videofilefixer.metadata.onArtworkProgress(({ runId, seen, total }) => {
        setArtworkRun((now) => (now && now.id === runId ? { ...now, seen, total } : now))
      }),
    []
  )

  /* --- drag and drop ---------------------------------------------------- */

  /**
   * Paths dropped on the window.
   *
   * The drop itself is handled natively — the page never sees a `drop` event
   * carrying files — so the paths arrive through the same channel as the ones
   * given on the command line.
   */
  const onDroppedPaths = useCallback(
    async (paths: string[]) => {
      setDragging(false)
      // A dropped file is a path on this machine; in remote mode that path
      // means nothing on the far end, and scanning it would fail file by file.
      if (settingsRef.current?.remoteEnabled) {
        setScanErrors(
          paths.slice(0, 5).map((path) => ({
            path,
            message:
              'Dropped files are on this machine. Remote mode scans the remote host — use Add folder… to browse it.'
          }))
        )
        return
      }
      await startScan(paths)
    },
    [startScan]
  )

  // The highlight under a dragged file, and the drop itself.
  useEffect(() => window.videofilefixer.app.onDragState(setDragging), [])
  useEffect(() => window.videofilefixer.app.onDroppedPaths((paths) => void onDroppedPaths(paths)), [onDroppedPaths])

  /* --- derived ---------------------------------------------------------- */

  const jobsByPath = useMemo(() => {
    const map = new Map<string, Job>()
    // Later jobs for the same file supersede earlier ones.
    for (const job of jobs) map.set(job.sourcePath, job)
    return map
  }, [jobs])

  useEffect(() => {
    jobsByPathRef.current = jobsByPath
  }, [jobsByPath])

  // Sorted by path so the table is stable across scans and restarts.
  const results = useMemo(() => {
    if (!settings) return []
    return [...library.values()]
      .sort((a, b) => compareNames(a.path, b.path))
      .map((entry) => analyzeEntry(entry, settings, environment?.capabilities))
  }, [library, settings, environment?.capabilities])

  const counts = useMemo(() => countStatuses(results), [results])

  /** Arrivals still moving, which is what the tab badge counts. */
  const intakeBusy = useMemo(
    () =>
      intake.filter(
        (item) => !isDismissed(item) && (ACTIVE_STAGES as readonly string[]).includes(item.stage)
      ).length,
    [intake]
  )

  const dismissedArrivals = useMemo(() => intake.filter(isDismissed).length, [intake])

  /** The arrivals list as it is shown: filtered, then in whatever order. */
  const visibleArrivals = useMemo(
    () => sortArrivals(showDismissed ? intake : intake.filter((item) => !isDismissed(item)), arrivalSort),
    [intake, showDismissed, arrivalSort]
  )

  /**
   * Whether anything at all is set up that could say what an arrival is.
   *
   * Either library manager knows the files it fetched, and themoviedb.org
   * knows everything else; with none of the three there is nothing to ask,
   * and the button says so rather than failing once per file.
   */
  const canLookUpArrivals = useMemo(() => {
    if (!settings) return false
    return anythingAskable(settings, 'movie') || anythingAskable(settings, 'tv')
  }, [settings])

  // The folders the library was built from, for the folder-level suggestion.
  const libraryRoots = useMemo(() => refreshRoots(library.values()), [library])

  const resultsByPath = useMemo(() => {
    const map = new Map<string, AnalysisResult>()
    for (const entry of results) map.set(entry.file.path, entry)
    return map
  }, [results])

  useEffect(() => {
    resultsByPathRef.current = resultsByPath
  }, [resultsByPath])

  /*
   * The row the panel is showing.
   *
   * Read from the map rather than held in state, so a re-scan of that file
   * updates the panel instead of leaving it showing what the file used to be.
   *
   * It is also *sticky*: while a path is open, a render where the map has no
   * entry for it keeps showing the last one. A re-scan rebuilds the map, and
   * for the render where the entry is briefly absent the panel would otherwise
   * unmount — taking with it any dialog open inside it, and everything typed
   * into it. Losing a half-finished edit to a background refresh is not a
   * trade worth making for a panel that empties a few milliseconds sooner.
   */
  const lastOpen = useRef<AnalysisResult>(undefined)
  const openResult = useMemo(() => {
    // No files at all is the one case the `lastOpen` ref below must not
    // survive: a filter that hides the open row still has a real file behind
    // it to show, an empty library does not. Keyed on the library rather than
    // on the filtered results for exactly that reason.
    if (!openPath || library.size === 0) {
      lastOpen.current = undefined
      return undefined
    }
    const found = resultsByPath.get(openPath)
    if (found) lastOpen.current = found
    else if (lastOpen.current?.file.path !== openPath) lastOpen.current = undefined
    return found ?? lastOpen.current
  }, [openPath, resultsByPath, library])

  /*
   * The picture the open file carries.
   *
   * Owned here rather than in `FileDetail`, which stays presentation, and
   * read only while a row is open: one `covr` out of one header, never a
   * column of them out of the list. Keyed on the size as well as the path so
   * that a repair which rewrites the file — and may have just given it a
   * poster — is shown rather than leaving the old picture on screen.
   */
  const [openArtwork, setOpenArtwork] = useState<Artwork>()
  const openSize = openResult?.file.sizeBytes
  useEffect(() => {
    setOpenArtwork(undefined)
    if (!openPath) return
    let live = true
    void (async () => {
      // A picture is never worth an error in a pane somebody opened to read
      // the track list.
      const found = await window.videofilefixer.metadata.artwork(openPath).catch(() => undefined)
      if (live) setOpenArtwork(found)
    })()
    return () => {
      live = false
    }
  }, [openPath, openSize])

  // The search narrows first, so the chips count what the search left.
  const searched = useMemo(
    () => (query.trim() ? results.filter((entry) => matchesSearch(entry.file.path, query)) : results),
    [results, query]
  )
  // Then the status tile, then "Hide passed". Picking the Passed tile is an
  // explicit ask to see passed files, so it overrides the toggle.
  const hidingPassed = hidePassed && status !== 'passed'
  const narrowed = useMemo(() => {
    let rows = searched
    if (status) rows = rows.filter((entry) => matchesStatus(entry, status))
    if (hidingPassed) rows = rows.filter((entry) => fileStatus(entry) !== 'passed')
    return rows
  }, [searched, status, hidingPassed])
  // Then the codec pickers, then the work chips, whose counts reflect the codecs.
  const codecCounts = useMemo(() => countCodecs(narrowed, codecs), [narrowed, codecs])
  const codecFiltered = useMemo(() => filterByCodec(narrowed, codecs), [narrowed, codecs])
  const facetCounts = useMemo(() => countFacets(codecFiltered), [codecFiltered])
  // Sorted last, so the filters above decide *which* rows and this decides
  // only their order.
  const visibleResults = useMemo(
    () => sortResults(filterResults(codecFiltered, facets), sort),
    [codecFiltered, facets, sort]
  )

  // A selected file that is re-scanned or repaired into something the filters
  // hide leaves the selection. Changing the filters themselves does not.
  const previousLibraryRef = useRef(library)
  useEffect(() => {
    const before = previousLibraryRef.current
    previousLibraryRef.current = library
    if (before === library) return
    const visible = new Set(visibleResults.map((entry) => entry.file.path))
    setSelected((previous) => pruneSelection(previous, before, library, visible))
  }, [library, visibleResults])

  if (!settings || !libraryLoaded) {
    return (
      <div className="app">
        <div className="titlebar" data-tauri-drag-region>
          Video File Fixer
        </div>
        <div className="content">
          <div className="empty">Loading…</div>
        </div>
      </div>
    )
  }

  // What a bulk action gets: the ticks that are on screen, in the order they
  // are on screen. See `actionableSelection` for why the hidden ones are
  // counted rather than acted on.
  const { paths: selectedPaths, hidden: hiddenSelected } = actionableSelection(
    selected,
    visibleResults.map((entry) => entry.file.path),
    (path) => library.has(path)
  )
  const chipFiltersActive = facets.size > 0 || codecFilterActive(codecs)

  return (
    <div
      className="app"

    >
      {/*
        `data-tauri-drag-region` is what makes the window draggable, and it has
        to be the attribute rather than CSS. The window hides macOS's own title
        bar — `titleBarStyle: Overlay`, so the traffic lights float over this
        strip — which leaves this div as the only thing there is to drag by.
        The stylesheet used to say `-webkit-app-region: drag`, which is
        Electron's mechanism and a leftover from the port: WKWebView does not
        implement it, so on macOS the window simply could not be moved.

        The attribute alone is still not enough. Tauri answers a press here by
        invoking `plugin:window|start_dragging`, and that command has to be
        granted in `src-tauri/capabilities/default.json`. The default window
        permissions grant the double-click zoom and not the drag, which is why
        the strip zoomed the window and would not move it.

        Tauri decides from the event's own target, so the About button inside
        this div stays a button without needing to opt out.
      */}
      <div className="titlebar" data-tauri-drag-region>
        Video File Fixer
        <button
          className="ghost titlebar-about"
          onClick={() => setAboutOpen(true)}
          title="Version details"
          aria-label="About Video File Fixer"
        >
          About
        </button>
      </div>

      <div className="toolbar">
        <div className="tabs">
          <button aria-selected={tab === 'library'} onClick={() => setTab('library')}>
            Library
          </button>
          <button aria-selected={tab === 'jobs'} onClick={() => setTab('jobs')}>
            Queue{jobs.filter((job) => job.state === 'running' || job.state === 'queued').length > 0 ? ` (${jobs.filter((job) => job.state === 'running' || job.state === 'queued').length})` : ''}
          </button>
          <button aria-selected={tab === 'intake'} onClick={() => setTab('intake')}>
            Arrivals{intakeBusy > 0 ? ` (${intakeBusy})` : ''}
          </button>
          <button aria-selected={tab === 'settings'} onClick={() => setTab('settings')}>
            Settings
          </button>
        </div>

        {environment?.remote ? (
          <span
            className={`badge ${environment.ready ? 'info' : 'fail'}`}
            title={
              environment.ready
                ? `Scans and repairs run on ${environment.remote.host}${environment.remote.platform ? ` (${environment.remote.platform})` : ''}`
                : (environment.problem ?? 'The remote host is not usable')
            }
          >
            {environment.remote.host}
          </span>
        ) : null}

        <span className="spacer" />

        {tab === 'library' ? (
          <>
            {results.length > 0 ? (
              <>
                <span
                  className="muted nowrap selection-count"
                  title={
                    hiddenSelected > 0
                      ? `${selectedPaths.length} ticked in the list below, which is what Bulk acts on. ` +
                        `${hiddenSelected} more ${hiddenSelected === 1 ? 'is' : 'are'} still ticked but hidden by the ` +
                        'search, the tiles or the filters — widen the list to reach them, or Clear selection to drop them.'
                      : 'What Bulk acts on'
                  }
                >
                  {selectedPaths.length} selected
                  {hiddenSelected > 0 ? <span className="muted"> · {hiddenSelected} hidden</span> : null}
                </span>
                <button
                  onClick={() => {
                    setSelected(new Set())
                    setSelectAnchor(undefined)
                  }}
                  disabled={selected.size === 0}
                  title="Unselect every file, including any a filter is hiding"
                >
                  Clear selection
                </button>
                <MenuButton
                  label="Bulk"
                  title="Actions for the selected files"
                  disabledTitle="Select files to act on them"
                  disabled={selectedPaths.length === 0}
                  items={[
                    {
                      key: 'rescan',
                      label: refreshing.size > 0 ? 'Rescanning…' : 'Rescan',
                      hint: 'Re-scan only the selected files',
                      disabled: scanning || refreshing.size > 0,
                      onSelect: () => void refreshSelected(selectedPaths)
                    },
                    {
                      key: 'repair',
                      label: 'Repair',
                      hint: "Each file in its own mode — its override, its folder's, or the default",
                      onSelect: () => void repair(selectedPaths)
                    },
                    {
                      key: 'remux',
                      label: 'Force lossless remux',
                      hint: 'Only the lossless fixes; files that need a re-encode are skipped',
                      onSelect: () => void repair(selectedPaths, 'safe-remux')
                    },
                    {
                      key: 'transcode',
                      label: 'Force transcode',
                      hint: 'Fix everything, re-encoding video only where a remux cannot',
                      onSelect: () => void repair(selectedPaths, 'force-transcode')
                    },
                    {
                      key: 'tracks',
                      label: 'Edit tracks…',
                      hint: 'Set one thing — the video track\u2019s language — across every selected file, after seeing which of them it changes',
                      onSelect: () => setEditingTracks(selectedPaths)
                    },
                    {
                      key: 'artwork',
                      label: artworkRun ? 'Finding artwork\u2026' : 'Give artwork',
                      // What it will not do, as well as what it will.
                      //
                      // The three named here are the three the run refuses,
                      // exactly — not "any file that would need copying",
                      // which was the first attempt at this sentence and
                      // was false twice over: it covered a file the writer
                      // finds no room in, which is not skipped but queued
                      // and reported, and it covered a file whose name the
                      // naming pattern changes, which is not copied either
                      // because a rename is not a copy.
                      //
                      // And the rename itself, which is the last sentence
                      // and is here for a reason that is about speed rather
                      // than novelty. Every repair renames — that is what
                      // the trailing clause says, so this does not read as
                      // a power this button alone has. What changed is that
                      // the rename used to be gated behind a full remux,
                      // slow enough that somebody watching the Jobs tab had
                      // time to press Stop. It is instant now, so a press
                      // over nineteen hundred files renames all of them
                      // before anybody can react, and this hint is the last
                      // place they find that out beforehand.
                      hint: 'Find a picture for every selected file that has none \u2014 from wherever Settings \u2192 Metadata says to look \u2014 and write it into the header without copying the film. A file this cannot be done for \u2014 on another machine, not an MP4, or repairs set to be written somewhere else \u2014 is skipped rather than copied, and the run says which and why. Every file it does not skip is also renamed to your naming pattern, where that changes the name, as any repair does',
                      // Gated on the one setting that decides whether this
                      // app looks for pictures at all, and on nothing else.
                      // In particular not on a themoviedb.org key: which
                      // sources are asked, and in what order, is the list
                      // under Settings \u2192 Metadata, and two of the three
                      // need nothing set up.
                      disabled: !settings || !settings.artwork || artworkRun !== undefined,
                      disabledHint: artworkRun
                        ? 'One run at a time \u2014 stop the one going before starting another'
                        : 'Switch \u201CGive files artwork\u201D on under Settings \u2192 Metadata first',
                      onSelect: () =>
                        void giveArtwork(selectedPaths).catch((error: unknown) => {
                          // The one failure mode that is not one file's: no
                          // FFmpeg, no host, settings that will not read. It
                          // belongs in the banner the run reports through,
                          // not in an unhandled rejection nobody sees.
                          setArtworkRun(undefined)
                          setArtworkProblem(error instanceof Error ? error.message : String(error))
                        })
                    },
                    {
                      key: 'metadata',
                      label: 'Metadata lookup',
                      hint: 'Look the files up in the order set under Settings → Metadata, and review the answers before writing',
                      disabled: !settings || (!anythingAskable(settings, 'movie') && !anythingAskable(settings, 'tv')),
                      // Disabled and silent was the one thing this must not
                      // be: it is disabled before the settings arrive too.
                      disabledHint: settings
                        ? `Nothing is set up to work out which film or episode a file is. ${howToSetUpNaming(settings, 'either')}`
                        : 'Still reading your settings',
                      onSelect: () => setLookingUp(selectedPaths)
                    }
                  ]}
                />
              </>
            ) : null}
            {scanning ? (
              <button onClick={() => void cancelScan()}>Cancel scan</button>
            ) : (
              <>
                <button
                  onClick={() => void refreshAll()}
                  disabled={library.size === 0}
                  title="Re-scan every folder in the library"
                >
                  Refresh all
                </button>
                <button
                  onClick={() => {
                    // Awaited. The question is asked by a native dialog and
                    // answered later; treating it as a value that is already
                    // there cleared the list the moment the button was
                    // pressed, and threw the answer away.
                    void (async () => {
                      const ok = await window.videofilefixer.dialog.confirm(
                        `Remove all ${library.size} file${library.size === 1 ? '' : 's'} from the list?\n\n` +
                          'This clears only what Video File Fixer has scanned. Your media files are not touched.',
                        'Clear the list?'
                      )
                      if (ok) await clearLibrary()
                    })()
                  }}
                  disabled={library.size === 0}
                  title="Forget every scanned file. Your media files are not touched."
                >
                  Clear list
                </button>
                <button
                  onClick={() => void choosePaths('files')}
                  title="Choose one or more media files."
                >
                  Add files…
                </button>
                <button
                  className="primary"
                  onClick={() => void choosePaths('folders')}
                  title="Choose a folder. Everything beneath it is scanned."
                >
                  Add folder…
                </button>
              </>
            )}
          </>
        ) : null}
      </div>

      {/*
        Every tab that is a list scrolls its list and nothing else, so the
        buttons that act on the list — Clear selection, Bulk, Check now,
        Clear finished — are always where they were. The library keeps its
        tiles, search box and filter chips up there too. Settings is a page and
        still scrolls as one.
      */}
      <div
        className={`content${tab === 'library' || tab === 'jobs' || tab === 'intake' ? ' split' : ''}`}
      >
        {environment && !environment.ready ? (
          <div className="banner error">
            <strong>FFmpeg not available.</strong> {environment.problem}
          </div>
        ) : null}

        {tab === 'library' ? (
          <div className="library">
            <div className="library-head">
              {scanning ? (
                <div className="banner">
                  <strong>
                    Scanning… {scanProgress?.processed ?? 0}
                    {scanProgress?.total ? ` of ${scanProgress.total}` : ''}
                  </strong>
                  {scanProgress?.currentPath ? <div className="muted mono">{scanProgress.currentPath}</div> : null}
                </div>
              ) : null}

              {artworkRun ? (
                <div className="banner">
                  <strong>
                    Finding artwork… {artworkRun.seen} of {artworkRun.total}
                  </strong>{' '}
                  <span className="muted">
                    Each file is finished before the next is started, so stopping never leaves one half done.
                  </span>
                  <button
                    className="ghost"
                    style={{ marginLeft: 8 }}
                    onClick={() => window.videofilefixer.metadata.stopArtworkRun(artworkRun.id)}
                  >
                    Stop
                  </button>
                </div>
              ) : null}

              {artworkProblem ? (
                <div className="banner error">
                  <strong>Artwork could not be looked for.</strong> {artworkProblem}
                  <button className="ghost" style={{ marginLeft: 8 }} onClick={() => setArtworkProblem(undefined)}>
                    Dismiss
                  </button>
                </div>
              ) : null}

              {artworkReport ? (
                <div className="banner">
                  <strong>Artwork: {describeArtworkRun(artworkReport)}.</strong>{' '}
                  {artworkReport.stopped
                    ? `Stopped \u2014 ${artworkReport.notReached} not looked at, and untouched. `
                    : ''}
                  <span className="muted">
                    {artworkReport.rows.some((row) => row.outcome === 'given')
                      ? 'Each file given one has a repair on the Jobs tab, which writes the picture into the header without copying the film. '
                      : ''}
                    {artworkReport.rows.some((row) => row.outcome !== 'given' && !isArtworkRefusal(row.outcome))
                      ? 'The rest were left exactly as they were. Nothing found and nothing to put it in are not faults \u2014 those files are fine and are missing only a picture. '
                      : ''}
                    {/*
                      The refusals, which are not about the files at all.
                      Said separately from the line above because they are
                      not "nothing to do": the picture was there to be
                      written, and the only way left to write it was to copy
                      the film — which is the one thing this app will not do
                      for a poster, over a selection, however many files it
                      is. Each row carries the same sentence; it is said once
                      here rather than four hundred times.
                    */}
                    {artworkSkipped(artworkReport, 'another-machine')}
                    {artworkSkipped(artworkReport, 'not-in-place')}
                    {/*
                      Said only when it is both true and worth acting on: a
                      file nobody is beside can only be given a picture once
                      something has identified it, and nothing here can.
                      Precisely what is missing, too \u2014 the pictures are
                      looked up online and want no key; it is the matching
                      that wants a service.
                    */}
                    {artworkReport.rows.some((row) => row.outcome === 'nothing-found') &&
                    settings &&
                    !anythingAskable(settings, 'movie') &&
                    !anythingAskable(settings, 'tv')
                      ? `Nothing is set up to work out which film or episode a file is, so this could only look at the files beside each one. ${howToSetUpNaming(settings, 'either')} The pictures themselves are looked up online and need no key of their own.`
                      : ''}
                  </span>
                  <button className="ghost" style={{ marginLeft: 8 }} onClick={() => setArtworkReport(undefined)}>
                    Dismiss
                  </button>
                </div>
              ) : null}

              {cleaned.length > 0 ? (
                <div className="banner">
                  <strong>
                    Removed {cleaned.length} leftover temporary file{cleaned.length === 1 ? '' : 's'} (
                    {formatBytes(cleaned.reduce((total, entry) => total + entry.bytes, 0))}).
                  </strong>{' '}
                  {cleaned.length === 1 ? 'It was' : 'They were'} left by a repair that never finished.
                  <button className="ghost" style={{ marginLeft: 8 }} onClick={() => setCleaned([])}>
                    Dismiss
                  </button>
                </div>
              ) : null}

              {scanErrors.length > 0 ? (
                <div className="banner error">
                  <strong>
                    {scanErrors.length} file{scanErrors.length === 1 ? '' : 's'} could not be read.
                  </strong>
                  {scanErrors.slice(0, 5).map((error) => (
                    <div key={error.path} className="muted mono" style={{ fontSize: 11 }}>
                      {error.path} — {error.message}
                    </div>
                  ))}
                </div>
              ) : null}

              {results.length > 0 ? (
                <>
                  <div className="library-bar">
                    <div className="summary">
                      {STATUS_TILES.map((tile) => {
                        const on = status === tile.key
                        return (
                          <button
                            key={tile.key}
                            className={`stat ${tile.tone}${counts[tile.key] === 0 ? ' quiet' : ''}`}
                            aria-pressed={on}
                            title={on ? 'Show all files again' : tile.hint}
                            onClick={() => setStatus(on ? undefined : tile.key)}
                          >
                            <span className="value">{counts[tile.key]}</span>
                            <span className="label">
                              {tile.label}
                              {on ? <span className="clear-mark"> ×</span> : null}
                            </span>
                          </button>
                        )
                      })}
                    </div>

                    <span className="spacer" />

                    <SearchBox
                      value={query}
                      onChange={setQuery}
                      summary={
                        visibleResults.length === results.length
                          ? undefined
                          : `${visibleResults.length} of ${results.length}`
                      }
                    />

                    <HidePassed
                      on={hidingPassed}
                      count={counts.passed}
                      onChange={(hide) => {
                        setHidePassed(hide)
                        writePref('hidePassed', hide)
                        // Hiding passed files while the Passed tile is showing
                        // only them is a contradiction. The switch is the later
                        // instruction, so the tile gives way.
                        if (hide && status === 'passed') setStatus(undefined)
                      }}
                    />

                    <FilterMenu
                      counts={facetCounts}
                      active={facets}
                      codecCounts={codecCounts}
                      codecs={codecs}
                      onToggle={(facet) =>
                        setFacets((previous) => {
                          const next = new Set(previous)
                          if (next.has(facet)) next.delete(facet)
                          else next.add(facet)
                          return next
                        })
                      }
                      onToggleCodec={(kind, codec) =>
                        setCodecs((previous) => {
                          const next = new Set(previous[kind])
                          if (next.has(codec)) next.delete(codec)
                          else next.add(codec)
                          return { ...previous, [kind]: next }
                        })
                      }
                      onClear={() => {
                        setFacets(new Set())
                        setCodecs({ video: new Set(), audio: new Set() })
                      }}
                    />
                  </div>


                </>
              ) : null}
            </div>

            <div className={`library-body${openResult ? ' with-panel' : ''}`}>
              {results.length === 0 && !scanning ? (
                <div className={`dropzone${dragging ? ' active' : ''}`}>
                  <h2>Drop media files or a folder here</h2>
                  <p>
                    Video File Fixer checks whether each MKV or M4V will direct play on a remote Plex client, and fixes what it
                    can without re-encoding.
                  </p>
                  <div className="dropzone-actions">
                    <button
                      onClick={() => void choosePaths('files')}
                      title="Choose one or more media files."
                    >
                      Add files…
                    </button>
                    <button
                      className="primary"
                      onClick={() => void choosePaths('folders')}
                      title="Choose a folder. Everything beneath it is scanned."
                    >
                      Add folder…
                    </button>
                  </div>
                </div>
              ) : null}

              {results.length > 0 ? (
                <>
                  {visibleResults.length === 0 ? (
                    <div className="empty">
                      {query.trim() && searched.length === 0
                        ? `No file matches “${query.trim()}”.`
                        : hidingPassed && !status && !chipFiltersActive
                          ? 'Every file here passed. Turn off Hide passed to see them.'
                          : 'No file matches the filters you have on. Clear one to see the rest.'}
                    </div>
                  ) : null}

                  <ResultsTable
                    sort={sort}
                    onSort={(key) =>
                      setSort((previous) => {
                        const next = nextSort(previous, key)
                        try {
                          localStorage.setItem('videofilefixer.sort', JSON.stringify(next))
                        } catch {
                          /* a sort that is not remembered is not worth an error */
                        }
                        return next
                      })
                    }
                    appVersion={about?.version}
                    results={visibleResults}
                    jobs={jobsByPath}
                    selected={selected}
                    onToggleSelect={(path, extend) => {
                      // Against the rows on screen, in the order they are on
                      // screen: "the ones in between" has to mean in between
                      // as the list is drawn, filters and sort included.
                      const change = selectThrough(
                        visibleResults.map((entry) => entry.file.path),
                        selected,
                        selectAnchor,
                        path,
                        extend
                      )
                      setSelected(change.selected)
                      setSelectAnchor(change.anchor)
                    }}
                    onToggleAll={() => {
                      // Select-all is not a row anybody clicked, so it leaves
                      // nothing for a shift-click to measure from.
                      setSelectAnchor(undefined)
                      setSelected((previous) => {
                        // Acts on the rows actually on screen: selecting files a
                        // filter is hiding is not what the header checkbox means.
                        const visible = visibleResults.map((r) => r.file.path)
                        const next = new Set(previous)
                        if (visible.every((path) => next.has(path))) for (const path of visible) next.delete(path)
                        else for (const path of visible) next.add(path)
                        return next
                      })
                    }}
                    overrides={overrides}
                    defaultMode={settings.defaultMode}
                    settings={settings}
                    environment={environment}
                    onSetMode={(path, mode) => void setMode(path, mode)}
                    onRepair={(paths, mode) => void repair(paths, mode)}
                    onApplyMetadata={(path, edits, onlyThis) => void applyMetadata(path, edits, onlyThis)}
                    onSubtitleWritten={(path) => {
                      // The track list is part of the probe, so the row is
                      // re-read rather than patched: the new file is beside the
                      // film and the row should say so.
                      const film = path.replace(/\.[^.]*\.srt$/, '')
                      const row = results.find((entry) => entry.file.path.startsWith(film))
                      if (row) void refreshFile(row.file.path)
                    }}
                    onReveal={(path) => void window.videofilefixer.shell.reveal(path)}
                    onContextMenu={(path) => void window.videofilefixer.shell.fileMenu(path)}
                    onRefresh={(path) => void refreshFile(path)}
                    onLookUp={(path) => setLookingUp([path])}
                    /*
                      Asked per row, because a provider can answer about one
                      kind and not the other. The disjunction this used to be
                      left a film row's button enabled for somebody holding a
                      TheTVDB key and no themoviedb.org key — and the dialog
                      it opened had a Search button that could never be
                      pressed. The row knows which kind it is; the gate has
                      to ask about that kind and no other.
                    */
                    lookUpDisabledHint={(kind) =>
                      anythingAskable(settings, kind) ? undefined : nothingCanLookUp(settings, kind)
                    }
                    refreshing={refreshing}
                    activePath={openPath}
                    onOpen={(path) => setOpenPath((current) => (current === path ? undefined : path))}
                  />
                </>
              ) : null}

              {/*
                The details of whichever row is open, beside the list rather
                than unfolded inside it. A row that grew to four hundred pixels
                pushed every other row off the screen, so comparing the file
                you opened with the one under it meant closing it again.
              */}
              {openResult && settings ? (
                <aside className="detail-panel">
                  <FileDetail
                    result={openResult}
                    job={jobsByPath.get(openResult.file.path)}
                    onReveal={(path) => void window.videofilefixer.shell.reveal(path)}
                    mode={resolveMode(openResult.file.path, overrides, settings.defaultMode)}
                    defaultMode={settings.defaultMode}
                    overrides={overrides}
                    onSetMode={(path, mode) => void setMode(path, mode)}
                    settings={settings}
                    environment={environment}
                    appVersion={about?.version}
                    onApplyMetadata={(path, edits, onlyThis) => void applyMetadata(path, edits, onlyThis)}
                    onRefresh={refreshFile}
                    onSubtitleWritten={(path) => void refreshFile(path)}
                    onOpenSubtitles={() => {
                      setSubtitleWork(openResult)
                      setSubtitlesAside(false)
                    }}
                    onClose={() => setOpenPath(undefined)}
                    artwork={openArtwork}
                    outputOverride={outputOverrides[openResult.file.path]}
                    onSetOutput={(next) =>
                      setOutputOverrides((previous) => {
                        const updated = { ...previous }
                        if (next) updated[openResult.file.path] = next
                        else delete updated[openResult.file.path]
                        try {
                          localStorage.setItem(OUTPUT_OVERRIDES_KEY, JSON.stringify(updated))
                        } catch {
                          /* a destination that is not remembered is not worth an error */
                        }
                        return updated
                      })
                    }
                  />
                </aside>
              ) : null}
            </div>
          </div>
        ) : null}

        {tab === 'jobs' ? (
          <JobsPanel
            jobs={jobs}
            resultsByPath={resultsByPath}
            environment={environment}
            appVersion={about?.version}
            about={about}
            settings={settings}
            onSettings={(patch) => void updateSettings(patch)}
            libraryCounts={{
              total: results.length,
              passed: counts.passed,
              fixable: counts.fixable,
              reencode: counts.reencode,
              blocked: counts.manual
            }}
            onSave={(name, contents) => window.videofilefixer.app.saveText(name, contents)}
            onCancel={(id) => void window.videofilefixer.jobs.cancel(id)}
            onCancelAll={() => {
              void (async () => {
                // The runner says which jobs it dropped. Filtering on state
                // here instead would race a job that started in the meantime.
                const dropped = new Set(await window.videofilefixer.jobs.cancelAll())
                setJobs((previous) => previous.filter((job) => !dropped.has(job.id)))
              })()
            }}
            onClear={(ids) => {
              void window.videofilefixer.jobs.clearFinished(ids)
              // Mirrored here rather than re-fetched, as with the queue:
              // removing a job sends no update event. The same rule the runner
              // applies — only the finished ones named actually go.
              const named = ids ? new Set(ids) : undefined
              setJobs((previous) =>
                previous.filter(
                  (job) =>
                    job.state === 'queued' ||
                    job.state === 'running' ||
                    (named !== undefined && !named.has(job.id))
                )
              )
            }}
            onClearQueue={() => {
              void window.videofilefixer.jobs.clearQueued()
              // Mirrored here rather than re-fetched: the main process drops
              // the same jobs, and a removal sends no update event.
              setJobs((previous) => previous.filter((job) => job.state !== 'queued'))
            }}
            onMove={(id, index) => {
              void (async () => {
                // The runner hands back the new order of what is waiting, and
                // the same order is applied here by the same rule. Reordering
                // sends no update event — the jobs themselves have not
                // changed, only the order of them — and working the new
                // arrangement out again here would be a second guess at
                // something already decided.
                const order = await window.videofilefixer.jobs.move(id, index)
                if (!order) return
                setJobs((previous) => withQueuedOrder(previous, (job) => job.state === 'queued', order))
              })()
            }}
            onReveal={(path) => void window.videofilefixer.shell.reveal(path)}
          />
        ) : null}

        {tab === 'intake' && settings ? (
          <IntakePanel
            items={visibleArrivals}
            enabled={settings.intakeEnabled}
            watching={settings.intakeWatchFolders}
            dismissedCount={dismissedArrivals}
            hideDismissed={!showDismissed}
            sort={arrivalSort}
            onHideDismissed={(hide) => {
              setShowDismissed(!hide)
              writePref('showDismissed', !hide)
            }}
            onSort={(key: IntakeSortKey) =>
              setArrivalSort((current) => {
                const next = nextIntakeSort(current, key)
                try {
                  localStorage.setItem('videofilefixer.sort.arrivals', JSON.stringify(next))
                } catch {
                  /* the order is still applied; it just will not be remembered */
                }
                return next
              })
            }
            onPoll={() => void window.videofilefixer.intake.poll()}
            onRelease={(id) => void window.videofilefixer.intake.release(id)}
            onRetry={(id) => void window.videofilefixer.intake.retry(id)}
            onDiscard={(id) => void window.videofilefixer.intake.discard(id)}
            onRestore={(id) => void window.videofilefixer.intake.restore(id)}
            onClearSettled={() => void window.videofilefixer.intake.clearSettled()}
            onReveal={(path) => void window.videofilefixer.shell.reveal(path)}
            identifying={identifyingArrival}
            selected={selectedArrivals}
            onClearSelection={() => {
              setSelectedArrivals(new Set())
              setArrivalAnchor(undefined)
            }}
            canLookUp={canLookUpArrivals}
            lookUpHint={
              canLookUpArrivals
                ? 'Look up metadata'
                : settings
                  ? howToSetUpNaming(settings, 'either')
                  : 'Still reading your settings'
            }
            onToggleSelect={(id, extend) => {
              const change = selectThrough(
                visibleArrivals.map((item) => item.id),
                selectedArrivals,
                arrivalAnchor,
                id,
                extend
              )
              setSelectedArrivals(change.selected)
              setArrivalAnchor(change.anchor)
            }}
            onToggleAll={() => {
              setArrivalAnchor(undefined)
              setSelectedArrivals((previous) =>
                // Every visible row ticked means the box is a clear-all;
                // anything else means select the lot, which is what a
                // half-ticked box is for. Rows a filter is hiding are not
                // touched either way — an arrival nobody can see is not an
                // arrival anybody meant to act on.
                visibleArrivals.length > 0 && visibleArrivals.every((item) => previous.has(item.id))
                  ? new Set()
                  : new Set(visibleArrivals.map((item) => item.id))
              )
            }}
            onIdentify={(id) => void identifyArrival(id)}
            onLookUp={(id) => void window.videofilefixer.intake.lookUp(id)}
            onChooseMatch={(id, matchId) => void window.videofilefixer.intake.chooseMatch(id, matchId)}
            onProcess={(id) => void window.videofilefixer.intake.process(id)}
            onOpenSettings={() => {
              setSettingsSection('watch')
              setTab('settings')
            }}
          />
        ) : null}

        {tab === 'settings' ? (
          <SettingsPanel
            settings={settings}
            environment={environment}
            openSection={settingsSection}
            overrides={overrides}
            onDetectModels={async () => {
              // The same call the subtitle screen makes, against whatever
              // endpoint Settings currently names — already saved by the time
              // this button can be pressed, since every field writes as it is
              // typed.
              const found = await window.videofilefixer.subtitles.models(newId())
              return 'problem' in found ? { problem: found.problem } : found
            }}
            canRemoveBackups={libraryRoots.length > 0}
            removingBackups={removingBackups}
            removingDuplicates={removingDuplicates}
            onRemoveAllBackups={() => {
              void (async () => {
                setRemovingBackups(true)
                try {
                  const { count, bytes } = await window.videofilefixer.backups.summary(libraryRoots)
                  if (count === 0) {
                    await window.videofilefixer.dialog.say('There are no backups under the scanned folders.')
                    return
                  }
                  // Awaited, like every other question here. Unawaited, this
                  // guard let through every answer including No, and what it
                  // was guarding is the permanent removal of the originals.
                  const ok = await window.videofilefixer.dialog.confirm(
                    `Remove ${count} backup${count === 1 ? '' : 's'} (${formatBytes(bytes)})?\n\n` +
                      'These are the originals Video File Fixer kept when it replaced a file. The repaired files are ' +
                      'not touched. Instant (cloned) backups share their data with the file, so removing them ' +
                      'frees less space than their size suggests.\n\n' +
                      'Each backup is only removed once the film it was taken from has been found beside it, ' +
                      'is within a tenth of its size, and has been read back. Any backup that fails that is ' +
                      'kept, and said so.',
                    'Remove the backups?'
                  )
                  if (!ok) return
                  const { removed, bytes: freed, kept = 0, reasons = [] } =
                    await window.videofilefixer.backups.removeAll(libraryRoots)
                  /*
                   * What was kept is the part worth reading.
                   *
                   * "Removed 0 backups" after confirming the removal of six
                   * hundred reads as a failure, and the reason it is not one —
                   * the film beside each backup could not be vouched for — is
                   * the single most important thing the app could say at that
                   * moment. The first few reasons go in the message; the trace
                   * has all of them.
                   */
                  const summary =
                    `Removed ${removed} backup${removed === 1 ? '' : 's'}` +
                    (removed > 0 ? ` (${formatBytes(freed)})` : '') +
                    '.'
                  const held =
                    kept > 0
                      ? `\n\nKept ${kept} because the film ${kept === 1 ? 'it was' : 'they were'} taken from ` +
                        'could not be confirmed:\n\n' +
                        reasons.slice(0, 5).join('\n\n') +
                        (reasons.length > 5 ? `\n\n…and ${reasons.length - 5} more, in the trace.` : '')
                      : ''
                  await window.videofilefixer.dialog.say(summary + held)
                } catch (error) {
                  await window.videofilefixer.dialog.say(
                    `Could not remove the backups: ${error instanceof Error ? error.message : String(error)}`
                  )
                } finally {
                  setRemovingBackups(false)
                }
              })()
            }}
            onRemoveDuplicates={() => {
              void (async () => {
                setRemovingDuplicates(true)
                try {
                  const { count, bytes } = await window.videofilefixer.duplicates.summary(libraryRoots)
                  if (count === 0) {
                    await window.videofilefixer.dialog.say(
                      'No film under the scanned folders has a second copy sitting beside it.'
                    )
                    return
                  }
                  /*
                   * Worded apart from the backups question on purpose. These
                   * files are in the library folder, under the film's own
                   * name, and anybody looking at the folder would call them
                   * films rather than backups — so the question says what is
                   * being deleted rather than leaning on the word "extra".
                   */
                  const ok = await window.videofilefixer.dialog.confirm(
                    `Remove ${count} duplicate cop${count === 1 ? 'y' : 'ies'} (${formatBytes(bytes)})?\n\n` +
                      'These are films that appear twice in the same folder under the same name — ' +
                      '"Film (2)" beside "Film". One copy of each is kept: the plainly named one, and the ' +
                      'larger where the name does not decide it.\n\n' +
                      'The copy being kept is read back before anything is removed, and a copy that differs ' +
                      'from it by more than a tenth is left alone, because then the two are not the same ' +
                      'recording and no rule here can say which one you want.',
                    'Remove the duplicate copies?'
                  )
                  if (!ok) return
                  const { removed, bytes: freed, kept, reasons, paths } =
                    await window.videofilefixer.duplicates.removeExtras(libraryRoots)
                  /*
                   * These were library files a moment ago, so they are rows in
                   * the list and records in its store. Dropped here rather
                   * than left to the next scan: a row pointing at a file that
                   * no longer exists is offered for repair like any other, and
                   * the failure it produces says nothing about why.
                   */
                  if (paths.length > 0) {
                    setLibrary((previous) => {
                      const next = new Map(previous)
                      for (const path of paths) next.delete(path)
                      return next
                    })
                    void writeLibrary([], paths).catch((error: unknown) =>
                      console.error('Could not forget the duplicates that were removed', error)
                    )
                  }
                  const summary =
                    `Removed ${removed} cop${removed === 1 ? 'y' : 'ies'}` +
                    (removed > 0 ? ` (${formatBytes(freed)})` : '') +
                    '.'
                  const held =
                    kept > 0
                      ? `\n\nKept ${kept} because the two copies could not be told apart safely:\n\n` +
                        reasons.slice(0, 5).join('\n\n') +
                        (reasons.length > 5 ? `\n\n…and ${reasons.length - 5} more, in the trace.` : '')
                      : ''
                  await window.videofilefixer.dialog.say(summary + held)
                } catch (error) {
                  await window.videofilefixer.dialog.say(
                    `Could not remove the duplicates: ${error instanceof Error ? error.message : String(error)}`
                  )
                } finally {
                  setRemovingDuplicates(false)
                }
              })()
            }}
            onSetMode={(path, mode) => void setMode(path, mode)}
            onAddFolderOverride={() => {
              void (async () => {
                const directory = await window.videofilefixer.dialog.pickDirectory()
                if (directory) await setMode(directory, settings.defaultMode)
              })()
            }}
            onChange={(patch) => void updateSettings(patch)}
            onReset={() => {
              void (async () => {
                setSettings(await window.videofilefixer.settings.reset())
                setEnvironment(await window.videofilefixer.environment.refresh())
              })()
            }}
            onAddWatchFolder={() => {
              void (async () => {
                const directory = await window.videofilefixer.dialog.pickDirectory()
                if (!directory) return
                // A folder already on the list is not added twice; a second
                // copy of it would find every file in it twice as well.
                const already = settings.intakeWatchFolders
                if (already.includes(directory)) return
                await updateSettings({ intakeWatchFolders: [...already, directory] })
              })()
            }}
            onPickDirectory={(field) => {
              void (async () => {
                const directory = await window.videofilefixer.dialog.pickDirectory()
                if (directory) await updateSettings({ [field]: directory })
              })()
            }}
            onPickBinary={(name) => {
              void (async () => {
                const path = await window.videofilefixer.dialog.pickBinary(name)
                if (!path) return
                const field = {
                  ffmpeg: 'ffmpegPath',
                  ffprobe: 'ffprobePath',
                  whisper: 'whisperPath',
                  'whisper-model': 'whisperModelPath'
                } as const
                await updateSettings({ [field[name]]: path })
              })()
            }}
            onRefreshEnvironment={() => {
              void (async () => setEnvironment(await window.videofilefixer.environment.refresh()))()
            }}
          />
        ) : null}
      </div>

      {/*
        The subtitle workshop, and the line that says where it went.

        Mounted here and never inside a row, so that nothing a person does to
        the list can throw away work that is still running. When it is put
        aside the component stays mounted and simply renders nothing, which is
        what keeps the operation, the subtitle it has loaded and everything
        measured about it intact until they come back to it.
      */}
      {subtitleWork && settings ? (
        <SubtitleDialog
          key={subtitleWork.file.path}
          result={subtitleWork}
          settings={settings}
          minimised={subtitlesAside}
          onClose={() => {
            setSubtitleWork(undefined)
            setSubtitlesAside(false)
          }}
          onMinimise={() => setSubtitlesAside(true)}
          onBusyChange={setSubtitleBusy}
          onWrote={(path) => void refreshFile(path)}
          /*
            Handed to the queue: show it, and re-read the row when it lands.

            The screen closes because its part is over — what it was asked to
            arrange is now a row with its own progress, log and Stop, and a
            dialog sitting on top of the queue saying "queued" would hide the
            thing it was telling them to look at.
          */
          onQueued={(job) => {
            rescanAfterRef.current.add(job.id)
            setSubtitleWork(undefined)
            setSubtitlesAside(false)
            setTab('jobs')
          }}
        />
      ) : null}

      {subtitleWork && subtitlesAside ? (
        <button
          className="subtitle-aside"
          onClick={() => setSubtitlesAside(false)}
          title="Open the subtitle screen again"
        >
          <span className="subtitle-aside-what">
            {subtitleBusy ? subtitleBusy.step : 'Subtitles'}
            <span className="muted"> · {subtitleWork.file.fileName}</span>
          </span>
          {subtitleBusy ? (
            <>
              <span className="mono">{formatStopwatch(subtitleNow - subtitleBusy.startedAt)}</span>
              <progress value={subtitleBusy.fraction ?? undefined} max={1} />
            </>
          ) : (
            <span className="badge ok">ready</span>
          )}
        </button>
      ) : null}

      {aboutOpen ? (
        <AboutDialog
          about={about}
          environment={environment}
          onClose={() => setAboutOpen(false)}
          // Offered only when this build has notes to show: a button that
          // opens an empty dialog is worse than no button.
          onWhatsNew={
            about && latestNotes(about.version).length > 0
              ? () => {
                  setAboutOpen(false)
                  setWhatsNew(latestNotes(about.version))
                }
              : undefined
          }
        />
      ) : null}

      {whatsNew.length > 0 ? (
        <WhatsNewDialog notes={whatsNew} onClose={() => setWhatsNew([])} />
      ) : null}

      {confirming && settings ? (
        <RepairDialog
          summary={confirming.summary}
          total={confirming.requests.length}
          mode={confirming.mode}
          settings={settings}
          mayRename={confirming.mayRename}
          onClose={() => setConfirming(undefined)}
          onConfirm={(output) => {
            const started = confirming
            setConfirming(undefined)
            void startRepair(started.requests, started.mode, output)
          }}
        />
      ) : null}

      {/*
        The library's own metadata screen, pointed at a file that has arrived.
        Same lookup, same fields, same track list — but nothing it offers is a
        write to that file, so the two Save buttons are replaced by the one
        thing that really happens: the details are remembered, and the
        conversion is what uses them.
      */}
      {arrivalEdit && settings ? (
        <MetadataDialog
          result={arrivalEdit.result}
          settings={settings}
          capabilities={environment?.capabilities}
          intent={{
            label: 'Use these details',
            note:
              'Nothing is written to the file that arrived; it is left exactly where it is. These details '
              + 'are what the converted copy will be named and tagged by, once you convert it to the hold '
              + 'folder.'
          }}
          onClose={() => setArrivalEdit(undefined)}
          onApply={(edit) => {
            const id = arrivalEdit.id
            setArrivalEdit(undefined)
            void window.videofilefixer.intake.identify(id, edit)
          }}
        />
      ) : null}

      {lookingUp && settings ? (
        <BulkMetadataDialog
          files={lookingUp.flatMap((path) => {
            const entry = library.get(path)
            return entry ? [entry.file] : []
          })}
          settings={settings}
          onClose={() => setLookingUp(undefined)}
          onApply={(edits) => {
            setLookingUp(undefined)
            void applyMetadataMany(edits)
          }}
        />
      ) : null}

      {editingTracks ? (
        <BulkTracksDialog
          files={editingTracks.flatMap((path) => {
            const entry = library.get(path)
            return entry ? [entry.file] : []
          })}
          preferredLanguages={settings.preferredLanguages}
          onClose={() => setEditingTracks(undefined)}
          onApply={(edits) => {
            setEditingTracks(undefined)
            // On its own: these are header writes, and folding each one into
            // a full repair would remux the library to change a tag.
            void applyMetadataMany(edits, true)
          }}
        />
      ) : null}

      {browsingRemote ? (
        <RemoteBrowser
          host={settings.remoteHost || 'the remote host'}
          defaultPath={settings.remoteDefaultPath}
          onSetDefault={(path) => void updateSettings({ remoteDefaultPath: path })}
          onClose={() => setBrowsingRemote(false)}
          onScan={(paths) => {
            setBrowsingRemote(false)
            void startScan(paths)
          }}
        />
      ) : null}
    </div>
  )
}
