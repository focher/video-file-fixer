import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import {
  defaultAudioStream,
  isWorthOffering,
  looksForced,
  looksSdh,
  resolvePrimaryLanguage
} from '@shared/plex/tracks.js'
import { resolveTracks } from '@shared/plex/modules/track-resolution.js'
import type { SubtitleStream } from '@shared/types.js'
import { audio, flags, mainAudio, mkv, subtitle, video } from './fixtures.js'

const settings = DEFAULT_SETTINGS

describe('resolvePrimaryLanguage', () => {
  it("uses the video track's own language tag when it has one", () => {
    const file = mkv([video({ language: 'jpn' }), audio({ index: 1, language: 'eng' })])
    expect(resolvePrimaryLanguage(file, settings)).toEqual({ language: 'jpn', source: 'video-stream-tag' })
  })

  it('falls back to the preferred language when an audio track carries it', () => {
    const file = mkv([video(), audio({ index: 1, language: 'jpn' }), audio({ index: 2, language: 'eng' })])
    expect(resolvePrimaryLanguage(file, settings)).toEqual({ language: 'eng', source: 'preferred-setting' })
  })

  it('uses a clear majority of audio tracks when the preferred language is absent', () => {
    const file = mkv([
      video(),
      audio({ index: 1, language: 'jpn' }),
      audio({ index: 2, language: 'jpn' }),
      audio({ index: 3, language: 'spa' })
    ])
    expect(resolvePrimaryLanguage(file, settings)).toEqual({ language: 'jpn', source: 'majority-audio' })
  })

  it('ignores commentary tracks when working out the majority', () => {
    const file = mkv([
      video(),
      audio({ index: 1, language: 'jpn' }),
      audio({ index: 2, language: 'spa', disposition: flags({ commentary: true }) }),
      audio({ index: 3, language: 'spa', title: 'Director Commentary' })
    ])
    expect(resolvePrimaryLanguage(file, settings).language).toBe('jpn')
  })
})

describe('resolveTracks — default audio', () => {
  it("moves the default flag to the track matching the video's language", () => {
    const file = mkv([
      video({ language: 'jpn' }),
      mainAudio({ index: 1, language: 'eng' }),
      audio({ index: 2, language: 'jpn' })
    ])
    const primary = resolvePrimaryLanguage(file, settings)
    const resolution = resolveTracks(file, settings, primary)

    expect(resolution.defaultAudioIndex).toBe(2)
    expect(resolution.defaultAudioLanguage).toBe('jpn')
    expect(resolution.findings.map((f) => f.code)).toContain('default-audio-language-mismatch')
    expect(resolution.changes).toContainEqual(
      expect.objectContaining({ streamIndex: 2, kind: 'audio', setDefault: true })
    )
    expect(resolution.changes).toContainEqual(
      expect.objectContaining({ streamIndex: 1, kind: 'audio', setDefault: false })
    )
  })

  it('clears every stray default when several are set', () => {
    const file = mkv([
      video({ language: 'eng' }),
      mainAudio({ index: 1, language: 'eng' }),
      mainAudio({ index: 2, language: 'spa' })
    ])
    const resolution = resolveTracks(file, settings, resolvePrimaryLanguage(file, settings))

    expect(resolution.findings.map((f) => f.code)).toContain('default-audio-multiple')
    expect(resolution.changes).toContainEqual(
      expect.objectContaining({ streamIndex: 2, setDefault: false })
    )
    expect(resolution.defaultAudioIndex).toBe(1)
  })

  it('never picks a commentary track as the default', () => {
    const file = mkv([
      video({ language: 'eng' }),
      mainAudio({ index: 1, language: 'eng', title: 'Commentary with the Director' }),
      audio({ index: 2, language: 'eng', channels: 6, channelLayout: '5.1' })
    ])
    const resolution = resolveTracks(file, settings, resolvePrimaryLanguage(file, settings))
    expect(resolution.defaultAudioIndex).toBe(2)
  })

  it('prefers the surround track when several qualify equally', () => {
    const file = mkv([
      video({ language: 'eng' }),
      audio({ index: 1, language: 'eng', channels: 2 }),
      audio({ index: 2, language: 'eng', channels: 6, channelLayout: '5.1' })
    ])
    const resolution = resolveTracks(file, settings, resolvePrimaryLanguage(file, settings))
    expect(resolution.defaultAudioIndex).toBe(2)
  })

  it('keeps an existing default that already qualifies', () => {
    const file = mkv([
      video({ language: 'eng' }),
      mainAudio({ index: 1, language: 'eng', channels: 2 }),
      audio({ index: 2, language: 'eng', channels: 6, channelLayout: '5.1' })
    ])
    const resolution = resolveTracks(file, settings, resolvePrimaryLanguage(file, settings))
    expect(resolution.defaultAudioIndex).toBe(1)
    expect(resolution.changes.filter((c) => c.setDefault != null)).toHaveLength(0)
  })

  it('falls back to another language and says so when the primary one is absent', () => {
    const file = mkv([video({ language: 'jpn' }), audio({ index: 1, language: 'eng' })])
    const resolution = resolveTracks(file, settings, resolvePrimaryLanguage(file, settings))
    expect(resolution.defaultAudioLanguage).toBe('eng')
    expect(resolution.findings.map((f) => f.code)).toContain('preferred-audio-language-absent')
  })
})

