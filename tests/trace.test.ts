/**
 * The running account of what the app did.
 *
 * Two things matter here and the rest is formatting. A call that starts and
 * never comes back has to show up — that is the whole reason this exists, and
 * a log that only records completions would show a silence instead. And no
 * credential may ever reach it, because the report is written to be pasted
 * into a bug thread by someone who will not read it first.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import {
  begin,
  clearTrace,
  redact,
  safeUrl,
  setFact,
  shortRef,
  timed,
  trace,
  traceDropped,
  traceEntries,
  traceInFlight,
  traceReport,
  traceTotals
} from '../src/shared/trace.js'

beforeEach(() => clearTrace())

describe('what is written down', () => {
  it('keeps what happened, in order', () => {
    trace('queue', 'added')
    trace('job', 'started')
    expect(traceEntries().map((entry) => entry.text)).toEqual(['added', 'started'])
  })

  it('forgets the oldest entries rather than growing without limit', () => {
    for (let i = 0; i < 5000; i += 1) trace('ipc', `call ${i}`)
    expect(traceEntries().length).toBeLessThanOrEqual(4000)
    expect(traceDropped()).toBeGreaterThan(0)
    // The newest is still there: it is the old end that goes.
    expect(traceEntries().at(-1)?.text).toBe('call 4999')
  })

  it('says how many it forgot, so a truncated report does not look complete', () => {
    for (let i = 0; i < 5000; i += 1) trace('ipc', `call ${i}`)
    const report = traceReport().join('\n')
    expect(report).toMatch(/older ones forgotten/)
  })
})

describe('a call that has not come back', () => {
  it('appears while it is still running', () => {
    begin('ipc', 'host_read_range /Volumes/media/film.mp4')
    expect(traceInFlight()).toHaveLength(1)
    expect(traceInFlight()[0]?.text).toContain('host_read_range')
  })

  it('stops appearing once it finishes', () => {
    const done = begin('ipc', 'host_stat')
    done()
    expect(traceInFlight()).toHaveLength(0)
  })

  it('is the first thing the report says', () => {
    begin('job', 'checking whether the header can be edited in place', { ref: 'abc' })
    const report = traceReport()
    const flight = report.findIndex((line) => line.includes('Started and not finished'))
    const history = report.findIndex((line) => line.startsWith('Activity ('))
    expect(flight).toBeGreaterThanOrEqual(0)
    expect(flight).toBeLessThan(history)
    // Named in the section about what has not come back, not merely somewhere
    // in the thousand lines of history below it.
    const unfinished = report.slice(flight, history).join('\n')
    expect(unfinished).toContain('checking whether the header can be edited in place')
    expect(unfinished).toContain('[abc]')
  })

  it('says so plainly when everything came back', () => {
    const done = begin('ipc', 'host_stat')
    done()
    expect(traceReport().join('\n')).toContain('every call came back')
  })

  it('writes a start and an end, so a hang leaves a start behind', () => {
    const done = begin('ipc', 'host_read_range')
    expect(traceEntries().map((entry) => entry.text)).toEqual(['host_read_range …'])
    done()
    expect(traceEntries().map((entry) => entry.text)).toEqual(['host_read_range …', 'host_read_range'])
  })

  it('leaves out the start of a call that happens constantly, but still times it', () => {
    const done = begin('ipc', 'host_stat', { quiet: true })
    expect(traceEntries()).toHaveLength(0)
    // Still in flight, which is what matters when one of them wedges.
    expect(traceInFlight()).toHaveLength(1)
    done()
    expect(traceEntries().map((entry) => entry.text)).toEqual(['host_stat'])
    expect(traceEntries()[0]?.ms).toBeGreaterThanOrEqual(0)
  })

  it('records a failure as one, with the reason', async () => {
    await expect(
      timed('ipc', 'host_rename', () => Promise.reject(new Error('Permission denied')))
    ).rejects.toThrow('Permission denied')
    const last = traceEntries().at(-1)
    expect(last?.outcome).toBe('failed')
    expect(last?.detail).toBe('Permission denied')
  })

  it('does not end a call twice', () => {
    const done = begin('ipc', 'host_stat')
    done()
    done()
    expect(traceEntries().filter((entry) => entry.text === 'host_stat')).toHaveLength(1)
  })
})

describe('nothing secret reaches the clipboard', () => {
  it('hides anything that could be a credential, by the name of the field', () => {
    expect(redact('apiKey', 'abc123')).toBe('(hidden)')
    expect(redact('tmdbCredential', 'abc123')).toBe('(hidden)')
    expect(redact('Authorization', 'Bearer x')).toBe('(hidden)')
    expect(redact('password', 'hunter2')).toBe('(hidden)')
  })

  it('says a credential is unset rather than hiding nothing', () => {
    expect(redact('apiKey', '')).toBe('(unset)')
  })

  it('keeps ordinary values, which are the point', () => {
    expect(redact('path', '/Volumes/media/Films/Dune (2021).mkv')).toBe('/Volumes/media/Films/Dune (2021).mkv')
    expect(redact('offset', 4096)).toBe('4096')
  })

  it('throws away a query string, because that is where a key is passed', () => {
    expect(safeUrl('https://api.themoviedb.org/3/search/movie?api_key=secret&query=Dune')).toBe(
      'https://api.themoviedb.org/3/search/movie?…'
    )
    expect(safeUrl('http://192.168.1.4:7878/api/v3/movie')).toBe('http://192.168.1.4:7878/api/v3/movie')
  })
})

describe('reading the report', () => {
  it('puts the state of the queue at the top', () => {
    setFact('queue', '1 of 3 running, 5 waiting')
    expect(traceReport().join('\n')).toContain('1 of 3 running, 5 waiting')
  })

  it('shortens a job id to something that fits on a line', () => {
    expect(shortRef('0f9d2c71-3c2a-4a7e-9d1b-9a0d3a7f1c22')).toBe('0f9d2c71')
    expect(shortRef('short')).toBe('short')
  })

  it('totals up the calls, so a thousand slow reads read as one problem', () => {
    for (let i = 0; i < 3; i += 1) trace('ipc', 'host_read_range /a/b', { ms: 100 })
    trace('ipc', 'host_stat /a/b', { ms: 5 })
    const totals = traceTotals().join('\n')
    expect(totals).toContain('ipc host_read_range')
    // Three of them, 300ms between them, and ahead of the single quick stat.
    expect(totals.indexOf('host_read_range')).toBeLessThan(totals.indexOf('host_stat'))
    expect(totals).toMatch(/host_read_range\s+3/)
  })
})

/**
 * The two faults a twelve-hour diagnostics bundle showed.
 *
 * The app had been left watching a folder overnight. Every thirty seconds it
 * asked two services, scanned the folder, and stat'd the one episode sitting
 * in it — eight entries, forever. By morning 113,804 entries had been
 * written, 4,000 survived, and the 1,200 the report prints covered
 * seventy-five minutes of exactly that and nothing else. The library scan,
 * every repair and every error of the preceding twelve hours were gone, and
 * the timings table — which was counted by walking the survivors — described
 * the poll rather than the session.
 */
