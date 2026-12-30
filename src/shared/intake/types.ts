/**
 * One arrival, and where it has got to.
 *
 * An intake item is not a job. A job is one run of ffmpeg; an item is a file's
 * whole passage from appearing in a watch folder to sitting in the library
 * under a name somebody can read — several steps, one of which is a job. It
 * outlives that job, and has to, because the interesting failures happen
 * either side of it: a file nothing can identify never reaches a job, and a
 * file that converts perfectly can still be held afterwards.
 *
 * Kept in the window's memory rather than written down. The passage is minutes
 * long and only means anything while the app is open; what *is* remembered is
 * the much smaller fact of which source files have already been dealt with, so
 * that an arrival left in place — which is what happens to every one of them —
 * is not taken again on the next round.
 */

import type { Finding, MediaFile, MetadataEdit } from '../types.js'
import type { MetadataMatch } from '../metadata/providers/types.js'

export type IntakeStage =
  /** Seen, and not yet known to be finished arriving. */
  | 'waiting'
  /** Working out what film or episode it is. */
  | 'identifying'
  /** A repair job is converting and tagging it in the staging folder. */
  | 'converting'
  /** Reading the converted file back and asking the rules about it. */
  | 'checking'
  /** Moving it into the library. */
  | 'placing'
  /** In the library, under its proper name. */
  | 'done'
  /** Converted, but the rules say no. It is in the hold folder. */
  | 'held'
  /** Something went wrong that is not the file's fault. */
  | 'failed'

export const ACTIVE_STAGES: readonly IntakeStage[] = [
  'waiting',
  'identifying',
  'converting',
  'checking',
  'placing'
]

export function isSettled(stage: IntakeStage): boolean {
  return stage === 'done' || stage === 'held' || stage === 'failed'
}

/**
 * Whether a "dismiss on sight" rule may take this row.
 *
 * Written as the two refusals rather than a list of the five that are
 * allowed, because the refusals are the part with a reason and the list
 * would quietly leave out whatever stage gets added next.
 *
 * `converting`, `checking` and `placing` are work in flight: a rule typed
 * this second is about the next arrival, not about the film half-written to
 * the staging folder, and stopping that mid-way leaves a part file nobody
 * asked for. `done` is already in the library, where there is nothing left
 * to decline.
 *
 * Everything else can go, `held` and `failed` included — and those two are
 * the point. A rule is written *after* somebody has watched the same
 * programme arrive several nights running, by which time its rows are held,
 * so a rule that only reached `waiting` rows appeared to do nothing at all.
 */
export function canBeDismissedByRule(stage: IntakeStage): boolean {
  return stage !== 'converting' && stage !== 'checking' && stage !== 'placing' && stage !== 'done'
}

export interface IntakeNote {
  at: number
  level: 'info' | 'warn' | 'error'
  text: string
}

