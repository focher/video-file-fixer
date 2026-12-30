/**
 * What reading a track's words is allowed to conclude about it.
 *
 * The count pass refuses two questions — full against SDH, and whether two
 * tracks are the same track — and this is the half that answers them. Both
 * answers carry a weight the count pass's do not. `sdh` writes `(SDH)` into a
 * title that travels into Plex, and `duplicate` is the only classification in
 * this release that takes a track out of somebody's film. So half of what is
 * pinned here is the answer and half is the refusal: an empty file, a parse
 * that comes back as something other than subtitles, a re-synced copy, a pair
 * of tracks in different languages. Every one of those has to come back
 * undecided, or come back as the track being kept, and none of them may
 * raise — this code is built to run inside a repair that is already
 * rewriting a file.
 */

import { describe, expect, it } from 'vitest'
import {
  classifyByCueText,
  classifySubtitleIdentities,
  type SubtitleTrackCues
} from '@shared/plex/subtitle-kind.js'
import { formatSrt } from '@shared/subtitles/cues.js'
import type { SubtitleStream } from '@shared/types.js'
import { subtitle } from './fixtures.js'

/** An SRT file holding the given cue texts, two seconds apart, from the top. */
function srt(texts: readonly string[], shiftMs = 0): string {
  return formatSrt(
    texts.map((text, i) => ({ startMs: shiftMs + i * 2000, endMs: shiftMs + i * 2000 + 1500, text }))
  )
}

/** `marked` cues of sound description, padded out to `total` plain ones. */
function mixtureCues(marked: number, total: number, markedCue = '[DOOR CREAKS]'): string[] {
  const texts: string[] = []
  for (let i = 0; i < total; i++) texts.push(i < marked ? markedCue : `Line number ${i}.`)
  return texts
}

/** The same, as an SRT file. */
function mixture(marked: number, total: number, markedCue = '[DOOR CREAKS]'): string {
  return srt(mixtureCues(marked, total, markedCue))
}

/** A text subtitle track, indexed so a file can hold several. */
function track(overrides: Partial<SubtitleStream> = {}): SubtitleStream {
  return subtitle({ cueCount: 2_000, ...overrides })
}

/**
 * A track and the text read out of it, agreeing by construction about how
 * many cues the track holds.
 *
 * Which is what a real pair does, and what most of the fixtures in here did
 * not do until a container count of two thousand against a three-cue text
 * turned out to be the shape of a collapsed extraction — the one input the
 * classifier must refuse to draw conclusions from. Building the pair together
 * means a test that wants that shape has to ask for it in so many words.
 */
function readOf(cues: readonly string[], overrides: Partial<SubtitleStream> = {}): SubtitleTrackCues {
  return { stream: track({ cueCount: cues.length, ...overrides }), text: srt(cues) }
}

/**
 * A full track's worth of distinct cues: more than the junk threshold, and
 * long enough that the forced floor does not catch it.
 */
function fullTrackCues(): string[] {
  return mixtureCues(0, 200)
}

/** The identities of a whole file's tracks, in file order. */
function identitiesOf(tracks: readonly SubtitleTrackCues[]): (string | undefined)[] {
  return classifySubtitleIdentities(tracks).map((verdict) => verdict?.identity)
}

