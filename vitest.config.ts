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
        /*
         * The exclude is not redundant with the include, and removing it is
         * the obvious-looking tidy-up that breaks this. `tests/dom/` is the
         * DOM project's folder, but the node project's glob is `*.test.ts`
         * and claims any file there that is not `.tsx` — so a DOM test for a
         * hook with no JSX in it, named `.ts` and put in the right folder,
         * runs in node and fails with `document is not defined` from a
         * project nobody meant to be in. The separation is by folder; the
         * extension is not what decides it.
         *
         * The exclude alone is a trap of its own, and the DOM project's
         * include is the other half of this pair: excluding `tests/dom` from
         * node while the DOM project took only `.tsx` left such a file
         * running in *neither* project — a test that silently never runs,
         * which is worse than one that fails loudly. Both globs have to
         * agree that the folder is what decides.
         */
        test: {
          name: 'node',
          environment: 'node',
          include: ['tests/**/*.test.ts'],
          exclude: ['tests/dom/**']
        }
      },
      {
        plugins: [react()],
        resolve: shared,
        // `.ts` as well as `.tsx`: see the node project's note above — a DOM
        // test with no JSX in it still belongs in a document.
        test: {
          name: 'dom',
          environment: 'jsdom',
          include: ['tests/dom/**/*.test.{ts,tsx}'],
          // Everything a document test may assume, including a localStorage
          // that exists and is empty. See the file: this is the difference
          // between a green run here and a green run in CI.
          setupFiles: ['./tests/dom/setup.ts']
        }
      }
    ]
  }
})
