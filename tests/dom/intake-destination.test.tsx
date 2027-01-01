/**
 * Where an arrival is bound for, said before it gets there.
 *
 * The pane used to name a path only once the file had been written, which is
 * exactly too late: by then the conversion has run and a wrong root has
 * already been used. The destination is known the moment the match is
 * accepted, so the row says it from that moment — the folder on the row,
 * where a wrong root is caught at a glance, and the full path behind it.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import IntakePanel from '../../src/renderer/src/components/IntakePanel.js'
import type { IntakeItem } from '../../src/shared/intake/types.js'
import { DEFAULT_INTAKE_SORT } from '../../src/shared/intake/sort.js'

afterEach(cleanup)

// The detail pane reads the two pictures the moment a row is opened. Neither
// is what these tests are about, and a pane with no artwork still has to say
// where the file is going.
;(window as unknown as { videofilefixer: unknown }).videofilefixer = {
  metadata: { artwork: () => Promise.resolve(undefined) }
}

function arrival(over: Partial<IntakeItem>): IntakeItem {
  return {
    id: 'one',
    sourcePath: '/watch/Arrival.mkv',
    fileName: 'Arrival.mkv',
    sizeBytes: 1,
    seenAt: 1_700_000_000_000,
    since: 1_700_000_000_000,
    stage: 'waiting',
    note: 'Seen.',
    log: [],
    ...over
  } as IntakeItem
}

function show(items: IntakeItem[]): void {
  const nothing = (): void => undefined
  render(
    <IntakePanel
      items={items}
      enabled={true}
      watching={['/watch']}
      selected={new Set()}
      known={() => true}
      dismissedCount={0}
      hideDismissed={false}
      sort={DEFAULT_INTAKE_SORT}
      canLookUp={true}
      lookUpHint=""
      onHideDismissed={nothing}
      onSort={nothing}
      onToggleSelect={nothing}
      onToggleAll={nothing}
      onClearSelection={nothing}
      onPoll={nothing}
      onRelease={nothing}
      onRetry={nothing}
      onDiscard={nothing}
      onRestore={nothing}
      onClearSettled={nothing}
      onReveal={nothing}
      onIdentify={nothing}
      onLookUp={nothing}
      onChooseMatch={nothing}
      onProcess={nothing}
      onOpenSettings={nothing}
    />
  )
}

describe('the destination in the Arrivals pane', () => {
  it('names the folder a converting arrival is bound for, before anything is written', () => {
    show([
      arrival({
        stage: 'converting',
        note: 'Converting.',
        destination: '/Volumes/MEDIA/Movies/Arrival (2016)/Arrival (2016)'
      })
    ])
    expect(screen.getByText('/Volumes/MEDIA/Movies/Arrival (2016)')).toBeTruthy()
  })

  it('shows the folder on the row and keeps the whole path in the title', () => {
    show([
      arrival({
        stage: 'checking',
        destination: 'Z:\\Movies\\Arrival (2016)\\Arrival (2016)'
      })
    ])
    const cell = screen.getByText('Z:\\Movies\\Arrival (2016)')
    expect(cell.getAttribute('title')).toContain('Z:\\Movies\\Arrival (2016)\\Arrival (2016)')
  })

  it('says nothing for an arrival whose destination is not worked out yet', () => {
    show([arrival({ stage: 'waiting' })])
    expect(screen.queryByText(/Going to/)).toBeNull()
    expect(document.querySelector('.intake-going')?.textContent).toBe('')
  })

  it('gives the column a heading of its own', () => {
    show([arrival({})])
    expect(screen.getByText('Destination')).toBeTruthy()
  })

  it('names the destination in the opened detail while the file is still in flight', async () => {
    show([
      arrival({
        stage: 'converting',
        destination: '/Volumes/MEDIA/Movies/Arrival (2016)/Arrival (2016)',
        writtenTo: '/scratch/.videofilefixer-abc-Arrival.m4v'
      })
    ])
    await userEvent.click(screen.getByText('Arrival.mkv'))
    const detail = document.querySelector('.intake-detail') as HTMLElement
    expect(within(detail).getByText('Going to')).toBeTruthy()
    expect(within(detail).getByText('Written to')).toBeTruthy()
  })

  it('does not say "going to" about a file that has arrived', async () => {
    const placed = '/Volumes/MEDIA/Movies/Arrival (2016)/Arrival (2016).m4v'
    show([arrival({ stage: 'done', destination: placed, writtenTo: placed })])
    await userEvent.click(screen.getByText('Arrival.mkv'))
    const detail = document.querySelector('.intake-detail') as HTMLElement
    expect(within(detail).queryByText('Going to')).toBeNull()
    expect(within(detail).getByText('Placed at')).toBeTruthy()
  })
})