describe('a watch folder left running all night', () => {
  /** One round of the poll that filled the report: eight entries, cyclical. */
  function pollRound(): void {
    for (const service of ['radarr', 'sonarr']) {
      trace('ipc', `net_fetch GET https://${service}.example/api/v3/queue?…`)
      trace('ipc', `net_fetch GET https://${service}.example/api/v3/queue?…`, { ms: 10 })
    }
    trace('ipc', 'find_media roots=[1 items] recursive=true')
    trace('ipc', 'find_media roots=[1 items] recursive=true', { ms: 260 })
    trace('ipc', 'host_exists Z:\\seedbox', { ms: 2 })
    trace('ipc', 'host_stat Z:\\seedbox\\episode.mkv', { ms: 1 })
  }

  it('does not push the day out of the history', () => {
    trace('scan', 'library scan finished: 3218 files')
    for (let i = 0; i < 1500; i += 1) pollRound()

    // Twelve thousand calls, and the one line worth keeping is still there.
    expect(traceReport().join('\n')).toContain('library scan finished: 3218 files')
    // Eight repeating shapes stay eight lines, not twelve thousand.
    expect(traceEntries().length).toBeLessThan(20)
  })

  it('says how many times a folded line happened, and since when', () => {
    for (let i = 0; i < 150; i += 1) pollRound()
    const report = traceReport().join('\n')
    expect(report).toMatch(/host_exists Z:\\seedbox.*×150 since \d\d:\d\d:\d\d/)
    expect(report).toContain('repeats folded into them')
  })

  it('still counts every call in the timings, folded or forgotten', () => {
    for (let i = 0; i < 1500; i += 1) pollRound()
    const totals = traceTotals().join('\n')
    // 1500 scans at 260ms each: 6m30s, and the table has to say so even
    // though the history holds two lines about it.
    expect(totals).toMatch(/ipc find_media\s+1500\s+6m30s/)
    expect(totals).toMatch(/ipc net_fetch\s+3000/)
  })

  it('keeps the worst of a folded run rather than the last', () => {
    trace('ipc', 'host_stat /a/b', { ms: 2 })
    trace('ipc', 'host_stat /a/b', { ms: 4000 })
    trace('ipc', 'host_stat /a/b', { ms: 3 })
    const report = traceReport().join('\n')
    expect(report).toContain('4.0s worst  ×3')
  })
})