describe('sdh against full, which is the question a count cannot answer', () => {
  it('calls a track whose cues are 14% bracketed sdh, and says it read them', () => {
    // 7 of 50, which is the higher of the two SDH tracks the threshold was
    // measured on.
    expect(classifyByCueText(mixture(7, 50))).toEqual({
      identity: 'sdh',
      identityConfidence: 'read'
    })
  })

  it('calls a track with no marked-up cues at all full', () => {
    expect(classifyByCueText(mixture(0, 50))).toEqual({
      identity: 'full',
      identityConfidence: 'read'
    })
  })

  it('bites exactly at the threshold: 2.9% is full and 3.1% is sdh', () => {
    expect(classifyByCueText(mixture(29, 1_000))?.identity).toBe('full')
    expect(classifyByCueText(mixture(31, 1_000))?.identity).toBe('sdh')
  })

  it('reads the threshold as "above 3%", so exactly 3% is still full', () => {
    // The design says above three per cent and the comparison is `>`. Pinned
    // because `>=` is the obvious slip and 2.9/3.1 would not notice it.
    expect(classifyByCueText(mixture(30, 1_000))?.identity).toBe('full')
  })

  it('counts a bracketed cue wearing the styling tags the parser keeps', () => {
    // `cleanCueText` leaves `<i>` in the cue on purpose, because Plex renders
    // it and throwing it away would flatten emphasis the author meant.
    expect(classifyByCueText(mixture(7, 50, '<i>[DOOR CREAKS]</i>'))?.identity).toBe('sdh')
    expect(classifyByCueText(mixture(7, 50, '<font color="#ffff00">(SIGHS)</font>'))?.identity).toBe('sdh')
  })

  it('counts a speaker label behind the styling tags, which is where they bite', () => {
    // The bracket test finds its brackets wherever they sit, so the tags cost
    // it nothing. The speaker-label test is anchored to the start of a line,
    // and an italicised cue starts with `<` — so a whole SDH track set in
    // italics, which is an ordinary way to mark off-screen speech, would read
    // as a full track if the tags were not taken off first.
    expect(classifyByCueText(mixture(7, 50, '<i>NARRATOR: And so it ended.</i>'))?.identity).toBe('sdh')
    // The control: unstyled, the same cue is found either way, so the test
    // above is the one that is actually about the tags.
    expect(classifyByCueText(mixture(7, 50, 'NARRATOR: And so it ended.'))?.identity).toBe('sdh')
  })

  it('counts a parenthesised aside as well as a bracketed one', () => {
    expect(classifyByCueText(mixture(7, 50, '(speaking Russian)'))?.identity).toBe('sdh')
  })

  it('counts a SPEAKER: prefix, and does not count a cue that merely has a colon', () => {
    expect(classifyByCueText(mixture(7, 50, 'NARRATOR: And so it ended.'))?.identity).toBe('sdh')
    expect(classifyByCueText(mixture(7, 50, '- WOMAN #2: Over here!'))?.identity).toBe('sdh')
    // A colon in the middle of a sentence is what a colon is normally for,
    // and so is a clock. Neither is a speaker label.
    expect(classifyByCueText(mixture(20, 50, 'He said it plainly: we are leaving.'))?.identity).toBe('full')
    expect(classifyByCueText(mixture(20, 50, 'The train goes at 12:30 sharp.'))?.identity).toBe('full')
  })

  it('does not read a long all-capitals sentence as a speaker label', () => {
    expect(
      classifyByCueText(mixture(20, 50, 'BUT THERE IS ONE THING I HAVE NEVER TOLD YOU: I LIED.'))?.identity
    ).toBe('full')
  })
})

describe('text that is not a subtitle, which leaves the track undecided', () => {
  it('raises nothing and decides nothing on an empty file', () => {
    expect(() => classifyByCueText('')).not.toThrow()
    expect(classifyByCueText('')).toBeUndefined()
    expect(classifyByCueText('   \n\n  ')).toBeUndefined()
  })

  it('raises nothing and decides nothing on text that is not subtitles', () => {
    const notSubtitles = [
      'This is a letter to my mother.',
      '\u0000\u0001\u0002\ufffd\ufffd\ufffd binary rubbish',
      '<html><body>404 Not Found</body></html>',
      '1\n00:00:01 --> oops\n',
      '{"error":"no such track"}'
    ]
    for (const text of notSubtitles) {
      expect(() => classifyByCueText(text)).not.toThrow()
      expect(classifyByCueText(text)).toBeUndefined()
    }
  })

  it('raises nothing when handed something that is not even a string', () => {
    // The caller is a repair, in TypeScript, but the text comes off a file
    // read and a `JSON.parse` away from here. An undefined arriving where a
    // string was promised must leave the track alone, not stop the repair.
    const notAString = undefined as unknown as string
    expect(() => classifyByCueText(notAString)).not.toThrow()
    expect(classifyByCueText(notAString)).toBeUndefined()
  })
})

