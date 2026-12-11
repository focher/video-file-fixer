import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, withDefaults } from '@shared/defaults.js'

describe('withDefaults', () => {
  it('fills everything in from nothing', () => {
    expect(withDefaults(undefined)).toEqual(DEFAULT_SETTINGS)
  })

  it('drops keys that are not settings', () => {
    const merged = withDefaults({ nonsense: 1 } as never)
    expect('nonsense' in merged).toBe(false)
  })

  /*
   * Arrivals had a second pair of naming patterns, under Watch folders, until
   * 0.7.6. A file could therefore be called one thing coming out of a watch
   * folder and another when the same rule was run against it in the library,
   * which is what this removed. What somebody typed in there is kept.
   */
  describe('the intake naming patterns, which no longer exist', () => {
    it('carries a saved film pattern over to the one that names everything', () => {
      const merged = withDefaults({ intakeMovieTemplate: '{title} ({year})' } as never)
      expect(merged.movieTemplate).toBe('{title} ({year})')
    })

    it('carries a saved episode pattern over too', () => {
      const merged = withDefaults({ intakeEpisodeTemplate: '{show} {season}x{episode}' } as never)
      expect(merged.episodeTemplate).toBe('{show} {season}x{episode}')
    })

    /*
     * The Output pattern is what the user chose for files they can see. An
     * intake pattern they may have set years ago must not quietly rename the
     * library to match it.
     */
    it('leaves an Output pattern that was set alone', () => {
      const merged = withDefaults({
        intakeMovieTemplate: '{title} ({year})',
        movieTemplate: '{title} - {genre}'
      } as never)
      expect(merged.movieTemplate).toBe('{title} - {genre}')
    })

    /*
     * Empty is a real answer — "leave names alone" — and not an absence. A
     * cleared pattern that filled itself back in from an old intake box would
     * start renaming the files of somebody who had said not to.
     */
    it('leaves an Output pattern that was deliberately cleared cleared', () => {
      const merged = withDefaults({ intakeMovieTemplate: '{title} ({year})', movieTemplate: '' } as never)
      expect(merged.movieTemplate).toBe('')
    })

    it('ignores an intake pattern that was itself empty', () => {
      const merged = withDefaults({ intakeMovieTemplate: '' } as never)
      expect(merged.movieTemplate).toBe(DEFAULT_SETTINGS.movieTemplate)
    })

    it('does not keep the old keys around', () => {
      const merged = withDefaults({ intakeMovieTemplate: '{title}' } as never)
      expect('intakeMovieTemplate' in merged).toBe(false)
      expect('intakeEpisodeTemplate' in merged).toBe(false)
    })
  })

  /*
   * `ensureAacStereo` was a boolean until 0.3.7, when it grew a third answer.
   * Somebody who had turned it off had a reason, and an upgrade that silently
   * turned it back on would start adding tracks to their files.
   */
  describe('the compatible-audio setting, which used to be a boolean', () => {
    it('carries a saved false across as off, not as the new default', () => {
      expect(withDefaults({ ensureAacStereo: false } as never).compatibilityAudio).toBe('off')
    })

    it('carries a saved true across as add', () => {
      expect(withDefaults({ ensureAacStereo: true } as never).compatibilityAudio).toBe('add')
    })

    it('prefers the new setting when a file carries both', () => {
      const merged = withDefaults({ ensureAacStereo: false, compatibilityAudio: 'replace' } as never)
      expect(merged.compatibilityAudio).toBe('replace')
    })

    it('leaves the default alone for a file that has neither', () => {
      expect(withDefaults({}).compatibilityAudio).toBe('add')
    })
  })
})
