import { describe, expect, it } from 'vitest'
import type { AppSettings, EncoderCapabilities } from '@shared/types.js'
import { DEFAULT_SETTINGS, withDefaults } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { complianceOf } from '@shared/intake/compliance.js'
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
const codes = (result: ReturnType<typeof analyzeFile>): string[] => result.findings.map((f) => f.code)
const fileOf = (codec: string, profile = 'High') =>
  mp4([video({ language: 'eng', codec, profile }), mainAudio({ index: 1, language: 'eng' })])
const H264_FILE = fileOf('h264')
const HEVC_FILE = fileOf('hevc', 'Main')

describe('preferred video encoding', () => {
  it('says nothing when the file already matches the target', () => {
    const result = analyzeFile(HEVC_FILE, settings({ preferredVideoEncoding: 'hevc' }), undefined, NVENC)
    expect(codes(result)).not.toContain('video-encoding-off-target')
  })

  it('says nothing when no target is set', () => {
    const result = analyzeFile(H264_FILE, settings({ preferredVideoEncoding: 'as-is' }), undefined, NVENC)
    expect(codes(result)).not.toContain('video-encoding-off-target')
  })

  it('reports an off-target file on a machine with no GPU, and asks for no re-encode', () => {
    const result = analyzeFile(H264_FILE, settings({ preferredVideoEncoding: 'hevc' }), undefined, CPU_ONLY)
    expect(codes(result)).toContain('video-encoding-off-target')
    expect(result.plan.requiresTranscode).toBe(false)
  })

  it('asks for the re-encode when a GPU encoder is there', () => {
    const result = analyzeFile(H264_FILE, settings({ preferredVideoEncoding: 'hevc' }), undefined, NVENC)
    expect(result.plan.requiresTranscode).toBe(true)
  })

  it('still reports off-target when capabilities are unknown', () => {
    const result = analyzeFile(H264_FILE, settings({ preferredVideoEncoding: 'hevc' }), undefined, undefined)
    expect(codes(result)).toContain('video-encoding-off-target')
    expect(result.plan.requiresTranscode).toBe(false)
  })

  it('does not let the file pass merely because this machine cannot fix it', () => {
    const result = analyzeFile(H264_FILE, settings({ preferredVideoEncoding: 'hevc' }), undefined, CPU_ONLY)
    expect(result.verdict).not.toBe('ok')
  })

  it('turns a stored allowHevc:false into an H.264 target', () => {
    expect(withDefaults({ allowHevc: false }).preferredVideoEncoding).toBe('h264')
  })

  it('leaves an explicit target alone when allowHevc is also false', () => {
    expect(withDefaults({ allowHevc: false, preferredVideoEncoding: 'hevc' }).preferredVideoEncoding).toBe('hevc')
  })
})

describe('the re-encode honours the preferred encoding', () => {
  // An interlaced file asks for a re-encode whatever the preference is.
  const interlaced = () =>
    mp4([video({ language: 'eng', isInterlaced: true }), mainAudio({ index: 1, language: 'eng' })])
  const dv = () =>
    mp4([
      video({ codec: 'hevc', codecTag: 'dvh1', profile: 'Main 10', bitDepth: 10, pixFmt: 'yuv420p10le', isHdr: true, dolbyVisionProfile: 5 }),
      mainAudio({ index: 1, codec: 'aac' })
    ])
  const action = (r: ReturnType<typeof analyzeFile>) => r.plan.actions.find((a) => /Re-encode|Dolby/.test(a.label))

  it('targets the preference when it differs from the transcode setting', () => {
    const r = analyzeFile(interlaced(), settings({ preferredVideoEncoding: 'h264', transcodeVideoCodec: 'hevc' }))
    expect(r.plan.videoTranscode?.codec).toBe('h264')
    expect(r.plan.videoTranscode?.forceYuv420p).toBe(true)
  })

  it('falls back to the transcode setting when the preference is as-is', () => {
    const hevc = analyzeFile(interlaced(), settings({ preferredVideoEncoding: 'as-is', transcodeVideoCodec: 'hevc' }))
    const h264 = analyzeFile(interlaced(), settings({ preferredVideoEncoding: 'as-is', transcodeVideoCodec: 'h264' }))
    expect(hevc.plan.videoTranscode?.codec).toBe('hevc')
    expect(h264.plan.videoTranscode?.codec).toBe('h264')
  })

  it('keeps Dolby Vision conversion on HEVC even when H.264 is preferred', () => {
    const r = analyzeFile(dv(), settings({ dolbyVision5: 'hdr10', preferredVideoEncoding: 'h264', transcodeVideoCodec: 'h264' }))
    expect(r.plan.videoTranscode?.codec).toBe('hevc')
    expect(r.plan.videoTranscode?.forceYuv420p).toBeFalsy()
  })

  it('names the codec actually produced in the label and description', () => {
    const toH264 = analyzeFile(interlaced(), settings({ preferredVideoEncoding: 'h264', transcodeVideoCodec: 'hevc' }))
    expect(action(toH264)?.label).toContain('H.264')
    expect(action(toH264)?.detail).toContain('H.264')
    expect(action(toH264)?.label).not.toContain('HEVC')
    const toHevc = analyzeFile(interlaced(), settings({ preferredVideoEncoding: 'hevc', transcodeVideoCodec: 'h264' }))
    expect(action(toHevc)?.label).toContain('HEVC')
    expect(action(toHevc)?.detail).not.toContain('H.264')
  })
})

