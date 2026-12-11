import { describe, expect, it } from 'vitest'
import { actionableSelection, pruneSelection, selectThrough } from '@shared/selection.js'

const a1 = { v: 'a1' }
const a2 = { v: 'a2' }
const b1 = { v: 'b1' }

describe('pruneSelection', () => {
  it('drops a changed file the filters now hide', () => {
    const next = pruneSelection(new Set(['a', 'b']), new Map([['a', a1], ['b', b1]]), new Map([['a', a2], ['b', b1]]), new Set(['b']))
    expect([...next]).toEqual(['b'])
  })

  it('keeps a changed file that still passes the filters', () => {
    const selected = new Set(['a'])
    expect(pruneSelection(selected, new Map([['a', a1]]), new Map([['a', a2]]), new Set(['a']))).toBe(selected)
  })

  it('keeps an unchanged file a filter is hiding', () => {
    const selected = new Set(['a'])
    expect(pruneSelection(selected, new Map([['a', a1]]), new Map([['a', a1]]), new Set())).toBe(selected)
  })

  it('treats a file new to the library as changed', () => {
    const next = pruneSelection(new Set(['moved']), new Map(), new Map([['moved', a1]]), new Set())
    expect(next.size).toBe(0)
  })

  it('leaves files missing from the library alone', () => {
    const selected = new Set(['gone'])
    expect(pruneSelection(selected, new Map([['gone', a1]]), new Map(), new Set())).toBe(selected)
  })
})

describe('actionableSelection', () => {
  const inLibrary = (): boolean => true

  it('acts only on the ticks the list is showing', () => {
    // The bug this exists to stop: two files ticked, then a filter that hides
    // both. The screen showed two unticked rows and the toolbar said
    // "2 selected", and Bulk repaired the two films that were not there.
    const picked = new Set(['arrival', 'severance'])
    const onScreen = ['casablanca', 'ghost']
    expect(actionableSelection(picked, onScreen, inLibrary)).toEqual({ paths: [], hidden: 2 })
  })

  it('hands them back in the order the list has them, not the order they were ticked', () => {
    const picked = new Set(['c', 'a'])
    expect(actionableSelection(picked, ['a', 'b', 'c'], inLibrary)).toEqual({ paths: ['a', 'c'], hidden: 0 })
  })

  it('counts the ones a filter is holding back, so the toolbar can say so', () => {
    const picked = new Set(['a', 'b', 'c'])
    expect(actionableSelection(picked, ['a'], inLibrary)).toEqual({ paths: ['a'], hidden: 2 })
  })

  it('does not count a file the library has lost as hidden', () => {
    // A repair that renamed the file, or a scan that no longer finds it: it is
    // gone, and reporting it as "1 hidden" would send the user looking for a
    // row that cannot be shown by widening anything.
    const picked = new Set(['a', 'gone'])
    const known = (path: string): boolean => path !== 'gone'
    expect(actionableSelection(picked, ['a'], known)).toEqual({ paths: ['a'], hidden: 0 })
  })

  it('is empty for an empty selection', () => {
    expect(actionableSelection(new Set(), ['a', 'b'], inLibrary)).toEqual({ paths: [], hidden: 0 })
  })
})

describe('selectThrough', () => {
  const rows = ['a', 'b', 'c', 'd', 'e']

  /** One click, written the way the panel writes it: state in, state out. */
  function click(
    selected: readonly string[],
    anchor: string | undefined,
    on: string,
    shift = false,
    order: readonly string[] = rows
  ): { selected: string[]; anchor: string } {
    const change = selectThrough(order, new Set(selected), anchor, on, shift)
    return { selected: [...change.selected], anchor: change.anchor }
  }

  it('ticks one row, and sets it as where a run would start', () => {
    expect(click([], undefined, 'b')).toEqual({ selected: ['b'], anchor: 'b' })
  })

  it('unticks a row that was already ticked', () => {
    expect(click(['a', 'b'], 'a', 'b')).toEqual({ selected: ['a'], anchor: 'b' })
  })

  it('takes everything between the anchor and the row shift-clicked', () => {
    expect(click(['b'], 'b', 'd', true).selected).toEqual(['b', 'c', 'd'])
  })

  it('takes the run upwards too', () => {
    expect(click(['d'], 'd', 'b', true).selected.sort()).toEqual(['b', 'c', 'd'])
  })

  it('keeps the anchor where it was, so the next shift-click grows the same run', () => {
    const first = click([], undefined, 'b')
    const second = click(first.selected, first.anchor, 'c', true)
    expect(second).toEqual({ selected: ['b', 'c'], anchor: 'b' })
    const third = click(second.selected, second.anchor, 'e', true)
    expect(third.selected).toEqual(['b', 'c', 'd', 'e'])
    expect(third.anchor).toBe('b')
  })

  it('unticks the whole run when the row shift-clicked was ticked', () => {
    // Otherwise a run of three hundred could only be undone by hand.
    const all = click(['a', 'b', 'c', 'd', 'e'], 'a', 'd', true)
    expect(all.selected).toEqual(['e'])
  })

  it('leaves rows outside the run alone', () => {
    expect(click(['a', 'e'], 'b', 'c', true).selected.sort()).toEqual(['a', 'b', 'c', 'e'])
  })

  it('is an ordinary tick when shift is held with nothing to measure from', () => {
    expect(click(['a'], undefined, 'c', true)).toEqual({ selected: ['a', 'c'], anchor: 'c' })
  })

  it('is an ordinary tick when a filter has hidden the anchor', () => {
    // The anchor is not on screen, so there is no run anybody can see.
    expect(click([], 'b', 'd', true, ['a', 'c', 'd'])).toEqual({ selected: ['d'], anchor: 'd' })
  })

  it('reads the run in the order on screen, not the order underneath', () => {
    const upside = ['e', 'd', 'c', 'b', 'a']
    expect(click(['e'], 'e', 'c', true, upside).selected).toEqual(['e', 'd', 'c'])
  })

  it('handles the anchor and the row being the same', () => {
    expect(click(['b'], 'b', 'b', true)).toEqual({ selected: [], anchor: 'b' })
  })

  it('never touches the set it was given', () => {
    const before = new Set(['a'])
    selectThrough(rows, before, 'a', 'c', true)
    expect([...before]).toEqual(['a'])
  })
})
