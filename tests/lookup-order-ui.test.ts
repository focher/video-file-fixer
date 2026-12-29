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
  })

  it('tells each of them where it is switched on now instead', () => {
    // Both of them, so neither is left with a block and no route to the list.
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
    expect(list).toContain("import { placeInOrder, savedOrder } from '@shared/metadata/order.js'")
    expect(list).toContain('event.target.checked ? placeInOrder(order, id, registry)')
  })

  /*
   * An id this build has no row for — a settings file from a newer build,
   * or a hand edit — used to be dropped from the saved setting the first
   * time anything unrelated was touched, because every edit was derived
   * from the rows that could be drawn. Both walks skip such an id without
   * disturbing it and the editor now does the same: the saved order is one
   * list, what can be drawn is another, and every edit is made to the first.
   */
  it('edits the saved order, not the rows it can draw', () => {
    expect(list).toContain('const order = savedOrder(value).filter((id, index, all) => all.indexOf(id) === index)')
    expect(list).toContain('const asked = order.filter((id) => rows[id] !== undefined)')
    // Unticking and ticking both come back out of the saved list.
    expect(list).toContain('order.filter((entry) => entry !== id)')
    expect(list).not.toContain('asked.filter((entry) => entry !== id)')
    // And a move exchanges two ids where they sit in the saved list, so an
    // id with no row keeps its place rather than being carried along.
    expect(list).toContain('const next = [...order]')
    expect(list).toContain('const here = next.indexOf(asked[index])')
    expect(list).toContain('const there = next.indexOf(asked[index + by])')
    expect(list).not.toContain('const next = [...asked]')
  })

  it('reads a saved order that is not a list through the same guard both walks use', () => {
    expect(list).toContain('savedOrder(value)')
    expect(list).not.toContain('value.filter(')
  })

  it('lists an unticked source under Not asked, so it can be ticked again', () => {
    expect(list).toContain('registry.filter((id) => rows[id] !== undefined && !asked.includes(id))')
    expect(list).toContain('>Not asked<')
  })

  it('derives where to set a source up from what it needs, not one string', () => {
    expect(panel).toContain("ARTWORK_SOURCES[id].needs === 'tmdb-credential'")
  })
})

const readFrom = (path: string): string =>
  readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8').replace(/\s+/g, ' ')

