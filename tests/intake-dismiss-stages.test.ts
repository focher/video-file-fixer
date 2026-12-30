/**
 * Which rows a dismissal rule reaches, and when a conversion writes one.
 *
 * Both of these were decided by a single condition each, and both conditions
 * were narrower than the feature they gated — in a way nothing failed on,
 * because the matcher had thorough tests and the seam had none.
 *
 * A rule used to fire only on a row still at `waiting`. Nobody writes a rule
 * for a programme they have not watched arrive, so by the time it is typed
 * the rows are **held** — and the feature appeared to do nothing, with no way
 * to tell a rule that did not match from a rule that was never asked.
 *
 * A conversion used to record the source as dealt with only when somebody had
 * asked for that conversion by hand. The automatic pass converts and holds
 * far more files than anybody does by hand, and for every one of them the
 * watch folder kept an untouched original with nothing recorded against it —
 * so the next restart offered it and converted it again.
 *
 * Nothing here probes anything, so none of it needs ffmpeg.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localHost } from './node-host.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { IntakeRun, type Dismissal, type IntakeDeps } from '@shared/intake/run.js'
import { canBeDismissedByRule, isDismissed, type IntakeStage } from '@shared/intake/types.js'
import type { IntakeItem } from '@shared/intake/types.js'
import type { AppSettings } from '@shared/types.js'
import type { HttpReply } from '@shared/providers/http.js'

let dir: string
let watch: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'videofilefixer-dismiss-stage-'))
  watch = join(dir, 'downloads')
  await mkdir(watch, { recursive: true })
})

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

function settings(patch: Partial<AppSettings> = {}): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    intakeEnabled: true,
    intakeWatchFolders: [watch],
    intakeMoviesRoot: join(dir, 'Movies'),
    intakeSeriesRoot: join(dir, 'TV Shows'),
    intakeQuietSeconds: 0,
    // Taken without anything claiming it, so the row advances past `waiting`
    // on its own and reaches the lookup — which nothing answers, so it holds.
    intakeTakeUnclaimed: true,
    ...patch
  }
}

const nothingAnswers = async (): Promise<HttpReply> => ({ status: 404, text: '{}' })

/**
 * A run whose settings can be changed under it, which is the case being
 * tested: somebody types a rule into Settings while the list is on screen.
 * `deps` is held by reference, so this is what the app does to it.
 */
function kitFor(appSettings: AppSettings): {
  run: IntakeRun
  deps: IntakeDeps
  items: () => IntakeItem[]
  dismissals: () => Dismissal[]
} {
  let saved: Dismissal[] = []
  const deps: IntakeDeps = {
    settings: appSettings,
    host: localHost(),
    ffprobePath: 'ffprobe-that-is-never-run',
    fetch: nothingAnswers,
    convert: () => undefined,
    onItems: () => undefined,
    onHandled: () => undefined,
    onDismissals: (entries) => {
      saved = [...entries]
    }
  }
  const run = new IntakeRun(deps)
  return { run, deps, items: () => run.items(), dismissals: () => saved }
}

/** Round until the row stops moving, which is three steps at the outside. */
async function settle(run: IntakeRun): Promise<void> {
  for (let i = 0; i < 4; i++) await run.round()
}

describe('a dismissal rule typed after the arrivals are already held', () => {
  it('takes the held rows, which is the only state anybody writes a rule in', async () => {
    await writeFile(join(watch, 'The.Daily.Show.2026.12.19.1080p.WEB.mkv'), 'not really a film')
    const kit = kitFor(settings())
    await settle(kit.run)

    const before = kit.items()[0]
    expect(before, 'the arrival is on the list').toBeDefined()
    expect(before!.stage, 'nothing could say what it is, so it is held').toBe('held')
    expect(isDismissed(before!), 'and nothing has dismissed it yet').toBe(false)

    // Somebody opens Settings and writes the rule.
    kit.deps.settings = settings({ intakeDismissPatterns: ['The Daily Show'] })
    await kit.run.round()

    const after = kit.items()[0]
    expect(isDismissed(after!), 'the rule reaches a held row').toBe(true)
    expect(after!.stage, 'and leaves it where it got to').toBe('held')
    expect(after!.log.at(-1)?.text, 'and says which rule did it').toContain('The Daily Show')
  })

  it('writes the dismissal down, so it survives a restart like any other', async () => {
    const path = join(watch, 'Jimmy.Kimmel.Live.2026.12.19.mkv')
    await writeFile(path, 'not really a film')
    const kit = kitFor(settings())
    await settle(kit.run)
    expect(kit.items()[0]!.stage).toBe('held')

    kit.deps.settings = settings({ intakeDismissPatterns: ['Kimmel'] })
    await kit.run.round()

    expect(kit.dismissals().map((entry) => entry.path)).toEqual([path])
  })

  it('still leaves alone what the rule does not name', async () => {
    await writeFile(join(watch, 'Heat.1995.2160p.UHD.BluRay.mkv'), 'not really a film')
    const kit = kitFor(settings({ intakeDismissPatterns: ['The Daily Show'] }))
    await settle(kit.run)

    expect(isDismissed(kit.items()[0]!)).toBe(false)
  })
})

/*
 * The stage gate on its own. The three in-flight stages cannot be reached
 * here without converting a real film, and they are the ones that must stay
 * refused — a rule typed mid-conversion would leave a part file nobody asked
 * for. So they are pinned against the predicate rather than against a run.
 */
describe('which stages a rule may take', () => {
  const taken: IntakeStage[] = ['waiting', 'identifying', 'held', 'failed']
  const refused: IntakeStage[] = ['converting', 'checking', 'placing', 'done']

  for (const stage of taken) {
    it(`takes a row at ${stage}`, () => {
      expect(canBeDismissedByRule(stage)).toBe(true)
    })
  }

  for (const stage of refused) {
    it(`leaves a row at ${stage} alone`, () => {
      expect(canBeDismissedByRule(stage)).toBe(false)
    })
  }
})

describe('a file held before anything was converted', () => {
  /*
   * The other half of `dealtWith`, and the reason it reads `writtenTo`
   * rather than the stage. A file nobody could name has nothing in the hold
   * folder and nothing has been done with it — dismissing it would hide the
   * one row that is genuinely waiting for a person.
   */
  it('is not dismissed, because nothing was converted and nothing was decided', async () => {
    await writeFile(join(watch, 'some.unidentifiable.release.mkv'), 'not really a film')
    const kit = kitFor(settings())
    await settle(kit.run)

    const item = kit.items()[0]
    expect(item!.stage, 'held for want of a name').toBe('held')
    expect(item!.writtenTo, 'with nothing written anywhere').toBeUndefined()
    expect(isDismissed(item!), 'so it keeps being offered').toBe(false)
    expect(kit.dismissals()).toEqual([])
  })
})