describe('resolveTracks — languages', () => {
  it('tags untagged tracks', () => {
    const file = mkv([video(), audio({ index: 1, language: 'und', rawLanguage: undefined })])
    const resolution = resolveTracks(file, settings, resolvePrimaryLanguage(file, settings))

    expect(resolution.findings.map((f) => f.code)).toContain('language-missing')
    expect(resolution.changes).toContainEqual(expect.objectContaining({ streamIndex: 1, setLanguage: 'eng' }))
  })

  it('rewrites non-canonical tags to the ISO 639-2/B form', () => {
    const file = mkv([video(), audio({ index: 1, language: 'fre', rawLanguage: 'fra' })])
    const resolution = resolveTracks(file, settings, resolvePrimaryLanguage(file, settings))

    expect(resolution.findings.map((f) => f.code)).toContain('language-nonstandard')
    expect(resolution.changes).toContainEqual(expect.objectContaining({ streamIndex: 1, setLanguage: 'fre' }))
  })
})

describe('resolveTracks — subtitles', () => {
  it('clears the default flag on image subtitles, which would force a burn-in', () => {
    const file = mkv([
      video({ language: 'eng' }),
      audio({ index: 1, language: 'eng' }),
      subtitle({ index: 2, codec: 'hdmv_pgs_subtitle', isImageBased: true, disposition: flags({ default: true }) })
    ])
    const resolution = resolveTracks(file, settings, resolvePrimaryLanguage(file, settings))

    expect(resolution.findings.map((f) => f.code)).toContain('subtitle-image-default')
    expect(resolution.changes).toContainEqual(
      expect.objectContaining({ streamIndex: 2, kind: 'subtitle', setDefault: false })
    )
    expect(resolution.defaultSubtitleIndex).toBeUndefined()
  })

  it('defaults a full subtitle track when the audio is in another language', () => {
    const file = mkv([
      video({ language: 'jpn' }),
      audio({ index: 1, language: 'jpn' }),
      subtitle({ index: 2, language: 'eng' })
    ])
    const resolution = resolveTracks(file, settings, resolvePrimaryLanguage(file, settings))
    expect(resolution.defaultSubtitleIndex).toBe(2)
  })

  it('prefers a forced track when the audio already matches', () => {
    const file = mkv([
      video({ language: 'eng' }),
      audio({ index: 1, language: 'eng' }),
      subtitle({ index: 2, language: 'eng', title: 'Full' }),
      subtitle({ index: 3, language: 'eng', title: 'Forced (Signs)', disposition: flags({ forced: true }) })
    ])
    const resolution = resolveTracks(file, settings, resolvePrimaryLanguage(file, settings))
    expect(resolution.defaultSubtitleIndex).toBe(3)
  })

  it('does not make a junk track the default when a real one is there to pick', () => {
    // Five cues or fewer, so the classifier says it holds nothing worth
    // reading. It is neither forced nor SDH, which is exactly how it would
    // otherwise pass for the ordinary full track and be chosen.
    const file = mkv([
      video({ language: 'jpn' }),
      audio({ index: 1, language: 'jpn' }),
      subtitle({ index: 2, language: 'eng', identity: 'junk', identityConfidence: 'counted' }),
      subtitle({ index: 3, language: 'eng' })
    ])
    const resolution = resolveTracks(file, settings, resolvePrimaryLanguage(file, settings))
    expect(resolution.defaultSubtitleIndex).toBe(3)
  })

  it('still defaults an unclassified track, which is every track until something classifies one', () => {
    const file = mkv([
      video({ language: 'jpn' }),
      audio({ index: 1, language: 'jpn' }),
      subtitle({ index: 2, language: 'eng', cueCount: 4 }),
      subtitle({ index: 3, language: 'eng' })
    ])
    const resolution = resolveTracks(file, settings, resolvePrimaryLanguage(file, settings))
    // A small cue count is not a classification; nothing has placed this
    // track, so it keeps the position it had.
    expect(resolution.defaultSubtitleIndex).toBe(2)
  })

  it('keeps a flagged forced track as the default even when the count calls it junk', () => {
    /*
     * The forced branch has no last resort behind it, so a track dropped
     * from it is not replaced — it is simply not chosen, and the change
     * loop then writes `setDefault: false` onto the flag the file had. A
     * five-cue signs track is a real signs track; the classifier calls it
     * junk because it tests size before it tests forced, and the file's own
     * flag is what settles the argument.
     */
    const file = mkv([
      video({ language: 'eng' }),
      audio({ index: 1, language: 'eng' }),
      subtitle({
        index: 2,
        language: 'eng',
        cueCount: 5,
        identity: 'junk',
        identityConfidence: 'counted',
        disposition: flags({ forced: true, default: true })
      }),
      subtitle({ index: 3, language: 'eng' })
    ])
    const resolution = resolveTracks(file, settings, resolvePrimaryLanguage(file, settings))

    expect(resolution.defaultSubtitleIndex).toBe(2)
    // And nothing clears the flag the file came with.
    expect(resolution.changes).not.toContainEqual(
      expect.objectContaining({ streamIndex: 2, setDefault: false })
    )
  })

  it('falls back to a junk track rather than leaving a foreign film with no subtitles at all', () => {
    // The deliberate limit of the exclusion. When every track in the
    // viewer's language is junk there is no good answer, and this is the
    // answer the app gave before the classifier existed — a wrongly
    // classified track must not be the reason somebody gets nothing.
    const file = mkv([
      video({ language: 'jpn' }),
      audio({ index: 1, language: 'jpn' }),
      subtitle({ index: 2, language: 'eng', identity: 'junk', identityConfidence: 'counted' })
    ])
    const resolution = resolveTracks(file, settings, resolvePrimaryLanguage(file, settings))
    expect(resolution.defaultSubtitleIndex).toBe(2)
  })

  it('does not make the only English track the default over English dialogue', () => {
    /*
     * The whole reason the floor-only guard exists, asked of the rules
     * rather than of the predicate.
     *
     * `preferForcedSubtitles` and a preferred subtitle language of English
     * are both defaults, so on an English film this branch runs over every
     * file in the library. A 140-cue English track with nothing larger
     * beside it is `forced` by the floor alone; acting on that writes a
     * default flag — a fixed-width header edit, so fast and cheap across a
     * bulk run — and the viewer gets full English subtitles over English
     * dialogue. Nothing on screen says why.
     */
    const file = mkv([
      video({ language: 'eng' }),
      audio({ index: 1, language: 'eng' }),
      subtitle({ index: 2, language: 'eng', cueCount: 140, identity: 'forced', identityConfidence: 'counted' })
    ])
    const resolution = resolveTracks(file, settings, resolvePrimaryLanguage(file, settings))

    expect(settings.preferForcedSubtitles, 'the branch under test ships on').toBe(true)
    expect(resolution.defaultSubtitleIndex).toBeUndefined()
    expect(resolution.changes).not.toContainEqual(expect.objectContaining({ streamIndex: 2, setDefault: true }))
    // And the flag the other rule would write is withheld for the same reason.
    expect(resolution.changes).not.toContainEqual(expect.objectContaining({ streamIndex: 2, setForced: true }))
  })

  it('still brings up a forced track that a larger one in the file measured it against', () => {
    // The other half: with a full track beside it the share answers, and
    // the signs track is the one that belongs on screen.
    const file = mkv([
      video({ language: 'eng' }),
      audio({ index: 1, language: 'eng' }),
      subtitle({ index: 2, language: 'eng', cueCount: 140, identity: 'forced', identityConfidence: 'counted' }),
      subtitle({ index: 3, language: 'eng', cueCount: 3_000 })
    ])
    const resolution = resolveTracks(file, settings, resolvePrimaryLanguage(file, settings))
    expect(resolution.defaultSubtitleIndex).toBe(2)
  })

  it('sets the forced flag on a track whose title says it is forced', () => {
    const file = mkv([
      video({ language: 'eng' }),
      audio({ index: 1, language: 'eng' }),
      subtitle({ index: 2, language: 'eng', title: 'English (Forced)' })
    ])
    const resolution = resolveTracks(file, settings, resolvePrimaryLanguage(file, settings))

    expect(resolution.findings.map((f) => f.code)).toContain('forced-subtitle-not-flagged')
    expect(resolution.changes).toContainEqual(expect.objectContaining({ streamIndex: 2, setForced: true }))
  })
})