describe('what the limited tier still holds back', () => {
  const only = (codec: string) =>
    mp4([video({ language: 'eng', codec, profile: 'Main' }), mainAudio({ index: 1, language: 'eng' })])

  it.each(['vp9', 'av1'])('does not let a %s arrival into the library', (codec) => {
    const result = analyzeFile(only(codec), DEFAULT_SETTINGS, undefined, CPU_ONLY)
    expect(complianceOf(result).ok).toBe(false)
    expect(result.plan.requiresTranscode).toBe(true)
  })

  it.each(['mpeg4', 'mpeg2video'])('still signals a re-encode for %s', (codec) => {
    expect(analyzeFile(only(codec), DEFAULT_SETTINGS).plan.requiresTranscode).toBe(true)
  })

  it('does not hold HEVC merely because it is not the preferred encoding', () => {
    const result = analyzeFile(only('hevc'), settings({ allowHevc: false }), undefined, NVENC)
    expect(result.plan.requiresTranscode).toBe(false)
  })

  it('says a preference-only re-encode is not for an unplayable stream', () => {
    const r = analyzeFile(H264_FILE, settings({ preferredVideoEncoding: 'hevc' }), undefined, NVENC)
    const detail = r.plan.actions.find((a) => /Re-encode/.test(a.label))?.detail ?? ''
    expect(detail).not.toContain('cannot be direct played')
    expect(detail).toContain('preferred encoding')
  })

  const detailOf = (r: ReturnType<typeof analyzeFile>) =>
    r.plan.actions.find((a) => /Re-encode/.test(a.label))?.detail ?? ''

  it('says the file plays for a migrated user whose HEVC file is off the H.264 target', () => {
    const migrated = withDefaults({ allowHevc: false })
    const r = analyzeFile(only('hevc'), migrated, undefined, NVENC)
    expect(codes(r)).toEqual(expect.arrayContaining(['video-codec-limited', 'video-encoding-off-target']))
    expect(r.plan.requiresTranscode).toBe(true)
    expect(detailOf(r)).not.toContain('cannot be direct played')
    expect(detailOf(r)).toContain('preferred encoding')
  })

  it('says the file plays when the only other transcode-remedy finding is an audio one', () => {
    const file = mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng', codec: 'ac3' })])
    const r = analyzeFile(file, settings({ preferredVideoEncoding: 'hevc' }), undefined, NVENC)
    expect(r.findings.some((f) => f.remedy === 'transcode' && f.code !== 'video-encoding-off-target')).toBe(true)
    expect(detailOf(r)).not.toContain('cannot be direct played')
    expect(detailOf(r)).toContain('preferred encoding')
  })

  it('keeps the unplayable wording when something else demands the re-encode', () => {
    const r = analyzeFile(only('vp9'), settings({ preferredVideoEncoding: 'h264' }), undefined, NVENC)
    const detail = r.plan.actions.find((a) => /Re-encode/.test(a.label))?.detail ?? ''
    expect(detail).toContain('cannot be direct played')
  })
})

describe('settings defaults', () => {
  it('leaves a fresh install on as-is', () => {
    expect(withDefaults({}).preferredVideoEncoding).toBe('as-is')
  })

  it('keeps an explicit as-is when allowHevc is also false', () => {
    expect(withDefaults({ allowHevc: false, preferredVideoEncoding: 'as-is' }).preferredVideoEncoding).toBe('as-is')
  })
})
