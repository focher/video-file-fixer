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
 * So it is a whitelist now, and there are three halves to holding it to that.
 *
 * 1. The type system. `PLAN_FIELDS` is a `Record<keyof RepairPlan, …>`, so a
 *    new field on the plan does not compile until somebody classifies it.
 * 2. **Every field, pinned** — the second half of this file. One entry per
 *    plan field, each one injected on its own into a plan that really is a
 *    header write, so that changing any single classification in
 *    `mp4-tags.ts` turns a test red. The first version of this file did not
 *    do that: seven of the eight rewrite fields could be marked
 *    `header-safe` with the suite still green, because for those fields some
 *    *other* check in the predicate said no first. A guard that only agrees
 *    with the thing it guards is not a guard.
 * 3. **Every module, run for real** — the first half. The whole registry, put
 *    against a file that trips it, with the plan it produces put to the
 *    predicate. This is what catches a module that starts setting something
 *    new, which no amount of testing the predicate against itself can.
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { analyzeEditOnly } from '@shared/plex/edit-only.js'
import { isArtworkEditOnly, isHeaderOnlyPlan, isTagEditOnly } from '@shared/plex/mp4-tags.js'
import { isIndexMoveOnly } from '@shared/plex/faststart.js'
import { inPlaceVerdict } from '@shared/plex/inplace.js'
import { REPAIR_MODULES } from '@shared/plex/modules/registry.js'
import type { AnalysisResult, AppSettings, MediaFile, MetadataEdit, RepairPlan } from '@shared/types.js'
import { audio, coverArt, flags, mainAudio, mkv, mp4, subtitle, video } from './fixtures.js'

const settings = (patch: Partial<AppSettings> = {}): AppSettings => ({ ...DEFAULT_SETTINGS, ...patch })

const rules = (...scripts: string[]): AppSettings =>
  settings({ userModules: scripts.map((script, index) => ({ id: `user.rule-${index}`, script })) })

/** Did this module put this in the plan? Asked by label where it has no field. */
const said = (result: AnalysisResult, phrase: string): boolean =>
  result.plan.actions.some((action) => action.label.includes(phrase))

/** One repair module, and a file that gives it something to do. */
interface Trip {
  /** The module in the registry this stands for. */
  id: string
  file: MediaFile
  settings?: AppSettings
  edits?: MetadataEdit
  /**
   * How to tell *this* module fired — not merely that something did.
   *
   * It has to name the module's own contribution. "The strategy is not
   * `none`" was the first version of this and it was worth nothing: almost
   * every file here trips several modules, so a row could be riding on some
   * other module's work while its own had quietly stopped happening. Two of
   * these ask for no strategy at all, because a name is not a rewrite.
   */
  fired: (result: AnalysisResult) => unknown
  /**
   * Why this module's plan is header-only all the same, where it is.
   *
   * One of them is: a hand tag edit *is* the tag write, which is the whole
   * point of it. A rule asking for a rewrite used to be the second, because
   * it produced `strategy: 'remux'` with no plan field whatever and no
   * amount of looking at the plan could tell it from a header edit. It sets
   * `userRewrites` now, so the plan says so itself and the row is held to
   * the same standard as every other.
   */
  headerOnlyAnyway?: string
  /**
   * Why moving the index really is the whole of this module's repair, where
   * it is.
   *
   * Three of them are, and all three for the same reason: what they add to
   * the plan is not a change to the file's bytes. A name, a lookup to run
   * before the job is queued, and the move itself. Everything else in the
   * registry has to say no, and the one that did not — the Dolby Vision
   * conversion — is why this question is asked here at all.
   */
  indexMoveAnyway?: string
}

