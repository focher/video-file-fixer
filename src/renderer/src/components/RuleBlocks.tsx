/**
 * Building a rule by dragging rather than typing.
 *
 * There is no second model here. The blocks edit the same parsed script the
 * text editor produces, and every change is written straight back out as text —
 * so the two views cannot drift, and anything you can build here is something
 * you could have typed.
 *
 * Two honest limits, both stated on screen rather than hidden:
 *
 * - **The order of conditions does not mean anything.** They all have to hold.
 *   Dragging one above another is tidying, not logic, and saying so is better
 *   than letting someone believe they have expressed "check this first".
 * - **Dragging is never the only way.** Every palette item is a button as well
 *   as a drag source, because dragging on a trackpad is a chore and with a
 *   keyboard it is nothing at all.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react'
import type { ParsedScript, ScriptCondition } from '@shared/plex/modules/script/parse.js'
import {
  addCondition,
  addFix,
  defaultValueFor,
  editCondition,
  moveCondition,
  removeCondition,
  removeFix
} from '@shared/plex/modules/script/edit.js'
import {
  FIXES,
  OPERATORS,
  SUBJECTS,
  SEVERITIES,
  fixNamed,
  type SubjectScope
} from '@shared/plex/modules/script/vocabulary.js'
import { dropUnder, movedEnough, type DropBox, type DropTarget, type DropZone } from '@shared/blocks-drag.js'

/** A block being carried: what it is, and what to write under the cursor. */
interface Carried {
  kind: 'subject' | 'fix' | 'move'
  /** A subject or fix name, or for a move, the condition's index. */
  value: string
  label: string
}

/** A press in progress: what it holds, where it began, and where it is now. */
interface Carry {
  what: Carried
  pointerId: number
  fromX: number
  fromY: number
  x: number
  y: number
  /** False until the press has travelled far enough to count as a drag. */
  started: boolean
}

/** The four handlers that make an element a drag source. */
interface CarryHandlers {
  onPointerDown: (event: React.PointerEvent<HTMLElement>) => void
  onPointerMove: (event: React.PointerEvent<HTMLElement>) => void
  onPointerUp: (event: React.PointerEvent<HTMLElement>) => void
  onPointerCancel: () => void
}

/**
 * A script is a list of lines, so nothing in one may contain a newline.
 *
 * The explanations are typed into boxes big enough to invite pressing return,
 * and a return inside a quoted value would end the line and leave the quote
 * open. Folded to a space as it is typed, rather than refused on save.
 */
function oneLine(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ')
}

const SCOPE_LABEL: Record<SubjectScope, string> = {
  file: 'The file',
  video: 'The video',
  audio: 'Any audio track',
  subtitle: 'Any subtitle track'
}

