/**
 * Calling the one Rust command that reaches the network.
 *
 * `net_fetch(app, request, following)` takes `following` as a required
 * argument — it decides whether a service's own download host is allowed as
 * well as its API host, and there is no safe default for Rust to invent. Tauri
 * refuses a call that leaves it out, with
 *
 *     invalid args `following` for command `net_fetch`:
 *     command net_fetch missing required key following
 *
 * before any of the TypeScript sees it. Two of the three callers were missing
 * it. The cost was not a bad answer, it was none: every metadata lookup
 * rejected, and the watch folders' Radarr and Sonarr polling failed silently
 * on every round and fell back to timing files instead.
 *
 * So the command is invoked in exactly one place. This is a source assertion
 * because that is where the mistake lives — a second call site written the
 * same way as the first would compile, pass every other test, and fail on the
 * machine.
 */

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const bridge = fileURLToPath(new URL('../src/renderer/src/bridge/tauri.ts', import.meta.url))

/** The file with its comments taken out, so prose about it is not a call. */
async function code(): Promise<string> {
  const text = await readFile(bridge, 'utf8')
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

describe('invoking net_fetch', () => {
  it('names the command in exactly one place', async () => {
    const calls = [...(await code()).matchAll(/invoke<[^>]*>\(\s*'net_fetch'/g)]
    expect(calls).toHaveLength(1)
  })

  it('passes following wherever it is named', async () => {
    for (const match of (await code()).matchAll(/invoke<[^>]*>\(\s*'net_fetch',\s*\{([^}]*)\}/g)) {
      expect(match[1], match[0]).toContain('following')
    }
  })

  /*
   * Every network caller goes through the one helper. A `fetch:` that reached
   * for `invoke` directly is exactly the shape of the bug.
   */
  it('routes every transport through the shared helper', async () => {
    const text = await code()
    expect(text).toContain('function fetchThroughRust')
    const transports = [...text.matchAll(/fetch:\s*\([^)]*\)(?::[^=]+)?\s*=>\s*([^,\n]+)/g)]
    expect(transports.length).toBeGreaterThanOrEqual(2)
    for (const [, body] of transports) {
      expect(body, body).not.toContain("invoke<HttpReply>('net_fetch'")
    }
  })
})
