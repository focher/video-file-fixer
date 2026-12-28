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
 * An accented Latin letter reduced to the letter, leaving everything else
 * alone — including every mark that is not a Latin accent.
 *
 * NFKD splits `é` into `e` and a combining acute, and removing the acute
 * leaves the `e`. The question is which marks that split off may be thrown
 * away, and the answer is narrow on purpose: **only U+0300–U+036F**, the
 * Combining Diacritical Marks block, which is where the Latin accents live.
 * What survives is recomposed with NFC, so a character that was precomposed
 * going in comes back precomposed.
 *
 * Removing *every* mark, which this did for one round, is the wrong tool for
 * a Latin-accent problem and does real damage with it. A dakuten is not an
 * accent — strip it and `ゴジラ` becomes `コシラ`, a different word. Nor is a
 * matra — strip it and `किताब` becomes `कताब`. Those titles would then match
 * each other, and a caller comparing them would write one series' poster
 * into another series' file in perfect confidence. An unmatched title is
 * merely unhelpful; a confidently wrong match is the thing every comparison
 * in this codebase is built to avoid, so the narrow block it is.
 *
 * Not `\p{Diacritic}`, either, for a different reason: `^` and `` ` `` are
 * the two ASCII characters Unicode marks as diacritics, so folding on that
 * property would delete them and silently change the reduction of input that
 * was pure ASCII all along. (`\p{Mark}` and `\p{Diacritic}` are not two
 * spellings of one set — they disagree over some 125 modifier letters as
 * well — but the ASCII pair is what rules it out here.) No character in
 * U+0300–U+036F is ASCII, so ASCII passes through byte for byte.
 */
export function foldAccents(name: string): string {
  return name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC')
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
 * split off with NFKD and the Latin accents removed, and what survives is
 * every letter, digit and mark in any script rather than the twenty-six
 * letters. Marks are *kept*, because outside Latin a mark is part of the
 * word: dropping them would make `ゴジラ` and `コシラ` the same title.
 *
 * A ligature (`Æ`) and a stroked letter (`đ`) do not decompose under NFKD and
 * so still will not match their unaccented spelling. That fails the safe way:
 * no match, and whatever the caller does when it has no match.
 */
export function bareTitle(name: string): string {
  return foldAccents(name)
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}\p{Mark}]+/gu, '')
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
