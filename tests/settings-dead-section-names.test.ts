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

/**
 * Subtitles and Metadata went the same way: what each held that was a choice
 * about an action is in Actions, and the keys are in Connections.
 */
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

  it('does not name Subtitles or Metadata, which became Actions', () => {
    // `Subtitles` and `Metadata` are also what a row\u2019s own buttons are called,
    // so only the shapes that point at a place count: a preposition or an arrow
    // in front, or a section named as one.
    const pointer =
      /\b(?:under|in|see|at|from|on|into|to) (?:Settings (?:→|\\u2192) )?(?:the )?(?:Subtitles|Metadata)\b(?! (?:and|or|button|menu|screen|dialog|panel)\b)|Settings (?:→|\\u2192) (?:Subtitles|Metadata)|\b(?:Subtitles|Metadata) (?:section|settings)\b/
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

  it('does not name Services, Output, Remote host or FFmpeg, which became Connections, Places and Advanced', () => {
    // `Output` and `Services` are ordinary words, so only the shapes that point
    // at a place count: a preposition or an arrow in front, or a section named
    // as one. "Output folder" is a field, not a section, and is not flagged.
    const pointer =
      /\b(?:under|in|see|at|from|on|into|to) (?:Settings (?:→|\\u2192) )?(?:the )?(?:Services|Output|Remote host|FFmpeg)\b(?! (?:folder|file|path|and|or)\b)|Settings (?:→|\\u2192) (?:Services|Output|Remote host|FFmpeg)|\b(?:Services|Output|Remote host|FFmpeg) (?:section|settings)\b/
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