describe('copy that used to describe the old order', () => {
  const readme = readFrom('README.md')
  const service = readFrom('src/shared/metadata/service.ts')
  const dialog = read('MetadataDialog.tsx')
  const bulk = read('BulkMetadataDialog.tsx')
  const bridge = readFrom('src/renderer/src/bridge/tauri.ts')
  const app = readFrom('src/renderer/src/App.tsx')

  it('no longer tells anyone that Radarr and Sonarr are asked first', () => {
    expect(panel).not.toContain('asked first')
    expect(readme).not.toContain('asked first')
    expect(readme).not.toContain('they are asked before it')
    expect(dialog).not.toContain('are asked first')
    expect(readme).toContain('naming list under Settings → Metadata')
  })

  it('points a failed lookup at the list rather than at a switch that is gone', () => {
    const hint = service.slice(service.indexOf("problem: 'Nothing is set up to look this up.'"))
    const sentence = hint.slice(hint.indexOf('hint:'), hint.indexOf('needsLogin'))
    expect(sentence).toContain('Metadata')
    expect(sentence).toContain('naming list')
    expect(sentence).toContain('address and key')
    expect(sentence).not.toContain('switch on')
  })

  it('never sends anyone to a switch for Radarr or Sonarr that is gone', () => {
    for (const text of [dialog, bulk, bridge, app]) {
      expect(text).not.toMatch(/switch on (Radarr|Sonarr)/)
      expect(text).not.toContain('set up Radarr or Sonarr under Services')
    }
  })

  it('names both halves wherever it sends someone to set Radarr or Sonarr up', () => {
    // The address and key are under Services; being asked at all is the naming list under Metadata.
    const both = 'address and key under Settings → Services and tick it in the naming list under Settings → Metadata'
    expect(dialog).toContain(both)
    expect(bulk.split(both).length - 1).toBe(3)
    expect(bridge.split(both).length - 1).toBe(2)
    expect(app.split(both).length - 1).toBe(3)
    expect(service).toContain(both)
    // A key held but unticked is as stranded as no key, so the hints say both.
    const key = 'themoviedb.org key under Settings → Metadata and tick it in the naming list, or add'
    expect(app.split(key).length - 1).toBe(3)
    expect(service).toContain(key)
    expect(dialog.split(key).length - 1).toBe(1)
    expect(bulk.split(key).length - 1).toBe(3)
    expect(bridge.split(key).length - 1).toBe(2)
    // And no hint in the family is left offering a bare key.
    for (const text of [app, dialog, bulk, bridge, service]) {
      expect(text).not.toContain('themoviedb.org key under Settings → Metadata, or')
      expect(text).not.toContain('themoviedb.org key under Metadata, or')
    }
  })

  it('does not say Radarr and Sonarr lead in the Library action menu', () => {
    const entry = app.slice(app.indexOf("label: 'Metadata lookup'"), app.indexOf('onSelect: () => setLookingUp(selectedPaths)'))
    expect(entry).toContain('in the order set under Settings → Metadata')
    expect(entry).not.toContain('themoviedb.org otherwise')
  })

  /*
   * The artwork half of the same sweep. These were the strings that still
   * asserted the shipped ladder as a fact — on the menu entry for the
   * feature whose order is now a setting, in the doc on the shape to
   * fetch, and inside the control for changing the order itself.
   */
  it('no longer states the artwork order anywhere it used to', () => {
    const types = readFrom('src/shared/types.ts')
    const ladder = readFrom('src/shared/plex/library-artwork.ts')
    const item = app.slice(app.indexOf("key: 'artwork'"), app.indexOf("key: 'metadata'"))

    // Written with escapes in the source, as its siblings in that entry are.
    expect(item).toContain('from wherever Settings \\u2192 Metadata says to look')
    expect(item).not.toContain('from the files beside it')
    expect(item).not.toContain('the ladder reaches Apple first')
    expect(types).not.toContain('the copy is tried first')
    expect(ladder).not.toContain('The neighbours had nothing')
    expect(ladder).not.toContain('Where the ladder starts')
    expect(bridge).not.toContain('comes from Apple and wants none of them')
    const where = panel.slice(panel.indexOf('label="Where artwork comes from"'))
    expect(where).not.toContain('the others are for where there is nothing to copy')
  })

  /*
   * One service called three things in one section of one screen: the key
   * field, the naming row and the artwork row, with nothing on screen
   * saying the middle one was the same service — and the naming row's own
   * remedy pointing at "the field above" under a different name.
   */
  it('calls themoviedb.org the same thing in both lists and on the key field', () => {
    const sources = readFrom('src/shared/plex/artwork-order.ts')
    const provider = readFrom('src/shared/metadata/providers/tmdb.ts')
    expect(panel).toContain('label="themoviedb.org"')
    expect(provider).toContain("name: 'themoviedb.org',")
    expect(sources).toContain("name: 'themoviedb.org',")
    expect(provider).not.toContain("name: 'The Movie Database'")
  })

  it('says what the artwork row is good for rather than what it needs', () => {
    const sources = readFrom('src/shared/plex/artwork-order.ts')
    // The "ticked but not set up" notice is rendered under the row already;
    // the hint saying the same thing was the duplicate.
    expect(sources).not.toContain("hint: 'Needs a themoviedb.org key or token.'")
    expect(list).toContain('Switched on, but not set up. {row.setUpAt}')
  })

  it('gates lookups on anything being askable, not on a themoviedb.org key', () => {
    const entry = app.slice(app.indexOf("label: 'Metadata lookup'"), app.indexOf('onSelect: () => setLookingUp(selectedPaths)'))
    expect(entry).toContain("disabled: !settings || (!anythingAskable(settings, 'movie') && !anythingAskable(settings, 'tv'))")
    const hint = app.slice(app.indexOf('lookUpDisabledHint={'), app.indexOf('refreshing={refreshing}'))
    expect(hint).toContain("!anythingAskable(settings, 'movie') && !anythingAskable(settings, 'tv')")
    const arrivals = app.slice(app.indexOf('const canLookUpArrivals'), app.indexOf('const libraryRoots'))
    expect(arrivals).toContain("anythingAskable(settings, 'movie') || anythingAskable(settings, 'tv')")
    expect(app).not.toContain("settings.tmdbCredential.trim() === ''")
    expect(app).not.toContain('Add your themoviedb.org key under Settings → Metadata first')
  })
})
