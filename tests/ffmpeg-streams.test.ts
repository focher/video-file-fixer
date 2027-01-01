/**
 * Turning ffmpeg's idea of a stream back into a track somebody can find.
 *
 * Built from a real failure. A 26-stream file came back with
 *
 *     [aost#0:2/copy @ 000001e3...] Error submitting a packet to the muxer
 *
 * and working out which track that was meant replaying the `-map` order by
 * hand — `aost#0:2` is the third *audio* stream out, which was the ninth
 * `-map`, which was input stream 2. Nothing on any screen in the app numbers
 * anything that way, so the message named a track nobody could look up.
 *
 * The numbering is checked against two real runs of the same file: in the
 * full repair the offending track was `aost#0:2`, and copied on its own it
 * became `aost#0:0`.
 */

import { describe, expect, it } from 'vitest'
import {
  adviseOnMuxerRefusal,
  blamedTrack,
  describeOutput,
  describeTrack,
  nameStreamsIn,
  type OutputStream
} from '@shared/plex/ffmpeg-streams.js'
import { buildRepairCommand } from '@shared/plex/command.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { audio, coverArt, flags, mainAudio, mkv, mp4, subtitle, video } from './fixtures.js'

/** The failure, as ffmpeg wrote it. */
const REFUSAL =
  '[aost#0:2/copy @ 000001e31a512d00] Error submitting a packet to the muxer: ' +
  'Invalid data found when processing input\n' +
  '[out#0/mp4 @ 000001e320228240] Error muxing a packet'

const outputs: OutputStream[] = [
  { specifier: 'v', ordinal: 0, source: video({ index: 0, codec: 'hevc', language: 'eng' }) },
  { specifier: 'a', ordinal: 0, source: mainAudio({ index: 14, codec: 'aac', language: 'eng' }) },
  { specifier: 'a', ordinal: 1, source: audio({ index: 1, codec: 'aac', language: 'rus' }) },
  {
    specifier: 'a',
    ordinal: 2,
    source: audio({ index: 2, codec: 'eac3', language: 'rus', channels: 6, channelLayout: '5.1(side)' })
  },
  { specifier: 's', ordinal: 0, source: subtitle({ index: 22, codec: 'mov_text', language: 'eng' }) }
]

describe('naming the track ffmpeg refused', () => {
  it('turns the per-type ordinal into the track’s own number', () => {
    const named = nameStreamsIn(REFUSAL, outputs)
    expect(named).toContain('audio track #2')
    expect(named).toContain('eac3')
    expect(named).toContain('Russian')
    expect(named).toContain('5.1(side)')
    // And the reference it replaced is gone, so there is one numbering on
    // screen rather than two that disagree.
    expect(named).not.toContain('aost#0:2')
  })

  it('keeps everything else ffmpeg said', () => {
    const named = nameStreamsIn(REFUSAL, outputs)
    expect(named).toContain('Error submitting a packet to the muxer')
    expect(named).toContain('Invalid data found when processing input')
  })

  /*
   * `aost#0:2` is the third audio stream, not the third stream and not track
   * 2. Reading it as either is how the wrong track gets blamed.
   */
  it('counts within the type, not across all the streams', () => {
    expect(nameStreamsIn('[aost#0:0/copy @ 0x1]', outputs)).toContain('audio track #14')
    expect(nameStreamsIn('[vost#0:0/copy @ 0x1]', outputs)).toContain('video track #0')
    expect(nameStreamsIn('[sost#0:0/copy @ 0x1]', outputs)).toContain('subtitle track #22')
  })

  it('leaves a reference it cannot place exactly as ffmpeg wrote it', () => {
    // Inventing a track for a reference that does not line up would be worse
    // than saying nothing.
    expect(nameStreamsIn('[aost#0:9/copy @ 0x1] boom', outputs)).toBe('[aost#0:9/copy @ 0x1] boom')
  })

  it('names the one track blamed, however often it is mentioned', () => {
    const twice = `${REFUSAL}\n[aost#0:2/copy @ 000001e31a512d00] again`
    // The third audio output, which is input stream 2 — the eac3 track.
    expect(blamedTrack(twice, outputs)).toBe(outputs[3].source)
  })

  it('blames nothing when two different tracks are named', () => {
    expect(blamedTrack('[aost#0:1/copy @ 0x1] a\n[aost#0:2/copy @ 0x2] b', outputs)).toBeUndefined()
  })
})