describe('defaultAudioStream', () => {
  it('picks the flagged track', () => {
    const file = mkv([video(), audio({ index: 1, codec: 'ac3' }), mainAudio({ index: 2, codec: 'truehd' })])
    expect(defaultAudioStream(file)?.index).toBe(2)
  })

  it('falls back to the first track, and to nothing with no audio', () => {
    expect(defaultAudioStream(mkv([video(), audio({ index: 1 }), audio({ index: 2 })]))?.index).toBe(1)
    expect(defaultAudioStream(mkv([video()]))).toBeUndefined()
  })
})

/*
 * The two predicates the three subtitle rules are built on, and the order in
 * which they ask their three questions: the flag, then the classification,
 * then the title. Two of those precedences are separate rules and are pinned
 * separately on purpose, because they point opposite ways — a flag beats the
 * classification and the classification beats a title — and a change that
 * collapsed them into one would otherwise still pass. The rest is the
 * fall-through: a classification the scan declined to make must leave the
 * flag and the title answering as they always did, because the files that do
 * carry a title are the only files these rules have ever worked on.
 *
 * `looksForced` takes the file's subtitle tracks as well, because a `forced`
 * classification counts only where the track was measured against a larger
 * one. A lone short track is the floor answering on its own, and the tests
 * below pin both halves of that.
 */
