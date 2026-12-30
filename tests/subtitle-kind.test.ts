/**
 * What a cue count is allowed to conclude about a subtitle track.
 *
 * Half of these pin what the classifier says, and half pin what it refuses to
 * say, which is the harder half to keep. A count can separate junk from real
 * and short from full, and it cannot separate a full track from an SDH track
 * or tell two tracks apart — so most of a real file's tracks come out of here
 * undecided, and every pressure on this code is towards filling that silence
 * with a guess that a later rule would write into the file as a track name.
 */

import { describe, expect, it } from 'vitest'
import {
  SUBTITLE_KIND_THRESHOLDS,
  classifyByCueCount,
  farShorterThanTheLargestTrack,
  largestSubtitleCueCount
} from '@shared/plex/subtitle-kind.js'
import type { SubtitleStream, SubtitleTrackKind } from '@shared/types.js'
import { subtitle } from './fixtures.js'

/** The kind the classifier gives one track, with the others as its yardstick. */
function kindOf(target: SubtitleStream, inFile: readonly SubtitleStream[] = [target]): SubtitleTrackKind | undefined {
  return classifyByCueCount(target, inFile)?.identity
}

/** A text subtitle track of a given size, indexed so a file can hold several. */
function track(cueCount: number | undefined, overrides: Partial<SubtitleStream> = {}): SubtitleStream {
  return subtitle({ cueCount, ...overrides })
}

describe('junk, which is the only kind a count may drop a track over', () => {
  it('calls a track of five cues or fewer junk', () => {
    expect(kindOf(track(5))).toBe('junk')
    expect(kindOf(track(1))).toBe('junk')
  })

  it('does not call a track of six cues junk', () => {
    expect(kindOf(track(6))).not.toBe('junk')
  })

  it('leaves a track reporting zero cues undecided rather than junk', () => {
    // `Number('')` is 0, so an empty frame count would arrive here looking
    // like an empty track. Dropping that track would lose somebody their
    // subtitles; keeping an actually-empty one costs a line in the panel.
    expect(kindOf(track(0))).toBeUndefined()
  })

  it('leaves a count that could not be a frame count undecided', () => {
    expect(kindOf(track(-3))).toBeUndefined()
    expect(kindOf(track(2.5))).toBeUndefined()
    expect(kindOf(track(Number.NaN))).toBeUndefined()
  })
})

describe("forced, measured against the file's largest subtitle track", () => {
  it('calls a short track beside a long one forced', () => {
    const forced = track(120, { index: 2 })
    const full = track(3_000, { index: 3 })
    expect(kindOf(forced, [forced, full])).toBe('forced')
  })

  it('does not call a nearly-as-long track forced', () => {
    const nearly = track(2_900, { index: 2 })
    const full = track(3_000, { index: 3 })
    expect(kindOf(nearly, [nearly, full])).not.toBe('forced')
  })

  it('keeps the floor above the share on a file with a modest largest track', () => {
    // 15% of 200 is 30, which would make a 140-cue track a full track on a
    // short film. The floor is what stops the share answering for files whose
    // largest track is itself small.
    const short = track(140, { index: 2 })
    const modest = track(200, { index: 3 })
    expect(kindOf(short, [short, modest])).toBe('forced')
  })

  it('separates a forced answer the share decided from one the floor did', () => {
    // The floor answers on one number, with no sibling to check itself
    // against, and that is the one count-confident answer that can cost a
    // viewer their only subtitle track. The rules that write a forced name
    // or flag into a file ask this before they do.
    const short = track(140, { index: 2 })
    const modest = track(200, { index: 3 })
    const full = track(3_000, { index: 3 })

    expect(kindOf(short, [short, modest]), 'the floor still answers').toBe('forced')
    expect(farShorterThanTheLargestTrack(short, [short, modest])).toBe(false)
    expect(farShorterThanTheLargestTrack(short, [short])).toBe(false)
    expect(farShorterThanTheLargestTrack(short, [short, full])).toBe(true)
  })

  it('ignores tracks whose count is unknown when taking the largest', () => {
    const forced = track(120, { index: 2 })
    const unknown = track(undefined, { index: 3 })
    expect(largestSubtitleCueCount([forced, unknown])).toBe(120)
    // With only the floor left to clear, a 120-cue track is still forced —
    // but an unknown sibling must not become a zero and drag the yardstick
    // down, which is what `largestSubtitleCueCount` is being pinned for here.
    expect(largestSubtitleCueCount([unknown])).toBeUndefined()
  })
})

describe('what a count refuses to decide', () => {
  it('leaves a track with no cue count undecided', () => {
    expect(kindOf(track(undefined))).toBeUndefined()
  })

  it('leaves a large text track undecided rather than calling it full', () => {
    // A full track and an SDH track are both large. Answering `full` here
    // would be the cheap pass asserting the one thing it has no evidence for.
    const large = track(2_000, { index: 2 })
    const larger = track(2_100, { index: 3 })
    expect(kindOf(large, [large, larger])).toBeUndefined()
    expect(kindOf(larger, [large, larger])).toBeUndefined()
  })

  it('never answers with a kind that only cue text could establish', () => {
    const textOnly: SubtitleTrackKind[] = ['duplicate', 'sdh', 'full']
    const sizes = [0, 1, 5, 6, 100, 149, 150, 151, 999, 3_000, 50_000]
    const file = sizes.map((count, i) => track(count, { index: i }))
    for (const stream of file) {
      const kind = kindOf(stream, file)
      expect(textOnly).not.toContain(kind)
    }
  })

  it('never calls two tracks of the same size duplicates of each other', () => {
    // Two tracks with the same number of cues are not the same track, and the
    // design is explicit that a count alone never drops one.
    const first = track(1_800, { index: 2, language: 'eng' })
    const second = track(1_800, { index: 3, language: 'eng' })
    expect(kindOf(first, [first, second])).toBeUndefined()
    expect(kindOf(second, [first, second])).toBeUndefined()
  })
})

describe('image-based tracks, for which this answer is the final one', () => {
  it('is never given a kind that would need cue text', () => {
    const pgs = track(2_400, { index: 2, codec: 'hdmv_pgs_subtitle', isImageBased: true })
    const text = track(2_500, { index: 3 })
    expect(kindOf(pgs, [pgs, text])).toBeUndefined()
  })

  it('is still classified on its size, because size needs no words', () => {
    const signs = track(90, { index: 2, codec: 'hdmv_pgs_subtitle', isImageBased: true })
    const full = track(3_000, { index: 3 })
    expect(kindOf(signs, [signs, full])).toBe('forced')
    expect(kindOf(track(3, { codec: 'dvd_subtitle', isImageBased: true }))).toBe('junk')
  })
})

describe('the thresholds', () => {
  it('are the measured starting points the design named', () => {
    expect(SUBTITLE_KIND_THRESHOLDS).toEqual({
      JUNK_AT_MOST: 5,
      FORCED_FLOOR: 150,
      FORCED_SHARE: 0.15,
      SDH_BRACKET_SHARE: 0.03,
      DUPLICATE_READ_SHARE: 0.25,
      READ_REACHES_SHARE: 0.5
    })
  })

  it('pairs every classification with how it was reached', () => {
    expect(classifyByCueCount(track(3), [track(3)])).toEqual({
      identity: 'junk',
      identityConfidence: 'counted'
    })
  })
})
