/**
 * Building a rule by dragging, on Windows as well as everywhere else.
 *
 * The block editor had the same bug the queue's reordering had, for the same
 * reason: Tauri replaces WebView2's drag-drop handler so that files dragged in
 * from Explorer arrive as paths, and the documented cost is the whole of HTML5
 * drag and drop inside the page. The gesture starts, no target ever accepts
 * it, and the cursor sits on the no-entry symbol until you let go.
 *
 * The queue was converted to pointer events in 0.7.2. This is the rest of it.
 *
 * Two things are checked, in the two ways this project can check them: the
 * decision the gesture makes, which is a pure function and is tested as one,
 * and the constraint itself, which is a fact about a source file — the way
 * `window-drag.test.ts` and `queue-reorder.test.ts` handle the same class of
 * problem.
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DRAG_SLOP, dropUnder, movedEnough, type DropBox } from '@shared/blocks-drag.js'

const root = fileURLToPath(new URL('..', import.meta.url))

/**
 * The panel as the page lays it out: a `when` zone on the left holding two
 * conditions 30 tall, a `fix` zone below it, and the palette off to the right
 * where nothing may be dropped.
 */
const WHEN: DropBox = { zone: 'when', left: 0, right: 400, top: 100, bottom: 200 }
const FIRST: DropBox = { zone: 'when', index: 0, left: 10, right: 390, top: 110, bottom: 140 }
const SECOND: DropBox = { zone: 'when', index: 1, left: 10, right: 390, top: 150, bottom: 180 }
const FIX: DropBox = { zone: 'fix', left: 0, right: 400, top: 240, bottom: 320 }
const BOXES = [WHEN, FIRST, SECOND, FIX]

describe('where a carried block would land', () => {
  it('is the zone the pointer is inside', () => {
    expect(dropUnder(BOXES, 200, 280)).toEqual({ zone: 'fix' })
  })

  it('lands at the end of a zone when the pointer is on the zone itself', () => {
    // The padding below the last condition. No condition claims it, so the
    // answer is the list rather than a place in it.
    expect(dropUnder(BOXES, 200, 195)).toEqual({ zone: 'when' })
  })

  /*
   * A condition sits inside its zone, so both boxes match. The condition is
   * the more specific answer: it says where in the list as well as which
   * list. The old drag-and-drop code got this by stopping the event from
   * reaching the zone's handler; here it is just a rule.
   */
  it('prefers a condition to the zone around it', () => {
    expect(dropUnder(BOXES, 200, 120)).toEqual({ zone: 'when', at: 0 })
  })

  /*
   * An insertion point is a gap, not a block. Without the midpoint there is
   * no way at all to reach the end of a list that is full of conditions,
   * because every pixel of the zone is covered by one of them.
   */
  it('reads the top half of a condition as before it and the bottom half as after', () => {
    expect(dropUnder(BOXES, 200, 112)).toEqual({ zone: 'when', at: 0 })
    expect(dropUnder(BOXES, 200, 138)).toEqual({ zone: 'when', at: 1 })
    expect(dropUnder(BOXES, 200, 152)).toEqual({ zone: 'when', at: 1 })
    expect(dropUnder(BOXES, 200, 178)).toEqual({ zone: 'when', at: 2 })
  })

  /*
   * Unlike reordering a queue, which can snap to the nearest end because
   * every place in that gesture is a place in the same list, letting go over
   * the palette or off the panel has to mean nowhere. There is no target to
   * guess at, and guessing one would add a condition every time somebody
   * thought better of it halfway.
   */
  it('has no answer anywhere outside a zone', () => {
    expect(dropUnder(BOXES, 700, 120)).toBeUndefined()
    expect(dropUnder(BOXES, 200, 20)).toBeUndefined()
    expect(dropUnder(BOXES, 200, 220)).toBeUndefined()
    expect(dropUnder(BOXES, 200, 400)).toBeUndefined()
  })

  it('has no answer when there is nothing on screen to drop into', () => {
    expect(dropUnder([], 200, 120)).toBeUndefined()
  })

  it('counts the edge of a zone as inside it', () => {
    expect(dropUnder([WHEN], 0, 100)).toEqual({ zone: 'when' })
    expect(dropUnder([WHEN], 400, 200)).toEqual({ zone: 'when' })
  })
})

