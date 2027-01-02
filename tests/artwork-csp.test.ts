/**
 * The page has to be allowed to draw the pictures it makes.
 *
 * `Artwork` draws from `URL.createObjectURL`, which is a `blob:` address. Both
 * policies left `blob:` out, so the webview refused every poster in the app
 * and drew the alt text, while every test of the bytes behind it passed. Two
 * policies are in force at once and the stricter wins, so both are checked.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

function imageSources(policy: string): string[] {
  const directive = policy.split(';').map((one) => one.trim()).find((one) => one.startsWith('img-src '))
  return directive?.split(/\s+/).slice(1) ?? []
}

const shell = (JSON.parse(read('../src-tauri/tauri.conf.json')) as { app: { security: { csp: string } } }).app.security.csp
const page = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(read('../src/renderer/index.html'))?.[1] ?? ''

describe('the content security policy', () => {
  it.each([
    ['tauri.conf.json', shell],
    ['index.html', page]
  ])('lets a picture be drawn from an object URL, in %s', (_name, policy) => {
    expect(read('../src/renderer/src/components/Artwork.tsx')).toContain('URL.createObjectURL(')
    expect(imageSources(policy)).toContain('blob:')
  })

  it('opens that up for pictures and for nothing else', () => {
    for (const policy of [shell, page]) {
      const others = policy.split(';').filter((one) => !one.trim().startsWith('img-src '))
      expect(others.join(';')).not.toContain('blob:')
    }
  })
})
