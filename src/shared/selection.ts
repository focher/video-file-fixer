/**
 * Drop selected files that just changed and no longer pass the filters.
 *
 * Only files whose library entry changed between `before` and `after` are
 * considered: a filter the user turns on does not throw away what they picked,
 * but a file that is re-scanned or repaired into a state the filters hide
 * leaves the selection, so an action over a selection never reaches a row that is no
 * longer on screen for a reason the user did not choose. A file that is new
 * to the library (a repair that moved it to a new path) counts as changed.
 *
 * Returns `selected` itself when nothing is dropped, so a React state update
 * with the result is a no-op.
 */
export function pruneSelection<T>(
  selected: Set<string>,
  before: ReadonlyMap<string, T>,
  after: ReadonlyMap<string, T>,
  visible: ReadonlySet<string>
): Set<string> {
  let next: Set<string> | undefined
  for (const path of selected) {
    const entry = after.get(path)
    // Gone files are dropped elsewhere, with the scan or refresh that lost them.
    if (entry === undefined || entry === before.get(path) || visible.has(path)) continue
    next ??= new Set(selected)
    next.delete(path)
  }
  return next ?? selected
}

/**
 * The selection an action is allowed to touch, and what it is leaving out.
 *
 * Ticks outlive a filter on purpose: pick three files, narrow the list to look
 * at something else, widen it again, and the three are still ticked. But a
 * selection the list is not showing is a selection nobody is looking at, and a
 * action that reaches it acts on files the user cannot see and did not
 * tick on this screen — "2 selected" over a list with nothing ticked in it,
 * and two other films repaired.
 *
 * So the action takes the ticks that are on screen, in the order they are on
 * screen, and the rest are reported separately rather than acted on. Clearing
 * the selection still clears the lot: that is the one control that means every
 * tick, and it says so.
 */
export function actionableSelection(
  selected: ReadonlySet<string>,
  visibleOrder: readonly string[],
  known: (path: string) => boolean
): { paths: string[]; hidden: number } {
  const onScreen = visibleOrder.filter((path) => selected.has(path))
  const shown = new Set(onScreen)
  let hidden = 0
  for (const path of selected) {
    // A path the library no longer holds is gone, not hidden; it is dropped
    // with the scan that lost it and should not be counted against anything.
    if (!shown.has(path) && known(path)) hidden += 1
  }
  return { paths: onScreen, hidden }
}

/**
 * Where the next shift-click measures from, and what it produced.
 *
 * `anchor` is deliberately not always the row just clicked — see
 * `selectThrough`.
 */
export interface SelectionChange<T> {
  /** The new selection, as a fresh set. The one passed in is not touched. */
  selected: Set<T>
  anchor: T
}

/**
 * One click on a row's tick box, with or without shift held.
 *
 * A list of four hundred files where every row is ticked one at a time is a
 * list nobody uses the ticks on. Holding shift takes everything between the
 * last row clicked and this one, the way a file manager has since before any
 * of this.
 *
 * Three decisions worth saying out loud.
 *
 * **The run takes the state the clicked row is moving to.** Shift-clicking an
 * unticked row ticks the whole run; shift-clicking a ticked one unticks it.
 * Always ticking would leave no way to undo a run of three hundred except by
 * hand.
 *
 * **The anchor stays put while the run is extended.** Shift-click further
 * down, then further down again, and the run grows from where it began rather
 * than from wherever the last shift-click landed. Only a plain click moves the
 * anchor.
 *
 * **`order` is the order on screen**, filters and sorting included: "the ones
 * in between" means in between as the person sees them, not in some underlying
 * order they have no view of. An anchor a filter has since hidden is no longer
 * somewhere to measure from, so the shift is ignored rather than guessed at.
 */
export function selectThrough<T>(
  order: readonly T[],
  selected: ReadonlySet<T>,
  anchor: T | undefined,
  clicked: T,
  extend: boolean
): SelectionChange<T> {
  const next = new Set(selected)

  if (extend && anchor !== undefined) {
    const from = order.indexOf(anchor)
    const to = order.indexOf(clicked)
    if (from !== -1 && to !== -1) {
      const ticking = !selected.has(clicked)
      for (let index = Math.min(from, to); index <= Math.max(from, to); index++) {
        if (ticking) next.add(order[index])
        else next.delete(order[index])
      }
      return { selected: next, anchor }
    }
  }

  if (next.has(clicked)) next.delete(clicked)
  else next.add(clicked)
  return { selected: next, anchor: clicked }
}
