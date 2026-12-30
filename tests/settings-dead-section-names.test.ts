import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Four sections — Languages, Compatibility, Checks & repairs, Transcoding — became
 * Rules, and prose that sent a reader "under Compatibility" went on pointing at a
 * place that no longer exists, sometimes from the very card the setting is on.
 * Past release notes keep the old names; they are a record, not directions.
 */
const SRC = new URL('../src', import.meta.url).pathname
const SKIP = new Set(['release-notes.ts'])

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) yield* files(path)
    else if (/\.(ts|tsx)$/.test(name) && !SKIP.has(name)) yield path
  }
}

describe('prose that points at a Settings section', () => {
  it('does not name one of the four that became Rules', () => {
    const pointer =
      /\b(?:under|in|see|at|from|on) (?:Settings (?:→|\\u2192) )?(?:the )?(?:Compatibility|Transcoding|Languages)\b(?! (?:and|or) )|Settings (?:→|\\u2192) (?:Compatibility|Transcoding|Languages|Checks)|\bwhatever Compatibility says/
    const found: string[] = []
    for (const path of files(SRC)) {
      readFileSync(path, 'utf8')
        .split('\n')
        .forEach((line, index) => {
          if (/^\s*(\/\/|\/?\*)/.test(line)) return
          if (pointer.test(line)) found.push(`${path.slice(SRC.length + 1)}:${index + 1}: ${line.trim().slice(0, 100)}`)
        })
    }
    expect(found).toEqual([])
  })
})
