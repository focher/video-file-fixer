/**
 * What a finished bulk artwork run puts on the screen.
 *
 * The run has exactly one failure — a file it could not look at — and until
 * this release that failure reached somebody as a number inside a sentence.
 * `artworkRunProblems` extracted the rows behind the number, was exported,
 * had six tests, and was called from nowhere in `src/`. So these press on
 * the rendered banner rather than on the extractor: whether the names are on
 * the screen is not a question the extractor's own tests can answer, and it
 * is the question that was wrong.
 *
 * The other half of what they pin is the shape of the report rather than its
 * contents: which of the eight outcomes earns a line of its own and which is
 * summed up in a sentence. A refusal is the same for every file in the
 * selection, so it is one sentence; a failure is each file's own, so it is a
 * list. Widening `artworkRunProblems` to the refusals turns four hundred
 * identical sentences into four hundred lines, and `only the files it could
 * not look at are listed` is what goes red when somebody does.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ArtworkRunBanner from '../../src/renderer/src/components/ArtworkRunBanner.js'
import {
  ARTWORK_REFUSAL_WORDS,
  type ArtworkRunReport,
  type ArtworkRunRow
} from '../../src/shared/plex/library-artwork.js'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults.js'

afterEach(cleanup)

/** A row, named after the outcome it carries so the fixtures read as a run. */
function row(fileName: string, outcome: ArtworkRunRow['outcome'], problem?: string): ArtworkRunRow {
  return { path: `/library/${fileName}`, fileName, outcome, problem }
}

function ran(rows: ArtworkRunRow[], stopped = false, notReached = 0): ArtworkRunReport {
  return { rows, stopped, notReached }
}

/** The banner, with a settings object that asks nothing of the advice line. */
function show(report: ArtworkRunReport, onDismiss = vi.fn()): ReturnType<typeof vi.fn> {
  render(<ArtworkRunBanner report={report} settings={DEFAULT_SETTINGS} onDismiss={onDismiss} />)
  return onDismiss
}

/** Every line of the problem list, as somebody reads it, or none at all. */
function listed(): string[] {
  const list = screen.queryByRole('list')
  if (!list) return []
  return within(list)
    .getAllByRole('listitem')
    .map((item) => item.textContent ?? '')
}

