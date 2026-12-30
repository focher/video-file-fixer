/**
 * The Actions menus, asked of the rendered screens.
 *
 * Each of these presses something, because whether a control is offered, and
 * whether it reaches the files it claims to, is not a question the source text
 * can answer.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../../src/renderer/src/App.js'
import ResultsTable from '../../src/renderer/src/components/ResultsTable.js'
import RepairDialog from '../../src/renderer/src/components/RepairDialog.js'
import JobsPanel from '../../src/renderer/src/components/JobsPanel.js'
import IntakePanel from '../../src/renderer/src/components/IntakePanel.js'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults.js'
import { analyzeFile } from '../../src/shared/plex/analyze.js'
import { summarizeRepair } from '../../src/shared/bulk.js'
import { actionsFor } from '../../src/shared/actions.js'
import { mainAudio, mkv, video } from '../fixtures.js'
import type { AnalysisResult, Job, RepairMode } from '../../src/shared/types.js'

const held = vi.hoisted(() => ({ entries: [] as unknown[] }))
vi.mock('../../src/renderer/src/library.js', async (original) => ({
  ...(await original<typeof import('../../src/renderer/src/library.js')>()),
  loadLibrary: async () => held.entries,
  writeLibrary: async () => undefined
}))

afterEach(cleanup)

function analysed(path: string, tags: Record<string, string> = {}): AnalysisResult {
  return analyzeFile(
    mkv([video(), mainAudio({ index: 1 })], { path, fileName: path.split('/').pop() ?? path, tags }),
    DEFAULT_SETTINGS
  )
}

/** A file with something to fix: it is a Matroska, and Plex clients want an MP4. */
const broken = (path: string): AnalysisResult => analysed(path)

const ALPHA = analysed('/library/Movies/Alpha (2001).mkv', { title: 'Alpha', date: '2001-01-01' })
const BRAVO = analysed('/library/Movies/Bravo (2002).mkv', { title: 'Bravo', date: '2002-01-01' })
const CHARLIE = analysed('/library/Movies/Charlie (2003).mkv', { title: 'Charlie', date: '2003-01-01' })

function table(
  results: AnalysisResult[],
  over: Partial<React.ComponentProps<typeof ResultsTable>> = {}
): Record<string, ReturnType<typeof vi.fn>> {
  const fns = {
    onRepair: vi.fn(),
    onLookUp: vi.fn(),
    onReveal: vi.fn(),
    onAction: vi.fn()
  }
  render(
    <ResultsTable
      results={results}
      jobs={new Map()}
      selected={new Set()}
      onToggleSelect={vi.fn()}
      onToggleAll={vi.fn()}
      onOpen={vi.fn()}
      overrides={{}}
      defaultMode="safe-remux"
      onSetMode={vi.fn()}
      settings={{ ...DEFAULT_SETTINGS, tmdbCredential: 'a-key' }}
      onApplyMetadata={vi.fn()}
      onContextMenu={vi.fn()}
      onRefresh={vi.fn()}
      refreshing={new Set()}
      sort={{ key: 'name', direction: 'asc' }}
      onSort={vi.fn()}
      {...fns}
      {...over}
    />
  )
  return fns
}

/**
 * A bridge that answers every call with nothing, and every `on…` subscription
 * with an unsubscribe, except for the few calls a test supplies.
 */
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

