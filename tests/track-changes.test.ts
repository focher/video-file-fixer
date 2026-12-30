/**
 * The one enumeration of what a track change can carry.
 *
 * Five places in this app describe a `TrackPlanChange` to somebody: the
 * shared report, the job log, the filter chips, the edit-only summary and
 * the repair that announces the metadata pass. Each had its own list of
 * fields, and the lists had fallen behind the type — which is how a plan
 * came to write a hearing-impaired flag into a file while every line of its
 * own description stayed silent about it, and how the repair that withdraws
 * a subtitle default on MP4 came to throw away the rest of the change along
 * with it.
 *
 * So the point of these tests is the join, not the strings: a field the type
 * has is a field every surface mentions, and the compiler refuses the next
 * field until it is classified here.
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { analyzeEditOnly } from '@shared/plex/edit-only.js'
import { buildFileReport } from '@shared/report.js'
import { mp4SubtitleDefault } from '@shared/plex/modules/repairs/mp4-subtitle-default.js'
import { initialState, type RepairContext } from '@shared/plex/modules/framework.js'
import { audioStreams, resolvePrimaryLanguage, subtitleStreams, videoStreams } from '@shared/plex/tracks.js'
import {
  tallyTrackChanges,
  trackChangeCategories,
  trackChangePhrases,
  writingFieldsOf
} from '@shared/plex/track-changes.js'
import type { AppSettings, MediaFile, TrackPlanChange } from '@shared/types.js'
import { flags, mainAudio, mkv, mp4, subtitle, video } from './fixtures.js'

const change = (overrides: Partial<TrackPlanChange> = {}): TrackPlanChange => ({
  streamIndex: 2,
  kind: 'subtitle',
  reason: 'Because',
  ...overrides
})

/* ------------------------------------------------------------------ *
 * The vocabulary
 * ------------------------------------------------------------------ */

describe('what a change says it will do', () => {
  it('names every instruction it carries, and the three that used to go unsaid', () => {
    const phrases = trackChangePhrases(
      change({
        setLanguage: 'fra',
        setTitle: 'French (SDH)',
        setDefault: false,
        setForced: false,
        setHearingImpaired: true,
        convertSubtitleTo: 'srt',
        resync: true
      })
    )

    expect(phrases).toEqual([
      'language -> fra',
      'name -> French (SDH)',
      'default -> false',
      'forced -> false',
      'hearing impaired -> true',
      'converted to srt',
      'retimed against the audio'
    ])
  })

  it('says nothing about a change that only addresses a track', () => {
    expect(trackChangePhrases(change())).toEqual([])
    expect(writingFieldsOf(change())).toEqual([])
  })

  it('treats a cleared name and a cleared flag as instructions, not absences', () => {
    expect(trackChangePhrases(change({ setTitle: '' }))).toEqual(['name -> (cleared)'])
    expect(trackChangePhrases(change({ setForced: false }))).toEqual(['forced -> false'])
  })

  it('counts a change that moves two flags as one flag fix', () => {
    const tally = tallyTrackChanges([change({ setDefault: true, setForced: false }), change({ setTitle: 'English' })])

    expect(tally.flags).toBe(1)
    expect(tally.names).toBe(1)
    expect(tally.languages).toBe(0)
  })

  it('puts the hearing-impaired flag in with the flags', () => {
    expect([...trackChangeCategories(change({ setHearingImpaired: true }))]).toEqual(['flags'])
  })
})

/* ------------------------------------------------------------------ *
 * The surfaces
 * ------------------------------------------------------------------ */

describe('the surfaces that describe a change', () => {
  const film = (): MediaFile =>
    mkv([
      video({ language: 'eng' }),
      mainAudio({ index: 1, language: 'eng' }),
      subtitle({ index: 2, language: 'eng', cueCount: 2_000 })
    ])

  const settings: AppSettings = { ...DEFAULT_SETTINGS, targetContainer: 'mkv' }

  it('writes the name and the hearing-impaired flag into the shared report', () => {
    // The plan is handed the change rather than talked into producing one:
    // what is under test is whether the report can say what it has been
    // given, which it could not for three of these fields.
    const analysed = analyzeFile(film(), settings)
    const result = {
      ...analysed,
      plan: {
        ...analysed.plan,
        trackChanges: [change({ setTitle: 'English (SDH)', setHearingImpaired: true })]
      }
    }

    const text = buildFileReport({ result, settings })

    expect(text).toContain('name -> English (SDH)')
    expect(text).toContain('hearing impaired -> true')
  })

  it('counts a name in an edit-only plan’s one line', () => {
    const edited = analyzeEditOnly(film(), settings, {
      tags: {},
      tracks: { 2: { title: 'English (SDH)' } }
    })

    expect(edited.plan.actions[0]?.label).toContain('1 track name')
  })
})

/* ------------------------------------------------------------------ *
 * The repair that withdraws a change
 * ------------------------------------------------------------------ */

/**
 * `mp4-subtitle-default`'s amendment, run on a file headed for MP4.
 *
 * Called directly because nothing in the registry produces the pairing it
 * gets wrong: the rules each contribute their own change object, and a
 * change carrying a cleared default *and* another instruction comes from a
 * hand edit or from a future module. That is exactly the case the splice
 * loses whole, so it is the case worth pinning.
 */
function afterWithdrawal(changes: TrackPlanChange[]): TrackPlanChange[] {
  const settings: AppSettings = { ...DEFAULT_SETTINGS, targetContainer: 'mp4' }
  const file = mp4([
    video({ language: 'eng' }),
    mainAudio({ index: 1, language: 'eng' }),
    subtitle({ index: 2, language: 'eng', disposition: flags({ default: true }) })
  ])
  const state = { ...initialState(settings), trackChanges: changes }
  const context: RepairContext = {
    file,
    settings,
    video: videoStreams(file),
    audio: audioStreams(file),
    subtitles: subtitleStreams(file),
    primary: resolvePrimaryLanguage(file, settings),
    state,
    findings: [],
    strategy: 'remux',
    trackChanges: changes
  }
  const amend = mp4SubtitleDefault.run(context).amendTrackChanges
  return amend ? amend([...changes]) : [...changes]
}

describe('withdrawing a subtitle default MP4 would not honour', () => {
  it('takes the whole change back when clearing the flag was all it did', () => {
    expect(afterWithdrawal([change({ setDefault: false })])).toEqual([])
  })

  it('keeps the hearing-impaired instruction it used to throw away with it', () => {
    const [kept] = afterWithdrawal([change({ setDefault: false, setHearingImpaired: true })])

    expect(kept.setHearingImpaired).toBe(true)
    expect(kept.setDefault).toBeUndefined()
  })

  it('keeps a name in the same way', () => {
    const [kept] = afterWithdrawal([change({ setDefault: false, setTitle: 'English' })])

    expect(kept.setTitle).toBe('English')
    expect(kept.setDefault).toBeUndefined()
  })
})
