import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * How the window tells the rules what the host can encode.
 *
 * This is the renderer, so it is pinned by reading it. What matters is that
 * the capabilities come from `environmentFor` — which answers for the remote
 * host when there is one — and that an unusable host clears them rather than
 * leaving the last host's behind.
 */
describe('where the bridge gets the capabilities from', () => {
  const bridge = readFileSync(new URL('../src/renderer/src/bridge/tauri.ts', import.meta.url), 'utf8')

  it('gives the watch-folder run a getter, not a value', () => {
    const construction = bridge.slice(bridge.indexOf('new IntakeRun({'), bridge.indexOf('run.remember('))
    expect(construction).toContain('capabilities: () => latestCapabilities')
  })

  it('writes them only from what environmentFor answered, and clears them for an unusable host', () => {
    expect(bridge).toContain('latestCapabilities = info.ready ? info.capabilities : undefined')
    expect(bridge.match(/latestCapabilities =/g)).toHaveLength(1)
    expect(bridge).toContain('const info = await resolveEnvironment(settings, force)')
  })

  it('does not let a slow answer overwrite a newer one', () => {
    expect(bridge).toContain('if (ticket > capabilitiesWritten)')
  })

  it("hands toolchain()'s callers the same host's capabilities", () => {
    const toolchain = bridge.slice(bridge.indexOf('async function toolchain()'), bridge.indexOf('Subtitles\n'))
    expect(toolchain).toContain('const environment = await environmentFor(settings, false)')
    expect(toolchain).toContain('capabilities: environment.capabilities')
  })
})