const TRIPS: Trip[] = [
  {
    id: 'repair.transcode-video',
    file: mkv([video({ codec: 'mpeg2video' }), mainAudio({ index: 1, language: 'eng' })]),
    fired: (result) => result.plan.videoTranscode
  },
  {
    /*
     * Main 10 and nothing else wrong with the picture. An 8-bit HDR stream
     * is a re-encode, and a re-encode owns the video track, so this module
     * stands down — which is how the first version of this row ended up
     * testing a transcode plan that never carried `dolbyVision7To81` at all.
     */
    id: 'repair.convert-dolby-vision-7',
    file: mp4([
      video({
        codec: 'hevc',
        profile: 'Main 10',
        bitDepth: 10,
        pixFmt: 'yuv420p10le',
        isHdr: true,
        dolbyVisionProfile: 7,
        language: 'eng'
      }),
      mainAudio({ index: 1, language: 'eng' })
    ]),
    settings: settings({ dolbyVision7: 'profile8' }),
    fired: (result) => result.plan.dolbyVision7To81
  },
  {
    id: 'repair.rewrap-container',
    file: mkv([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })]),
    fired: (result) => said(result, 'rewrap as MP4')
  },
  {
    id: 'repair.move-index-to-front',
    file: mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], { faststart: false }),
    fired: (result) => result.plan.faststart && result.file.faststart === false,
    indexMoveAnyway: 'this is the module the shortcut exists for'
  },
  {
    id: 'repair.order-tracks',
    file: mp4([
      video({ language: 'eng' }),
      audio({ index: 1, language: 'deu' }),
      mainAudio({ index: 2, language: 'eng' })
    ]),
    fired: (result) => result.plan.firstTracks?.audioStreamIndex === 2
  },
  {
    id: 'repair.retag-hevc',
    file: mp4([video({ codec: 'hevc' }), mainAudio({ index: 1, language: 'eng' })]),
    fired: (result) => result.plan.videoCodecTag === 'hvc1'
  },
  {
    /*
     * Labelled 5.1 and shaped like 4.0. The reference-frame count and the
     * bitrate are the two figures the fit test refuses to guess at: without
     * them it answers "I cannot tell", the file is sent for a re-encode, and
     * this module stands down.
     */
    id: 'repair.relabel-h264-level',
    file: mp4([
      video({
        codec: 'h264',
        level: 51,
        width: 1920,
        height: 1080,
        refFrames: 4,
        bitRate: 8_000_000,
        language: 'eng'
      }),
      mainAudio({ index: 1, language: 'eng' })
    ]),
    fired: (result) => result.plan.videoLevel !== undefined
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
      result.plan.targetContainer === 'mp4' &&
      // Something wanted the second subtitle to stop being the default —
      // two defaults is the fault being answered — and this module is why
      // no such change survives into the plan.
      result.findings.some((finding) => finding.code === 'default-subtitle-multiple') &&
      !result.plan.trackChanges.some((change) => change.kind === 'subtitle' && change.setDefault === false)
  },
  {
    id: 'repair.drop-unstorable-subtitles',
    file: mkv([
      video({ language: 'eng' }),
      mainAudio({ index: 1, language: 'eng' }),
      subtitle({ index: 2, codec: 'hdmv_pgs_subtitle', language: 'eng' })
    ]),
    fired: (result) =>
      result.plan.trackChanges.some((change) => change.streamIndex === 2 && change.drop === true)
  },
  {
    id: 'repair.drop-extra-video',
    file: mp4([
      video({ language: 'eng' }),
      video({ index: 3, language: 'eng' }),
      mainAudio({ index: 1, language: 'eng' })
    ]),
    fired: (result) =>
      result.plan.trackChanges.some(
        (change) => change.streamIndex === 3 && change.drop === true && change.reason === 'Secondary video track'
      )
  },
  {
    id: 'repair.custom-requests',
    file: mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })]),
    settings: rules('name Normalise everything\nwhen container is mp4\nfix remux'),
    fired: (result) => said(result, 'Normalise everything')
  },
  {
    id: 'repair.add-compatibility-audio',
    file: mp4([
      video({ language: 'eng' }),
      mainAudio({ index: 1, codec: 'truehd', language: 'eng', channels: 8, channelLayout: '7.1' })
    ]),
    fired: (result) => result.plan.addCompatibilityAudio?.sourceStreamIndex === 1
  },
  {
    /*
     * The same file as the row above: which of the two modules answers it is
     * the Compatibility setting's to say, and the setting is the whole
     * premise here. With it left at its default this row planned an *added*
     * track and `replaceAudio` was never tested at all — which matters,
     * because `replaceAudio` is one of the two fields that caused the bug
     * this file exists for.
     */
    id: 'repair.replace-incompatible-audio',
    file: mp4([
      video({ language: 'eng' }),
      mainAudio({ index: 1, codec: 'truehd', language: 'eng', channels: 8, channelLayout: '7.1' })
    ]),
    settings: settings({ compatibilityAudio: 'replace' }),
    fired: (result) => result.plan.replaceAudio?.[0]?.sourceStreamIndex === 1
  },
  {
    // Staying Matroska: into MP4 every text subtitle becomes tx3g and loses
    // its styling anyway, so the module says nothing there.
    id: 'repair.convert-styled-subtitles',
    file: mkv([
      video({ language: 'eng' }),
      mainAudio({ index: 1, language: 'eng' }),
      subtitle({ index: 2, codec: 'ass', language: 'eng' })
    ]),
    settings: settings({ targetContainer: 'mkv' }),
    fired: (result) =>
      result.plan.trackChanges.some((change) => change.streamIndex === 2 && change.convertSubtitleTo === 'srt')
  },
  {
    id: 'repair.resync-subtitles',
    file: mp4([
      video({ language: 'eng' }),
      mainAudio({ index: 1, language: 'eng' }),
      subtitle({ index: 2, codec: 'subrip', language: 'eng' })
    ]),
    settings: rules('name Time the subs\nwhen subtitle.codec is subrip\nfix resync-subtitles'),
    fired: (result) => result.plan.resyncSubtitles.includes(2)
  },
  {
    id: 'repair.fix-track-metadata',
    file: mp4([video({ language: 'und' }), mainAudio({ index: 1, language: 'und' })]),
    fired: (result) => result.plan.trackChanges.some((change) => change.setLanguage !== undefined)
  },
  {
    id: 'repair.manual-metadata',
    file: mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })]),
    edits: { tags: { title: 'Dune' } },
    fired: (result) => result.plan.metadataTags?.title === 'Dune',
    headerOnlyAnyway: 'a hand tag edit is the tag write; that is what the fast path is for'
  },
  {
    // It only speaks once something else is already rewriting the file, so
    // the file here is an MKV keeping its container, with a subtitle that
    // has to be converted to give it a reason to be written again.
    id: 'repair.drop-cover-art',
    file: mkv([
      video({ language: 'eng' }),
      mainAudio({ index: 1, language: 'eng' }),
      coverArt(),
      subtitle({ index: 3, codec: 'ass', language: 'eng' })
    ]),
    settings: settings({ targetContainer: 'mkv' }),
    fired: (result) => said(result, 'embedded cover-art track')
  },
  {
    id: 'repair.look-up-metadata',
    file: mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], {
      fileName: 'some.release.group.mp4',
      path: '/library/Movies/some.release.group.mp4'
    }),
    settings: settings({ movieTemplate: '{title} ({year})' }),
    // A lookup asks for no strategy: identifying a file is not a rewrite.
    fired: (result) => result.plan.lookup,
    indexMoveAnyway: 'the lookup is acted on before the job is queued; it writes nothing here'
  },
  {
    id: 'repair.rename-to-pattern',
    file: mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], {
      tags: { title: 'Dune', date: '2021' }
    }),
    settings: settings({ movieTemplate: '{title} ({year})' }),
    // Nor does a rename: not a byte of the file changes.
    fired: (result) => result.plan.rename?.to === 'Dune (2021).mp4',
    indexMoveAnyway: 'the name is given to the output afterwards, whatever wrote it'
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
      expect(trip.fired(result), 'the premise: this file gives *this* module something to do').toBeTruthy()

      /*
       * The invariant the artwork path rests on, asserted where every module
       * passes through. `isArtworkEditOnly` refuses anything without
       * `askedFor`, and that is the whole of what keeps a rule-requested
       * rewrite out of it — a plan that sets no field to catch. The day
       * `analyzeFile` starts explaining itself through `askedFor`, that
       * defence is gone, and it should be gone noisily.
       */
      expect(result.plan.askedFor, 'an opinion about a file is not an instruction').toBeUndefined()

      expect(isArtworkEditOnly(result), 'would have finished the job without doing it').toBe(false)

      if (!trip.headerOnlyAnyway) {
        expect(isHeaderOnlyPlan(result), 'the plan itself says it needs a rewrite').toBe(false)
        /*
         * And again with the anchor satisfied, because otherwise the line
         * above it proves nothing about this plan: `askedFor` answers first
         * and the whitelist is never consulted. This is the second line of
         * defence on its own — if the anchor were ever removed, or an
         * instruction ever carried this work, the plan would still have to
         * say no by itself.
         */
        const asInstruction = { ...result, plan: { ...result.plan, askedFor: ['as if somebody asked'] } }
        expect(isArtworkEditOnly(asInstruction), 'and says so without the anchor’s help').toBe(false)
      }
    })

    /*
     * And the same registry put to the other question the same table now
     * answers. A `true` here routes the whole repair to qt-faststart and
     * throws away everything ffmpeg would have done, so a module whose work
     * is mistaken for an index move is a module that silently stops
     * happening — which is precisely what became of the Dolby Vision
     * conversion.
     *
     * The file is given its index at the back, because that is the only
     * state in which the question can be asked at all: with the index
     * already at the front there is nothing to move and every row would
     * pass for the wrong reason.
     */
    it(`${trip.id} is never mistaken for an index move`, () => {
      const file = trip.file.container === 'mp4' ? { ...trip.file, faststart: false } : trip.file
      const result = analyzeFile(file, trip.settings ?? settings(), trip.edits)
      expect(trip.fired(result), 'the premise: this file gives *this* module something to do').toBeTruthy()
      expect(isIndexMoveOnly(result), trip.indexMoveAnyway ?? 'would have run qt-faststart instead').toBe(
        trip.indexMoveAnyway !== undefined
      )
    })
  }
})

