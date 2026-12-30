/**
 * What a bulk artwork run did, once it has finished.
 *
 * Moved out of `App.tsx` unchanged. It was four levels inside the Library
 * tab's JSX, which made it a thing that could only be grepped for: the tests
 * that held its sentences in place read the renderer's source and looked for
 * the shape of an expression, and a test that reads a file cannot tell a
 * sentence on the screen from a sentence in a comment above it. Here it can
 * be mounted and asked.
 *
 * Everything it says is said about a finished report and nothing else: no
 * host calls, no state of its own, and the only thing it can do is dismiss
 * itself.
 */

import {
  ARTWORK_REFUSAL_WORDS,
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
  return (
    <div className="banner">
      <strong>Artwork: {describeArtworkRun(report)}.</strong>{' '}
      {report.stopped ? `Stopped \u2014 ${report.notReached} not looked at, and untouched. ` : ''}
      <span className="muted">
        {report.rows.some((row) => row.outcome === 'given')
          ? 'Each file given one has a repair on the Jobs tab, which writes the picture into the header without copying the film. '
          : ''}
        {report.rows.some((row) => row.outcome !== 'given' && !isArtworkRefusal(row.outcome))
          ? 'The rest were left exactly as they were. Nothing found and nothing to put it in are not faults \u2014 those files are fine and are missing only a picture. '
          : ''}
        {/*
          The refusals, which are not about the files at all.
          Said separately from the line above because they are
          not "nothing to do": the picture was there to be
          written, and the only way left to write it was to copy
          the film — which is the one thing this app will not do
          for a poster, over a selection, however many files it
          is. Each row carries the same sentence; it is said once
          here rather than four hundred times.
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
      <button className="ghost" style={{ marginLeft: 8 }} onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  )
}
