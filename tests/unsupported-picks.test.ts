/**
 * Telling somebody their file was not added.
 *
 * "Add files…" opens a picker that shows every file, and the scan then keeps
 * only the extensions named in Settings. For a folder that silence is right —
 * nobody wants a thousand complaints about the artwork beside the films — but
 * for a file chosen by hand it reads as the button doing nothing at all: the
 * picker opens, the file is picked, the list does not change.
 */

import { describe, expect, it } from 'vitest'
import { listOut, unsupportedPickMessage, unsupportedPicks } from '@shared/library.js'

const SCANNED = ['mkv', 'm4v', 'mp4']

describe('which picked files the scan would drop', () => {
  it('keeps the ones whose type is scanned', () => {
    expect(unsupportedPicks(['/m/A.mkv', '/m/B.m4v', '/m/C.mp4'], SCANNED)).toEqual([])
  })

  it('names the ones whose type is not', () => {
    expect(unsupportedPicks(['/m/A.mkv', '/m/B.avi', '/m/C.mov'], SCANNED)).toEqual(['/m/B.avi', '/m/C.mov'])
  })

  it('does not care about case, in the name or in the setting', () => {
    expect(unsupportedPicks(['/m/A.MKV'], SCANNED)).toEqual([])
    expect(unsupportedPicks(['/m/A.mkv'], ['MKV'])).toEqual([])
  })

  it('accepts a setting written with the dot, as somebody will type it', () => {
    expect(unsupportedPicks(['/m/A.mkv'], ['.mkv', '.mp4'])).toEqual([])
  })

  it('refuses a file with no extension at all', () => {
    // The picker only ever returns files, so there is no folder to mistake
    // this for.
    expect(unsupportedPicks(['/m/README'], SCANNED)).toEqual(['/m/README'])
  })

  it('reads Windows paths too', () => {
    expect(unsupportedPicks(['C:\\Films\\A.mkv', 'C:\\Films\\B.avi'], SCANNED)).toEqual(['C:\\Films\\B.avi'])
  })

  it('refuses nothing when the setting is empty, leaving the decision where it was', () => {
    // An empty list is a field nobody has filled in, not an instruction to
    // reject every file in existence.
    expect(unsupportedPicks(['/m/A.avi'], [])).toEqual([])
    expect(unsupportedPicks(['/m/A.avi'], ['  ', ''])).toEqual([])
  })
})

describe('what it says', () => {
  it('names the file, what is scanned, and what to add', () => {
    const said = unsupportedPickMessage(['/m/Trailer.avi'], SCANNED)
    expect(said).toContain('Trailer.avi')
    // The path is not repeated: it was just chosen in a picker.
    expect(said).not.toContain('/m/Trailer.avi')
    expect(said).toContain('mkv, m4v and mp4')
    expect(said).toContain('Settings')
    expect(said).toContain('Add avi')
  })

  it('counts them, lists them, and says each extension once', () => {
    const said = unsupportedPickMessage(['/m/A.avi', '/m/B.avi', '/m/C.mov'], SCANNED)
    expect(said).toContain('3 of the files you picked')
    expect(said).toContain('A.avi')
    expect(said).toContain('C.mov')
    expect(said).toContain('Add avi and mov')
  })

  it('stops listing after eight, and says how many are left', () => {
    const many = Array.from({ length: 11 }, (_, index) => `/m/clip${index}.avi`)
    const said = unsupportedPickMessage(many, SCANNED)
    expect(said).toContain('11 of the files you picked')
    expect(said).toContain('clip7.avi')
    expect(said).not.toContain('clip8.avi')
    expect(said).toContain('…and 3 more')
  })

  it('leaves out the advice when there is no extension to add', () => {
    const said = unsupportedPickMessage(['/m/README'], SCANNED)
    expect(said).toContain('README')
    expect(said).not.toContain('Add ')
  })
})

describe('saying a list out loud', () => {
  it('joins with commas and an and', () => {
    expect(listOut(['mkv'])).toBe('mkv')
    expect(listOut(['mkv', 'mp4'])).toBe('mkv and mp4')
    expect(listOut(['mkv', 'm4v', 'mp4'])).toBe('mkv, m4v and mp4')
    expect(listOut([])).toBe('')
  })
})

describe('the button that opens the picker', () => {
  it('checks what was picked before it scans anything, and still adds the rest', async () => {
    const source = await import('node:fs/promises').then((fs) =>
      fs.readFile(new URL('../src/renderer/src/App.tsx', import.meta.url), 'utf8')
    )
    const picked = source.slice(source.indexOf('const choosePaths'), source.indexOf('const cancelScan'))
    expect(picked).toContain('unsupportedPicks(picked, extensions)')
    expect(picked).toContain('dialog.say(')
    // The refusal is said, and what was usable is still scanned.
    expect(picked).toContain('const usable = picked.filter((path) => !refused.includes(path))')
    expect(picked).toContain('if (usable.length > 0) await startScan(usable)')
    // Folders are not checked this way: what matters is what is inside them.
    expect(picked).toContain("if (kind === 'folders')")
  })
})