export interface IntakeItem {
  /** Stable for as long as the app is open; the source path is the identity. */
  id: string
  sourcePath: string
  fileName: string
  /** The folder it was found under. */
  watchRoot: string
  /**
   * When this file was first seen, which is not when it was made.
   *
   * `since` restarts at every stage, so it answers "how long has it been
   * converting" and never "when did this turn up". A list sorted by when
   * things arrived needs the second, and nothing else records it.
   */
  seenAt: number
  stage: IntakeStage
  /** When it entered this stage, for "waiting 3m". */
  since: number
  /** One line about where it is, shown beside the stage. */
  note: string
  /** What it was decided to be, once something said. */
  match?: MetadataMatch
  /**
   * The rest of what the search found, when it could not be certain.
   *
   * A name match is a database's best guess at a release string, and "worth
   * checking" is no use to somebody who cannot see what else was on offer.
   * These are the other answers, kept on the row so the pick can be made —
   * and remade — without going back to the Identify screen and searching
   * again by hand.
   *
   * Absent when there was nothing to choose between: a service that fetched
   * this exact file is not guessing, and a list there would only invite
   * somebody to overrule the one answer in this app that is a fact.
   */
  choices?: MetadataMatch[]
  /**
   * What somebody said this is, on the metadata screen.
   *
   * Separate from `match` because it did not come from a provider and is not
   * a provider's opinion: it is an instruction, it outranks anything looked
   * up, and it carries track edits a match never has. Holding it here rather
   * than writing it anywhere is the point — the source file is never touched,
   * so what was decided has to live with the item until a conversion uses it.
   */
  edit?: MetadataEdit
  /**
   * This conversion was asked for by hand, so the result is parked.
   *
   * An automatic arrival that passes the rules goes into the library. One
   * somebody converted themselves goes to the hold folder either way, because
   * they asked for a file, not for a filing — and because the reason they are
   * doing it by hand is usually that the automatic pass got it wrong.
   */
  byHand?: boolean
  /** What the file will be named, once that is worked out. */
  destination?: string
  /** The repair job doing the conversion, while there is one. */
  jobId?: string
  /** Where the converted file is now — staging, hold, or the library. */
  writtenTo?: string
  /** Why it is held, when it is. */
  heldFor?: string[]
  /** What the rules said about the converted file, for the detail pane. */
  findings?: Finding[]
  /** The converted file as it was read back, for the detail pane. */
  converted?: MediaFile
  /**
   * When somebody said to stop offering this file, if they have.
   *
   * Dismissal is not a stage. It can be done to a file at any point in its
   * passage and it does not replace where that passage had got to — the row
   * keeps its stage, its log and its reasons, and is simply out of the way.
   * It is also the one decision here that outlives the window, because a
   * dismissal that is forgotten on restart is not a dismissal: the file is
   * still sitting in the watch folder and would be taken again.
   */
  dismissedAt?: number
  log: IntakeNote[]
}

/** Whether somebody has said to stop offering this file. */
export function isDismissed(item: IntakeItem): boolean {
  return item.dismissedAt !== undefined
}

/** A short, sortable line for the list. */
export function describeStage(item: IntakeItem): string {
  // Said in front of the stage rather than instead of it: a dismissed file
  // still has somewhere it got to, and the detail pane still shows it.
  if (isDismissed(item)) return 'Dismissed'
  switch (item.stage) {
    case 'waiting':
      return 'Waiting'
    case 'identifying':
      return 'Identifying'
    case 'converting':
      return 'Converting'
    case 'checking':
      return 'Checking'
    case 'placing':
      return 'Placing'
    case 'done':
      return 'Placed'
    case 'held':
      return 'Held'
    case 'failed':
      return 'Failed'
  }
}

/**
 * Whether anything has said what this file is.
 *
 * Either a provider matched it or somebody typed it in, and what was typed
 * wins — that is the rule everywhere else, and it is the same rule here. A
 * title names a film; a series name names an episode. Without one of the two
 * there is nothing to name a converted file by, so there is nothing to
 * convert.
 */
export function isIdentified(item: IntakeItem): boolean {
  const tags = item.edit?.tags
  return item.match != null || (tags?.title ?? '') !== '' || (tags?.show ?? '') !== ''
}

export function noted(item: IntakeItem, level: IntakeNote['level'], text: string): IntakeItem {
  // Capped: a file that cannot be identified is looked at every round, and an
  // unbounded log of that is a memory leak with a timer attached.
  const log = [...item.log, { at: Date.now(), level, text }].slice(-60)
  return { ...item, log }
}

export function moveTo(item: IntakeItem, stage: IntakeStage, note: string): IntakeItem {
  // The timestamp only restarts on a real change of stage, so "waiting 4m"
  // means four minutes of waiting rather than four seconds since the last
  // round said the same thing again.
  const since = item.stage === stage ? item.since : Date.now()
  const moved = { ...item, stage, since, note }
  return item.stage === stage && item.note === note ? moved : noted(moved, 'info', note)
}
