import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { LIBRARY_ACTIONS } from '@shared/actions.js'
import { credentialFor, isSetUp } from '@shared/metadata/credentials.js'
import { METADATA_PROVIDERS, metadataProviderById, TVDB_ID } from '@shared/metadata/providers/index.js'
import { TVDB_CREDIT_LINE, creditsTvdb } from '@shared/metadata/credit.js'
import { askable, howToSetUpNaming, nothingCanLookUp } from '@shared/metadata/service.js'
import { ARTWORK_SOURCES } from '@shared/plex/artwork-order.js'
import { ARTWORK_RUN_WORDS } from '@shared/plex/library-artwork.js'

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

  /*
   * One function over two namespaces that now collide.
   *
   * `radarr` and `sonarr` are in `ARTWORK_SOURCES` as of 0.8.13 as well as
   * in the provider registry, and `isSetUp` takes a bare string, so it
   * cannot be told which list the caller means. The two callers that ask
   * about them as *naming* services are `askable` (`service.ts`), which
   * decides what a lookup is allowed to ask, and the naming rows in
   * `SettingsPanel`. Neither answer may move because an artwork source of
   * the same id came into existence — and the arm that would have moved
   * them is the one that reads `tmdbCredential`, so both halves below hold
   * the TMDB key at the value that would make the wrong arm wrong.
   */
  const ARR_NAMING = { namingOrder: ['radarr', 'sonarr', 'tmdb'] }

  it('answers about a library manager out of what it needs, not out of the TMDB key', () => {
    const keyOnly = { ...DEFAULT_SETTINGS, ...ARR_NAMING, tmdbCredential: 'a-tmdb-key' }
    expect(keyOnly.radarrUrl, 'the premise: nothing to reach Radarr with').toBe('')
    expect(isSetUp('radarr', keyOnly)).toBe(false)
    expect(isSetUp('sonarr', keyOnly)).toBe(false)
    expect(askable(keyOnly), 'a TMDB key is not a Radarr address').toEqual(['tmdb'])

    const arrOnly = {
      ...DEFAULT_SETTINGS,
      ...ARR_NAMING,
      tmdbCredential: '',
      radarrUrl: 'http://nas:7878',
      radarrApiKey: 'r-key',
      sonarrUrl: 'http://nas:8989',
      sonarrApiKey: 's-key'
    }
    expect(isSetUp('radarr', arrOnly)).toBe(true)
    expect(isSetUp('sonarr', arrOnly)).toBe(true)
    expect(askable(arrOnly), 'no TMDB key is not a reason to drop Radarr').toEqual(['radarr', 'sonarr'])
  })

  it('says an artwork source with an address and no key is not offered', () => {
    const half = { ...DEFAULT_SETTINGS, radarrUrl: 'http://nas:7878', radarrApiKey: '', tmdbCredential: 'a-tmdb-key' }
    expect(isSetUp('radarr', half)).toBe(false)
    expect(isSetUp('sonarr', { ...half, sonarrUrl: 'http://nas:8989', sonarrApiKey: '' })).toBe(false)
    // And what the row then tells them to do, which is not "paste a key".
    expect(ARTWORK_SOURCES.radarr.needs).toBe('url-and-api-key')
    expect(ARTWORK_SOURCES.sonarr.needs).toBe('url-and-api-key')
  })
})

/**
 * The source from `start` to the first `end` after it. A marker that is not
 * there throws: an `indexOf` of -1 would quietly turn the slice into "the rest
 * of the file", which still contains everything these tests look for, and a
 * test that cannot fail is worse than none.
 */
function sliceBetween(source: string, start: string, end: string): string {
  const from = source.indexOf(start)
  if (from === -1) throw new Error(`start marker not found: ${start}`)
  const to = source.indexOf(end, from)
  if (to === -1) throw new Error(`end marker not found after "${start}": ${end}`)
  return source.slice(from, to)
}

