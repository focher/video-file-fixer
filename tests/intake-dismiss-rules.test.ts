/**
 * Dismissing a whole programme, rather than tonight's episode of it.
 *
 * The rules are typed by a person, into a box, about a show they know the
 * name of — so what they match has to be what they would expect by reading
 * it, and nothing cleverer. These pin that down: the separators a tracker
 * chose do not matter, a rule is a run of whole words, and an empty rule is
 * somebody typing rather than an instruction to dismiss everything.
 */

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dismissRuleFor, normalizeForMatch } from '@shared/intake/dismiss-rules.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'

const DAILY = 'Z:\\seedbox\\The.Daily.Show.2026.12.19.Guest.1080p.WEB.h264-GROUP\\The.Daily.Show.2026.12.19.1080p.WEB.h264-GROUP.mkv'
const FILM = 'Z:\\seedbox\\Heat.1995.2160p.UHD.BluRay-GROUP\\Heat.1995.2160p.mkv'

describe('matching an arrival against a dismissal rule', () => {
  it('reads dots, dashes and underscores as the spaces they stand in for', () => {
    expect(dismissRuleFor(DAILY, ['The Daily Show'])).toBe('The Daily Show')
    expect(dismissRuleFor('/tv/the_daily_show-2026-12-19.mkv', ['The Daily Show'])).toBe('The Daily Show')
    expect(dismissRuleFor(DAILY, ['the.daily.show'])).toBe('the.daily.show')
  })

  it('ignores the case somebody happened to type it in', () => {
    expect(dismissRuleFor(DAILY, ['THE DAILY SHOW'])).toBeTruthy()
  })

  it('leaves everything else alone', () => {
    expect(dismissRuleFor(FILM, ['The Daily Show', 'Seth Meyers', 'Jimmy Kimmel'])).toBeUndefined()
  })

  it('matches whole words, so one show is not caught by another name it sits inside', () => {
    expect(dismissRuleFor('/tv/Kimmelx.S01E01.mkv', ['Kimmel'])).toBeUndefined()
    expect(dismissRuleFor('/tv/Jimmy.Kimmel.Live.2026.12.19.mkv', ['Kimmel'])).toBe('Kimmel')
  })

  it('matches a folder as readily as a file, the path being read whole', () => {
    expect(dismissRuleFor('/downloads/late night/something.mkv', ['late night'])).toBe('late night')
  })

  it('says which rule did it, so the row can give a reason', () => {
    expect(dismissRuleFor(DAILY, ['Seth Meyers', 'The Daily Show'])).toBe('The Daily Show')
  })

  it('treats a blank rule as somebody still typing, not as a rule matching everything', () => {
    expect(dismissRuleFor(FILM, ['', '   '])).toBeUndefined()
  })

  it('trims what it reports, so a stray space is not shown back as part of the rule', () => {
    expect(dismissRuleFor(DAILY, ['  The Daily Show  '])).toBe('The Daily Show')
  })

  it('reduces a name to its words, with the edges padded so a rule can match them', () => {
    expect(normalizeForMatch('The.Daily.Show!')).toBe(' the daily show ')
  })
})

/*
 * The rules have to be typed somewhere, and a feature with no way into it is
 * a feature nobody has. These hold the editor to the setting it edits.
 */
describe('writing the rules down, in Settings', () => {
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..')
  const panel = readFileSync(join(root, 'src/renderer/src/components/SettingsPanel.tsx'), 'utf8')

  it('is edited under Watch folders, where the arrivals it acts on are set up', () => {
    expect(panel).toMatch(/<DismissRules \{\.\.\.props\} \/>/)
    expect(panel).toMatch(/function DismissRules/)
  })

  it('adds, edits and removes rules in the setting itself', () => {
    expect(panel).toMatch(/intakeDismissPatterns: \[\.\.\.rules, ''\]/)
    expect(panel).toMatch(/intakeDismissPatterns: rules\.filter/)
    expect(panel).toMatch(/intakeDismissPatterns: rules\.map/)
  })

  it('ships with none, so nothing is dismissed by a rule nobody wrote', () => {
    expect(DEFAULT_SETTINGS.intakeDismissPatterns).toEqual([])
  })
})
