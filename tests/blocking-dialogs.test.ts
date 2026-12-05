/**
 * Asking a question and waiting for the answer.
 *
 * `window.confirm` does not exist in a Tauri window — not in the form the
 * language gives it. The dialog plugin injects a replacement:
 *
 *     window.confirm = async function (e) {
 *       return 'Ok' === await invoke('plugin:dialog|message', { ... })
 *     }
 *
 * It returns a Promise. A Promise is always truthy, so every guard written
 * the way the browser's `confirm` is written — `if (!window.confirm(...))` —
 * passes immediately and throws the answer away. Clear list cleared the list
 * before the question was on screen, and Remove all backups deleted every
 * original the app had kept, whichever button was pressed.
 *
 * The fix is not to remember to await it. It is for the renderer to have no
 * `window.confirm` to reach for: questions go through the bridge, like every
 * other thing the window asks of the machine it runs on.
 *
 * Source assertions, because that is where the mistake lives. A call written
 * the old way compiles, passes every other test, and fails only on a real
 * window — which is exactly how it shipped.
 */

import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const renderer = fileURLToPath(new URL('../src/renderer/src', import.meta.url))

/** Every renderer source file, except the harness that stands in for Tauri. */
async function sources(): Promise<{ path: string; text: string }[]> {
  const out: { path: string; text: string }[] = []
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(path)
      } else if (/\.tsx?$/.test(entry.name) && entry.name !== 'preview.ts') {
        out.push({ path, text: await readFile(path, 'utf8') })
      }
    }
  }
  await walk(renderer)
  return out
}

/** Comments about the problem are not the problem. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\/|\{\/\*[\s\S]*?\*\/\}/g, '').replace(/^\s*\/\/.*$/gm, '')
}

describe('the browser’s blocking dialogs', () => {
  it('are not used anywhere in the renderer', async () => {
    for (const { path, text } of await sources()) {
      for (const name of ['window.confirm', 'window.alert', 'window.prompt']) {
        expect(code(text), `${path} uses ${name}`).not.toContain(name)
      }
    }
  })

  /*
   * The preview harness is the one place they are right: it runs in a real
   * browser, where they really are synchronous and really do block.
   */
  it('are what the preview harness answers with, since there they work', async () => {
    const harness = await readFile(join(renderer, 'bridge/preview.ts'), 'utf8')
    expect(harness).toContain('window.confirm')
  })
})

describe('the bridge’s own question', () => {
  it('answers with a promise, so a caller has to wait for it', async () => {
    const bridge = await readFile(join(renderer, 'bridge/tauri.ts'), 'utf8')
    expect(bridge).toMatch(/confirm: \([^)]*\): Promise<boolean>/)
  })

  it('is awaited everywhere it is asked', async () => {
    for (const { path, text } of await sources()) {
      for (const match of code(text).matchAll(/(.{0,8})window\.videofilefixer\.dialog\.(confirm|say)\(/g)) {
        // `await` immediately before it, or `void (async …)` around a block
        // that awaits it — what must never appear is a bare call whose value
        // is tested as though it were already the answer.
        expect(match[1], `${path}: ${match[0]}`).toMatch(/await\s*$/)
      }
    }
  })
})
