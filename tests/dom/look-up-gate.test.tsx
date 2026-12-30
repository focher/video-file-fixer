/**
 * The Look-up controls, for somebody whose services answer about one kind.
 *
 * Every naming provider before TheTVDB either matched on the path or handled
 * both kinds, so "nothing can answer about a film" could not happen while
 * anything at all was set up, and the gates outside the metadata layer were
 * written as one question for the whole table. A TheTVDB key with no
 * themoviedb.org key is that state, and it is the ordinary state for the
 * person this release was built for: episodes look up perfectly, films
 * cannot be looked up at all.
 *
 * What that cost is a dead control — a row button that is enabled, opening a
 * dialog whose Search is grey with nothing on the screen to say why or what
 * to do. Whether a button is dead is not a question a source-text test can
 * answer, which is why these press it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ResultsTable from '../../src/renderer/src/components/ResultsTable.js'
import MetadataDialog from '../../src/renderer/src/components/MetadataDialog.js'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults.js'
import { analyzeFile } from '../../src/shared/plex/analyze.js'
import { anythingAskable, nothingCanLookUp } from '../../src/shared/metadata/service.js'
import { mainAudio, mkv, video } from '../fixtures.js'
import type { AnalysisResult, AppSettings } from '../../src/shared/types.js'

afterEach(cleanup)

/** A TheTVDB key and nothing else: the state this whole file is about. */
const TVDB_ONLY: AppSettings = {
  ...DEFAULT_SETTINGS,
  namingOrder: ['tvdb', 'tmdb'],
  tvdbApiKey: 'a-key-of-their-own',
  tmdbCredential: ''
}

function analysed(path: string, tags: Record<string, string> = {}): AnalysisResult {
  return analyzeFile(
    mkv([video(), mainAudio({ index: 1 })], { path, fileName: path.split('/').pop() ?? path, tags }),
    DEFAULT_SETTINGS
  )
}

const FILM = analysed('/library/Movies/Heat (1995)/Heat (1995).mkv', { title: 'Heat', date: '1995-12-15' })
const EPISODE = analysed('/library/TV/Dark/Dark - S01E03.mkv', {
  show: 'Dark',
  season_number: '1',
  episode_sort: '3'
})

/**
 * The row's Look up item, found by opening that row's Actions menu.
 *
 * Opening a second row's menu closes the first, so one is open at a time.
 */
async function lookUp(
  user: ReturnType<typeof userEvent.setup>,
  result: AnalysisResult
): Promise<HTMLButtonElement> {
  await user.click(screen.getByTitle(`Actions for ${result.file.fileName}`))
  return (await screen.findByRole('menuitem', { name: /^Look up metadata/ })) as HTMLButtonElement
}

function table(settings: AppSettings): ReturnType<typeof vi.fn> {
  const onLookUp = vi.fn()
  render(
    <ResultsTable
      results={[FILM, EPISODE]}
      jobs={new Map()}
      selected={new Set()}
      onToggleSelect={vi.fn()}
      onToggleAll={vi.fn()}
      onRepair={vi.fn()}
      onOpen={vi.fn()}
      overrides={{}}
      defaultMode={settings.defaultMode}
      onSetMode={vi.fn()}
      onReveal={vi.fn()}
      onContextMenu={vi.fn()}
      onRefresh={vi.fn()}
      onLookUp={onLookUp}
      lookUpDisabledHint={(kind) =>
        anythingAskable(settings, kind) ? undefined : nothingCanLookUp(settings, kind)
      }
      refreshing={new Set()}
      sort={{ key: 'name', direction: 'asc' }}
      onSort={vi.fn()}
    />
  )
  return onLookUp
}

