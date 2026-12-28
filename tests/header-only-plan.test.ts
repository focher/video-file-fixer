/**
 * What may be written into a header, and what has to rewrite the film.
 *
 * Two repairs leave the film where it lies and change only the MP4 header:
 * the tag write and the artwork write. Both are guarded by the same
 * question — *is there anything else in this plan?* — and getting that
 * question wrong is not an inconvenience. The runner takes a `true` as
 * permission to finish the job: it writes the header, reports the file as
 * repaired, and the rest of the plan never runs. An app whose promise is
 * that a file it approved will direct play cannot say that about a film
 * whose Dolby Vision conversion it skipped.
 *
 * It has been wrong twice, both times the same way: the guard was a list of
 * the plan fields that disqualify a plan, so every field added since it was
 * written was invisible to it and silently allowed. `replaceAudio` and
 * `dolbyVision7To81` were both allowed through that way.
 *
 * So it is a whitelist now, and these are the two halves of holding it to
 * that. The first half is the type system — `PLAN_FIELDS` is a
 * `Record<keyof RepairPlan, …>`, so a new field on the plan does not compile
 * until somebody classifies it. The second half is below: every repair
 * module in the registry, run for real against a file that trips it, with
 * the plan it produces put to the predicate. A module that starts setting
 * something new fails here rather than shipping.
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { analyzeEditOnly } from '@shared/plex/edit-only.js'
import { isArtworkEditOnly, isHeaderOnlyPlan, isTagEditOnly } from '@shared/plex/mp4-tags.js'
import { REPAIR_MODULES } from '@shared/plex/modules/registry.js'
import type { AnalysisResult, AppSettings, MediaFile, MetadataEdit } from '@shared/types.js'
import { audio, coverArt, flags, mainAudio, mkv, mp4, subtitle, video } from './fixtures.js'

const settings = (patch: Partial<AppSettings> = {}): AppSettings => ({ ...DEFAULT_SETTINGS, ...patch })

const rules = (...scripts: string[]): AppSettings =>
  settings({ userModules: scripts.map((script, index) => ({ id: `user.rule-${index}`, script })) })

/** One repair module, and a file that gives it something to do. */
interface Trip {
  /** The module in the registry this stands for. */
  id: string
  file: MediaFile
  settings?: AppSettings
  edits?: MetadataEdit
  /**
   * How to tell the module fired. Most ask for a strategy; two of them ask
   * for no strategy at all, because a name is not a rewrite.
   */
  fired?: (result: AnalysisResult) => unknown
  /**
   * Why this module's plan is header-only all the same, where it is.
   *
   * Two of them are. A hand tag edit *is* the tag write, which is the whole
   * point of it. And a rule asking for a rewrite produces `strategy:
   * 'remux'` with no plan field whatever, so no amount of looking at the
   * plan can tell it from a header edit — what keeps that one out is the
   * other half of `isArtworkEditOnly`: only `analyzeEditOnly` sets
   * `askedFor`, and the rules never do.
   */
  headerOnlyAnyway?: string
}

