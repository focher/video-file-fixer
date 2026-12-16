import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EncoderCapabilities } from '@shared/types.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { hasHardwareEncoder } from '@shared/plex/encoders.js'
import { videoCodec } from '@shared/plex/modules/checks/video-codec.js'
import { rewrapContainer } from '@shared/plex/modules/repairs/rewrap-container.js'
import { mainAudio, mkv, mp4, video } from './fixtures.js'

/** A machine that can encode nothing in hardware. */
const NONE: EncoderCapabilities = {
  platform: 'linux',
  available: [],
  nvenc: false,
  videotoolbox: false,
  qsv: false,
  amf: false,
  libplacebo: false
}

const file = () => mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })])

describe('capabilities in the rules context', () => {
  afterEach(() => vi.restoreAllMocks())

  it('reaches a check and a repair through analyzeFile', () => {
    const caps: EncoderCapabilities = { ...NONE, videotoolbox: true }
    const check = vi.spyOn(videoCodec, 'run')
    const repair = vi.spyOn(rewrapContainer, 'run')

    // An MKV, so that the rewrap repair has something to say about it.
    analyzeFile(mkv([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })]), DEFAULT_SETTINGS, undefined, caps)

    expect(check).toHaveBeenCalled()
    expect(repair).toHaveBeenCalled()
    for (const call of check.mock.calls) expect(call[0].capabilities).toBe(caps)
    for (const call of repair.mock.calls) expect(call[0].capabilities).toBe(caps)
  })

  it('leaves a rule with nothing when none were given', () => {
    const check = vi.spyOn(videoCodec, 'run')
    analyzeFile(file(), DEFAULT_SETTINGS)
    expect(check).toHaveBeenCalled()
    for (const call of check.mock.calls) expect(call[0].capabilities).toBeUndefined()
  })

  it('leaves the analysis itself unchanged', () => {
    const without = analyzeFile(file(), DEFAULT_SETTINGS)
    const withCaps = analyzeFile(file(), DEFAULT_SETTINGS, undefined, { ...NONE, nvenc: true })
    expect(withCaps).toEqual(without)
  })
})

describe('hasHardwareEncoder', () => {
  it('reads absent capabilities as no hardware encoder', () => {
    expect(hasHardwareEncoder(undefined)).toBe(false)
    expect(hasHardwareEncoder(NONE)).toBe(false)
  })

  it('reads one working encoder as hardware available', () => {
    expect(hasHardwareEncoder({ ...NONE, videotoolbox: true })).toBe(true)
    expect(hasHardwareEncoder({ ...NONE, nvenc: true })).toBe(true)
    expect(hasHardwareEncoder({ ...NONE, qsv: true })).toBe(true)
    expect(hasHardwareEncoder({ ...NONE, amf: true })).toBe(true)
  })

  it('does not count libplacebo, which is a filter and not an encoder', () => {
    expect(hasHardwareEncoder({ ...NONE, libplacebo: true })).toBe(false)
  })
})