/* ------------------------------------------------------------------ *
 * Every field a plan can carry, pinned one at a time
 * ------------------------------------------------------------------ */

interface Pin {
  /** A value this field really takes, so the whitelist is asked about it. */
  sample: unknown
  /** What `PLAN_FIELDS` says, mirrored here so that changing either breaks. */
  verdict: 'header-safe' | 'needs-a-rewrite'
  /**
   * Set where a check of its own decides the answer whatever the table says.
   *
   * Two fields are like that: `trackChanges` and `resyncSubtitles` are
   * rejected by a length check, and an empty one is not counted as being on
   * the plan at all — so their classification cannot be observed either way.
   * The length check is what is tested for those, since it is what is doing
   * the work.
   */
  dominated?: string
  /**
   * What the *index move* makes of the same field, where that differs.
   *
   * `isIndexMoveOnly` reads the same table — they are one question with
   * different extra conditions — so by default a field is index-move-safe
   * exactly when it is header-safe, and this says where it is not. Two
   * fields need it. `metadataTags` is the whole purpose of a header write
   * and is dropped on the floor by qt-faststart, which has no idea what a
   * tag is. And `faststart` is read for its value rather than its presence:
   * a plan that set it to false declined the move on purpose, and the
   * shortcut must not do it anyway.
   */
  indexMove?: { verdict?: 'index-move-safe' | 'needs-a-rewrite'; sample?: unknown; dominated?: string }
  /**
   * And what the *in-place header patch* makes of it, where that differs.
   *
   * The fourth predicate to ask the same question, and the most reachable
   * of them: it needs no index at the back and no hand edit, only a plan
   * whose track changes are language tags and default flags. Three fields
   * are answered by a check of its own rather than by the table — the file
   * tags and a subtitle retime are refused where the table allows them, and
   * a language tag in `trackChanges` is the one thing this predicate exists
   * to permit.
   */
  inPlace?: { allowed?: boolean; sample?: unknown; note?: string }
}