export default function RuleBlocks({
  script,
  onChange
}: {
  script: ParsedScript
  onChange: (next: ParsedScript) => void
}): React.JSX.Element {
  const [showProse, setShowProse] = useState(
    script.summary !== undefined ||
      script.whatItDoes !== undefined ||
      script.howItWorks !== undefined ||
      script.ifDisabled !== undefined
  )

  /* --- every structural change, done by the shared editor -------------- */

  const addSubject = (subjectName: string, at?: number): void => onChange(addCondition(script, subjectName, at))
  const edit = (index: number, operatorName: string, value: string): void =>
    onChange(editCondition(script, index, operatorName, value))
  const remove = (index: number): void => onChange(removeCondition(script, index))
  const move = (from: number, to: number): void => onChange(moveCondition(script, from, to))
  const add = (name: string): void => onChange(addFix(script, name))
  const dropFix = (index: number): void => onChange(removeFix(script, index))

  /* --- the report ----------------------------------------------------- */

  const setReport = (patch: Partial<NonNullable<ParsedScript['report']>>): void => {
    const report = script.report ?? { severity: 'warning' as const, title: '', detail: '' }
    onChange({ ...script, report: { ...report, ...patch } })
  }

  /* --- carrying a block from one place to another ---------------------- */

  /*
    The gesture is built from pointer events, not HTML5 drag and drop, for the
    same reason the queue's reordering is.

    Tauri replaces WebView2's drag-drop handler so that files dragged in from
    Explorer arrive as paths, and the documented cost of that is the whole of
    HTML5 drag and drop inside the page on Windows: the drag starts, no drop
    target is ever accepted, and the cursor sits on the no-entry symbol until
    you let go. Turning the handler off would fix this and break dragging
    files into the app, which is the worse trade.

    Pointer events are untouched by any of it, so this now works the same on
    all three platforms. Nothing is drawn for free, though — there is no drag
    image and no drop cursor — so the ghost under the cursor and the line in
    the gap below are part of the gesture rather than decoration.
  */
  const panelRef = useRef<HTMLDivElement>(null)
  const [carry, setCarry] = useState<Carry>()
  const [target, setTarget] = useState<DropTarget>()
  /*
    Whether the press now ending was a drag. A palette item is a button as
    well as a drag source, and the click that follows a captured pointer is
    delivered to the element that captured it however far away the release
    happened — so without this, every drag out of the palette would also add
    what it carried a second time, at the end of the rule.
  */
  const dragged = useRef(false)

  /**
   * Every box a drop could land in, measured when asked rather than when the
   * press began: the panel scrolls, and a box measured before the scroll
   * describes somewhere the pointer is no longer pointing.
   */
  const boxesNow = useCallback((): DropBox[] => {
    const root = panelRef.current
    if (!root) return []
    return [...root.querySelectorAll<HTMLElement>('[data-zone]')].map((element) => {
      const box = element.getBoundingClientRect()
      const index = element.dataset.condition
      return {
        zone: element.dataset.zone as DropZone,
        index: index === undefined ? undefined : Number(index),
        left: box.left,
        right: box.right,
        top: box.top,
        bottom: box.bottom
      }
    })
  }, [])

  const land = (what: Carried, where: DropTarget): void => {
    if (what.kind === 'subject' && where.zone === 'when') addSubject(what.value, where.at)
    else if (what.kind === 'fix' && where.zone === 'fix') add(what.value)
    else if (what.kind === 'move' && where.zone === 'when') move(Number(what.value), where.at ?? script.conditions.length)
  }

  const carrier = (what: Carried): CarryHandlers => ({
    onPointerDown: (event) => {
      if (event.button !== 0) return
      /*
        The pointer is captured, so every move and the release come back here
        however far the cursor strays — including outside the window, where a
        gesture tracked by the things underneath it would simply stop hearing
        anything.
      */
      event.currentTarget.setPointerCapture(event.pointerId)
      dragged.current = false
      setCarry({
        what,
        pointerId: event.pointerId,
        fromX: event.clientX,
        fromY: event.clientY,
        x: event.clientX,
        y: event.clientY,
        started: false
      })
    },
    onPointerMove: (event) => {
      if (carry?.pointerId !== event.pointerId) return
      const started = carry.started || movedEnough(carry.fromX, carry.fromY, event.clientX, event.clientY)
      if (!started) return
      dragged.current = true
      setCarry({ ...carry, x: event.clientX, y: event.clientY, started: true })
      setTarget(dropUnder(boxesNow(), event.clientX, event.clientY))
    },
    onPointerUp: (event) => {
      if (carry?.pointerId !== event.pointerId) return
      event.currentTarget.releasePointerCapture(event.pointerId)
      // A press that never became a drag is a click, and the button's own
      // handler is about to deal with it.
      const where = carry.started ? dropUnder(boxesNow(), event.clientX, event.clientY) : undefined
      setCarry(undefined)
      setTarget(undefined)
      if (where) land(carry.what, where)
    },
    /*
      Escape, a pointer that went away, or the window closing. The rule is
      left as it was: a gesture that did not end has not said where it meant
      to go.
    */
    onPointerCancel: () => {
      setCarry(undefined)
      setTarget(undefined)
    }
  })

  /** A palette item's click, ignored when it is really the tail of a drag. */
  const clicked =
    (run: () => void) =>
    (): void => {
      if (dragged.current) {
        dragged.current = false
        return
      }
      run()
    }

  /** The line showing where a carried block would be inserted. */
  const gapAt = (index: number): React.JSX.Element | null =>
    target?.zone === 'when' && target.at === index ? <div className="block-gap" aria-hidden="true" /> : null

  return (
    <div className={`blocks${carry ? ' carrying' : ''}`} ref={panelRef}>
      <div className="blocks-rule">
        <label className="block-field">
          <span>Call this rule</span>
          <input
            type="text"
            value={script.name}
            placeholder="Flag DivX video"
            onChange={(event) => onChange({ ...script, name: event.target.value })}
          />
        </label>

        <h4 className="block-heading">
          When <span className="block-note">all of these are true</span>
        </h4>
        <div className={`block-zone${target?.zone === 'when' ? ' over' : ''}`} data-zone="when">
          {script.conditions.length === 0 ? (
            <p className="block-empty">Drag something to ask about here, or click it in the list.</p>
          ) : (
            script.conditions.map((condition, index) => (
              <React.Fragment key={`${condition.subject.name}-${index}`}>
                {gapAt(index)}
                <ConditionBlock
                  condition={condition}
                  index={index}
                  count={script.conditions.length}
                  lifted={carry?.started === true && carry.what.kind === 'move' && Number(carry.what.value) === index}
                  grip={carrier({ kind: 'move', value: String(index), label: condition.subject.name })}
                  onEdit={(operator, value) => edit(index, operator, value)}
                  onRemove={() => remove(index)}
                  onMove={(to) => move(index, to)}
                />
              </React.Fragment>
            ))
          )}
          {script.conditions.length > 0 ? gapAt(script.conditions.length) : null}
        </div>

        <h4 className="block-heading">Report</h4>
        {script.report ? (
          <div className="block">
            <div className="block-row">
              <select
                aria-label="How serious this is"
                value={script.report.severity}
                onChange={(event) => setReport({ severity: event.target.value as (typeof SEVERITIES)[number] })}
              >
                {SEVERITIES.map((severity) => (
                  <option key={severity} value={severity}>
                    {severity}
                  </option>
                ))}
              </select>
              <input
                type="text"
                className="block-grow"
                aria-label="What to call it"
                placeholder="DivX video"
                value={script.report.title}
                onChange={(event) => setReport({ title: event.target.value })}
              />
              <button className="ghost block-remove" onClick={() => onChange({ ...script, report: undefined })}>
                ×
              </button>
            </div>
            <textarea
              className="block-detail"
              aria-label="Why it matters"
              placeholder="Why this matters, in a sentence or two."
              value={script.report.detail}
              onChange={(event) => setReport({ detail: oneLine(event.target.value) })}
            />
          </div>
        ) : (
          <button className="ghost block-add" onClick={() => setReport({})}>
            Report something when this rule matches
          </button>
        )}

        <h4 className="block-heading">
          Then ask for <span className="block-note">repairs the app already has</span>
        </h4>
        <div className={`block-zone${target?.zone === 'fix' ? ' over' : ''}`} data-zone="fix">
          {script.fixes.length === 0 ? (
            <p className="block-empty">Nothing — this rule only reports. Drag a repair here to change that.</p>
          ) : (
            script.fixes.map((fix, index) => (
              <div className="block block-fix" key={fix}>
                <span className="block-fix-name">{fix}</span>
                <span className="block-fix-note">{fixNamed(fix)?.describe}</span>
                <button className="ghost block-remove" onClick={() => dropFix(index)} aria-label={`Remove ${fix}`}>
                  ×
                </button>
              </div>
            ))
          )}
        </div>

        <button className="ghost block-add" onClick={() => setShowProse((previous) => !previous)}>
          {showProse ? 'Hide your own wording' : 'Write your own wording for the Settings screen'}
        </button>
        {showProse ? (
          <div className="block-prose">
            <p className="block-note">
              Left empty, each of these is written from the rule itself. Fill one in and yours is used instead.
            </p>
            {(
              [
                ['summary', 'One line for the list', script.summary],
                ['whatItDoes', 'What it does', script.whatItDoes],
                ['howItWorks', 'How it works', script.howItWorks],
                ['ifDisabled', 'If you turn it off', script.ifDisabled]
              ] as const
            ).map(([field, label, value]) => (
              <label className="block-field" key={field}>
                <span>{label}</span>
                <textarea
                  value={value ?? ''}
                  onChange={(event) =>
                    onChange({
                      ...script,
                      [field]: event.target.value === '' ? undefined : oneLine(event.target.value)
                    })
                  }
                />
              </label>
            ))}
          </div>
        ) : null}
      </div>

      <aside className="blocks-palette" aria-label="Things to drag in">
        <h4>Ask about</h4>
        <p className="block-note">Drag one in, or click it.</p>
        {(['file', 'video', 'audio', 'subtitle'] as SubjectScope[]).map((scope) => (
          <React.Fragment key={scope}>
            <h5>{SCOPE_LABEL[scope]}</h5>
            {SUBJECTS.filter((subject) => subject.scope === scope).map((subject) => (
              <PaletteItem
                key={subject.name}
                label={subject.name}
                hint={subject.describe}
                onAdd={clicked(() => addSubject(subject.name))}
                carry={carrier({ kind: 'subject', value: subject.name, label: subject.name })}
              />
            ))}
          </React.Fragment>
        ))}

        <h4>Ask for</h4>
        {FIXES.map((fix) => (
          <PaletteItem
            key={fix.name}
            label={fix.name}
            hint={fix.describe}
            disabled={script.fixes.includes(fix.name)}
            onAdd={clicked(() => add(fix.name))}
            carry={carrier({ kind: 'fix', value: fix.name, label: fix.name })}
          />
        ))}
      </aside>

      {carry?.started ? (
        <div className="block-ghost" style={{ left: carry.x, top: carry.y }} aria-hidden="true">
          {carry.what.label}
        </div>
      ) : null}
    </div>
  )
}

