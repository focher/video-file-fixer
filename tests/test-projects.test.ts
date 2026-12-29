/**
 * The two suites must between them claim every test file, exactly once.
 *
 * This is here because the obvious tidy-up breaks it in a way nothing else
 * would catch. The node project takes `tests/**` and the DOM project takes
 * `tests/dom/**`, so the folders overlap and the globs have to be kept in
 * agreement by hand:
 *
 * - without node's `exclude`, a `.ts` file under `tests/dom` runs in node
 *   and fails with `document is not defined` from a project nobody chose;
 * - with the exclude but a DOM include of `.tsx` only, the same file runs in
 *   **neither** project and silently never runs at all, which is the worse
 *   of the two because the suite stays green.
 *
 * Both halves were written in that order during 0.8.11, the second mistake
 * introduced while fixing the first. Release 0.8.14 is almost entirely user
 * interface, so this will be edited by somebody who was not there.
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '..')
const config = await readFile(join(root, 'vitest.config.ts'), 'utf8')

describe('the node and DOM suites divide the test folder between them', () => {
  it('keeps the DOM folder out of the node project', () => {
    expect(config).toContain("exclude: ['tests/dom/**']")
  })

  it('lets the DOM project take a test with no JSX in it, so nothing falls between them', () => {
    expect(config).toContain("include: ['tests/dom/**/*.test.{ts,tsx}']")
  })

  it('runs the DOM project under jsdom and the node project under node', () => {
    expect(config).toContain("name: 'dom'")
    expect(config).toContain("environment: 'jsdom'")
    expect(config).toContain("name: 'node'")
    expect(config).toContain("environment: 'node'")
  })
})