/*
 * One entry per field of `RepairPlan`, and `Record<keyof RepairPlan, …>` for
 * the same reason the real table has it: a field added to the plan has to be
 * answered here too, so it cannot be classified in silence.
 *
 * A sample must be a value the field genuinely takes, and for a `header-safe`
 * field it must be a value a real header write would carry — otherwise the
 * test asserts something the app never does.
 */
const PINS: Record<keyof RepairPlan, Pin> = {
  actions: { sample: [{ label: 'Write what you set', detail: 'Only this.' }], verdict: 'header-safe' },
  askedFor: { sample: ['the title to be “Dune”'], verdict: 'header-safe' },
  costNote: { sample: 'Metadata only — written into the file where it lies', verdict: 'header-safe' },
  faststart: {
    sample: true,
    verdict: 'header-safe',
    indexMove: {
      sample: false,
      verdict: 'needs-a-rewrite',
      dominated: 'a plan that declined the move does not get it done anyway'
    }
  },
  lookup: { sample: true, verdict: 'header-safe' },
  metadataTags: {
    sample: { title: 'Dune' },
    verdict: 'header-safe',
    // Written into the header by the path that exists to write it, and
    // silently dropped by the one that moves the index.
    indexMove: { verdict: 'needs-a-rewrite' },
    inPlace: { allowed: false, note: 'refused by a check of its own: text is not a fixed-width field' }
  },
  rename: { sample: { from: 'a.mp4', to: 'b.mp4' }, verdict: 'header-safe' },
  requiresTranscode: { sample: false, verdict: 'header-safe' },
  strategy: { sample: 'remux', verdict: 'header-safe' },
  targetContainer: { sample: 'mp4', verdict: 'header-safe' },
  unresolved: {
    sample: [
      {
        code: 'audio-codec-limited',
        severity: 'warning',
        remedy: 'transcode',
        title: 'Audio track #1: DTS has limited client support',
        detail: 'Left unaddressed.'
      }
    ],
    verdict: 'header-safe'
  },
  resyncSubtitles: {
    sample: [2],
    verdict: 'header-safe',
    dominated: 'rejected by its length',
    inPlace: { allowed: false, note: 'refused by its length: a retime rewrites the track’s payload' }
  },
  // The one plan field that asks for nothing to be written. Reading a
  // track's words to find out what it is costs a pass over a film that is
  // being read anyway, and a header write reads nothing — so the honest
  // answer here is that the read does not happen, not that the film is
  // copied to let it.
  readSubtitleText: { sample: [2], verdict: 'header-safe' },
  trackChanges: {
    sample: [{ streamIndex: 1, kind: 'audio', setLanguage: 'eng', reason: 'Set by hand' }],
    verdict: 'header-safe',
    dominated: 'rejected by its length',
    inPlace: { allowed: true, note: 'a language tag is the thing this predicate exists to allow' }
  },
  // And the nine that mean the film has to be written again.
  userRewrites: { sample: ['Normalise everything'], verdict: 'needs-a-rewrite' },
  addCompatibilityAudio: {
    sample: { sourceStreamIndex: 1, channels: 6, language: 'eng', bitrateKbps: 576 },
    verdict: 'needs-a-rewrite'
  },
  dolbyVision7To81: { sample: { sourceStreamIndex: 0, frameRate: 23.976 }, verdict: 'needs-a-rewrite' },
  firstTracks: { sample: { audioStreamIndex: 2 }, verdict: 'needs-a-rewrite' },
  replaceAudio: {
    sample: [{ sourceStreamIndex: 1, channels: 6, bitrateKbps: 576 }],
    verdict: 'needs-a-rewrite'
  },
  transcodeReason: { sample: 'requested', verdict: 'needs-a-rewrite' },
  videoCodecTag: { sample: 'hvc1', verdict: 'needs-a-rewrite' },
  videoLevel: { sample: 41, verdict: 'needs-a-rewrite' },
  videoTranscode: {
    sample: { sourceStreamIndex: 0, codec: 'hevc', deinterlace: false, forceYuv420p: false },
    verdict: 'needs-a-rewrite'
  }
}

