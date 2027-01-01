/**
 * The Vulkan device the Dolby Vision probe asks for.
 *
 * ffmpeg creates the device under one name and the filter graph asks for it
 * by name; when the two differ it refuses the whole run — "Invalid filter
 * device", before it has opened the input. A probe in that state answers "no
 * libplacebo" on every machine, whatever the build and the GPU can do, and
 * that answer is indistinguishable from the true one on a machine with no
 * Vulkan driver. The rename in 0.4.0 hyphenated one of the two names in the
 * native probe and it went a month before somebody on Windows reported it.
 *
 * There are three copies of the pair — the native probe in Rust, the probe
 * used for a remote host, and the repair command itself. These hold them
 * together. The Rust one is read as source on purpose: `cargo test` is not
 * run by CI, and the copy that broke is the one CI never compiles.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { libplaceboProbeArgs, probeLibplacebo } from '@shared/plex/encoders.js'
import { VULKAN_DEVICE } from '@shared/plex/rules.js'

/** The argument after a flag, which is how ffmpeg reads its own command line. */
function after(args: readonly string[], flag: string): string | undefined {
  const at = args.indexOf(flag)
  return at < 0 ? undefined : args[at + 1]
}

const root = fileURLToPath(new URL('..', import.meta.url))
const rust = readFileSync(`${root}src-tauri/src/environment.rs`, 'utf8')

describe('the probe creates the device it then asks for', () => {
  it('names one device twice, in the probe used for a remote host', () => {
    const args = libplaceboProbeArgs()
    expect(after(args, '-init_hw_device')).toBe(`vulkan=${VULKAN_DEVICE}`)
    expect(after(args, '-filter_hw_device')).toBe(VULKAN_DEVICE)
  })

  it('names one device twice in the native probe, and the same one', () => {
    const named = rust.match(/const VULKAN_DEVICE: &str = "([^"]+)"/)
    expect(named?.[1]).toBe(VULKAN_DEVICE)

    // Neither use may write the name out: a literal here is exactly what
    // drifted, and a constant is the only shape that cannot.
    const body = rust.slice(rust.indexOf('fn libplacebo_probe_args'))
    expect(body).toContain('format!("vulkan={VULKAN_DEVICE}")')
    expect(body).toContain('VULKAN_DEVICE.to_string()')
    expect(body.slice(0, body.indexOf('\n}'))).not.toMatch(/"vulkan=[a-z-]/)
  })

  it('runs the filter graph the repair will run, not a simpler one', async () => {
    const { DOLBY_VISION_HDR10_FILTER } = await import('@shared/plex/rules.js')
    expect(after(libplaceboProbeArgs(), '-vf')).toBe(DOLBY_VISION_HDR10_FILTER)
  })
})

describe('what the probe says when it fails', () => {
  it('keeps what ffmpeg printed, rather than only that it said no', async () => {
    const answer = await probeLibplacebo('ffmpeg', async () => {
      throw new Error('Invalid filter device video-file-fixer.')
    })
    expect(answer.works).toBe(false)
    expect(answer.why).toContain('Invalid filter device')
  })

  it('has nothing to explain when it works', async () => {
    const answer = await probeLibplacebo('ffmpeg', async () => '')
    expect(answer).toEqual({ works: true })
  })

  it('carries the reason onto the capabilities it reports', async () => {
    const { detectEncoders } = await import('@shared/plex/encoders.js')
    const caps = await detectEncoders('ffmpeg', {
      platform: 'win32',
      exec: async (_command, args) => {
        if (args.includes('-filter_hw_device')) throw new Error('No Vulkan device found.')
        return ''
      }
    })
    expect(caps.libplacebo).toBe(false)
    expect(caps.libplaceboWhy).toContain('No Vulkan device found.')
  })
})
