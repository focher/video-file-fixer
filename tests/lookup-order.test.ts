import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, withDefaults } from '@shared/defaults.js'
import { placeInOrder, savedOrder } from '@shared/metadata/order.js'
import { anythingAskable, askable } from '@shared/metadata/service.js'

describe('placeInOrder', () => {
  const REGISTRY = ['radarr', 'sonarr', 'tmdb']

  it('puts a newly ticked service where the registry would have put it', () => {
    expect(placeInOrder(['tmdb'], 'radarr', REGISTRY)).toEqual(['radarr', 'tmdb'])
  })

  it('reaches the same list from the other direction', () => {
    expect(placeInOrder(['radarr'], 'tmdb', REGISTRY)).toEqual(['radarr', 'tmdb'])
  })

  it('leaves a source already in the list exactly where it is', () => {
    expect(placeInOrder(['tmdb', 'radarr'], 'radarr', REGISTRY)).toEqual(['tmdb', 'radarr'])
  })

  it('keeps an order the registry disagrees with, around the new entry', () => {
    expect(placeInOrder(['tmdb', 'sonarr'], 'radarr', REGISTRY)).toEqual(['tmdb', 'radarr', 'sonarr'])
  })
})

describe('the upgrade from the old enabled-set setting', () => {
  it('reads a saved set in the order it effectively had', () => {
    const settings = withDefaults({ metadataProviders: ['tmdb', 'radarr'] } as never)
    expect(settings.namingOrder).toEqual(['radarr', 'tmdb'])
  })

  it('uses a saved order verbatim and ignores the old key', () => {
    const settings = withDefaults({
      namingOrder: ['tmdb', 'radarr'],
      metadataProviders: ['radarr']
    } as never)
    expect(settings.namingOrder).toEqual(['tmdb', 'radarr'])
  })

  it('gives a fresh install the default', () => {
    expect(withDefaults(undefined).namingOrder).toEqual(['tmdb'])
    expect(withDefaults(undefined).artworkOrder).toEqual(['neighbours', 'apple', 'tmdb'])
  })

  /*
   * A saved null is the shape the merge itself produces a gap from: it
   * declines null along with undefined, so the key is present and the order
   * is not. Tested for `undefined` alone, the migration was skipped and a
   * configured Radarr was thrown away on the one load meant to carry it.
   */
  it('still carries the old set across when the new key was saved as null', () => {
    const settings = withDefaults({ namingOrder: null, metadataProviders: ['tmdb', 'radarr'] } as never)
    expect(settings.namingOrder).toEqual(['radarr', 'tmdb'])
  })

  it('takes an emptied set at its word rather than handing back the default', () => {
    // "I fill metadata in myself" is a position the app supports and says so.
    expect(withDefaults({ metadataProviders: [] } as never).namingOrder).toEqual([])
  })

  it('carries a set with a repeat or a stranger in it across intact', () => {
    const settings = withDefaults({ metadataProviders: ['tmdb', 'radarr', 'tmdb', 'thetvdb'] } as never)
    // Once each, in the order the registry effectively had, and an id this
    // build knows nothing about kept rather than dropped: the walks skip it
    // without complaint, and a later build may be the one that answers to it.
    expect(settings.namingOrder).toEqual(['radarr', 'tmdb', 'thetvdb'])
  })
})

describe('an order saved as something that is not a list', () => {
  /*
   * Settings are JSON merged over the defaults with no shape check, so
   * either list can be anything a hand edit left behind. The artwork walk
   * has always guarded; the naming one is read inside the render tree —
   * `anythingAskable` gates two menu items — where a throw is a blank
   * window rather than a swallowed failure.
   */
  for (const broken of [undefined, null, 'tmdb', 7, { 0: 'tmdb' }]) {
    it(`reads ${JSON.stringify(broken) ?? 'undefined'} as no order at all`, () => {
      expect(savedOrder(broken)).toEqual([])
      const settings = { ...DEFAULT_SETTINGS, namingOrder: broken as never, tmdbCredential: 'k' }
      expect(() => askable(settings)).not.toThrow()
      expect(askable(settings)).toEqual([])
      expect(anythingAskable(settings, 'movie')).toBe(false)
    })
  }

  it('keeps the ids out of a list that also holds things that are not ids', () => {
    expect(savedOrder(['radarr', 7, null, 'tmdb'])).toEqual(['radarr', 'tmdb'])
  })
})
