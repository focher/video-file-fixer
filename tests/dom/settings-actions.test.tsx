/**
 * The Actions section, driven the way a person drives it.
 *
 * Subtitles and the preference half of Metadata became one section of cards,
 * one per action. What these pin is the seams: that a card whose engine has no
 * key says so and names Connections, that it stops once the key is there, that
 * local Whisper points at Advanced for its files, and that the credits owed for
 * what the artwork rows show travelled with them.
 */

import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { ActionsSection, type SettingsPanelProps } from '../../src/renderer/src/components/SettingsPanel.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { SETTING_HOMES } from '@shared/settings-homes.js'
import type { AppSettings } from '@shared/types.js'

afterEach(cleanup)

Element.prototype.scrollIntoView = vi.fn()

function Harness({ initial }: { initial?: Partial<AppSettings> }): React.JSX.Element {
  const [settings, setSettings] = useState<AppSettings>({ ...DEFAULT_SETTINGS, ...initial })
  const props = {
    settings,
    onChange: (patch: Partial<AppSettings>) => setSettings((previous) => ({ ...previous, ...patch })),
    onDetectModels: async () => []
  } as unknown as SettingsPanelProps
  return <ActionsSection {...props} />
}

const card = (id: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(`[data-action="${id}"]`)
  if (!found) throw new Error(`no card ${id}`)
  return found
}

describe('Actions', () => {
  it('an engine card says where its key is set when it has none', () => {
    render(<Harness initial={{ transcriptionEngine: 'groq', subtitleTranscriptionCredential: '' }} />)
    const note = card('write-subtitles').querySelector('[data-needs-connection]')
    expect(note?.textContent).toContain('Connections')
    // And the translation card, whose default engine needs none, says nothing.
    expect(card('translate-subtitles').querySelector('[data-needs-connection]')).toBeNull()
  })

  it('names Connections for a translation engine that needs a key and has none', () => {
    render(<Harness initial={{ translationEngine: 'openai', subtitleTranslationCredential: '' }} />)
    expect(card('translate-subtitles').querySelector('[data-needs-connection]')?.textContent).toContain('Connections')
  })

  it('an engine card stops saying so once the key is there', () => {
    render(
      <Harness
        initial={{
          transcriptionEngine: 'groq',
          subtitleTranscriptionCredential: 'gsk-x',
          translationEngine: 'openai',
          subtitleTranslationCredential: 'sk-x',
          openSubtitlesKey: 'os-x'
        }}
      />
    )
    expect(document.querySelector('[data-needs-connection]')).toBeNull()
  })

  it('asks for Bazarr’s address and key when subtitles are looked for there and it has none', () => {
    render(<Harness initial={{ subtitleProvider: 'bazarr', bazarrUrl: '', bazarrApiKey: '' }} />)
    expect(card('find-subtitles').querySelector('[data-needs-connection]')?.textContent).toMatch(/address and key.*Connections/)
  })

  it('asks for OpenSubtitles’ key when subtitles are looked for there and it has none', () => {
    render(<Harness initial={{ subtitleProvider: 'opensubtitles', openSubtitlesKey: '' }} />)
    expect(card('find-subtitles').querySelector('[data-needs-connection]')?.textContent).toContain('Connections')
  })

  it('stops asking for OpenSubtitles’ key once it has one', () => {
    render(<Harness initial={{ subtitleProvider: 'opensubtitles', openSubtitlesKey: 'os-x' }} />)
    expect(card('find-subtitles').querySelector('[data-needs-connection]')).toBeNull()
  })

  it('will not switch Bazarr on before it has an address and key, and says why', () => {
    render(<Harness initial={{ subtitleProvider: 'opensubtitles', bazarrUrl: '', bazarrApiKey: '' }} />)
    const box = document.querySelector<HTMLInputElement>('[data-setting="subtitleProvider"] input[type="checkbox"]')
    expect(box?.disabled).toBe(true)
    expect(card('find-subtitles').querySelector('[data-bazarr-disabled]')?.textContent).toContain('Connections')
  })

  it('lets Bazarr be switched on once it has an address and key', () => {
    render(<Harness initial={{ bazarrUrl: 'http://nas:6767', bazarrApiKey: 'k' }} />)
    const box = document.querySelector<HTMLInputElement>('[data-setting="subtitleProvider"] input[type="checkbox"]')
    expect(box?.disabled).toBe(false)
    expect(card('find-subtitles').querySelector('[data-bazarr-disabled]')).toBeNull()
  })

  it('lets a half-set-up Bazarr be switched off', () => {
    render(<Harness initial={{ subtitleProvider: 'bazarr', bazarrUrl: '', bazarrApiKey: '' }} />)
    const box = document.querySelector<HTMLInputElement>('[data-setting="subtitleProvider"] input[type="checkbox"]')
    expect(box?.disabled).toBe(false)
  })

  it('choosing Whisper points at Advanced for the binary', () => {
    render(<Harness initial={{ transcriptionEngine: 'whisper-local' }} />)
    const note = card('write-subtitles').querySelector('[data-needs-advanced]')
    expect(note?.textContent).toContain('Advanced')
    // The binary and the model file are Advanced’s to hold, not this card’s.
    expect(document.querySelector('[data-setting="whisperPath"]')).toBeNull()
    expect(document.querySelector('[data-setting="whisperModelPath"]')).toBeNull()
  })

  it('the artwork rows still credit Apple and TheTVDB', () => {
    render(<Harness initial={{ namingOrder: ['tmdb', 'tvdb'] }} />)
    const metadata = card('look-up-metadata')
    expect(within(metadata).getByText(/Pictures from Apple TV come from Apple’s catalogue service/)).toBeTruthy()
    expect(metadata.textContent).toContain('TheTVDB')
    expect(metadata.querySelector('a[href*="thetvdb.com"]')).not.toBeNull()
  })

  it('carries a data-setting handle for every key Actions is the home of that it draws', () => {
    render(<Harness initial={{ transcriptionEngine: 'groq' }} />)
    const drawn = [...document.querySelectorAll('[data-setting]')].map((node) => node.getAttribute('data-setting'))
    for (const key of drawn) expect(SETTING_HOMES[key as keyof AppSettings], `${key} is not Actions’s`).toBe('actions')
    for (const key of [
      'subtitleProvider',
      'subtitleSearchLanguages',
      'subtitleSyncToleranceMs',
      'transcriptionEngine',
      'subtitleTranscriptionModel',
      'transcriptionChunkMinutes',
      'translationEngine',
      'subtitleTranslationModel',
      'translationBatchSize',
      'namingOrder',
      'artwork',
      'artworkShape',
      'artworkOrder'
    ]) {
      expect(drawn, key).toContain(key)
    }
  })

  it('draws local Whisper’s thread count, which is Actions’s', () => {
    render(<Harness initial={{ transcriptionEngine: 'whisper-local' }} />)
    expect(document.querySelector('[data-setting="whisperThreads"]')).not.toBeNull()
  })

  it('names no credential field', () => {
    render(<Harness />)
    expect(screen.queryByPlaceholderText(/API Key/i)).toBeNull()
    expect(document.querySelector('input[type="password"]')).toBeNull()
  })
})
