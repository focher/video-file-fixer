/**
 * Ordering the arrivals list.
 *
 * The library list has had sortable columns since the first version and this
 * one has not, which made it the one list in the app where finding a row meant
 * reading all of them. The same shape as `shared/sort.ts`, deliberately: a
 * decorated copy, a stable tie-break, and a first click that lands on the end
 * of each column somebody actually wants.
 *
 * Two of the five need saying.
 *
 * **Stage** does not sort alphabetically. "Checking" before "Converting"
 * before "Done" is an accident of the alphabet; what a person scanning this
 * list wants is the order the stages happen in, so that is the order — with
 * everything dismissed at the far end, because a dismissed row is not a stage
 * of anything.
 *
 * **Date and Time** are one timestamp shown as two columns, and they are not
 * two ways of sorting the same thing. Date orders by the whole instant, which
 * is the ordinary "newest first". Time orders by the time of day across every
 * day in the list, which answers a different and real question: what arrives
 * overnight, and what arrives while somebody is watching.
 */

import type { IntakeItem, IntakeStage } from './types.js'
import { compareNames } from '../natural-order.js'
import { isDismissed } from './types.js'

export type IntakeSortKey = 'stage' | 'name' | 'note' | 'date' | 'time'
export type SortDirection = 'asc' | 'desc'

export interface IntakeSortState {
  key: IntakeSortKey
  direction: SortDirection
}

/** Newest first, which is what a list of arrivals is read as. */
export const DEFAULT_INTAKE_SORT: IntakeSortState = { key: 'date', direction: 'desc' }

/**
 * What a first click on each column should mean.
 *
 * Text reads A→Z. Nobody clicks "Date" to see the oldest arrival first.
 */
export const FIRST_INTAKE_DIRECTION: Record<IntakeSortKey, SortDirection> = {
  stage: 'asc',
  name: 'asc',
  note: 'asc',
  date: 'desc',
  time: 'asc'
}

/** The order the stages happen in, which is the order they sort in. */
const STAGE_ORDER: readonly IntakeStage[] = [
  'waiting',
  'identifying',
  'converting',
  'checking',
  'placing',
  'done',
  'held',
  'failed'
]

/** Seconds since midnight, locally — the same clock the Time column shows. */
export function timeOfDay(at: number): number {
  const when = new Date(at)
  return when.getHours() * 3600 + when.getMinutes() * 60 + when.getSeconds()
}

function keyFor(item: IntakeItem, key: IntakeSortKey): string | number {
  switch (key) {
    case 'stage':
      // Dismissed rows are not at a stage, so they go past the last of them
      // rather than being interleaved by whatever stage they were left at.
      return isDismissed(item) ? STAGE_ORDER.length : STAGE_ORDER.indexOf(item.stage)
    case 'note':
      return item.note.toLowerCase()
    case 'date':
      return item.seenAt
    case 'time':
      return timeOfDay(item.seenAt)
    case 'name':
    default:
      return item.fileName.toLowerCase()
  }
}

/**
 * The list in order.
 *
 * Ties fall back to the source path, so two files that sort the same are
 * always in the same order and a row never swaps places with its neighbour
 * between two renders of the same list.
 */
export function sortArrivals(items: readonly IntakeItem[], sort: IntakeSortState): IntakeItem[] {
  const sign = sort.direction === 'desc' ? -1 : 1
  return items
    .map((item) => ({ item, key: keyFor(item, sort.key), path: item.sourcePath }))
    .sort((a, b) => {
      const comparison =
        typeof a.key === 'number' && typeof b.key === 'number'
          ? a.key - b.key
          : compareNames(String(a.key), String(b.key))
      if (comparison !== 0) return comparison * sign
      return compareNames(a.path, b.path)
    })
    .map((entry) => entry.item)
}

/** Clicking a column: the same column flips, a new one starts at its natural end. */
export function nextIntakeSort(current: IntakeSortState, key: IntakeSortKey): IntakeSortState {
  if (current.key !== key) return { key, direction: FIRST_INTAKE_DIRECTION[key] }
  return { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
}