/*
 * Every palette item is a button as well as a drag source, so a press that
 * goes nowhere has to stay a click — otherwise the hand that wobbles two
 * pixels during a click gets a drag that lands nowhere and adds nothing.
 */
describe('when a press becomes a drag', () => {
  it('is not one until it has travelled', () => {
    expect(movedEnough(100, 100, 100, 100)).toBe(false)
    expect(movedEnough(100, 100, 102, 101)).toBe(false)
  })

  it('is one in whichever direction it moved', () => {
    expect(movedEnough(100, 100, 100 + DRAG_SLOP, 100)).toBe(true)
    expect(movedEnough(100, 100, 100, 100 - DRAG_SLOP)).toBe(true)
    expect(movedEnough(100, 100, 100 - DRAG_SLOP, 100)).toBe(true)
  })
})

describe('the gesture the block editor actually uses', () => {
  it('carries blocks with pointer events rather than HTML5 drag and drop', async () => {
    const source = await readFile(join(root, 'src/renderer/src/components/RuleBlocks.tsx'), 'utf8')

    expect(source).toContain('onPointerDown')
    expect(source).toContain('setPointerCapture')
    // The ones WebView2's replaced handler never delivers.
    expect(source).not.toMatch(/onDragOver|onDragStart|onDragLeave|onDrop\b|dataTransfer/)
    expect(source).not.toMatch(/\bdraggable[={]/)
  })

  /*
   * Pointer events draw nothing by themselves: no drag image, no drop
   * cursor. Without something following the cursor and something marking the
   * gap, the gesture is invisible while it is happening.
   */
  it('draws what is being carried and where it would go', async () => {
    const source = await readFile(join(root, 'src/renderer/src/components/RuleBlocks.tsx'), 'utf8')
    const css = await readFile(join(root, 'src/renderer/src/styles.css'), 'utf8')

    expect(source).toContain('block-ghost')
    expect(source).toContain('block-gap')
    expect(css).toMatch(/^\.block-ghost \{$/m)
    expect(css).toMatch(/^\.block-gap \{$/m)
    // The ghost must never become its own drop target. Its own rule, not the
    // rest of the stylesheet, which has `pointer-events: none` elsewhere.
    const ghost = css.slice(css.indexOf('.block-ghost {'))
    expect(ghost.slice(0, ghost.indexOf('}'))).toMatch(/pointer-events:\s*none/)
  })

  /*
   * The click that follows a captured pointer is delivered to the element
   * that captured it, however far away the release happened. Without this,
   * dragging a subject out of the palette would add it twice: once where it
   * was dropped, and once more at the end.
   */
  it('does not also count a completed drag as a click on the palette item', async () => {
    const source = await readFile(join(root, 'src/renderer/src/components/RuleBlocks.tsx'), 'utf8')
    expect(source).toMatch(/dragged\.current/)
    expect(source).toContain('clicked(')
  })

  /*
   * The handle, not the whole block. A condition is full of things to click
   * into and type in, and a press anywhere on it would fight with all of
   * them.
   */
  it('puts the gesture on the handle, and leaves a keyboard a way to do it', async () => {
    const source = await readFile(join(root, 'src/renderer/src/components/RuleBlocks.tsx'), 'utf8')
    const grip = source.slice(source.indexOf('className="block-grip"'))

    expect(grip).toContain('{...grip}')
    expect(grip).toContain('ArrowUp')
    expect(grip).toContain('ArrowDown')
  })
})
