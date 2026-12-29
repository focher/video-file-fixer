/**
 * Two suites, because two kinds of question are being asked.
 *
 * Nearly everything here is logic that never meets a browser, and running it
 * in node keeps it fast and keeps a DOM out of code that has no business
 * knowing one exists. But a renderer control is only ever right in a document
 * — whether a button that says it is disabled actually refuses the click is
 * not a question its source text can answer — so components get their own
 * project with jsdom under them and React compiled the way the app compiles
 * it. The node project's environment and include are deliberately untouched:
 * it must keep running exactly the files it ran before.
 */

import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

const shared = { alias: { '@shared': resolve('src/shared') } }

export default defineConfig({
  test: {
    projects: [
      {
        resolve: shared,
        test: { name: 'node', environment: 'node', include: ['tests/**/*.test.ts'] }
      },
      {
        plugins: [react()],
        resolve: shared,
        test: { name: 'dom', environment: 'jsdom', include: ['tests/dom/**/*.test.tsx'] }
      }
    ]
  }
})
