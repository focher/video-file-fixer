/**
 * Whether a verdict the words produced survives the re-probe that precedes
 * every plan.
 *
 * It did not. `identity` is a field on a stream, nothing persisted it, and
 * every route that builds a plan probes the file first and analyses the
 * fresh result — so `sdh`, `full` and `duplicate` could never be written
 * into a file on any number of repairs. The second repair saw an unclassified
 * track, asked for the words again, and named nothing again.
 *
 * The round trip at the bottom is the test that would have caught that, and
 * it is deliberately the shape of the bug: classify, throw the file away,
 * probe the same path again, and ask what the track is.
 *
 * The rest pin the key, which is the part with a trap in it. A per-file key
 * on path and modification time cannot work here, because the repair that
 * reads the words is the repair that rewrites the file — so the entries are
 * keyed on what identifies the track, and each part of that key is pinned
 * separately.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import type { ProbeHost } from '@shared/host.js'
import type { RepairHost } from '@shared/host.js'
import { probeFile } from '@shared/plex/probe.js'
import { RepairRunner } from '@shared/plex/runner.js'
import {
  applyRememberedIdentities,
  forgetSubtitleIdentities,
  rememberSubtitleIdentity
} from '@shared/plex/subtitle-identity-cache.js'
import { formatSrt } from '@shared/subtitles/cues.js'
import type { Job, MediaFile, SubtitleStream } from '@shared/types.js'
import { mainAudio, mkv, subtitle, video } from './fixtures.js'

const FILM = '/library/Movies/Example (2020)/Example (2020).mkv'

beforeEach(() => {
  forgetSubtitleIdentities()
})

/** A track as it came out of a read, ready to be written down. */
function settled(overrides: Partial<SubtitleStream> = {}): SubtitleStream {
  return subtitle({
    index: 2,
    cueCount: 2_000,
    language: 'eng',
    codec: 'subrip',
    identity: 'sdh',
    identityConfidence: 'read',
    ...overrides
  })
}

/** The same track as a fresh probe would hand it over: no verdict on it. */
function asProbed(overrides: Partial<SubtitleStream> = {}): SubtitleStream {
  return settled({ identity: undefined, identityConfidence: undefined, ...overrides })
}

describe('what is written down and what is not', () => {
  it('gives a read verdict back to a track that matches', () => {
    rememberSubtitleIdentity(FILM, settled())
    const fresh = asProbed()
    applyRememberedIdentities(FILM, [fresh])
    expect(fresh.identity).toBe('sdh')
    expect(fresh.identityConfidence).toBe('read')
  })

  it('writes down nothing a count worked out', () => {
    // Free to work out again, and every probe does. Storing it would be a
    // second answer to a question with one cheap source.
    rememberSubtitleIdentity(FILM, settled({ identity: 'forced', identityConfidence: 'counted' }))
    const fresh = asProbed()
    applyRememberedIdentities(FILM, [fresh])
    expect(fresh.identity).toBeUndefined()
  })

  it('forgets a verdict when a later pass looked and could not place the track', () => {
    // The shelf has to agree with the stream in both directions, or an
    // answer the classifier has just withdrawn comes back off it.
    rememberSubtitleIdentity(FILM, settled())
    rememberSubtitleIdentity(FILM, asProbed())
    const fresh = asProbed()
    applyRememberedIdentities(FILM, [fresh])
    expect(fresh.identity).toBeUndefined()
  })

  it('leaves a track with no entry exactly as the probe left it', () => {
    const fresh = asProbed({ identity: 'forced', identityConfidence: 'counted' })
    applyRememberedIdentities(FILM, [fresh])
    expect(fresh.identity).toBe('forced')
    expect(fresh.identityConfidence).toBe('counted')
  })
})

describe('the fingerprint, part by part', () => {
  it('is not given to a track at a different index', () => {
    rememberSubtitleIdentity(FILM, settled())
    const other = asProbed({ index: 3 })
    applyRememberedIdentities(FILM, [other])
    expect(other.identity).toBeUndefined()
  })

  it('is not given to a track whose cue count has changed', () => {
    rememberSubtitleIdentity(FILM, settled())
    const other = asProbed({ cueCount: 1_400 })
    applyRememberedIdentities(FILM, [other])
    expect(other.identity).toBeUndefined()
  })

  it('is not given to a track in another language or another codec', () => {
    rememberSubtitleIdentity(FILM, settled())
    const language = asProbed({ language: 'fra' })
    const codec = asProbed({ codec: 'ass' })
    applyRememberedIdentities(FILM, [language, codec])
    expect(language.identity).toBeUndefined()
    expect(codec.identity).toBeUndefined()
  })

  it('is not given to the same track in another file', () => {
    rememberSubtitleIdentity(FILM, settled())
    const elsewhere = asProbed()
    applyRememberedIdentities('/library/Movies/Other (2021)/Other (2021).mkv', [elsewhere])
    expect(elsewhere.identity).toBeUndefined()
  })

  it('survives the container being rewritten around the track', () => {
    // The whole point of keying on the track. A repair muxes a new file at
    // the same path with the same subtitle track in it; nothing in the key
    // is a fact about the container.
    rememberSubtitleIdentity(FILM, settled())
    const afterTheRemux = asProbed()
    applyRememberedIdentities(FILM, [afterTheRemux])
    expect(afterTheRemux.identity).toBe('sdh')
  })

  it('tells two tracks apart that a count alone could not', () => {
    rememberSubtitleIdentity(FILM, settled({ index: 2, identity: 'full' }))
    rememberSubtitleIdentity(FILM, settled({ index: 3, identity: 'duplicate' }))
    const first = asProbed({ index: 2 })
    const second = asProbed({ index: 3 })
    applyRememberedIdentities(FILM, [first, second])
    expect([first.identity, second.identity]).toEqual(['full', 'duplicate'])
  })
})

