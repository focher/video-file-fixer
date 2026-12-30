import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS_SECTION, MOVED, SETTINGS_SECTIONS, sectionFrom } from '@shared/settings-sections.js'

describe('settings sections', () => {
  it('gives every section a unique id, a label and a hint', () => {
    const ids = SETTINGS_SECTIONS.map((section) => section.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const section of SETTINGS_SECTIONS) {
      expect(section.label.length).toBeGreaterThan(0)
      expect(section.hint.length).toBeGreaterThan(0)
    }
  })

  it('is the seven the restructure settled on', () => {
    expect(SETTINGS_SECTIONS.map((s) => s.id)).toEqual([
      'rules', 'actions', 'modes', 'places', 'connections', 'watch', 'advanced'
    ])
  })

  it.each([
    ['languages', 'rules'], ['compatibility', 'rules'], ['modules', 'rules'], ['transcoding', 'rules'],
    ['metadata', 'actions'], ['subtitles', 'actions'],
    ['output', 'places'], ['services', 'connections'], ['remote', 'connections'],
    ['ffmpeg', 'advanced'], ['modes', 'modes'], ['watch', 'watch']
  ])('a remembered %s from 0.8.13 opens %s', (stored, expected) => {
    expect(sectionFrom(stored)).toBe(expected)
  })

  // `sectionFrom` alone cannot show this: four of these map to the first
  // section, which is also the fallback, so a deleted entry would still pass the
  // behavioural test above. Pin the table itself — a deleted entry or a wrong
  // target both fail here.
  it('remaps exactly the ten old ids that moved, each to its settled section', () => {
    expect(MOVED).toEqual({
      languages: 'rules',
      compatibility: 'rules',
      modules: 'rules',
      transcoding: 'rules',
      metadata: 'actions',
      subtitles: 'actions',
      output: 'places',
      services: 'connections',
      remote: 'connections',
      ffmpeg: 'advanced'
    })
  })

  it('opens on a section that exists', () => {
    expect(SETTINGS_SECTIONS.some((section) => section.id === DEFAULT_SETTINGS_SECTION)).toBe(true)
  })

  it('returns a remembered section unchanged', () => {
    for (const section of SETTINGS_SECTIONS) {
      expect(sectionFrom(section.id)).toBe(section.id)
    }
  })

  it('falls back when nothing was remembered', () => {
    expect(sectionFrom(null)).toBe(DEFAULT_SETTINGS_SECTION)
    expect(sectionFrom(undefined)).toBe(DEFAULT_SETTINGS_SECTION)
    expect(sectionFrom('')).toBe(DEFAULT_SETTINGS_SECTION)
  })

  it('falls back on a section that no longer exists, rather than showing an empty pane', () => {
    // A build that drops or renames a section leaves this behind in storage.
    // Not an id from 0.8.13 or earlier: those now map to a section. The
    // fallback has to be checked against an id that will not quietly become
    // valid one release later.
    expect(sectionFrom('a-section-that-will-never-exist')).toBe(DEFAULT_SETTINGS_SECTION)
    expect(sectionFrom('toString')).toBe(DEFAULT_SETTINGS_SECTION)
    expect(sectionFrom('LANGUAGES')).toBe(DEFAULT_SETTINGS_SECTION)
  })
})
