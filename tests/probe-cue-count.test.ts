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

/** A host whose ffprobe answers with the given subtitle stream and nothing else. */
async function probeSubtitle(extra: Record<string, unknown>): Promise<SubtitleStream> {
  const json = JSON.stringify({
    format: { format_name: 'matroska,webm', duration: '60', size: '1000' },
    streams: [{ index: 0, codec_type: 'subtitle', codec_name: 'subrip', ...extra }]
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
  return file.streams[0] as SubtitleStream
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