const clean = (): MediaFile =>
  mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], { faststart: true })

/** A real tag edit: the plan the fast path exists to take. */
const tagEdit = (): AnalysisResult => analyzeEditOnly(clean(), settings(), { tags: { title: 'Dune' }, tracks: {} })

/** A real artwork edit: the same, with a picture instead of the tags. */
const artworkEdit = (): AnalysisResult =>
  analyzeEditOnly(clean(), settings(), { tags: {}, tracks: {}, replaceArtwork: true })

const carrying = (result: AnalysisResult, field: string, sample: unknown): AnalysisResult => ({
  ...result,
  plan: { ...result.plan, [field]: sample } as RepairPlan
})

describe('every field of a plan, classified one at a time', () => {
  it('asks about every field the plan has', () => {
    // `Record<keyof RepairPlan, …>` already says so to the compiler. This
    // says it at runtime too, because a sample is only a sample if the field
    // it stands for is still spelled that way.
    const planned = Object.keys(tagEdit().plan)
    for (const field of planned) expect(Object.keys(PINS)).toContain(field)
  })

  for (const [field, pin] of Object.entries(PINS)) {
    it(`${field}: ${pin.dominated ?? pin.verdict}`, () => {
      const tags = tagEdit()
      const picture = artworkEdit()
      expect(isHeaderOnlyPlan(tags), 'the premise: without it, this is a header write').toBe(true)
      expect(isTagEditOnly(tags)).toBe(true)
      expect(isArtworkEditOnly(picture)).toBe(true)

      const withTags = carrying(tags, field, pin.sample)
      const withPicture = carrying(picture, field, pin.sample)

      if (pin.dominated) {
        expect(isHeaderOnlyPlan(withTags), pin.dominated).toBe(false)
        expect(isTagEditOnly(withTags)).toBe(false)
        expect(isArtworkEditOnly(withPicture)).toBe(false)
        return
      }

      const allowed = pin.verdict === 'header-safe'
      expect(isHeaderOnlyPlan(withTags)).toBe(allowed)
      expect(isTagEditOnly(withTags)).toBe(allowed)
      // One exception, and it is the other predicate's own rule rather than
      // this one's: a plan carrying tags is a tag write, not an artwork write.
      expect(isArtworkEditOnly(withPicture)).toBe(allowed && field !== 'metadataTags')
    })
  }
})

