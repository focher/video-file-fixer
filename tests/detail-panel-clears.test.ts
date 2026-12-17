/**
 * Clearing the list closes the details panel.
 *
 * The panel is driven by `openPath`, and `openResult` deliberately keeps a
 * `lastOpen` ref so a row that disappears for a moment — a refresh, a filter —
 * does not make the panel flicker shut. That ref is right for a row that comes
 * back, and wrong for a list that has been emptied on purpose: `clearLibrary`
 * reset everything else and left `openPath` alone, so the panel stayed open
 * showing a file the app no longer knows about.
 *
 * It also moved. `.library-body.with-panel` is a flex row, and only `.results`
 * is given `flex: 1 1 auto` — the dropzone that replaces an empty list is not.
 * So the dropzone shrank to its content and the fixed-width panel slid over to
 * where the list used to be, which is the "it jumped to the left" half of the
 * report. Both halves are the same bug: with no files, there is nothing for
 * the panel to be open against.
 */

import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

const app = (): Promise<string> =>
  readFile(new URL('../src/renderer/src/App.tsx', import.meta.url), 'utf8')

const bodyOf = (source: string, from: string, to: string): string => {
  const start = source.indexOf(from)
  expect(start, `marker not found: ${from}`).toBeGreaterThan(-1)
  const end = source.indexOf(to, start)
  expect(end, `marker not found: ${to}`).toBeGreaterThan(-1)
  return source.slice(start, end)
}

describe('clearing the list', () => {
  it('closes the details panel along with everything else it resets', async () => {
    const source = await app()
    const clear = bodyOf(source, 'const clearLibrary = useCallback', 'await clearStoredLibrary()')
    expect(clear).toContain('setOpenPath(undefined)')
  })

  it('does not leave a panel open when there are no files at all', async () => {
    const source = await app()
    const open = bodyOf(source, 'const openResult = useMemo', '}, [')
    // The guard has to be on the whole library, not on the filtered results:
    // filtering down to nothing still leaves a real file to show details for,
    // and the lastOpen ref is there on purpose for that case.
    expect(open).toContain('library.size === 0')
  })

  it('keeps the library in the memo’s dependencies, or the guard never re-runs', async () => {
    const source = await app()
    const start = source.indexOf('const openResult = useMemo')
    expect(start).toBeGreaterThan(-1)
    // The memo's own closing line, not the first `}, [` inside its body.
    const deps = source.slice(start, source.indexOf('\n', source.indexOf('}, [', start)))
    expect(deps.slice(deps.lastIndexOf('}, ['))).toContain('library')
  })
})
