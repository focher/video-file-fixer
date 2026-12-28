/**
 * Looking a file up as part of repairing it.
 *
 * The position here used to be that nothing is looked up without being asked:
 * a search returns several answers, only a person can say which is right, and
 * an app that guessed would eventually write the wrong title into a file and
 * not mention it. That is still true of a *guess*. What it got wrong was
 * treating every answer as one.
 *
 * The cost of the old rule was paid in a particular way. A naming pattern is
 * filled in from what the file says about itself, so a file that says nothing
 * cannot be named — and the pattern is the thing most people set up first. So
 * the sequence was: queue the file, watch it come back renamed to exactly what
 * it was called before, open Identify, search, pick, apply, queue it again.
 * The repair knew what was missing and knew where to get it, and stopped to
 * ask for the one thing it could have fetched itself.
 *
 * So the lookup happens here, under one rule: **an answer is taken only when
 * there is nothing left to choose between.** `judge` already draws that line
 * for the bulk screen, and the same line is used here — a match the service
 * made against the file itself, or a search whose year agrees with the name,
 * or a search that returned exactly one answer. Anything the bulk screen would
 * have arrived at unticked is left alone and said so, in the job's log, with
 * the reason. Nobody has to trust this: every job records what it looked up,
 * what it matched, and why it believed it.
 *
 * The lookup runs *before* the job is queued, which is what makes it one
 * repair rather than two. The tags it finds go into the plan, the plan's tags
 * are what the naming pattern reads, and so a file that arrives saying nothing
 * is identified, tagged and renamed in a single pass.
 */

import type { MediaFile } from '../types.js'
import type { MetadataSession } from '../metadata/service.js'
import type { MetadataMatch } from '../metadata/providers/types.js'
import { isProblem } from '../providers/http.js'
import type { TmdbKind } from '../tmdb.js'
import {
  askFor,
  episodeProposal,
  isAskable,
  movieProposal,
  unaskable,
  whatIsMissing,
  type AskedFor,
  type Proposal
} from './bulk-metadata.js'
import { looksLikeEpisode } from './naming.js'
import { tagsOf } from './metadata.js'

/** Finding the series behind a name, so the dialog can keep answering from its cache. */
export type SeriesLookup = (show: string, year: string, filePath: string) => Promise<MetadataMatch[]>

/**
 * One file, asked and answered.
 *
 * Extracted from the bulk screen so that the automatic lookup asks the exact
 * same question the manual one does. A difference between the two would show
 * up as a file the screen identifies and the repair cannot, which is the kind
 * of thing nobody reports because it looks like bad luck.
 */
export async function proposalFor(
  file: MediaFile,
  asked: AskedFor,
  session: MetadataSession,
  seriesFor?: SeriesLookup
): Promise<Proposal> {
  if (!isAskable(asked)) return unaskable(file, asked)

  const findSeries: SeriesLookup =
    seriesFor ??
    (async (show, year, filePath) => {
      const answer = await session.lookUp({
        kind: 'tv',
        filePath,
        title: show.trim() || undefined,
        year: year.trim() || undefined
      })
      return isProblem(answer) ? [] : answer.matches
    })

  try {
    if (asked.kind === 'movie') {
      const answer = await session.lookUp({
        // The path goes with every question: it is what a library manager
        // identifies the file by, and it is ignored by a database.
        kind: 'movie',
        filePath: file.path,
        title: asked.query.trim() || undefined,
        year: asked.year.trim() || undefined
      })
      if (isProblem(answer)) return { ...unaskable(file, asked), problem: answer.problem }
      return movieProposal(file, asked, answer.matches)
    }

    const series = await findSeries(asked.show, asked.year, file.path)
    const best = series[0]
    if (!best) return episodeProposal(file, asked, series, undefined)

    /*
     * The episode, asked of whichever service found the series. Sonarr is
     * handed the file and answers with the episode it imported it as;
     * themoviedb.org is handed the numbers and answers with the episode of
     * that name. A refusal is an answer — the series has no such episode —
     * and the proposal says so plainly.
     */
    const full = await session.fillIn({
      ...best,
      filePath: file.path,
      season: Number(asked.season),
      episode: Number(asked.episode)
    })
    return episodeProposal(file, asked, series, isProblem(full) ? undefined : full)
  } catch (error) {
    // One file that could not be reached is not a reason to lose the
    // seventy-nine that could.
    return { ...unaskable(file, asked), problem: error instanceof Error ? error.message : String(error) }
  }
}