/* ------------------------------------------------------------------ *
 * The same fields, put to the other question the table answers
 * ------------------------------------------------------------------ */

/** A file whose only fault is the index at the back: the pure index move. */
const indexMovePlan = (): AnalysisResult =>
  analyzeFile(
    mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], { faststart: false }),
    settings()
  )

/*
 * `isIndexMoveOnly` is the third predicate to ask "may this repair skip the
 * rewrite?" and the last to be given the table. It is the most dangerous of
 * the three: a `true` sends the whole job to qt-faststart, which copies the
 * film and moves its index and does nothing else at all, and the runner
 * reports `repaired` on the strength of an output that matches the source —
 * which it does, because nothing happened to it.
 *
 * So the same pins again. A field classified `needs-a-rewrite` that this
 * predicate lets through is a repair that silently did not happen, and
 * flipping any one of those classifications has to turn this file red twice.
 */
describe('every field of a plan, put to the index-move question', () => {
  for (const [field, pin] of Object.entries(PINS)) {
    const verdict =
      pin.indexMove?.verdict ?? (pin.verdict === 'header-safe' ? 'index-move-safe' : 'needs-a-rewrite')
    // A field whose answer is settled by a check of its own rather than by
    // the table says so instead of claiming the table's credit.
    const why = pin.indexMove?.dominated ?? pin.dominated

    it(`${field}: ${why ?? verdict}`, () => {
      const base = indexMovePlan()
      expect(isIndexMoveOnly(base), 'the premise: without it, the move is the whole repair').toBe(true)

      const sample = pin.indexMove && 'sample' in pin.indexMove ? pin.indexMove.sample : pin.sample
      expect(isIndexMoveOnly(carrying(base, field, sample)), why ?? 'the plan needs the film written').toBe(
        verdict === 'index-move-safe' && why === undefined
      )
    })
  }
})

/* ------------------------------------------------------------------ *
 * And the fourth predicate, which asks it of the cheapest write of all
 * ------------------------------------------------------------------ */

/**
 * Two English audio tracks and neither of them default: a plan whose whole
 * content is one flag, patched into `tkhd` where the file lies.
 *
 * The index is already at the front, nothing was typed, and no rule was
 * written — which is what makes this predicate the most reachable of the
 * four. `isIndexMoveOnly` needs the index at the back and `isTagEditOnly`
 * needs a tag; this needs an ordinary file with an ordinary fault.
 */
const inPlaceEdit = (): AnalysisResult =>
  analyzeFile(
    mp4(
      [
        video({ index: 0, language: 'eng' }),
        audio({ index: 1, codec: 'aac', language: 'eng' }),
        audio({ index: 2, codec: 'aac', language: 'eng' })
      ],
      { faststart: true }
    ),
    settings()
  )

describe('every field of a plan, put to the in-place question', () => {
  for (const [field, pin] of Object.entries(PINS)) {
    const allowed = pin.inPlace?.allowed ?? pin.verdict === 'header-safe'
    const note = pin.inPlace?.note

    it(`${field}: ${note ?? (allowed ? 'in-place-safe' : 'needs-a-rewrite')}`, () => {
      const base = inPlaceEdit()
      expect(
        inPlaceVerdict(base).changes?.length,
        'the premise: without it, this is four bytes written where the file lies'
      ).toBeGreaterThan(0)

      const sample = pin.inPlace && 'sample' in pin.inPlace ? pin.inPlace.sample : pin.sample
      const verdict = inPlaceVerdict(carrying(base, field, sample))
      if (allowed) {
        expect(verdict.refusal, note ?? 'nothing here needs the film written').toBeUndefined()
      } else {
        expect(verdict.refusal, note ?? 'the plan needs the film written').toBeDefined()
        expect(verdict.changes, 'and nothing is patched into a file about to be replaced').toBeUndefined()
      }
    })
  }
})

/* ------------------------------------------------------------------ *
 * The three plans that reported `repaired` without doing the repair
 * ------------------------------------------------------------------ */

