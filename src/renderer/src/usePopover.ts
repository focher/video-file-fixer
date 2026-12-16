import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Open/closed state for a dropdown, closing on a click outside it or Escape.
 * Put `rootRef` on the element that holds both the trigger and the popover.
 *
 * `awayRef` is for a popover that is *not* inside `rootRef` — one rendered
 * into the body so a scrolling panel cannot clip it. Without it the menu
 * counts as outside itself: the mousedown closes it, the button under the
 * pointer is gone before the click lands, and nothing is ever chosen.
 */
export function usePopover<T extends HTMLElement = HTMLDivElement>(): {
  open: boolean
  setOpen: (open: boolean) => void
  toggle: () => void
  rootRef: React.RefObject<T | null>
  awayRef: React.RefObject<HTMLDivElement | null>
} {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<T>(null)
  const awayRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onMouseDown = (event: MouseEvent): void => {
      const target = event.target as Node
      if (rootRef.current?.contains(target) || awayRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const toggle = useCallback(() => setOpen((previous) => !previous), [])
  return { open, setOpen, toggle, rootRef, awayRef }
}