/** What the lookup settled, for the job to write and to say it wrote. */
export interface LookedUp {
  tags: Record<string, string>
  /** What the service calls it, for the log line. */
  label: string
  /** Why this answer was taken. */
  why: string
  /**
   * The answer itself, kept whole.
   *
   * The tags are what gets written; the match is what anything *else* needs
   * to ask the same service a second question about the same thing — which
   * is how a repair that has just identified a file can go on to ask for its
   * poster without searching for it again.
   */
  match: MetadataMatch
}

/** Why there is nothing to write, in words a person can act on. */
export interface NotLookedUp {
  problem: string
  /** What was searched for, so a bad question is visible as a bad question. */
  asked: string
}

export type LookupOutcome = LookedUp | NotLookedUp

export function wasFound(outcome: LookupOutcome): outcome is LookedUp {
  return 'tags' in outcome
}

/** The question this file's name poses, in a line. */
function askedInWords(asked: AskedFor): string {
  return asked.kind === 'movie'
    ? `“${asked.query}”${asked.year ? ` (${asked.year})` : ''}`
    : `“${asked.show}” season ${asked.season || '?'} episode ${asked.episode || '?'}`
}

/**
 * Which kind of thing this file is, before anything has identified it.
 *
 * `looksLikeEpisode` reads the tags first and the name second, which is the
 * right order — but a file that is here at all is usually a file with no tags,
 * so in practice this is the name. That is the same guess the bulk screen's
 * Films/Episodes switch makes for a whole selection, made one file at a time.
 */
export function kindOf(file: MediaFile): TmdbKind {
  return looksLikeEpisode(tagsOf(file), file.fileName) ? 'tv' : 'movie'
}

/**
 * What the file name alone suggests, as tags.
 *
 * Not a substitute for a lookup — it is the question, not the answer — but it
 * is enough to tell whether a lookup has anything to offer. A file already
 * called `Example (2020).mp4` under a `{title} ({year})` pattern is a file
 * whose name the search would arrive back at, and raising a row for it would
 * be telling somebody their correctly named library needs work.
 */
export function guessedTags(asked: AskedFor): Record<string, string> {
  if (asked.kind === 'movie') return { title: asked.query, date: asked.year }
  return {
    show: asked.show,
    season_number: asked.season,
    episode_sort: asked.episode,
    date: asked.year
  }
}

/**
 * Look this file up and take the answer only if it is not a guess.
 *
 * The whole of the judgement is `proposal.take`, which is `judge`'s verdict
 * and the same bit the bulk screen ticks a row with. Keeping it as one shared
 * decision is deliberate: there is one definition of "confident enough to
 * write without being asked", and both screens are held to it.
 */
export async function lookUpForRepair(
  file: MediaFile,
  session: MetadataSession,
  kind: TmdbKind = kindOf(file)
): Promise<LookupOutcome> {
  const asked = askFor(file, kind)
  const question = askedInWords(asked)

  if (!isAskable(asked)) return { problem: whatIsMissing(asked), asked: question }

  const proposal = await proposalFor(file, asked, session)
  if (!proposal.found) {
    return { problem: proposal.problem ?? 'Nothing matched.', asked: question }
  }
  if (!proposal.take) {
    const why = proposal.confidence.level === 'check' ? proposal.confidence.why : 'it is not certain enough'
    return {
      problem:
        `Found “${proposal.found.label}”, but ${why}. Nothing was written: Edit metadata is where you ` +
        'can confirm it or choose another.',
      asked: question
    }
  }

  return {
    tags: proposal.found.tags,
    label: proposal.found.label,
    match: proposal.found.match,
    why:
      proposal.confidence.level === 'certain'
        ? proposal.confidence.why
        : 'the answer was unambiguous — the year agreed, or there was only one'
  }
}