describe('duplicate, the only classification that removes a track', () => {
  const words = fullTrackCues()

  it('calls the second of two identical same-language tracks a duplicate', () => {
    expect(
      identitiesOf([readOf(words, { index: 2, language: 'eng' }), readOf(words, { index: 3, language: 'eng' })])
    ).toEqual(['full', 'duplicate'])
  })

  it('says it read the words before dropping anything', () => {
    const file: SubtitleTrackCues[] = [
      readOf(words, { index: 2, language: 'eng' }),
      readOf(words, { index: 3, language: 'eng' })
    ]
    expect(classifySubtitleIdentities(file)[1]).toEqual({
      identity: 'duplicate',
      identityConfidence: 'read'
    })
  })

  it('does not call two tracks in different languages duplicates', () => {
    expect(
      identitiesOf([readOf(words, { index: 2, language: 'eng' }), readOf(words, { index: 3, language: 'spa' })])
    ).toEqual(['full', 'full'])
  })

  it('drops a third copy too, and keeps the first', () => {
    const file = [2, 3, 4].map((index) => readOf(words, { index, language: 'eng' }))
    expect(identitiesOf(file)).toEqual(['full', 'duplicate', 'duplicate'])
  })

  it('does not call a re-synced copy of a track a duplicate of it', () => {
    // Same words, timings moved by two seconds. One of these two fits this
    // cut of the film and the other does not, and nothing here has asked
    // which — dropping the later one is as likely as not to drop the fixed
    // one.
    const resynced: SubtitleTrackCues = {
      stream: track({ index: 3, language: 'eng', cueCount: words.length }),
      text: srt(words, 2_000)
    }
    expect(identitiesOf([readOf(words, { index: 2, language: 'eng' }), resynced])).toEqual(['full', 'full'])
  })

  it('does not call a track with one different word a duplicate', () => {
    const altered = [...words.slice(0, -1), 'You are a brave one.']
    expect(
      identitiesOf([readOf(words, { index: 2, language: 'eng' }), readOf(altered, { index: 3, language: 'eng' })])
    ).toEqual(['full', 'full'])
  })

  it('does not call two tracks that both failed to parse duplicates of each other', () => {
    // Two unreadable tracks both come out as no cues at all, and no cues
    // equals no cues. If an empty parse had a signature, the second track of
    // every file whose subtitles ffmpeg mangled would be dropped.
    const first = track({ index: 2, language: 'eng' })
    const second = track({ index: 3, language: 'eng' })
    expect(
      identitiesOf([
        { stream: first, text: 'not a subtitle at all' },
        { stream: second, text: 'also not a subtitle at all' }
      ])
    ).toEqual([undefined, undefined])
  })

  it('does not call a damaged track a duplicate of the clean one it parsed down to', () => {
    // The second track carries a block with no timecode, which the parser
    // drops and reports rather than raising over. What is left is cue for cue
    // identical to the first track, and it is still not the same track: the
    // part that would not parse is exactly the part nothing here can compare.
    const damaged: SubtitleTrackCues = {
      stream: track({ index: 3, language: 'eng', cueCount: words.length }),
      text: `${srt(words)}\n99\nnot a timecode, and not a cue\n`
    }
    expect(identitiesOf([readOf(words, { index: 2, language: 'eng' }), damaged])).toEqual(['full', 'full'])
  })

  it('ignores a wrapping difference, which is not a difference in the words', () => {
    const wrapped = words.map((line) => line.replace(' ', '\n'))
    expect(
      identitiesOf([readOf(words, { index: 2, language: 'eng' }), readOf(wrapped, { index: 3, language: 'eng' })])
    ).toEqual(['full', 'duplicate'])
  })

  it('treats the same language under two tags as one language', () => {
    // `fra` and `fre` are ISO 639-2/T and 639-2/B for French. Lowercasing the
    // tag and comparing it would make them two languages and silently miss
    // the duplicate, which is why the comparison goes through the codebase's
    // own normaliser rather than a second answer spelled out here.
    expect(
      identitiesOf([readOf(words, { index: 2, language: 'fra' }), readOf(words, { index: 3, language: 'fre' })])
    ).toEqual(['full', 'duplicate'])
  })

  it('treats two untagged tracks as sharing a language', () => {
    expect(
      identitiesOf([readOf(words, { index: 2, language: undefined }), readOf(words, { index: 3, language: 'und' })])
    ).toEqual(['full', 'duplicate'])
  })
})

