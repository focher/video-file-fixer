/**
 * The question asked before a repair that re-encodes video.
 *
 * It replaces a `window.confirm` that said only what would happen, and it asks
 * the one thing that confirm could not: **where the repaired files go.** The
 * standing answer lives in Settings, and for most work that is right. A
 * re-encode is the one repair where it often is not — it takes hours, it is
 * not lossless, and the sensible thing is frequently to write it somewhere
 * with room, or somewhere it can be watched before it goes near the library.
 * Asking months earlier in Settings is the wrong moment; this is the right
 * one, and the choice lasts exactly as long as this run.
 *
 * A single file asks too: a re-encode used to start from one click with no
 * question at all, and the destination it would have used was whatever
 * Settings happened to say.
 *
 * It is also where Repair's own options live. Repair runs each file in its
 * own mode; here it can instead be held to the lossless fixes, or allowed to
 * re-encode. Opened on purpose from Actions → Repair, and on its own whenever
 * the run would re-encode something.
 */

import { useEffect, useRef, useState } from 'react'
import type { AppSettings, OutputOverride, RepairMode } from '@shared/types.js'
import { repairOutcomes, type RepairSummary } from '@shared/bulk.js'
import { describeDestination, destinationProblem, withOutput } from '@shared/plex/destination.js'
import { shortenPath } from '../format.js'

/**
 * How to run the repair, in the order it is offered. `undefined` is each
 * file's own mode; the other two are the two ways to override it for this run.
 */
const WAYS: readonly { mode: RepairMode | undefined; label: string; hint: string }[] = [
  { mode: undefined, label: "Each file's own mode", hint: "Its override, its folder's, or the default in Settings." },
  { mode: 'safe-remux', label: 'Lossless fixes only', hint: 'A file that needs a re-encode is skipped, not re-encoded.' },
  { mode: 'force-transcode', label: 'Allow a re-encode', hint: 'Re-encode video only where a remux cannot fix the file.' }
]

/** What the picker offers, in the order it offers it. */
type Choice = 'settings' | 'in-place' | 'sibling' | 'folder'

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`

/** The standing setting, named the way the picker names the same thing. */
function settingsLabel(settings: AppSettings): string {
  switch (settings.outputPlacement) {
    case 'in-place':
      return 'replace each original'
    case 'output-dir':
      return settings.outputDirectory.trim().length > 0
        ? `into ${shortenPath(settings.outputDirectory, 2)}`
        : 'into a separate folder — not set'
    case 'sibling':
    default:
      return 'beside each original'
  }
}

export default function RepairDialog({
  summarize,
  total,
  initialMode,
  settings,
  mayRename,
  onClose,
  onConfirm
}: {
  /** What the run would do to each file, if it were run in `mode`. Asked again whenever the choice changes. */
  summarize: (mode?: RepairMode) => RepairSummary
  total: number
  /** The way to run it to begin with; `undefined` is each file's own mode. */
  initialMode?: RepairMode
  settings: AppSettings
  /** Whether a naming pattern is set, which changes what "nothing to do" means. */
  mayRename: boolean
  onClose: () => void
  /** `undefined` means "whatever Settings says", unchanged. */
  onConfirm: (output: OutputOverride | undefined, mode: RepairMode | undefined) => void
}): React.JSX.Element {
  const [way, setWay] = useState<RepairMode | undefined>(initialMode)
  const [choice, setChoice] = useState<Choice>('settings')
  const [folder, setFolder] = useState('')
  const start = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    start.current?.focus()
  }, [])

  const override: OutputOverride | undefined =
    choice === 'settings'
      ? undefined
      : choice === 'folder'
        ? { placement: 'output-dir', directory: folder }
        : { placement: choice }

  const problem = override ? destinationProblem(override) : undefined
  // Described through the same function that describes the standing setting,
  // so the sentence under the picker cannot disagree with what will happen.
  const destination = describeDestination(withOutput(settings, override))

  const pickFolder = async (): Promise<void> => {
    const picked = await window.videofilefixer.dialog.pickDirectory()
    if (picked) {
      setFolder(picked)
      setChoice('folder')
    }
  }

  // Worked out again for the way chosen, so the sentences below always
  // describe the run that Start will begin and not the one before.
  const summary = summarize(way)
  const lines = repairOutcomes(summary, mayRename)

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="dialog repair-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Start repair"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2>
          Repair {plural(total, 'file', 'files')}?
        </h2>

        <h4 className="block-heading">How to repair</h4>
        <div className="repair-way">
          {WAYS.map((option) => (
            <label key={option.mode ?? 'own'}>
              <input
                type="radio"
                name="repair-way"
                checked={way === option.mode}
                onChange={() => setWay(option.mode)}
              />
              <span>
                {option.label} — <span className="muted">{option.hint}</span>
              </span>
            </label>
          ))}
        </div>

        <ul className="repair-outcomes">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>

        <h4 className="block-heading">Where the repaired files go</h4>
        <div className="repair-destination">
          <label>
            <input
              type="radio"
              name="destination"
              checked={choice === 'settings'}
              onChange={() => setChoice('settings')}
            />
            <span>
              As Settings says — {settingsLabel(settings)}
            </span>
          </label>
          <label>
            <input
              type="radio"
              name="destination"
              checked={choice === 'sibling'}
              onChange={() => setChoice('sibling')}
            />
            <span>
              Beside each original, as <code>{`name${settings.outputSuffix}`}</code>
            </span>
          </label>
          <label>
            <input
              type="radio"
              name="destination"
              checked={choice === 'in-place'}
              onChange={() => setChoice('in-place')}
            />
            <span>Replace each original</span>
          </label>
          <label>
            <input
              type="radio"
              name="destination"
              checked={choice === 'folder'}
              onChange={() => setChoice('folder')}
            />
            <span>Into a folder chosen now</span>
          </label>
          <div className="control inline repair-folder">
            <input type="text" value={folder} readOnly placeholder="No folder chosen" />
            <button onClick={() => void pickFolder()}>Choose…</button>
          </div>
        </div>

        <p className="block-note">{problem ?? destination}</p>
        <p className="block-note">
          This run only. Settings is not changed.
        </p>

        <div className="about-actions">
          <span className="spacer" />
          <button ref={start} onClick={onClose}>
            Cancel
          </button>
          {/*
            This dialog only opens when something is going to be re-encoded,
            which is the slow, lossy, hard-to-undo repair. Orange is what the
            rest of the app uses for exactly that: not a refusal, a warning.
          */}
          <button
            className={`primary${summary.reencode > 0 ? ' caution' : ''}`}
            disabled={problem != null} onClick={() => onConfirm(override, way)}
          >
            Start
          </button>
        </div>
      </div>
    </div>
  )
}
