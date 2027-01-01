import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { buildDiagnosticsReport, buildFileReport, buildJobReport } from '@shared/report.js'
import { TVDB_CREDIT_LINE } from '@shared/metadata/credit.js'
import type { EnvironmentInfo, Job } from '@shared/types.js'
import type { IntakeItem } from '@shared/intake/types.js'
import { mainAudio, mkv, mp4, video } from './fixtures.js'

const result = analyzeFile(
  mkv([video({ language: 'eng' }), mainAudio({ index: 1, language: 'spa' })]),
  DEFAULT_SETTINGS
)

function job(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job-1',
    sourcePath: result.file.path,
    outputPath: '/out/Example.mp4',
    strategy: result.plan.strategy,
    mode: 'safe-remux',
    state: 'done',
    progress: { fraction: 1 },
    command: ['/usr/bin/ffmpeg', '-i', '/in/Example (2020).mkv', '-c', 'copy', '/out/Example.mp4'],
    startedAt: 1_000,
    finishedAt: 4_000,
    log: [
      { at: 1_000, level: 'info', text: 'Queued remux (stream copy)' },
      { at: 2_000, level: 'info', text: 'Running ffmpeg', detail: 'ffmpeg -i in.mkv out.mp4' },
      { at: 4_000, level: 'info', text: 'Done in 3.0s' }
    ],
    ...overrides
  }
}

describe('buildJobReport', () => {
  it('carries everything needed to diagnose a repair without the machine', () => {
    const text = buildJobReport({
      job: job(),
      result,
      environment: {
        ready: true,
        ffmpegPath: '/app/bin/ffmpeg',
        ffprobePath: '/app/bin/ffprobe',
        ffmpegSource: 'bundled',
        ffprobeSource: 'bundled',
        capabilities: {
          platform: 'linux',
          available: ['h264_nvenc', 'hevc_nvenc'],
          nvenc: true,
          qsv: false,
          amf: false,
          libplacebo: false,
          videotoolbox: false
        }
      },
      appVersion: '0.1.1',
      platform: 'macOS'
    })

    expect(text).toContain('0.1.1')
    expect(text).toContain('/app/bin/ffmpeg')
    expect(text).toContain('hw encode  nvenc')
    expect(text).toContain('libplacebo no')
    expect(text).toContain('h264_nvenc')
    // The source layout, so stream indexes in the command mean something.
    expect(text).toContain(result.file.path)
    expect(text).toContain('video')
    // Why it acted.
    for (const finding of result.findings) expect(text).toContain(finding.title)
    // What it ran, quoted so it can be pasted back into a shell.
    expect(text).toContain('"/in/Example (2020).mkv"')
    // What happened.
    expect(text).toContain('Queued remux (stream copy)')
    expect(text).toContain('Done in 3.0s')
    expect(text).toContain('ffmpeg -i in.mkv out.mp4')
  })

  it('times each step from the start of the job', () => {
    const text = buildJobReport({ job: job(), result })
    expect(text).toMatch(/0\.0s\s+Queued/)
    expect(text).toMatch(/1\.0s\s+Running ffmpeg/)
    expect(text).toMatch(/3\.0s\s+Done/)
  })

  it('marks failures so they stand out when skimming', () => {
    const text = buildJobReport({
      job: job({
        state: 'failed',
        message: 'ffmpeg exited with code 1',
        log: [
          { at: 1_000, level: 'info', text: 'Running ffmpeg' },
          { at: 2_000, level: 'error', text: 'ffmpeg exited with code 1', detail: 'Tag hvc1 incompatible' }
        ]
      }),
      result
    })

    expect(text).toContain('state      failed')
    expect(text).toContain('ERR  ffmpeg exited with code 1')
    expect(text).toContain('Tag hvc1 incompatible')
  })

  it('still produces a usable report when the analysis is gone', () => {
    const text = buildJobReport({ job: job() })
    expect(text).toContain('# Video File Fixer repair report')
    expect(text).toContain('Done in 3.0s')
    expect(text).not.toContain('## Findings')
  })
})

/*
 * The diagnostics report, which is the one surface that cuts a log entry down.
 *
 * A failed job's last eight entries go into it and each entry's detail is
 * trimmed, because eight untrimmed details in a row is a log file rather than
 * something a person reads. TheTVDB's attribution lives at the end of a
 * detail, and this report is pasted into bug threads and mails — so the trim
 * is the one place in the app where a licence line could vanish silently, by
 * nothing worse than somebody adding a line above it.
 */
