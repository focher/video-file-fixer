/**
 * Arrivals something else already deals with.
 *
 * A watch folder is shared. A talk show that a script of somebody's own
 * renames and files every night still lands in it, and every night this app
 * offered it, asked two services what it was, and waited for somebody to say
 * what to do with a file that was never theirs to handle. Dismissing each one
 * by hand works and is the wrong shape of work: the decision is about the
 * programme, not about tonight's episode of it.
 *
 * So a dismissal can be written as a rule. Anything matching is dismissed the
 * moment it is seen, with the rule that did it recorded on the row, and the
 * file is left exactly where it is — which is the whole of what a dismissal
 * has ever meant here.
 */

/**
 * A path reduced to its words.
 *
 * Release names separate words with dots, underscores, dashes and spaces,
 * sometimes several in the same name, and which one a given tracker uses is
 * not something anybody should have to think about when typing a rule. Every
 * run of anything that is not a letter or a digit becomes one space, so
 * `The.Daily.Show.2026.12.19` and `The Daily Show 2026-12-19` are the same
 * text, and a rule written either way matches both.
 *
 * Folders count, because the path is normalised whole: a rule naming the
 * folder a download client drops talk shows into works as well as one naming
 * the programme.
 */
export function normalizeForMatch(raw: string): string {
  return ` ${raw.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `
}

/**
 * The first rule that matches this file, if any.
 *
 * Matched on whole words rather than on raw text: the padding either side of
 * both strings means a rule for `kimmel` does not match `kimmelx`, and a rule
 * is never a fragment of a word somebody did not mean. Blank rules match
 * nothing — an empty box in the settings is a row somebody is still typing,
 * not an instruction to dismiss the entire watch folder.
 *
 * The rule is returned rather than a boolean so the row can say which one did
 * it. "Dismissed" with no reason is the kind of thing that gets a feature
 * switched off.
 */
export function dismissRuleFor(sourcePath: string, patterns: readonly string[]): string | undefined {
  const haystack = normalizeForMatch(sourcePath)
  for (const pattern of patterns) {
    const wanted = normalizeForMatch(pattern)
    if (wanted.trim() === '') continue
    if (haystack.includes(wanted)) return pattern.trim()
  }
  return undefined
}