describe('the banner a finished artwork run leaves behind', () => {
  /*
   * Two failures of different kinds, which is the ordinary shape of a bad
   * run over a mount: one file the host refused and one whose header would
   * not parse. Both names and both reasons, because a count of two tells
   * somebody nothing about which two.
   */
  it('names every file it could not look at, and why', () => {
    show(
      ran([
        row('Heat (1995).m4v', 'given'),
        row('Dune (2021).m4v', 'could-not-look', 'Permission denied'),
        row('Alien (1979).m4v', 'nothing-found'),
        row('Tron (1982).m4v', 'could-not-look', 'moov atom not found')
      ])
    )

    expect(screen.getByText('2 files could not be looked at:')).toBeDefined()
    expect(listed()).toEqual(['Dune (2021).m4v — Permission denied', 'Tron (1982).m4v — moov atom not found'])
    // The one answer that is not about any file is not in the list.
    expect(listed().join(' ')).not.toContain('Heat (1995).m4v')
    expect(listed().join(' ')).not.toContain('Alien (1979).m4v')
  })

  /** One file reads as one file. The plural on its own would be a defect nobody reports. */
  it('counts one failure in the singular', () => {
    show(ran([row('Dune (2021).m4v', 'could-not-look', 'Permission denied')]))
    expect(screen.getByText('1 file could not be looked at:')).toBeDefined()
  })

  /*
   * The run that happens five times out of six.
   *
   * No list, no heading, no empty box and no "0 problems". A panel that is
   * always there reporting the absence of an exceptional event is read once
   * and then never again, which is how the sixth run goes unread.
   */
  it('says nothing at all about failures when there were none', () => {
    show(
      ran([
        row('Heat (1995).m4v', 'given'),
        row('Alien (1979).m4v', 'already-there'),
        row('Tron (1982).m4v', 'nothing-found')
      ])
    )

    expect(screen.queryByRole('list'), 'no list where there is nothing to list').toBeNull()
    expect(document.body.textContent).not.toMatch(/could not be looked at/)
    expect(document.body.textContent).not.toMatch(/\b0 (files|problems)/)
    // And the run itself is still reported, so "nothing" means the list only.
    expect(screen.getByText(/1 given a picture/)).toBeDefined()
  })

  /*
   * Stopping is not failing. `notReached` counts the files the run never
   * opened, and they are untouched by definition — a stopped run that
   * reported them as faults would put a red mark against the rest of a
   * library for the crime of being further down the list.
   */
  it('keeps the list on a run that was stopped, and counts no unreached file as a failure', () => {
    show(
      ran(
        [row('Heat (1995).m4v', 'given'), row('Dune (2021).m4v', 'could-not-look', 'Permission denied')],
        true,
        7
      )
    )

    expect(screen.getByText(/Stopped — 7 not looked at, and untouched\./)).toBeDefined()
    expect(listed(), 'the seven are not listed and not counted').toEqual([
      'Dune (2021).m4v — Permission denied'
    ])
    expect(screen.getByText('1 file could not be looked at:')).toBeDefined()
  })

  /*
   * The decision this task had to make, pinned so that reversing it is a
   * test change rather than an accident.
   *
   * The two refusals are run-wide: `cannotWriteInPlace` asks where the
   * library is and where repairs are written, and gets the same answer for
   * every file. So listing the files a refusal applies to lists the whole
   * selection and says nothing the count above it did not, while the reason
   * — which is the part somebody can act on — is identical on every row.
   * One sentence for the run, a line per file for the failures.
   */
  it('lists only the files it could not look at, and says a refusal once for the run', () => {
    show(
      ran([
        row('A.m4v', 'not-in-place', ARTWORK_REFUSAL_WORDS['not-in-place']),
        row('B.m4v', 'not-in-place', ARTWORK_REFUSAL_WORDS['not-in-place']),
        row('C.m4v', 'not-in-place', ARTWORK_REFUSAL_WORDS['not-in-place']),
        row('D.m4v', 'could-not-look', 'Permission denied')
      ])
    )

    expect(listed()).toEqual(['D.m4v — Permission denied'])
    for (const refused of ['A.m4v', 'B.m4v', 'C.m4v']) {
      expect(listed().join(' '), `${refused} is not a line of its own`).not.toContain(refused)
    }
    // Said once, with its count, and carrying the reason somebody can act on.
    const banner = document.body.textContent ?? ''
    expect(banner).toContain('3 files were skipped rather than copied.')
    expect(banner).toContain(ARTWORK_REFUSAL_WORDS['not-in-place'])
    expect(banner.split('skipped rather than copied').length - 1, 'once, not three times').toBe(1)
  })

  /** Both refusals are named apart, because only one of them is somebody's to undo. */
  it('names a library on another machine apart from a setting that can be changed', () => {
    show(ran([row('A.m4v', 'another-machine', ARTWORK_REFUSAL_WORDS['another-machine'])]))
    const banner = document.body.textContent ?? ''
    expect(banner).toContain('1 file was skipped rather than copied.')
    expect(banner).toContain(ARTWORK_REFUSAL_WORDS['another-machine'])
    expect(banner, 'and not the reason belonging to the other one').not.toContain(
      ARTWORK_REFUSAL_WORDS['not-in-place']
    )
  })

  /*
   * The reassurance, which is only reassuring where it is true.
   *
   * It names two outcomes and calls those files fine. Shown on every
   * non-refusal row, it printed "those files are fine and are missing only a
   * picture" directly above the list of files that are not fine.
   */
  it('does not call the files it could not read fine', () => {
    show(ran([row('Heat (1995).m4v', 'given'), row('Dune (2021).m4v', 'could-not-look', 'Permission denied')]))
    const banner = document.body.textContent ?? ''
    expect(banner, 'they were left alone, which is true of them').toContain('The rest were left exactly as they were.')
    expect(banner, 'but they are not fine').not.toContain('those files are fine')
  })

  /*
   * The second thing the same sentence was false about, and the reason it is
   * a fixture of its own rather than another row in the one above.
   *
   * "Missing only a picture" is said of a file that is missing nothing: an
   * `already-there` row is a file that already carries one. A condition
   * narrowed just far enough to let `could-not-look` out would pass the test
   * above and go on saying this, so the two are asked separately.
   */
  it('does not say a file that already has a picture is missing one', () => {
    show(ran([row('Heat (1995).m4v', 'given'), row('Alien (1979).m4v', 'already-there')]))
    const banner = document.body.textContent ?? ''
    expect(banner, 'it was left alone, which is true of it').toContain('The rest were left exactly as they were.')
    expect(banner, 'but it is missing nothing').not.toContain('missing only a picture')
  })

  it('does call a file nothing was found for fine', () => {
    show(ran([row('Alien (1979).m4v', 'nothing-found')]))
    expect(document.body.textContent).toContain('those files are fine and are missing only a picture')
  })

  /*
   * The path, which the name cannot always stand in for: a library laid out
   * by folder has an `S01E02.m4v` under every show, and a list of bare names
   * would make two different failures look like one file reported twice.
   */
  it('carries the full path on every line it lists', () => {
    show(ran([row('S01E02.m4v', 'could-not-look', 'Permission denied')]))
    const item = within(screen.getByRole('list')).getByRole('listitem')
    expect(item.getAttribute('title')).toBe('/library/S01E02.m4v')
  })

  /*
   * The list scrolls at a hundred and eighty pixels, and a scrolling box is
   * not reachable by keyboard on its own. A mount that drops mid-run fails
   * files in the hundreds and the one somebody needs is as likely to be the
   * hundredth as the first, so a pointer cannot be the only way to the rest
   * of it.
   */
  it('can be scrolled by somebody who has no pointer', () => {
    show(ran([row('Dune (2021).m4v', 'could-not-look', 'Permission denied')]))
    const list = screen.getByRole('list')
    expect(list.getAttribute('tabindex'), 'a tab stop of its own').toBe('0')
    // And named, because a scrolling box with no name announces nothing
    // when focus lands on it.
    expect(list.getAttribute('aria-label')).toBe('Files that could not be looked at')
  })

  /** A row that reached the list with nothing to say still says that, rather than trailing off. */
  it('says so when a failure recorded no reason', () => {
    show(ran([row('Dune (2021).m4v', 'could-not-look')]))
    expect(listed()).toEqual(['Dune (2021).m4v — no reason was recorded'])
  })

  it('dismisses itself and nothing else', async () => {
    const onDismiss = show(ran([row('Dune (2021).m4v', 'could-not-look', 'Permission denied')]))
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  /*
   * The sentence a person reads to find out what happens next, pinned here
   * because the one thing it must not do is promise the write.
   *
   * It used to say the repair "writes the picture into the header", which
   * is false for a file whose own mode is Report only: the run stages it
   * and counts it as given, and the repair it queues then writes nothing
   * (§8.2 of the artwork design). What it says now is what the code
   * knows in every branch — that a repair exists, what it is for, and
   * that the repair itself reports what it did.
   */
  it('promises a repair on the Jobs tab, not a picture in the header', () => {
    show(ran([row('Heat (1995).m4v', 'given')]))
    const said = document.body.textContent ?? ''
    expect(said).toContain('has a repair on the Jobs tab to write the picture into the header')
    expect(said).toContain('each says there what it did once it has run')
    // The claim that cost this release its last finding.
    expect(said, 'must not promise the write itself').not.toContain('which writes the picture into the header')
  })

  /** No file was given one, so there is no repair to send anybody to. */
  it('says nothing about the Jobs tab when nothing was given a picture', () => {
    show(ran([row('Dune (2021).m4v', 'could-not-look', 'Permission denied')]))
    expect(document.body.textContent ?? '').not.toContain('Jobs tab')
  })
})
