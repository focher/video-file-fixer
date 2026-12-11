import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { compareNames } from '@shared/natural-order.js'

const root = fileURLToPath(new URL('..', import.meta.url))

const sorted = (names: string[]): string[] => [...names].sort(compareNames)

describe('compareNames', () => {
  it('puts episode 10 after episode 9, not after episode 1', () => {
    expect(
      sorted([
        'Barney Miller - S01E10 - Hair.mkv',
        'Barney Miller - S01E02 - Graft.mkv',
        'Barney Miller - S01E09 - Vigilante.mkv',
        'Barney Miller - S01E01 - Ramon.mkv'
      ])
    ).toEqual([
      'Barney Miller - S01E01 - Ramon.mkv',
      'Barney Miller - S01E02 - Graft.mkv',
      'Barney Miller - S01E09 - Vigilante.mkv',
      'Barney Miller - S01E10 - Hair.mkv'
    ])
  })

  it('reads a number the same whether or not it is padded', () => {
    // The two spellings of a season are what the old ordering got wrong even
    // when the episodes within it were padded.
    expect(sorted(['Season 10', 'Season 2', 'Season 1', 'Season 9'])).toEqual([
      'Season 1',
      'Season 2',
      'Season 9',
      'Season 10'
    ])
    expect(sorted(['Show 1x10.mkv', 'Show 1x2.mkv', 'Show 1x9.mkv'])).toEqual([
      'Show 1x2.mkv',
      'Show 1x9.mkv',
      'Show 1x10.mkv'
    ])
  })

  it('reads the numbers inside a path, so Season 10 sorts after Season 9', () => {
    expect(
      sorted([
        '/TV/Barney Miller/Season 10/E01.mkv',
        '/TV/Barney Miller/Season 2/E01.mkv',
        '/TV/Barney Miller/Season 9/E01.mkv'
      ])
    ).toEqual([
      '/TV/Barney Miller/Season 2/E01.mkv',
      '/TV/Barney Miller/Season 9/E01.mkv',
      '/TV/Barney Miller/Season 10/E01.mkv'
    ])
  })

  it('sorts by every number in the name, not only the first', () => {
    expect(sorted(['S2E10.mkv', 'S10E2.mkv', 'S2E2.mkv', 'S10E10.mkv'])).toEqual([
      'S2E2.mkv',
      'S2E10.mkv',
      'S10E2.mkv',
      'S10E10.mkv'
    ])
  })

  it('keeps ordinary names in ordinary order', () => {
    expect(sorted(['Zulu.mp4', 'Alpha.mp4', 'Mike.mkv'])).toEqual(['Alpha.mp4', 'Mike.mkv', 'Zulu.mp4'])
  })

  it('says two identical names are the same, so a tie-break can take over', () => {
    expect(compareNames('Alien.mkv', 'Alien.mkv')).toBe(0)
  })

  it('is consistent in both directions', () => {
    expect(compareNames('E2.mkv', 'E10.mkv')).toBeLessThan(0)
    expect(compareNames('E10.mkv', 'E2.mkv')).toBeGreaterThan(0)
  })

  it('does not run out of precision on a number longer than a float', () => {
    // A release group's name can be a long run of digits; the collator reads
    // the whole run rather than parsing it into a number.
    expect(compareNames('x9999999999999999991.mkv', 'x9999999999999999992.mkv')).toBeLessThan(0)
  })
})

/*
 * The scanner sorts too, in Rust, and what it reports as it works is the
 * order a scan reads out. Sorting there bytewise meant the progress ran in a
 * different order from the list it produced. The Rust side has its own tests;
 * this is the one that runs in CI, which does not build the app to test it.
 */
describe('the scanner, which sorts the same names in Rust', () => {
  it('orders what it found the way the window will', async () => {
    const source = await readFile(join(root, 'src-tauri/src/host.rs'), 'utf8')
    expect(source).toContain('paths.sort_by(|a, b| natural::compare(a, b));')
    expect(source).not.toContain('paths.sort();')
  })

  it('still leaves the duplicates next to each other for `dedup`', async () => {
    const source = await readFile(join(root, 'src-tauri/src/natural.rs'), 'utf8')
    // Two names that are not the same name must never compare equal, or
    // `dedup` would be choosing which spelling of a path to keep.
    expect(source).toContain('.then_with(|| a.cmp(b))')
  })
})