// The source is read with its whitespace collapsed, so a closing brace on its own
// line cannot be searched for; the next function down is the end of this one.
const metadataSection = sliceBetween(panel, 'function ActionsSection', 'function ModelField(')
const naming = metadataSection.slice(
  metadataSection.indexOf('label="Who names a file"'),
  metadataSection.indexOf('label="Artwork"')
)
const artwork = metadataSection.slice(metadataSection.indexOf('label="Where artwork comes from"'))

// The keys, the PIN and the services that need an address: Connections, which
// ends where the remote host block is drawn into it.
const connectionsSection = sliceBetween(panel, 'function ConnectionsSection', '<RemoteHost {...props} />')

describe('the Settings screen', () => {
  it('renders the naming list, then the artwork list, in the Actions section', () => {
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
    expect(panel.split('is switched on under Actions').length - 1).toBe(2)
  })

  it('still offers Bazarr a switch, in Actions, and only there', () => {
    // One writer for `subtitleProvider`: the switch carries the guard and the
    // remedy text, and a second copy in Connections would disagree with it.
    expect(metadataSection).toContain('Look for subtitles in Bazarr instead')
    expect(connectionsSection).not.toContain('subtitleProvider: on')
    expect(connectionsSection).not.toContain('type="checkbox"')
  })
})

/*
 * TheTVDB was in the registry and unreachable: the settings held a key and a
 * PIN and no screen let anybody type into either, so the provider could be
 * ticked, would never be set up, and nothing said why.
 */
