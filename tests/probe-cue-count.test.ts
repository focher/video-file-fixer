/**
 * What the probe makes of a subtitle track's frame count.
 *
 * The count is the cheapest evidence there is of what a track is for, but
 * Matroska does not always report it. These pin the one distinction the field
 * exists to preserve: a track whose count is unknown must not read as a track
 * with no cues, because the first is kept and the second is junk.
 */

import { describe, expect, it } from 'vitest'
import type { ProbeHost } from '@shared/host.js'
import { probeFile } from '@shared/plex/probe.js'
import type { SubtitleStream } from '@shared/types.js'

/** A host whose ffprobe answers with the given subtitle streams and nothing else. */
async function probeSubtitles(streams: Record<string, unknown>[]): Promise<SubtitleStream[]> {
  const json = JSON.stringify({
    format: { format_name: 'matroska,webm', duration: '60', size: '1000' },
    streams: streams.map((extra, index) => ({
      index,
      codec_type: 'subtitle',
      codec_name: 'subrip',
      ...extra
    }))
  })
  const host: ProbeHost = {
    kind: 'local',
    label: 'this machine',
    paths: {
      extname: (p: string) => p.slice(p.lastIndexOf('.')),
      basename: (p: string) => p.slice(p.lastIndexOf('/') + 1)
    } as ProbeHost['paths'],
    exec: async () => json,
    stat: async () => undefined,
    list: async () => [],
    readRange: async () => new Uint8Array()
  }
  const file = await probeFile('/media/film.mkv', { ffprobePath: 'ffprobe', host })
  return file.streams as SubtitleStream[]
}

/** The same, for the many tests that only care about one track. */
async function probeSubtitle(extra: Record<string, unknown>): Promise<SubtitleStream> {
  return (await probeSubtitles([extra]))[0]
}

describe('a subtitle track\'s cue count', () => {
  it('is the frame count ffprobe reports, which arrives as a string', async () => {
    expect((await probeSubtitle({ nb_frames: '1812' })).cueCount).toBe(1812)
  })

  it('is unknown, not zero, when the container did not report one', async () => {
    expect((await probeSubtitle({})).cueCount).toBeUndefined()
  })

  it('is unknown when the frame count is "N/A" or rubbish', async () => {
    expect((await probeSubtitle({ nb_frames: 'N/A' })).cueCount).toBeUndefined()
    expect((await probeSubtitle({ nb_frames: 'lots' })).cueCount).toBeUndefined()
  })

  it('is zero when the container really says zero', async () => {
    expect((await probeSubtitle({ nb_frames: '0' })).cueCount).toBe(0)
  })
})

/*
 * And what the probe makes of the counts once it has them.
 *
 * The count pass is free and the probe is where it belongs: a scan, a
 * repair, an Arrivals run and the preview panel all probe, and not all of
 * them analyse, so a classification made anywhere else would be missing from
 * whichever `MediaFile` the panel and the rules happen to be holding. These
 * pin that it happens at all — the two functions had no caller in `src` and
 * every track in the library read "not read yet" for ever — and that it
 * answers only what a count is entitled to answer.
 */
describe('what the probe settles from the counts alone', () => {
  it('calls a track of five cues or fewer junk', async () => {
    const [junk] = await probeSubtitles([{ nb_frames: '3' }, { nb_frames: '2000' }])
    expect(junk.identity).toBe('junk')
    expect(junk.identityConfidence).toBe('counted')
  })

  it('calls a short track beside a long one forced', async () => {
    const [signs, full] = await probeSubtitles([{ nb_frames: '120' }, { nb_frames: '3000' }])
    expect(signs.identity).toBe('forced')
    expect(signs.identityConfidence).toBe('counted')
    // And the yardstick itself is not forced for being measured against.
    expect(full.identity).toBeUndefined()
  })

  it('measures each track against the largest in the same file, not against itself', async () => {
    // 300 cues clears the floor outright, so a track handed only itself as
    // its own yardstick comes out undecided. It is the 4,000-cue track
    // beside it that makes it a seventh of the file's subtitles and forced.
    const [signs] = await probeSubtitles([{ nb_frames: '300' }, { nb_frames: '4000' }])
    expect(signs.identity).toBe('forced')
    // And the other way round: a 400-cue track beside a 2,000-cue one is a
    // fifth of it, which is not short enough for the share or the floor.
    const [modest] = await probeSubtitles([{ nb_frames: '400' }, { nb_frames: '2000' }])
    expect(modest.identity).toBeUndefined()
  })

  it('leaves a large text track undecided rather than calling it full', async () => {
    // A full track and an SDH track are the same size, and `full` is the
    // verdict a rule writes into the file as a name that travels into Plex.
    const [large] = await probeSubtitles([{ nb_frames: '2000' }, { nb_frames: '2100' }])
    expect(large.identity).toBeUndefined()
    expect(large.identityConfidence).toBeUndefined()
  })

  it('leaves a track the container gave no count for undecided', async () => {
    const [unknown] = await probeSubtitles([{}, { nb_frames: '3000' }])
    expect(unknown.identity).toBeUndefined()
  })
})
