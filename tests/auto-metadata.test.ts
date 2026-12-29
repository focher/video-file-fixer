/**
 * A repair that finds out what the file is, rather than stopping to ask.
 *
 * The sequence this replaces was: queue the file, watch it come back renamed
 * to exactly what it was called before, open Identify, search, pick, apply,
 * queue it again. Every step of that except the picking was work the app could
 * do, and the picking is only needed when there is something to pick between.
 *
 * So the two halves worth pinning are the two halves of that sentence. The
 * file has to be *offered* — a pattern that cannot be filled in used to leave
 * the file in Passed, where nobody had a reason to touch it. And the answer
 * has to be taken only when it is not a guess, because the old refusal was
 * right about one thing: an app that writes the wrong title into a file and
 * does not mention it is worse than an app that asks.
 */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { fileStatus } from '@shared/plex/facets.js'
import { guessedTags, kindOf, lookUpForRepair, wasFound } from '@shared/plex/auto-metadata.js'
import { askFor } from '@shared/plex/bulk-metadata.js'
import type { MetadataSession } from '@shared/metadata/service.js'
import type { MetadataMatch } from '@shared/metadata/providers/types.js'
import type { AppSettings, MediaFile } from '@shared/types.js'
import { RepairRunner } from '@shared/plex/runner.js'
import { buildDiagnosticsReport, buildJobReport } from '@shared/report.js'
import { TVDB_CREDIT_LINE } from '@shared/metadata/credit.js'
import { mainAudio, mp4, video } from './fixtures.js'
import { localHost } from './node-host.js'

function settings(patch: Partial<AppSettings> = {}): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    outputPlacement: 'in-place',
    movieTemplate: '{title} ({year})',
    episodeTemplate: '{show} - S{season}E{episode} - {title}',
    ...patch
  }
}

/** A file with nothing wrong with it but what it does not say about itself. */
function untagged(fileName: string, tags: Record<string, string> = {}): MediaFile {
  return mp4([video({ language: 'eng' }), mainAudio({ index: 1, codec: 'aac', language: 'eng' })], {
    faststart: true,
    path: `/library/Movies/${fileName}`,
    fileName,
    tags
  })
}

const RELEASE = 'Dune.2021.1080p.WEB-DL.x264-GROUP.mp4'

function match(over: Partial<MetadataMatch> = {}): MetadataMatch {
  return {
    provider: 'tmdb',
    kind: 'movie',
    id: '438631',
    title: 'Dune',
    year: '2021',
    ...over
  } as MetadataMatch
}

/** A service that answers with exactly what it is handed. */
function service(matches: MetadataMatch[]): MetadataSession {
  return {
    lookUp: async () => ({ provider: 'tmdb', matches }),
    fillIn: async (one: MetadataMatch) => one,
    tellTheLibrary: async () => undefined,
    forget: () => undefined
  } as unknown as MetadataSession
}

describe('a file the pattern cannot name yet', () => {
  it('says so, rather than passing in silence', () => {
    const result = analyzeFile(untagged(RELEASE), settings())
    expect(result.findings.map((one) => one.code)).toContain('naming-needs-lookup')
  })

  /* Passed is where a file nobody need touch goes, and this one needs touching. */
  it('shows as fixable, so there is a way to act on it', () => {
    expect(fileStatus(analyzeFile(untagged(RELEASE), settings()))).toBe('fixable')
  })

  it('asks the plan for a lookup, and for no rewriting', () => {
    const plan = analyzeFile(untagged(RELEASE), settings()).plan
    expect(plan.lookup).toBe(true)
    // The whole point of the repair asking for no strategy: identifying a
    // file is not a reason to copy forty gigabytes of it.
    expect(plan.strategy).toBe('none')
  })

  /*
   * The line between this and a row against half a library. A library of
   * correctly named films that carry no tags is an ordinary library.
   */
  it('stays quiet about a file whose name the lookup would arrive back at', () => {
    const result = analyzeFile(untagged('Dune (2021).mp4'), settings())
    expect(result.findings.map((one) => one.code)).not.toContain('naming-needs-lookup')
    expect(result.plan.lookup).toBeUndefined()
    expect(fileStatus(result)).toBe('passed')
  })

  /*
   * An episode pattern is filled from numbers, and nothing in this name has
   * any. There is no question to ask, so none is asked and nothing is offered
   * — the file needs a person, and Edit metadata is where that happens.
   */
  it('stays quiet when the file name has posed no question', () => {
    const file = untagged('clip.mp4', { show: 'Barry', season_number: '1', episode_sort: '8' })
    expect(kindOf(file)).toBe('tv')
    const result = analyzeFile(file, settings())
    expect(result.findings.map((one) => one.code)).not.toContain('naming-needs-lookup')
  })

  it('stays quiet when no pattern is set, because then names are left alone', () => {
    const result = analyzeFile(untagged(RELEASE), settings({ movieTemplate: '', episodeTemplate: '' }))
    expect(result.findings.map((one) => one.code)).not.toContain('naming-needs-lookup')
  })

  /* A misspelled token is not mended by knowing what the film is. */
  it('stays quiet about a pattern that is wrong rather than unfilled', () => {
    const result = analyzeFile(untagged(RELEASE), settings({ movieTemplate: '{titel} ({year})' }))
    expect(result.findings.map((one) => one.code)).not.toContain('naming-needs-lookup')
  })

  it('says nothing once the file says what it is', () => {
    const result = analyzeFile(untagged(RELEASE, { title: 'Dune', date: '2021-09-15' }), settings())
    expect(result.findings.map((one) => one.code)).not.toContain('naming-needs-lookup')
    // And the ordinary rename takes over, which is the point of the lookup.
    expect(result.plan.rename?.to).toBe('Dune (2021).mp4')
  })

  /* An episode has its own pattern and its own guess. */
  it('offers it for an episode too', () => {
    const result = analyzeFile(untagged('barry.s01e08.1080p-GROUP.mp4'), settings())
    expect(result.findings.map((one) => one.code)).toContain('naming-needs-lookup')
    expect(kindOf(untagged('barry.s01e08.1080p-GROUP.mp4'))).toBe('tv')
  })
})