describe('the shelf is bounded', () => {
  it('forgets the oldest track rather than growing without limit', () => {
    // 5,000 is the cap. The first track written down has to be gone by the
    // time 5,001 are, and the last one has to still be there.
    const oldest = settled({ index: 2 })
    rememberSubtitleIdentity(FILM, oldest)
    for (let n = 0; n < 5_000; n++) {
      rememberSubtitleIdentity(`/library/filler-${n}.mkv`, settled())
    }
    const fresh = asProbed({ index: 2 })
    applyRememberedIdentities(FILM, [fresh])
    expect(fresh.identity).toBeUndefined()

    const newest = asProbed()
    applyRememberedIdentities('/library/filler-4999.mkv', [newest])
    expect(newest.identity).toBe('sdh')
  })
})

/* ------------------------------------------------------------------ *
 * The round trip
 * ------------------------------------------------------------------ */

/** An SRT of `count` cues, `marked` of them sound description. */
function srt(count: number, marked: number): string {
  return formatSrt(
    Array.from({ length: count }, (_ignored, i) => ({
      startMs: i * 2000,
      endMs: i * 2000 + 1500,
      text: i < marked ? '[DOOR CREAKS]' : `Line number ${i}.`
    }))
  )
}

/** A probe host whose ffprobe answers with one 600-cue English subtitle track. */
function probeHost(): ProbeHost {
  const json = JSON.stringify({
    format: { format_name: 'matroska,webm', duration: '7200', size: '1000' },
    streams: [
      { index: 0, codec_type: 'video', codec_name: 'h264' },
      { index: 1, codec_type: 'audio', codec_name: 'aac' },
      {
        index: 2,
        codec_type: 'subtitle',
        codec_name: 'subrip',
        nb_frames: '600',
        tags: { language: 'eng' }
      }
    ]
  })
  return {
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
}

/**
 * The runner's classification step, called on its own with the words in
 * hand. `endsUpAt` is what the repair's `outputPath` would be — the same
 * string as the film's own path on an ordinary in-place repair, and a
 * different one where the repair renames or writes elsewhere.
 */
function classify(file: MediaFile, texts: ReadonlyMap<number, string>, endsUpAt = file.path): void {
  const runner = new RepairRunner(
    { ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' },
    1,
    () => undefined,
    probeHost() as unknown as RepairHost
  )
  const internals = runner as unknown as {
    jobs: Map<string, Job>
    classifySubtitles(
      jobId: string,
      file: MediaFile,
      texts: ReadonlyMap<number, string>,
      destinationPath: string
    ): number
  }
  internals.jobs.set('j1', { id: 'j1', state: 'running', log: [] } as unknown as Job)
  internals.classifySubtitles('j1', file, texts, endsUpAt)
}

describe('a verdict survives the re-probe that precedes the next plan', () => {
  it('is still sdh when the file is probed again from scratch', async () => {
    const film = mkv(
      [video(), mainAudio({ index: 1 }), subtitle({ index: 2, cueCount: 600, language: 'eng' })],
      { path: FILM }
    )
    classify(film, new Map([[2, srt(600, 120)]]))
    const read = film.streams[2] as SubtitleStream
    expect(read.identity, 'the read itself has to have worked').toBe('sdh')

    // Everything above is thrown away, which is what every route that builds
    // a plan does: it probes the file and analyses the fresh result.
    const fresh = await probeFile(FILM, { ffprobePath: 'ffprobe', host: probeHost() })
    const track = fresh.streams[2] as SubtitleStream
    expect(track.identity).toBe('sdh')
    expect(track.identityConfidence).toBe('read')
  })

  it('leaves the fresh probe alone when nothing has read that track', async () => {
    const fresh = await probeFile(FILM, { ffprobePath: 'ffprobe', host: probeHost() })
    expect((fresh.streams[2] as SubtitleStream).identity).toBeUndefined()
  })

  it('files the verdict where the repair leaves the film, not where it read it', async () => {
    /*
     * A repair that renames, or writes into an output folder of its own,
     * ends with the film somewhere else — and that somewhere else is where
     * the next probe looks. Keyed on the file it read from, the answers
     * would be filed under a path nothing will ever probe again, so the
     * read would be wasted on exactly the repairs that move a file.
     */
    const renamed = '/library/Movies/Example (2020)/Example (2020) [Remux-1080p].mkv'
    const film = mkv(
      [video(), mainAudio({ index: 1 }), subtitle({ index: 2, cueCount: 600, language: 'eng' })],
      { path: FILM }
    )
    classify(film, new Map([[2, srt(600, 120)]]), renamed)

    const atTheNewName = await probeFile(renamed, { ffprobePath: 'ffprobe', host: probeHost() })
    expect((atTheNewName.streams[2] as SubtitleStream).identity).toBe('sdh')

    // And nothing is left under the name it was read from, which no longer
    // names a film.
    const atTheOldName = await probeFile(FILM, { ffprobePath: 'ffprobe', host: probeHost() })
    expect((atTheOldName.streams[2] as SubtitleStream).identity).toBeUndefined()
  })
})