describe('what the diagnostics report does with a long detail', () => {
  function failed(detail: string): string {
    return buildDiagnosticsReport({
      jobs: [job({ state: 'failed', log: [{ at: 1_000, level: 'info', text: 'Queued remux', detail }] })],
      trace: false
    })
  }

  /** A queued entry shaped like the runner's, with the credit past the cut. */
  const BEYOND =
    'source     /in/Dark - S01E03.mkv\n' +
    'target     /out/Dark - S01E03 - Past and Present.mp4\n' +
    'container  mkv -> mp4\n' +
    'mode       safe-remux\n' +
    'plan       a remux\n' +
    'naming     the pattern filled in\n' +
    `\n${TVDB_CREDIT_LINE}`

  it('keeps TheTVDB’s line when the cut would have dropped it', () => {
    const text = failed(BEYOND)
    // Indented, because that is how the step's own detail is printed: these
    // jobs carry no `creditsTvdb`, so the document-wide credit below cannot
    // be what is satisfying this.
    expect(text).toContain(`        ${TVDB_CREDIT_LINE}`)
    // What fitted above the credit is still there; the third test below is
    // where the trim itself is held to still being a trim.
    expect(text).toContain('naming     the pattern filled in')
  })

  it('does not print it a second time when it was inside the cut anyway', () => {
    const text = failed(`source     /in/x.mkv\ntarget     /out/x.mp4\nplan       a remux\n\n${TVDB_CREDIT_LINE}`)
    expect(text.split('Series and episode information is provided by')).toHaveLength(2)
  })

  it('trims a detail that owes nothing exactly as it always did', () => {
    const text = failed('one\ntwo\nthree\nfour\nfive\nsix\nseven')
    expect(text).toContain('        six')
    expect(text).not.toContain('        seven')
    expect(text).not.toContain('thetvdb.com')
  })
})

/*
 * The document's own attribution, which the trimmed details are only a belt to.
 *
 * The line printed for every repair carries `job.message`, and for the rename
 * an identified file produces that message is the new file name — on this
 * route, TheTVDB's series name and their episode's own title. The log details
 * that carry the attribution are printed for a *failed* job and nothing else,
 * so the ordinary case, a repair that worked, had their words in it and no
 * credit anywhere. Nor is there a backstop: this document embeds the About
 * text, and the unconditional credit on that screen is markup, which does not
 * travel into a file somebody pastes into a mail.
 */
describe('what the diagnostics report says about where its file names came from', () => {
  it('credits TheTVDB when a job it lists was identified by them, failure or not', () => {
    const text = buildDiagnosticsReport({
      jobs: [job({ state: 'done', message: 'renamed to Dark - S01E03 - Past and Present.mp4', creditsTvdb: true })],
      trace: false
    })

    // The words being credited, and the credit, in a document with no
    // failure in it and therefore no log detail printed at all.
    expect(text).toContain('renamed to Dark - S01E03 - Past and Present.mp4')
    expect(text).not.toContain('Last steps:')
    expect(text).toContain(TVDB_CREDIT_LINE)
  })

  it('says nothing about them when nothing in the report is theirs', () => {
    const text = buildDiagnosticsReport({ jobs: [job({ state: 'done' }), job({ state: 'failed' })], trace: false })
    expect(text).not.toContain('thetvdb.com')
  })

  it('prints it once for a session full of their answers', () => {
    const credited = job({ state: 'done', creditsTvdb: true })
    const text = buildDiagnosticsReport({ jobs: [credited, credited, job({ state: 'done' })], trace: false })
    expect(text.split('Series and episode information is provided by')).toHaveLength(2)
  })
})

