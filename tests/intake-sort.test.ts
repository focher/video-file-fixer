/**
 * Ordering the arrivals list.
 *
 * Two of the five columns do something a reader would not assume, and both
 * are asserted here rather than left to be discovered.
 *
 * **Stage** sorts by the order the stages happen in, not alphabetically.
 * "Checking before Converting before Done" is an accident of the alphabet and
 * tells nobody anything.
 *
 * **Time** is not a second way of sorting by Date. Date orders by the whole
 * instant; Time orders by the time of day across every day in the list, which
 * is the question a column of clock times is read for.
 */

import { describe, expect, it } from 'vitest'
import {
  DEFAULT_INTAKE_SORT,
  FIRST_INTAKE_DIRECTION,
  nextIntakeSort,
  sortArrivals,
  timeOfDay,
  type IntakeSortKey
} from '@shared/intake/sort.js'
import type { IntakeItem, IntakeStage } from '@shared/intake/types.js'

/** An hour and minute of a given day, in local time — what the column shows. */
function at(day: number, hour: number, minute = 0): number {
  return new Date(2026, 0, day, hour, minute, 0, 0).getTime()
}

function item(patch: Partial<IntakeItem> & { sourcePath: string }): IntakeItem {
  return {
    id: patch.sourcePath,
    fileName: patch.sourcePath.split('/').pop() ?? patch.sourcePath,
    watchRoot: '/downloads',
    seenAt: at(1, 12),
    stage: 'waiting' as IntakeStage,
    since: at(1, 12),
    note: '',
    log: [],
    ...patch
  }
}

const names = (items: readonly IntakeItem[]): string[] => items.map((one) => one.fileName)

describe('ordering the arrivals list', () => {
  it('sorts the stage column by the order the stages happen in', () => {
    const items = [
      item({ sourcePath: '/d/done.mkv', stage: 'done' }),
      item({ sourcePath: '/d/waiting.mkv', stage: 'waiting' }),
      item({ sourcePath: '/d/converting.mkv', stage: 'converting' })
    ]
    expect(names(sortArrivals(items, { key: 'stage', direction: 'asc' }))).toEqual([
      'waiting.mkv',
      'converting.mkv',
      'done.mkv'
    ])
  })

  it('puts the dismissed past the last stage, rather than among them', () => {
    const items = [
      item({ sourcePath: '/d/dismissed.mkv', stage: 'waiting', dismissedAt: at(1, 9) }),
      item({ sourcePath: '/d/failed.mkv', stage: 'failed' }),
      item({ sourcePath: '/d/waiting.mkv', stage: 'waiting' })
    ]
    expect(names(sortArrivals(items, { key: 'stage', direction: 'asc' }))).toEqual([
      'waiting.mkv',
      'failed.mkv',
      'dismissed.mkv'
    ])
  })

  it('sorts by file name without regard to case', () => {
    const items = [
      item({ sourcePath: '/d/zulu.mkv' }),
      item({ sourcePath: '/d/Alpha.mkv' }),
      item({ sourcePath: '/d/mike.mkv' })
    ]
    expect(names(sortArrivals(items, { key: 'name', direction: 'asc' }))).toEqual([
      'Alpha.mkv',
      'mike.mkv',
      'zulu.mkv'
    ])
  })

  it('sorts episode 10 after episode 9, not after episode 1', () => {
    const items = ['S01E11', 'S01E02', 'S01E10', 'S01E01', 'S01E09'].map((number) =>
      item({ sourcePath: `/d/Barney Miller - ${number}.mkv` })
    )
    expect(names(sortArrivals(items, { key: 'name', direction: 'asc' }))).toEqual([
      'Barney Miller - S01E01.mkv',
      'Barney Miller - S01E02.mkv',
      'Barney Miller - S01E09.mkv',
      'Barney Miller - S01E10.mkv',
      'Barney Miller - S01E11.mkv'
    ])
  })

  it('sorts by what happened', () => {
    const items = [
      item({ sourcePath: '/d/b.mkv', note: 'Waiting for it to stop changing.' }),
      item({ sourcePath: '/d/a.mkv', note: 'Already in the right shape.' })
    ]
    expect(names(sortArrivals(items, { key: 'note', direction: 'asc' }))).toEqual(['a.mkv', 'b.mkv'])
  })

  it('sorts by date as one instant, newest first', () => {
    const items = [
      item({ sourcePath: '/d/older.mkv', seenAt: at(1, 23) }),
      item({ sourcePath: '/d/newer.mkv', seenAt: at(2, 1) })
    ]
    expect(names(sortArrivals(items, { key: 'date', direction: 'desc' }))).toEqual(['newer.mkv', 'older.mkv'])
  })

  /*
   * The distinction worth having a test for. By date these two are a long way
   * apart and in one order; by time of day they are two hours apart and in
   * the other.
   */
  it('sorts by time of day across every day in the list', () => {
    const items = [
      item({ sourcePath: '/d/late.mkv', seenAt: at(1, 23) }),
      item({ sourcePath: '/d/early.mkv', seenAt: at(9, 1) })
    ]
    expect(names(sortArrivals(items, { key: 'time', direction: 'asc' }))).toEqual(['early.mkv', 'late.mkv'])
    expect(names(sortArrivals(items, { key: 'date', direction: 'asc' }))).toEqual(['late.mkv', 'early.mkv'])
  })

  it('reads the time of day off the local clock, as the column does', () => {
    expect(timeOfDay(at(4, 7, 30))).toBe(7 * 3600 + 30 * 60)
  })

  /*
   * Two rows that tie must not swap places between renders. Without the
   * fallback, the order of equal keys is whatever the sort happened to do,
   * and a list that re-sorts on every update shuffles under the pointer.
   */
  it('breaks a tie by path, so equal rows never shuffle', () => {
    const items = [
      item({ sourcePath: '/d/b.mkv', fileName: 'same.mkv', seenAt: at(1, 12) }),
      item({ sourcePath: '/d/a.mkv', fileName: 'same.mkv', seenAt: at(1, 12) })
    ]
    const once = sortArrivals(items, { key: 'date', direction: 'desc' }).map((one) => one.sourcePath)
    const again = sortArrivals([...items].reverse(), { key: 'date', direction: 'desc' }).map(
      (one) => one.sourcePath
    )
    expect(once).toEqual(['/d/a.mkv', '/d/b.mkv'])
    expect(again).toEqual(once)
  })
})

describe('clicking a heading', () => {
  it('starts a new column at the end somebody wants first', () => {
    const keys: IntakeSortKey[] = ['stage', 'name', 'note', 'date', 'time']
    for (const key of keys) {
      expect(nextIntakeSort({ key: 'stage', direction: 'asc' }, key === 'stage' ? 'name' : key)).toEqual({
        key: key === 'stage' ? 'name' : key,
        direction: FIRST_INTAKE_DIRECTION[key === 'stage' ? 'name' : key]
      })
    }
    // Nobody clicks "Date" to see the oldest arrival in the list.
    expect(FIRST_INTAKE_DIRECTION.date).toBe('desc')
  })

  it('flips the column that is already sorted', () => {
    expect(nextIntakeSort({ key: 'name', direction: 'asc' }, 'name')).toEqual({ key: 'name', direction: 'desc' })
    expect(nextIntakeSort({ key: 'name', direction: 'desc' }, 'name')).toEqual({ key: 'name', direction: 'asc' })
  })

  it('starts the list newest first', () => {
    expect(DEFAULT_INTAKE_SORT).toEqual({ key: 'date', direction: 'desc' })
  })
})
