import { describe, expect, it } from 'vitest'
import type { AppSettings, EncoderCapabilities } from '@shared/types.js'
import { DEFAULT_SETTINGS, withDefaults } from '@shared/defaults.js'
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

  it('no longer re-encodes HEVC, VP9 or AV1 merely because they are limited', () => {
    for (const codec of ['hevc', 'vp9', 'av1']) {
      const result = analyzeFile(fileOf(codec, 'Main'), settings({ allowHevc: false }), undefined, NVENC)
      expect(codes(result)).toContain('video-codec-limited')
      expect(result.plan.requiresTranscode).toBe(false)
    }
  })

  it('turns a stored allowHevc:false into an H.264 target', () => {
    expect(withDefaults({ allowHevc: false }).preferredVideoEncoding).toBe('h264')
  })

  it('leaves an explicit target alone when allowHevc is also false', () => {
    expect(withDefaults({ allowHevc: false, preferredVideoEncoding: 'hevc' }).preferredVideoEncoding).toBe('hevc')
  })
})
