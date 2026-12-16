/**
 * Where a dropdown menu goes.
 *
 * A menu used to be positioned against its trigger by CSS, inside whatever
 * box the trigger sat in. That is right in a toolbar and wrong in a dialog: a
 * dialog scrolls its own body and clips anything reaching past its edge, so
 * the subtitle dialog — 337px tall, with a 363px sources menu — put two of
 * five options out of sight and grew a scrollbar that looked like the way to
 * reach them.
 *
 * So the menu is drawn into the body, where nothing can clip it, and placed
 * from here instead. Kept as its own module, and pure, for the reason
 * `@shared/columns` is: the arithmetic is the part worth testing. A menu
 * opening off the bottom of the screen is exactly as unreachable as one that
 * was clipped, and neither shows up in a typecheck.
 *
 * Every number is in viewport coordinates, which is what `position: fixed`
 * and `getBoundingClientRect` both speak.
 */

/** Clear of the window's edges, so a menu never sits flush against them. */
export const MENU_MARGIN = 8

/** The gap between a trigger and its menu. */
export const MENU_GAP = 4

export interface MenuPlace {
  left: number
  /** Set when the menu hangs below its trigger. */
  top?: number
  /** Set instead when it was flipped to sit above. */
  bottom?: number
  /** The room there actually is, so a menu with nowhere to go scrolls itself. */
  maxHeight: number
}

/**
 * Below the trigger by default; above it when there is not enough room below
 * and there is more room above, which is what a menu near the bottom of the
 * window needs. Where neither side fits, the roomier one wins and the height
 * is capped — a menu that scrolls is a nuisance, a menu off the bottom of the
 * screen is unusable.
 *
 * Right-aligned to the trigger, because the toolbars this was built for sit
 * at the right-hand edge and their menus hang leftwards. Pulled back from
 * either edge rather than allowed past it: a trigger at a dialog's left
 * margin would otherwise put the menu at a negative offset, which is how half
 * of one used to be lost.
 */
export function placeMenu(
  trigger: { top: number; bottom: number; right: number },
  menu: { width: number; height: number },
  view: { w: number; h: number }
): MenuPlace {
  const below = view.h - trigger.bottom - MENU_GAP - MENU_MARGIN
  const above = trigger.top - MENU_GAP - MENU_MARGIN
  const flip = menu.height > below && above > below

  const left = Math.max(
    MENU_MARGIN,
    Math.min(trigger.right - menu.width, view.w - menu.width - MENU_MARGIN)
  )

  return flip
    ? { left, bottom: view.h - trigger.top + MENU_GAP, maxHeight: above }
    : { left, top: trigger.bottom + MENU_GAP, maxHeight: below }
}
