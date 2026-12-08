/**
 * Choosing a language, from a list that is seventy long.
 *
 * A native `<select>` would do everything here but two things, and both of
 * them are the reason this exists.
 *
 * It opens scrolled to whatever is currently chosen. For a list this long
 * that means the list usually opens in the middle of itself, with no way to
 * tell at a glance whether what you want is above or below — and the
 * languages somebody actually uses, which are the whole point of pinning a
 * few to the top, are the ones scrolled off. This opens at the top, every
 * time, so the pinned few are the first thing on screen.
 *
 * And it cannot show a group of its own above an alphabetical list without
 * `<optgroup>`, which draws a heading the keyboard then has to skip and which
 * no two platforms style the same.
 *
 * What a `<select>` does well is kept: type a few letters and it jumps,
 * arrows move, Enter chooses, Escape gives up, and the whole thing works
 * without a pointer.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { languageChoices, languageName } from '@shared/languages.js'
import { usePopover } from '../usePopover.js'

export interface LanguagePickerProps {
  value: string
  onChange: (value: string) => void
  /** Pinned to the top, in this order. */
  preferred?: readonly string[]
  /** Codes to leave out entirely, for a list where one of them means nothing. */
  omit?: readonly string[]
  /**
   * Only these, for a picker that is not offering the whole table.
   *
   * The ordering rule still applies to what is left: a shortlist somebody
   * assembled is not already in the order they want to read it in.
   */
  only?: readonly string[]
  /** What the button says when nothing is chosen; also makes the value optional. */
  placeholder?: string
  disabled?: boolean
  /** For the screen reader, where no visible label sits beside it. */
  label?: string
  className?: string
}

/** How long a run of typed letters counts as one search. */
const TYPING_WINDOW_MS = 800

export default function LanguagePicker(props: LanguagePickerProps): React.JSX.Element {
  const { open, setOpen, rootRef } = usePopover()
  const { omit, only } = props
  const choices = useMemo(() => {
    let all = languageChoices(props.preferred ?? [])
    if (only) all = all.filter((choice) => only.includes(choice.value))
    if (omit && omit.length > 0) all = all.filter((choice) => !omit.includes(choice.value))
    return all
  }, [props.preferred, omit, only])
  const listRef = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(0)
  const typed = useRef<{ text: string; at: number }>({ text: '', at: 0 })

  /*
   * The point of the whole component: the list starts at the top rather than
   * at what is chosen. The highlight starts there too — moving it to the
   * current value would scroll the list to it, which is the behaviour being
   * replaced.
   */
  useEffect(() => {
    if (!open) return
    setActive(0)
    if (listRef.current) listRef.current.scrollTop = 0
  }, [open])

  // Follow the highlight once it moves, so arrowing down a long list works.
  useEffect(() => {
    if (!open) return
    const row = listRef.current?.querySelector<HTMLElement>(`[data-row="${active}"]`)
    row?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  const choose = (value: string): void => {
    props.onChange(value)
    setOpen(false)
  }

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (!open) {
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
        event.preventDefault()
        setOpen(true)
      }
      return
    }

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((at) => Math.min(choices.length - 1, Math.max(0, at + step)))
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      setActive(event.key === 'Home' ? 0 : choices.length - 1)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const choice = choices[active]
      if (choice) choose(choice.value)
      return
    }
    if (event.key === 'Tab') {
      setOpen(false)
      return
    }

    // Type-ahead. A run of letters searches for a name starting with all of
    // them; a pause starts a new run, so "fin" finds Finnish rather than
    // leaving you on whatever "f", then "i", then "n" each landed on.
    if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const now = Date.now()
      const text = (now - typed.current.at < TYPING_WINDOW_MS ? typed.current.text : '') + event.key.toLowerCase()
      typed.current = { text, at: now }
      const found = choices.findIndex((choice) => choice.label.toLowerCase().startsWith(text))
      if (found >= 0) setActive(found)
    }
  }

  const chosen = props.value ? languageName(props.value) : (props.placeholder ?? '')
  // Where the pinned few end and the whole table starts, so a line can be
  // drawn between them rather than a heading somebody has to read.
  const firstOfAll = choices.findIndex((choice) => !choice.preferred)

  return (
    <div className={`language-picker${props.className ? ` ${props.className}` : ''}`} ref={rootRef}>
      <button
        type="button"
        className="language-picker-trigger"
        disabled={props.disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={props.label}
        onClick={() => setOpen(!open)}
        onKeyDown={onKeyDown}
      >
        <span className={props.value ? undefined : 'placeholder'}>{chosen}</span>
        <span className="caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open ? (
        <div className="popover language-picker-list" role="listbox" ref={listRef} aria-label={props.label}>
          {choices.map((choice, index) => (
            <button
              type="button"
              key={`${choice.preferred ? 'top' : 'all'}-${choice.value}`}
              data-row={index}
              role="option"
              aria-selected={choice.value === props.value}
              className={
                'language-picker-item' +
                (index === active ? ' active' : '') +
                (choice.value === props.value ? ' chosen' : '') +
                (index === firstOfAll && firstOfAll > 0 ? ' first-of-all' : '')
              }
              onMouseEnter={() => setActive(index)}
              onClick={() => choose(choice.value)}
            >
              {choice.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