describe('what the file name alone suggests', () => {
  it('reads a film title and year out of a release name', () => {
    expect(guessedTags(askFor(untagged(RELEASE), 'movie'))).toEqual({ title: 'Dune', date: '2021' })
  })

  it('reads a series and its numbers', () => {
    expect(guessedTags(askFor(untagged('barry.s01e08.mp4'), 'tv'))).toMatchObject({
      // As the name wrote it: the question is the file name's, not ours.
      show: 'barry',
      season_number: '1',
      episode_sort: '8'
    })
  })
})

describe('taking the answer, or declining to', () => {
  it('takes a single result whose year agrees with the name', async () => {
    const outcome = await lookUpForRepair(untagged(RELEASE), service([match()]), 'movie')
    expect(wasFound(outcome)).toBe(true)
    if (!wasFound(outcome)) return
    expect(outcome.label).toContain('Dune')
    expect(outcome.tags.title).toBe('Dune')
  })

  /*
   * The old objection, still honoured: two films, no year to choose between
   * them, and the app writes neither.
   */
  it('writes nothing when the year disagrees', async () => {
    const outcome = await lookUpForRepair(untagged(RELEASE), service([match({ year: '1984' })]), 'movie')
    expect(wasFound(outcome)).toBe(false)
    if (wasFound(outcome)) return
    expect(outcome.problem).toContain('2021')
    // Named, so that a person can see it was close and decide for themselves.
    expect(outcome.problem).toContain('Dune')
    expect(outcome.problem).toContain('Edit metadata')
  })

  it('writes nothing when nothing was found', async () => {
    const outcome = await lookUpForRepair(untagged(RELEASE), service([]), 'movie')
    expect(wasFound(outcome)).toBe(false)
    if (wasFound(outcome)) return
    expect(outcome.problem).toContain('Dune')
  })

  /* A match the service made against the file itself is not a guess at all. */
  it('takes a path match even when the name disagrees with it', async () => {
    const outcome = await lookUpForRepair(
      untagged(RELEASE),
      service([match({ title: 'Dune: Part One', year: '1984', pathMatch: true })]),
      'movie'
    )
    expect(wasFound(outcome)).toBe(true)
    if (!wasFound(outcome)) return
    expect(outcome.why).toContain('where the file is')
  })

  it('does not reach the network when the name asks nothing', async () => {
    let asked = false
    const watching = {
      lookUp: async () => {
        asked = true
        return { provider: 'tmdb', matches: [] }
      },
      fillIn: async (one: MetadataMatch) => one,
      tellTheLibrary: async () => undefined,
      forget: () => undefined
    } as unknown as MetadataSession
    const outcome = await lookUpForRepair(untagged('x.mp4'), watching, 'tv')
    expect(asked).toBe(false)
    expect(wasFound(outcome)).toBe(false)
  })
})

/*
 * What the job says about a lookup it did not do itself.
 *
 * The search happens on the way into the queue — it has to, because the name
 * is worked out from what it finds — so without this the job would have no
 * account of the most consequential thing that happened to it.
 */
