/**
 * Showing the picture a file carries.
 *
 * Nine tasks put artwork *into* files; this is the one that shows it. The
 * rules it has to keep are cheap to state and easy to break by accident, so
 * they are pinned here rather than left to a reviewer's memory:
 *
 * - **One header read, and nothing else.** Opening a pane must not set off the
 *   source ladder — no folder scan over SMB, no TMDB round trip. The bridge
 *   call is `readEmbeddedArtwork` and only `readEmbeddedArtwork`, which picks
 *   the reader the container calls for and does no more than it would have.
 * - **Never from a list row.** Two thousand files in the library table means
 *   two thousand header reads to paint one column, which is not worth it. The
 *   detail pane is where somebody is looking at one file.
 * - **The object URL is released.** `URL.createObjectURL` hands out a
 *   document-lifetime reference to the blob; these panes are clicked
 *   constantly, so one that is never revoked is a leak per click. The test
 *   below asserts the revoke sits *in the cleanup of the effect that made it*,
 *   because a call in the right file and the wrong place reads the same to a
 *   grep and leaks just as badly.
 *
 * These are source assertions, which is the house pattern for the renderer:
 * Vitest runs `environment: 'node'` over `tests/**\/*.test.ts`, so there is no
 * DOM to mount a component in. See `tests/lookup-kind.test.ts`.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

const bridge = read('../src/renderer/src/bridge/tauri.ts')
const preview = read('../src/renderer/src/bridge/preview.ts')
const app = read('../src/renderer/src/App.tsx')
const artwork = read('../src/renderer/src/components/Artwork.tsx')
const fileDetail = read('../src/renderer/src/components/FileDetail.tsx')
const intake = read('../src/renderer/src/components/IntakePanel.tsx')
const metadata = read('../src/renderer/src/components/MetadataDialog.tsx')
const bulk = read('../src/renderer/src/components/BulkMetadataDialog.tsx')
const results = read('../src/renderer/src/components/ResultsTable.tsx')
const styles = read('../src/renderer/src/styles.css')

/**
 * The whole `useEffect(…)` call containing `needle`, parentheses matched.
 *
 * Reaching for the text of one effect rather than the whole file is what lets
 * the revoke test say *where* the call is, which is the only thing that makes
 * it a test of the leak rather than a test of the spelling.
 */
function effectAround(source: string, needle: string): string {
  const at = source.indexOf(needle)
  expect(at, `expected to find ${needle}`).toBeGreaterThan(-1)
  const start = source.lastIndexOf('useEffect(', at)
  expect(start, `expected ${needle} to sit inside a useEffect`).toBeGreaterThan(-1)
  let depth = 0
  for (let index = start; index < source.length; index++) {
    if (source[index] === '(') depth++
    else if (source[index] === ')') {
      depth--
      if (depth === 0) return source.slice(start, index + 1)
    }
  }
  throw new Error(`unterminated useEffect around ${needle}`)
}

