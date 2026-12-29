import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { isSetUp } from '@shared/metadata/credentials.js'

const read = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`../src/renderer/src/components/${name}`, import.meta.url)), 'utf8').replace(
    /\s+/g,
    ' '
  )

const panel = read('SettingsPanel.tsx')
const list = read('SourceOrderList.tsx')

describe('whether a source is set up', () => {
  it('says a service with no address is not set up', () => {
    expect(isSetUp('radarr', { ...DEFAULT_SETTINGS, radarrUrl: '', radarrApiKey: 'k' })).toBe(false)
    expect(isSetUp('radarr', { ...DEFAULT_SETTINGS, radarrUrl: 'http://nas:7878', radarrApiKey: 'k' })).toBe(true)
    expect(isSetUp('sonarr', { ...DEFAULT_SETTINGS, sonarrUrl: 'http://nas:8989', sonarrApiKey: '' })).toBe(false)
  })

  it('says Apple is set up with nothing configured', () => {
    expect(isSetUp('apple', DEFAULT_SETTINGS)).toBe(true)
    expect(isSetUp('neighbours', DEFAULT_SETTINGS)).toBe(true)
  })

  it('says the database needs a key, for artwork as well as naming', () => {
    expect(isSetUp('tmdb', { ...DEFAULT_SETTINGS, tmdbCredential: '' })).toBe(false)
    expect(isSetUp('tmdb', { ...DEFAULT_SETTINGS, tmdbCredential: '  ' })).toBe(false)
    expect(isSetUp('tmdb', { ...DEFAULT_SETTINGS, tmdbCredential: 'abc' })).toBe(true)
  })
})

describe('the Settings screen', () => {
  it('renders both lists in the Metadata section', () => {
    expect(panel.split('<SourceOrderList').length - 1).toBe(2)
  })

  it('no longer offers a switch for Radarr or Sonarr under Services', () => {
    expect(panel).not.toContain('Ask it about files')
    expect(panel).toContain('switched on under Metadata')
  })

  it('still offers Bazarr its own switch', () => {
    expect(panel).toContain('Look for subtitles here instead')
  })

  it('gives every row a keyboard route up and down', () => {
    expect(list).toContain('aria-label={`Move ${row.name} up`}')
    expect(list).toContain('aria-label={`Move ${row.name} down`}')
  })
})