describe('the Look up item in a row\u2019s menu, when only one kind can be looked up', () => {
  it('offers the episode and refuses the film, rather than both or neither', async () => {
    const user = userEvent.setup()
    const onLookUp = table(TVDB_ONLY)

    expect((await lookUp(user, EPISODE)).disabled).toBe(false)
    expect((await lookUp(user, FILM)).disabled).toBe(true)

    // Pressed, because an item is only really offered if it does something
    // and only really refused if it does not.
    await user.click(await lookUp(user, EPISODE))
    expect(onLookUp.mock.calls).toEqual([[EPISODE.file.path]])
    await user.click(await lookUp(user, FILM))
    expect(onLookUp).toHaveBeenCalledTimes(1)
  })

  it('says on the film row why it cannot, and what would change it', async () => {
    const user = userEvent.setup()
    table(TVDB_ONLY)

    const hint = (await lookUp(user, FILM)).textContent ?? ''
    expect(hint).toContain('Nothing is set up to look films up.')
    // The remedy for films, which is Radarr and not the service that keeps
    // the series this person can look up.
    expect(hint).toContain('Radarr')
    expect(hint).not.toContain('Sonarr')
  })

  it('does not tell a working row it is searching one named service', async () => {
    const user = userEvent.setup()
    table(TVDB_ONLY)

    // Which services are asked, and in what order, is a setting; this row's
    // lookup will not touch themoviedb.org at all.
    const hint = (await lookUp(user, EPISODE)).textContent ?? ''
    expect(hint).toContain('Look up the metadata')
    expect(hint).not.toContain('themoviedb.org')
  })

  it('offers both rows where both kinds can be looked up', async () => {
    const user = userEvent.setup()
    table({ ...DEFAULT_SETTINGS, tmdbCredential: 'a-key' })

    const film = await lookUp(user, FILM)
    expect(film.disabled).toBe(false)
    expect(film.textContent).not.toContain('Nothing is set up')
    expect((await lookUp(user, EPISODE)).disabled).toBe(false)
  })

  it('refuses both rows where nothing is set up at all', async () => {
    const user = userEvent.setup()
    table({ ...DEFAULT_SETTINGS, tmdbCredential: '' })

    expect((await lookUp(user, FILM)).disabled).toBe(true)
    const episode = await lookUp(user, EPISODE)
    expect(episode.disabled).toBe(true)
    expect(episode.textContent).toContain('Nothing is set up to look episodes up.')
  })
})

describe('the metadata dialog, opened on a film nothing can answer about', () => {
  beforeEach(() => {
    // The dialog reads the file's own picture on mount and says nothing
    // about a failure, which is all this screen needs from the bridge.
    Object.defineProperty(window, 'videofilefixer', {
      configurable: true,
      value: { metadata: { artwork: async () => undefined, dropArtwork: () => undefined, fetch: async () => ({}) } }
    })
  })

  function open(result: AnalysisResult): void {
    render(<MetadataDialog result={result} settings={TVDB_ONLY} onApply={vi.fn()} onClose={vi.fn()} />)
  }

  const search = (): HTMLButtonElement => screen.getByRole('button', { name: 'Search' }) as HTMLButtonElement

  it('says why Search cannot be pressed, on the button and on the screen', () => {
    open(FILM)

    expect(search().disabled).toBe(true)
    expect(search().title).toContain('Nothing is set up to look films up.')
    // And in the section itself, for somebody who never hovers.
    expect(screen.getByText(/Nothing is set up to look films up\./)).not.toBeNull()
  })

  /*
   * The way out, which was the part that was missing: the selector two
   * controls along is what makes this screen work, and nothing said so.
   */
  it('points at the selector that would let the search run', async () => {
    const user = userEvent.setup()
    open(FILM)

    expect(screen.getByText(/switching the selector beside the search box to Series lets you search/)).not.toBeNull()

    await user.selectOptions(screen.getByRole('combobox', { name: 'Film or series' }), 'tv')

    expect(search().disabled).toBe(false)
    expect(search().title).toBe('')
    expect(screen.queryByText(/Nothing is set up to look/)).toBeNull()
  })

  it('does not offer a way out that is not there', () => {
    render(
      <MetadataDialog
        result={FILM}
        settings={{ ...DEFAULT_SETTINGS, tmdbCredential: '' }}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />
    )

    expect(search().disabled).toBe(true)
    expect(screen.getByText(/Nothing is set up to look films up\./)).not.toBeNull()
    expect(screen.queryByText(/switching the selector/)).toBeNull()
  })
})