describe('the toolbar menu', () => {
  beforeEach(() => {
    ;(window as unknown as { videofilefixer: unknown }).videofilefixer = quietBridge({
      settings: { get: () => Promise.resolve(DEFAULT_SETTINGS) },
      overrides: { get: () => Promise.resolve({}) },
      app: { about: () => Promise.resolve({ version: '0.8.14' }), initialPaths: () => Promise.resolve([]) },
      environment: { get: () => Promise.resolve({ ready: true }) },
      intake: { list: () => Promise.resolve([]), sync: () => Promise.resolve() }
    })
    held.entries = [ALPHA, BRAVO, CHARLIE].map((one) => ({
      path: one.file.path,
      file: one.file,
      scannedAt: 1
    }))
  })

  it('shows the selection menu the selection hint for Give artwork, and the row menu the file one', async () => {
    const user = userEvent.setup()
    render(<App />)

    for (const box of await screen.findAllByRole('checkbox', { name: /^Select (?!all)/ })) await user.click(box)

    // The clause only the selection hint has: a run over many files reports
    // counts, and over one file there is nothing to count.
    const onlyOverASelection = 'how many of each and why'
    const [toolbar, firstRow] = screen.getAllByRole('button', { name: 'Actions' })

    await user.click(toolbar)
    const overSelection = await screen.findByRole('menuitem', { name: /^Give artwork/ })
    expect(overSelection.textContent).toContain(onlyOverASelection)
    expect(overSelection.textContent).toContain('renamed to your naming pattern')

    await user.click(firstRow)
    const overOne = await screen.findByRole('menuitem', { name: /^Give artwork/ })
    expect(overOne.textContent).not.toContain(onlyOverASelection)
    expect(overOne.textContent).toContain('renamed to your naming pattern')
  })

  it('is called Actions, and an action over a selection acts only on ticked rows that are on screen', async () => {
    const [one, two, three] = [
      analysed('/library/Movies/Keep One (2001).mkv', { title: 'Keep One', date: '2001-01-01' }),
      analysed('/library/Movies/Keep Two (2002).mkv', { title: 'Keep Two', date: '2002-01-01' }),
      analysed('/library/Movies/Drop Me (2003).mkv', { title: 'Drop Me', date: '2003-01-01' })
    ]
    held.entries = [one, two, three].map((one) => ({ path: one.file.path, file: one.file, scannedAt: 1 }))
    const written: string[] = []
    const user = userEvent.setup()
    render(<App />)

    const boxes = await screen.findAllByRole('checkbox', { name: /^Select (?!all)/ })
    expect(boxes).toHaveLength(3)
    for (const box of boxes) await user.click(box)
    expect(screen.getByText('3 selected')).not.toBeNull()
    // Rescan is a control over the list, beside the selection, and it is not
    // an item in the menu below.
    expect((screen.getByRole('button', { name: 'Rescan' }) as HTMLButtonElement).disabled).toBe(false)

    // Narrow the list so one of the three is no longer on screen.
    await user.click(screen.getByRole('button', { name: 'Search files and folders' }))
    await user.type(screen.getByRole('searchbox'), 'Keep')
    await waitFor(() => expect(screen.getByText(/2 selected/)).not.toBeNull())
    expect(screen.getByText(/1 hidden/)).not.toBeNull()

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (text: string) => (written.push(text), Promise.resolve()) }
    })
    // The toolbar's own menu: the first button of that name, ahead of the rows'.
    const menus = screen.getAllByRole('button', { name: 'Actions' })
    await user.click(menus[0])
    expect(screen.queryByRole('menuitem', { name: /Rescan/ })).toBeNull()
    await user.click(await screen.findByRole('menuitem', { name: /^Copy report/ }))

    await waitFor(() => expect(written).toHaveLength(1))
    expect(written[0]).toContain('Keep One (2001).mkv')
    expect(written[0]).toContain('Keep Two (2002).mkv')
    expect(written[0]).not.toContain('Drop Me (2003).mkv')
  })
})