describe('what to do about a track the muxer will not take', () => {
  const file = mp4([
    video({ index: 0, codec: 'hevc', language: 'eng' }),
    mainAudio({ index: 14, codec: 'aac', language: 'eng' }),
    audio({ index: 1, codec: 'aac', language: 'rus' }),
    audio({ index: 2, codec: 'eac3', language: 'rus', channels: 6, channelLayout: '5.1(side)' })
  ])

  it('says which track, and that the rest of the file is not at fault', () => {
    const advice = adviseOnMuxerRefusal(REFUSAL, outputs, file)
    expect(advice).toContain('audio track #2')
    expect(advice).toContain('nothing about the rest of the file is wrong')
  })

  it('offers removing it when there is another track of its kind', () => {
    expect(adviseOnMuxerRefusal(REFUSAL, outputs, file)).toContain('remove that track')
  })

  it('does not offer removing the only track of its kind', () => {
    const alone = mp4([video({ index: 0, language: 'eng' }), audio({ index: 2, codec: 'eac3', language: 'rus' })])
    const only: OutputStream[] = [
      { specifier: 'a', ordinal: 2, source: audio({ index: 2, codec: 'eac3', language: 'rus' }) }
    ]
    const advice = adviseOnMuxerRefusal(REFUSAL, only, alone)
    expect(advice).toContain('only track of its kind')
    expect(advice).toContain('Force transcode')
  })

  /* Every other failure gets the message it always got. */
  it('says nothing about a failure that is not the muxer refusing a packet', () => {
    expect(adviseOnMuxerRefusal('[out#0/mp4] No space left on device', outputs, file)).toBeUndefined()
  })

  it('says nothing when the refusal names no track it can place', () => {
    expect(adviseOnMuxerRefusal('Error muxing a packet', outputs, file)).toBeUndefined()
  })

  /*
   * The shape that produced the wrong advice. `vost#0:4` is in no mapping
   * this app built, so nothing can be said about it — but skipping it left
   * the audio reference standing alone, and one reference standing alone is
   * precisely what this module reports as certainty. The user was told a
   * healthy track was what ffmpeg refused and advised to delete it.
   */
  it('says nothing when one of the streams named cannot be placed at all', () => {
    const message =
      '[vost#0:4/copy @ 0x1] Error submitting a packet to the muxer\n' +
      '[aost#0:2/copy @ 0x2] Error muxing a packet'
    expect(blamedTrack(message, outputs)).toBeUndefined()
    expect(adviseOnMuxerRefusal(message, outputs, file)).toBeUndefined()
  })
})

describe('the mapping the command builder hands back', () => {
  /*
   * The whole translation rests on these ordinals being the ones ffmpeg uses,
   * so they are checked against the command the same build produced rather
   * than asserted on their own.
   */
  it('matches the ordinals in the command’s own options', () => {
    const file = mp4([
      video({ index: 0, codec: 'hevc', codecTag: 'hvc1', language: 'eng' }),
      audio({ index: 1, codec: 'aac', language: 'ita' }),
      mainAudio({ index: 2, codec: 'aac', language: 'eng' }),
      subtitle({ index: 3, codec: 'mov_text', language: 'eng', disposition: flags({ default: true }) }),
      coverArt({ index: 4 })
    ])
    const built = buildRepairCommand({
      result: analyzeFile(file, DEFAULT_SETTINGS),
      settings: DEFAULT_SETTINGS,
      outputPath: '/out/x.mp4'
    })

    // The cover art is a video stream by the container's reckoning, so it
    // takes a video ordinal — which is exactly why `-disposition:v:1` in the
    // command refers to it.
    const art = built.outputs.find((one) => one.source.kind === 'video' && one.source.index === 4)
    expect(art?.specifier).toBe('v')
    expect(built.args).toContain(`-disposition:v:${art?.ordinal}`)

    // Every output stream appears once, and the ordinals of each type run
    // from zero with no gaps — which is what makes a lookup by ordinal safe.
    for (const specifier of ['v', 'a', 's'] as const) {
      const ordinals = built.outputs.filter((one) => one.specifier === specifier).map((one) => one.ordinal)
      expect([...ordinals].sort((a, b) => a - b)).toEqual(ordinals.map((_, index) => index))
    }
  })
})

/*
 * The picture a repair adds is an output stream like any other, and ffmpeg
 * names it in a refusal like any other. Until it had a place in the mapping
 * the command builder hands back, a reference to it resolved to nothing and
 * was quietly dropped — which left whatever else the stderr tail mentioned
 * standing alone as the one stream blamed. The user was then told a healthy
 * audio track was what the muxer refused, and advised to delete it.
 *
 * Built through `buildRepairCommand` rather than from a hand-written mapping,
 * because the thing under test is the seam: the ordinal the command gives the
 * poster has to be the ordinal the mapping reports for it.
 */
