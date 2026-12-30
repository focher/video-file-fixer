/**
 * Two things every list in the app owes whoever is working through it.
 *
 * **A run of rows can be ticked at once.** Shift held, the rows between the
 * last one clicked and this one are taken together. The deciding is in
 * `selectThrough`, which has its own tests; what is checked here is that each
 * list actually passes the shift along, because a tick box that drops the
 * modifier silently turns every shift-click into an ordinary one and nothing
 * about it looks broken.
 *
 * **The buttons that act on the list stay on screen.** Clear selection, Actions,
 * Check now, Clear finished: scrolling them off the top to reach the four
 * hundredth row means scrolling back up to press any of them. The library and
 * the queue already pinned theirs; the arrivals list did not, and it has the
 * most buttons of the three.
 *
 * Source assertions, in the manner of `window-drag.test.ts`: the app has no
 * DOM harness, and both failures are a missing piece of wiring rather than
 * anything a render would show.
 */

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (relative: string): string => readFileSync(join(root, relative), 'utf8')

const app = read('src/renderer/src/App.tsx')
const library = read('src/renderer/src/components/ResultsTable.tsx')
const arrivals = read('src/renderer/src/components/IntakePanel.tsx')
const queue = read('src/renderer/src/components/JobsPanel.tsx')
const styles = read('src/renderer/src/styles.css')

/*
 * The lookup's runners-up, offered where the answer is shown.
 *
 * A note that says "worth checking" and gives nothing to check against is
 * an apology, not a control. These hold the picker to the detail pane, to
 * the match the row is actually showing, and to the choices the lookup kept.
 */
describe('choosing which match an arrival is', () => {
  it('offers the other matches where the identification is shown', () => {
    expect(arrivals).toMatch(/item\.choices/)
    expect(arrivals).toMatch(/onChooseMatch\(item\.id, event\.target\.value\)/)
  })

  it('shows the one it settled on as the selected option', () => {
    expect(arrivals).toMatch(/value=\{String\(item\.match\.id\)\}/)
  })

  it('says nothing to choose between when there is nothing to choose between', () => {
    expect(arrivals).toMatch(/item\.choices && item\.choices\.length > 1/)
  })

  it('goes to the run rather than writing anything itself', () => {
    expect(app).toMatch(/intake\.chooseMatch\(id, matchId\)/)
  })

  it('has a style, so the control sits on the line rather than filling it', () => {
    expect(styles).toMatch(/\.intake-choice\s*\{/)
  })
})

describe('ticking a run of rows', () => {
  it('reads the modifier off the event rather than assuming a plain click', () => {
    const shift = read('src/renderer/src/shift.ts')
    expect(shift).toMatch(/shiftKey/)
    // React routes a checkbox's change through the native click, so the
    // modifiers are on the event it wraps, not on the synthetic one.
    expect(shift).toMatch(/nativeEvent/)
  })

  for (const [name, source] of [
    ['the library', library],
    ['the arrivals list', arrivals],
    ['the queue', queue]
  ] as const) {
    it(`passes the shift along from ${name}'s tick box`, () => {
      expect(source).toMatch(/import \{ shiftHeld \} from '\.\.\/shift\.js'/)
      expect(source).toMatch(/shiftHeld\(event\)/)
    })
  }

  it('keeps the queue\u2019s ticks to itself, and prunes them with the list', () => {
    // The queue is the only thing that acts on them, so they live in the
    // panel. A repair cleared off the list has to take its tick with it, or
    // "3 selected" outlives the three rows.
    expect(queue).toMatch(/const \[selected, setSelected\] = useState<Set<string>>/)
    expect(queue).toMatch(/const present = new Set\(jobs\.map\(\(job\) => job\.id\)\)/)
  })

  it('gives the queue a column for the tick box rather than borrowing one', () => {
    // Five tracks now, and a storage key of its own: widths are kept by
    // position, so a layout saved against four columns would land on the
    // wrong ones.
    expect(queue).toMatch(/useColumns\('videofilefixer\.columns\.queue\.2', 5\)/)
    expect(styles).toMatch(/var\(--col-0, 24px\) var\(--col-1, 84px\)/)
  })

  it('will not let the queue clear a repair that has not finished', () => {
    const runner = read('src/shared/plex/runner.ts')
    expect(runner).toMatch(/clearFinished\(ids\?: readonly string\[\]\): void/)
    expect(runner).toMatch(/if \(only && !only\.has\(id\)\) continue\n\s*if \(isFinished\(job\.state\)\) this\.jobs\.delete\(id\)/)
  })

  it('asks selectThrough what a click means, for both lists', () => {
    expect(app).toMatch(/selectThrough/)
    // One call per list, each against the rows on screen in screen order.
    expect(app).toMatch(/visibleResults\.map\(\(entry\) => entry\.file\.path\),/)
    expect(app).toMatch(/visibleArrivals\.map\(\(item\) => item\.id\),/)
  })

  it('keeps an anchor for each list, so one does not measure from the other', () => {
    expect(app).toMatch(/selectAnchor/)
    expect(app).toMatch(/arrivalAnchor/)
  })

  it('forgets the anchor when the selection is cleared or taken wholesale', () => {
    // Select-all is not a row anybody clicked; neither is Clear selection.
    expect(app).toMatch(/setSelectAnchor\(undefined\)/)
    expect(app).toMatch(/setArrivalAnchor\(undefined\)/)
  })
})

describe('the buttons above a list', () => {
  it('gives every list tab the layout that pins them', () => {
    const split = /tab === 'library' \|\| tab === 'jobs' \|\| tab === 'intake' \? ' split' : ''/
    expect(app).toMatch(split)
  })

  it('stops the tab scrolling and hands the scrolling to the list', () => {
    expect(styles).toMatch(/\.content\.split \{[^}]*overflow: hidden;/)
    expect(styles).toMatch(/\.results \{[^}]*overflow: auto;/)
  })

  it('lets a short arrivals list keep its own height', () => {
    // Otherwise an empty box stretches to the bottom of the window under
    // three rows, which is what the queue's rule already avoids.
    expect(styles).toMatch(/\.results\.arrivals \{\n\s*flex-grow: 0;/)
  })
})