describe('a track whose container never said how many cues it holds', () => {
  it('is measured on the cues it parsed, not answered full for want of a count', () => {
    // A Matroska track written without statistics tags, which the design
    // names as common. Before the parsed count stood in, this track skipped
    // both size tests and came out `full` at `read` — the module's most
    // confident verdict, on a forced track of forty cues. What that costs is
    // the release's own payoff: the track gets named `French` instead of
    // `French (Forced)`, and the default-subtitle rule, which does not start
    // off, can then move somebody's default onto it.
    const signs = track({ index: 2, language: 'fre', cueCount: undefined })
    const full = track({ index: 3, language: 'eng', cueCount: 3_000 })
    expect(
      classifySubtitleIdentities([
        { stream: signs, text: mixture(0, 40) },
        { stream: full, text: mixture(0, 3_000) }
      ])[0]
    ).toEqual({ identity: 'forced', identityConfidence: 'read' })
  })

  it('says read rather than counted, because the words are where the number came from', () => {
    const counted = track({ index: 2, cueCount: 120 })
    const full = track({ index: 3, cueCount: 3_000 })
    // The control: the same track with a frame count is placed by the
    // container alone and says so.
    expect(
      classifySubtitleIdentities([
        { stream: counted, text: mixture(0, 120) },
        { stream: full, text: mixture(0, 3_000) }
      ])[0]
    ).toEqual({ identity: 'forced', identityConfidence: 'counted' })
  })

  it('says read when it was the yardstick that had to be parsed', () => {
    // This track's own count came from its container, but the bar it came in
    // under was raised by a sibling's parsed cues. The answer leaned on the
    // words either way and must not claim the container placed it.
    const short = track({ index: 2, cueCount: 100 })
    const unlabelled = track({ index: 3, cueCount: undefined })
    expect(
      classifySubtitleIdentities([
        { stream: short, text: mixture(0, 100) },
        { stream: unlabelled, text: mixture(0, 3_000) }
      ])[0]
    ).toEqual({ identity: 'forced', identityConfidence: 'read' })
  })

  it('gives a file with no frame counts at all a yardstick of its own', () => {
    // Every track Matroska-without-statistics. With no parsed counts in the
    // yardstick there is no yardstick, every track is measured against the
    // bare floor of 150, and a 400-cue forced track beside a 4,000-cue full
    // one is called full.
    const signs = track({ index: 2, cueCount: undefined })
    const full = track({ index: 3, cueCount: undefined })
    expect(
      identitiesOf([
        { stream: signs, text: mixture(0, 400) },
        { stream: full, text: mixture(0, 4_000) }
      ])
    ).toEqual(['forced', 'full'])
  })
})

