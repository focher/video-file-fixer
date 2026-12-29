/**
 * Which answers on a screen are owed an attribution.
 *
 * TheTVDB's terms require attribution with a direct link to TheTVDB.com to be
 * displayed to end users viewing metadata from their API, and permit a
 * command line product or a development library to put it on an about or
 * readme page instead — a concession written for those two, and therefore not
 * one a program with a window may take. The line itself is
 * `renderer/src/components/TvdbCredit.tsx`; this is the question every screen
 * showing it has to answer first.
 *
 * It lives here rather than beside the component for two reasons. It is a
 * question about where a match came from, which is this folder's subject and
 * not the renderer's. And a predicate behind a licence term is worth testing
 * directly, which a `.tsx` in the browser half of the build is not: the test
 * project has neither the DOM nor the JSX transform, and widening it to reach
 * one component would widen it for everything.
 */

import { TVDB_ID } from './providers/index.js'
import type { MetadataMatch } from './providers/types.js'

/**
 * Whether anything a screen is about to show came from TheTVDB.
 *
 * Takes the matches as they are held, gaps and all, so that a caller can hand
 * over an optional match or a list with holes in it without tidying it first
 * — a surface that had to tidy its data to ask this question is a surface
 * that will one day skip asking.
 *
 * **Never ask the naming list instead.** The two move independently:
 * unticking TheTVDB stops the next lookup and does not unsay the series name
 * already in an Arrivals row or already written into a tag field, and the
 * credit for that is still owed.
 */
export function creditsTvdb(shown: readonly (MetadataMatch | undefined)[]): boolean {
  return shown.some((match) => match?.provider === TVDB_ID)
}

/**
 * The same attribution as one line of plain text, for a surface with no DOM.
 *
 * The job log is text and nothing else: it is read in the Jobs panel, copied
 * to the clipboard and written into a report file, and an anchor cannot
 * travel into any of the last two. So the link is written out as the address
 * itself, which survives being pasted into a mail or saved beside a bug
 * report — that is what "a direct link" has to mean where there is no markup
 * to hang one on. The panel that renders the log still shows the real anchor,
 * conditionally, in `TvdbCredit`; this is the half that travels.
 *
 * Kept here beside the predicate rather than in `TvdbCredit`, because the
 * component is in the browser half of the build and this is read by the
 * runner. The two wordings are held together by a test, since two copies of
 * a licence term are exactly how one of them drifts.
 */
export const TVDB_CREDIT_LINE =
  'Series and episode information is provided by TheTVDB.com (https://thetvdb.com). ' +
  'Please consider adding missing information or subscribing.'