describe('a repair that did not happen never reports that it did', () => {
  /*
   * The one that made the brief Critical.
   *
   * A profile 7 film already tagged `dvh1` with its index at the back plans
   * the Dolby Vision conversion *and* the move, and the tag the plan wants
   * is the tag the file already has — so the one check the old predicate had
   * against a codec change said nothing, and every other field it had never
   * heard of. qt-faststart ran, the converted stream was deleted unused, the
   * output matched the source, and the job approved a file that will not
   * direct play.
   */
  it('refuses the index move for a Dolby Vision 7 file already tagged dvh1', () => {
    const result = analyzeFile(
      mp4(
        [
          video({
            codec: 'hevc',
            profile: 'Main 10',
            bitDepth: 10,
            pixFmt: 'yuv420p10le',
            isHdr: true,
            dolbyVisionProfile: 7,
            codecTag: 'dvh1',
            language: 'eng'
          }),
          mainAudio({ index: 1, language: 'eng' })
        ],
        { faststart: false }
      ),
      settings({ dolbyVision7: 'profile8' })
    )
    expect(result.plan.dolbyVision7To81, 'the premise: the conversion is planned').toBeDefined()
    expect(
      (result.plan.videoCodecTag ?? '').toLowerCase(),
      'and the tag it asks for is the one the file already carries, so that check says nothing'
    ).toBe('dvh1')
    expect(isIndexMoveOnly(result), 'the conversion would never have run').toBe(false)
  })

  /*
   * A rule saying `fix remux` plus any tag at all. The tag may be typed or
   * looked up — `auto-metadata` folds a looked-up title into the same plan —
   * so this is not a hand-edit-only route.
   */
  it('refuses the tag write when a rule of the user’s asked for a rewrite', () => {
    const result = analyzeFile(
      mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], { faststart: true }),
      rules('name Normalise everything\nwhen container is mp4\nfix remux'),
      { tags: { title: 'Dune' } }
    )
    expect(result.plan.metadataTags?.title, 'the premise: there is a tag to write').toBe('Dune')
    expect(result.plan.userRewrites, 'and a rule asked for the whole film').toEqual(['Normalise everything'])
    expect(said(result, 'Normalise everything'), 'which the plan’s own actions say out loud').toBe(true)
    expect(isHeaderOnlyPlan(result)).toBe(false)
    expect(isTagEditOnly(result), 'the title would have been written and the rewrite dropped').toBe(false)
  })

  /*
   * An edit-only plan on a file whose index is at the back. The plan sets
   * `faststart: false` on purpose — "save this one change" does not mean
   * rewrite every byte — and the predicate used to read the *file's* answer
   * rather than the plan's.
   */
  it('refuses the index move for a plan that left the index where it was', () => {
    const result = analyzeEditOnly(
      mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], { faststart: false }),
      settings(),
      { tags: { title: 'Dune' }, tracks: {} }
    )
    expect(result.plan.faststart, 'the premise: the edit declined the move').toBe(false)
    expect(result.plan.metadataTags?.title).toBe('Dune')
    expect(isIndexMoveOnly(result), 'the tags would have been dropped and the index moved anyway').toBe(false)
  })

  /*
   * The same Dolby Vision film again, at the other predicate — and reachable
   * without any of the previous one's preconditions. Its index is already at
   * the front, so nothing routes it to qt-faststart; it has one untagged
   * audio track, which is the commonest fault in a library; and that fault
   * alone used to be enough to have four bytes patched into its header and
   * the job reported `repaired`, with the conversion never run.
   */
  it('refuses the in-place patch for a Dolby Vision 7 file with an untagged track', () => {
    const result = analyzeFile(
      mp4(
        [
          video({
            codec: 'hevc',
            profile: 'Main 10',
            bitDepth: 10,
            pixFmt: 'yuv420p10le',
            isHdr: true,
            dolbyVisionProfile: 7,
            codecTag: 'dvh1',
            language: 'eng'
          }),
          mainAudio({ index: 1, language: 'und' })
        ],
        { faststart: true }
      ),
      settings({ dolbyVision7: 'profile8' })
    )
    expect(result.plan.dolbyVision7To81, 'the premise: the conversion is planned').toBeDefined()
    expect(
      result.plan.trackChanges.filter((change) => change.setLanguage != null),
      'and there is a language tag, which is all a header patch needs'
    ).toHaveLength(1)
    expect(result.file.faststart, 'and the index is already where it belongs').toBe(true)

    const verdict = inPlaceVerdict(result)
    expect(verdict.changes, 'four bytes would have finished the job').toBeUndefined()
    expect(verdict.refusal).toBe('converts-dolby-vision')
  })

  /** And a rule-requested rewrite, which reaches the same place. */
  it('refuses the in-place patch when a rule asked for the file to be rewritten', () => {
    const result = analyzeFile(
      mp4(
        [
          video({ index: 0, language: 'eng' }),
          audio({ index: 1, codec: 'aac', language: 'eng' }),
          audio({ index: 2, codec: 'aac', language: 'eng' })
        ],
        { faststart: true }
      ),
      rules('name Normalise everything\nwhen container is mp4\nfix remux')
    )
    expect(result.plan.userRewrites).toEqual(['Normalise everything'])
    expect(inPlaceVerdict(result).changes).toBeUndefined()
    expect(inPlaceVerdict(result).refusal).toBe('a-rewrite-was-asked-for')
  })

  /** And the same tags on a plan that does want the move: qt-faststart writes none. */
  it('refuses the index move when the plan also has tags to write', () => {
    const result = analyzeFile(
      mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], { faststart: false }),
      settings(),
      { tags: { title: 'Dune' } }
    )
    expect(result.plan.faststart, 'the premise: this plan does want the index moved').toBe(true)
    expect(result.plan.metadataTags?.title).toBe('Dune')
    expect(isIndexMoveOnly(result)).toBe(false)
  })
})

