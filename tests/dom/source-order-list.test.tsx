/**
 * The source order control, driven the way a person drives it.
 *
 * The rest of this folder's siblings read a component's source as text and
 * match substrings, which catches wording drift and nothing else. That is how
 * this control shipped with its keyboard route and its end-of-list behaviour
 * attested by a regular expression: the source says `aria-disabled`, so the
 * test said the button was guarded, and no test anywhere could tell whether
 * pressing it reordered the list. So these render the real component into a
 * document and press the real buttons. Two of them cannot be written any
 * other way — the one that presses a guarded button to see that nothing
 * moves, and the one that checks an id with no row survives an edit — and
 * they are the reason the folder exists.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SourceOrderList, { type SourceRow } from '../../src/renderer/src/components/SourceOrderList.js'
import { whereToSetUp } from '../../src/renderer/src/components/SettingsPanel.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { isSetUp } from '@shared/metadata/credentials.js'
import { ARTWORK_SOURCES, ARTWORK_SOURCE_ORDER } from '@shared/plex/artwork-order.js'
import type { AppSettings } from '@shared/types.js'

// Each project's suite gets a fresh document; the control is controlled, so a
// leftover render would answer the next test's queries with the last one's rows.
afterEach(cleanup)

/** Every id there is, in the order a newly ticked one is placed by. */
const REGISTRY = ['neighbours', 'apple', 'tvdb', 'radarr', 'tmdb']

// Two of these are deliberately not set up, one of which is never ticked: the
// notice belongs to the tick, not to the source.
const ROWS: Record<string, SourceRow> = {
  neighbours: { name: 'Neighbouring files', hint: 'What the folder already says', setUp: true, setUpAt: '' },
  apple: { name: 'Apple TV', hint: 'Titles and artwork, no key needed', setUp: true, setUpAt: '' },
  tvdb: { name: 'TheTVDB', hint: 'Episode titles', setUp: false, setUpAt: 'Add the key above.' },
  radarr: { name: 'Radarr', hint: 'What the library already believes', setUp: false, setUpAt: 'Add its address above.' },
  tmdb: { name: 'The Movie Database', hint: 'Posters and backdrops', setUp: true, setUpAt: '' }
}

const show = (value: readonly string[]): Mock<(ids: string[]) => void> => {
  const onChange = vi.fn<(ids: string[]) => void>()
  render(<SourceOrderList value={value} registry={REGISTRY} rows={ROWS} onChange={onChange} />)
  return onChange
}

/** The ordered list is always drawn; the "not asked" one only when it has rows. */
const asked = (): HTMLElement => screen.getAllByRole('list')[0]
const notAsked = (): HTMLElement => screen.getAllByRole('list')[1]

/** The names a list shows, top to bottom, which is the order it is claiming. */
const names = (list: HTMLElement): string[] =>
  within(list)
    .getAllByRole('listitem')
    .map((row) => row.querySelector('.source-name')?.textContent ?? '')

const button = (name: string): HTMLButtonElement => screen.getByRole('button', { name })