describe('showing the artwork a file carries', () => {
  it('offers the artwork read on the bridge, and in the preview harness', () => {
    // In the metadata block, as the plan's interface says, so
    // `VideoFileFixerApi` picks the type up with no declaration to keep in step.
    const block = bridge.slice(bridge.indexOf('    metadata: {'))
    expect(block).toMatch(/artwork: async \(path: string\): Promise<Artwork \| undefined>/)
    expect(bridge).toMatch(/import type \{ Artwork \}/)
    expect(bridge).toMatch(/readEmbeddedArtwork/)

    // The harness has no machine behind it, so it answers "no picture" rather
    // than throwing the way an unstubbed call does.
    expect(preview).toMatch(/artwork: async \(\): Promise<undefined> => undefined/)
  })

  it('reads one header and never the ladder', () => {
    const call = bridge.slice(
      bridge.indexOf('artwork: async (path: string)'),
      bridge.indexOf('subtitles: {')
    )
    expect(call).toContain('readEmbeddedArtwork(path, host)')
    // The container-blind reader, not the MP4 one: asking `readArtwork`
    // directly is what drew the empty slot for every MKV in the library.
    expect(call).not.toMatch(/[^d]readArtwork\(/)
    // The ladder scans a folder and asks themoviedb.org. Neither belongs
    // behind a click on a row.
    expect(call).not.toContain('artworkFinder')
    expect(call).not.toContain('tmdbImages')
    expect(call).not.toContain('artworkProviders')
    expect(call).not.toContain('host.list')
  })

  it('shows it in the file detail pane', () => {
    // The host call is the app's; the pane is presentation and takes bytes.
    expect(app).toMatch(/window\.videofilefixer\.metadata\.artwork\(/)
    expect(app).toMatch(/artwork=\{openArtwork\}/)
    expect(fileDetail).toMatch(/artwork\?: ArtworkBytes/)
    expect(fileDetail).toMatch(/<Artwork /)
    expect(fileDetail).not.toMatch(/window\.videofilefixer\.metadata\.artwork/)
  })

  it('shows it in the arrivals detail pane', () => {
    expect(intake).toMatch(/window\.videofilefixer\.metadata\.artwork\(/)
    expect(intake).toMatch(/<Artwork /)
    // Only for the row that is open: the read is keyed to it, so a list of
    // sixty arrivals costs nothing until one is clicked.
    expect(intake).toMatch(/items\.find\(\(item\) => item\.id === open\)/)
    const effect = effectAround(intake, 'metadata.artwork(')
    expect(effect).toMatch(/\}, \[source, written\]\)$/)
  })

  it('shows it in both metadata dialogs', () => {
    expect(metadata).toMatch(/window\.videofilefixer\.metadata\.artwork\(/)
    expect(metadata).toMatch(/<Artwork /)
    expect(bulk).toMatch(/window\.videofilefixer\.metadata\.artwork\(/)
    expect(bulk).toMatch(/<Artwork /)
  })

  it('shows what is there beside what would be written', () => {
    // The arrival is the one screen where a second picture really is in hand:
    // the converted copy is a file on disk, so this is a second covr read and
    // not a guess at what the ladder would pick.
    const detail = intake.slice(intake.indexOf('intake-detail'))
    expect(detail).toMatch(/<ArtworkRow>/)
    expect(detail).toMatch(/label="What it carries now"/)
    expect(detail).toMatch(/What was written|What will be written/)
    expect(intake).toMatch(/artwork=\{art\.carries\}/)
    expect(intake).toMatch(/artwork=\{art\.written\}/)
  })

  it('never asks for artwork from a list row', () => {
    expect(results).not.toMatch(/artwork/i)
    // The arrivals table is the other list of two thousand things. Its rows
    // are the block above the detail, and they ask for nothing.
    const rows = intake.slice(intake.indexOf('<div className="results arrivals"'), intake.indexOf('intake-detail'))
    expect(rows).not.toMatch(/artwork/i)
  })

  it('releases the object URL when the pane changes', () => {
    const effect = effectAround(artwork, '= URL.createObjectURL(')
    const made = /const (\w+) = URL\.createObjectURL\(/.exec(effect)
    expect(made, 'the object URL should be held in a const the cleanup can close over').not.toBeNull()
    const cleanupAt = effect.indexOf('return () =>')
    expect(cleanupAt, 'the effect should return a cleanup').toBeGreaterThan(-1)
    // Revoking anywhere but the cleanup either leaks or kills the live <img>.
    expect(effect.slice(0, cleanupAt)).not.toContain('revokeObjectURL')
    expect(effect.slice(cleanupAt)).toContain(`URL.revokeObjectURL(${made?.[1]})`)
    /*
     * And the cleanup has to run on every change of picture.
     *
     * An empty dependency array keeps the cleanup exactly where it is and
     * still leaks a blob per click: the effect runs once, and React only
     * calls the cleanup when the component unmounts, so every picture after
     * the first makes a URL that is never released — and shows the first
     * file's artwork besides.
     */
    expect(effect.trimEnd()).toMatch(/\}, \[artwork\]\)$/)
  })

  it('reads no artwork at all for a selection past the ceiling', () => {
    // Select-all has no ceiling of its own, and each row costs a stat and a
    // run of short range reads — over SSH in remote mode. Above the cap the
    // sweep does not start, rather than reading the first fifty of a thousand.
    expect(bulk).toMatch(/const ARTWORK_ROWS = \d+/)
    const cap = Number(/const ARTWORK_ROWS = (\d+)/.exec(bulk)?.[1])
    expect(cap).toBeGreaterThan(0)
    expect(cap).toBeLessThanOrEqual(50)

    const sweep = bulk.slice(bulk.indexOf('async function readCarriedArtwork'))
    const guard = sweep.indexOf('if (rows.length > ARTWORK_ROWS) return')
    expect(guard, 'the sweep should refuse a long selection').toBeGreaterThan(-1)
    // Before any reading, not after it.
    expect(guard).toBeLessThan(sweep.indexOf('eachInTurn'))
    expect(guard).toBeLessThan(sweep.indexOf('metadata.artwork('))
  })

  it('lays two pictures out side by side without stretching either', () => {
    const row = styles.slice(styles.indexOf('.artwork-row {'), styles.indexOf('.artwork-row {') + 220)
    expect(row).toMatch(/display: flex/)
    expect(row).toMatch(/flex-wrap: wrap/)
    const image = styles.slice(styles.indexOf('.artwork img {'), styles.indexOf('.artwork img {') + 220)
    expect(image).toMatch(/width: 120px/)
    expect(image).toMatch(/height: auto/)
  })
})

describe('saying where artwork comes from', () => {
  const settings = read('../src/renderer/src/components/SettingsPanel.tsx')

  /** The prose of the artwork hint, from its label to the end of the attribute. */
  const hint = (): string => {
    const at = settings.indexOf('label="Artwork"')
    expect(at, 'expected the Artwork field').toBeGreaterThan(-1)
    const from = settings.indexOf('hint="', at)
    return settings.slice(from, settings.indexOf('"\n', from + 6))
  }

  /** The `block-note` paragraphs of the metadata dialog that talk about artwork. */
  const notes = (): string[] =>
    [...metadata.matchAll(/<p className="block-note">([\s\S]*?)<\/p>/g)]
      .map((match) => match[1].replace(/\s+/g, ' ').trim())
      .filter((text) => /artwork|picture/i.test(text))

  it('does not name one database in the metadata dialog notes', () => {
    expect(notes()).toEqual([
      'Left unticked, the picture this file carries is kept as it is. Ticked, it is given one from the sources you ticked under Settings → Actions, in the order you put them in.',
      'This file carries no picture. Ticked, it is given one from the sources you ticked under Settings → Actions, in the order you put them in.',
      // The correction both of the above need once a picture has been
      // pasted in, and the one that must not name a database either.
      'The picture pasted in above is the one that will be written. Nothing is looked for in the folder or online while it is there.'
    ])
  })

  /*
   * And not an order either, which is the same defect one step out.
   *
   * These notes described the shipped ladder — the neighbours, then
   * online — which has not been a fact about this app since 0.8.10: the
   * order is a list somebody sets, and it can put Apple first or leave the
   * folder out altogether. A note naming an order is a sentence about
   * somebody else's configuration, and it is wrong for anybody who changed
   * theirs.
   */
  it('does not describe an order in them either', () => {
    // Or the regex stopped matching and this loop runs over nothing.
    expect(notes()).toHaveLength(3)
    for (const note of notes()) {
      expect(note, note).not.toMatch(/neighbours|next door|then online|when nobody is in/i)
    }
  })

  /*
   * And no promise about what a write costs, which is not this box's to
   * make: the line beside Save is `writeCost`, which asks the runner's own
   * question of the real settings. The note said "without copying the
   * film" under every setting, including the two that make it false — a
   * film on another machine, and repairs written anywhere but over the
   * original.
   */
  it('leaves what a write costs to the line that works it out', () => {
    // Same: an empty list passes every assertion in here.
    expect(notes()).toHaveLength(3)
    for (const note of notes()) {
      expect(note, note).not.toMatch(/copying the film|nothing is copied|copies the file/i)
    }
    expect(metadata, 'which is on the same screen, beside Save').toContain('{aloneCost}')
  })

  it('does not tell anyone artwork needs a key, since Apple needs none', () => {
    expect(hint()).toBe(
      'hint="Switches the automatic search for artwork on or off. Where it looks, and in what order, is the list below. The search leaves a file that already has artwork alone unless you ask for it to be replaced. A picture you paste in yourself on a file’s metadata screen is not held back by this setting.'
    )
    expect(hint()).not.toMatch(/needs the key/)
  })

  it('tells a keyless user the artwork list works for them anyway', () => {
    const at = settings.indexOf('label="Where artwork comes from"')
    expect(at, 'expected the artwork list field').toBeGreaterThan(-1)
    const from = settings.indexOf('hint="', at)
    const text = settings.slice(from, settings.indexOf('"\n', from + 6))
    expect(text).toContain('It all works without a key')
    // What a key buys is one more rung, never the feature: two of the five
    // sources need nothing at all. The two library managers want an address
    // as well as a key, which is why the sentence names both.
    expect(text).toContain('a library manager’s address and key')
    expect(text).toContain('one more place to look')
    expect(text).not.toMatch(/needs the key/)
  })

  it('does not say the ladder asks one service, in the comment above setIdentified', () => {
    const at = metadata.indexOf('setIdentified(full)')
    const comment = metadata.slice(metadata.lastIndexOf('/*', at), at)
    expect(comment.replace(/\s*\n\s*\*\s*/g, ' ')).toContain(
      "the artwork ladder asks for this film's poster by what it was identified as"
    )
    expect(comment).not.toMatch(/themoviedb/i)
  })

  it('still names TMDB where the API key is the subject', () => {
    // The key field is in Connections now, so that is what is counted: the
    // introduction, the field's own label and the pointer to where the key is issued.
    // A missing marker must fail, not widen the slice to the rest of the file.
    const from = settings.indexOf('export function ConnectionsSection')
    const to = settings.indexOf('<RemoteHost {...props} />', from)
    if (from === -1 || to === -1) throw new Error('the Connections section markers are not in SettingsPanel.tsx')
    const connections = settings.slice(from, to)
    expect(connections.match(/themoviedb\.org/g)!.length).toBe(3)
  })

  /*
   * The shape setting is a request, not a guarantee. `TARGET` in
   * `metadata/artwork.ts` is deliberately source-neutral — 2:3 is what a
   * tall poster *means*, and `pickImage` takes whichever candidate is
   * nearest it — so the ratio that actually arrives is whatever the service
   * that answered happens to serve. The label used to state the target as
   * though it were the answer: roughly right for a database serving 0.667,
   * and wrong by a wide margin for Apple's ~0.46.
   */
  it('does not promise a poster shape no service guarantees', () => {
    const options = settings.slice(settings.indexOf('value="poster"'), settings.indexOf('</select>', settings.indexOf('value="poster"')))
    expect(options).toContain('>Poster (tall)<')
    expect(options, 'a ratio nothing promises').not.toContain('2:3')
    expect(options, 'wide is 16:9 from every service asked, so it may say so').toContain('>Wide (16:9)<')

    const at = settings.indexOf('label="Shape to fetch"')
    expect(at, 'expected the shape field').toBeGreaterThan(-1)
    const from = settings.indexOf('hint="', at)
    const shapeHint = settings.slice(from, settings.indexOf('"\n', from + 6))
    expect(shapeHint).toContain('It is the shape asked for, not a promise')
    expect(shapeHint, 'and it says so without naming one service').not.toMatch(/apple|themoviedb/i)
  })
})