describe('what a count we read ourselves is not allowed to do', () => {
  it('never drops a track on a cue count it worked out by parsing', () => {
    // Three cues out of an extraction that may simply have failed — ffmpeg
    // gave up early, the decode produced garbage, the track was truncated.
    // The container claiming three frames is a statement about the track;
    // three cues recovered is a statement about our read of it, and only the
    // first is allowed to throw a track away.
    const mystery = track({ index: 2, cueCount: undefined })
    expect(identitiesOf([{ stream: mystery, text: mixture(0, 3) }])).toEqual([undefined])
  })

  it('does not call it full either, which is the other wrong answer', () => {
    // Undecided means undecided. Falling through to the words would assert
    // `full` about a track we have just said we cannot measure, and `full`
    // outranks a title under the rules.
    const mystery = track({ index: 2, cueCount: undefined })
    expect(classifySubtitleIdentities([{ stream: mystery, text: mixture(0, 3) }])[0]).toBeUndefined()
  })

  it('still drops a track the container itself called tiny', () => {
    // The control. A frame count of three is the file's own statement and
    // keeps its old power; nothing here has been softened.
    const junk = track({ index: 2, cueCount: 3 })
    expect(classifySubtitleIdentities([{ stream: junk, text: mixture(0, 3) }])[0]).toEqual({
      identity: 'junk',
      identityConfidence: 'counted'
    })
  })

  it('treats a frame count of zero as no count at all, and reads the track instead', () => {
    // `Number('')` is 0, which would arrive as a confident claim of an empty
    // track. With real cues behind it the track is placed on those; with
    // three cues it stays undecided rather than being dropped on either
    // number.
    const lying = track({ index: 2, cueCount: 0 })
    const full = track({ index: 3, cueCount: 3_000 })
    expect(
      identitiesOf([
        { stream: lying, text: mixture(0, 40) },
        { stream: full, text: mixture(0, 3_000) }
      ])
    ).toEqual(['forced', 'full'])
    expect(identitiesOf([{ stream: track({ cueCount: 0 }), text: mixture(0, 3) }])).toEqual([undefined])
  })

  it('keeps a track too short to place out of the duplicate comparison', () => {
    // It was not measured, so it is not evidence about anything else either.
    const first = track({ index: 2, cueCount: undefined })
    const second = track({ index: 3, cueCount: undefined })
    const tiny = srt(['Hello there.', 'General Kenobi.'])
    expect(
      identitiesOf([
        { stream: first, text: tiny },
        { stream: second, text: tiny }
      ])
    ).toEqual([undefined, undefined])
  })
})

describe('a read that did not come back whole, which may not drop anything', () => {
  it('does not drop a real track whose extraction collapsed to a couple of cues', () => {
    // The measured failure. Two genuine tracks of two thousand cues, both of
    // whose extractions came back with the same two cues — identical, so the
    // second was removed. The earlier guard missed it because it asked where
    // the *count* came from, and the count came from the container, which is
    // exactly what a damaged track still has. The question is how small the
    // read was.
    const rubble = srt(['Hello there.', 'General Kenobi.'])
    expect(
      identitiesOf([
        { stream: track({ index: 2, language: 'eng', cueCount: 2_000 }), text: rubble },
        { stream: track({ index: 3, language: 'eng', cueCount: 2_100 }), text: rubble }
      ])
    ).toEqual([undefined, undefined])
  })

  it('does not drop two tracks that died at the same point a fifth of the way in', () => {
    // The case the five-cue test cannot see, and the likelier one: two copies
    // of a track extracted by the same ffmpeg fail at the same place and come
    // back with the same four hundred good cues. Nothing about four hundred
    // cues looks broken on its own; it looks broken beside a container that
    // promised two thousand.
    const truncated = srt(mixtureCues(0, 400))
    expect(
      identitiesOf([
        { stream: track({ index: 2, language: 'eng', cueCount: 2_000 }), text: truncated },
        { stream: track({ index: 3, language: 'eng', cueCount: 2_100 }), text: truncated }
      ])
    ).toEqual([undefined, undefined])
  })

  it('still finds the duplicate when both reads came back whole', () => {
    // The control, and the reason the guard is a share and not a refusal to
    // compare anything. A complete read of a complete track is still signed.
    const whole = mixtureCues(0, 1_800)
    expect(
      identitiesOf([readOf(whole, { index: 2, language: 'eng' }), readOf(whole, { index: 3, language: 'eng' })])
    ).toEqual(['full', 'duplicate'])
  })

  it('tolerates a container that counts more frames than the track has cues', () => {
    // An MP4 text track interleaves empty samples with the real ones, so
    // `nb_frames` can come in at about twice the cues on a perfectly good
    // file. The share has to sit clear of that or the format this app writes
    // most often would never have a duplicate found in it.
    const whole = mixtureCues(0, 1_000)
    expect(
      identitiesOf([
        { stream: track({ index: 2, language: 'eng', cueCount: 2_000 }), text: srt(whole) },
        { stream: track({ index: 3, language: 'eng', cueCount: 2_000 }), text: srt(whole) }
      ])
    ).toEqual(['full', 'duplicate'])
  })

  it('refuses a two-cue read even where a quarter of the promised cues is two', () => {
    // The share cannot carry this on its own. A container promising eight
    // cues and a read returning two clears a quarter easily, and two cues are
    // still not a track: two eight-cue forced tracks whose extractions both
    // came back with the same pair would have the second dropped. The
    // five-cue floor is what stops it, and it is why there are two tests in
    // `readLooksComplete` rather than the one that looks sufficient.
    const rubble = srt(['Allez-y.', 'Vite!'])
    expect(
      identitiesOf([
        { stream: track({ index: 2, language: 'fre', cueCount: 8 }), text: rubble },
        { stream: track({ index: 3, language: 'fre', cueCount: 8 }), text: rubble }
      ])
    ).toEqual(['forced', 'forced'])
  })

  it('counts exactly a quarter of the promised cues as a whole read', () => {
    // The boundary is inclusive: the share is the floor of what counts as
    // having read the track, not a bar to clear. Pinned because `>` and `>=`
    // are indistinguishable everywhere else in this file.
    const quarter = mixtureCues(0, 500)
    expect(
      identitiesOf([
        { stream: track({ index: 2, language: 'eng', cueCount: 2_000 }), text: srt(quarter) },
        { stream: track({ index: 3, language: 'eng', cueCount: 2_000 }), text: srt(quarter) }
      ])
    ).toEqual(['full', 'duplicate'])
  })

  it('does not name a track sdh or full off a read that lost most of it', () => {
    // Not a dropped track, but the same evidence question: a bracketed share
    // taken over a fifth of a track is not a measurement of that track, and
    // `full` outranks a title under the rules. Undecided is the honest answer.
    const fragment = srt(mixtureCues(200, 400))
    expect(identitiesOf([{ stream: track({ index: 2, cueCount: 2_000 }), text: fragment }])).toEqual([undefined])
  })
})