describe('looksForced and looksSdh — the flag, then the classification, then the title', () => {
  /** One track, with no siblings to be measured against. */
  const alone = (stream: SubtitleStream): readonly SubtitleStream[] => [stream]

  it('calls a track classified forced forced, with no flag and no title to go on', () => {
    const stream = subtitle({ index: 2, cueCount: 120, identity: 'forced', identityConfidence: 'counted' })
    const full = subtitle({ index: 3, cueCount: 3_000 })
    expect(stream.disposition.forced).toBe(false)
    expect(stream.title).toBeUndefined()
    expect(looksForced(stream, [stream, full])).toBe(true)
  })

  it('refuses a forced classification the floor reached on its own', () => {
    /*
     * The trap this guard exists for. With the preferred subtitle language
     * matching the audio, `track-default-subtitle` makes the first forced
     * track the default one — so a 140-cue English track that is the file's
     * only English subtitle track would be brought up over English dialogue,
     * on a header edit cheap enough to run across a whole library.
     */
    const only = subtitle({ index: 2, cueCount: 140, identity: 'forced', identityConfidence: 'counted' })
    expect(looksForced(only, alone(only))).toBe(false)
  })

  it('refuses it in the band where the floor and the share disagree', () => {
    // 15% of 600 is 90, so a 120-cue track clears the share and is caught by
    // the floor. The classification says forced; nothing may act on it.
    const short = subtitle({ index: 2, cueCount: 120, identity: 'forced', identityConfidence: 'counted' })
    const full = subtitle({ index: 3, cueCount: 600 })
    expect(looksForced(short, [short, full])).toBe(false)
  })

  it('still reads a floor-only forced track from its own title', () => {
    // The classification gets out of the way rather than answering no: a
    // title saying forced was written by somebody, and it is the evidence
    // this rule has always acted on.
    const only = subtitle({ index: 2, cueCount: 140, identity: 'forced', identityConfidence: 'counted', title: 'Forced' })
    expect(looksForced(only, alone(only))).toBe(true)
  })

  it('calls a track classified sdh SDH, with no flag and no title to go on', () => {
    const stream = subtitle({ identity: 'sdh', identityConfidence: 'read' })
    expect(stream.disposition.hearingImpaired).toBe(false)
    expect(stream.title).toBeUndefined()
    expect(looksSdh(stream)).toBe(true)
  })

  it('lets a classification of full beat a title saying SDH, rather than the title beating the classification', () => {
    // The judgement, stated the way round it is made: the classification was
    // reached from the cues in the track, and the title was written by
    // whichever tool last touched the file.
    const stream = subtitle({ identity: 'full', identityConfidence: 'read', title: 'English SDH' })
    expect(looksSdh(stream)).toBe(false)
  })

  it('lets a classification answer no as well as yes, so a junk track is not forced for its name', () => {
    const junk = subtitle({ identity: 'junk', identityConfidence: 'counted', title: 'Forced', cueCount: 3 })
    const full = subtitle({ index: 3, cueCount: 2_000 })
    expect(looksForced(junk, [junk, full])).toBe(false)
  })

  it("lets the file's own hearing-impaired flag beat a classification of full, not the other way round", () => {
    // The other half of the judgement, and it points the opposite way to the
    // title: a set flag is the file saying what its track is, deliberately,
    // and a classification measured against thresholds taken off a couple of
    // files does not get to overrule somebody who has spoken. It gets to
    // answer where nobody did.
    const stream = subtitle({
      identity: 'full',
      identityConfidence: 'read',
      disposition: flags({ hearingImpaired: true })
    })
    expect(looksSdh(stream)).toBe(true)
  })

  it("lets the file's own forced flag beat a classification of full, not the other way round", () => {
    const stream = subtitle({
      identity: 'full',
      identityConfidence: 'read',
      disposition: flags({ forced: true })
    })
    expect(looksForced(stream, alone(stream))).toBe(true)
  })

  it('still answers an unclassified track from its title, exactly as before', () => {
    const signs = subtitle({ title: 'Signs & Songs' })
    const plain = subtitle({ title: 'English' })
    expect(looksForced(signs, alone(signs))).toBe(true)
    expect(looksSdh(subtitle({ title: 'English (SDH)' }))).toBe(true)
    expect(looksForced(plain, alone(plain))).toBe(false)
    expect(looksSdh(plain)).toBe(false)
  })

  it("still answers an unclassified track from the file's flags, exactly as before", () => {
    const flagged = subtitle({ disposition: flags({ forced: true }) })
    expect(looksForced(flagged, alone(flagged))).toBe(true)
    expect(looksSdh(subtitle({ disposition: flags({ hearingImpaired: true }) }))).toBe(true)
  })

  it('says no to a track with no classification, no flag and no title, rather than guessing', () => {
    const bare = subtitle()
    expect(looksForced(bare, alone(bare))).toBe(false)
    expect(looksSdh(bare)).toBe(false)
  })
})

