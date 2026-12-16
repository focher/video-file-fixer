import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { complianceOf } from '@shared/intake/compliance.js'
import type { AppSettings } from '@shared/types.js'
import { mainAudio, mp4, video } from './fixtures.js'

const settings = (over: Partial<AppSettings>): AppSettings => ({ ...DEFAULT_SETTINGS, ...over })
const file = (codec: string, profile?: string) =>
  mp4([video({ language: 'eng', codec, profile }), mainAudio({ index: 1, language: 'eng' })])
const limited = (r: ReturnType<typeof analyzeFile>) => r.findings.filter((f) => f.code === 'video-codec-limited')

describe('video-codec-limited remedy', () => {
  it('is advisory for HEVC with the box unticked: no remedy, not unresolved, still a warning', () => {
    const r = analyzeFile(file('hevc', 'Main 10'), settings({ allowHevc: false, preferredVideoEncoding: 'as-is' }))
    expect(limited(r)).toHaveLength(1)
    expect(limited(r)[0]?.remedy).toBe('none')
    expect(limited(r)[0]?.severity).toBe('warning')
    expect(r.verdict).toBe('warn')
    expect(r.plan.unresolved.map((f) => f.code)).not.toContain('video-codec-limited')
  })

  it('still needs a re-encode for VP9', () => {
    const r = analyzeFile(file('vp9'), DEFAULT_SETTINGS)
    expect(limited(r)[0]?.remedy).toBe('transcode')
    expect(r.plan.requiresTranscode).toBe(true)
  })

  it('still gives an unsafe HEVC profile the transcode remedy', () => {
    const r = analyzeFile(file('hevc', 'Main 4:4:4 12'), DEFAULT_SETTINGS)
    const f = limited(r).find((x) => x.title.includes('profile'))
    expect(f?.remedy).toBe('transcode')
  })

  it('leaves an arrival with only this finding exactly as compliant as before', () => {
    const r = analyzeFile(file('hevc', 'Main 10'), settings({ allowHevc: false }))
    expect(limited(r)).toHaveLength(1)
    expect(r.plan.strategy).not.toBe('transcode-video')
    const c = complianceOf(r)
    expect(c.ok).toBe(true)
    expect(c.reasons).toEqual([])
  })
})
