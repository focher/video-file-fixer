/**
 * The rule that writes what a subtitle track is into the file.
 *
 * Everything else in this release measures and reports. This is the first
 * thing that writes, so the half of it worth pinning hardest is what it
 * refuses to write: an undecided track gets no name rather than a plausible
 * one, a forced answer with nothing to have been measured against gets
 * neither a name nor a flag, and a count on its own never costs anybody a
 * track. A missing name costs a line in a menu. A wrong one travels into
 * Plex and is read back as truth by the next scan.
 *
 * The last describe here is about a neighbouring rule rather than this one.
 * `track-forced-subtitle` writes the same forced disposition from the same
 * classification, and it ships switched *on* — so a guard that lived only in
 * this rule would withhold the name while the rule next door hid the track
 * anyway.
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { facetsFor } from '@shared/plex/facets.js'
import { looksForced, looksSdh } from '@shared/plex/tracks.js'
import type { AnalysisResult, AppSettings, MediaStream, SubtitleStream } from '@shared/types.js'
import { flags, mainAudio, mkv, subtitle, video } from './fixtures.js'

/** Staying in Matroska keeps a container change out of every assertion. */
const OFF: AppSettings = { ...DEFAULT_SETTINGS, targetContainer: 'mkv' }
const ON: AppSettings = { ...OFF, enabledModules: ['check.subtitle-track-names'] }

