/**
 * The attribution on the queue, asked of the rendered panel.
 *
 * This is the surface the whole-branch review found uncredited, and the one
 * where a person can read a service's answer without ever opening a screen
 * that explains where it came from: a repair that identified its own file
 * puts the series, the numbers and the episode's own title into the row and
 * into the first line of its log, and nothing else about the lookup is ever
 * shown. The log entry carries the attribution as text, because the log is
 * copied and saved; the panel has to carry the link.
 *
 * It is a document test rather than a source-text one because the question
 * is whether the credit is on the screen for a given queue — which the
 * source cannot answer, since the condition is over the rows that survived
 * two filters.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import JobsPanel from '../../src/renderer/src/components/JobsPanel.js'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults.js'
import { analyzeFile } from '../../src/shared/plex/analyze.js'
import { mainAudio, mkv, video } from '../fixtures.js'
import type { AnalysisResult, Job } from '../../src/shared/types.js'

afterEach(cleanup)

/**
 * The row the queue draws, which is the answer itself.
 *
 * A repair that looked its own file up writes what it found into the tags
 * before it queues anything, so the title on the row is the service's words
 * and not the file name's. That is the thing the credit is owed for, so the
 * tests assert it is there before they assert anything about the credit.
 */
function analysed(path: string, tags: Record<string, string>): AnalysisResult {
  return analyzeFile(
    mkv([video(), mainAudio({ index: 1 })], { path, fileName: path.split('/').pop() ?? path, tags }),
    DEFAULT_SETTINGS
  )
}

const EPISODE = analysed('/library/TV/Dark/Dark - S01E03.mkv', {
  show: 'Dark',
  season_number: '1',
  episode_sort: '3',
  title: 'Past and Present'
})
const FILM = analysed('/library/Movies/Dune (2021).mkv', { title: 'Dune', date: '2021-10-22' })

/** A finished repair, with whatever its lookup is claimed to have settled. */
function job(over: Partial<Job> = {}): Job {
  return {
    id: 'j1',
    sourcePath: '/library/TV/Dark/Dark - S01E03.mkv',
    outputPath: '/library/TV/Dark/Dark - S01E03.mp4',
    strategy: 'remux',
    mode: 'safe-remux',
    state: 'done',
    outcome: 'repaired',
    progress: { fraction: 1 },
    log: [{ at: 1, level: 'info', text: 'Identified as Dark S1E3 — Past and Present', detail: 'searched   x' }],
    ...over
  }
}

function show(jobs: Job[], results: AnalysisResult[] = [EPISODE]): void {
  render(
    <JobsPanel
      jobs={jobs}
      resultsByPath={new Map(results.map((one) => [one.file.path, one]))}
      settings={DEFAULT_SETTINGS}
      onCancel={vi.fn()}
      onCancelAll={vi.fn()}
      onClear={vi.fn()}
      onClearQueue={vi.fn()}
      onMove={vi.fn()}
      onReveal={vi.fn()}
      onSave={vi.fn(async () => undefined)}
    />
  )
}

/** The credit itself: the licence asks for a direct link, so that is what is looked for. */
const creditLink = (): HTMLAnchorElement | null =>
  screen.queryByRole('link', { name: 'TheTVDB.com' }) as HTMLAnchorElement | null

describe('the queue, when a repair identified the file itself', () => {
  it('shows TheTVDB a link where one of its answers is on the screen', () => {
    show([job({ creditsTvdb: true })])

    // The answer is on screen — this is the premise, and without it the
    // credit below would be attached to nothing.
    expect(screen.getByText(/Past and Present/)).not.toBeNull()
    const link = creditLink()
    expect(link).not.toBeNull()
    expect(link?.getAttribute('href')).toBe('https://thetvdb.com')
    expect(link?.getAttribute('target')).toBe('_blank')
  })

  it('leaves the credit off a queue whose answers came from somewhere else', () => {
    show(
      [
        job({
          sourcePath: FILM.file.path,
          log: [{ at: 1, level: 'info', text: 'Identified as Dune', detail: 'searched   x' }]
        })
      ],
      [FILM]
    )

    // Drawn, and drawn without the credit: a panel that rendered nothing at
    // all would otherwise pass this.
    expect(screen.getByText(/Dune/)).not.toBeNull()
    expect(creditLink()).toBeNull()
  })

  it('credits the queue when any one job in it came from TheTVDB', () => {
    show([
      job({ id: 'a', sourcePath: FILM.file.path, log: [{ at: 1, level: 'info', text: 'Identified as Dune' }] }),
      job({ id: 'b', creditsTvdb: true })
    ], [EPISODE, FILM])

    expect(creditLink()).not.toBeNull()
  })

  /*
   * The credit follows what is drawn, not what is held. "Hide completed"
   * covers every successful repair, and a credit left standing over a list
   * with nothing in it is the about-page position this project rejected —
   * in reverse.
   */
  it('takes the credit away with the rows it belonged to', async () => {
    const user = userEvent.setup()
    show([job({ creditsTvdb: true })])
    expect(creditLink()).not.toBeNull()

    await user.click(screen.getByRole('checkbox', { name: /Hide completed/ }))

    expect(screen.queryByText(/Past and Present/)).toBeNull()
    expect(creditLink()).toBeNull()
  })

  /*
   * What the person can take away with them. The panel's link cannot be
   * pasted into a mail or saved into a file, so the log entry carries the
   * address in text — and this is the screen those two actions are started
   * from.
   */
  it('keeps the attribution in the log entry itself, where it can be copied', async () => {
    const user = userEvent.setup()
    const detail =
      'searched   Dark.S01E03.mkv\n\nSeries and episode information is provided by TheTVDB.com ' +
      '(https://thetvdb.com). Please consider adding missing information or subscribing.'
    show([
      job({
        creditsTvdb: true,
        log: [{ at: 1, level: 'info', text: 'Identified as Dark S1E3 — Past and Present', detail }]
      })
    ])

    await user.click(screen.getByRole('button', { name: /1 step/ }))

    const log = document.querySelector('.joblog')
    expect(log).not.toBeNull()
    expect(within(log as HTMLElement).getByText(/https:\/\/thetvdb\.com/)).not.toBeNull()
  })
})