describe('the source order list', () => {
  it('draws the ticked sources in the saved order and the rest under "Not asked"', () => {
    show(['tmdb', 'neighbours', 'tvdb'])

    // The saved order, not the registry's: tmdb is last in the registry.
    expect(names(asked())).toEqual(['The Movie Database', 'Neighbouring files', 'TheTVDB'])
    expect(screen.getByText('Not asked')).not.toBeNull()
    expect(names(notAsked())).toEqual(['Apple TV', 'Radarr'])
  })

  it('leaves the order alone when the last row\u2019s down button is pressed, and keeps it focusable', async () => {
    const user = userEvent.setup()
    const onChange = show(['neighbours', 'tvdb', 'tmdb'])
    const down = button('Move The Movie Database down')

    // Marked up as unavailable rather than disabled, because a `disabled`
    // button is skipped by the Tab order and the keyboard route is the whole
    // reason these are buttons instead of a drag handle.
    expect(down.getAttribute('aria-disabled')).toBe('true')
    expect(down.disabled).toBe(false)
    down.focus()
    expect(document.activeElement).toBe(down)

    // Which only matters if it refuses to do anything when it is reached.
    await user.click(down)
    await user.keyboard('{Enter}')
    expect(onChange).not.toHaveBeenCalled()
    expect(names(asked())).toEqual(['Neighbouring files', 'TheTVDB', 'The Movie Database'])
  })

  it('leaves the order alone when the first row\u2019s up button is pressed, and keeps it focusable', async () => {
    const user = userEvent.setup()
    const onChange = show(['neighbours', 'tvdb', 'tmdb'])
    const up = button('Move Neighbouring files up')

    expect(up.getAttribute('aria-disabled')).toBe('true')
    expect(up.disabled).toBe(false)
    up.focus()
    expect(document.activeElement).toBe(up)

    await user.click(up)
    await user.keyboard('{Enter}')
    expect(onChange).not.toHaveBeenCalled()
    expect(names(asked())).toEqual(['Neighbouring files', 'TheTVDB', 'The Movie Database'])
  })

  it('moves a row up by exactly one position, once, when its up button is pressed', async () => {
    const user = userEvent.setup()
    const onChange = show(['neighbours', 'tvdb', 'tmdb'])
    const up = button('Move The Movie Database up')

    expect(up.getAttribute('aria-disabled')).toBeNull()
    await user.click(up)

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0][0]).toEqual(['neighbours', 'tmdb', 'tvdb'])
  })

  it('puts a newly ticked source where the registry would place it, not at the end', async () => {
    const user = userEvent.setup()
    const onChange = show(['neighbours', 'tvdb', 'tmdb'])

    await user.click(screen.getByRole('checkbox', { name: /Apple TV/ }))

    // The registry ranks Apple after neighbours and before TheTVDB, and the
    // saved order already disagrees with it about tmdb — which it keeps.
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0][0]).toEqual(['neighbours', 'apple', 'tvdb', 'tmdb'])
  })

  it('drops a source from the order when it is unticked, leaving the rest in order', async () => {
    const user = userEvent.setup()
    const onChange = show(['tmdb', 'neighbours', 'tvdb'])

    await user.click(screen.getByRole('checkbox', { name: /Neighbouring files/ }))

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0][0]).toEqual(['tmdb', 'tvdb'])
  })

  it('keeps an id this build has no row for when something else is moved', async () => {
    const user = userEvent.setup()
    const onChange = show(['neighbours', 'ghost', 'tvdb', 'tmdb'])

    // A settings file from a newer build, or a hand edit. It is not drawn,
    // so an editor working on what it can see would quietly lose it.
    expect(names(asked())).toEqual(['Neighbouring files', 'TheTVDB', 'The Movie Database'])

    await user.click(button('Move TheTVDB up'))

    const next = onChange.mock.calls[0][0]
    expect(next).toContain('ghost')
    expect(next).toEqual(['tvdb', 'ghost', 'neighbours', 'tmdb'])
  })

  it('says a ticked source is not set up, and says nothing about an unticked one', () => {
    show(['neighbours', 'tvdb', 'tmdb'])

    expect(screen.getByText('Switched on, but not set up. Add the key above.')).not.toBeNull()
    // Radarr is just as unconfigured, and nobody asked it for anything.
    expect(screen.queryByText(/Add its address above/)).toBeNull()
    expect(screen.getAllByText(/not set up/)).toHaveLength(1)
  })
})

/*
 * The artwork rows the Settings screen actually builds.
 *
 * Everything above drives the control with fakes, which is right for the
 * control. This drives it with the real registry, the real `isSetUp` and the
 * real remedy sentence, because the claim is about what a person reads when
 * a source is half set up — and a source needing an *address* as well as a
 * key is new, so the sentence that used to be right for every unfinished
 * artwork row ("Paste a key in the field above") is now wrong for two of
 * them.
 */
describe('the artwork list as Settings builds it', () => {
  const rows = (settings: AppSettings): Record<string, SourceRow> =>
    Object.fromEntries(
      ARTWORK_SOURCE_ORDER.map((id) => [
        id,
        {
          name: ARTWORK_SOURCES[id].name,
          hint: ARTWORK_SOURCES[id].hint,
          setUp: isSetUp(id, settings),
          setUpAt: whereToSetUp(ARTWORK_SOURCES[id].needs)
        }
      ])
    )

  const half: AppSettings = {
    ...DEFAULT_SETTINGS,
    radarrUrl: 'http://nas:7878',
    radarrApiKey: '',
    tmdbCredential: 'a-tmdb-key'
  }

  it('tells somebody with an address and no key what is still missing', () => {
    render(
      <SourceOrderList
        value={['neighbours', 'radarr']}
        registry={ARTWORK_SOURCE_ORDER}
        rows={rows(half)}
        onChange={vi.fn()}
      />
    )
    // A TMDB key set and Radarr's own key not: the artwork row must answer
    // out of what Radarr needs, not out of the key that is there.
    expect(screen.getByText('Switched on, but not set up. Add its address and key under Connections.')).not.toBeNull()
    expect(screen.queryByText(/Paste a key in the field above/)).toBeNull()
  })

  it('says what a source needs before anybody ticks it, under Not asked', () => {
    render(
      <SourceOrderList
        value={['neighbours']}
        registry={ARTWORK_SOURCE_ORDER}
        rows={rows(DEFAULT_SETTINGS)}
        onChange={vi.fn()}
      />
    )
    // The notice belongs to the tick, so an unticked Radarr shows none of it
    // and its hint is the only copy there is to read.
    expect(names(notAsked())).toEqual(['Apple TV', 'Radarr', 'Sonarr', 'themoviedb.org'])
    expect(screen.queryByText(/Switched on, but not set up/)).toBeNull()
    for (const id of ['radarr', 'sonarr'] as const) {
      expect(screen.getByText(ARTWORK_SOURCES[id].hint)).not.toBeNull()
      expect(ARTWORK_SOURCES[id].hint).toContain('address and key')
    }
  })
})