describe('a read that stopped early, where the container promised no count', () => {
  /*
   * The hole the share test cannot reach, and the only one left on the path
   * that drops a track. A Matroska file written without statistics tags
   * reports no `nb_frames`, so there is no promise to measure the read
   * against — and a truncated read of a long track then looks exactly like a
   * complete read of a short one. The film's own length is what tells them
   * apart, and the caller has it.
   */

  /** 400 cues two seconds apart: the first thirteen minutes of a film. */
  const openingAct = srt(mixtureCues(0, 400))

  /** Two copies of one track, neither of which the container counted. */
  const bothStoppedEarly = (): SubtitleTrackCues[] => [
    { stream: track({ index: 2, language: 'eng', cueCount: undefined }), text: openingAct },
    { stream: track({ index: 3, language: 'eng', cueCount: undefined }), text: openingAct }
  ]

  const identitiesIn = (tracks: readonly SubtitleTrackCues[], durationSeconds?: number): (string | undefined)[] =>
    classifySubtitleIdentities(tracks, { durationSeconds }).map((verdict) => verdict?.identity)

  it('does not drop the second of two reads that both stopped in the first act', () => {
    // Two copies of one track extracted by the same ffmpeg fail in the same
    // place and come back with the same cues, which is a duplicate by every
    // other test here. Thirteen minutes into a two-hour film is not a track.
    expect(identitiesIn(bothStoppedEarly(), 7_200)).toEqual([undefined, undefined])
  })

  it('is the duration and nothing else that saves it', () => {
    // The control, and the hole as it stands without one: a probe that could
    // not time the film leaves this exactly where it was, which is the
    // honest limit rather than a reason to refuse every read.
    expect(identitiesIn(bothStoppedEarly())).toEqual(['full', 'duplicate'])
  })

  it('signs a read that runs to the end of a short film', () => {
    // The same cues against a twenty-five minute film are the whole track,
    // and an episode's two identical subtitle tracks are a real duplicate.
    expect(identitiesIn(bothStoppedEarly(), 1_500)).toEqual(['full', 'duplicate'])
  })

  it('counts a read reaching exactly half way as having reached the end', () => {
    // Inclusive, like the share test's boundary: the furthest cue ends at
    // 799.5 seconds, which is half of 1,599. Pinned because `>` and `>=` are
    // indistinguishable everywhere else.
    expect(identitiesIn(bothStoppedEarly(), 1_599)).toEqual(['full', 'duplicate'])
  })

  it('measures how far a read got by its furthest cue, not by its last one', () => {
    // Cues arrive sorted by where they start, so the last of them is the
    // latest to begin and not the latest to end. A sign held on screen for
    // the rest of the film is one cue reaching the end of it, and a read
    // that produced one plainly got that far.
    const held = formatSrt([
      { startMs: 0, endMs: 1_500, text: 'One.' },
      { startMs: 2_000, endMs: 1_600_000, text: 'EASTERN FRONT, 1943' },
      ...mixtureCues(0, 198).map((text, i) => ({ startMs: 4_000 + i * 2_000, endMs: 5_500 + i * 2_000, text }))
    ])
    const measured = classifySubtitleIdentities([{ stream: track({ cueCount: undefined }), text: held }], {
      durationSeconds: 3_000
    })
    expect(measured.map((verdict) => verdict?.identity)).toEqual(['full'])
  })

  it('leaves a track the container did count to the share test', () => {
    // A track whose cues all fall in the first act and whose container says
    // that is all of them is an ordinary short track, and the clock is not
    // asked about it. Reading it still names it.
    const counted = [{ stream: track({ index: 2, cueCount: 400 }), text: openingAct }]
    expect(identitiesIn(counted, 7_200)).toEqual(['full'])
  })
})

