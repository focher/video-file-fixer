/**
 * Deciding that two spellings are the same title.
 *
 * Two places need this and neither should own it. The artwork ladder's
 * neighbour rung compares a series name guessed out of a file name against
 * the one a database wrote; the Apple provider compares the title it was
 * asked about against the titles a search came back with. The question is the
 * same question, the wrong answer is the same wrong answer — a picture from
 * the wrong programme, written into somebody's file — so the reduction lives
 * here rather than twice.
 *
 * Here and not in `plex/artwork-source.ts`, which would make every provider
 * import the ladder, and not in `apple-artwork.ts`, which would make the
 * ladder import a provider. It knows about neither, and about nothing else:
 * pure functions, no files, no hosts, no settings.
 *
 * `foldAccents` is exported for a third caller that does *not* share the
 * rest: `providers/names.ts` compares release names and needs its words kept
 * apart by spaces, where a title is reduced to one run of characters. The
 * folding is the same problem; the output shape is not, so only the folding
 * is shared.
 *
 * **Equality, never resemblance.** What survives the reduction is compared
 * whole. A prefix or a contains would let `The Office UK` answer for
 * `The Office`, and `Part Two`'s poster land on `Part One`, which is the
 * mistake this exists to prevent.
 */

/**
 * An accented letter reduced to the letter, leaving everything else alone.
 *
 * NFKD splits `é` into `e` and a combining acute; removing the combining
 * marks leaves the `e`. Only marks are removed — not every character Unicode
 * calls a diacritic, which would also swallow a standalone `^` or a backtick
 * and so change what a caller sees for input that was pure ASCII all along.
 * Every combining mark sits above U+0300, so ASCII passes through untouched,
 * byte for byte.
 */
export function foldAccents(name: string): string {
  return name.normalize('NFKD').replace(/\p{Mark}/gu, '')
}

/**
 * A title reduced to what two spellings of it have in common.
 *
 * Case, apostrophes, dots, dashes and spacing differ freely between what a
 * database holds, what Apple prints and what somebody named a file —
 * "Marvel's Daredevil" against "Marvels.Daredevil" — and none of that means a
 * different programme.
 *
 * Accents are *folded* and not dropped. Keeping `[a-z0-9]` and discarding the
 * rest, which is what this used to do, deletes an accented letter instead of
 * reducing it: `Amélie` became `amlie` and could then never match a file
 * tagged `Amelie`, which is the single likeliest way two spellings of one
 * title differ. Worse, it emptied any title not written in Latin script —
 * this library holds `Со мною вот что происходит (1981)` — so every such
 * series matched nothing at all, silently. The decomposition is therefore
 * split off with NFKD and the combining marks removed, and what survives is
 * every letter and digit in any script rather than the twenty-six.
 *
 * A ligature (`Æ`) and a stroked letter (`đ`) do not decompose under NFKD and
 * so still will not match their unaccented spelling. That fails the safe way:
 * no match, and whatever the caller does when it has no match.
 */
export function bareTitle(name: string): string {
  return foldAccents(name)
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '')
}

/**
 * Two names for the same title.
 *
 * A name that reduces to nothing is not a name, and matches nothing — two of
 * them are not a pair.
 */
export function sameTitle(a: string, b: string): boolean {
  const left = bareTitle(a)
  return left.length > 0 && left === bareTitle(b)
}