describe('buildFileReport', () => {
  it('explains a file that passed, which is the hard case', () => {
    // A clean file tells you nothing on its own: whether it should have been
    // flagged depends on the settings, so the report has to carry them.
    const clean = analyzeFile(mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })]), {
      ...DEFAULT_SETTINGS,
      allowHevc: true,
      maxH264Level: 41
    })
    expect(clean.verdict).toBe('ok')

    const text = buildFileReport({ result: clean, settings: { ...DEFAULT_SETTINGS, allowHevc: true } })

    expect(text).toContain('verdict    ok')
    // The tracks it looked at, so "nothing found" can be checked rather than trusted.
    expect(text).toContain('Streams:')
    expect(text).toContain('video')
    expect(text).toContain('audio')
    // And the settings behind the verdict.
    expect(text).toContain('HEVC not warned   true')
    expect(text).toContain('final encoding    as-is')
    expect(text).toContain('target container  mp4')
    expect(text).toContain('(none)')
  })

  it('prints the preferred final encoding beside allowHevc, so a migrated user sees their real target', () => {
    const migrated = { ...DEFAULT_SETTINGS, allowHevc: false, preferredVideoEncoding: 'h264' as const }
    const text = buildFileReport({ result, settings: migrated })
    expect(text).toContain('HEVC not warned   false')
    expect(text).toContain('final encoding    h264')
  })

  it('lists the findings and the mode for a file that did not pass', () => {
    const text = buildFileReport({
      result,
      settings: DEFAULT_SETTINGS,
      mode: 'report',
      modeSource: 'set on /Media/Anime'
    })
    expect(text).toContain('mode       report (set on /Media/Anime)')
    expect(text).toContain('# Video File Fixer file report')
    expect(result.findings.length).toBeGreaterThan(0)
    for (const finding of result.findings) expect(text).toContain(finding.title)
  })

  it('works with no settings or environment to hand', () => {
    expect(() => buildFileReport({ result })).not.toThrow()
  })
})

describe('buildFileReport, the parts that answer the follow-up question', () => {
  const tagged = analyzeFile(
    mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], {
      faststart: true,
      tags: { title: 'Beverly Hills Cop', date: '1984-12-05T12:00:00Z' }
    }),
    DEFAULT_SETTINGS
  )
  const settings = { ...DEFAULT_SETTINGS, movieTemplate: '{title} ({date})' }

  it('prints the tags, which is where a wrong file name comes from', () => {
    const text = buildFileReport({ result: tagged, settings })
    expect(text).toContain('## Tags the file carries')
    expect(text).toContain('1984-12-05T12:00:00Z')
  })

  it('says what the naming pattern would call the file', () => {
    const text = buildFileReport({ result: tagged, settings })
    expect(text).toContain('## Naming')
    expect(text).toContain('{title} ({date})')
    expect(text).toContain('Beverly Hills Cop (1984-12-05)')
  })

  it('says so plainly when no pattern is set, rather than leaving it out', () => {
    // Explicitly cleared, which is the only way there is no pattern now: both
    // templates ship with a value, and an empty one is somebody's own answer.
    const text = buildFileReport({
      result: tagged,
      settings: { ...DEFAULT_SETTINGS, movieTemplate: '', episodeTemplate: '' }
    })
    expect(text).toContain('no naming pattern set')
  })

  it('carries the queue entry, so one paste covers the repair as well', () => {
    const text = buildFileReport({
      result: tagged,
      settings,
      job: job({ state: 'skipped', message: 'No repair fixes this — Dolby Vision profile 7' })
    })
    expect(text).toContain('## What the queue did with it')
    expect(text).toContain('state      skipped')
    expect(text).toContain('No repair fixes this')
    // The job's own log, not just its headline.
    expect(text).toContain('Queued remux (stream copy)')
  })

  it('leaves the queue section out when the file has never been through it', () => {
    expect(buildFileReport({ result: tagged, settings })).not.toContain('## What the queue did with it')
  })

  it('names the checks the user has switched off', () => {
    const text = buildFileReport({
      result: tagged,
      settings: { ...settings, disabledModules: ['check.video-dolby-vision'] }
    })
    expect(text).toContain('## Checks and repairs not at their defaults')
    expect(text).toContain('check.video-dolby-vision')
  })
})

/**
 * The fields a rename is decided from, in the report about the repair that
 * would have done the renaming.
 *
 * Left out until a file being renamed from a production code took two rounds
 * of guessing to pin down, because the report showed the name it produced and
 * none of the tags behind it.
 */
