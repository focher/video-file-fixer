/**
 * Where a block being carried would land.
 *
 * Kept apart from the drawing so the decisions in it can be checked without a
 * page. There are three, and each of them is about a gesture being imprecise:
 *
 * - **Only a box the pointer is inside counts.** Reordering a queue can snap
 *   to the nearest end, because every place in that gesture is a place in the
 *   same list. Here, letting go over the palette or off the panel has to mean
 *   nowhere: there is no target to guess at, and guessing one would add a
 *   condition every time somebody changed their mind halfway.
 * - **A condition beats the zone around it.** It sits inside the zone, so both
 *   boxes match, and the condition is the more specific answer — it says where
 *   in the list as well as which list.
 * - **Above a condition's middle is before it, below is after.** An insertion
 *   point is a gap, not a block, and the bottom half of the last condition is
 *   the only way to reach the end of a list that is full of them.
 */

export type DropZone = 'when' | 'fix'

/** One box something can be dropped into, as the page has it laid out. */
export interface DropBox {
  zone: DropZone
  /** Set when the box is a single condition rather than the whole zone. */
  index?: number
  left: number
  right: number
  top: number
  bottom: number
}

/** Where a drop would go. */
export interface DropTarget {
  zone: DropZone
  /** The gap to insert at, counted in conditions. Undefined is the end. */
  at?: number
}

export function dropUnder(boxes: readonly DropBox[], x: number, y: number): DropTarget | undefined {
  const inside = boxes.filter((box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)
  if (inside.length === 0) return undefined

  const condition = inside.find((box) => box.index !== undefined)
  if (condition?.index !== undefined) {
    const middle = (condition.top + condition.bottom) / 2
    return { zone: condition.zone, at: y < middle ? condition.index : condition.index + 1 }
  }
  return { zone: inside[0].zone }
}

/**
 * How far a press has to travel before it counts as carrying something.
 *
 * Every palette item is a button as well as a drag source, so a press that
 * goes nowhere must stay a click. Four pixels is about the slop a hand puts
 * into a deliberate click, and well under the shortest drag worth starting.
 */
export const DRAG_SLOP = 4

export function movedEnough(fromX: number, fromY: number, x: number, y: number): boolean {
  return Math.abs(x - fromX) >= DRAG_SLOP || Math.abs(y - fromY) >= DRAG_SLOP
}