function PaletteItem({
  label,
  hint,
  disabled,
  onAdd,
  carry
}: {
  label: string
  hint: string
  disabled?: boolean
  onAdd: () => void
  carry: CarryHandlers
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="palette-item"
      disabled={disabled}
      title={disabled ? 'Already in this rule' : hint}
      onClick={onAdd}
      {...(disabled ? {} : carry)}
    >
      <span className="palette-name">{label}</span>
      <span className="palette-hint">{hint}</span>
    </button>
  )
}

/** One `when` line: what to ask about, how to compare it, and what to compare with. */
function ConditionBlock({
  condition,
  index,
  count,
  lifted,
  grip,
  onEdit,
  onRemove,
  onMove
}: {
  condition: ScriptCondition
  index: number
  count: number
  lifted: boolean
  grip: CarryHandlers
  onEdit: (operator: string, value: string) => void
  onRemove: () => void
  onMove: (to: number) => void
}): React.JSX.Element {
  const { subject, operator, values } = condition
  const usable = OPERATORS.filter((candidate) => candidate.types.includes(subject.type))
  const takesNoValue = operator.name === 'is set' || operator.name === 'is missing'
  const written = values.map((value) => String(value)).join(', ')

  // What is in the box while it is being typed. A list is only a list once the
  // typing stops — committing "divx," on the keystroke would read it as one
  // value and take the comma straight back out from under the cursor.
  const [draft, setDraft] = useState(written)
  useEffect(() => setDraft(written), [written])
  const commit = (): void => {
    // An emptied box is a condition with nothing filled in yet, not a reason to
    // put the old value back under the cursor.
    if (draft !== written) onEdit(operator.name, draft === '' ? defaultValueFor(subject) : draft)
  }

  const change = (nextOperator: string, nextValue: string): void => {
    const next = OPERATORS.find((candidate) => candidate.name === nextOperator)
    // Moving to a comparison that takes no value drops the value rather than
    // carrying a stale one along invisibly.
    if (next?.name === 'is set' || next?.name === 'is missing') onEdit(nextOperator, '')
    else onEdit(nextOperator, nextValue === '' ? defaultValueFor(subject) : nextValue)
  }

  return (
    <div className={`block block-when${lifted ? ' lifted' : ''}`} data-zone="when" data-condition={index}>
      {/*
        The gesture lives on the handle, not on the whole block: the block is
        full of things to click into and type in, and a press anywhere on it
        would fight with every one of them.

        It is a button, so it takes focus, and the arrow keys move the
        condition a place at a time from there — a drag is a mouse, and
        tidying a list should not need one.
      */}
      <button
        type="button"
        className="block-grip"
        onKeyDown={(event) => {
          // `to` is a gap, not a place: moving down past the next condition
          // means the gap after it, which is two along.
          const to = event.key === 'ArrowUp' ? index - 1 : event.key === 'ArrowDown' ? index + 2 : undefined
          if (to === undefined || to < 0 || to > count) return
          event.preventDefault()
          const panel = event.currentTarget.closest('.blocks')
          onMove(to)
          /*
            The list is rebuilt around the new order, so the handle that had
            focus has gone with it. Put focus back on the condition where it
            landed — otherwise one press is all a keyboard ever gets, and the
            second arrow key goes nowhere.
          */
          const landed = to > index ? to - 1 : to
          requestAnimationFrame(() =>
            panel?.querySelector<HTMLElement>(`.block-when[data-condition="${landed}"] .block-grip`)?.focus()
          )
        }}
        aria-label={`Move ${subject.name} — ${index + 1} of ${count}. Arrow keys move it.`}
        {...grip}
      >
        ⠿
      </button>
      <span className="block-subject" title={subject.describe}>
        {subject.name}
      </span>
      <select
        aria-label={`How to compare ${subject.name}`}
        value={operator.name}
        onChange={(event) => change(event.target.value, written)}
      >
        {usable.map((candidate) => (
          <option key={candidate.name} value={candidate.name}>
            {candidate.name}
          </option>
        ))}
      </select>

      {takesNoValue ? null : subject.type === 'boolean' ? (
        <select
          aria-label={`What ${subject.name} should be`}
          value={written}
          onChange={(event) => onEdit(operator.name, event.target.value)}
        >
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      ) : (
        <input
          type={subject.type === 'number' && !operator.list ? 'number' : 'text'}
          className="block-grow"
          aria-label={`What ${subject.name} should be`}
          placeholder={operator.list ? 'divx, dx50, xvid' : subject.type === 'number' ? '0' : 'divx'}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit()
          }}
        />
      )}

      <button className="ghost block-remove" onClick={onRemove} aria-label={`Remove ${subject.name}`}>
        ×
      </button>
    </div>
  )
}
