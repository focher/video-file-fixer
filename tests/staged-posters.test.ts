/**
 * The hidden poster that outlived the app that wrote it.
 *
 * A picture found for a file, or pasted onto one, is written to
 * `.<name>.artwork.jpg` beside the media and removed when the repair
 * carrying it ends — whichever way it ends. `posterStore` said it was the
 * only exit and listed "the whole app being shut down" among the ways
 * through it, and that was the one way it was not: the store is a Map, and
 * quitting takes the Map with it and leaves the file.
 *
 * So the list outlives the process. At launch, every path on it belongs to
 * a session that is over — there is no picture "still waiting on an unsaved
 * paste", because the paste lived in window state that is also gone — so
 * every one of them is an orphan and every one of them goes.
 *
 * The name is checked before anything is removed. The list is a file on
 * disk that something else could corrupt, and a sweep that deletes whatever
 * it is handed is a sweep that deletes a film.
 */

import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isStagedArtworkName, sweepStagedPosters } from '@shared/plex/staged-posters.js'
import { posterStore, stagedArtworkPathFor } from '@shared/plex/library-artwork.js'
import { localHost } from './node-host.js'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-staged-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('recognising one', () => {
  it('knows the name the app writes, in both kinds', () => {
    const paths = localHost().paths
    expect(isStagedArtworkName(stagedArtworkPathFor('/library/Dune (2021).m4v', 'jpeg', paths))).toBe(true)
    expect(isStagedArtworkName(stagedArtworkPathFor('/library/Dune (2021).m4v', 'png', paths))).toBe(true)
  })

  it('refuses everything else, which is what stops a bad list deleting a film', () => {
    for (const path of [
      '/library/Dune (2021).m4v',
      '/library/poster.jpg',
      '/library/.Dune (2021).m4v.artwork.tiff',
      '/library/Dune (2021).m4v.artwork.jpg',
      '/library/.artwork.jpg',
      '/library/.videofilefixer-a1b2c3d4e5f6-Dune (2021).mkv',
      ''
    ]) {
      expect(isStagedArtworkName(path), path).toBe(false)
    }
  })
})

describe('sweeping what the last session left', () => {
  it('removes the orphans and says which', async () => {
    const host = localHost()
    const film = join(dir, 'Dune (2021).m4v')
    const orphan = stagedArtworkPathFor(film, 'jpeg', host.paths)
    await writeFile(film, 'a film')
    await writeFile(orphan, 'a poster')

    expect(await sweepStagedPosters([orphan], host)).toEqual([orphan])
    expect(existsSync(orphan)).toBe(false)
    expect(existsSync(film), 'and the film is still there').toBe(true)
  })

  it('will not take a path that is not one of ours, however it got on the list', async () => {
    const host = localHost()
    const film = join(dir, 'Dune (2021).m4v')
    await writeFile(film, 'a film')

    expect(await sweepStagedPosters([film], host)).toEqual([])
    expect(existsSync(film)).toBe(true)
  })

  it('says nothing about one that is already gone', async () => {
    const host = localHost()
    expect(await sweepStagedPosters([join(dir, '.Gone.m4v.artwork.jpg')], host)).toEqual([])
  })
})

describe('the list that outlives the process', () => {
  it('is told every path the store is holding, and every time it changes', () => {
    const seen: string[][] = []
    const store = posterStore({ remember: (paths) => seen.push([...paths]) })

    store.keep('/library/.A.m4v.artwork.jpg', async () => undefined)
    store.keep('/library/.B.m4v.artwork.jpg', async () => undefined)
    store.drop('/library/.A.m4v.artwork.jpg')

    expect(seen).toEqual([
      ['/library/.A.m4v.artwork.jpg'],
      ['/library/.A.m4v.artwork.jpg', '/library/.B.m4v.artwork.jpg'],
      ['/library/.B.m4v.artwork.jpg']
    ])
  })

  it('works with nobody listening, which is every test that does not care', () => {
    const store = posterStore()
    store.keep('/library/.A.m4v.artwork.jpg', async () => undefined)
    expect(store.spokenFor('/library/.A.m4v.artwork.jpg')).toBe(true)
  })
})

describe('how the bridge wires it up', () => {
  /*
   * Two halves, and either one alone is worthless: a list nothing writes is
   * always empty, and a list nothing reads never sweeps. Asserted as the
   * shape of the call because the bridge is built out of `invoke`.
   */
  it('writes the list down and sweeps it at launch', async () => {
    const source = await (await import('node:fs/promises')).readFile(
      new URL('../src/renderer/src/bridge/tauri.ts', import.meta.url),
      'utf8'
    )
    expect(source, 'nothing writes the list down').toContain('remember:')
    expect(source, 'nothing reads it back').toContain('sweepStagedPosters(')
    // Both halves name the file through the same constant, so the list the
    // sweep reads cannot come to be a different file from the one the store
    // writes.
    expect(source.match(/name: STAGED_POSTERS_FILE/g)?.length, 'written, read, and cleared').toBe(3)
  })
})