describe('what the job report says about naming', () => {
  const episode = (tags: Record<string, string>): Job => {
    const analysed = analyzeFile(
      mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], { tags }),
      DEFAULT_SETTINGS
    )
    return { ...job(), sourcePath: analysed.file.path }
  }

  const reportFor = (tags: Record<string, string>): string => {
    const analysed = analyzeFile(
      mp4([video({ language: 'eng' }), mainAudio({ index: 1, language: 'eng' })], { tags }),
      DEFAULT_SETTINGS
    )
    return buildJobReport({
      job: episode(tags),
      result: analysed,
      settings: { ...DEFAULT_SETTINGS, episodeTemplate: '{show} S{season}E{episode} - {title}' }
    })
  }

  it('lists the tags the file carries', () => {
    const text = reportFor({ show: 'English Teacher', season_number: '2', episode_id: '202', title: 'Trash' })
    expect(text).toContain('Tags the file carries')
    expect(text).toContain('episode_id')
    expect(text).toContain('202')
  })

  /* The whole point: which of the two tags the number came out of. */
  it('says the number came from the ID, and what that means', () => {
    const text = reportFor({ show: 'English Teacher', season_number: '2', episode_id: '202', title: 'Trash' })
    expect(text).toContain('episode number read as 202, from episode_id')
    expect(text).toContain('production code')
  })

  it('says so plainly when the number came from the right tag', () => {
    const text = reportFor({
      show: 'English Teacher',
      season_number: '2',
      episode_id: '202',
      episode_sort: '2',
      title: 'Trash'
    })
    expect(text).toContain('episode number read as 2, from episode_sort')
    expect(text).not.toContain('production code')
  })

  it('shows the name the pattern would give the file', () => {
    const text = reportFor({
      show: 'English Teacher',
      season_number: '2',
      episode_id: '202',
      episode_sort: '2',
      title: 'Trash'
    })
    expect(text).toContain('Naming')
    expect(text).toContain('English Teacher S2E2 - Trash')
  })

  it('leaves the naming section out when nothing passed the settings', () => {
    const analysed = analyzeFile(mp4([video(), mainAudio({ index: 1 })]), DEFAULT_SETTINGS)
    expect(buildJobReport({ job: job(), result: analysed })).not.toContain('\n## Naming\n')
  })
})

/**
 * The arrivals conveyor in the diagnostics bundle.
 *
 * Added because a bundle arrived from a machine that had done nothing else
 * for twelve hours. It could say the library had been scanned and that
 * nothing had been repaired; it could not say that one episode had been
 * sitting in the watch folder the entire time, which was the only fact in
 * the session worth having.
 */
