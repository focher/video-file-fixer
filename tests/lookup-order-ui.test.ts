import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { isSetUp } from '@shared/metadata/credentials.js'
import { METADATA_PROVIDERS, TVDB_ID } from '@shared/metadata/providers/index.js'
import { howToSetUpNaming } from '@shared/metadata/service.js'
import { ARTWORK_SOURCES } from '@shared/plex/artwork-order.js'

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

/*
 * TheTVDB was in the registry and unreachable: the settings held a key and a
 * PIN and no screen let anybody type into either, so the provider could be
 * ticked, would never be set up, and nothing said why.
 */
describe('the TheTVDB fields', () => {
  const key = metadataSection.slice(
    metadataSection.indexOf('label="TheTVDB API key"'),
    metadataSection.indexOf('label="TheTVDB subscriber PIN"')
  )
  const pin = metadataSection.slice(
    metadataSection.indexOf('label="TheTVDB subscriber PIN"'),
    metadataSection.indexOf('label="Who names a file"')
  )

  it('gives the key and the PIN a field each, written like the key field above them', () => {
    expect(metadataSection).toContain('label="TheTVDB API key"')
    expect(metadataSection).toContain('label="TheTVDB subscriber PIN"')
    // A secret in each, typed into the house pattern for one: masked, and
    // with nothing offering to remember or correct it.
    for (const field of [key, pin]) {
      expect(field).toContain('type="password"')
      expect(field).toContain('autoComplete="off"')
      expect(field).toContain('spellCheck={false}')
    }
    expect(key).toContain('value={settings.tvdbApiKey}')
    expect(key).toContain('onChange={(event) => set({ tvdbApiKey: event.target.value })}')
    expect(pin).toContain('value={settings.tvdbPin}')
    expect(pin).toContain('onChange={(event) => set({ tvdbPin: event.target.value })}')
  })

  it('says the PIN belongs to a user-supported key and is left empty otherwise', () => {
    // An empty PIN is not a blank one — TheTVDB ask that the field be left
    // out of the sign-in entirely — so somebody who types a placeholder into
    // it has broken their own sign-in, and the hint is what stops them.
    expect(pin).toContain('Only for a user-supported key')
    expect(pin).toContain('Leave it empty otherwise')
  })

  /*
   * The attribution, which is a licence term.
   *
   * TheTVDB require attribution with a direct link to TheTVDB.com displayed
   * to end users viewing metadata from their API, and the concession that
   * lets a command line product or a development library put it on a readme
   * page does not reach a desktop application. Shipping TheTVDB as a source
   * without this on screen is shipping it outside its licence, so this test
   * is a release gate and not a copy check.
   */
  it('displays the attribution and a real link to TheTVDB.com whenever TheTVDB names files', () => {
    const attribution = metadataSection.slice(
      metadataSection.indexOf('{namesFiles.includes(TVDB_ID)'),
      metadataSection.indexOf('label="Who names a file"')
    )
    expect(attribution).toContain('Series and episode information is provided by')
    expect(attribution).toContain('<a href="https://thetvdb.com" target="_blank" rel="noreferrer">')
    expect(attribution).toContain('TheTVDB.com')
    // Conditional on the saved naming order holding TheTVDB, and on nothing
    // else: the attribution is owed for as long as the app will ask them.
    expect(metadataSection).toContain('{namesFiles.includes(TVDB_ID) ? (')
    expect(attribution).toContain(') : null}')
    // Read through the guard both order walks use, so a hand-edited setting
    // cannot take the section down and the attribution with it.
    expect(metadataSection).toContain('const namesFiles = savedOrder(settings.namingOrder)')
    expect(panel).toContain("import { savedOrder } from '@shared/metadata/order.js'")
    // And the id compared against is the provider's own, not a loose string.
    expect(METADATA_PROVIDERS.map((provider) => provider.id)).toContain(TVDB_ID)
  })

  it('derives a naming row\u2019s remedy from what the provider needs, not from its id', () => {
    // The ternary this replaced read `provider.id === 'tmdb'`, so every
    // provider that was not themoviedb.org was sent to Services — right for
    // the two library managers, and for TheTVDB a screen with nothing on it.
    expect(metadataSection).toContain(
      "setUpAt: provider.needs === 'url-and-api-key' ? 'Add its address and key under Services.' : 'Paste a key in the field above.'"
    )
    expect(metadataSection).not.toContain("provider.id === 'tmdb'")
    // Which branch each provider lands in, since the string alone proves
    // nothing about where anybody is actually sent.
    const needs = (id: string): string | undefined =>
      METADATA_PROVIDERS.find((provider) => provider.id === id)?.needs
    expect(needs(TVDB_ID)).toBe('api-key')
    expect(needs('tmdb')).toBe('api-key')
    expect(needs('radarr')).toBe('url-and-api-key')
    expect(needs('sonarr')).toBe('url-and-api-key')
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
    const sentence = howToSetUpNaming({ ...DEFAULT_SETTINGS, namingOrder: [] }, 'either')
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

  /*
   * Every screen that says "nothing can name this" gets its remedy from one
   * function, because the clause about ticking depends on what is actually
   * ticked and six copies of a conditional sentence cannot be kept true.
   * Each caller still writes its own lead: the screens are different.
   */
  it('builds the remedy in one place, and nowhere writes its own', () => {
    for (const text of [app, dialog, bulk, bridge]) {
      expect(text).toContain('howToSetUpNaming(settings,')
      expect(text).not.toContain('tick it in the naming list')
    }
    expect(service).toContain("hint: howToSetUpNaming(settings, 'either')")
    // And no hint in the family is left offering a bare key.
    for (const text of [app, dialog, bulk, bridge, service]) {
      expect(text).not.toContain('themoviedb.org key under Settings → Metadata, or')
      expect(text).not.toContain('themoviedb.org key under Metadata, or')
    }
  })

  it('keeps each screen\u2019s own lead sentence', () => {
    expect(bulk).toContain('Nothing is set up to look episodes up.')
    expect(bulk).toContain('Nothing is set up to look films up.')
    expect(bulk).toContain('Nothing is set up to look anything up.')
    expect(bridge).toContain('Nothing is set up to look episodes up.')
    expect(dialog).toContain('Nothing is set up to look this up.')
    expect(app).toContain('Nothing is set up to work out which film or episode a file is.')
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
    // The comment on the shape setting's own default made the same claim.
    const defaults = readFrom('src/shared/defaults.ts')
    expect(defaults).not.toContain('the neighbour copy runs first')
    // But the one on the order's default still describes the value it sets.
    expect(defaults).toContain('Neighbours first because copying what is already beside the file')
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

  it('says what the artwork row is good for, and only then what it needs', () => {
    // Both halves, in that order, because the name claims both: a hint
    // deleted outright or emptied used to leave this green.
    const good = 'A poster or a backdrop for almost anything'
    const hint = ARTWORK_SOURCES.tmdb.hint
    expect(hint.startsWith(good), hint).toBe(true)
    // And the key is still mentioned, because this hint is the only copy an
    // unticked row can show: the "Switched on, but not set up" notice is
    // rendered in the asked rows and nowhere else.
    expect(hint).toContain('key')
    expect(hint).not.toBe('')
    const unticked = list.slice(list.indexOf('>Not asked<'))
    expect(unticked, 'the premise for that').not.toContain('Switched on, but not set up.')
    expect(list).toContain('Switched on, but not set up. {row.setUpAt}')
    // Every row of either list says what it is for, which is the house rule.
    for (const one of Object.values(ARTWORK_SOURCES)) expect(one.hint.length).toBeGreaterThan(20)
  })

  it('always has something to say about a control it has disabled', () => {
    // Both of these were constant strings before the remedy became a
    // function of the settings, and both are shown while the settings are
    // still being read. Disabled and silent is a loss against that.
    const item = app.slice(app.indexOf("label: 'Metadata lookup'"), app.indexOf('onSelect: () => setLookingUp(selectedPaths)'))
    expect(item).toContain("disabledHint: settings ?")
    expect(item).not.toContain(': undefined,')
    expect(item).toContain("'Still reading your settings'")
    const at = app.indexOf('lookUpHint={')
    const arrivals = app.slice(at, app.indexOf('onToggleSelect=', at))
    expect(arrivals).toContain("canLookUpArrivals ? 'Look up metadata'")
    expect(arrivals).toContain("'Still reading your settings'")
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


/*
 * The clause that was wrong in the commonest state there is.
 *
 * Uniform wording covered somebody holding a themoviedb.org key they had
 * never ticked, and paid for it with the default: `namingOrder` ships as
 * `['tmdb']`, so on a fresh install themoviedb.org *is* ticked and the key
 * is the only thing missing — and every hint told that person to go and
 * tick what was already ticked, in half of a 260-character tooltip.
 */
describe('what the hints tell each state to do', () => {
  const where = (patch: Partial<typeof DEFAULT_SETTINGS>): typeof DEFAULT_SETTINGS => ({ ...DEFAULT_SETTINGS, ...patch })
  const TICK = 'and tick it in the naming list'

  it('does not tell a fresh install to tick what is already ticked', () => {
    expect(DEFAULT_SETTINGS.namingOrder, 'the premise').toEqual(['tmdb'])
    const hint = howToSetUpNaming(DEFAULT_SETTINGS, 'either')
    expect(hint).toContain('Paste a themoviedb.org key under Settings → Metadata,')
    expect(hint).not.toContain(`Metadata ${TICK}`)
  })

  it('still tells somebody holding an unticked key to tick it', () => {
    const hint = howToSetUpNaming(where({ namingOrder: [], tmdbCredential: 'k' }), 'either')
    expect(hint).toContain(`Paste a themoviedb.org key under Settings → Metadata ${TICK},`)
  })

  it('tells somebody with no Radarr in the list to tick it as well as address it', () => {
    expect(howToSetUpNaming(where({ namingOrder: ['tmdb'] }), 'movie')).toContain(
      `add Radarr’s address and key under Settings → Services ${TICK} under Settings → Metadata.`
    )
  })

  it('asks only for the address when the service is already in the list', () => {
    const hint = howToSetUpNaming(where({ namingOrder: ['tmdb', 'sonarr'] }), 'tv')
    expect(hint).toContain('add Sonarr’s address and key under Settings → Services.')
    expect(hint).not.toContain(TICK)
  })

  it('names only the service that knows the kind being asked about', () => {
    expect(howToSetUpNaming(DEFAULT_SETTINGS, 'movie')).toContain('Radarr’s address')
    expect(howToSetUpNaming(DEFAULT_SETTINGS, 'movie')).not.toContain('Sonarr')
    expect(howToSetUpNaming(DEFAULT_SETTINGS, 'tv')).toContain('Sonarr’s address')
    expect(howToSetUpNaming(DEFAULT_SETTINGS, 'tv')).not.toContain('Radarr')
    expect(howToSetUpNaming(DEFAULT_SETTINGS, 'either')).toContain('Radarr’s or Sonarr’s address')
  })

  it('says it in one sentence, not a paragraph', () => {
    // Shown in a tooltip. The state that needs the most said is the one
    // where nothing at all is ticked, and even that stays readable.
    const longest = howToSetUpNaming(where({ namingOrder: [] }), 'either')
    expect(longest.length).toBeLessThan(220)
  })

  it('does not fall over on an order saved as something that is not a list', () => {
    expect(() => howToSetUpNaming(where({ namingOrder: 7 as never }), 'either')).not.toThrow()
    expect(howToSetUpNaming(where({ namingOrder: 7 as never }), 'either')).toContain(TICK)
  })
})