describe('a row', () => {
  it('has its own Actions menu with the file-scope list, in list order', async () => {
    const user = userEvent.setup()
    table([ALPHA])

    await user.click(screen.getByRole('button', { name: /^Actions/ }))
    const labels = (await screen.findAllByRole('menuitem')).map((item) => item.querySelector('.menu-button-label')?.textContent)
    expect(labels).toEqual(actionsFor('file').map((action) => action.label))
  })

  it('keeps a direct Repair button that repairs in the file\u2019s own mode', async () => {
    const user = userEvent.setup()
    const { onRepair } = table([broken('/library/Movies/Broken (2000).mkv')])

    await user.click(screen.getByRole('button', { name: /^Repair / }))
    expect(onRepair.mock.calls).toEqual([[['/library/Movies/Broken (2000).mkv']]])
  })

  it('refuses on the direct Repair button what the file\u2019s own mode cannot do, and says why', () => {
    const needsEncode = analyzeFile(
      mkv([video({ language: 'eng', codec: 'vp8' }), mainAudio({ index: 1, language: 'eng' })], {
        path: '/library/Movies/Old (1990).mkv',
        fileName: 'Old (1990).mkv'
      }),
      DEFAULT_SETTINGS
    )
    table([needsEncode])

    const button = screen.getByRole('button', { name: /^Repair / }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.title).toContain('does not allow')
  })

  it('no longer has the two force icons, nor an icon for what the menu now holds', () => {
    table([broken('/library/Movies/Broken (2000).mkv')])

    expect(screen.queryByRole('button', { name: /^Safe remux/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Force transcode/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Look up / })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Copy a diagnostic report/ })).toBeNull()
  })

  it('sends the menu\u2019s Repair to the options screen, and Edit tracks to the dialog with one path', async () => {
    const user = userEvent.setup()
    const { onRepair, onAction } = table([broken('/library/Movies/Broken (2000).mkv')])

    await user.click(screen.getByRole('button', { name: /^Actions/ }))
    await user.click(await screen.findByRole('menuitem', { name: /^Repair/ }))
    expect(onRepair).toHaveBeenCalledWith(['/library/Movies/Broken (2000).mkv'], undefined, true)

    await user.click(screen.getByRole('button', { name: /^Actions/ }))
    await user.click(await screen.findByRole('menuitem', { name: /^Edit tracks/ }))
    expect(onAction).toHaveBeenCalledWith('edit-tracks', '/library/Movies/Broken (2000).mkv')
  })

  it('puts the row\u2019s report on the clipboard', async () => {
    const written: string[] = []
    const user = userEvent.setup()
    table([ALPHA])
    // `userEvent.setup` installs its own clipboard, so it is replaced after.
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (text: string) => (written.push(text), Promise.resolve()) }
    })

    await user.click(screen.getByRole('button', { name: /^Actions/ }))
    await user.click(await screen.findByRole('menuitem', { name: /^Copy report/ }))
    await waitFor(() => expect(written).toHaveLength(1))
    expect(written[0]).toContain('Alpha (2001).mkv')
  })
})

describe('Repair\u2019s options', () => {
  const FILES = [broken('/library/Movies/One (2000).mkv'), analysed('/library/Movies/Two (2000).mkv')]
  // A file that only a re-encode fixes, so the three ways give three answers.
  const NEEDS_ENCODE = analyzeFile(
    mkv([video({ language: 'eng', codec: 'vp8' }), mainAudio({ index: 1, language: 'eng' })], {
      path: '/library/Movies/Old (1990).mkv',
      fileName: 'Old (1990).mkv'
    }),
    DEFAULT_SETTINGS
  )

  function dialog(): ReturnType<typeof vi.fn> {
    const onConfirm = vi.fn()
    render(
      <RepairDialog
        summarize={(way?: RepairMode) => summarizeRepair([...FILES, NEEDS_ENCODE], {}, 'safe-remux', way)}
        total={3}
        settings={DEFAULT_SETTINGS}
        mayRename={false}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />
    )
    return onConfirm
  }

  it('offers the three ways to run it, starting on the file\u2019s own mode', () => {
    dialog()

    const ways = screen.getAllByRole('radio', { name: /Each file|Lossless fixes only|Allow a re-encode/ })
    expect(ways).toHaveLength(3)
    expect((ways[0] as HTMLInputElement).checked).toBe(true)
  })

  it('says the counts back again when the choice changes, and passes the choice on', async () => {
    const user = userEvent.setup()
    const onConfirm = dialog()
    const sentences = (): string => screen.getByRole('list').textContent ?? ''

    expect(sentences()).toContain('needs a re-encode its mode does not allow')
    expect(sentences()).not.toContain('video re-encoded')

    await user.click(screen.getByRole('radio', { name: /Allow a re-encode/ }))
    expect(sentences()).toContain('video re-encoded')
    expect(sentences()).not.toContain('its mode does not allow')

    await user.click(screen.getByRole('button', { name: 'Start' }))
    expect(onConfirm).toHaveBeenCalledWith(undefined, 'force-transcode')
  })

  it('passes lossless only as safe-remux', async () => {
    const user = userEvent.setup()
    const onConfirm = dialog()

    await user.click(screen.getByRole('radio', { name: /Lossless fixes only/ }))
    await user.click(screen.getByRole('button', { name: 'Start' }))
    expect(onConfirm).toHaveBeenCalledWith(undefined, 'safe-remux')
  })
})

