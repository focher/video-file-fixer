/**
 * One naming pattern, for every file however it reached the library.
 *
 * Until 0.7.6 there were two. Settings → Output named what a repair wrote;
 * Settings → Watch folders had its own *Film names* and *Episode names*, and
 * those named arrivals. Nothing on either screen said the other existed, so a
 * file converted out of a watch folder came out under one pattern while the
 * naming rule — enabled, in the rules list, with its own description — was
 * describing the other. Turning a rule on and watching it not happen is worse
 * than not having the rule.
 *
 * The end-to-end proof is in `intake-run.test.ts`, which needs ffmpeg and is
 * skipped without it. These are the assertions that hold everywhere: the
 * wiring itself, read out of the source.
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { adviseProblem, nameFor } from '@shared/plex/naming.js'
import { placementFor } from '@shared/intake/place.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (file: string): Promise<string> => readFile(join(root, file), 'utf8')

describe('the one pattern', () => {
  it('is the only pair of naming settings there is', async () => {
    const types = await read('src/shared/types.ts')
    const defaults = await read('src/shared/defaults.ts')

    expect(types).toContain('movieTemplate: string')
    expect(types).not.toMatch(/intakeMovieTemplate|intakeEpisodeTemplate/)
    // Except in the migration, which has to name the keys it is reading.
    expect(defaults.slice(0, defaults.indexOf('export function withDefaults'))).not.toMatch(
      /intakeMovieTemplate|intakeEpisodeTemplate/
    )
    expect('intakeMovieTemplate' in DEFAULT_SETTINGS).toBe(false)
    expect('intakeEpisodeTemplate' in DEFAULT_SETTINGS).toBe(false)
  })

  it('is what the intake reads, everywhere it names something', async () => {
    const run = await read('src/shared/intake/run.ts')

    expect(run).not.toMatch(/intakeMovieTemplate|intakeEpisodeTemplate/)
    // Placement, which decides the folder and the stem.
    expect(run).toContain('templates: { movie: settings.movieTemplate, episode: settings.episodeTemplate }')
    // And the by-hand conversion, which names the file before it starts.
    expect(run).toContain('isEpisode ? settings.episodeTemplate : settings.movieTemplate')
  })

  /*
   * `resolveOutput` picks between the two patterns by reading the name the
   * download arrived under. By the time a file is being converted that is a
   * second opinion: the match has already said whether this is a film or an
   * episode, and the placement was worked out from it. Handing the conversion
   * one pattern under both names leaves it nothing to decide, so the file
   * cannot be placed under one and written under the other.
   */
  it('hands the conversion the pattern that was already settled', async () => {
    const run = await read('src/shared/intake/run.ts')
    const fn = run.slice(run.indexOf('function conversionSettings'))
    const body = fn.slice(0, fn.indexOf('\n}'))

    expect(body).toContain('template: string')
    expect(body).toContain('movieTemplate: template')
    expect(body).toContain('episodeTemplate: template')
  })

  it('no longer offers a second pair of boxes to set', async () => {
    const panel = await read('src/renderer/src/components/SettingsPanel.tsx')
    expect(panel).not.toMatch(/intakeMovieTemplate|intakeEpisodeTemplate/)
    expect(panel).not.toContain('label="Film names"')
    expect(panel).not.toContain('label="Episode names"')
  })

  /*
   * The intake only restarts its watcher when something it depends on
   * changes. It depends on these now, so a pattern changed in Settings has to
   * reach the next round rather than waiting for a restart.
   */
  it('restarts the watcher when the pattern changes', async () => {
    const bridge = await read('src/renderer/src/bridge/tauri.ts')
    const fn = bridge.slice(bridge.indexOf('function signatureOf'))
    const body = fn.slice(0, fn.indexOf('\n}'))

    expect(body).toContain('settings.movieTemplate')
    expect(body).toContain('settings.episodeTemplate')
  })
})

/*
 * Nothing is filed under a name that could not be worked out — that is the
 * rule the intake is built on. What was missing was the second half: what to
 * do about it, which is not the same answer twice.
 */
describe('what a held file is told to do about its name', () => {
  it('sends a file with an empty field to Identify', () => {
    expect(adviseProblem({ kind: 'empty', token: 'year' })).toContain('Identify')
  })

  it('sends a missing or broken pattern to Rules, where the naming patterns are', () => {
    for (const problem of [
      { kind: 'no-template' },
      { kind: 'no-tokens' },
      { kind: 'unknown', token: 'nonsense' },
      { kind: 'unusable' }
    ] as const) {
      expect(adviseProblem(problem), problem.kind).toContain('Rules')
      expect(adviseProblem(problem), problem.kind).not.toContain('Identify')
    }
  })

  it('reaches the reason a held arrival shows', () => {
    const held = placementFor({
      tags: { title: 'Dune' },
      sourceStem: 'dune.2021.1080p.x264-GROUP',
      roots: { movies: '/library/Movies', series: '/library/TV' },
      templates: { movie: '{title} ({year})', episode: '{show}' },
      isEpisode: false,
      join: (...parts: string[]) => parts.join('/'),
      isAbsolute: (path: string) => path.startsWith('/')
    })

    expect(held.kind).toBe('problem')
    if (held.kind !== 'problem') return
    // The film has a title and no date, so {year} has nothing behind it.
    expect(held.why).toContain('{year}')
    expect(held.why).toContain('dune.2021.1080p.x264-GROUP')
    expect(held.why).toContain('Identify')
  })

  it('still says nothing when the pattern fills in', () => {
    const named = nameFor('{title} ({year})', { title: 'Dune', date: '2021-09-15' }, 'dune.2021')
    expect(named.problem).toBeUndefined()
    expect(named.stem).toBe('Dune (2021)')
  })
})
