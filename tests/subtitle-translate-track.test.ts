/**
 * Translating a track that is already in the film.
 *
 * It was possible before and nobody would have found it: open the track,
 * scroll past everything that can be done to a loaded subtitle, then
 * translate. Opening a track is the app's business, not the user's — ticking
 * it and pressing Translate is the whole errand.
 *
 * And a translation is only ever added. Writing it over the track it was made
 * from would leave nothing to compare it against, which is the one thing
 * anybody wants when a machine has rewritten their subtitles.
 */

import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

const dialog = (): Promise<string> =>
  readFile(new URL('../src/renderer/src/components/SubtitleDialog.tsx', import.meta.url), 'utf8')

describe('translating a ticked track', () => {
  it('reads the track and translates it in one step, without an Open in between', async () => {
    const source = await dialog()
    const handler = source.slice(source.indexOf('const translatePicked'), source.indexOf('const translateIt'))
    expect(handler).toContain('api.readTrack(opId, file.path, index)')
    expect(handler).toContain('api.translate(opId, cues as Cue[], from, target)')
  })

  it('offers it from the tracks list, against the language picked there', async () => {
    const source = await dialog()
    const tracks = source.slice(source.indexOf('Tracks in this file'), source.indexOf('Add a subtitle'))
    expect(tracks).toContain('onClick={translatePicked}')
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

  it('keeps no claim on the track it came from, so saving cannot overwrite it', async () => {
    const source = await dialog()
    const handler = source.slice(source.indexOf('const translatePicked'), source.indexOf('const translateIt'))
    // `replaces` is what makes a save replace. A translation must not carry one.
    expect(handler).not.toContain('replaces:')
    expect(handler).toContain('translatedFrom: from')
  })
})

describe('what can be done with a translation', () => {
  it('writes it beside the original, never over it', async () => {
    const source = await dialog()
    const save = source.slice(source.indexOf('const save = ()'), source.indexOf('Write the subtitle out as a file'))
    expect(save).toContain('const replacing = loaded.replaces !== undefined && !loaded.translatedFrom')
  })

  it('offers exactly two things, and says so', async () => {
    const source = await dialog()
    expect(source).toContain("? 'Add as a new track'")
    expect(source).toContain("{loaded.translatedFrom ? 'Save as a new file…' : 'Save as a file…'}")
    expect(source).toContain('Those are the only two places a translation goes')
  })
})

describe('where a new subtitle comes from', () => {
  it('is one dropdown rather than a row of buttons', async () => {
    const source = await dialog()
    const block = source.slice(source.indexOf('Add a subtitle</h4>'), source.indexOf('what came back from a search'))
    expect(block).toContain('<MenuButton')
    expect(block).toContain("label=\"Where from…\"")
    // All four sources are still there, now as items.
    expect(block).toContain("label: 'Find one online'")
    expect(block).toContain("label: 'From a file on disk…'")
    expect(block).toContain("label: 'Write one from the audio'")
    expect(block).toContain("label: 'Write one from the audio, in English'")
    // And none of them is a loose button any more.
    expect(block).not.toContain('<button disabled={!!busy} onClick={search}>')
  })
})
