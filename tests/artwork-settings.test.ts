/**
 * The two settings that decide whether a file is given artwork, and what shape
 * to fetch when it has to be fetched.
 *
 * The control half is a source assertion, in the manner of `list-controls.test.ts`:
 * the app has no DOM harness. What is pinned is placement and wiring — that both
 * controls sit inside `MetadataSection` and not somewhere else in a very large
 * file, and that both shapes are offered — not the wording of the hints.
 */

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_SETTINGS, withDefaults } from '../src/shared/defaults'

const root = fileURLToPath(new URL('..', import.meta.url))
const panel = readFileSync(join(root, 'src/renderer/src/components/SettingsPanel.tsx'), 'utf8')

/** The text of `MetadataSection`, from its declaration to the next top-level declaration. */
function metadataSection(): string {
  const start = panel.indexOf('function MetadataSection(')
  expect(start).toBeGreaterThan(-1)
  const rest = panel.slice(start + 1)
  const next = rest.search(/\n(?:\/\*\*|function |const |export )/)
  return next === -1 ? panel.slice(start) : panel.slice(start, start + 1 + next)
}

describe('artwork settings', () => {
  it('ships with artwork on and poster-shaped', () => {
    expect(DEFAULT_SETTINGS.artwork).toBe(true)
    expect(DEFAULT_SETTINGS.artworkShape).toBe('poster')
  })

  it('keeps a stored choice through withDefaults, and fills in an old file', () => {
    const stored = withDefaults({ artwork: false, artworkShape: 'wide' })
    expect(stored.artwork).toBe(false)
    expect(stored.artworkShape).toBe('wide')

    const old = withDefaults({ tmdbCredential: 'x' })
    expect(old.artwork).toBe(true)
    expect(old.artworkShape).toBe('poster')
  })

  it('offers both on/off and both shapes inside the Metadata section', () => {
    const section = metadataSection()
    // After the themoviedb.org field, not before it.
    expect(section.indexOf('settings.artwork}')).toBeGreaterThan(section.indexOf('settings.tmdbCredential'))
    expect(section).toMatch(/checked=\{settings\.artwork\}/)
    expect(section).toMatch(/set\(\{ artwork: event\.target\.checked \}\)/)
    expect(section).toMatch(/value=\{settings\.artworkShape\}/)
    expect(section).toMatch(/artworkShape: event\.target\.value as ArtworkShape/)
    expect(section).toMatch(/<option value="poster">/)
    expect(section).toMatch(/<option value="wide">/)
  })

  it('does not put the controls anywhere else', () => {
    const outside = panel.replace(metadataSection(), '')
    expect(outside).not.toMatch(/settings\.artwork/)
  })
})
