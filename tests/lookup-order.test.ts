import { describe, expect, it } from 'vitest'
import { withDefaults } from '@shared/defaults.js'
import { placeInOrder } from '@shared/metadata/order.js'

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
})