const TRIPS: Trip[] = [
  {
    id: 'repair.transcode-video',
    file: mkv([video({ codec: 'mpeg2video' }), mainAudio({ index: 1, language: 'eng' })])
  },
  {
    id: 'repair.convert-dolby-vision-7',
    file: mp4([
      video({ codec: 'hevc', dolbyVisionProfile: 7, isHdr: true }),
      mainAudio({ index: 1, language: 'eng' })
    ]),
    settings: settings({ dolbyVision7: 'profile8' })
  },
  {
    id: 'repair.rewrap-container',
    file: mkv([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })])
  },
  {
    id: 'repair.move-index-to-front',
    file: mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], { faststart: false })
  },
  {
    id: 'repair.order-tracks',
    file: mp4([
      video({ language: 'eng' }),
      audio({ index: 1, language: 'deu' }),
      mainAudio({ index: 2, language: 'eng' })
    ])
  },
  {
    id: 'repair.retag-hevc',
    file: mp4([video({ codec: 'hevc' }), mainAudio({ index: 1, language: 'eng' })])
  },
  {
    id: 'repair.relabel-h264-level',
    file: mp4([
      video({ codec: 'h264', level: 51, width: 1920, height: 1080, language: 'eng' }),
      mainAudio({ index: 1, language: 'eng' })
    ])
  },
  {
    /*
     * Sets no strategy of its own, and its contribution is a *removal*: in
     * an MP4 the default flag cannot be cleared per subtitle, so it takes
     * those changes back out again. Tripped here by the rewrap that carries
     * this file into MP4 in the first place.
     */
    id: 'repair.mp4-subtitle-default',
    file: mkv([
      video({ language: 'eng' }),
      mainAudio({ index: 1, language: 'eng' }),
      subtitle({ index: 2, codec: 'subrip', language: 'eng', disposition: flags({ default: true }) }),
      subtitle({ index: 3, codec: 'subrip', language: 'eng', disposition: flags({ default: true }) })
    ]),
    fired: (result) =>
      result.plan.strategy !== 'none' &&
      // What the module did: no subtitle is left being told to stop being
      // the default, because an MP4 cannot say that.
      !result.plan.trackChanges.some((change) => change.kind === 'subtitle' && change.setDefault === false)
  },
  {
    id: 'repair.drop-unstorable-subtitles',
    file: mkv([
      video({ language: 'eng' }),
      mainAudio({ index: 1, language: 'eng' }),
      subtitle({ index: 2, codec: 'hdmv_pgs_subtitle', language: 'eng' })
    ])
  },
  {
    id: 'repair.drop-extra-video',
    file: mp4([
      video({ language: 'eng' }),
      video({ index: 3, language: 'eng' }),
      mainAudio({ index: 1, language: 'eng' })
    ])
  },
  {
    id: 'repair.custom-requests',
    file: mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })]),
    settings: rules('name Normalise everything\nwhen container is mp4\nfix remux'),
    headerOnlyAnyway: 'a rule-requested rewrite sets no plan field at all; `askedFor` is what excludes it'
  },
  {
    id: 'repair.add-compatibility-audio',
    file: mp4([
      video({ language: 'eng' }),
      mainAudio({ index: 1, codec: 'truehd', language: 'eng', channels: 8, channelLayout: '7.1' })
    ])
  },
  {
    id: 'repair.replace-incompatible-audio',
    file: mkv([
      video({ language: 'eng' }),
      mainAudio({ index: 1, codec: 'dts', language: 'eng', channels: 6, channelLayout: '5.1' })
    ])
  },
  {
    id: 'repair.convert-styled-subtitles',
    file: mkv([
      video({ language: 'eng' }),
      mainAudio({ index: 1, language: 'eng' }),
      subtitle({ index: 2, codec: 'ass', language: 'eng' })
    ])
  },
  {
    id: 'repair.resync-subtitles',
    file: mp4([
      video({ language: 'eng' }),
      mainAudio({ index: 1, language: 'eng' }),
      subtitle({ index: 2, codec: 'subrip', language: 'eng' })
    ]),
    settings: rules('name Time the subs\nwhen subtitle.codec is subrip\nfix resync-subtitles')
  },
  {
    id: 'repair.fix-track-metadata',
    file: mp4([video({ language: 'und' }), mainAudio({ index: 1, language: 'und' })])
  },
  {
    id: 'repair.manual-metadata',
    file: mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })]),
    edits: { tags: { title: 'Dune' } },
    headerOnlyAnyway: 'a hand tag edit is the tag write; that is what the fast path is for'
  },
  {
    // It only speaks once something else is already rewriting the file, so
    // the file here is an MP4 on its way to Matroska.
    id: 'repair.drop-cover-art',
    file: mkv([
      video({ language: 'eng' }),
      mainAudio({ index: 1, language: 'eng' }),
      coverArt(),
      subtitle({ index: 3, codec: 'ass', language: 'eng' })
    ]),
    settings: settings({ targetContainer: 'mkv' })
  },
  {
    id: 'repair.look-up-metadata',
    file: mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], {
      fileName: 'some.release.group.mp4',
      path: '/library/Movies/some.release.group.mp4'
    }),
    settings: settings({ movieTemplate: '{title} ({year})' }),
    // A lookup asks for no strategy: identifying a file is not a rewrite.
    fired: (result) => result.plan.lookup
  },
  {
    id: 'repair.rename-to-pattern',
    file: mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], {
      tags: { title: 'Dune', date: '2021' }
    }),
    settings: settings({ movieTemplate: '{title} ({year})' }),
    // Nor does a rename: not a byte of the file changes.
    fired: (result) => result.plan.rename
  }
]