describe('the word Bulk', () => {
  it('is on none of the three lists', async () => {
    const user = userEvent.setup()
    const job: Job = {
      id: 'j1',
      sourcePath: ALPHA.file.path,
      outputPath: ALPHA.file.path,
      strategy: 'remux',
      mode: 'safe-remux',
      state: 'done',
      outcome: 'repaired',
      progress: { fraction: 1 },
      log: []
    }
    render(
      <JobsPanel
        jobs={[job]}
        resultsByPath={new Map([[ALPHA.file.path, ALPHA]])}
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
    await user.click(screen.getAllByRole('checkbox')[1])
    expect(screen.getByRole('button', { name: /^Actions/ })).not.toBeNull()
    expect(document.body.innerHTML).not.toMatch(/bulk/i)
    cleanup()

    render(
      <IntakePanel
        items={[]}
        enabled
        watching={['/watch']}
        selected={new Set()}
        known={() => false}
        dismissedCount={0}
        hideDismissed={false}
        sort={{ key: 'arrived', direction: 'desc' } as never}
        canLookUp
        lookUpHint=""
        onHideDismissed={vi.fn()}
        onSort={vi.fn()}
        onToggleSelect={vi.fn()}
        onToggleAll={vi.fn()}
        onClearSelection={vi.fn()}
        onPoll={vi.fn()}
        onRelease={vi.fn()}
        onRetry={vi.fn()}
        onDiscard={vi.fn()}
        onRestore={vi.fn()}
        onClearSettled={vi.fn()}
        onReveal={vi.fn()}
        onIdentify={vi.fn()}
        onLookUp={vi.fn()}
        onChooseMatch={vi.fn()}
        onProcess={vi.fn()}
        onOpenSettings={vi.fn()}
      />
    )
    expect(screen.getByRole('button', { name: /^Actions/ })).not.toBeNull()
    expect(document.body.innerHTML).not.toMatch(/bulk/i)
  })

  it('is not in the Queue\u2019s menu either, which keeps its own three items', async () => {
    const user = userEvent.setup()
    render(
      <JobsPanel
        jobs={[
          {
            id: 'j1',
            sourcePath: ALPHA.file.path,
            outputPath: ALPHA.file.path,
            strategy: 'remux',
            mode: 'safe-remux',
            state: 'done',
            outcome: 'repaired',
            progress: { fraction: 1 },
            log: []
          } as Job
        ]}
        resultsByPath={new Map([[ALPHA.file.path, ALPHA]])}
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
    await user.click(screen.getAllByRole('checkbox')[1])
    await user.click(screen.getByRole('button', { name: /^Actions/ }))
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem')
    expect(items.map((item) => item.querySelector('.menu-button-label')?.textContent)).toEqual([
      'Stop (0)',
      'Clear from the list (1)',
      'Copy reports (1)'
    ])
  })
})

describe('Rescan', () => {
  it('is a button over the list, and not an item in the Actions menu', async () => {
    const user = userEvent.setup()
    table([ALPHA])
    await user.click(screen.getByRole('button', { name: /^Actions/ }))
    expect(screen.queryByRole('menuitem', { name: /Rescan/ })).toBeNull()
  })
})
