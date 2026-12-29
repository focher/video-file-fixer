/**
 * What every document test can rely on, so that passing here means passing
 * in CI.
 *
 * This file exists because of a release that was tagged on a green suite and
 * failed its own build a minute later. The DOM tests ran under node 26 on
 * this machine and node 22 in CI, and jsdom 31 supplies `localStorage` on one
 * and not the other. `prefs.ts` reads its switches through a `try`, so where
 * storage is missing every preference silently reads `false` — which meant a
 * test that left "Hide completed" switched on polluted the next test in CI
 * and nowhere else. The failure was real, the local green was the lie, and
 * nothing in the test files was wrong.
 *
 * So two guarantees, in one place rather than per file:
 *
 * 1. **Storage exists.** Where jsdom has not provided it, a minimal
 *    in-memory `Storage` stands in. The point is not fidelity to a browser;
 *    it is that the same code path runs in both environments, because a
 *    preference that is silently always `false` on a developer's machine
 *    hides exactly the bugs these tests are for.
 * 2. **Storage is empty at the start of every test.** Preferences outlive a
 *    React tree by design — that is what they are — so `cleanup` cannot undo
 *    them, and a test that flips a switch would otherwise be setting up the
 *    next one.
 *
 * Release 0.8.14 is almost entirely user interface. It will add many tests
 * to this folder, and none of them should have to know any of the above.
 */

import { afterEach, beforeEach } from 'vitest'
import { cleanup } from '@testing-library/react'

/** Enough of the `Storage` interface for anything this app asks of it. */
function inMemoryStorage(): Storage {
  const held = new Map<string, string>()
  return {
    get length() {
      return held.size
    },
    clear: () => held.clear(),
    getItem: (key) => held.get(key) ?? null,
    key: (index) => [...held.keys()][index] ?? null,
    removeItem: (key) => void held.delete(key),
    setItem: (key, value) => void held.set(key, String(value))
  }
}

/*
 * Installed on both `globalThis` and `window` because code reaches for it
 * under either name, and a stand-in on only one of them would reproduce the
 * very split this file exists to close.
 */
if (typeof globalThis.localStorage === 'undefined') {
  const storage = inMemoryStorage()
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })
  if (typeof globalThis.window !== 'undefined') {
    Object.defineProperty(globalThis.window, 'localStorage', { value: storage, configurable: true })
  }
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  cleanup()
})