describe('what the diagnostics report says about arrivals', () => {
  const NOW = Date.now()

  function arrival(overrides: Partial<IntakeItem> = {}): IntakeItem {
    return {
      id: 'in-1',
      sourcePath: 'Z:\\seedbox\\last.week.tonight.s13e30.1080p.web.h264-cakes.mkv',
      fileName: 'last.week.tonight.s13e30.1080p.web.h264-cakes.mkv',
      watchRoot: 'Z:\\seedbox',
      seenAt: NOW - 4 * 60 * 60 * 1000,
      stage: 'waiting',
      since: NOW - 4 * 60 * 60 * 1000,
      note: 'Still being written to',
      log: [{ at: NOW, level: 'info', text: 'Size changed since the last round' }],
      ...overrides
    }
  }

  function report(items: IntakeItem[]): string {
    return buildDiagnosticsReport({ jobs: [], arrivals: items, trace: false })
  }

  /*
   * The question the report could not answer.
   *
   * A user saw an arrival headed for `Z:\\Movies\\.videofilefixer-intake` with
   * their Output folder set somewhere else entirely, and asked whether that
   * was a bug. It is not — intake files under its own roots and ignores the
   * Output section on purpose — but nothing in the report said so, or said
   * what those roots were, so the answer needed the code rather than the
   * report. These four lines are what makes it answerable.
   */
  it('says where arrivals are filed, which is not where Output points', () => {
    const text = buildDiagnosticsReport({
      jobs: [],
      arrivals: [arrival()],
      trace: false,
      settings: {
        ...DEFAULT_SETTINGS,
        intakeMoviesRoot: 'Z:\\Movies',
        intakeSeriesRoot: 'Z:\\TV Shows',
        intakeHoldFolder: '',
        outputPlacement: 'output-dir',
        outputDirectory: 'C:\\Users\\USER\\Desktop\\New Media'
      }
    })
    expect(text).toContain('films      Z:\\Movies')
    expect(text).toContain('episodes   Z:\\TV Shows')
    expect(text).toContain('.videofilefixer-intake folder under the root above, never the Output folder')
    // The hold folder left empty says what happens instead of naming nothing.
    expect(text).toMatch(/hold {7}\(a \.videofilefixer-hold folder/)
  })

  it('says when films have nowhere to go, rather than printing an empty root', () => {
    const text = buildDiagnosticsReport({
      jobs: [],
      arrivals: [arrival()],
      trace: false,
      settings: { ...DEFAULT_SETTINGS, intakeMoviesRoot: '', intakeSeriesRoot: '' }
    })
    expect(text).toContain('films      (not set — films are held rather than placed)')
  })

  it('names the file, the folder and how long it has been stuck', () => {
    const text = report([arrival()])
    expect(text).toContain('## Arrivals (1)')
    expect(text).toContain('by stage   Waiting 1')
    expect(text).toContain('watch root Z:\\seedbox')
    expect(text).toContain('last.week.tonight.s13e30.1080p.web.h264-cakes.mkv')
    expect(text).toMatch(/Waiting for 4 h/)
    expect(text).toContain('Still being written to')
    // The note that would say why it never moved.
    expect(text).toContain('Size changed since the last round')
  })

  it('puts the one that has not moved above the ones that just arrived', () => {
    const text = report([
      arrival({ id: 'new', fileName: 'fresh.mkv', since: NOW - 1000, seenAt: NOW - 1000 }),
      arrival({ id: 'old', fileName: 'stuck.mkv' })
    ])
    expect(text.indexOf('stuck.mkv')).toBeLessThan(text.indexOf('fresh.mkv'))
  })

  it('says a row was dismissed rather than where it had got to', () => {
    expect(report([arrival({ dismissedAt: NOW })])).toContain('by stage   Dismissed 1')
  })

  it('gives the reasons a held file was held', () => {
    const text = report([arrival({ stage: 'held', heldFor: ['no English audio', 'DTS audio'] })])
    expect(text).toContain('held for no English audio; DTS audio')
  })

  it('says the conveyor is empty rather than going quiet about it', () => {
    // An empty list and no list at all are different answers: one is a
    // finding, the other is a report that does not carry the fact.
    const empty = buildDiagnosticsReport({ jobs: [], arrivals: [], trace: false })
    expect(empty).toContain('## Arrivals (0)')
    expect(empty).toContain('nothing is on the conveyor')
    expect(buildDiagnosticsReport({ jobs: [], trace: false })).not.toContain('## Arrivals')
  })

  it('caps the list rather than printing a whole night of them', () => {
    const many = Array.from({ length: 40 }, (_, i) =>
      arrival({ id: `in-${i}`, fileName: `film-${i}.mkv`, since: NOW - i * 1000 })
    )
    const text = report(many)
    expect(text).toContain('## Arrivals (40)')
    expect(text).toContain('(and 15 more)')
    // Oldest first, so the cap falls on the ones that only just turned up.
    expect(text).toContain('film-39.mkv')
    expect(text).not.toContain('film-14.mkv')
    expect(text.match(/^• /gm) ?? []).toHaveLength(25)
  })
})

/*
 * The one question people send a report about here is why a Dolby Vision
 * profile 5 file will not convert, and for a month the answer was a probe
 * that could never have succeeded — with nothing in the report to say so.
 */
describe('what the report says about libplacebo', () => {
  const environment = (libplacebo: boolean, libplaceboWhy?: string): EnvironmentInfo => ({
    ready: true,
    ffmpegPath: '/app/bin/ffmpeg',
    ffprobePath: '/app/bin/ffprobe',
    capabilities: {
      platform: 'win32',
      available: [],
      nvenc: false,
      qsv: false,
      amf: false,
      videotoolbox: false,
      libplacebo,
      libplaceboWhy
    }
  })

  it('gives the reason it could not run, when there is one', () => {
    const text = buildJobReport({
      job: job(),
      result,
      environment: environment(false, 'Invalid filter device video-file-fixer.'),
      appVersion: '1.0.2',
      platform: 'Windows'
    })
    expect(text).toContain('libplacebo no — Invalid filter device video-file-fixer.')
  })

  it('says yes without an explanation nobody needs', () => {
    const text = buildJobReport({
      job: job(),
      result,
      environment: environment(true),
      appVersion: '1.0.2',
      platform: 'Windows'
    })
    expect(text).toContain('libplacebo yes')
  })
})
