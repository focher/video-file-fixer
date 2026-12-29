import { placeInOrder, savedOrder } from '@shared/metadata/order.js'

/** What one source is, as the list shows it. */
export interface SourceRow {
  name: string
  /** What it is good for, in a line. */
  hint: string
  /** Whether it has what it needs. A ticked row that is not says so. */
  setUp: boolean
  /** Where to fix that, when it is not: "Add the key above." */
  setUpAt: string
}

/**
 * An ordered set of sources: ticked ones in the order they are asked, then the
 * ones that are not asked at all.
 *
 * Membership is the tick and position is the order, so there is one list and
 * nothing to keep in step. Ticking places the source where the registry would
 * have put it; it never re-sorts, so an order someone chose survives ticking
 * something else. Moving is by button rather than by drag so it can be done
 * from the keyboard.
 *
 * Used for the services that name a file and for the places artwork comes
 * from. "Ticked but not set up" is an input rather than something either
 * list decides, which is why both can show it.
 *
 * **An id this build has no row for is kept, not deleted.** Both walks skip
 * one without disturbing it — a settings file written by a newer build, or
 * by hand — and an editor that quietly dropped it would turn "I touched an
 * unrelated switch" into "my order lost an entry". So the saved order is one
 * list and what can be drawn is another: every edit is made to the saved
 * one, and the rows only decide what is on screen. A duplicate *is* removed,
 * because the walks already ask a source once and a list that says otherwise
 * is lying about what will happen.
 */
export default function SourceOrderList({
  value,
  registry,
  rows,
  disabled,
  onChange
}: {
  /** The ids asked, in the order they are asked. */
  value: readonly string[]
  /** Every id there is, in the order a newly ticked one is placed by. */
  registry: readonly string[]
  rows: Record<string, SourceRow>
  /** Greyed out, as the setting it belongs to is off. */
  disabled?: boolean
  onChange: (ids: string[]) => void
}): React.JSX.Element {
  /** Everything saved, once each, unknown ids included: what an edit returns. */
  const order = savedOrder(value).filter((id, index, all) => all.indexOf(id) === index)
  /** The ones with a row to draw, which is what the screen and the buttons see. */
  const asked = order.filter((id) => rows[id] !== undefined)
  const notAsked = registry.filter((id) => rows[id] !== undefined && !asked.includes(id))

  const move = (index: number, by: -1 | 1): void => {
    if (index + by < 0 || index + by >= asked.length) return
    // Swapped where they each sit in the saved order rather than in the
    // drawn one, so an id with no row of its own keeps its place instead of
    // being carried along by two rows trading positions around it.
    const next = [...order]
    const here = next.indexOf(asked[index])
    const there = next.indexOf(asked[index + by])
    ;[next[here], next[there]] = [next[there], next[here]]
    onChange(next)
  }

  const label = (id: string, checked: boolean): React.JSX.Element => {
    const row = rows[id]
    return (
      <>
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(event) =>
            onChange(event.target.checked ? placeInOrder(order, id, registry) : order.filter((entry) => entry !== id))
          }
        />
        <span className="source-name">{row.name}</span>
        <span className="muted source-hint">{row.hint}</span>
      </>
    )
  }

  return (
    <div className="source-order">
      {asked.length === 0 ? <p className="muted">Nothing is asked.</p> : null}
      <ol className="source-rows">
        {asked.map((id, index) => {
          const row = rows[id]
          return (
            <li className="source-row" key={id}>
              <label>{label(id, true)}</label>
              <span className="source-moves">
                <button
                  className="ghost"
                  aria-label={`Move ${row.name} up`}
                  aria-disabled={index === 0 || disabled}
                  disabled={disabled}
                  onClick={() => move(index, -1)}
                >
                  ▲
                </button>
                <button
                  className="ghost"
                  aria-label={`Move ${row.name} down`}
                  aria-disabled={index === asked.length - 1 || disabled}
                  disabled={disabled}
                  onClick={() => move(index, 1)}
                >
                  ▼
                </button>
              </span>
              {row.setUp ? null : <p className="section-hint problem source-notice">Switched on, but not set up. {row.setUpAt}</p>}
            </li>
          )
        })}
      </ol>
      {notAsked.length > 0 ? (
        <>
          <p className="muted source-heading">Not asked</p>
          <ul className="source-rows">
            {notAsked.map((id) => (
              <li className="source-row" key={id}>
                <label>{label(id, false)}</label>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  )
}