function analyse(subtitles: MediaStream[], settings: AppSettings = ON): AnalysisResult {
  return analyzeFile(
    mkv([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' }), ...subtitles]),
    settings
  )
}

/** The change this rule made to a track, which is the one carrying a name. */
const nameOf = (result: AnalysisResult, index: number): string | undefined =>
  result.plan.trackChanges.find((change) => change.streamIndex === index && change.setTitle !== undefined)?.setTitle

/** Every change touching a track, so a flag written by any rule is seen. */
const changesTo = (result: AnalysisResult, index: number) =>
  result.plan.trackChanges.filter((change) => change.streamIndex === index)

const isDropped = (result: AnalysisResult, index: number): boolean =>
  changesTo(result, index).some((change) => change.drop === true)

/**
 * The forced flag as *this* rule asked for it.
 *
 * Asked of the change carrying the name, because `track-forced-subtitle` is
 * not `startsOff` and writes the same flag from the same classification: a
 * predicate that scanned every change touching the track would stay green
 * with this rule's own instruction deleted.
 */
const nameChangeFlaggedForced = (result: AnalysisResult, index: number): boolean =>
  changesTo(result, index).find((change) => change.setTitle !== undefined)?.setForced === true

/** The flag as the plan carries it, whichever rule put it there. */
const wasFlaggedForced = (result: AnalysisResult, index: number): boolean =>
  changesTo(result, index).some((change) => change.setForced === true)

const wasFlaggedHearingImpaired = (result: AnalysisResult, index: number): boolean =>
  changesTo(result, index).some((change) => change.setHearingImpaired === true)

const raised = (result: AnalysisResult): boolean =>
  result.findings.some((finding) => finding.code === 'subtitle-tracks-unnamed')

/* ------------------------------------------------------------------ *
 * Switched off
 * ------------------------------------------------------------------ */

describe('it ships switched off', () => {
  it('raises nothing and writes nothing until somebody asks for it', () => {
    const result = analyse(
      [subtitle({ index: 2, cueCount: 2_000, identity: 'sdh', identityConfidence: 'read' })],
      OFF
    )

    expect(raised(result)).toBe(false)
    expect(nameOf(result, 2)).toBeUndefined()
    expect(wasFlaggedHearingImpaired(result, 2)).toBe(false)
    // Nor does it ask for a film to be read: the read is this rule's doing.
    expect(result.plan.readSubtitleText).toEqual([])
  })

  it('does the same work the moment it is switched on', () => {
    const result = analyse([subtitle({ index: 2, cueCount: 2_000, identity: 'sdh', identityConfidence: 'read' })])
    expect(raised(result)).toBe(true)
    expect(nameOf(result, 2)).toBe('English (SDH)')
  })
})

/* ------------------------------------------------------------------ *
 * The names it writes
 * ------------------------------------------------------------------ */

describe('the names it writes', () => {
  it('names a forced track and flags it, from cue counts alone', () => {
    const result = analyse([
      subtitle({ index: 2, cueCount: 120, identity: 'forced', identityConfidence: 'counted' }),
      subtitle({ index: 3, cueCount: 3_000 })
    ])

    expect(nameOf(result, 2)).toBe('English (Forced)')
    expect(wasFlaggedForced(result, 2)).toBe(true)
  })

  it('asks for the forced flag once, where the rule next door has asked already', () => {
    // Both rules read the same classification and `track-forced-subtitle`
    // ships switched on, so this is the ordinary case rather than a corner.
    // The mux merges two changes on one stream; every line that counts them
    // does not, and the plan announced two flag fixes for one flag.
    // "Prefer forced subtitles" off, so the default-subtitle rule has no
    // view about this track and the forced flag is the only one in play.
    const result = analyse(
      [
        subtitle({ index: 2, cueCount: 120, identity: 'forced', identityConfidence: 'counted' }),
        subtitle({ index: 3, cueCount: 3_000 })
      ],
      { ...ON, preferForcedSubtitles: false }
    )

    expect(changesTo(result, 2).filter((change) => change.setForced === true)).toHaveLength(1)
    const labels = result.plan.actions.map((action) => action.label)
    expect(labels.some((label) => label.includes('1 track flag and 1 track name'))).toBe(true)
  })

  it('writes the forced flag itself where the rule next door is switched off', () => {
    const result = analyse(
      [
        subtitle({ index: 2, cueCount: 120, identity: 'forced', identityConfidence: 'counted' }),
        subtitle({ index: 3, cueCount: 3_000 })
      ],
      { ...ON, disabledModules: ['check.track-forced-subtitle'] }
    )

    expect(nameChangeFlaggedForced(result, 2)).toBe(true)
  })

  it('names a hearing-impaired track and flags it, once the words have been read', () => {
    const result = analyse([subtitle({ index: 2, cueCount: 2_000, identity: 'sdh', identityConfidence: 'read' })])

    expect(nameOf(result, 2)).toBe('English (SDH)')
    expect(wasFlaggedHearingImpaired(result, 2)).toBe(true)
  })

  it('names a full track plainly, and writes no flag with it', () => {
    const result = analyse([subtitle({ index: 2, cueCount: 2_000, identity: 'full', identityConfidence: 'read' })])

    expect(nameOf(result, 2)).toBe('English')
    expect(wasFlaggedForced(result, 2)).toBe(false)
    expect(wasFlaggedHearingImpaired(result, 2)).toBe(false)
  })

  it('does not promise a name to a track that already carries it', () => {
    /*
     * The track reads `English (SDH)` and lacks the hearing-impaired flag,
     * so the only instruction is the flag — and the finding said "To be
     * named: English (SDH)." about a name nobody was going to write. The
     * row a user reads has to say what the repair will do.
     */
    const result = analyse([
      subtitle({ index: 2, cueCount: 2_000, title: 'English (SDH)', identity: 'sdh', identityConfidence: 'read' })
    ])
    const finding = result.findings.find((f) => f.code === 'subtitle-tracks-unnamed')

    expect(wasFlaggedHearingImpaired(result, 2), 'the flag is still written').toBe(true)
    expect(nameOf(result, 2), 'and the name is not').toBeUndefined()
    expect(finding?.detail).not.toContain('To be named')
    expect(finding?.detail).toContain('only the flag')
    expect(finding?.title).toContain('the flag that matches')
  })

  it('names the track in its own language, not the film’s', () => {
    const result = analyse([
      subtitle({ index: 2, language: 'fra', cueCount: 2_000, identity: 'sdh', identityConfidence: 'read' })
    ])
    expect(nameOf(result, 2)).toBe('French (SDH)')
  })

  it('names an untagged track in the language the language rules are about to write', () => {
    // Not a guess of this rule's own: the same repair is writing `eng` onto
    // the track, and a name that disagreed with the tag beside it would be
    // the worse of the two answers.
    const result = analyse([
      subtitle({ index: 2, language: 'und', cueCount: 2_000, identity: 'full', identityConfidence: 'read' })
    ])
    expect(nameOf(result, 2)).toBe('English')
  })

  it('leaves a track nobody will have said the language of unnamed', () => {
    const result = analyse(
      [subtitle({ index: 2, language: 'und', cueCount: 2_000, identity: 'full', identityConfidence: 'read' })],
      { ...ON, disabledModules: ['check.track-language-missing'] }
    )
    expect(nameOf(result, 2)).toBeUndefined()
  })

  it('leaves a tag this app does not recognise unnamed', () => {
    // `languageName` shouts an unknown code back at you, so this would be
    // `QAA (SDH)`. One such tag is worse than ugly: `cc` would be written as
    // the name `CC`, which this app's own `looksSdh` reads back as
    // hearing-impaired.
    const result = analyse([
      subtitle({ index: 2, language: 'qaa', cueCount: 2_000, identity: 'sdh', identityConfidence: 'read' })
    ])
    expect(nameOf(result, 2)).toBeUndefined()
  })

  it('says nothing where the file’s own flag disagrees with the measurement', () => {
    // The precedence this release settled on: a disposition is somebody's
    // deliberate act, a classification is a measurement against thresholds
    // taken off two files, and where they disagree neither is written.
    const result = analyse([
      subtitle({
        index: 2,
        cueCount: 2_000,
        disposition: flags({ hearingImpaired: true }),
        identity: 'full',
        identityConfidence: 'read'
      })
    ])
    expect(nameOf(result, 2)).toBeUndefined()
  })

  it('writes no change where the track already carries the name and the flag', () => {
    const result = analyse([
      subtitle({
        index: 2,
        cueCount: 2_000,
        title: 'English (SDH)',
        disposition: flags({ hearingImpaired: true }),
        identity: 'sdh',
        identityConfidence: 'read'
      })
    ])
    expect(changesTo(result, 2)).toEqual([])
  })
})

/* ------------------------------------------------------------------ *
 * The round trip
 * ------------------------------------------------------------------ */

describe('the app can read back what it writes', () => {
  /** The track as it will be once the repair has written the name. */
  const asWritten = (name: string | undefined): SubtitleStream => subtitle({ index: 9, title: name })
  /** Read back on its own, which is how the next scan meets it: title only. */
  const readBack = (name: string | undefined): boolean => {
    const stream = asWritten(name)
    return looksForced(stream, [stream])
  }

  it('reads its own forced and SDH names back correctly', () => {
    const forced = analyse([
      subtitle({ index: 2, cueCount: 120, identity: 'forced', identityConfidence: 'counted' }),
      subtitle({ index: 3, cueCount: 3_000 })
    ])
    const sdh = analyse([subtitle({ index: 2, cueCount: 2_000, identity: 'sdh', identityConfidence: 'read' })])
    const full = analyse([subtitle({ index: 2, cueCount: 2_000, identity: 'full', identityConfidence: 'read' })])

    expect(readBack(nameOf(forced, 2))).toBe(true)
    expect(looksSdh(asWritten(nameOf(forced, 2)))).toBe(false)

    expect(looksSdh(asWritten(nameOf(sdh, 2)))).toBe(true)
    expect(readBack(nameOf(sdh, 2))).toBe(false)

    // And the plain name says neither, which is the whole of what it claims.
    // Asserted present first: both predicates answer no to a track with no
    // name at all, so without this the half that matters passes vacuously.
    const plain = nameOf(full, 2)
    expect(plain).toBe('English')
    expect(readBack(plain)).toBe(false)
    expect(looksSdh(asWritten(plain))).toBe(false)
  })
})

/* ------------------------------------------------------------------ *
 * What it leaves out, and what it refuses to leave out
 * ------------------------------------------------------------------ */

describe('the tracks it leaves out', () => {
  it('drops a junk track, and says so once', () => {
    const result = analyse([
      subtitle({ index: 2, cueCount: 3, identity: 'junk', identityConfidence: 'counted' }),
      subtitle({ index: 3, cueCount: 2_000, identity: 'full', identityConfidence: 'read' })
    ])

    expect(isDropped(result, 2)).toBe(true)
    // The drop is signalled to the checks after this one as well as written
    // as a change, and the repair that acts on that signal must not then
    // announce the same drop again under the container's name.
    expect(changesTo(result, 2).filter((change) => change.drop === true)).toHaveLength(1)
  })

  it('hides the track it is dropping from the checks that come after it', () => {
    // `track-order` reasons about the first subtitle track in the file. A
    // junk French track ahead of the real English one would otherwise be
    // reported as the wrong first track and moved, both about a track that
    // will not be in the output.
    const result = analyse([
      subtitle({ index: 2, language: 'fra', cueCount: 3, identity: 'junk', identityConfidence: 'counted' }),
      subtitle({ index: 3, language: 'eng', cueCount: 2_000, identity: 'full', identityConfidence: 'read' })
    ])

    expect(result.findings.some((f) => f.code === 'subtitle-order-first-wrong')).toBe(false)
    expect(result.plan.firstTracks?.subtitleStreamIndex).toBeUndefined()
  })

  it('keeps a junk track the file itself has flagged', () => {
    // A forced track of five cues is what a forced track looks like, and the
    // flag is the file's own statement. A measurement does not overrule it.
    const result = analyse([
      subtitle({
        index: 2,
        cueCount: 3,
        disposition: flags({ forced: true }),
        identity: 'junk',
        identityConfidence: 'counted'
      })
    ])
    expect(isDropped(result, 2)).toBe(false)
  })

  it('keeps a junk track that is all the subtitles the file has', () => {
    /*
     * The case the flag test above cannot catch, because the flag is the
     * one signal this release exists because the library does not carry.
     * A film with one or two foreign-language signs has a legitimate
     * three-cue track, unflagged and untitled, and dropping it takes
     * somebody's subtitles out of a file this app then reports as fixed.
     */
    const result = analyse([subtitle({ index: 2, cueCount: 3, identity: 'junk', identityConfidence: 'counted' })])
    expect(isDropped(result, 2)).toBe(false)
    // Not named either: `junk` is not a kind of subtitle track to announce.
    expect(nameOf(result, 2)).toBeUndefined()
  })

  it('keeps a junk track whose only sibling is no bigger than it is', () => {
    // Two three-cue tracks are not a real track and a stray one; they are
    // two short tracks, and nothing here can say which to keep.
    const result = analyse([
      subtitle({ index: 2, cueCount: 3, identity: 'junk', identityConfidence: 'counted' }),
      subtitle({ index: 3, cueCount: 5, language: 'fra', identity: 'junk', identityConfidence: 'counted' })
    ])
    expect(isDropped(result, 2)).toBe(false)
    expect(isDropped(result, 3)).toBe(false)
  })

  it('drops a duplicate even where nothing in the file is larger than it', () => {
    // The sibling test is for `junk` alone. A duplicate is only ever reached
    // by matching another track cue for cue, so the two are the same size by
    // construction and the copy it duplicates stays in the file.
    const result = analyse([
      subtitle({ index: 2, cueCount: 2_000, identity: 'full', identityConfidence: 'read' }),
      subtitle({ index: 3, cueCount: 2_000, identity: 'duplicate', identityConfidence: 'read' })
    ])
    expect(isDropped(result, 3)).toBe(true)
  })

  it('drops a duplicate the words confirmed', () => {
    const result = analyse([
      subtitle({ index: 2, cueCount: 2_000, identity: 'full', identityConfidence: 'read' }),
      subtitle({ index: 3, cueCount: 2_000, identity: 'duplicate', identityConfidence: 'read' })
    ])
    expect(isDropped(result, 3)).toBe(true)
  })

  it('does not drop a duplicate a count alone arrived at', () => {
    // Unreachable from the classifier by construction, and guarded here
    // anyway: a count may never cost somebody a track.
    const result = analyse([
      subtitle({ index: 2, cueCount: 2_000, identity: 'full', identityConfidence: 'read' }),
      subtitle({ index: 3, cueCount: 2_000, identity: 'duplicate', identityConfidence: 'counted' })
    ])
    expect(isDropped(result, 3)).toBe(false)
    expect(nameOf(result, 3)).toBeUndefined()
  })
})

/* ------------------------------------------------------------------ *
 * Undecided
 * ------------------------------------------------------------------ */

describe('a track it cannot place', () => {
  it('gives it no name at all, and asks for its words instead', () => {
    const result = analyse([subtitle({ index: 2, cueCount: 2_000 })])

    expect(nameOf(result, 2)).toBeUndefined()
    expect(isDropped(result, 2)).toBe(false)
    expect(result.plan.readSubtitleText).toEqual([2])
  })

  it('does not ask for the words of a picture subtitle, which has none', () => {
    const result = analyse([
      subtitle({ index: 2, codec: 'hdmv_pgs_subtitle', isImageBased: true, cueCount: 2_000 })
    ])
    expect(result.plan.readSubtitleText).toEqual([])
  })

  it('promises nothing it cannot deliver on this repair', () => {
    // The read happens on a pass the film is already making, so a name
    // settled from the words lands on the *next* repair. The finding says
    // so, and asks for no repair of its own.
    const result = analyse([subtitle({ index: 2, cueCount: 2_000 })])
    const finding = result.findings.find((f) => f.code === 'subtitle-tracks-unnamed')

    expect(finding?.remedy).toBe('none')
    expect(finding?.detail).toContain('next repair')
  })
})

/* ------------------------------------------------------------------ *
 * The lone-track trap
 * ------------------------------------------------------------------ */

describe('a forced answer with nothing to have been measured against', () => {
  /** The only subtitle track of a short episode: 140 cues, and no sibling. */
  const loneShortTrack = (): MediaStream[] => [
    subtitle({ index: 2, cueCount: 140, identity: 'forced', identityConfidence: 'counted' })
  ]

  it('writes neither the name nor the flag', () => {
    // 140 cues is under the floor, so the classifier says forced — but the
    // floor answers on one number. This may as easily be the only full
    // subtitle track of a twenty-minute episode, and flagging that forced
    // makes Plex hide it: the viewer loses their subtitles.
    const result = analyse(loneShortTrack())

    expect(nameOf(result, 2)).toBeUndefined()
    expect(wasFlaggedForced(result, 2)).toBe(false)
  })

  it('writes both once there is a larger track in the file to have measured it against', () => {
    const result = analyse([...loneShortTrack(), subtitle({ index: 3, cueCount: 3_000 })])

    expect(nameOf(result, 2)).toBe('English (Forced)')
    expect(wasFlaggedForced(result, 2)).toBe(true)
  })

  it('still honours a forced flag the file carries itself', () => {
    const result = analyse([
      subtitle({
        index: 2,
        cueCount: 140,
        disposition: flags({ forced: true }),
        identity: 'forced',
        identityConfidence: 'counted'
      })
    ])
    expect(nameOf(result, 2)).toBe('English (Forced)')
  })
})

describe('the forced-flag rule next door, which ships switched on', () => {
  it('does not flag a lone short track forced on the strength of a classification', () => {
    const result = analyse(
      [subtitle({ index: 2, cueCount: 140, identity: 'forced', identityConfidence: 'counted' })],
      OFF
    )

    expect(wasFlaggedForced(result, 2)).toBe(false)
    expect(result.findings.some((f) => f.code === 'forced-subtitle-not-flagged')).toBe(false)
  })

  it('flags it where a larger track in the same file decided the answer', () => {
    const result = analyse(
      [
        subtitle({ index: 2, cueCount: 140, identity: 'forced', identityConfidence: 'counted' }),
        subtitle({ index: 3, cueCount: 3_000 })
      ],
      OFF
    )

    expect(wasFlaggedForced(result, 2)).toBe(true)
  })

  it('still takes a title at its word, with no sibling and no classification', () => {
    const result = analyse([subtitle({ index: 2, title: 'English (Forced)', cueCount: 140 })], OFF)

    expect(wasFlaggedForced(result, 2)).toBe(true)
    const finding = result.findings.find((f) => f.code === 'forced-subtitle-not-flagged')
    expect(finding?.detail).toContain('title')
  })

  it('does not tell the user a title said so when no title did', () => {
    // `Title "" indicates a forced track` is what this used to print on a
    // library whose files carry no track titles at all.
    const result = analyse(
      [
        subtitle({ index: 2, cueCount: 140, identity: 'forced', identityConfidence: 'counted' }),
        subtitle({ index: 3, cueCount: 3_000 })
      ],
      OFF
    )

    const change = changesTo(result, 2).find((c) => c.setForced === true)
    expect(change?.reason).not.toContain('Title ""')
    expect(change?.reason).toContain('shorter')
    const finding = result.findings.find((f) => f.code === 'forced-subtitle-not-flagged')
    expect(finding?.detail).not.toContain('Title ""')
    expect(finding?.detail).not.toContain('in their titles')
    expect(finding?.detail).toContain('far shorter')
  })

  it('names the track it was measured against as the largest, not as the full one', () => {
    /*
     * The yardstick is `largestSubtitleCueCount`, which may be an SDH
     * track, an image track or one nothing has placed. Calling it "the full
     * subtitle track beside it" tells the user the app knows something it
     * has not worked out — and in this file the largest track is the SDH
     * one, so the old wording was plainly false.
     */
    const result = analyse(
      [
        subtitle({ index: 2, cueCount: 140, identity: 'forced', identityConfidence: 'counted' }),
        subtitle({ index: 3, cueCount: 3_000, identity: 'sdh', identityConfidence: 'read' })
      ],
      OFF
    )

    const change = changesTo(result, 2).find((c) => c.setForced === true)
    expect(change?.reason).toContain('largest subtitle track in the same file')
    expect(change?.reason).not.toContain('full subtitle track')
    const finding = result.findings.find((f) => f.code === 'forced-subtitle-not-flagged')
    expect(finding?.detail).toContain('largest subtitle track in the same file')
    expect(finding?.detail).not.toContain('full subtitle track in')
  })

  it('says the same in the name the other rule writes', () => {
    const result = analyse([
      subtitle({ index: 2, cueCount: 140, identity: 'forced', identityConfidence: 'counted' }),
      subtitle({ index: 3, cueCount: 3_000, identity: 'sdh', identityConfidence: 'read' })
    ])

    const change = changesTo(result, 2).find((c) => c.setTitle !== undefined)
    expect(change?.reason).toContain('largest subtitle track in the same file')
    expect(change?.reason).not.toContain('full subtitle track')
  })
})

/* ------------------------------------------------------------------ *
 * What the rest of the app makes of its changes
 * ------------------------------------------------------------------ */

describe('the plan says what is being written', () => {
  it('lists a name as work, where a plan carrying only a name used to list none', () => {
    const result = analyse([subtitle({ index: 2, cueCount: 2_000, identity: 'full', identityConfidence: 'read' })])
    const labels = result.plan.actions.map((action) => action.label)

    expect(labels.some((label) => label.includes('1 track name'))).toBe(true)
    expect(result.plan.strategy).toBe('remux')
  })

  it('counts a hearing-impaired flag among the flags it is writing', () => {
    const result = analyse([subtitle({ index: 2, cueCount: 2_000, identity: 'sdh', identityConfidence: 'read' })])
    const labels = result.plan.actions.map((action) => action.label)

    expect(labels.some((label) => label.includes('1 track flag'))).toBe(true)
  })

  it('puts the file in the chips a person would look for it under', () => {
    const result = analyse([subtitle({ index: 2, cueCount: 2_000, identity: 'sdh', identityConfidence: 'read' })])
    const facets = facetsFor(result)

    expect(facets.has('subtitle-names')).toBe(true)
    expect(facets.has('subtitle-flags')).toBe(true)
  })
})
