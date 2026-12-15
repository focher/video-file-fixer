/**
 * Saying how long a transcription took.
 *
 * Whisper on a film is the longest thing this app does — minutes on a GPU,
 * an hour on a laptop — and until now the screen said only that it was
 * happening. A bar that cannot be read for speed is indistinguishable from
 * one that has stopped, and when it finishes the one number anybody wants
 * afterwards is how long it ran.
 */

import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { formatStopwatch, formatTaken, remainingFrom } from '@shared/time.js'

const read = (path: string): Promise<string> => readFile(new URL(`../${path}`, import.meta.url), 'utf8')

describe('the stopwatch', () => {
  it('counts minutes and seconds, and hours only once there are any', () => {
    expect(formatStopwatch(0)).toBe('0:00')
    expect(formatStopwatch(9_000)).toBe('0:09')
    expect(formatStopwatch(72_000)).toBe('1:12')
    expect(formatStopwatch(3_600_000)).toBe('1:00:00')
    expect(formatStopwatch(3_852_000)).toBe('1:04:12')
  })

  it('does not run backwards from a clock that moved', () => {
    expect(formatStopwatch(-5_000)).toBe('0:00')
  })

  it('ticks only on whole seconds, so it never shows a second that has not finished', () => {
    expect(formatStopwatch(1_999)).toBe('0:01')
  })
})

describe('how long it took', () => {
  it('says seconds, then minutes, then hours', () => {
    expect(formatTaken(500)).toBe('under a second')
    expect(formatTaken(1_000)).toBe('1 second')
    expect(formatTaken(38_000)).toBe('38 seconds')
    expect(formatTaken(252_000)).toBe('4 min 12 s')
    expect(formatTaken(240_000)).toBe('4 min')
    expect(formatTaken(7_500_000)).toBe('2 h 5 min')
    expect(formatTaken(7_200_000)).toBe('2 h')
  })
})

describe('what is left of a run', () => {
  it('extrapolates from how far it has got', () => {
    // A quarter of the way in after one minute: three minutes to go.
    expect(remainingFrom(60_000, 0.25)).toBe(180_000)
  })

  it('says nothing until there is enough of a run to extrapolate from', () => {
    // The first moments are the model loading, and a figure read off those
    // would say four hours and then immediately say twenty minutes.
    expect(remainingFrom(2_000, 0.01)).toBeUndefined()
    expect(remainingFrom(60_000, undefined)).toBeUndefined()
  })

  it('says nothing once it is done', () => {
    expect(remainingFrom(60_000, 1)).toBeUndefined()
  })
})

describe('the subtitle screen', () => {
  it('starts a clock when work starts, and counts from it', async () => {
    const source = await read('src/renderer/src/components/SubtitleDialog.tsx')
    expect(source).toContain('setBusy({ opId, what, step: what, startedAt: Date.now() })')
    expect(source).toContain('formatStopwatch(now - busy.startedAt)')
    expect(source).toContain('remainingFrom(now - busy.startedAt, busy.fraction)')
    // Ticking only while something is running.
    expect(source).toContain('if (!busy) return undefined')
    expect(source).toContain('setInterval(() => setNow(Date.now()), 1000)')
  })

  it('still times the work it runs itself — reading a track, checking the timing', async () => {
    const source = await read('src/renderer/src/components/SubtitleDialog.tsx')
    // The long two are queued now; what is left here is short, and the clock
    // is the same one.
    expect(source).toContain('const queue = (work: () => Promise<Job>): void =>')
  })

  it('tells the app when it started, so the bar can show the same clock', async () => {
    const source = await read('src/renderer/src/components/SubtitleDialog.tsx')
    expect(source).toContain('startedAt: busy.startedAt')
  })
})

describe('the bar it leaves on the main screen', () => {
  it('counts the same run while the screen is out of the way', async () => {
    const source = await read('src/renderer/src/App.tsx')
    expect(source).toContain('formatStopwatch(subtitleNow - subtitleBusy.startedAt)')
    expect(source).toContain('if (!subtitleBusy) return undefined')
  })
})

describe('a queued job, which is where the long work went', () => {
  it('shows a clock while it runs', async () => {
    const source = await read('src/renderer/src/components/JobsPanel.tsx')
    expect(source).toContain("job.kind === 'subtitle' && job.startedAt")
    expect(source).toContain('formatStopwatch(now - job.startedAt)')
  })

  it('keeps how long it took in the line it ends on', async () => {
    const source = await read('src/shared/plex/runner.ts')
    const task = source.slice(source.indexOf('enqueueTask(options: TaskJobOptions)'), source.indexOf('enqueue(options: EnqueueOptions)'))
    expect(task).toContain('const took = ran.startedAt ? ` in ${formatTaken(Date.now() - ran.startedAt)}` : \'\'')
    expect(task).toContain('const message = `${outcome.message}${took}`')
  })
})
