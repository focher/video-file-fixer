/**
 * Being able to move the window.
 *
 * The window hides macOS's own title bar — `titleBarStyle: Overlay` with
 * `hiddenTitle`, so the traffic lights float over the app's own strip — which
 * means that strip is the only thing there is to drag the window by. If it is
 * not a drag region, the window cannot be moved at all, and nothing about the
 * app looks wrong: there is a title bar, it is just inert.
 *
 * It was inert, for exactly one reason. The stylesheet asked for
 * `-webkit-app-region: drag`, which is Electron's mechanism and was carried
 * over with the port. WKWebView does not implement it. Tauri reads an
 * attribute on the element instead.
 *
 * The attribute was only half of it. Tauri's injected handler answers a press
 * on a drag region with `invoke('plugin:window|start_dragging')`, and every
 * command a window may invoke has to be granted in the capability file. The
 * default window permission set grants `allow-internal-toggle-maximize` and
 * does **not** grant `allow-start-dragging` — so with the attribute in place
 * and the permission missing, double-clicking the strip zoomed the window and
 * dragging it did nothing at all. The ACL refuses the call before any of our
 * code runs, which is why it looked like the attribute was being ignored.
 *
 * These are source assertions rather than a rendered test because the app has
 * no DOM harness and this needs none: the failures are a missing attribute, a
 * stylesheet declaration from the wrong framework, and an ungranted command,
 * all three of which are visible in the files.
 */

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('..', import.meta.url))

const read = (path: string): Promise<string> => readFile(new URL(path, new URL(root, 'file:')), 'utf8')

describe('the title bar can move the window', () => {
  it('marks every title bar as a Tauri drag region', async () => {
    const app = await read('src/renderer/src/App.tsx')
    const titleBars = [...app.matchAll(/<div className="titlebar"([^>]*)>/g)]

    // Two of them: the one shown while the settings load, and the real one.
    // A window that cannot be moved until it has finished loading is still a
    // window that cannot be moved.
    expect(titleBars.length).toBeGreaterThan(0)
    for (const [whole, attributes] of titleBars) {
      expect(attributes, whole).toContain('data-tauri-drag-region')
    }
  })

  /*
   * The thing that made this look done when it was not. Leaving it in the
   * stylesheet is worse than having nothing there, because it reads as the
   * drag region having been thought about.
   */
  it('does not ask for the Electron drag region that WKWebView ignores', async () => {
    for (const file of ['src/renderer/src/styles.css', 'src/renderer/src/App.tsx']) {
      const text = await read(file)
      // Comments explaining why it is gone are not the declaration itself.
      const declarations = text.replace(/\/\*[\s\S]*?\*\/|\{\/\*[\s\S]*?\*\/\}/g, '')
      expect(declarations, file).not.toContain('-webkit-app-region')
    }
  })

  /*
   * The half that the attribute test cannot see. A drag region whose
   * `start_dragging` is not granted is a title bar that zooms on a double
   * click and will not move — which is exactly how it shipped.
   */
  it('lets the window ask to be dragged', async () => {
    const capability = JSON.parse(await read('src-tauri/capabilities/default.json')) as {
      permissions: string[]
    }
    expect(capability.permissions).toContain('core:window:allow-start-dragging')
  })

  it('keeps the window set up so the app draws its own title bar', async () => {
    const config = JSON.parse(await read('src-tauri/tauri.conf.json')) as {
      app: { windows: { titleBarStyle?: string; hiddenTitle?: boolean }[] }
    }
    const [window] = config.app.windows
    // If either of these ever goes back to the default, macOS draws a real
    // title bar and the drag region stops being the only way to move the
    // window — worth noticing, because the strip would then be a second,
    // redundant title bar rather than the one that matters.
    expect(window.titleBarStyle).toBe('Overlay')
    expect(window.hiddenTitle).toBe(true)
  })
})
