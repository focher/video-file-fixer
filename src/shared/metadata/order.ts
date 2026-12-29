/**
 * Where a newly ticked entry goes in an ordered list.
 *
 * Two lists use this — the services that name a file and the sources artwork
 * comes from — so it lives here and neither of them owns it. It knows nothing
 * about either: the caller hands over the order its registry would have used.
 *
 * An entry already in the list stays exactly where it is; the person may have
 * put it there on purpose. A new one goes before the entry the registry ranks
 * next after it, which is the registry's own order wherever the list agrees
 * with it, and leaves alone any order the list has that the registry does not.
 * It is not a re-sort: re-sorting would undo a reordering the moment anything
 * else was ticked. An entry the registry has never heard of goes last.
 */
export function placeInOrder(list: readonly string[], id: string, registry: readonly string[]): string[] {
  if (list.includes(id)) return [...list]
  const rank = registry.indexOf(id)
  if (rank === -1) return [...list, id]
  // The entry the registry would put straight after this one: the nearest
  // successor, not merely the first of them, so an order the list has that
  // the registry disagrees with is left alone around the new entry.
  let next = -1
  let nextRank = Infinity
  list.forEach((entry, index) => {
    const other = registry.indexOf(entry)
    if (other > rank && other < nextRank) {
      next = index
      nextRank = other
    }
  })
  if (next === -1) return [...list, id]
  return [...list.slice(0, next), id, ...list.slice(next)]
}
