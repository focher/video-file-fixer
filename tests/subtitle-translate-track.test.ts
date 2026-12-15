/**
 * Translating a track that is already in the film, as a job.
 *
 * Two things were wrong with doing it in the dialog. It was buried — open the
 * track, scroll past everything that can be done to a loaded subtitle, then
 * translate — and it was tied to the screen it was started from, so opening
 * the subtitle screen for a second film took away the only thing listening
 * for the first one's result.
 *
 * So: tick the track, press Translate, and it goes in the queue. And it is
 * only ever *added*. Writing it over the track it was made from would leave
 * nothing to compare it against, which is the one thing anybody wants when a
 * machine has rewritten their subtitles.
 */

import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

const read = (path: string): Promise<string> =>
  readFile(new URL(`../${path}`, import.meta.url), 'utf8')
const dialog = (): Promise<string> => read('src/renderer/src/components/SubtitleDialog.tsx')
const bridge = (): Promise<string> => read('src/renderer/src/bridge/tauri.ts')

describe('translating a ticked track', () => {
  it('queues the whole errand rather than opening the track first', async () => {
    const source = await dialog()
    const handler = source.slice(source.indexOf('const translatePicked'), source.indexOf('const translateIt'))
    expect(handler).toContain('api.queueTranslation(')
    expect(handler).toContain('streamIndex: track.index')
    // Nothing is read at the moment the button is pressed: that is the job's
    // business when its turn comes.
    expect(handler).not.toContain('api.readTrack')
  })

  it('offers it from the tracks list, against the language picked there', async () => {
    const source = await dialog()
    const tracks = source.slice(source.indexOf('Tracks in this file'), source.indexOf('Add a subtitle'))
    expect(tracks).toContain('items={translateInto((as) => translatePicked(as))}')
    expect(tracks).toContain('label="Translate into"')
  })

  it('goes one track at a time, and never into the language it is already in', async () => {
    const source = await dialog()
    const derived = source.slice(source.indexOf('const translatableTrack'), source.indexOf('const whyNotTranslatable'))
    expect(derived).toContain('if (picked.size !== 1) return undefined')
    expect(derived).toContain('normalizeLanguage(track.language) === normalizeLanguage(target) ? undefined : track')
  })

  it('says why it is off rather than sitting there grey', async () => {
    const source = await dialog()
    expect(source).toContain("'Tick the track to translate'")
    expect(source).toContain("'Translating goes one track at a time'")
    expect(source).toContain('`That track is already in ${languageName(target)}`')
  })
})

describe('what a translation can become', () => {
  it('is a new track or a file beside the film, and nothing else', async () => {
    const source = await dialog()
    const offered = source.slice(source.indexOf('const translateInto'), source.indexOf('// Progress arrives'))
    expect(offered).toContain("key: 'track'")
    expect(offered).toContain("key: 'file'")
    expect(offered).toContain('Add a ${languageName(target)} track to the film')
    expect(offered).toContain('Save a ${languageName(target)} .srt beside the film')
  })

  it('is never written over what it was made from', async () => {
    const source = await bridge()
    const job = source.slice(source.indexOf('queueTranslation: async'), source.indexOf('search: (opId: string'))
    // `replaceStreamIndex` is the only thing that makes a write replace a
    // track, and the translation job must never pass one.
    expect(job).not.toContain('replaceStreamIndex:')
    expect(job).toContain('Added, never over the top of what it came from')
  })

  it('leaves the dialog with no way to replace a track with a translation', async () => {
    const source = await dialog()
    // The old flag that carried a translation back into the loaded panel is
    // gone with the path that set it.
    expect(source).not.toContain('translatedFrom')
  })
})

describe('where a new subtitle comes from', () => {
  it('is one dropdown rather than a row of buttons', async () => {
    const source = await dialog()
    const block = source.slice(source.indexOf('Add a subtitle</h4>'), source.indexOf('what came back from a search'))
    expect(block).toContain('<MenuButton')
    expect(block).toContain('label="Where from…"')
    expect(block).toContain("label: 'Find one online'")
    expect(block).toContain("label: 'From a file on disk…'")
    expect(block).toContain("label: 'Write one from the audio'")
    expect(block).toContain("label: 'Write one from the audio, in English'")
    expect(block).toContain("label: 'Write one from the audio, as a file beside the film'")
    expect(block).not.toContain('<button disabled={!!busy} onClick={search}>')
  })
})