describe('the job’s account of the lookup', () => {
  function runner(): RepairRunner {
    return new RepairRunner(
      { ffmpegPath: '/bin/false', ffprobePath: '/bin/false' },
      1,
      () => undefined,
      localHost()
    )
  }

  it('records what was matched and on what grounds', () => {
    const job = runner().enqueue({
      result: analyzeFile(untagged(RELEASE), settings()),
      settings: settings(),
      mode: 'report',
      lookup: { found: true, label: 'Dune (2021)', why: 'the year agreed', asked: RELEASE, match: match() }
    })
    const line = job.log.find((one) => one.text.startsWith('Identified as'))
    expect(line?.text).toContain('Dune (2021)')
    expect(line?.detail).toContain('the year agreed')
  })

  /*
   * The licence term, on the one path that opens no screen.
   *
   * A repair that identifies its own file shows TheTVDB's answer — the
   * series, the numbers and the episode's own title — in the first line of
   * its log, and the person who ran it opens no dialog, no Arrivals row and
   * no Settings page. The log is also copied to the clipboard and written
   * into report files, which is why the attribution is in the entry's text
   * and not only in the panel drawing it: `Job.creditsTvdb` is what the
   * panel hangs its linked copy off.
   */
  it('credits TheTVDB in the log entry that shows its answer, and marks the job', () => {
    const job = runner().enqueue({
      result: analyzeFile(untagged(RELEASE), settings()),
      settings: settings(),
      mode: 'report',
      lookup: {
        found: true,
        label: 'Dark S1E3 — Past and Present',
        why: 'the year agreed',
        asked: RELEASE,
        match: match({ provider: 'tvdb', kind: 'tv', id: '70523', title: 'Dark' })
      }
    })
    const line = job.log.find((one) => one.text.startsWith('Identified as'))
    expect(line?.detail).toContain('TheTVDB.com')
    // Text, because a report file and a clipboard cannot hold an anchor: the
    // address itself is what "a direct link" has to mean here.
    expect(line?.detail).toContain('https://thetvdb.com')
    expect(line?.detail).toContain('Please consider adding missing information or subscribing.')
    expect(job.creditsTvdb).toBe(true)
    // And the report that can be saved out of the panel carries it too.
    expect(buildJobReport({ job, settings: settings() })).toContain('https://thetvdb.com')
  })

  /*
   * The same debt on the route that has no lookup note at all.
   *
   * Arrivals does its own searching before a job exists and hands the runner
   * the answer on the edit the plan was built from — so a series identified
   * by TheTVDB reached the queue, the clipboard and a saved report with its
   * name in the target path and nothing to say where that name came from.
   * The question is asked of both places an answer can arrive from, and the
   * line goes into the only entry this path has.
   */
  it('credits TheTVDB for an answer carried on the edit, where there is no lookup note', () => {
    const job = runner().enqueue({
      result: analyzeFile(untagged(RELEASE), settings()),
      settings: settings(),
      mode: 'report',
      edits: { match: match({ provider: 'tvdb', kind: 'tv', id: '70523', title: 'Dark' }) }
    })

    expect(job.creditsTvdb).toBe(true)
    const queued = job.log.find((one) => one.text.startsWith('Queued'))
    expect(queued?.detail).toContain('https://thetvdb.com')
    expect(queued?.detail).toContain('Please consider adding missing information or subscribing.')
    // Once, not once per entry: a licence line printed twice reads as a bug.
    expect(job.log.filter((one) => one.detail?.includes('thetvdb.com'))).toHaveLength(1)
  })

  it('leaves the queued entry alone when the edit came from somewhere else', () => {
    const job = runner().enqueue({
      result: analyzeFile(untagged(RELEASE), settings()),
      settings: settings(),
      mode: 'report',
      edits: { match: match() }
    })
    expect(job.creditsTvdb).toBeUndefined()
    expect(job.log.find((one) => one.text.startsWith('Queued'))?.detail).not.toContain('TheTVDB')
  })

  /*
   * And where both exist the line is written once, beside the entry that
   * names the answer rather than beside the one that only shows its effect.
   */
  it('puts the line in the entry that names the match when a lookup note is there too', () => {
    const tvdb = match({ provider: 'tvdb', kind: 'tv', id: '70523', title: 'Dark' })
    const job = runner().enqueue({
      result: analyzeFile(untagged(RELEASE), settings()),
      settings: settings(),
      mode: 'report',
      lookup: { found: true, label: 'Dark S1E3', why: 'the year agreed', asked: RELEASE, match: tvdb },
      edits: { match: tvdb }
    })

    expect(job.log.filter((one) => one.detail?.includes('thetvdb.com'))).toHaveLength(1)
    expect(job.log.find((one) => one.text.startsWith('Identified as'))?.detail).toContain('thetvdb.com')
    expect(job.log.find((one) => one.text.startsWith('Queued'))?.detail).not.toContain('thetvdb.com')
  })

  /*
   * The two halves of the credit meeting, which neither side's own tests see.
   *
   * The diagnostics report trims a failed step's detail and puts the line
   * back when the trim dropped it — by matching the line exactly, on its own
   * line. That holds only while the runner keeps writing it that way, and
   * the report's tests build their fixture by hand. So this one takes a real
   * detail from a real `enqueue` and sends it through the real report: an
   * indent, a prefix or a second sentence on that line, and nothing else in
   * the suite would notice the attribution had stopped being restored.
   */
  it('writes a detail the diagnostics report can still find the credit in', () => {
    const queued = runner().enqueue({
      result: analyzeFile(untagged(RELEASE), settings()),
      settings: settings(),
      mode: 'report',
      edits: { match: match({ provider: 'tvdb', kind: 'tv', id: '70523', title: 'Dark' }) }
    })
    // Longer than the trim, which is the case that needs the restoration:
    // the queued detail is already past it and anything added would be too.
    expect(queued.log[0]?.detail?.split('\n').length).toBeGreaterThan(6)

    const text = buildDiagnosticsReport({ jobs: [{ ...queued, state: 'failed' }], trace: false })
    // Indented, so this is the restored copy inside the step's detail and
    // not the document-wide credit that the same job also earns.
    expect(text).toContain(`        ${TVDB_CREDIT_LINE}`)
  })

  /*
   * The other half of the same question. A job that owes nothing keeps the
   * entry it always had, so a credit appended unconditionally — which would
   * pass the test above — fails here.
   */
  it('says nothing about TheTVDB when the answer came from somewhere else', () => {
    const job = runner().enqueue({
      result: analyzeFile(untagged(RELEASE), settings()),
      settings: settings(),
      mode: 'report',
      lookup: { found: true, label: 'Dune (2021)', why: 'the year agreed', asked: RELEASE, match: match() }
    })
    const line = job.log.find((one) => one.text.startsWith('Identified as'))
    expect(line?.detail).toContain('Only an answer with nothing left to choose between')
    expect(line?.detail).not.toContain('TheTVDB')
    expect(job.creditsTvdb).toBeUndefined()
  })

  /*
   * The discouraging failure: the file cannot be named, the app knows exactly
   * why, and the one line the person reads used to be "already Plex-ready".
   */
  it('does not call a file it could not identify "nothing to do"', () => {
    const job = runner().enqueue({
      result: analyzeFile(untagged(RELEASE), settings()),
      settings: settings(),
      mode: 'safe-remux',
      lookup: { found: false, problem: 'Nothing matched “Dune”.', asked: RELEASE }
    })
    expect(job.state).toBe('skipped')
    expect(job.outcome).toBe('blocked')
    expect(job.message).not.toContain('Plex-ready')
    expect(job.message).toContain('could not be settled')
    expect(job.log.some((one) => one.detail?.includes('Nothing matched'))).toBe(true)
  })
})

/*
 * The sequencing, which is the half of the request that no unit test reaches:
 * the lookup has to happen before `enqueue`, and the file has to be analysed
 * again afterwards. Analysed once, the plan would carry the tags and name the
 * file from what it said before the search. This is the renderer, so it is
 * pinned by reading it — the same way the drag handling and the queue order
 * are.
 */
describe('where the lookup sits in the sequence', () => {
  const bridge = readFileSync(
    new URL('../src/renderer/src/bridge/tauri.ts', import.meta.url),
    'utf8'
  )

  it('looks the file up before it is queued, and analyses it again after', () => {
    const lookup = bridge.indexOf('lookUpForRepair(probed, session, kind)')
    const again = bridge.indexOf('analyzeFile(probed, settings, planEdits, environment.capabilities)')
    const queued = bridge.indexOf('active.enqueue({')
    expect(lookup).toBeGreaterThan(0)
    expect(again).toBeGreaterThan(lookup)
    expect(queued).toBeGreaterThan(again)
  })

  it('only searches when the plan asked it to', () => {
    expect(bridge).toContain('analysed.plan.lookup && !request.edits')
  })

  it('hands the job what the lookup settled', () => {
    expect(bridge).toMatch(/lookup: lookupNote/)
  })
})
