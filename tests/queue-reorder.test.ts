/**
 * Reordering the queue by dragging a row's handle.
 *
 * This did not work on Windows at all. Holding the handle started a drag and
 * no row would ever accept it — the cursor sat on the no-entry symbol until
 * you let go — while the same code worked perfectly on macOS and in a plain
 * browser. The cause is in the window configuration rather than in the
 * component:
 *
 *   > Disabling it is required to use HTML5 drag and drop on the frontend on
 *   > Windows since we replace the drag drop handler of WebView2.
 *   — Tauri's documentation for `dragDropEnabled`
 *
 * The app needs that handler, because it is what turns files dragged in from
 * Explorer into paths it can read. So the choice was never "which of these
 * two features" — it was to stop using HTML5 drag and drop for the one
 * gesture that is entirely inside the page. Pointer events are not
 * intercepted by any of it and work the same on all three platforms, and on a
 * touchscreen as well.
 *
 * Two things are checked here, in the two ways this project can check them:
 * the decision the gesture makes, which is a pure function and is tested as
 * one, and the constraint itself, which is a fact about two source files —
 * the same approach `window-drag.test.ts` takes to the same class of problem.
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { placeUnder, type WaitingRow } from '@shared/jobs.js'

const root = fileURLToPath(new URL('..', import.meta.url))

/** Three waiting rows, 40 tall, with a 10-pixel gap between them. */
const ROWS: WaitingRow[] = [
  { place: 0, top: 100, bottom: 140 },
  { place: 1, top: 150, bottom: 190 },
  { place: 2, top: 200, bottom: 240 }
]

describe('which place a reordering gesture is pointing at', () => {
  it('is the row the pointer is inside', () => {
    expect(placeUnder(ROWS, 120)).toBe(0)
    expect(placeUnder(ROWS, 170)).toBe(1)
    expect(placeUnder(ROWS, 220)).toBe(2)
  })

  it('counts the edges of a row as that row', () => {
    expect(placeUnder(ROWS, 150)).toBe(1)
    expect(placeUnder(ROWS, 190)).toBe(1)
  })

  /*
   * The gap a border or a margin leaves is a few pixels wide and is crossed
   * by every drag. Answering "nowhere" there would make the handle go dead
   * for a moment in each row, which reads as the drag having broken.
   */
  it('gives the gap between two rows to the row above it', () => {
    expect(placeUnder(ROWS, 145)).toBe(0)
    expect(placeUnder(ROWS, 195)).toBe(1)
  })

  /*
   * Carrying a row up past the top of the list is somebody saying "first",
   * unmistakably. A gesture that overshoots by ten pixels must not be a
   * gesture that did nothing.
   */
  it('takes an overshoot at either end as the nearest end', () => {
    expect(placeUnder(ROWS, 0)).toBe(0)
    expect(placeUnder(ROWS, 99)).toBe(0)
    expect(placeUnder(ROWS, 10_000)).toBe(2)
  })

  it('reads the rows in the order they are on screen, not the order it is given them', () => {
    expect(placeUnder([...ROWS].reverse(), 120)).toBe(0)
    expect(placeUnder([...ROWS].reverse(), 10_000)).toBe(2)
  })

  it('has no answer when nothing is waiting', () => {
    expect(placeUnder([], 120)).toBeUndefined()
  })
})

describe('the gesture the queue actually uses', () => {
  /*
   * The configuration half of the constraint. If `dragDropEnabled` is ever
   * turned off, dragging files in from a file manager stops working — and
   * this test should be read, and the queue could then use either mechanism.
   */
  it('keeps the drag-drop handler that makes files dropped on the window arrive as paths', async () => {
    const config = JSON.parse(await readFile(join(root, 'src-tauri/tauri.conf.json'), 'utf8')) as {
      app: { windows: { dragDropEnabled?: boolean }[] }
    }
    expect(config.app.windows[0].dragDropEnabled).toBe(true)
  })

  /*
   * And so, given the above, the queue cannot be reordered with HTML5 drag
   * and drop. This is the assertion that would have caught the bug: the
   * component was correct by every ordinary reading, and wrong only because
   * of where it runs.
   */
  it('reorders with pointer events rather than HTML5 drag and drop', async () => {
    const source = await readFile(join(root, 'src/renderer/src/components/JobsPanel.tsx'), 'utf8')

    expect(source).toContain('onPointerDown')
    expect(source).toContain('setPointerCapture')
    // The ones WebView2's replaced handler never delivers.
    expect(source).not.toMatch(/onDragOver|onDragStart|onDrop\b|dataTransfer/)
    expect(source).not.toMatch(/\bdraggable[={]/)
  })
})
