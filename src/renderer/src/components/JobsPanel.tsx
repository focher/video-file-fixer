import { useCallback, useEffect, useRef, useState } from 'react'
import type { AboutInfo, AnalysisResult, AppSettings, EnvironmentInfo, Job, JobLogEntry } from '@shared/types.js'
import type { IntakeItem } from '@shared/intake/types.js'
import { buildDiagnosticsReport, buildJobReport } from '@shared/report.js'
import { useColumns } from '../columns.js'
import type { CopyBackReport } from '@shared/plex/runner.js'
import { PHASE_LABEL, diagnoseMetrics, formatMs, phase, rankedPhases, summarizeMetrics } from '@shared/metrics.js'
import { STAGE_DETAIL, describeProgress, stalledSeconds, stepsFor } from '@shared/stages.js'
import { countCompleted, placeUnder, settledCount, summarizeOutcomes, visibleJobs } from '@shared/jobs.js'
import { actionableSelection, selectThrough } from '@shared/selection.js'
import { shiftHeld } from '../shift.js'
import { CopyIcon, FolderIcon, GripIcon, StopIcon } from './icons.js'
import { mediaTitle } from '@shared/plex/title.js'
import { formatStopwatch } from '@shared/time.js'
import { readPref, writePref } from '../prefs.js'
import { thisPlatform } from '../platform.js'
import MenuButton from './MenuButton.js'
import TvdbCredit from './TvdbCredit.js'

const TONE: Record<Job['state'], string> = {
  queued: 'neutral',
  running: 'info',
  done: 'ok',
  failed: 'fail',
  cancelled: 'neutral',
  skipped: 'neutral'
}

/** Seconds since the job's first log entry, so steps read as a timeline. */
function offsetOf(entry: JobLogEntry, start: number): string {
  return `${((entry.at - start) / 1000).toFixed(1)}s`
}

/**
 * What to call the file a job is working on.
 *
 * The analysis is the better source, since it holds the tags — but a job
 * outlives the row it came from: the library can be re-scanned, or the file
 * replaced and no longer at the path the job remembers. So this falls back to
 * reading the path's last segment the same way, rather than to showing the
 * path, which is what it used to do and what nobody recognises at a glance.
 */
function jobTitle(job: Job, result?: AnalysisResult): string {
  const file =
    result?.file ??
    ({
      fileName: job.sourcePath.split(/[\\/]/).pop() ?? job.sourcePath,
      tags: {}
    } as AnalysisResult['file'])

  const title = mediaTitle(file)
  const code = title.code ? `${title.code} ` : ''
  const name = title.episodeTitle ? `${title.title} — ${title.episodeTitle}` : title.title
  return `${code}${name}`
}

function JobLog({ job }: { job: Job }): React.JSX.Element {
  const start = job.log[0]?.at ?? job.startedAt ?? Date.now()
  return (
    <div className="joblog">
      {job.log.map((entry, index) => (
        <div className={`joblog-entry ${entry.level}`} key={index}>
          <span className="at">{offsetOf(entry, start)}</span>
          <span className="body">
            <span className="step">{entry.text}</span>
            {entry.detail ? <pre className="detail">{entry.detail}</pre> : null}
          </span>
        </div>
      ))}
    </div>
  )
}

/**
 * Where the time went, as a bar per stage.
 *
 * The bars are drawn against the longest stage rather than the total, because
 * the question this answers is which stage dominated — and one stage nearly
 * always does.
 */
