/**
 * What happens to a transcription when somebody clicks away from it.
 *
 * The answer used to be the worst of both. The click closed the screen, and
 * closing it cancelled nothing — so Whisper went on to the end, burning a GPU
 * for however long a feature takes, and the screen that was going to receive
 * the result had been unmounted, so the cues were set on a component that no
 * longer existed and silently dropped. All of the cost and none of the work.
 *
 * Two things fix it, and both are about where the screen lives. It is mounted
 * by the app rather than by the row, so nothing done to the list can take it
 * away; and a click beside it puts it aside instead of closing it, which in
 * React means rendering nothing while staying mounted, so the operation and
 * everything it has produced are exactly where they were when it comes back.
 *
 * This is renderer code, so it is pinned by reading it — the same way the
 * window dragging and the rule blocks are.
 */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

const dialog = read('src/renderer/src/components/SubtitleDialog.tsx')
const app = read('src/renderer/src/App.tsx')
const detail = read('src/renderer/src/components/FileDetail.tsx')
const css = read('src/renderer/src/styles.css')

describe('clicking beside the subtitle screen', () => {
  it('puts it aside while something is running, and closes it otherwise', () => {
    expect(dialog).toContain('onMouseDown={() => (busy ? onMinimise() : onClose())}')
  })

  /*
   * The part that makes putting it aside different from closing it: React
   * keeps the state of a component that renders null, and throws away the
   * state of one that is unmounted.
   */
  it('renders nothing rather than unmounting, so nothing is lost', () => {
    expect(dialog).toMatch(/if \(minimised\) return null/)
  })

  /* Leaving has to be a decision, and has to say what it does to the run. */
  it('offers leaving it running and stopping it, rather than one ambiguous Close', () => {
    expect(dialog).toContain('Leave it running')
    expect(dialog).toContain('Stop and close')
    // Stopping actually stops it, rather than closing and letting it run on.
    expect(dialog).toMatch(/api\.cancel\(busy\.opId\)\s*\n\s*onClose\(\)/)
  })
})

describe('where the subtitle screen is mounted', () => {
  /*
   * The detail panel unmounts whenever another row is opened, the panel is
   * closed or the tab changes. Owning the dialog there is what made all three
   * of those cancel a transcription by accident.
   */
  it('is the app, not the row that opened it', () => {
    expect(app).toContain('<SubtitleDialog')
    expect(detail).not.toContain('<SubtitleDialog')
    expect(detail).toContain('onOpenSubtitles')
  })

  it('says where it went, with what it is doing and how far along', () => {
    expect(app).toContain('subtitle-aside')
    expect(app).toMatch(/subtitleBusy\.step/)
    expect(app).toMatch(/value=\{subtitleBusy\.fraction/)
    expect(css).toMatch(/^\.subtitle-aside \{$/m)
  })

  it('brings it back when that line is clicked', () => {
    expect(app).toMatch(/onClick=\{\(\) => setSubtitlesAside\(false\)\}/)
  })

  /* A bar left behind by a run that has finished is a bar that lies. */
  it('withdraws the line when the screen goes away', () => {
    expect(dialog).toMatch(/useEffect\(\(\) => \(\) => onBusyChange\?\.\(undefined\), \[onBusyChange\]\)/)
  })
})

describe('writing the subtitle out as a file of its own', () => {
  it('is offered beside putting it into the film', () => {
    expect(dialog).toContain('Save as a file…')
    expect(dialog).toContain('api.saveAsFile(')
  })

  /* The name Plex looks for, so the common case is to accept it and be done. */
  it('suggests the film’s own name with the language on it', () => {
    expect(dialog).toMatch(/\$\{stem\}\$\{tag && tag !== 'und' \? `\.\$\{tag\}` : ''\}\.srt/)
  })

  it('offers the save dialog an srt filter', () => {
    const bridge = read('src/renderer/src/bridge/tauri.ts')
    const save = bridge.slice(bridge.indexOf('saveAsFile:'))
    expect(save.slice(0, save.indexOf('},'))).toContain("extensions: ['srt']")
  })
})
