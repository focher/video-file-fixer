/**
 * What a bulk artwork run did, once it has finished.
 *
 * It was written inline in `App.tsx`, and it is here for one reason: the one
 * thing a run reports that somebody may have to act on file by file — the
 * files it could not look at — reached them as a number inside a sentence and
 * nothing else. `artworkRunProblems` had existed, exported and tested, with
 * no caller anywhere in `src/` for as long as it had existed. A list has to
 * be mounted to be believed, and a banner nested four levels inside the
 * Library tab cannot be, so the banner became a component in order that the
 * list under it could be pressed on rather than grepped for.
 *
 * Everything here is said about a finished report and nothing else: no host
 * calls, no state of its own, and the only thing it can do is dismiss itself.
 *
 * **What is said once per run and what is said once per file.** The two
 * refusals are the app declining to work over the whole selection — a
 * library on another machine, or repairs configured to be written elsewhere
 * — so the reason is the same for every file and is said once, by
 * `artworkSkipped`. A file that could not be looked at is the opposite: each
 * one failed for its own reason, and over a library this size the reasons do
 * not agree. That is why one of the two is a sentence and the other is a
 * list, and it is the same distinction `artworkRunProblems` draws.
 */

import {
  ARTWORK_REFUSAL_WORDS,
  artworkRunProblems,
  describeArtworkRun,
  isArtworkRefusal,
  type ArtworkRefusal,
  type ArtworkRunReport
} from '@shared/plex/library-artwork.js'
import { anythingAskable, howToSetUpNaming } from '@shared/metadata/service.js'
import type { AppSettings } from '@shared/types.js'

/**
 * How many files one refusal skipped, and why, or nothing if it skipped none.
 *
 * One sentence for the whole run rather than one per row: the reason is the
 * same for every file it refused — a setting, or where the library is — and
 * four hundred copies of it is a wall of text saying one thing four hundred
 * times. The rows keep their own copy for anything that lists them.
 */
function artworkSkipped(report: ArtworkRunReport, outcome: ArtworkRefusal): string {
  const skipped = report.rows.filter((row) => row.outcome === outcome).length
  if (skipped === 0) return ''
  const them = skipped === 1 ? '1 file was' : `${skipped} files were`
  return `${them} skipped rather than copied. ${ARTWORK_REFUSAL_WORDS[outcome]} `
}

export default function ArtworkRunBanner({
  report,
  settings,
  onDismiss
}: {
  report: ArtworkRunReport
  /** Absent until the first load answers, which is why the advice below is conditional on it. */
  settings?: AppSettings
  onDismiss: () => void
}): React.JSX.Element {
  const problems = artworkRunProblems(report)
  return (
    <div className="banner">
      <strong>Artwork: {describeArtworkRun(report)}.</strong>{' '}
      {report.stopped ? `Stopped \u2014 ${report.notReached} not looked at, and untouched. ` : ''}
      <span className="muted">
        {/*
          What the run owns, and not a word past it.

          This read "…which writes the picture into the header without
          copying the film", and the write is the one thing the run does
          not own. Finding a picture and queueing a repair is the whole of
          what has happened by the time this is on screen; whether the
          picture lands is the repair's own answer, given on the Jobs tab
          when it runs — a header with no room beside it is the ordinary
          case of a queued repair that writes nothing.

          A Report-only file used to be the sharper version of the same
          gap: the run staged its picture, counted it `given`, and the
          repair it queued was then skipped without writing. That one is
          closed — the run reads the per-path modes now and answers
          `report-only` before it stages anything — but the sentence stays
          as it is, because the rest of the gap is real and permanent.

          So the repair is named by what it is for, which is true of every
          one of them, and the Jobs tab is named as where the answer is.
          What is promised outright is the only thing promised in every
          branch: no film is copied for a poster.
        */}
        {report.rows.some((row) => row.outcome === 'given')
          ? 'Each file given one has a repair on the Jobs tab to write the picture into the header without copying the film; each says there what it did once it has run. '
          : ''}
        {report.rows.some((row) => row.outcome !== 'given' && !isArtworkRefusal(row.outcome))
          ? 'The rest were left exactly as they were. '
          : ''}
        {/*
          Said only where there is a file it is about.
          Until this banner listed the failures it swept them in with the
          ordinary answers, so a run of forty given and one unreadable
          printed "those files are fine and are missing only a picture"
          directly above the file that is not fine. It names the two
          outcomes it is about and is shown when one of them happened.
        */}
        {report.rows.some((row) => row.outcome === 'nothing-found' || row.outcome === 'cannot-carry')
          ? 'Nothing found and nothing to put it in are not faults \u2014 those files are fine and are missing only a picture. '
          : ''}
        {/*
          The refusals, which are not about the files at all.
          Said separately from the line above because they are
          not a finding about a file: the run was never going to
          look, because the only way left to write a picture was
          to copy the film, which it will not do for a poster
          over a selection however many files it is. So these
          rows say nothing about whether a picture existed —
          nobody asked. Each carries the same sentence; it is
          said once here rather than four hundred times.
        */}
        {artworkSkipped(report, 'another-machine')}
        {artworkSkipped(report, 'not-in-place')}
        {/*
          Said only when it is both true and worth acting on: a
          file nobody is beside can only be given a picture once
          something has identified it, and nothing here can.
          Precisely what is missing, too \u2014 the pictures are
          looked up online and want no key; it is the matching
          that wants a service.
        */}
        {report.rows.some((row) => row.outcome === 'nothing-found') &&
        settings &&
        !anythingAskable(settings, 'movie') &&
        !anythingAskable(settings, 'tv')
          ? `Nothing is set up to work out which film or episode a file is, so this could only look at the files beside each one. ${howToSetUpNaming(settings, 'either')} The pictures themselves are looked up online and need no key of their own.`
          : ''}
      </span>
      {/*
        Nothing at all when nothing failed, which is the ordinary run. An
        empty panel or a "0 problems" line would be a permanent fixture
        reporting the absence of an exceptional event, and a fixture is read
        once and never again — which is how the one run in fifty that does
        have something to say would go unread.
      */}
      {problems.length > 0 ? (
        <>
          <div className="artwork-problems-title">
            {problems.length === 1
              ? '1 file could not be looked at:'
              : `${problems.length} files could not be looked at:`}
          </div>
          {/*
            Every one of them, scrolling rather than cut off at ten with "and
            94 more". A mount that drops mid-run fails files in the hundreds,
            and the file somebody needs to see is as likely to be the
            hundredth as the first.

            Keyed and titled by the path because the name is not unique in a
            library laid out by folder — two shows have an `S01E02.m4v` —
            while the name is what somebody recognises, so the name is shown
            and the path is there to settle it.

            And reachable by keyboard, which a scrolling box is not on its
            own: without a tab stop the only way past the first hundred and
            eighty pixels of it is a pointer, and the hundredth file is the
            one this list exists for. `tabIndex` makes it focusable and the
            arrow keys then scroll it; the label is what a screen reader
            announces when focus lands there, since a scrolling box with no
            name announces nothing. No `role`, so it stays a list: calling
            it a group instead would take the item count away from whatever
            is reading it out.
          */}
          <ul className="artwork-problems" tabIndex={0} aria-label="Files that could not be looked at">
            {problems.map((row) => (
              <li key={row.path} title={row.path}>
                <span className="artwork-problems-name">{row.fileName}</span>
                {' \u2014 '}
                {row.problem ?? 'no reason was recorded'}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <button className="ghost" style={{ marginLeft: 8 }} onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  )
}
