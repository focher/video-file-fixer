/**
 * Every setting is somewhere, and where `SETTING_HOMES` says.
 *
 * Twelve sections became seven and ninety-one keys changed address, so the
 * risk is a control dropped on the way, not a wrong one. Each control carries
 * `data-setting` named for its key, and this walks the map: open the section a
 * key is homed in and ask for that control.
 *
 * Two things in the screen are conditional, and the test copes with both
 * rather than pretending they are not:
 *
 * - A rule's dials are drawn only while its card is open, so the Rules section
 *   is searched with every card expanded. The alternative — asserting only what
 *   is reachable collapsed — would leave twenty-odd dials uncounted, and those
 *   are exactly the ones that moved.
 * - A few controls exist only while a neighbouring choice is made: the suffix
 *   only beside a file, the output folder only for a folder, the copy-back pair
 *   only with a temp folder. A key is found if it shows in any of the states
 *   below, and a key that shows in none of them is the failure.
 */

import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SettingsPanel, { type SettingsPanelProps } from '../../src/renderer/src/components/SettingsPanel.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { SETTING_HOMES } from '@shared/settings-homes.js'
import { SETTINGS_SECTIONS, type SettingsSectionId } from '@shared/settings-sections.js'
import type { AppSettings } from '@shared/types.js'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

// Advanced draws the Whisper installer and the model fetcher, which ask the
// app what builds and models there are. Nothing is installed here: each answer
// is the empty one.
beforeEach(() => {
  ;(window as unknown as { videofilefixer: unknown }).videofilefixer = {
    subtitles: {
      whisper: {
        builds: async () => [],
        advice: async () => '',
        builtins: async () => [],
        resolve: async () => ({ source: 'none' }),
        onInstallProgress: () => () => undefined,
        onInstallStage: () => () => undefined,
        installed: async () => [],
        directory: async () => '/models',
        onProgress: () => () => undefined,
        catalogue: []
      }
    }
  }
})

Element.prototype.scrollIntoView = vi.fn()

/**
 * A budget for the two tests here that open every section in every state.
 *
 * They are nested loops over seven sections and six states, each one a real
 * render and a real click, and they take three to four seconds on a quiet
 * laptop — two thirds of the default five. That was fine until the suite grew
 * another file that renders the whole App, at which point a CI runner with
 * fewer cores ran them alongside it and they timed out. Nothing about them
 * got slower; they had simply always been one more parallel test away from
 * the edge. Stated here rather than raised globally, so a test that starts
 * taking five seconds somewhere else is still a thing somebody hears about.
 */
const SLOW = 30_000

/** The states a conditional control needs, each applied on top of the defaults. */
const STATES: Partial<AppSettings>[] = [
  {},
  { outputPlacement: 'output-dir', scratchDirectory: '/fast/disk', copyBackParallel: true },
  { outputPlacement: 'sibling' },
  { intakeEnabled: true, intakeTakeUnclaimed: true },
  { remoteHost: 'plex@nas', transcriptionEngine: 'groq', translationEngine: 'openai' },
  { subtitleProvider: 'bazarr', transcriptionEngine: 'whisper-local' }
]

function Harness({ initial }: { initial: Partial<AppSettings> }): React.JSX.Element {
  const [settings, setSettings] = useState<AppSettings>({ ...DEFAULT_SETTINGS, ...initial })
  const props = {
    settings,
    onChange: (patch: Partial<AppSettings>) => setSettings((previous) => ({ ...previous, ...patch })),
    onDetectModels: async () => [],
    overrides: {}
  } as unknown as SettingsPanelProps
  return <SettingsPanel {...props} />
}

async function open(id: SettingsSectionId, initial: Partial<AppSettings>): Promise<void> {
  const user = userEvent.setup()
  render(<Harness initial={initial} />)
  const label = SETTINGS_SECTIONS.find((entry) => entry.id === id)!.label
  await user.click(screen.getByRole('button', { name: new RegExp(`^${label}`) }))
  if (id === 'rules') {
    for (const toggle of document.querySelectorAll<HTMLElement>('button[aria-controls$="-body"]')) {
      await user.click(toggle)
    }
  }
}

const shown = (key: string): boolean => document.querySelector(`[data-setting="${key}"]`) !== null

const entries = Object.entries(SETTING_HOMES) as [keyof AppSettings, SettingsSectionId][]

