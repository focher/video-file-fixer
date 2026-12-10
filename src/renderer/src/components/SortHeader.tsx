/**
 * A column heading that sorts, for any list that has them.
 *
 * It lived inside `ResultsTable` while the library was the only sortable list
 * in the app. The arrivals list is the second, and two headings that look the
 * same and behave differently are two headings to learn — so this is the one
 * of them, generic over whatever a given list calls its columns.
 *
 * `aria-sort` goes on the cell rather than the button, which is where a screen
 * reader looks for it; the arrow is the same information for everyone else.
 */

export interface SortedBy<Key extends string> {
  key: Key
  direction: 'asc' | 'desc'
}

export default function SortHeader<Key extends string>({
  label,
  column,
  sort,
  onSort,
  className,
  title
}: {
  label: string
  column: Key
  sort: SortedBy<Key>
  onSort: (key: Key) => void
  className?: string
  /** What sorting by this column means, where the label does not say it. */
  title?: string
}): React.JSX.Element {
  const active = sort.key === column
  return (
    <span
      className={`sortable${active ? ' sorted' : ''}${className ? ` ${className}` : ''}`}
      aria-sort={active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button onClick={() => onSort(column)} title={title ?? `Sort by ${label.toLowerCase()}`}>
        {label}
        <span className="arrow" aria-hidden="true">
          {active ? (sort.direction === 'asc' ? '▲' : '▼') : '⇅'}
        </span>
      </button>
    </span>
  )
}