describe('a refusal that names the picture being added', () => {
  const settings = { ...DEFAULT_SETTINGS, allowHevc: true }

  const film = mp4([
    video({ index: 0, codec: 'hevc', language: 'eng' }),
    mainAudio({ index: 1, codec: 'aac', language: 'eng' }),
    audio({ index: 2, codec: 'aac', language: 'fre' })
  ])

  const built = (): ReturnType<typeof buildRepairCommand> =>
    buildRepairCommand({
      result: analyzeFile(film, settings),
      settings,
      outputPath: '/out/x.mp4',
      artwork: { path: '/tmp/p.jpg' }
    })

  /** The reference ffmpeg would write for the poster's own output stream. */
  const posterReference = (command: ReturnType<typeof buildRepairCommand>): string => {
    const entry = command.outputs.find((one) => one.source.kind === 'poster')
    expect(entry).toBeDefined()
    return `[vost#0:${entry!.ordinal}/copy @ 000001e31a512d00]`
  }

  it('hands the poster back at the ordinal the command itself uses for it', () => {
    const command = built()
    const entry = command.outputs.find((one) => one.source.kind === 'poster')
    // Asserted before the lookup below, which would otherwise read `args[0]`
    // and fail somewhere downstream of the thing that actually went wrong.
    expect(entry).toBeDefined()
    expect(entry?.specifier).toBe('v')
    // `-disposition:v:N attached_pic` is the poster, so N is its ordinal.
    expect(command.args[command.args.indexOf(`-disposition:v:${entry?.ordinal}`) + 1]).toBe('attached_pic')
  })

  it('hands the film back as the first video output, not the picture', () => {
    // Everything that asks for "the video stream" asks for the first one, and
    // a poster that answered would collect the options meant for the film.
    const first = built().outputs.find((one) => one.specifier === 'v')
    expect(first?.source.kind).toBe('video')
  })

  it('names it as the picture rather than as a track of the film', () => {
    const command = built()
    const named = nameStreamsIn(
      `${posterReference(command)} Error submitting a packet to the muxer`,
      command.outputs
    )
    expect(named).toContain('the picture this repair is adding')
    expect(named).not.toContain('vost#0:')
  })

  it('advises dropping the picture, not a track of the film', () => {
    const command = built()
    const advice = adviseOnMuxerRefusal(
      `${posterReference(command)} Error submitting a packet to the muxer: Invalid data found`,
      command.outputs,
      film
    )
    expect(advice).toContain('the picture this repair is adding')
    expect(advice).not.toContain('remove that track')
    expect(advice).not.toContain('track #')
    // And it says what a repair without artwork *carries*, which is read off
    // the command, rather than that such a repair succeeds — nothing has run
    // one, and on this run nothing will.
    expect(advice).toContain('does not carry that stream at all')
    expect(advice).not.toContain('goes through')
  })

  it('says nothing when the tail names the picture and a track as well', () => {
    const command = built()
    const message =
      `${posterReference(command)} Error submitting a packet to the muxer\n` +
      '[aost#0:0/copy @ 000001e320228240] Error muxing a packet'
    expect(adviseOnMuxerRefusal(message, command.outputs, film)).toBeUndefined()
  })

  /* The useful case has to survive the fix, or this traded one silence for another. */
  it('still names the track when the tail blames a track and nothing else', () => {
    const command = built()
    const first = command.outputs.find((one) => one.specifier === 'a' && one.ordinal === 0)
    expect(first?.source.kind).toBe('audio')
    const advice = adviseOnMuxerRefusal(
      '[aost#0:0/copy @ 000001e31a512d00] Error submitting a packet to the muxer',
      command.outputs,
      film
    )
    expect(advice).toContain(describeOutput(first!.source))
    expect(advice).toContain('remove that track')
  })
})

/*
 * The poster's twin, and the commoner of the two: a file whose only audio is
 * lossless gets an AAC track added beside it, and that track is mapped
 * without going through `keep()` in just the same way. It had no entry in the
 * mapping either, so `aost#0:0` — which on these files *is* the added track —
 * came back raw in the message. It cannot be given the source track's entry:
 * the source is mapped in its own right a few lines later, and two output
 * streams sharing one source is the shape that collapses to false certainty.
 */
