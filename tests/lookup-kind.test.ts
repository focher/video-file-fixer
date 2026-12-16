/**
 * Which question the lookup screen asks about each file.
 *
 * The Films/Episodes switch was one value for a whole selection and it opened
 * on "Films", whatever was selected. Asking an episode as a film is not a
 * near miss. Three things go wrong at once:
 *
 * - the question becomes the whole name, `Severance - S1E01`, instead of a
 *   series and two numbers;
 * - Sonarr's series list is never searched, because a service is only asked
 *   about the kind it keeps — so the one service that *knows* this file by
 *   where it sits is reduced to its download queue;
 * - themoviedb.org is left to answer which film `Severance - S1E01` is, and
 *   answers nothing.
 *
 * The row then arrives with no proposal and unticked, so Apply writes
 * nothing. That is both of the reported symptoms — "it fails in bulk" and
 * "one at a time it looks up but does not save" — from one wrong word, and
 * the per-row button opens the same screen, which is why one file behaved no
 * better than eighty.
 *
 * The repair's own lookup never had the bug: it asks `kindOf` per file. So
 * these pin the two together — the screen must ask what `kindOf` says, which
 * is what its own comment in `auto-metadata` always claimed it did.
 */

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { askFor } from '@shared/plex/bulk-metadata.js'
import { kindOf } from '@shared/plex/auto-metadata.js'
import { mainAudio, mkv, video } from './fixtures.js'

const file = (fileName: string) => mkv([video(), mainAudio()], { fileName, path: `/m/${fileName}` })

const dialog = fileURLToPath(
  new URL('../src/renderer/src/components/BulkMetadataDialog.tsx', import.meta.url)
)

describe('the kind each file is asked about', () => {
  it('reads an episode off its name', () => {
    expect(kindOf(file('Severance - S1E01.mkv'))).toBe('tv')
  })

  it('reads a film off its name', () => {
    expect(kindOf(file('Casino.Royale.2006.1080p.BluRay.x264.mkv'))).toBe('movie')
  })

  it('asks an episode by series and number once the kind is right', () => {
    expect(askFor(file('Severance - S1E01.mkv'), kindOf(file('Severance - S1E01.mkv')))).toEqual({
      kind: 'tv',
      show: 'Severance',
      season: '1',
      episode: '1',
      year: ''
    })
  })

  it('asks that same episode as a film called “Severance - S1E01” when the kind is wrong', () => {
    // The old behaviour, kept as a test so the cost of getting it wrong is
    // written down rather than remembered.
    expect(askFor(file('Severance - S1E01.mkv'), 'movie')).toMatchObject({
      kind: 'movie',
      query: 'Severance - S1E01'
    })
  })

  it('tells the two kinds apart inside one mixed selection', () => {
    const selection = [file('Severance - S1E01.mkv'), file('Casino.Royale.2006.mkv')]
    expect(selection.map(kindOf)).toEqual(['tv', 'movie'])
  })
})

describe('the lookup screen', () => {
  it('opens on the files rather than on films', async () => {
    const text = await readFile(dialog, 'utf8')
    expect(text).toMatch(/useState<SearchKind>\('auto'\)/)
    expect(text).not.toMatch(/useState<TmdbKind>\('movie'\)/)
  })

  it('asks each file by its own kind rather than one kind for the selection', async () => {
    const text = await readFile(dialog, 'utf8')
    expect(text).toMatch(/askFor\(file, searchKind === 'auto' \? kindOf\(file\) : searchKind\)/)
  })

  it('still lets a person override the guess both ways', async () => {
    const text = await readFile(dialog, 'utf8')
    expect(text).toMatch(/<option value="movie">/)
    expect(text).toMatch(/<option value="tv">/)
    expect(text).toMatch(/<option value="auto">/)
  })
})
