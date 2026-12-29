/**
 * The promises `setup.ts` makes, asserted — because the last time they were
 * only assumed, a release was tagged on a green suite and failed its build.
 *
 * These are deliberately dull. Their value is that they fail on the machine
 * where the guarantee has gone, rather than three test files later with a
 * missing button and no hint why.
 */

import { describe, expect, it } from 'vitest'

describe('what a document test may assume about its environment', () => {
  it('has a localStorage, whether or not this jsdom supplied one', () => {
    // jsdom 31 provides it under node 22 and not under node 26, which is the
    // split that let a broken test pass locally and fail in CI.
    expect(typeof localStorage).toBe('object')
    localStorage.setItem('videofilefixer.probe', 'true')
    expect(localStorage.getItem('videofilefixer.probe')).toBe('true')
  })

  /*
   * Paired with the test above, and only meaningful next to it: that one
   * leaves a key behind on purpose. If preferences leaked between tests this
   * would read it back, which is exactly how "Hide completed" escaped from
   * one test into the next.
   */
  it('starts every test with that storage empty again', () => {
    expect(localStorage.getItem('videofilefixer.probe')).toBeNull()
    expect(localStorage.length).toBe(0)
  })

  it('reaches the same storage under window as under the global name', () => {
    localStorage.setItem('videofilefixer.probe', 'true')
    expect(window.localStorage.getItem('videofilefixer.probe')).toBe('true')
  })
})