/* ------------------------------------------------------------------ *
 * The two things that may be written into a header
 * ------------------------------------------------------------------ */

describe('what a header write is still allowed to be', () => {
  it('lets an artwork-only edit through', () => {
    const result = artworkEdit()
    expect(isHeaderOnlyPlan(result)).toBe(true)
    expect(isArtworkEditOnly(result)).toBe(true)
    expect(isTagEditOnly(result), 'there are no tags to write').toBe(false)
  })

  it('lets a tag-only edit through', () => {
    const result = tagEdit()
    expect(isHeaderOnlyPlan(result)).toBe(true)
    expect(isTagEditOnly(result)).toBe(true)
    expect(isArtworkEditOnly(result), 'there are tags, so this is the tag path').toBe(false)
  })

  /*
   * The other half of `isArtworkEditOnly`, stated on its own: a plan built
   * by the rules is an opinion about the file and never an instruction, and
   * the artwork path only ever takes instructions.
   *
   * It used to be the *only* half that worked here. A rule asking for a
   * rewrite set `strategy: 'remux'` and no field, so the plan itself said
   * nothing and the anchor was carrying the whole defence — which left the
   * same hole wide open in `isTagEditOnly`, which has no anchor to carry.
   * `userRewrites` is the field now, so both halves say no independently and
   * either one would be enough.
   */
  it('refuses a plan the rules built, twice over', () => {
    const result = analyzeFile(clean(), rules('name Normalise everything\nwhen container is mp4\nfix remux'))
    expect(result.plan.strategy, 'the premise: a rule asked for a rewrite').toBe('remux')
    expect(result.plan.askedFor, 'and it is nobody’s instruction').toBeUndefined()
    expect(isArtworkEditOnly(result)).toBe(false)
    // And now the plan can tell on its own, without the anchor's help.
    expect(result.plan.userRewrites).toEqual(['Normalise everything'])
    expect(isHeaderOnlyPlan(result), 'the plan says a rewrite is wanted').toBe(false)
  })

  it('refuses a file that is not already an MP4', () => {
    const result = artworkEdit()
    expect(isHeaderOnlyPlan(result), 'the premise: on an MP4 this is a header write').toBe(true)

    /*
     * Only the file changes. The plan still targets MP4 and still asks for
     * nothing but a picture — which is the state worth testing, because the
     * ordinary MKV never reaches it: an edit on a Matroska file plans
     * `targetContainer: 'mkv'` and is turned away a line earlier. There is
     * no MP4 header here to write a `covr` into.
     */
    const matroska: AnalysisResult = {
      ...result,
      file: { ...result.file, container: 'matroska', extension: 'mkv' }
    }
    expect(matroska.plan.targetContainer, 'the plan still says MP4').toBe('mp4')
    expect(isHeaderOnlyPlan(matroska)).toBe(false)
    expect(isArtworkEditOnly(matroska)).toBe(false)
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