describe('the order of the ladder, where a track satisfies more than one test', () => {
  const signs = mixtureCues(0, 80)

  it('calls a duplicate of a forced track a duplicate, not forced', () => {
    expect(
      identitiesOf([
        readOf(signs, { index: 2, language: 'fra' }),
        readOf(signs, { index: 3, language: 'fra' }),
        readOf(mixtureCues(0, 3_000), { index: 4, language: 'eng' })
      ])
    ).toEqual(['forced', 'duplicate', 'full'])
  })

  it('calls a junk track junk however its words read, and never compares them', () => {
    // Three cues is three cues, and the container said three. The junk track's
    // text is the real track's text exactly, so if a junk track were ever
    // signed the real track behind it would be dropped as its duplicate.
    const shared = mixtureCues(14, 200)
    const junk = { stream: track({ index: 2, language: 'eng', cueCount: 3 }), text: srt(shared) }
    expect(identitiesOf([junk, readOf(shared, { index: 3, language: 'eng' })])).toEqual(['junk', 'sdh'])
  })

  it('lets the text decide full against sdh where the count had given up', () => {
    expect(
      identitiesOf([
        readOf(mixtureCues(0, 200), { index: 2, language: 'eng' }),
        readOf(mixtureCues(28, 200), { index: 3, language: 'eng' })
      ])
    ).toEqual(['full', 'sdh'])
  })

  it('leaves a track with no text on whatever its count said', () => {
    // An image track and a Matroska track with no frame count both land here,
    // and both have to come out exactly as they did before this release.
    const pgs = track({ index: 2, codec: 'hdmv_pgs_subtitle', isImageBased: true, cueCount: 2_400 })
    const unknown = track({ index: 3, cueCount: undefined })
    const signs = track({ index: 4, cueCount: 90 })
    expect(identitiesOf([{ stream: pgs }, { stream: unknown }, { stream: signs }])).toEqual([
      undefined,
      undefined,
      'forced'
    ])
  })

  it('classifies an empty file, and a lone track, without complaint', () => {
    expect(classifySubtitleIdentities([])).toEqual([])
    expect(identitiesOf([readOf(fullTrackCues())])).toEqual(['full'])
  })
})
