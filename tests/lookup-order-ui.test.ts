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

const metadataStart = panel.indexOf('function MetadataSection')
const metadataEnd = panel.indexOf(' function ', metadataStart + 1)
const metadataSection = panel.slice(metadataStart, metadataEnd === -1 ? undefined : metadataEnd)
const naming = metadataSection.slice(
  metadataSection.indexOf('label="Who names a file"'),
  metadataSection.indexOf('label="Artwork"')
)
const artwork = metadataSection.slice(metadataSection.indexOf('label="Where artwork comes from"'))

describe('the Settings screen', () => {
  it('renders the naming list, then the artwork list, in the Metadata section', () => {
    expect(metadataSection.split('<SourceOrderList').length - 1).toBe(2)
    expect(naming).toContain('<SourceOrderList value={settings.namingOrder}')
    expect(artwork).toContain('<SourceOrderList value={settings.artworkOrder}')
    expect(panel.indexOf('label="Who names a file"')).toBeLessThan(panel.indexOf('label="Where artwork comes from"'))
  })

  it('greys the artwork list out with the artwork switch, like the shape select', () => {
    expect(artwork).toContain('disabled={!settings.artwork}')
  })

  it('no longer offers a switch for Radarr or Sonarr under Services', () => {
    expect(panel).not.toContain('Ask it about files')
    expect(panel.split('is switched on under Metadata').length - 1).toBe(2)
  })

  it('still offers Bazarr its own switch', () => {
    expect(panel).toContain('Look for subtitles here instead')
  })
})

describe('the ordered list control', () => {
  it('gives every row a keyboard route up and down', () => {
    expect(list).toContain('aria-label={`Move ${row.name} up`}')
    expect(list).toContain('aria-label={`Move ${row.name} down`}')
  })

  it('marks the first up and the last down as unavailable, without dropping focus', () => {
    expect(list).toContain('aria-disabled={index === 0 || disabled}')
    expect(list).toContain('aria-disabled={index === asked.length - 1 || disabled}')
    expect(list).toContain('if (index + by < 0 || index + by >= asked.length) return')
  })

  it('places a ticked source with placeInOrder, not a rule of its own', () => {
    expect(list).toContain("import { placeInOrder } from '@shared/metadata/order.js'")
    expect(list).toContain('event.target.checked ? placeInOrder(asked, id, registry)')
  })

  it('lists an unticked source under Not asked, so it can be ticked again', () => {
    expect(list).toContain('registry.filter((id) => rows[id] !== undefined && !asked.includes(id))')
    expect(list).toContain('>Not asked<')
  })

  it('derives where to set a source up from what it needs, not one string', () => {
    expect(panel).toContain("ARTWORK_SOURCES[id].needs === 'tmdb-credential'")
  })
})
