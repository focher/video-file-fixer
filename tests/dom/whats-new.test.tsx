/**
 * The What's new dialog opens by itself, once, on the first run of a version.
 *
 * Other DOM tests run as version 0.0.0, which has no notes, so that the dialog
 * stays out of their way. That left nothing noticing if it stopped opening
 * altogether: this is the one that does.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import App from '../../src/renderer/src/App.js'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults.js'
import { RELEASE_NOTES } from '../../src/shared/release-notes.js'

vi.mock('../../src/renderer/src/library.js', async (original) => ({
  ...(await original<typeof import('../../src/renderer/src/library.js')>()),
  loadLibrary: async () => [],
  writeLibrary: async () => undefined
}))

afterEach(cleanup)

/** A bridge that answers every call with nothing, except the few a test supplies. */
function quietBridge(supplied: Record<string, Record<string, unknown>>): unknown {
  const groups = new Map<string, unknown>()
  return new Proxy(
    {},
    {
      get: (_target, group: string) => {
        if (!groups.has(group)) {
          groups.set(
            group,
            new Proxy(supplied[group] ?? {}, {
              get: (own, name: string) =>
                name in own
                  ? own[name]
                  : name.startsWith('on')
                    ? () => () => undefined
                    : () => Promise.resolve(undefined)
            })
          )
        }
        return groups.get(group)
      }
    }
  )
}

describe("the What's new dialog", () => {
  const newest = RELEASE_NOTES[0]
  const about = vi.fn(() => Promise.resolve({ version: newest.version }))

  beforeEach(() => {
    about.mockClear()
    ;(window as unknown as { videofilefixer: unknown }).videofilefixer = quietBridge({
      settings: { get: () => Promise.resolve(DEFAULT_SETTINGS) },
      overrides: { get: () => Promise.resolve({}) },
      app: { about, initialPaths: () => Promise.resolve([]) },
      environment: { get: () => Promise.resolve({ ready: true }) },
      intake: { list: () => Promise.resolve([]), sync: () => Promise.resolve() }
    })
  })

  it('opens on the first run of a version, with that version\u2019s own notes', async () => {
    render(<App />)
    const dialog = await screen.findByRole('dialog', { name: /What.s new/ })
    expect(dialog.textContent).toContain(newest.headline)
    expect(dialog.textContent).toContain(newest.changes[0].title)
  })

  it('opens once: a second run of the same version, recorded by the first, stays closed', async () => {
    const first = render(<App />)
    await screen.findByRole('dialog', { name: /What.s new/ })
    first.unmount()

    // The first run recorded the version itself; nothing here writes it.
    expect(localStorage.getItem('videofilefixer.lastSeenVersion')).toBe(newest.version)

    render(<App />)
    // Startup has reached the point where the dialog would open once the
    // second run has asked for its version; give it a moment to do so.
    await waitFor(() => expect(about).toHaveBeenCalledTimes(2))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByRole('dialog', { name: /What.s new/ })).toBeNull()
  })
})
