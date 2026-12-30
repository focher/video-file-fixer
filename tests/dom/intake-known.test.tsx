/**
 * What `App` tells the Arrivals panel is still in the list.
 *
 * `IntakePanel` counts a ticked arrival the filter is covering as "hidden", and
 * leaves out one that is gone altogether — and it decides which is which by
 * asking the `known` predicate `App` hands it. The panel's own tests pass their
 * own `known`, so nothing exercised the one `App` really passes: replacing it
 * with `() => true` kept every other test green. The panel is wrapped here only
 * to take the prop `App` gave it; everything else is the real panel and the real `App`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../../src/renderer/src/App.js'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults.js'
import type { IntakeItem } from '../../src/shared/intake/types.js'

const held = vi.hoisted(() => ({ known: undefined as undefined | ((id: string) => boolean) }))

vi.mock('../../src/renderer/src/library.js', async (original) => ({
  ...(await original<typeof import('../../src/renderer/src/library.js')>()),
  loadLibrary: async () => [],
  writeLibrary: async () => undefined
}))

vi.mock('../../src/renderer/src/components/IntakePanel.js', async (original) => {
  const real = await original<typeof import('../../src/renderer/src/components/IntakePanel.js')>()
  const Real = real.default
  return {
    ...real,
    default: (props: React.ComponentProps<typeof Real>) => {
      held.known = props.known
      return <Real {...props} />
    }
  }
})

afterEach(cleanup)

function bridge(items: IntakeItem[]): unknown {
  const supplied: Record<string, Record<string, unknown>> = {
    settings: {
      get: () => Promise.resolve({ ...DEFAULT_SETTINGS, intakeEnabled: true, intakeWatchFolders: ['/watch'] })
    },
    overrides: { get: () => Promise.resolve({}) },
    app: { about: () => Promise.resolve({ version: '0.0.0' }), initialPaths: () => Promise.resolve([]) },
    environment: { get: () => Promise.resolve({ ready: true }) },
    intake: { list: () => Promise.resolve(items), sync: () => Promise.resolve() }
  }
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

describe('the Arrivals panel in App', () => {
  it('is told an arrival the library holds is known, and one it does not hold is not', async () => {
    const item = {
      id: 'arrival-here',
      sourcePath: '/watch/Here.mkv',
      fileName: 'Here.mkv',
      watchRoot: '/watch',
      seenAt: 1,
      stage: 'done',
      since: 1,
      note: '',
      log: []
    } as IntakeItem
    ;(window as unknown as { videofilefixer: unknown }).videofilefixer = bridge([item])

    render(<App />)
    await userEvent.setup().click(await screen.findByRole('button', { name: /^Arrivals/ }))
    await screen.findByRole('checkbox', { name: /^Select Here/ })

    // A ticked arrival that has vanished must be dropped, not counted as hidden
    // behind a filter; `() => true` would count it.
    expect(held.known).toBeTypeOf('function')
    expect(held.known!('arrival-here')).toBe(true)
    expect(held.known!('arrival-gone')).toBe(false)
  })
})