/*
 * The third predicate exists because the other two are read in pairs, and
 * "not forced and not SDH" is read as "an ordinary track fit to come up on
 * its own". A junk track answers no to both and would land in that bucket.
 */
describe('isWorthOffering', () => {
  it('turns down a track the classifier called junk', () => {
    expect(isWorthOffering(subtitle({ identity: 'junk', identityConfidence: 'counted' }))).toBe(false)
  })

  it('turns down a duplicate, since the other copy is the one to offer', () => {
    expect(isWorthOffering(subtitle({ identity: 'duplicate', identityConfidence: 'read' }))).toBe(false)
  })

  it('offers every classification that holds something worth reading', () => {
    for (const identity of ['forced', 'sdh', 'full'] as const) {
      expect(isWorthOffering(subtitle({ identity, identityConfidence: 'read' }))).toBe(true)
    }
  })

  it('offers an unclassified track, because we skip what we know is junk and not what we have not looked at', () => {
    expect(isWorthOffering(subtitle())).toBe(true)
    expect(isWorthOffering(subtitle({ cueCount: 3 }))).toBe(true)
  })

  it('offers a track the file flagged forced, however few cues the count found', () => {
    // The precedence this release is built on, in the place it is easiest
    // to get wrong. A signs track of five cues is classified `junk` by the
    // count, because `JUNK_AT_MOST` is tested before forced — but a short
    // forced track is what a forced track is, and the file has said so.
    const stream = subtitle({
      identity: 'junk',
      identityConfidence: 'counted',
      cueCount: 5,
      disposition: flags({ forced: true })
    })
    expect(isWorthOffering(stream)).toBe(true)
  })

  it('offers a track the file flagged hearing-impaired, on the same rule', () => {
    const stream = subtitle({
      identity: 'junk',
      identityConfidence: 'counted',
      cueCount: 5,
      disposition: flags({ hearingImpaired: true })
    })
    expect(isWorthOffering(stream)).toBe(true)
  })

  it('turns down the same five-cue track when the file flagged nothing', () => {
    // The other half of the pair above: it is the flag doing the work, not
    // the cue count, and with no flag the classification still stands.
    const stream = subtitle({ identity: 'junk', identityConfidence: 'counted', cueCount: 5 })
    expect(isWorthOffering(stream)).toBe(false)
  })

  it('does not let the default flag argue for keeping itself', () => {
    // `default` is the loudest thing a file says about a subtitle track and
    // it is still not consulted, because the callers are the rules that
    // decide which track should be default.
    const stream = subtitle({
      identity: 'junk',
      identityConfidence: 'counted',
      disposition: flags({ default: true })
    })
    expect(isWorthOffering(stream)).toBe(false)
  })
})