describe('what folding refuses to hide', () => {
  it('leaves two different files as two lines', () => {
    trace('ipc', 'host_stat /a/one.mkv', { ms: 40 })
    trace('ipc', 'host_stat /a/two.mkv', { ms: 40 })
    expect(traceEntries()).toHaveLength(2)
  })

  it('never folds a failure, because that is the line somebody came for', () => {
    for (let i = 0; i < 5; i += 1) {
      trace('ipc', 'net_fetch GET https://radarr.example/api?…', { ms: 9, outcome: 'failed' })
    }
    expect(traceEntries()).toHaveLength(5)
  })

  it('never folds a line that carries a detail of its own', () => {
    // Both directions. A detail is the one thing on a line that a count
    // cannot stand in for, so it neither absorbs a later line nor gets
    // absorbed into an earlier one that had nothing to say.
    for (let i = 0; i < 5; i += 1) trace('job', 'step', { ms: 1, detail: 'something particular' })
    expect(traceEntries()).toHaveLength(5)

    clearTrace()
    trace('job', 'step', { ms: 1 })
    trace('job', 'step', { ms: 1, detail: 'and then this happened' })
    expect(traceEntries()).toHaveLength(2)
    expect(traceReport().join('\n')).toContain('and then this happened')
  })

  it('stops folding once the app is doing something else', () => {
    // The same call twice, with a round of real work in between: far enough
    // apart that the second is history rather than a repeat.
    trace('ipc', 'host_stat /a/b', { ms: 1 })
    for (let i = 0; i < 40; i += 1) trace('job', `converting chunk ${i}`, { ms: 5 })
    trace('ipc', 'host_stat /a/b', { ms: 1 })
    const stats = traceEntries().filter((entry) => entry.text === 'host_stat /a/b')
    expect(stats).toHaveLength(2)
  })

  it('moves a folded line to the end, so the log stays a timeline', () => {
    trace('ipc', 'host_stat /a/b', { ms: 1 })
    trace('job', 'something else', { ms: 1 })
    trace('ipc', 'host_stat /a/b', { ms: 1 })
    expect(traceEntries().map((entry) => entry.text)).toEqual(['something else', 'host_stat /a/b'])
  })
})
