import { describe, expect, it } from 'vitest'
import type { AppSettings, EncoderCapabilities } from '@shared/types.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { initialState, mergeSignals, type TranscodeReason } from '@shared/plex/modules/framework.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { mainAudio, mp4, video } from './fixtures.js'

const CPU_ONLY: EncoderCapabilities = {
  platform: 'linux',
  available: [],
  nvenc: false,
  videotoolbox: false,
  qsv: false,
  amf: false,
  libplacebo: false
}
const NVENC: EncoderCapabilities = { ...CPU_ONLY, nvenc: true }

const settings = (over: Partial<AppSettings>): AppSettings => ({ ...DEFAULT_SETTINGS, ...over })
const fileOf = (over: Parameters<typeof video>[0]) =>
  mp4([video({ language: 'eng', ...over }), mainAudio({ index: 1, language: 'eng' })])
const reasonOf = (file: ReturnType<typeof fileOf>, over: Partial<AppSettings> = {}, caps = CPU_ONLY) =>
  analyzeFile(file, settings(over), undefined, caps).plan.transcodeReason

const MPEG2 = fileOf({ codec: 'mpeg2video', profile: 'Main' })
const H264 = fileOf({ codec: 'h264', profile: 'High' })
const INTERLACED_MPEG2 = fileOf({ codec: 'mpeg2video', profile: 'Main', isInterlaced: true })

describe('why a re-encode is wanted', () => {
  it('calls an MPEG-2 file unplayable', () => {
    expect(reasonOf(MPEG2)).toBe('unplayable')
  })

  it('calls an off-target H.264 file a preference', () => {
    expect(reasonOf(H264, { preferredVideoEncoding: 'hevc' }, NVENC)).toBe('preference')
  })

  it('calls a file that is both, unplayable', () => {
    const result = analyzeFile(INTERLACED_MPEG2, settings({ preferredVideoEncoding: 'hevc' }), undefined, NVENC)
    expect(result.plan.transcodeReason).toBe('unplayable')
    expect(result.plan.requiresTranscode).toBe(true)
  })

  it('calls an interlaced MPEG-2 file unplayable on a CPU-only machine too', () => {
    const result = analyzeFile(INTERLACED_MPEG2, settings({ preferredVideoEncoding: 'hevc' }), undefined, CPU_ONLY)
    expect(result.plan.transcodeReason).toBe('unplayable')
    expect(result.plan.requiresTranscode).toBe(true)
  })

  it('records no reason when nothing asks for a re-encode', () => {
    expect(reasonOf(H264, { preferredVideoEncoding: 'hevc' })).toBeUndefined()
  })

  it('calls 4:2:2 chroma unplayable', () => {
    expect(reasonOf(fileOf({ chromaSubsampling: '4:2:2', pixFmt: 'yuv422p' }))).toBe('unplayable')
  })

  it('calls 10-bit H.264 unplayable', () => {
    expect(reasonOf(fileOf({ profile: 'High 10', pixFmt: 'yuv420p10le', bitDepth: 10 }))).toBe('unplayable')
  })

  it('calls an H.264 level above the ceiling, which cannot be relabelled, unplayable', () => {
    const file = fileOf({ level: 52, width: 3840, height: 2160, frameRate: 60, bitRate: 60_000_000 })
    expect(reasonOf(file, { maxH264Level: 41 })).toBe('unplayable')
  })

  it('calls a Dolby Vision profile 5 conversion unplayable', () => {
    const file = fileOf({ codec: 'hevc', profile: 'Main 10', codecTag: 'hvc1', dolbyVisionProfile: 5 })
    expect(reasonOf(file, { dolbyVision5: 'hdr10' })).toBe('unplayable')
  })

  it('calls a script rule’s re-encode requested', () => {
    const script = 'name DivX\nwhen video.codec is h264\nreport info "x"\nfix transcode-video'
    expect(reasonOf(H264, { userModules: [{ id: 'user.rule-0', script }] })).toBe('requested')
  })
})

describe('merging reasons', () => {
  const fold = (order: TranscodeReason[]) =>
    order.reduce(
      (state, transcodeReason) => mergeSignals(state, { needsTranscode: true, transcodeReason }),
      initialState(DEFAULT_SETTINGS)
    ).transcodeReason

  const pairs: Array<[TranscodeReason, TranscodeReason]> = [
    ['unplayable', 'requested'],
    ['unplayable', 'preference'],
    ['requested', 'preference']
  ]

  it.each(pairs)('lets %s beat %s in either order', (stronger, weaker) => {
    expect(fold([weaker, stronger])).toBe(stronger)
    expect(fold([stronger, weaker])).toBe(stronger)
  })
})
