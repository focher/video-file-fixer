/**
 * The three lists a person ticks rows in, asked the same questions.
 *
 * Library, Arrivals and the Queue each answer a tick, a select-all and a
 * shift-click, and they had drifted: Arrivals' select-all replaced the
 * selection where the other two merged into it, and Arrivals did not say how
 * many ticks a filter was covering. These cases render each list's own
 * component and drive its own controls — the Library and Arrivals through the
 * real `App`, the Queue through the real `JobsPanel` — because the point is to
 * catch the one of three that behaves differently, and a driver that hid the
 * three behind one abstraction would hide that too.
 *
 * Every case has the same shape: rows `Keep A`, `Keep B` and `Keep C` are
 * always on screen, and `Hide H` is the one a filter can cover.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../../src/renderer/src/App.js'
import JobsPanel from '../../src/renderer/src/components/JobsPanel.js'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults.js'
import { analyzeFile } from '../../src/shared/plex/analyze.js'
import { mainAudio, mkv, video } from '../fixtures.js'
import type { IntakeItem } from '../../src/shared/intake/types.js'
import type { AnalysisResult, Job } from '../../src/shared/types.js'

const held = vi.hoisted(() => ({ entries: [] as unknown[] }))
vi.mock('../../src/renderer/src/library.js', async (original) => ({
  ...(await original<typeof import('../../src/renderer/src/library.js')>()),
  loadLibrary: async () => held.entries,
  writeLibrary: async () => undefined
}))

afterEach(cleanup)

const NAMES = ['Keep A', 'Keep B', 'Keep C', 'Hide H']

function film(name: string): AnalysisResult {
  return analyzeFile(
    mkv([video(), mainAudio({ index: 1 })], {
      path: `/library/Movies/${name} (2001).mkv`,
      fileName: `${name} (2001).mkv`,
      tags: { title: name, date: '2001-01-01' }
    }),
    DEFAULT_SETTINGS
  )
}

function quietBridge(supplied: Record<string, Record<string, unknown>>): unknown {
  const groups = new Map<string, unknown>()
  return new Proxy(
    {},
    {
      get: (_target, group: string) => {
        if (!groups.has(group)) {
          groups.set(
            group,
            new Proxy(supplied[group] ?? {}, {
              get: (own, name: string) =>
                name in own
                  ? own[name]
                  : name.startsWith('on')
                    ? () => () => undefined
                    : () => Promise.resolve(undefined)
            })
          )
        }
        return groups.get(group)
      }
    }
  )
}

function arrival(name: string): IntakeItem {
  return {
    id: `arrival-${name}`,
    sourcePath: `/watch/${name}.mkv`,
    fileName: `${name}.mkv`,
    watchRoot: '/watch',
    seenAt: 1,
    stage: 'done',
    since: 1,
    note: '',
    // The one a filter covers: "Hide dismissed" leaves it out.
    ...(name === 'Hide H' ? { dismissedAt: 5 } : {}),
    log: []
  } as IntakeItem
}

function queued(name: string): Job {
  return {
    id: `job-${name}`,
    sourcePath: `/library/Movies/${name}.mkv`,
    outputPath: `/library/Movies/${name}.mp4`,
    strategy: 'remux',
    mode: 'safe-remux',
    // "Hide completed" leaves out the finished one and nothing else.
    state: name === 'Hide H' ? 'done' : 'queued',
    ...(name === 'Hide H' ? { outcome: 'repaired' as const } : {}),
    progress: { fraction: name === 'Hide H' ? 1 : 0 },
    log: []
  } as Job
}

/** What a person can do to one list, written against that list's own controls. */
interface Driver {
  name: string
  open(): Promise<void>
  row(name: string): HTMLInputElement
  header(): HTMLInputElement
  /** Cover the one row the filter covers, and uncover it. */
  hide(): Promise<void>
  reveal(): Promise<void>
}

const user = userEvent.setup()
const rowBox = (name: string): HTMLInputElement =>
  screen.getByRole('checkbox', { name: new RegExp(`^Select .*${name}`) }) as HTMLInputElement
const headerBox = (): HTMLInputElement =>
  screen.getByRole('checkbox', { name: /^(Select|Unselect) all (files|arrivals|repairs)$/ }) as HTMLInputElement

const library: Driver = {
  name: 'library',
  async open() {
    held.entries = NAMES.map(film).map((one) => ({ path: one.file.path, file: one.file, scannedAt: 1 }))
    ;(window as unknown as { videofilefixer: unknown }).videofilefixer = quietBridge({
      settings: { get: () => Promise.resolve(DEFAULT_SETTINGS) },
      overrides: { get: () => Promise.resolve({}) },
      app: { about: () => Promise.resolve({ version: '0.8.14' }), initialPaths: () => Promise.resolve([]) },
      environment: { get: () => Promise.resolve({ ready: true }) },
      intake: { list: () => Promise.resolve([]), sync: () => Promise.resolve() }
    })
    render(<App />)
    await screen.findByRole('checkbox', { name: /^Select Keep A/ })
  },
  row: rowBox,
  header: headerBox,
  async hide() {
    await user.click(screen.getByRole('button', { name: 'Search files and folders' }))
    await user.type(screen.getByRole('searchbox'), 'Keep')
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: /^Select Hide H/ })).toBeNull())
  },
  async reveal() {
    // Nothing to undo when the search was never opened.
    const search = screen.queryByRole('searchbox')
    if (search) await user.clear(search)
    await screen.findByRole('checkbox', { name: /^Select Hide H/ })
  }
}