describe('a refusal that names the AAC track being added', () => {
  const film = mkv([
    video({ index: 0, language: 'eng' }),
    audio({ index: 1, codec: 'truehd', channels: 8, channelLayout: '7.1', language: 'eng' })
  ])

  /*
   * MKV, matching the output path below. Into an MP4 the TrueHD track is
   * re-encoded in place of itself and no track is added at all, so there
   * would be no added track for these tests to find.
   */
  const settings = { ...DEFAULT_SETTINGS, targetContainer: 'mkv' as const }

  const built = (): ReturnType<typeof buildRepairCommand> => {
    const result = analyzeFile(film, settings)
    // Without a plan that actually adds the track there is nothing here to pin.
    expect(result.plan.addCompatibilityAudio?.sourceStreamIndex).toBe(1)
    return buildRepairCommand({ result, settings, outputPath: '/out/x.mkv' })
  }

  const added = (command: ReturnType<typeof buildRepairCommand>): OutputStream => {
    const entry = command.outputs.find((one) => one.source.kind === 'added-audio')
    expect(entry).toBeDefined()
    return entry!
  }

  it('hands the added track back at the ordinal the command encodes', () => {
    const command = built()
    const entry = added(command)
    expect(entry.specifier).toBe('a')
    // `-c:a:N aac` is the added track, so N is its ordinal.
    expect(command.args[command.args.indexOf(`-c:a:${entry.ordinal}`) + 1]).toBe('aac')
  })

  it('does not hand back the track it was encoded from in its place', () => {
    const command = built()
    const entry = added(command)
    const sources = command.outputs.filter((one) => one.specifier === 'a').map((one) => one.source)
    // The lossless track is in the output in its own right, at its own
    // ordinal, and it is a different answer from the one encoded from it.
    expect(sources.filter((one) => one.kind === 'audio' && one.index === 1)).toHaveLength(1)
    expect(new Set(sources).size).toBe(sources.length)
    expect(entry.source).not.toBe(film.streams[1])
  })

  it('names it rather than leaving the reference as ffmpeg wrote it', () => {
    const command = built()
    const named = nameStreamsIn(
      `[aost#0:${added(command).ordinal}/copy @ 0x1] Error submitting a packet to the muxer`,
      command.outputs
    )
    expect(named).toContain('the AAC track this repair is adding')
    // And it says where it came from, which is not the same as being it.
    expect(named).toContain('made from audio track #1')
    expect(named).not.toContain('aost#0:')
  })

  it('blames nothing when the tail names it and the track it came from', () => {
    const command = built()
    const source = command.outputs.find((one) => one.source.kind === 'audio')
    expect(source).toBeDefined()
    const message =
      `[aost#0:${added(command).ordinal}/copy @ 0x1] Error submitting a packet to the muxer\n` +
      `[aost#0:${source!.ordinal}/copy @ 0x2] Error muxing a packet`
    expect(blamedTrack(message, command.outputs)).toBeUndefined()
  })

  it('advises about the added track, not about a track of the film', () => {
    const command = built()
    const advice = adviseOnMuxerRefusal(
      `[aost#0:${added(command).ordinal}/copy @ 0x1] Error submitting a packet to the muxer`,
      command.outputs,
      film
    )
    expect(advice).toContain('the AAC track this repair is adding')
    expect(advice).toContain('Compatible audio')
    expect(advice).not.toContain('remove that track')
  })

  it('still names the lossless track when the tail blames that and nothing else', () => {
    const command = built()
    const source = command.outputs.find((one) => one.source.kind === 'audio')
    expect(source).toBeDefined()
    const advice = adviseOnMuxerRefusal(
      `[aost#0:${source!.ordinal}/copy @ 0x1] Error submitting a packet to the muxer`,
      command.outputs,
      film
    )
    expect(advice).toContain(describeOutput(source!.source))
    expect(advice).toContain('only track of its kind')
  })
})

describe('how a track is described', () => {
  it('uses the index the rest of the app shows', () => {
    const described = describeTrack(
      audio({ index: 2, codec: 'eac3', language: 'rus', channels: 6, channelLayout: '5.1(side)' })
    )
    expect(described).toBe('audio track #2 (eac3, Russian, 5.1(side))')
  })

  it('includes a track name where there is one', () => {
    expect(describeTrack(audio({ index: 3, codec: 'ac3', language: 'eng', title: 'Commentary' }))).toContain(
      '“Commentary”'
    )
  })
})

/*
 * The Dolby Vision case, from a real Windows run at 0.8.14.
 *
 * A 58 GB profile-7 remux. `dovi_tool` rewrote the picture as 8.1 over
 * twenty-two minutes, the remux that followed died in 133 ms, and the report
 * told its reader:
 *
 *     video track #0 (hevc, English, “BEN.THE.MEN”) is the one the muxer
 *     refused. Its data is what ffmpeg will not take … Open this file on the
 *     metadata screen and remove that track, and the repair goes through
 *     without it.
 *
 * Both halves were wrong, and wrong in the one direction this module's own
 * doc comment says it must never be. The data ffmpeg refused was written by
 * `dovi_tool` minutes earlier, not read from that track — and "remove that
 * track" is an offer to delete the only picture in a film, reached because
 * the embedded poster counted as a second video track.
 */