describe('every setting is reachable in the section it is homed in', () => {
  // Keys with no control at all are named here, with the reason, rather than
  // being skipped quietly. Nothing is on this list today.
  const NO_CONTROL: readonly (keyof AppSettings)[] = []

  for (const id of new Set(entries.map(([, home]) => home))) {
    const keys = entries.filter(([, home]) => home === id).map(([key]) => key)
    it(`${id}: ${keys.length} settings`, async () => {
      const missing = new Set<string>(keys.filter((key) => !NO_CONTROL.includes(key)))
      for (const state of STATES) {
        await open(id, state)
        for (const key of [...missing]) if (shown(key)) missing.delete(key)
        cleanup()
        localStorage.clear()
      }
      expect([...missing]).toEqual([])
    }, SLOW)
  }

  it('a section does not draw a control homed in another', async () => {
    const stray: string[] = []
    for (const id of new Set(entries.map(([, home]) => home))) {
      for (const state of STATES) {
        await open(id, state)
        for (const node of document.querySelectorAll<HTMLElement>('[data-setting]')) {
          const key = node.dataset.setting as keyof AppSettings
          // A dial two rules read is homed in Rules and drawn on both cards; every
          // other key is drawn once, in its home.
          if (SETTING_HOMES[key] !== id) stray.push(`${key} in ${id}`)
        }
        cleanup()
        localStorage.clear()
      }
    }
    expect([...new Set(stray)]).toEqual([])
  }, SLOW)

  it('Advanced puts the Whisper installer and model fetcher beside the paths they fill in', async () => {
    await open('advanced', { transcriptionEngine: 'whisper-local' })
    const path = document.querySelector('[data-setting="whisperPath"]')!
    const model = document.querySelector('[data-setting="whisperModelPath"]')!
    // `whisper-models` is the wrapper only WhisperBuild and WhisperModels draw,
    // so a field that holds one holds the real component, not a label.
    expect(path.previousElementSibling?.textContent).toContain('Build')
    expect(path.previousElementSibling?.querySelector('.whisper-models')).not.toBeNull()
    expect(model.previousElementSibling?.textContent).toContain('Model')
    expect(model.previousElementSibling?.querySelector('.whisper-models')).not.toBeNull()
  })

  it('Advanced does not draw the Whisper block for an engine that is not Whisper on this machine', async () => {
    await open('advanced', { transcriptionEngine: 'groq' })
    expect(document.querySelector('.whisper-models')).toBeNull()
    expect(shown('whisperPath')).toBe(false)
  })

  it('draws no second control for the Bazarr switch: subtitleProvider belongs to Actions alone', async () => {
    await open('connections', { subtitleProvider: 'bazarr' })
    expect(document.querySelector('[data-setting="subtitleProvider"]')).toBeNull()
    expect(document.querySelectorAll('input[type="checkbox"][data-setting="subtitleProvider"]')).toHaveLength(0)
    expect(screen.queryByText(/Look for subtitles here instead/)).toBeNull()
  })

  it('Connections always offers the two tokens, and an endpoint only for an engine that has one', async () => {
    await open('connections', { transcriptionEngine: 'whisper-local', translationEngine: 'ollama' })
    expect(shown('subtitleTranscriptionCredential')).toBe(true)
    expect(shown('subtitleTranslationCredential')).toBe(true)
    expect(shown('subtitleTranscriptionEndpoint')).toBe(false)
    cleanup()
    localStorage.clear()
    await open('connections', { transcriptionEngine: 'groq' })
    expect(shown('subtitleTranscriptionEndpoint')).toBe(true)
  })
})

describe('the seven read as seven', () => {
  it.each(SETTINGS_SECTIONS)('$label draws at least one control', async (section) => {
    await open(section.id, {})
    expect(document.querySelectorAll('.settings-pane [data-setting]').length).toBeGreaterThan(0)
    // The heading on the right is the entry on the left, so a section never
    // opens under the name of one that was dissolved.
    expect(document.querySelector('.settings-pane h3')?.textContent).toBe(section.label)
    cleanup()
  })

  it('Connections names its four duplicated fields apart, and each label reaches its own box', async () => {
    await open('connections', { transcriptionEngine: 'groq', translationEngine: 'openai' })
    for (const [text, setting] of [
      ['Speech-to-text API token', 'subtitleTranscriptionCredential'],
      ['Speech-to-text endpoint', 'subtitleTranscriptionEndpoint'],
      ['Translation API token', 'subtitleTranslationCredential'],
      ['Translation endpoint', 'subtitleTranslationEndpoint']
    ] as const) {
      const box = screen.getByLabelText(new RegExp(text))
      expect(box.closest('[data-setting]')?.getAttribute('data-setting')).toBe(setting)
    }
    expect(screen.queryAllByLabelText(/^API token$|^Endpoint$/)).toHaveLength(0)
  })
})