function JobTiming({ job }: { job: Job }): React.JSX.Element | null {
  const metrics = job.metrics
  if (!metrics) return null
  const stages = rankedPhases(metrics)
  if (stages.length === 0) return null
  const longest = stages[0]?.ms || 1
  const total = phase(metrics, 'total')
  const notes = diagnoseMetrics(metrics)

  return (
    <div className="timing">
      <div className="timing-head">
        <strong>Where the time went</strong>
        <span className="muted">{summarizeMetrics(metrics)}</span>
      </div>
      {stages.map((stage) => (
        <div className="timing-row" key={stage.phase}>
          <span className="timing-label" title={stage.note}>
            {PHASE_LABEL[stage.phase]}
          </span>
          <span className="timing-bar">
            <span style={{ width: `${Math.max(2, Math.round((stage.ms / longest) * 100))}%` }} />
          </span>
          <span className="timing-ms">{formatMs(stage.ms)}</span>
          <span className="timing-share muted">
            {total && total.ms > 0 ? `${Math.round((stage.ms / total.ms) * 100)}%` : ''}
          </span>
        </div>
      ))}
      {notes.length > 0 ? (
        <ul className="timing-notes">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

/**
 * Where the repair has got to, as steps rather than a number.
 *
 * The percentage only covers the copy. On another machine the steps either
 * side of it are the ones that go quiet — connecting, re-probing the finished
 * file over the link, moving it into place — and this is what distinguishes
 * "still working" from "stopped".
 */
function StageTrack({ job, now }: { job: Job; now: number }): React.JSX.Element | null {
  const steps = stepsFor(job)
  if (steps.length === 0) return null
  const stalled = stalledSeconds(job, now)
  const percent = job.stage === 'copying' ? Math.round(job.progress.fraction * 100) : undefined

  return (
    <div className="stage-track">
      {steps.map((step) => (
        <span key={step.stage} className={`stage-step ${step.state}`} title={STAGE_DETAIL[step.stage]}>
          <span className="dot" aria-hidden="true" />
          {step.label}
          {step.state === 'active' && percent != null ? <span className="pct"> {percent}%</span> : null}
        </span>
      ))}
      {job.host?.kind === 'remote' ? (
        <span className="stage-host" title={`This repair is running on ${job.host.label}`}>
          on {job.host.label}
        </span>
      ) : null}
      {stalled != null ? (
        <span className="stage-stall" title="Nothing has been reported for a while. The repair may still be working.">
          no update for {stalled}s
        </span>
      ) : null}
    </div>
  )
}

/** Bytes written so far, so a long copy visibly moves even at 0%. */
function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

/**
 * What the link says about how many copies should run at once.
 *
 * It belongs here rather than in Settings because it is only true while the
 * queue is working: the measurement is of this destination, with these files,
 * now. Settings can say what the number is; only the queue can say what it
 * bought.
 *
 * The runner lives in this window, so this is a read rather than a round
 * trip, and it is read on a timer only while something is active.
 */
function CopyBackAdvice({
  active,
  onSettings
}: {
  /** Whether anything is queued or running. */
  active: boolean
  onSettings?: (patch: Partial<AppSettings>) => void
}): React.JSX.Element | null {
  const [report, setReport] = useState<CopyBackReport>()
  /** The suggestion that was turned down, so it is not offered again. */
  const [turnedDown, setTurnedDown] = useState<string>()
  /** The width just applied, so the banner says what happened for a moment. */
  const [applied, setApplied] = useState<number>()

  useEffect(() => {
    if (!active) {
      setReport(undefined)
      return
    }
    const read = (): void => setReport(window.videofilefixer.jobs.copyBack?.())
    read()
    const timer = setInterval(read, 2000)
    return () => clearInterval(timer)
  }, [active])

  const advice = report?.advice
  const key = advice ? `${advice.kind}:${advice.atOnce}` : undefined

  if (applied != null) {
    return (
      <div className="banner advice">
        <strong>Copying {applied} at a time now.</strong>{' '}
        <span>
          It takes effect from the next copy — anything already running is left alone. The queue goes on
          measuring, and will say so if this turns out to be slower.
        </span>
      </div>
    )
  }

  if (!advice || !key || !onSettings || turnedDown === key) return null

  return (
    <div className="banner advice">
      <div className="advice-text">
        <strong>{advice.headline}</strong>
        <p>{advice.detail}</p>
      </div>
      <div className="advice-actions">
        <button
          className="primary"
          onClick={() => {
            onSettings({ copyBackParallel: advice.parallel, copyBackAtOnce: Math.max(1, advice.atOnce) })
            setApplied(advice.atOnce)
            setTimeout(() => setApplied(undefined), 12_000)
          }}
        >
          {advice.kind === 'untried' ? `Try ${advice.atOnce} at once` : `Copy ${advice.atOnce} at once`}
        </button>
        <button onClick={() => setTurnedDown(key)}>Not now</button>
      </div>
    </div>
  )
}

export default function JobsPanel({
  jobs,
  resultsByPath,
  environment,
  appVersion,
  about,
  settings,
  libraryCounts,
  arrivals,
  onCancel,
  onCancelAll,
  onClear,
  onClearQueue,
  onMove,
  onReveal,
  onSave,
  onSettings
}: {
  jobs: Job[]
  resultsByPath: Map<string, AnalysisResult>
  environment?: EnvironmentInfo
  /** Stamped into the diagnostic report each job can copy. */
  appVersion?: string
  /** The build, for the diagnostics bundle. */
  about?: AboutInfo
  settings?: AppSettings
  /** How the library breaks down, for context in the diagnostics bundle. */
  libraryCounts?: { total: number; passed: number; fixable: number; reencode: number; blocked: number }
  /**
   * The arrivals conveyor, for the diagnostics bundle.
   *
   * This panel is about repairs and shows none of them. It is here because
   * it is where the bundle is built, and a bundle from a machine that has
   * been watching a folder all night needs to say what is in that folder.
   */
  arrivals?: readonly IntakeItem[]
  onCancel: (id: string) => void
  onCancelAll: () => void
  /** Forget finished repairs: the ones named, or every one of them. */
  onClear: (ids?: readonly string[]) => void
  /** Drop the repairs that have not started yet. */
  onClearQueue: () => void
  /**
   * Move a waiting repair to a place in the queue, counting from the front of
   * what is waiting.
   */
  onMove: (id: string, index: number) => void
  onReveal: (path: string) => void
  /** Write a report to a file the user picks; resolves to the path, or undefined. */
  onSave: (suggestedName: string, contents: string) => Promise<string | undefined>
  /**
   * Change a setting from here.
   *
   * Only the copy-back width uses it, and only because the evidence for that
   * number exists nowhere but in a queue that is running.
   */
  onSettings?: (patch: Partial<AppSettings>) => void
}): React.JSX.Element {
  /*
    Five columns since the tick box was added, under a key of its own: the
    widths are stored by position, so a layout saved when the first column was
    "State" would otherwise come back as the width of the tick box.
  */
  const columns = useColumns('videofilefixer.columns.queue.2', 5)
  const active = jobs.filter((job) => job.state === 'queued' || job.state === 'running')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  // Ticks only while something is running, so an idle queue costs nothing.
  const [now, setNow] = useState(() => Date.now())
  const running = active.length > 0
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  /*
    Reordering is done with pointer events rather than HTML5 drag and drop.

    Not a preference. Tauri replaces WebView2's drag-drop handler so that
    files dragged in from Explorer arrive as paths, and the documented cost of
    that is the whole of HTML5 drag and drop inside the page on Windows: the
    gesture starts, no drop target is ever accepted, and the cursor sits on
    the no-entry symbol until you let go. Turning the handler off would fix
    this and break dragging files into the app, which is the worse trade.

    Pointer events are not intercepted by any of that, so this works the same
    on all three platforms, and on a touchscreen as well.
  */
  const listRef = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState<string>()
  /** The place in the queue the dragged repair would land in, while over it. */
  const [dropAt, setDropAt] = useState<number>()

  /**
   * Which waiting place the pointer is over.
   *
   * Measured from the rows themselves at the moment it is asked, rather than
   * from geometry captured when the drag began: a repair can finish while one
   * is in progress, and every row below it moves up when it does.
   *
   * Past either end of the waiting rows the answer is the nearest end, so a
   * gesture that overshoots still does the obvious thing instead of nothing.
   */
  const placeAt = useCallback((y: number): number | undefined => {
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>('.job[data-place]') ?? [])]
    return placeUnder(
      rows.map((row) => {
        const box = row.getBoundingClientRect()
        return { place: Number(row.dataset.place), top: box.top, bottom: box.bottom }
      }),
      y
    )
  }, [])
  /*
   * Which repairs are ticked, and where a shift-click measures from.
   *
   * Kept here rather than lifted: the queue is the only thing that acts on
   * them, and every action they feed is already a prop. The library and the
   * arrivals list keep theirs in App for the same reason in reverse — the
   * toolbar that acts on those lives up there.
   */
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string>()
  const [copied, setCopied] = useState<string>()
  const [saved, setSaved] = useState<string>()
  /** Why a save did not happen, when it did not. */
  const [saveFailed, setSaveFailed] = useState<string>()
  const [hideCompleted, setHideCompleted] = useState(() => readPref('hideCompleted'))
  // Which outcome group the list is narrowed to, if any. Not a preference:
  // it describes this run, and a run is over by the next time the app opens.
  const [focus, setFocus] = useState<string | undefined>(undefined)

  /*
   * A repair cleared off the list takes its tick with it.
   *
   * Otherwise “3 selected” outlives the three rows, and Actions reports a
   * count over nothing. `actionableSelection` would stop it acting on them;
   * this stops it counting them.
   */
  useEffect(() => {
    setSelected((previous) => {
      if (previous.size === 0) return previous
      const present = new Set(jobs.map((job) => job.id))
      const next = new Set([...previous].filter((id) => present.has(id)))
      return next.size === previous.size ? previous : next
    })
  }, [jobs])

  const toggle = (id: string): void =>
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const platform = thisPlatform()

  const reportFor = useCallback(
    (job: Job): string =>
      buildJobReport({
        job,
        result: resultsByPath.get(job.sourcePath),
        environment,
        appVersion,
        platform,
        // For the naming section: a rename is part of a repair, so what the
        // pattern made of this file belongs in the report about it.
        settings
      }),
    [resultsByPath, environment, appVersion, platform, settings]
  )

  /** Everything about this session at once: build, settings, and every measured repair. */
  const diagnostics = useCallback(
    (): string =>
      buildDiagnosticsReport({
        about,
        environment,
        settings,
        jobs,
        resultsByPath,
        library: libraryCounts,
        arrivals,
        platform
      }),
    [about, environment, settings, jobs, resultsByPath, libraryCounts, arrivals, platform]
  )

  const copy = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(key)
      setTimeout(() => setCopied((current) => (current === key ? undefined : current)), 1800)
    } catch {
      // Clipboard can be refused; the log is still on screen to select by hand.
      setCopied(undefined)
    }
  }, [])

  /**
   * Write the report to a file the user picks.
   *
   * The failure is caught and shown. It used to be neither: the save dialog
   * was not among the things the window is allowed to ask the native side for,
   * so asking for one threw, the rejection was discarded along with the
   * promise, and the menu item did nothing whatsoever — no file, no dialog,
   * no error. A button that silently does nothing is worse than one that is
   * not there, and the report is most wanted exactly when something else has
   * already gone wrong.
   */
  const save = useCallback(async () => {
    setSaveFailed(undefined)
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
    try {
      const path = await onSave(`videofilefixer-diagnostics-${stamp}.txt`, diagnostics())
      // No path means the save dialog was dismissed, which is an answer.
      if (!path) return
      setSaved(path)
      setTimeout(() => setSaved(undefined), 6000)
    } catch (error) {
      setSaveFailed(error instanceof Error ? error.message : String(error))
      setTimeout(() => setSaveFailed(undefined), 10_000)
    }
  }, [onSave, diagnostics])

  const finished = jobs.filter((job) => job.state !== 'queued' && job.state !== 'running')
  const queued = jobs.filter((job) => job.state === 'queued')
  /*
    Where each waiting repair sits among the others, which is what decides
    whether it can move and which one is up next. Taken from the list's own
    order: the runner keeps that in step with the order it will start them in,
    so the row at the top of the waiting ones is the next one out.
  */
  const queuedIndex = new Map(queued.map((job, index) => [job.id, index]))
  const completed = countCompleted(jobs)

  /*
   * What this run came to, and the one group of it being looked at.
   *
   * The focus is not stored: it is a way of reading the list that has just
   * been drawn, and keeping it across sessions would mean opening the queue to
   * a filtered view with no memory of why.
   */
  const outcomes = summarizeOutcomes(jobs)
  const settled = settledCount(jobs)
  const focused = outcomes.find((group) => group.key === focus)
  const visible = visibleJobs(jobs, hideCompleted).filter((job) => !focused || focused.matches(job))

  /*
   * What the Actions menu acts on: the ticks that are on screen, in the order they are on
   * screen, exactly as the library decides it. A tick on a row that "Hide
   * completed" or an outcome filter is covering is still a tick — widen the
   * list and it is there — but it is not something to act on while nobody
   * can see it, so it is counted separately instead.
   */
  const byId = new Map(jobs.map((job) => [job.id, job]))
  const { paths: chosenIds, hidden: hiddenTicks } = actionableSelection(
    selected,
    visible.map((job) => job.id),
    (id) => byId.has(id)
  )
  const chosen = chosenIds.map((id) => byId.get(id)!)
  const stoppable = chosen.filter((job) => job.state === 'queued' || job.state === 'running')
  const clearable = chosen.filter((job) => job.state !== 'queued' && job.state !== 'running')
  const allSelected = visible.length > 0 && visible.every((job) => selected.has(job.id))

  const clearSelection = (): void => {
    setSelected(new Set())
    setAnchor(undefined)
  }

  /** The buttons that act on what is ticked, which only appear when something is. */
  const selectionControls =
    chosen.length === 0 && hiddenTicks === 0 ? null : (
      <>
        <span
          className="muted nowrap selection-count"
          title={
            hiddenTicks > 0
              ? `${chosen.length} ticked in the list below, which is what the Actions menu acts on. ` +
                `${hiddenTicks} more ${hiddenTicks === 1 ? 'is' : 'are'} still ticked but covered by ` +
                '\u201CHide completed\u201D or by the outcome you are looking at.'
              : 'What the Actions menu acts on'
          }
        >
          {chosen.length} selected
          {hiddenTicks > 0 ? <span className="muted"> · {hiddenTicks} hidden</span> : null}
        </span>
        <button onClick={clearSelection} title="Untick every row, including any the filters are covering">
          Clear selection
        </button>
        <MenuButton
          label="Actions"
          title="Actions for the ticked repairs"
          disabledTitle="Tick some repairs to act on them"
          disabled={chosen.length === 0}
          items={[
            {
              key: 'stop',
              label: `Stop (${stoppable.length})`,
              hint: 'Stop these repairs. One already running is left as a repair that was interrupted; one that never started simply goes.',
              disabled: stoppable.length === 0,
              disabledHint: 'None of these is waiting or running',
              onSelect: () => stoppable.forEach((job) => onCancel(job.id))
            },
            {
              key: 'forget',
              label: `Clear from the list (${clearable.length})`,
              hint: 'Take these finished repairs off the list. Nothing is undone; only the record goes.',
              disabled: clearable.length === 0,
              disabledHint: 'A repair still waiting or running cannot be cleared \u2014 stop it first',
              onSelect: () => {
                onClear(clearable.map((job) => job.id))
                clearSelection()
              }
            },
            {
              key: 'reports',
              label: `Copy reports (${chosen.length})`,
              hint: 'A full report for each of these, on the clipboard',
              onSelect: () =>
                void copy('selection', chosen.map(reportFor).join('\n\n' + '='.repeat(72) + '\n\n'))
            }
          ]}
        />
      </>
    )

  /**
   * The same switch the library has over "Hide passed", and there for the same
   * reason: once a long run is mostly successes, the few rows worth reading are
   * buried. It only hides repairs that succeeded, so a failure stays put.
   */
  const hideSwitch = (
    <label
      className={`toggle${hideCompleted ? ' on' : ''}`}
      title="Leave out repairs that finished successfully. Failures, cancellations and skips stay."
    >
      <input
        type="checkbox"
        checked={hideCompleted}
        onChange={(event) => {
          const on = event.target.checked
          setHideCompleted(on)
          writePref('hideCompleted', on)
        }}
      />
      <span className="switch" aria-hidden="true" />
      Hide completed
      <span className="count">{completed}</span>
    </label>
  )

  /**
   * The three ways of getting this session out of the app, behind one button.
   *
   * They were three buttons, one of which grew a count and shifted the two
   * beside it. They are also the buttons nobody presses until something has
   * gone wrong, which is the wrong claim on the width of a toolbar whose other
   * buttons are the ones that act on the queue.
   */
  const diagnosticsMenu = (
    <MenuButton
      label="Diagnostics"
      title="Copy or save a report of this session — including what is still running and what has stalled"
      items={[
        {
          key: 'copy',
          label: 'Copy diagnostics',
          hint: 'The build, the settings, every measurement — and what the app is waiting on',
          onSelect: () => void copy('diagnostics', diagnostics())
        },
        {
          key: 'save',
          label: 'Save diagnostics…',
          hint: 'The same report, written to a file you pick — better when a queue has stalled',
          onSelect: () => void save()
        },
        {
          key: 'all',
          label: `Copy all reports${finished.length > 0 ? ` (${finished.length})` : ''}`,
          hint: 'A full report for every repair that has finished',
          disabled: finished.length === 0,
          disabledHint: 'No repair has finished yet',
          onSelect: () =>
            void copy('all', finished.map(reportFor).join('\n\n' + '='.repeat(72) + '\n\n'))
        }
      ]}
    />
  )

  /**
   * What just happened, beside the menu.
   *
   * The menu closes on the click, so the "Copied ✓" that used to live on the
   * button says so here. The saved path is a tooltip rather than text: it is
   * long enough to wrap the toolbar onto two rows and push the buttons around,
   * and the user chose the folder a moment ago in a save dialog.
   */
  const note = saveFailed
    ? { text: 'Could not save — use Copy instead', title: saveFailed, bad: true }
    : saved
      ? { text: 'Diagnostics saved ✓', title: saved }
      : copied === 'diagnostics'
        ? { text: 'Diagnostics copied ✓' }
        : copied === 'all'
          ? { text: 'Reports copied ✓' }
          : undefined

  if (jobs.length === 0) {
    return (
      <>
        <div className="toolbar queue-toolbar">
          <span className="spacer" />
          {note ? (
            <span className={note.bad ? 'note-bad nowrap' : 'muted nowrap'} title={note.title}>
              {note.text}
            </span>
          ) : null}
          {diagnosticsMenu}
        </div>
        <div className="empty">Nothing in the queue. Scan a folder, then press Repair.</div>
      </>
    )
  }

  return (
    <>
      <div className="toolbar queue-toolbar">
        <span className="muted">
          {active.length} active · {jobs.length} total
        </span>
        <span className="spacer" />
        {hideSwitch}
        {note ? (
          <span className={note.bad ? 'note-bad nowrap' : 'muted nowrap'} title={note.title}>
            {note.text}
          </span>
        ) : null}
        {selectionControls}
        {diagnosticsMenu}
        <button
          className="caution"
          onClick={onCancelAll}
          disabled={active.length === 0}
          title="Stop everything: what is running, what is waiting, and anything still being added. Repairs that never started are removed; finished ones stay."
        >
          Cancel all
        </button>
        <button onClick={() => onClear()} disabled={finished.length === 0}>
          Clear finished
        </button>
        <button
          onClick={onClearQueue}
          disabled={queued.length === 0}
          title="Remove the repairs that have not started. Anything already running carries on, and finished jobs stay in the list."
        >
          Clear queue{queued.length > 0 ? ` (${queued.length})` : ''}
        </button>
      </div>

      {outcomes.length > 0 ? (
        <div className="outcomes">
          <span className="muted nowrap">
            {settled} of {jobs.length} finished
          </span>
          {outcomes.map((group) => (
            <button
              key={group.key}
              type="button"
              className={`outcome ${group.tone}${focus === group.key ? ' on' : ''}`}
              title={
                focus === group.key
                  ? 'Showing only these. Press again for the whole queue.'
                  : [group.hint, 'Press to show only these.'].filter(Boolean).join(' ')
              }
              aria-pressed={focus === group.key}
              onClick={() => setFocus(focus === group.key ? undefined : group.key)}
            >
              <span className="n">{group.count}</span> {group.label}
            </button>
          ))}
        </div>
      ) : null}

      <CopyBackAdvice active={active.length > 0} onSettings={onSettings} />

      {hideCompleted && visible.length === 0 ? (
        <div className="empty">Every repair here succeeded. Turn off Hide completed to see them.</div>
      ) : null}

      {focus && visible.length === 0 ? (
        <div className="empty">Nothing here matches that any more.</div>
      ) : null}

      <div className="results" style={columns.style} ref={listRef}>
        {/*
          The queue had no header at all: four columns that nobody could name,
          and nothing to take hold of to resize one. The labels are what the
          rows already are.
        */}
        <div className="job header">
          <span className="head">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={() => {
                // Select-all is not a row anybody clicked, so it leaves
                // nothing for a shift-click to measure from.
                setAnchor(undefined)
                setSelected((previous) => {
                  // The rows on screen, as in the other two lists: ticking
                  // repairs a filter is covering is not what this box means.
                  const next = new Set(previous)
                  if (allSelected) for (const job of visible) next.delete(job.id)
                  else for (const job of visible) next.add(job.id)
                  return next
                })
              }}
              aria-label={allSelected ? 'Unselect all repairs' : 'Select all repairs'}
              title={allSelected ? 'Unselect all' : 'Select all'}
            />
            <columns.Grip index={0} label="first" />
          </span>
          <span className="head">
            State
            <columns.Grip index={1} label="State" />
          </span>
          <span className="head">
            Repair
            <columns.Grip index={2} label="Repair" />
          </span>
          <span className="head">
            Progress
            <columns.Grip index={3} label="Progress" />
          </span>
          <span className="head" />
        </div>
        {visible.map((job) => {
          const open = expanded.has(job.id)
          const summary = summarizeMetrics(job.metrics)
          const place = queuedIndex.get(job.id)
          const waiting = place != null
          return (
            <div key={job.id}>
              <div
                className={`job${dragging === job.id ? ' dragging' : ''}${
                  waiting && dragging && dragging !== job.id && dropAt === place ? ' drop-target' : ''
                }`}
                /*
                  Only the waiting part of the list has an order to change, so
                  only those rows are measured as somewhere to land. This is
                  what `placeUnder` reads.
                */
                data-place={waiting ? place : undefined}
              >
                <input
                  type="checkbox"
                  checked={selected.has(job.id)}
                  onChange={(event) => {
                    const change = selectThrough(
                      visible.map((row) => row.id),
                      selected,
                      anchor,
                      job.id,
                      shiftHeld(event)
                    )
                    setSelected(change.selected)
                    setAnchor(change.anchor)
                  }}
                  aria-label={`Select ${jobTitle(job, resultsByPath.get(job.sourcePath))}`}
                  title="Shift-click to select every row between this one and the last one you clicked"
                />
                {/*
                  "queued" on every waiting row says nothing about which of
                  them is about to start, which is the only thing the order is
                  for. The first one says so.
                */}
                <span className={`badge ${place === 0 ? 'info' : TONE[job.state]}`}>
                  {place === 0 ? 'next' : job.state}
                </span>
                <span>
                  {/*
                    The title, as the library shows it. The queue used to show
                    a shortened path, which meant the same film was named one
                    way in the list and another here — and a path is the one
                    thing about a file nobody recognises at a glance.
                  */}
                  <div className="job-title">
                    {jobTitle(job, resultsByPath.get(job.sourcePath))}
                    {/*
                      A repair's row says what it is from the stages below it.
                      A job that is not a repair has no stages, so it says what
                      it is here — otherwise a transcription and a remux of the
                      same film are two identical rows.
                    */}
                    {job.what ? <span className="job-what"> · {job.what}</span> : null}
                  </div>
                  {job.message ? (
                    <div className="muted" style={{ fontSize: 12 }}>
                      {job.message}
                    </div>
                  ) : null}
                  {job.state === 'running' ? (
                    <div className="job-running">
                      <div className="progress">
                        <div style={{ width: `${Math.round(job.progress.fraction * 100)}%` }} />
                      </div>
                      {/*
                        A repair's cost is in the timings underneath it, step
                        by step. A transcription has one step and runs for
                        tens of minutes, so what it needs is a clock.
                      */}
                      {job.kind === 'subtitle' && job.startedAt ? (
                        <span className="job-clock mono">{formatStopwatch(now - job.startedAt)}</span>
                      ) : null}
                    </div>
                  ) : null}
                  <StageTrack job={job} now={now} />
                  <div className="job-actions">
                    <button className="ghost" onClick={() => toggle(job.id)} aria-expanded={open}>
                      {open ? '▾' : '▸'} {job.log.length} step{job.log.length === 1 ? '' : 's'}
                      {job.metrics ? ' and timings' : ''}
                    </button>
                    {/* The same icon, in the same place, as the one in the
                        library's detail panel: copying the report is one
                        action and should not have two appearances. */}
                    <button
                      className="icon-button"
                      onClick={() => void copy(job.id, reportFor(job))}
                      aria-label="Copy the report"
                      data-label={copied === job.id ? 'Copied' : 'Copy report'}
                    >
                      <CopyIcon />
                    </button>
                  </div>
                </span>
                <span className="muted nowrap" style={{ fontSize: 12 }}>
                  {job.state === 'running'
                    ? `${describeProgress(job)}${job.progress.speed ? ` · ${job.progress.speed}` : ''}${
                        job.progress.bytesWritten ? ` · ${formatBytes(job.progress.bytesWritten)}` : ''
                      }`
                    : (summary ??
                      (job.startedAt && job.finishedAt
                        ? `${Math.round((job.finishedAt - job.startedAt) / 1000)}s`
                        : ''))}
                </span>
                <span className="job-row-actions">
                  {waiting ? (
                    <button
                      className="icon-button grip"
                      /*
                        The gesture lives on the handle, not on the row: it is
                        the one control that says "take hold of this", and a
                        row that dragged from anywhere would fight with
                        selecting the text on it.

                        The pointer is captured, so every move and the release
                        come back here however far the cursor strays from the
                        button — including outside the window, where a drag
                        that was tracked by the rows underneath it would
                        simply stop hearing anything.
                      */
                      onPointerDown={(event) => {
                        if (event.button !== 0) return
                        // Stops the text selection a press-and-drag would
                        // otherwise start across the rows it travels over.
                        event.preventDefault()
                        event.currentTarget.setPointerCapture(event.pointerId)
                        setDragging(job.id)
                        setDropAt(place)
                      }}
                      onPointerMove={(event) => {
                        if (dragging !== job.id) return
                        setDropAt(placeAt(event.clientY) ?? place)
                      }}
                      onPointerUp={(event) => {
                        if (dragging !== job.id) return
                        event.currentTarget.releasePointerCapture(event.pointerId)
                        const to = placeAt(event.clientY) ?? place
                        setDragging(undefined)
                        setDropAt(undefined)
                        // A press that went nowhere is not a reorder, and
                        // asking for one would churn the queue on every
                        // stray click of the handle.
                        if (to !== place) onMove(job.id, to)
                      }}
                      /*
                        Escape, a lost pointer, or the window going away. The
                        queue is left as it was: a gesture that did not end
                        has not said where it meant to go.
                      */
                      onPointerCancel={() => {
                        setDragging(undefined)
                        setDropAt(undefined)
                      }}
                      /*
                        A touch drag would otherwise scroll the list instead
                        of moving the row.
                      */
                      style={{ touchAction: 'none' }}
                      /*
                        A drag is a mouse, and the queue should not need one.
                        The handle is a button, so it takes focus, and the
                        arrow keys move the repair a place at a time from
                        there — the same reordering, without a second pair of
                        buttons on every row to say so.
                      */
                      onKeyDown={(event) => {
                        const to = event.key === 'ArrowUp' ? place - 1 : event.key === 'ArrowDown' ? place + 1 : undefined
                        if (to == null || to < 0 || to > queued.length - 1) return
                        event.preventDefault()
                        onMove(job.id, to)
                      }}
                      aria-label={`Drag to reorder — ${place + 1} of ${queued.length} waiting. Arrow keys move it.`}
                      data-label="Drag to reorder"
                    >
                      <GripIcon />
                    </button>
                  ) : null}
                  {job.state === 'queued' || job.state === 'running' ? (
                    <button
                      className="icon-button danger"
                      onClick={() => onCancel(job.id)}
                      aria-label="Stop this repair"
                      data-label="Stop"
                    >
                      <StopIcon />
                    </button>
                  ) : job.state === 'done' ? (
                    <button
                      className="icon-button"
                      onClick={() => onReveal(job.outputPath)}
                      aria-label="Show where the file is"
                      data-label="Show in folder"
                    >
                      <FolderIcon />
                    </button>
                  ) : null}
                </span>
              </div>
              {open ? (
                <>
                  <JobTiming job={job} />
                  <JobLog job={job} />
                </>
              ) : null}
            </div>
          )
        })}
      </div>

      {/*
        The credit, where a repair worked out for itself what the file was.

        This is the one screen that shows a service's answer with no dialog
        ever opened: the row's title and the first line of its log are
        whatever the lookup settled, and on a TheTVDB match that includes the
        episode's own title. The entry in the log carries the attribution as
        text, because the log is copied and saved; this carries the link,
        which is what the licence asks for and what text cannot hold.

        Conditional on the jobs on screen rather than on the whole queue, and
        never on the naming list: a job matched before TheTVDB was unticked
        still shows its answer, and a job the filters are covering shows
        nothing to credit. `visible` is exactly the rows drawn above.
      */}
      {visible.some((job) => job.creditsTvdb) ? <TvdbCredit className="muted" /> : null}
    </>
  )
}