describe('a refusal that names a stream the repair replaced', () => {
  const settings = { ...DEFAULT_SETTINGS, allowHevc: true, targetContainer: 'mkv' as const }

  /** The shape of the file in the report: one picture, its poster, its audio. */
  const film = mkv([
    video({ index: 0, codec: 'hevc', language: 'eng', title: 'BEN.THE.MEN' }),
    mainAudio({ index: 1, codec: 'eac3', language: 'eng', channels: 6, channelLayout: '5.1(side)' }),
    coverArt({ index: 2 })
  ])

  const built = (): ReturnType<typeof buildRepairCommand> =>
    buildRepairCommand({
      result: analyzeFile(film, settings),
      settings,
      outputPath: '/out/Resident Evil (2026-09-16).mkv',
      convertedVideo: { streamIndex: 0, path: '/scratch/dovi.hevc', frameRate: 23.976023976023978 }
    })

  /** `[vost#0:0/copy @ …]`, the reference the real run carried. */
  const refusal =
    '[vost#0:0/copy @ 000002e63115e840] Error submitting a packet to the muxer: Invalid argument\n' +
    '[out#0/matroska @ 000002e633337a80] Error muxing a packet'

  it('marks the stream as one whose bytes came from elsewhere', () => {
    const entry = built().outputs.find((one) => one.specifier === 'v' && one.ordinal === 0)
    expect(entry?.replaced).toBe(true)
  })

  it('never offers to delete the track it stands in for', () => {
    const advice = adviseOnMuxerRefusal(refusal, built().outputs, film)
    expect(advice).toBeDefined()
    expect(advice).not.toContain('remove that track')
    expect(advice).not.toContain('metadata screen')
  })

  it('does not claim the track’s own data is what ffmpeg refused', () => {
    const advice = adviseOnMuxerRefusal(refusal, built().outputs, film)
    // The sentence the old advice led with, and the reason somebody would
    // believe their source was broken when it was not.
    expect(advice).not.toContain('Its data is what ffmpeg will not take')
    expect(advice).not.toContain('nothing about the rest of the file is wrong')
  })

  it('still names the track, and says where the bytes came from instead', () => {
    const advice = adviseOnMuxerRefusal(refusal, built().outputs, film)
    // Naming it was never the problem — it is the row the reader has.
    expect(advice).toContain('video track #0')
    expect(advice).toContain('BEN.THE.MEN')
    expect(advice).toContain('written earlier in the repair')
    expect(advice).toContain('Repairing the file again')
  })
})

/*
 * Cover art is a video stream to ffprobe and a picture to everybody else.
 *
 * Counting it as "another track of this kind" is what turned the only video
 * track in a film into one the app offered to delete. The container decides
 * whether artwork survives a repair; it was never a track to lose instead.
 */
describe('cover art does not make a lone track losable', () => {
  // The outputs are built by hand below rather than planned, so no settings:
  // the question is what the adviser makes of a file, not what a repair does.
  const withArt = mp4([
    video({ index: 0, codec: 'hevc', language: 'eng' }),
    mainAudio({ index: 1, codec: 'aac', language: 'eng' }),
    coverArt({ index: 2 })
  ])

  const outputsFor = (file: typeof withArt): OutputStream[] => [
    { specifier: 'v', ordinal: 0, source: file.streams[0] },
    { specifier: 'a', ordinal: 0, source: file.streams[1] }
  ]

  const refusal =
    '[vost#0:0/copy @ 000001e31a512d00] Error submitting a packet to the muxer: Invalid data found\n' +
    '[out#0/mp4 @ 000001e320228240] Error muxing a packet'

  it('treats the only real picture as the only one of its kind', () => {
    const advice = adviseOnMuxerRefusal(refusal, outputsFor(withArt), withArt)
    expect(advice).toContain('It is the only track of its kind')
    expect(advice).not.toContain('remove that track')
  })

  it('still offers the choice when there really are two video tracks', () => {
    const two = mp4([
      video({ index: 0, codec: 'hevc', language: 'eng' }),
      mainAudio({ index: 1, codec: 'aac', language: 'eng' }),
      video({ index: 2, codec: 'h264', language: 'fre' })
    ])
    const advice = adviseOnMuxerRefusal(refusal, outputsFor(two), two)
    expect(advice).toContain('remove that track')
  })
})