const arrivals: Driver = {
  name: 'arrivals',
  async open() {
    const items = NAMES.map(arrival)
    ;(window as unknown as { videofilefixer: unknown }).videofilefixer = quietBridge({
      settings: {
        get: () =>
          Promise.resolve({ ...DEFAULT_SETTINGS, intakeEnabled: true, intakeWatchFolders: ['/watch'] })
      },
      overrides: { get: () => Promise.resolve({}) },
      app: { about: () => Promise.resolve({ version: '0.8.14' }), initialPaths: () => Promise.resolve([]) },
      environment: { get: () => Promise.resolve({ ready: true }) },
      intake: { list: () => Promise.resolve(items), sync: () => Promise.resolve() }
    })
    held.entries = []
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /^Arrivals/ }))
    await screen.findByRole('checkbox', { name: /^Select all arrivals|^Unselect all arrivals/ })
    // Dismissed arrivals are left out until asked for, so the list starts
    // with the covered row hidden; show it so it can be ticked.
    await this.reveal()
  },
  row: rowBox,
  header: headerBox,
  async hide() {
    const toggle = screen.getByRole('checkbox', { name: /Hide dismissed/ }) as HTMLInputElement
    if (!toggle.checked) await user.click(toggle)
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: /^Select Hide H/ })).toBeNull())
  },
  async reveal() {
    const toggle = screen.getByRole('checkbox', { name: /Hide dismissed/ }) as HTMLInputElement
    if (toggle.checked) await user.click(toggle)
    await screen.findByRole('checkbox', { name: /^Select Hide H/ })
  }
}

const queue: Driver = {
  name: 'queue',
  async open() {
    render(
      <JobsPanel
        jobs={NAMES.map(queued)}
        resultsByPath={new Map()}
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
    await screen.findByRole('checkbox', { name: /^Select Keep A/ })
  },
  row: rowBox,
  header: headerBox,
  async hide() {
    const toggle = screen.getByRole('checkbox', { name: /Hide completed/ }) as HTMLInputElement
    if (!toggle.checked) await user.click(toggle)
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: /^Select Hide H/ })).toBeNull())
  },
  async reveal() {
    const toggle = screen.getByRole('checkbox', { name: /Hide completed/ }) as HTMLInputElement
    if (toggle.checked) await user.click(toggle)
    await screen.findByRole('checkbox', { name: /^Select Hide H/ })
  }
}

const LISTS = [library, arrivals, queue]

beforeEach(() => {
  vi.stubGlobal('confirm', () => true)
})

describe.each(LISTS)('$name', (list) => {
  it('select-all adds the visible rows to the selection', async () => {
    await list.open()
    await user.click(list.row('Hide H'))
    await list.hide()

    await user.click(list.header())
    await list.reveal()

    // The tick on the row the filter was covering survived, and the rows that
    // were on screen were ticked beside it.
    expect(list.row('Hide H').checked).toBe(true)
    for (const name of ['Keep A', 'Keep B', 'Keep C']) expect(list.row(name).checked).toBe(true)
  })

  it('select-all over a full selection unticks only the rows on screen', async () => {
    await list.open()
    await user.click(list.row('Hide H'))
    await user.click(list.header())
    await list.reveal()
    // Everything is ticked now; hide one, then untick all that is shown.
    await list.hide()
    await user.click(list.header())
    await list.reveal()

    expect(list.row('Hide H').checked).toBe(true)
    for (const name of ['Keep A', 'Keep B', 'Keep C']) expect(list.row(name).checked).toBe(false)
  })

  it('reports the ticks a filter is covering', async () => {
    await list.open()
    await user.click(list.row('Keep A'))
    await user.click(list.row('Hide H'))
    expect(screen.queryByText(/hidden/)).toBeNull()

    await list.hide()

    expect(screen.getByText(/1 selected/)).not.toBeNull()
    expect(screen.getByText(/1 hidden/)).not.toBeNull()
  })

  it('has a header box that says what it will do', async () => {
    await list.open()
    const before = list.header()
    expect(before.getAttribute('aria-label')).toMatch(/^Select all /)
    expect(before.getAttribute('title')).toBe('Select all')

    await user.click(before)

    const after = list.header()
    expect(after.checked).toBe(true)
    expect(after.getAttribute('aria-label')).toMatch(/^Unselect all /)
    expect(after.getAttribute('title')).toBe('Unselect all')
  })

  it('tells a row box how to take a run', async () => {
    await list.open()
    expect(list.row('Keep A').getAttribute('title')).toMatch(/^Shift-click/)
  })

  it('shift-click after select-all takes no run until a row has been clicked', async () => {
    await list.open()
    await list.hide()
    await user.click(list.header())
    for (const name of ['Keep A', 'Keep B', 'Keep C']) expect(list.row(name).checked).toBe(true)

    // Select-all is not a row anybody clicked, so there is nothing to measure
    // a run from: the shift is ignored and only this row changes.
    await user.keyboard('{Shift>}')
    await user.click(list.row('Keep C'))
    await user.keyboard('{/Shift}')
    expect(list.row('Keep A').checked).toBe(true)
    expect(list.row('Keep B').checked).toBe(true)
    expect(list.row('Keep C').checked).toBe(false)

    // A plain click sets the anchor; shift-click then takes the run, to the
    // state the clicked row is moving to.
    await user.click(list.row('Keep A'))
    expect(list.row('Keep A').checked).toBe(false)
    await user.keyboard('{Shift>}')
    await user.click(list.row('Keep C'))
    await user.keyboard('{/Shift}')
    for (const name of ['Keep A', 'Keep B', 'Keep C']) expect(list.row(name).checked).toBe(true)
  })
})
