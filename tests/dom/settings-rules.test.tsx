/**
 * The Rules section, driven the way a person drives it.
 *
 * Four sections became one and sixteen rules got their dials back, which is a
 * move rather than a rewrite — so what these pin is the seams: that a dial is
 * on the card of the rule that reads it, that a dial two rules read is one
 * value drawn twice rather than two values, and that a rule with nothing to
 * set does not grow an empty box.
 */

import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SettingsPanel, { RulesSection, type SettingsPanelProps } from '../../src/renderer/src/components/SettingsPanel.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { RULE_DIALS } from '@shared/settings-homes.js'
import { CHECK_MODULES, REPAIR_MODULES } from '@shared/plex/modules/registry.js'
import type { AppSettings } from '@shared/types.js'

afterEach(cleanup)

// jsdom does not lay anything out, so it has no scrollIntoView for the language list to call.
Element.prototype.scrollIntoView = vi.fn()

const titleOf = (id: string): string => {
  const found = [...CHECK_MODULES, ...REPAIR_MODULES].find((module) => module.id === id)
  if (!found) throw new Error(`no rule ${id}`)
  return found.title
}

function Harness({ initial }: { initial?: Partial<AppSettings> }): React.JSX.Element {
  const [settings, setSettings] = useState<AppSettings>({ ...DEFAULT_SETTINGS, ...initial })
  const props = {
    settings,
    onChange: (patch: Partial<AppSettings>) => setSettings((previous) => ({ ...previous, ...patch }))
  } as unknown as SettingsPanelProps
  return <RulesSection {...props} />
}

/** Open a rule's fold-out and hand back the card it is in. */
async function expand(id: string): Promise<HTMLElement> {
  const user = userEvent.setup()
  const toggle = document.querySelector<HTMLElement>(`button[aria-controls="${id}-body"]`)
  if (!toggle) throw new Error(`no card for ${id}`)
  await user.click(toggle)
  const card = toggle.closest<HTMLElement>('.module')
  if (!card) throw new Error('no card')
  return card
}

describe('Rules', () => {
  it('a rule that owns a dial draws it on its own card', async () => {
    render(<Harness />)
    const card = await expand('check.video-resolution')
    const field = card.querySelector('[data-setting="maxHeight"]')
    expect(field).not.toBeNull()
    expect(within(field as HTMLElement).getByText('Maximum height')).toBeTruthy()
    // And not on a card that does not read it.
    const other = await expand('check.video-h264-level')
    expect(other.querySelector('[data-setting="maxHeight"]')).toBeNull()
  })

  it('a shared dial shows the same value on both cards', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const first = await expand('check.track-order')
    const second = await expand('check.track-default-subtitle')
    const trigger = (card: HTMLElement): HTMLElement =>
      card.querySelector('[data-setting="preferredSubtitleLanguage"] .language-picker-trigger') as HTMLElement

    await user.click(trigger(first))
    await user.click(screen.getByRole('option', { name: 'French' }))

    expect(trigger(first).textContent).toContain('French')
    expect(trigger(second).textContent).toContain('French')
  })

  it('a shared dial says which other rules read it', async () => {
    render(<Harness />)
    const card = await expand('check.track-order')
    const field = card.querySelector('[data-setting="preferredSubtitleLanguage"]') as HTMLElement
    expect(field.textContent).toContain(titleOf('check.track-default-subtitle'))
    // It names the others, not itself.
    expect(field.textContent).not.toContain(`Also used by ${titleOf('check.track-order')}`)
  })

  it('a dial only one rule reads carries no such line', async () => {
    render(<Harness />)
    const card = await expand('check.video-resolution')
    expect(card.textContent).not.toContain('Also used by')
  })

  it('a rule with no dials has no empty dials area', async () => {
    render(<Harness />)
    const card = await expand('check.mp4-faststart')
    expect(card.querySelector('.module-body')).not.toBeNull()
    expect(card.querySelector('.module-dials')).toBeNull()
    expect(card.querySelector('[data-setting]')).toBeNull()
  })

  it('a rule with dials has them inside the fold-out, not before it is opened', async () => {
    render(<Harness />)
    expect(document.querySelector('[data-setting="maxHeight"]')).toBeNull()
    const card = await expand('check.video-resolution')
    expect(card.querySelector('.module-body .module-dials [data-setting="maxHeight"]')).not.toBeNull()
  })

  it('the dials no rule owns sit above the rule list', () => {
    render(<Harness />)
    const loose = document.querySelector('[data-setting="preferredAudioLanguage"]') as HTMLElement
    const list = document.querySelector('.modules') as HTMLElement
    expect(loose).not.toBeNull()
    expect(document.querySelector('[data-setting="preferredLanguages"]')).not.toBeNull()
    expect(loose.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('writes through to the setting the dial names', async () => {
    const onChange = vi.fn()
    const user = userEvent.setup()
    const props = { settings: { ...DEFAULT_SETTINGS }, onChange } as unknown as SettingsPanelProps
    render(<RulesSection {...props} />)
    const card = await expand('check.video-resolution')
    await user.selectOptions(card.querySelector('[data-setting="maxHeight"] select') as HTMLElement, '2160')
    expect(onChange).toHaveBeenCalledWith({ maxHeight: 2160 })
  })

  it('every key a rule is listed as reading is drawn on that rule\'s card', async () => {
    render(<Harness />)
    for (const [id, keys] of Object.entries(RULE_DIALS)) {
      const card = await expand(id)
      for (const key of keys) {
        expect(card.querySelector(`[data-setting="${key}"]`), `${id} should draw ${key}`).not.toBeNull()
      }
    }
  })

  it('a listed key with nothing to draw leaves no heading over an empty box', async () => {
    const table = RULE_DIALS as Record<string, readonly (keyof AppSettings)[]>
    const before = table['check.mp4-faststart']
    table['check.mp4-faststart'] = ['noSuchSetting' as keyof AppSettings]
    try {
      render(<Harness />)
      const card = await expand('check.mp4-faststart')
      expect(card.textContent).not.toContain('What you can set')
      expect(card.querySelector('.module-dials')).toBeNull()
    } finally {
      if (before === undefined) delete table['check.mp4-faststart']
      else table['check.mp4-faststart'] = before
    }
  })

  it('the lists that write the rule switches and your own rules carry their settings', () => {
    render(<Harness />)
    for (const key of ['disabledModules', 'enabledModules', 'userModules']) {
      expect(document.querySelector(`[data-setting="${key}"]`), key).not.toBeNull()
    }
    // The switches are inside the element that names the setting they write.
    const faststart = document.querySelector('button[aria-controls="check.mp4-faststart-body"]') as HTMLElement
    expect(faststart.closest('[data-setting="disabledModules"]')).not.toBeNull()
    expect(faststart.closest('[data-setting="enabledModules"]')).not.toBeNull()
  })
})

describe('the Settings panel', () => {
  it('reaches the Rules section from its own dispatch', async () => {
    const props = {
      settings: { ...DEFAULT_SETTINGS },
      overrides: {},
      openSection: 'rules',
      onChange: vi.fn()
    } as unknown as SettingsPanelProps
    render(<SettingsPanel {...props} />)
    // A control only Rules draws, and only once a card is open.
    expect(document.querySelector('[data-setting="preferredAudioLanguage"]')).not.toBeNull()
    expect(screen.getByRole('heading', { name: 'Rules' })).toBeTruthy()
  })
})
