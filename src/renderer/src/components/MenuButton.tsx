import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { placeMenu, type MenuPlace } from '@shared/menu-placement.js'
import { usePopover } from '../usePopover.js'

export interface MenuButtonItem {
  key: string
  label: string
  /** A second, muted line: what the action does. */
  hint: string
  disabled?: boolean
  /** Why it cannot be used, when it is disabled. */
  disabledHint?: string
  onSelect: () => void
}

export interface MenuButtonProps {
  /** The button's own text; the caret is added. */
  label: string
  /** What the button is for. */
  title: string
  disabled?: boolean
  /** What to say instead while it is disabled. */
  disabledTitle?: string
  items: MenuButtonItem[]
}

/**
 * Several actions behind one button that never moves.
 *
 * The toolbars here are built around not shifting under the pointer. A row of
 * buttons that appears with a selection moves everything beside it every time
 * a box is ticked, and buttons whose labels grow a count do the same more
 * quietly. One trigger of a settled width, and the actions underneath it.
 *
 * **The menu is drawn into the body, not beside its button.** It used to be
 * positioned inside the trigger's own box, which is fine in a toolbar and
 * wrong everywhere else: a dialog scrolls its own body, and anything reaching
 * past the edge of that box is cut off by it. The subtitle dialog is 337px
 * tall and this menu is 363px, so opening it put two of the five sources out
 * of sight and gave the dialog a scrollbar to go and find them with. Drawn
 * into the body it is clipped by nothing, and `placeMenu` keeps it against its
 * trigger and inside the window.
 */
export default function MenuButton(props: MenuButtonProps): React.JSX.Element {
  const { open, setOpen, toggle, rootRef, awayRef } = usePopover()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [place, setPlace] = useState<MenuPlace>()
  const disabled = props.disabled ?? false
  const isOpen = open && !disabled

  const measure = useCallback(() => {
    const trigger = triggerRef.current
    const menu = awayRef.current
    if (!trigger || !menu) return
    setPlace(
      placeMenu(
        trigger.getBoundingClientRect(),
        // The menu's own width, from the stylesheet, and its unconstrained
        // height: measuring the capped height would ratchet it smaller every
        // time this ran.
        { width: menu.offsetWidth, height: menu.scrollHeight },
        { w: window.innerWidth, h: window.innerHeight }
      )
    )
  }, [awayRef])

  /*
   * Measured after it is in the DOM and before the browser paints, so it is
   * never seen in the corner it is rendered at first. Re-measured while it is
   * open because a window that is resized, or a list scrolled underneath it,
   * moves the trigger out from under it.
   */
  useLayoutEffect(() => {
    if (!isOpen) {
      setPlace(undefined)
      return
    }
    measure()
    window.addEventListener('resize', measure)
    // Capturing, because the thing that scrolls is usually a panel rather
    // than the window, and a scroll on a panel does not bubble.
    window.addEventListener('scroll', measure, true)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [isOpen, measure])

  return (
    <div className="menu-button" ref={rootRef}>
      <button
        ref={triggerRef}
        onClick={toggle}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        title={disabled ? (props.disabledTitle ?? props.title) : props.title}
      >
        {props.label}
        <span className="caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {isOpen
        ? createPortal(
            <div
              ref={awayRef}
              className="popover menu-button-popover"
              role="menu"
              style={{
                left: place ? `${place.left}px` : 0,
                top: place?.top !== undefined ? `${place.top}px` : undefined,
                bottom: place?.bottom !== undefined ? `${place.bottom}px` : undefined,
                maxHeight: place ? `${place.maxHeight}px` : undefined,
                // Hidden for the one frame before it has been measured, so it
                // is never seen at the top-left corner of the window.
                visibility: place ? undefined : 'hidden'
              }}
            >
              {props.items.map((item) => (
                <button
                  key={item.key}
                  role="menuitem"
                  className="menu-button-item"
                  disabled={item.disabled}
                  title={item.disabled ? item.disabledHint : undefined}
                  onClick={() => {
                    setOpen(false)
                    item.onSelect()
                  }}
                >
                  <span className="menu-button-label">{item.label}</span>
                  <span className="menu-button-hint">
                    {item.disabled ? (item.disabledHint ?? item.hint) : item.hint}
                  </span>
                </button>
              ))}
            </div>,
            document.body
          )
        : null}
    </div>
  )
}