describe('the TheTVDB fields', () => {
  const key = connectionsSection.slice(
    connectionsSection.indexOf('label="TheTVDB API key"'),
    connectionsSection.indexOf('label="TheTVDB subscriber PIN"')
  )
  const pin = connectionsSection.slice(
    connectionsSection.indexOf('label="TheTVDB subscriber PIN"'),
    connectionsSection.indexOf('<h4>Finding subtitles</h4>')
  )

  it('gives the key and the PIN a field each, written like the key field above them', () => {
    expect(connectionsSection).toContain('label="TheTVDB API key"')
    expect(connectionsSection).toContain('label="TheTVDB subscriber PIN"')
    // "Like the key field above them" is the claim, so the field above them
    // is what the two are compared against rather than a list written out
    // here: a house pattern asserted as three literals is a house pattern
    // that drifts the day somebody changes the original.
    const house = connectionsSection.slice(
      connectionsSection.indexOf('label="themoviedb.org"'),
      connectionsSection.indexOf('label="TheTVDB API key"')
    )
    const attributes = ['type="password"', 'autoComplete="off"', 'spellCheck={false}']
    for (const attribute of attributes) expect(house, 'the field being copied').toContain(attribute)
    for (const field of [key, pin]) {
      for (const attribute of attributes) expect(field).toContain(attribute)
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
   * The attribution's one condition on this screen.
   *
   * Settings is the only place the credit hangs off a setting rather than
   * off the provider a match came from, and the only place that is right:
   * no TheTVDB metadata is shown here at all, so there is no match to ask.
   * The licence-critical sites are asserted in their own block below.
   */
  it('wires the credit into the Actions section, conditional on TheTVDB naming files', () => {
    expect(metadataSection).toContain('{namesFiles.includes(TVDB_ID) ? <TvdbCredit className="section-hint" /> : null}')
    // Read through the guard both order walks use, so a hand-edited setting
    // cannot take the section down and the attribution with it.
    expect(metadataSection).toContain('const namesFiles = savedOrder(settings.namingOrder)')
    expect(panel).toContain("import { savedOrder } from '@shared/metadata/order.js'")
    expect(panel).toContain("import TvdbCredit from './TvdbCredit.js'")
    // And the id compared against is the provider's own, not a loose string.
    expect(METADATA_PROVIDERS.map((provider) => provider.id)).toContain(TVDB_ID)
  })

  /*
   * The guard that would have caught this release's own bug.
   *
   * TheTVDB sat in the registry for two commits with `tvdbApiKey` and
   * `tvdbPin` in the settings and no input anywhere, so it could be ticked,
   * would never be set up, and its row's own remedy pointed at a field that
   * did not exist. Nothing failed. This needs no DOM: `credentialFor` maps a
   * provider to the settings field it reads, so a probe whose every secret
   * holds its own field name makes the credential name the field, and the
   * panel either mentions that field or it does not.
   */
  it('gives every provider that needs a key somewhere on this screen to type it', () => {
    const probe = {
      ...DEFAULT_SETTINGS,
      tmdbCredential: 'tmdbCredential',
      tvdbApiKey: 'tvdbApiKey',
      tvdbPin: 'tvdbPin'
    }
    const needKeys = METADATA_PROVIDERS.filter((provider) => provider.needs === 'api-key')
    expect(needKeys.length, 'the premise: somebody needs a key').toBeGreaterThan(1)
    for (const provider of needKeys) {
      // `credentialFor` does `.trim() || undefined`, so a field name survives
      // as itself and a provider its switch has never heard of comes back
      // empty — which is the other half of the bug, and fails here too.
      const field = credentialFor(provider, probe).apiKey
      expect(field, `${provider.name} is handed no key by credentialFor`).toBeDefined()
      expect(connectionsSection, `${provider.name} has no field under Connections`).toContain(
        `value={settings.${field}}`
      )
      expect(connectionsSection, `${provider.name}'s field writes nothing back`).toContain(
        `set({ ${field}: event.target.value })`
      )
    }
  })

  it('derives a naming row\u2019s remedy from what the provider needs, not from its id', () => {
    // The ternary this replaced read `provider.id === 'tmdb'`, so every
    // provider that was not themoviedb.org was sent to Services — right for
    // the two library managers, and for TheTVDB a screen with nothing on it.
    expect(metadataSection).toContain('setUpAt: whereToSetUp(provider.needs)')
    expect(metadataSection).not.toContain("provider.id === 'tmdb'")
    expect(panel).toContain("if (needs === 'url-and-api-key') return 'Add its address and key under Connections.'")
    expect(panel).toContain("if (needs === 'api-key') return 'Paste a key under Connections.'")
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
    expect(panel).toContain('setUpAt: whereToSetUp(ARTWORK_SOURCES[id].needs)')
    // The same function both lists use, so a service in both is never told
    // two different things. `radarr` and `sonarr` are in both.
    expect(panel).toContain('setUpAt: whereToSetUp(provider.needs)')
    expect(ARTWORK_SOURCES.radarr.needs).toBe('url-and-api-key')
    expect(ARTWORK_SOURCES.sonarr.needs).toBe('url-and-api-key')
    expect(ARTWORK_SOURCES.tmdb.needs).toBe('api-key')
    expect(ARTWORK_SOURCES.neighbours.needs).toBe('nothing')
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
    expect(readme).toContain('naming list under Settings → Actions')
  })

  it('points a failed lookup at the list rather than at a switch that is gone', () => {
    const sentence = howToSetUpNaming({ ...DEFAULT_SETTINGS, namingOrder: [] }, 'either')
    expect(sentence).toContain('Actions')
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
      // Either the remedy on its own, or the lead and the remedy together
      // out of `nothingCanLookUp` — which is the same function reached one
      // level up, and the only other way a screen may obtain the sentence.
      expect(text).toMatch(/howToSetUpNaming\(settings,|nothingCanLookUp\(settings,/)
      expect(text).not.toContain('tick it in the naming list')
    }
    expect(service).toContain("hint: howToSetUpNaming(settings, 'either')")
    // And no hint in the family is left offering a bare key.
    // The old guards named the section the hint used to point at and are
    // covered by settings-dead-section-names.test.ts. What is still forbidden
    // is any of these writing a key hint of its own instead of asking
    // howToSetUpNaming for it.
    for (const text of [app, dialog, bulk, bridge]) {
      expect(text).not.toContain('themoviedb.org key under')
    }
  })

  /*
   * The lead for one kind is now written once as well as the remedy, because
   * a provider that answers about episodes and not about films made "which
   * kind is this about" a question four screens have to get right rather
   * than one. The screens that speak about both kinds at once still write
   * their own, because that is a different sentence about a different state.
   */
  it('keeps a lead sentence for each state, and one copy of the per-kind pair', () => {
    const onlyTvdb = { ...DEFAULT_SETTINGS, namingOrder: ['tvdb'], tvdbApiKey: 'a-key', tmdbCredential: '' }
    expect(nothingCanLookUp(onlyTvdb, 'tv')).toContain('Nothing is set up to look episodes up.')
    expect(nothingCanLookUp(onlyTvdb, 'movie')).toContain('Nothing is set up to look films up.')
    // And each still carries the remedy for the kind it is about: the
    // library manager that knows films is Radarr and not both of them.
    expect(nothingCanLookUp(onlyTvdb, 'movie')).toContain('Radarr')
    expect(nothingCanLookUp(onlyTvdb, 'movie')).not.toContain('Sonarr')
    expect(nothingCanLookUp(onlyTvdb, 'tv')).toContain('Sonarr')

    for (const [name, text] of [['BulkMetadataDialog.tsx', bulk], ['tauri.ts', bridge], ['MetadataDialog.tsx', dialog], ['App.tsx', app]] as const) {
      expect(text, `${name} writes the per-kind lead itself`).not.toContain('Nothing is set up to look episodes up.')
      expect(text, `${name} writes the per-kind lead itself`).not.toContain('Nothing is set up to look films up.')
    }
    // The two that are about no particular kind stay where they are.
    expect(bulk).toContain('Nothing is set up to look anything up.')
    expect(app).toContain('Nothing is set up to work out which film or episode a file is.')
  })

  it('does not say Radarr and Sonarr lead in the Library action menu', () => {
    // The hint is the shared action's, written once for the toolbar and the
    // row, and it names no order at all — so it cannot name the wrong one.
    const hint = LIBRARY_ACTIONS.find((action) => action.id === 'look-up')!.hint
    expect(hint).not.toContain('themoviedb.org')
    expect(hint).not.toContain('Radarr')
    expect(hint).not.toContain('Sonarr')
    expect(hint).not.toContain('asked first')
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
    const item = LIBRARY_ACTIONS.find((action) => action.id === 'give-artwork')!.hint

    // The hint is the shared action's now, and it names no order at all.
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
  // The key field's own label (`label="themoviedb.org"`) moved to Connections; its half of this
  // assertion is pending there. The two lists still agree on the name.
  it('calls themoviedb.org the same thing in both lists and on the key field', () => {
    const sources = readFrom('src/shared/plex/artwork-order.ts')
    const provider = readFrom('src/shared/metadata/providers/tmdb.ts')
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
    const item = app.slice(app.indexOf('const lookUpBlocked'), app.indexOf('/** Give artwork to these files'))
    expect(item).toContain("'Still reading your settings'")
    expect(item).toContain('Nothing is set up to work out which film or episode a file is.')
    expect(item).toContain("howToSetUpNaming(settings, 'either')")
    const at = app.indexOf('lookUpHint={')
    const arrivals = app.slice(at, app.indexOf('onToggleSelect=', at))
    expect(arrivals).toContain("canLookUpArrivals ? 'Look up metadata'")
    expect(arrivals).toContain("'Still reading your settings'")
  })

  it('gates lookups on anything being askable, not on a themoviedb.org key', () => {
    const entry = app.slice(app.indexOf('const lookUpBlocked'), app.indexOf('/** Give artwork to these files'))
    expect(entry).toContain("anythingAskable(settings, 'movie') || anythingAskable(settings, 'tv')")
    const hint = app.slice(app.indexOf('lookUpDisabledHint={'), app.indexOf('refreshing={refreshing}'))
    // Per row and per kind: see the dead-button tests in tests/dom.
    expect(hint).toContain('anythingAskable(settings, kind) ? undefined : nothingCanLookUp(settings, kind)')
    expect(hint).not.toContain("anythingAskable(settings, 'movie')")
    const arrivals = app.slice(app.indexOf('const canLookUpArrivals'), app.indexOf('const libraryRoots'))
    expect(arrivals).toContain("anythingAskable(settings, 'movie') || anythingAskable(settings, 'tv')")
    expect(app).not.toContain("settings.tmdbCredential.trim() === ''")
    expect(app).not.toContain('Add your themoviedb.org key under')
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
    expect(hint).toContain('Paste a themoviedb.org key under Settings → Connections,')
    expect(hint).not.toContain(`themoviedb.org key under Settings → Connections ${TICK}`)
  })

  it('still tells somebody holding an unticked key to tick it', () => {
    const hint = howToSetUpNaming(where({ namingOrder: [], tmdbCredential: 'k' }), 'either')
    expect(hint).toContain(`Paste a themoviedb.org key under Settings → Connections ${TICK},`)
  })

  it('tells somebody with no Radarr in the list to tick it as well as address it', () => {
    expect(howToSetUpNaming(where({ namingOrder: ['tmdb'] }), 'movie')).toContain(
      `add Radarr’s address and key under Settings → Connections ${TICK} under Settings → Actions.`
    )
  })

  it('asks only for the address when the service is already in the list', () => {
    const hint = howToSetUpNaming(where({ namingOrder: ['tmdb', 'sonarr'] }), 'tv')
    expect(hint).toContain('add Sonarr’s address and key under Settings → Connections.')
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


/* ------------------------------------------------------------------ *
 * The attribution, which is a licence term
 * ------------------------------------------------------------------ */

/*
 * This block is a release gate, not a copy check.
 *
 * TheTVDB's terms require attribution with a direct link to TheTVDB.com
 * displayed to end users viewing metadata from their API, and reserve the
 * about-or-readme concession for command line products and development
 * libraries — a concession written for those two, and so not one a program
 * with a window may take. The first version of this shipped the credit on
 * Settings alone, which is the one screen in the product that never displays
 * a byte of TheTVDB metadata; the four that do had none.
 *
 * The surfaces, each with what it puts on screen:
 *
 *   - the metadata dialog's match list      title, year, summary
 *   - its tag fields, after a match is taken  episode title, air date, cast
 *   - the bulk dialog's rows and dropdown   title, year
 *   - Arrivals                              title, SxxEyy, episode title
 *
 * and the About dialog, NOTICE and the README as a backstop no code path can
 * reason its way out of.
 */
describe('crediting TheTVDB wherever its answers are shown', () => {
  const credit = read('TvdbCredit.tsx')
  const metadataDialog = read('MetadataDialog.tsx')
  const bulkDialog = read('BulkMetadataDialog.tsx')
  const intake = read('IntakePanel.tsx')
  const about = read('AboutDialog.tsx')
  const jobs = read('JobsPanel.tsx')
  const runner = readFrom('src/shared/plex/runner.ts')
  const surfaces = {
    'SettingsPanel.tsx': panel,
    'MetadataDialog.tsx': metadataDialog,
    'BulkMetadataDialog.tsx': bulkDialog,
    'IntakePanel.tsx': intake,
    'AboutDialog.tsx': about,
    'JobsPanel.tsx': jobs
  }

  it('writes the line and its link once, and has every screen use that one', () => {
    expect(credit).toContain('Series and episode information is provided by')
    expect(credit).toContain('<a href="https://thetvdb.com" target="_blank" rel="noreferrer">')
    expect(credit).toContain('TheTVDB.com')
    expect(credit).toContain('Please consider adding missing information or subscribing.')
    for (const [name, text] of Object.entries(surfaces)) {
      expect(text, `${name} does not use the shared credit`).toContain("from './TvdbCredit.js'")
      // Settings has no match on it to ask about and About credits
      // unconditionally; the queue asks the job, which recorded the answer
      // on its way in because the lookup is long over by the time it draws.
      if (name !== 'SettingsPanel.tsx' && name !== 'AboutDialog.tsx' && name !== 'JobsPanel.tsx') {
        expect(text, `${name} does not ask the shared question`).toContain(
          "import { creditsTvdb } from '@shared/metadata/credit.js'"
        )
      }
      // One component rather than five copies, because five copies are how
      // four of them come to be deleted by somebody tidying up.
      expect(text, `${name} writes its own link instead`).not.toContain('href="https://thetvdb.com"')
    }
  })

  it('wires the credit into each of the four screens that display a TheTVDB answer', () => {
    // The match list and the tag fields a taken match filled in, together:
    // `identified` is the match `take` kept whole, and the summary, air date
    // and cast in the fields beside it came out of the same records.
    expect(metadataDialog).toContain(
      "const creditTvdb = creditsTvdb([identified, ...(lookup.state === 'found' ? lookup.matches : [])])"
    )
    expect(metadataDialog).toContain('{creditTvdb ? <TvdbCredit /> : null}')

    // The alternatives as well as the chosen answer: the dropdown puts every
    // one of them on screen by title and year.
    expect(bulkDialog).toContain(
      'const creditTvdb = creditsTvdb(proposals.flatMap((row) => [row.found?.match, ...row.alternatives]))'
    )
    expect(bulkDialog).toContain('{creditTvdb ? <TvdbCredit /> : null}')

    // The surface that shows TheTVDB's answers with no dialog opened at all.
    expect(intake).toContain(
      '{creditsTvdb(items.map((item) => item.match)) ? <TvdbCredit className="muted" /> : null}'
    )

    // And unconditionally in About, which is the backstop.
    expect(about).toContain('<TvdbCredit className="muted about-note" />')

    // The queue, which is the surface a repair that identified its own file
    // never leaves: the rows and their logs are the answer, and no dialog
    // was opened. Conditional on the rows actually drawn.
    expect(jobs).toContain('{visible.some((job) => job.creditsTvdb) ? <TvdbCredit className="muted" /> : null}')
    // Both answers a job can be built out of, asked together: a repair that
    // identified itself carries the match on its lookup note, while an
    // arrival and a file named on the metadata screen carry it on the edit
    // and reach the queue with no lookup note at all. Only the second of the
    // two is pinned here, because narrowing back to the lookup alone is the
    // regression that reopens the debt and the rest of the condition is
    // covered behaviourally in `auto-metadata.test.ts` — a `.ts` surface can
    // be driven, where the four `.tsx` ones above cannot.
    expect(runner).toContain('options.edits?.match')
  })

  /*
   * The half of the credit that has to survive being copied.
   *
   * The job log is read on screen, copied to the clipboard and written into
   * report files, and an anchor reaches none of the last two. So the entry
   * carries the address in text while the panel carries the link, and the
   * two wordings are held together here — two copies of a licence term being
   * exactly how one of them drifts.
   */
  it('writes the same attribution in text, for the log that gets copied and saved', () => {
    expect(TVDB_CREDIT_LINE).toContain('https://thetvdb.com')
    for (const piece of [
      'Series and episode information is provided by',
      'TheTVDB.com',
      'Please consider adding missing information or subscribing.'
    ]) {
      expect(TVDB_CREDIT_LINE, 'the plain line no longer says what the component says').toContain(piece)
      expect(credit, 'the component no longer says what the plain line says').toContain(piece)
    }
    // Written into the entry by the runner, not assembled a second time at
    // the point of display, so the saved report and the screen agree.
    expect(runner).toContain('`\\n\\n${TVDB_CREDIT_LINE}`')
    expect(jobs).not.toContain('href="https://thetvdb.com"')
  })

  /*
   * The condition is the data, never the setting.
   *
   * Keying it off `namingOrder` would mean unticking TheTVDB removes the
   * credit while an Arrivals row matched last night still shows the series,
   * the numbers and the episode's own title it answered with. The question
   * the screen has to ask is "did this come from TheTVDB", and the setting
   * cannot answer it.
   */
  it('decides by where the answer came from, not by what is ticked', () => {
    const tvdbMatch = { provider: TVDB_ID, id: '1', kind: 'tv', title: 'Severance', pathMatch: false } as const
    expect(creditsTvdb([tvdbMatch])).toBe(true)
    expect(creditsTvdb([{ ...tvdbMatch, provider: 'tmdb' }])).toBe(false)
    expect(creditsTvdb([{ ...tvdbMatch, provider: 'tmdb' }, tvdbMatch])).toBe(true)
    // A screen with nothing on it, and one holding a gap, both answer no
    // rather than throwing: every caller hands over its matches as it holds
    // them, and two of the three hold optionals.
    expect(creditsTvdb([])).toBe(false)
    expect(creditsTvdb([undefined])).toBe(false)
    // And no screen that shows metadata reaches for the setting instead.
    for (const [name, text] of [
      ['MetadataDialog.tsx', metadataDialog],
      ['BulkMetadataDialog.tsx', bulkDialog],
      ['IntakePanel.tsx', intake],
      ['runner.ts', runner]
    ] as const) {
      expect(text, `${name} credits from a setting`).toContain('creditsTvdb(')
      expect(text, `${name} credits from a setting`).not.toContain('namingOrder.includes')
    }
    // The queue reads the job, which is the same answer recorded earlier:
    // a repair queued while TheTVDB was ticked still shows its answer after
    // it is unticked, and the credit for that is still owed.
    expect(jobs).toContain('job.creditsTvdb')
    expect(jobs).not.toContain('namingOrder')
  })

  it('keeps the credit outside the app as well, where no condition can hide it', () => {
    const notice = readFrom('NOTICE.md')
    const readme = readFrom('README.md')
    for (const [name, text] of [['NOTICE.md', notice], ['README.md', readme]] as const) {
      expect(text, `${name} does not credit TheTVDB`).toContain('[TheTVDB.com](https://thetvdb.com)')
      expect(text, `${name} does not credit TheTVDB`).toContain('Please consider adding missing information')
    }
    // NOTICE says why it is not itself the attribution, so that nobody reads
    // it as the about-page concession being taken.
    expect(notice).toContain('attribution with a direct link to TheTVDB.com be displayed to end users')
    expect(notice).toContain('src/renderer/src/components/TvdbCredit.tsx')
    // And the README tells somebody where the key comes from.
    expect(readme).toContain('[TheTVDB](https://thetvdb.com)')
  })

  /*
   * Whether the link actually opens anything, settled without a running build.
   *
   * A bare anchor is both the house pattern and the documented front door of
   * `tauri-plugin-opener`: its `init()` builds with `open_js_links_on_click`
   * left true, which injects a click handler that catches an `<a>` with
   * `target="_blank"` and an http(s) href, cancels the navigation and
   * invokes `open_url`. That is why the capability grants
   * `opener:allow-open-url` with nothing in the renderer calling it by hand,
   * and it is why "a direct link" is a direct link rather than a dead one.
   */
  it('opens the link in a browser, through the plugin that handles exactly this shape', () => {
    const lib = readFrom('src-tauri/src/lib.rs')
    const capability = readFrom('src-tauri/capabilities/default.json')
    expect(credit).toContain('target="_blank"')
    expect(credit).toContain('href="https://thetvdb.com"')
    expect(lib).toContain('tauri_plugin_opener::init()')
    // The one call that would switch the handler off and strand every
    // outbound link in the app, this one included.
    expect(lib).not.toContain('open_js_links_on_click(false)')
    expect(capability).toContain('opener:allow-open-url')
    /*
     * The scope, which is the half this test used to miss while calling
     * itself "opens the link in a browser". Allowing the command without
     * allowing any URL leaves `is_url_allowed` matching against an empty
     * list, so `open_url` answers `ForbiddenUrl` once the click handler has
     * already cancelled the navigation — a dead link that no amount of
     * reading the renderer would reveal.
     */
    expect(capability).toContain('opener:allow-default-urls')
  })
})

/*
 * Arrivals credited whoever answered by the raw lowercase id — "from tvdb",
 * "from tmdb". An internal string is not what a service calls itself, and
 * for one of them the name is owed under a licence.
 */
describe('what Arrivals calls the service that answered', () => {
  const intake = read('IntakePanel.tsx')

  it('names the service rather than printing its id', () => {
    expect(intake).toContain('· from {providerName(item.match.provider)}')
    expect(intake).toContain('return metadataProviderById(id)?.name ?? id')
    expect(intake).not.toContain('· from {item.match.provider}')
  })

  it('has a name to show for every provider, and none of them is the id', () => {
    // The helper proves nothing on its own: what makes the row readable is
    // that each registered id resolves to a name, and that the name is not
    // simply the id again.
    for (const provider of METADATA_PROVIDERS) {
      expect(metadataProviderById(provider.id)?.name).toBe(provider.name)
      expect(provider.name).not.toBe(provider.id)
      expect(provider.name.length).toBeGreaterThan(3)
    }
    expect(metadataProviderById(TVDB_ID)?.name).toBe('TheTVDB')
  })
})

/*
 * Two paragraphs that enumerate who is asked and what is sent. Each clause
 * stayed true as a fourth source joined the list; the paragraphs did not.
 */
describe('what the screens say about who is asked and what leaves', () => {
  const metadataDialog = read('MetadataDialog.tsx')
  const bulkDialog = read('BulkMetadataDialog.tsx')

  it('names every service the searched title is sent to', () => {
    // This is the app's disclosure of what leaves the machine and to whom,
    // and it is the paragraph a privacy-minded person reads. Naming only
    // themoviedb.org let somebody conclude TMDB was the only third party
    // receiving their search terms, which stopped being true.
    expect(metadataDialog).toContain(
      'themoviedb.org and TheTVDB, where they are ticked, are sent the title you searched for and nothing else about the file.'
    )
    expect(metadataDialog).toContain('are told the file’s path')
  })

  it('describes the bulk ask order as the setting it is, rather than naming a ladder', () => {
    // The old sentence described the ladder shipped before the order became
    // a setting, so it had been a sentence about somebody else's
    // configuration for a release already; a fourth source made it wrong as
    // well as stale. What is still this dialog's own to say is the shape of
    // the question each kind of file is asked with.
    expect(bulkDialog).toContain(
      'Every service ticked in the naming list that answers about episodes, in the order set under Settings → Actions.'
    )
    expect(bulkDialog).toContain(
      'Every service ticked in the naming list that answers about films, in the order set under Settings → Actions.'
    )
    expect(bulkDialog).toContain(
      'Every service ticked in the naming list, in the order set under Settings → Actions, asked about each file as its name reads.'
    )
    // The half that survived, because the dialog does decide it.
    expect(bulkDialog).toContain('never by the episode’s title')
    expect(bulkDialog).toContain('asked by title and year')
    expect(bulkDialog).not.toContain('Then themoviedb.org, by what the name says.')
  })
})

describe('the README on artwork', () => {
  const readme = readFrom('README.md')

  it('says every outcome of a bulk run in the words the screen prints', () => {
    for (const [outcome, words] of Object.entries(ARTWORK_RUN_WORDS)) {
      expect(readme, `README does not say "${words}" (${outcome})`).toContain(`**${words}**`)
    }
  })

  it('carries the Apple notice in the README and in Settings', () => {
    const notice = 'Video File Fixer is not endorsed by or affiliated with Apple.'
    expect(readme).toContain(notice)
    expect(readFrom('src/renderer/src/components/SettingsPanel.tsx')).toContain(notice)
  })
})
