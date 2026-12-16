/**
 * Where a dropdown menu goes, now that it is no longer drawn inside its own
 * button.
 *
 * See `@shared/menu-placement` for why it moved. These cover the arithmetic:
 * a menu that opens off the bottom of the screen is as unreachable as one
 * that was clipped, and neither shows up in a typecheck.
 */

import { describe, expect, it } from 'vitest'
import { MENU_GAP, MENU_MARGIN, placeMenu } from '@shared/menu-placement.js'

const view = { w: 1280, h: 800 }
const menu = { width: 280, height: 360 }

/** A trigger, described the way `getBoundingClientRect` describes one. */
const at = (top: number, right = 600, height = 35) => ({ top, bottom: top + height, right })

describe('placing a menu', () => {
  it('hangs it under the trigger when there is room', () => {
    const place = placeMenu(at(100), menu, view)
    expect(place.top).toBe(135 + MENU_GAP)
    expect(place.bottom).toBeUndefined()
  })

  it('right-aligns it to the trigger, which is what a toolbar needs', () => {
    expect(placeMenu(at(100, 1200), menu, view).left).toBe(920)
  })

  it('pulls it back rather than letting it run off the left edge', () => {
    // A trigger at the left margin of a dialog: right-aligning alone would
    // put the menu at -200, which is how half of one used to be lost.
    expect(placeMenu(at(100, 80), menu, view).left).toBe(MENU_MARGIN)
  })

  it('pulls it back rather than letting it run off the right edge', () => {
    expect(placeMenu(at(100, 1400), menu, view).left).toBe(view.w - menu.width - MENU_MARGIN)
  })

  it('flips it above the trigger when it will not fit below', () => {
    const place = placeMenu(at(700), menu, view)
    expect(place.top).toBeUndefined()
    expect(place.bottom).toBe(view.h - 700 + MENU_GAP)
    expect(place.maxHeight).toBeGreaterThan(menu.height)
  })

  it('stays below when below is the roomier side, even if it has to scroll', () => {
    // 180px below, 100px above: neither fits 360px, and below is the better
    // of the two. Scrolling a menu is a nuisance; losing half of it is not.
    const short = { w: 1280, h: 320 }
    const place = placeMenu(at(100), menu, short)
    expect(place.top).toBe(135 + MENU_GAP)
    expect(place.maxHeight).toBe(short.h - 135 - MENU_GAP - MENU_MARGIN)
  })

  it('keeps the whole menu inside the window, wherever the trigger is', () => {
    for (const top of [0, 50, 200, 400, 600, 760]) {
      const place = placeMenu(at(top), menu, view)
      const height = Math.min(menu.height, place.maxHeight)
      const top0 = place.top ?? view.h - place.bottom! - height
      expect(top0).toBeGreaterThanOrEqual(0)
      expect(top0 + height).toBeLessThanOrEqual(view.h)
      expect(place.left).toBeGreaterThanOrEqual(0)
      expect(place.left + menu.width).toBeLessThanOrEqual(view.w)
      expect(place.maxHeight).toBeLessThan(view.h)
    }
  })

  it('never reports room it does not have in a very short window', () => {
    const place = placeMenu(at(10, 600, 35), menu, { w: 1280, h: 80 })
    expect(place.maxHeight).toBeLessThanOrEqual(80)
  })
})
