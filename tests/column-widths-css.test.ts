/**
 * What the lists do when the window is too narrow for them.
 *
 * Every flexible track was `minmax(0, …fr)`, which says a column may shrink
 * to nothing, and in a small window they did. Measured at a 760px window: the
 * Proposed action column came out 96px holding a 129px heading, so the words
 * ran out of their own cell and across the heading beside it — the reported
 * "column names are corruptly displayed". A scrollbar appeared at the same
 * time, from those few overflowing pixels, which made it look as though the
 * list could be scrolled back into shape. It could not: the row was still
 * exactly as wide as the panel, so there was nothing to scroll to, and all
 * the scrollbar did was advertise the squeeze.
 *
 * Two rules together fix it, and they only work together:
 *
 * - a floor on each flexible track, so columns stop shrinking;
 * - `min-width: min-content` on the row, so the row itself grows to the width
 *   its tracks now insist on. Without it the tracks overflow the row's box
 *   and the backgrounds and borders stop halfway across.
 *
 * `min-content` rather than a total written down here, because a dragged
 * column is a fixed width on the track and is counted automatically — a
 * number in this file would be a second copy of the layout to keep in step.
 *
 * Assertions against the stylesheet, because that is where the whole of it
 * lives. There is no component to render and no arithmetic to call: the bug
 * was four characters in a track definition.
 */

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

let css: string

beforeAll(async () => {
  css = await readFile(fileURLToPath(new URL('../src/renderer/src/styles.css', import.meta.url)), 'utf8')
})

/** Every `grid-template-columns` belonging to a list whose columns can be dragged. */
function resizableGrids(text: string): string[] {
  const out: string[] = []
  const pattern = /grid-template-columns:\s*([^;]*var\(--col-[^;]*)/g
  for (const found of text.matchAll(pattern)) out.push(found[1]!.replace(/\s+/g, ' ').trim())
  return out
}

describe('the lists that can be resized', () => {
  it('has every one of them read its dragged widths', () => {
    // Four: the library and the queue at both window sizes, plus arrivals.
    expect(resizableGrids(css).length).toBeGreaterThanOrEqual(6)
  })

  it('never lets a flexible column shrink to nothing', () => {
    const squashable = resizableGrids(css).filter((grid) => grid.includes('minmax(0,'))
    expect(squashable).toEqual([])
  })

  it('gives every flexible column a floor in pixels', () => {
    for (const grid of resizableGrids(css)) {
      for (const track of grid.matchAll(/minmax\(([^,]+),/g)) {
        expect(track[1]!.trim()).toMatch(/^\d+px$/)
      }
    }
  })

  it('lets the row grow past the panel so the scrollbar has something to scroll', () => {
    // On the two grid owners: `.row` serves the library and arrivals alike.
    expect(css).toMatch(/\.row \{[^}]*min-width: min-content/s)
    expect(css).toMatch(/\.job \{[^}]*min-width: min-content/s)
  })

  it('keeps the dragged widths in the narrow-window rules too', () => {
    // The queue's narrow rule was written as bare widths, so under 1120px a
    // dragged column snapped back and could not be dragged at all.
    const narrow = css.slice(css.indexOf('@media (max-width: 1120px)'))
    for (const found of narrow.matchAll(/\.job \{\s*[^}]*grid-template-columns:([^;]+);/g)) {
      expect(found[1]).toContain('var(--col-0')
      expect(found[1]).toContain('var(--col-4')
    }
  })
})

describe('a heading with no room left', () => {
  it('clips the label rather than the cell, so the drag handle survives', () => {
    // `.head` holds its handle outside its own box; hiding the cell's
    // overflow would hide the handle and the column could never come back.
    expect(css).not.toMatch(/\.head \{[^}]*overflow: hidden/s)
    expect(css).toMatch(/\.head > \.sortable,[\s\S]{0,160}text-overflow: ellipsis/)
  })
})