describe('every repair module, put to the header-only question', () => {
  it('stands for every repair in the registry', () => {
    // A module added without a row here is a module nobody has asked this
    // question of, which is exactly how the last two got through.
    expect(TRIPS.map((trip) => trip.id).sort()).toEqual(REPAIR_MODULES.map((module) => module.id).sort())
  })

  for (const trip of TRIPS) {
    it(`${trip.id} is never mistaken for an artwork edit`, () => {
      const result = analyzeFile(trip.file, trip.settings ?? settings(), trip.edits)
      const fired = trip.fired ?? ((one: AnalysisResult) => one.plan.strategy !== 'none')
      expect(fired(result), 'the premise: this file gives the module something to do').toBeTruthy()

      expect(isArtworkEditOnly(result), 'would have finished the job without doing it').toBe(false)
      if (!trip.headerOnlyAnyway) {
        expect(isHeaderOnlyPlan(result), 'the plan itself says it needs a rewrite').toBe(false)
      }
    })
  }
})

/* ------------------------------------------------------------------ *
 * The two things that may be written into a header
 * ------------------------------------------------------------------ */

const clean = (): MediaFile =>
  mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], { faststart: true })

describe('what a header write is still allowed to be', () => {
  it('lets an artwork-only edit through', () => {
    const result = analyzeEditOnly(clean(), settings(), { tags: {}, tracks: {}, replaceArtwork: true })
    expect(isHeaderOnlyPlan(result)).toBe(true)
    expect(isArtworkEditOnly(result)).toBe(true)
    expect(isTagEditOnly(result), 'there are no tags to write').toBe(false)
  })

  it('lets a tag-only edit through', () => {
    const result = analyzeEditOnly(clean(), settings(), { tags: { title: 'Dune' }, tracks: {} })
    expect(isHeaderOnlyPlan(result)).toBe(true)
    expect(isTagEditOnly(result)).toBe(true)
    expect(isArtworkEditOnly(result), 'there are tags, so this is the tag path').toBe(false)
  })

  /*
   * The other half of `isArtworkEditOnly`, stated on its own: a plan built
   * by the rules is an opinion about the file and never an instruction, and
   * the artwork path only ever takes instructions.
   */
  it('refuses a plan the rules built, however empty it looks', () => {
    const result = analyzeFile(
      clean(),
      rules('name Normalise everything\nwhen container is mp4\nfix remux')
    )
    expect(result.plan.strategy, 'the premise: a rule asked for a rewrite').toBe('remux')
    expect(result.plan.askedFor, 'and it is nobody’s instruction').toBeUndefined()
    expect(isArtworkEditOnly(result)).toBe(false)
  })

  it('refuses a file that is not already an MP4', () => {
    const result = analyzeEditOnly(
      mkv([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })]),
      settings(),
      { tags: {}, tracks: {}, replaceArtwork: true }
    )
    expect(isHeaderOnlyPlan(result)).toBe(false)
  })

  it('refuses a plan that would move the index', () => {
    // An edits-only plan never moves the index — it says so — so this is the
    // ordinary analysis, which does want to, on a file whose index is at the
    // back. Moving it is a rewrite of every byte by definition.
    const result = analyzeFile(
      mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], { faststart: false }),
      settings(),
      { tags: { title: 'Dune' } }
    )
    expect(result.plan.faststart, 'the premise: it wants the index at the front').toBe(true)
    expect(isHeaderOnlyPlan(result)).toBe(false)
  })
})
