import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { RULE_DIALS, SETTING_HOMES, rulesUsing } from '@shared/settings-homes.js'
import { SETTINGS_SECTIONS } from '@shared/settings-sections.js'
import { CHECK_MODULES, REPAIR_MODULES } from '@shared/plex/modules/registry.js'
import type { AppSettings } from '@shared/types.js'

describe('where every setting lives', () => {
  it('gives every setting exactly one home', () => {
    for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[]) {
      expect(SETTING_HOMES[key], `${key} has no section`).toBeDefined()
      expect(SETTINGS_SECTIONS.map((s) => s.id)).toContain(SETTING_HOMES[key])
    }
  })

  it('names no key that is not a setting', () => {
    for (const key of Object.keys(SETTING_HOMES)) expect(DEFAULT_SETTINGS, key).toHaveProperty(key)
  })

  it('names no section that does not exist', () => {
    const ids = SETTINGS_SECTIONS.map((s) => s.id)
    for (const [key, id] of Object.entries(SETTING_HOMES)) expect(ids, key).toContain(id)
  })

  it('files every dial a rule reads under Rules', () => {
    for (const [module, keys] of Object.entries(RULE_DIALS))
      for (const key of keys) expect(SETTING_HOMES[key], `${module}/${key}`).toBe('rules')
  })

  it('only names rules that are in the registry', () => {
    const real = new Set([...CHECK_MODULES, ...REPAIR_MODULES].map((m) => m.id))
    for (const module of Object.keys(RULE_DIALS)) expect(real.has(module), module).toBe(true)
  })

  it('names every rule that reads a shared dial', () => {
    expect(rulesUsing('preferredSubtitleLanguage')).toEqual(
      expect.arrayContaining(['check.track-default-subtitle', 'check.track-order'])
    )
    expect(rulesUsing('aacBitratePerChannel')).toEqual(
      expect.arrayContaining(['repair.add-compatibility-audio', 'repair.replace-incompatible-audio'])
    )
    expect(rulesUsing('preferredVideoEncoding').length).toBeGreaterThanOrEqual(3)
  })
})
