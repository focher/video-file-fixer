/**
 * Comparing names the way a person reads them.
 *
 * `localeCompare` on its own compares digits as characters, so "Episode 10"
 * lands between "Episode 1" and "Episode 2" — the one ordering nobody wants in
 * a list of television. A season or an episode numbered 10 or higher belongs
 * after 9, not after 1.
 *
 * `Intl.Collator` with `numeric` reads each run of digits as the number it is,
 * so "S01E09" comes before "S01E10" and "Season 2" before "Season 10", while
 * everything else still sorts the way the reader's language sorts. The
 * collator is built once: constructing one per comparison is the usual way to
 * make sorting a library of thousands slow.
 *
 * `undefined` for the locale, deliberately — the same default `localeCompare`
 * used before this, so no list changes language because of this file.
 */

const collator = new Intl.Collator(undefined, { numeric: true })

/**
 * Two names in reading order: negative, zero or positive, like any comparator.
 *
 * Use this anywhere a file name, a folder name or a path is sorted. Paths work
 * too: the numbers inside them ("Season 2/" before "Season 10/") are read as
 * numbers the same way.
 */
export function compareNames(a: string, b: string): number {
  return collator.compare(a, b)
}
