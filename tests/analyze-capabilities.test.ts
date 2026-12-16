import { describe, expect, it } from 'vitest'
import type { EncoderCapabilities } from '@shared/types.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { hasHardwareEncoder } from '@shared/plex/encoders.js'
import { mediaContext } from '@shared/plex/modules/engine.js'
import type { CheckContext, CheckModule } from '@shared/plex/modules/framework.js'
import { mainAudio, mp4, video } from './fixtures.js'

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
  it('reaches a rule through the context', () => {
    const caps: EncoderCapabilities = { ...NONE, videotoolbox: true }
    const context = mediaContext(file(), DEFAULT_SETTINGS, undefined, caps)

    let seen: EncoderCapabilities | undefined
    const stub: Pick<CheckModule, 'run'> = {
      run: (ctx: CheckContext) => {
        seen = ctx.capabilities
        return {}
      }
    }
    stub.run({ ...context, state: {} as CheckContext['state'] })

    expect(seen).toBe(caps)
    expect(mediaContext(file(), DEFAULT_SETTINGS).capabilities).toBeUndefined()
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
