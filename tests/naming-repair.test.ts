/**
 * Offering a rename as a repair.
 *
 * The runner has always renamed a file to match the Output pattern when there
 * was nothing else to do to it — `onlyTheName`, a rename and not one byte
 * copied. Nothing ever reported it, so such a file sat in Passed, nobody had
 * a reason to queue it, and the rename never happened to anybody.
 *
 * The thing most worth pinning here is that there are now two places that
 * work out what a file should be called — the check, during analysis, and
 * `resolveOutput`, inside the runner — and they must never disagree. One
 * saying a file is misnamed and the other renaming it to something else would
 * be worse than not offering it at all.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localHost } from './node-host.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { fileStatus } from '@shared/plex/facets.js'
import { resolveOutput } from '@shared/plex/output.js'
import { probeFile } from '@shared/plex/probe.js'
import { summarizeReason } from '@shared/plex/reason.js'
import { RepairRunner } from '@shared/plex/runner.js'
import type { AppSettings, Job, MediaFile } from '@shared/types.js'
import { mainAudio, mkv, mp4, video } from './fixtures.js'

const execFileAsync = promisify(execFile)
function which(binary: string): string | undefined {
  for (const dir of [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin']) {
    if (dir && existsSync(join(dir, binary))) return join(dir, binary)
  }
  return undefined
}
const FFMPEG = which('ffmpeg')
const FFPROBE = which('ffprobe')

const PATTERN = '{show} - S{season}E{episode} - {title}'
const TAGS = { show: 'Barry', season_number: '1', episode_id: '8', episode_sort: '8', title: 'Know Your Truth' }

function settings(patch: Partial<AppSettings> = {}): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    outputPlacement: 'in-place',
    episodeTemplate: PATTERN,
    movieTemplate: '{title} ({year})',
    ...patch
  }
}

/** A file with nothing wrong with it but its name. */
function clean(fileName: string, tags: Record<string, string> = TAGS): MediaFile {
  return mp4([video({ language: 'eng' }), mainAudio({ index: 1, codec: 'aac', language: 'eng' })], {
    faststart: true,
    path: `/library/TV/Barry/${fileName}`,
    fileName,
    tags
  })
}

describe('a file whose name does not match the pattern', () => {
  it('is reported, and offered as a repair', () => {
    const result = analyzeFile(clean('barry.s01e08.1080p-GROUP.m4v'), settings())
    expect(result.findings.map((one) => one.code)).toContain('naming-mismatch')
    expect(result.plan.rename).toEqual({
      from: 'barry.s01e08.1080p-GROUP.m4v',
      to: 'Barry - S1E8 - Know Your Truth.m4v'
    })
  })

  /* It was landing in Passed, which is where a file nobody need touch goes. */
  it('shows as fixable rather than passed', () => {
    expect(fileStatus(analyzeFile(clean('barry.s01e08.1080p-GROUP.m4v'), settings()))).toBe('fixable')
  })

  /* The whole point: a rename must not become a rewrite. */
  it('asks for no work beyond the rename', () => {
    const result = analyzeFile(clean('barry.s01e08.1080p-GROUP.m4v'), settings())
    expect(result.plan.strategy).toBe('none')
    expect(result.plan.actions.map((one) => one.label)).toEqual(['Rename to “Barry - S1E8 - Know Your Truth.m4v”'])
  })

  it('counts the finding as answered, so the file is not called blocked', () => {
    const result = analyzeFile(clean('barry.s01e08.1080p-GROUP.m4v'), settings())
    expect(result.plan.unresolved.map((one) => one.code)).not.toContain('naming-mismatch')
  })

  it('says nothing about a file that already has the name', () => {
    const result = analyzeFile(clean('Barry - S1E8 - Know Your Truth.m4v'), settings())
    expect(result.findings.map((one) => one.code)).not.toContain('naming-mismatch')
    expect(result.plan.rename).toBeUndefined()
    expect(fileStatus(result)).toBe('passed')
  })
})

describe('when it stays quiet', () => {
  it('says nothing with no pattern set, which is the default', () => {
    const result = analyzeFile(clean('barry.s01e08.m4v'), settings({ episodeTemplate: '', movieTemplate: '' }))
    expect(result.plan.rename).toBeUndefined()
  })

  /*
   * A pattern that cannot be filled in is not a complaint about the file. It
   * keeps the name it has, and saying it is wrongly named would be offering a
   * repair that renames it to the same thing.
   */
  it('says nothing when the pattern has nothing to fill it with', () => {
    const result = analyzeFile(clean('barry.s01e08.m4v', { show: 'Barry' }), settings())
    expect(result.plan.rename).toBeUndefined()
  })

  /*
   * It used to say nothing unless repairs replaced their originals, on the
   * grounds that writing beside the original leaves the original's name
   * alone and the only way to get the name would be to copy the whole film.
   *
   * That was wrong, and wrong in the quietest way: the rename asks for no
   * strategy, so a file whose name is the only thing wrong is renamed where
   * it lies and no second file is ever written. Anybody whose repairs go
   * beside the original or into a folder of their own had the pattern set,
   * the rule switched on, every file passing, and not one file renamed.
   */
  it('speaks wherever repaired files are written, because a rename writes nothing', () => {
    for (const placement of ['in-place', 'sibling', 'output-dir'] as const) {
      const result = analyzeFile(clean('barry.s01e08.m4v'), settings({ outputPlacement: placement }))
      expect(result.plan.rename, placement).toEqual({
        from: 'barry.s01e08.m4v',
        to: 'Barry - S1E8 - Know Your Truth.m4v'
      })
    }
  })

  /* The suffix exists so a second file does not overwrite the first. A
     rename makes no second file, so it has no business in the new name. */
  it('does not put the sibling suffix in the name', () => {
    const result = analyzeFile(
      clean('barry.s01e08.m4v'),
      settings({ outputPlacement: 'sibling', outputSuffix: ' - fixed' })
    )
    expect(result.plan.rename?.to).toBe('Barry - S1E8 - Know Your Truth.m4v')
  })

  it('can be switched off like any other rule', () => {
    const result = analyzeFile(
      clean('barry.s01e08.m4v'),
      settings({ disabledModules: ['check.naming-mismatch'] })
    )
    expect(result.plan.rename).toBeUndefined()
    expect(fileStatus(result)).toBe('passed')
  })
})

describe('the extension is part of the name', () => {
  it('offers the rename when only the extension would change', () => {
    const result = analyzeFile(
      clean('Barry - S1E8 - Know Your Truth.mp4'),
      settings({ mp4Extension: 'm4v' })
    )
    expect(result.plan.rename?.to).toBe('Barry - S1E8 - Know Your Truth.m4v')
  })

  it('leaves it alone when the extension is set to be kept', () => {
    const result = analyzeFile(
      clean('Barry - S1E8 - Know Your Truth.mp4'),
      settings({ mp4Extension: 'keep' })
    )
    expect(result.plan.rename).toBeUndefined()
  })
})

/**
 * The invariant that matters most: the name the check reports and the name the
 * runner writes come from two different call sites and have to agree.
 */
describe('the check and the runner agree on the name', () => {
  const host = localHost()
  const cases: { fileName: string; patch?: Partial<AppSettings> }[] = [
    { fileName: 'barry.s01e08.1080p-GROUP.m4v' },
    { fileName: 'Barry - S1E8 - Know Your Truth.mp4', patch: { mp4Extension: 'm4v' } },
    { fileName: 'whatever.mp4', patch: { mp4Extension: 'keep' } },
    { fileName: 'Barry S01E08.m4v' }
  ]

  for (const { fileName, patch } of cases) {
    it(`agrees for ${fileName}`, () => {
      const used = settings(patch)
      const file = clean(fileName)
      const result = analyzeFile(file, used)
      const written = resolveOutput(file.path, result.plan.targetContainer, used, host, undefined, file.tags)
      const basename = written.path.slice(written.path.lastIndexOf('/') + 1)

      if (result.plan.rename) expect(result.plan.rename.to).toBe(basename)
      else expect(basename).toBe(fileName)
    })
  }
})

describe.runIf(Boolean(FFMPEG && FFPROBE))('renaming a real file', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'videofilefixer-rename-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('renames it where it lies, without copying a byte', async () => {
    const path = join(dir, 'barry.s01e08.1080p-GROUP.m4v')
    await execFileAsync(
      FFMPEG!,
      [
        '-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
        '-metadata:s:v:0', 'language=eng', '-metadata:s:a:0', 'language=eng',
        '-metadata', 'show=Barry', '-metadata', 'season_number=1',
        '-metadata', 'episode_id=8', '-metadata', 'episode_sort=8',
        '-metadata', 'title=Know Your Truth',
        '-movflags', '+faststart', '-f', 'mp4', '-y', path
      ],
      { timeout: 120_000 }
    )

    const host = localHost()
    const used = settings({ keepBackups: false })
    const probed = await probeFile(path, { ffprobePath: FFPROBE!, host })
    const result = analyzeFile(probed, used)

    expect(result.plan.rename?.to).toBe('Barry - S1E8 - Know Your Truth.m4v')
    expect(fileStatus(result)).toBe('fixable')

    const before = await stat(path)
    const seen = new Map<string, Job>()
    const runner = new RepairRunner({ ffmpegPath: FFMPEG!, ffprobePath: FFPROBE! }, 1, (one) => seen.set(one.id, one), host)
    const queued = runner.enqueue({ result, settings: used, mode: 'safe-remux' })

    let done = seen.get(queued.id) ?? queued
    for (let i = 0; i < 200 && !['done', 'failed', 'skipped', 'cancelled'].includes(done.state); i++) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      done = seen.get(queued.id) ?? done
    }

    expect(done.state, done.message).toBe('done')
    expect(await readdir(dir)).toEqual(['Barry - S1E8 - Know Your Truth.m4v'])

    // The same file, not a copy of it: same size, same contents, same inode.
    const after = await stat(join(dir, 'Barry - S1E8 - Know Your Truth.m4v'))
    expect(after.size).toBe(before.size)
    expect(after.ino).toBe(before.ino)
  }, 180_000)
})

/**
 * What the row says it will do.
 *
 * "Nothing to do" beside a Fixable badge is the same contradiction this app
 * already fixed once for blocked files — a row that disagrees with itself is a
 * row nobody trusts the rest of.
 */
describe('how a rename-only file reads on the row', () => {
  it('says it will be renamed, not that there is nothing to do', () => {
    const summary = summarizeReason(analyzeFile(clean('barry.s01e08.m4v'), settings()))
    expect(summary.outcome).toBe('renamed')
    expect(summary.tone).toBe('fix')
  })

  it('still says nothing to do for a file that really has nothing to do', () => {
    const summary = summarizeReason(analyzeFile(clean('Barry - S1E8 - Know Your Truth.m4v'), settings()))
    expect(summary.outcome).toBe('nothing to do')
    expect(summary.tone).toBe('ok')
  })

  /* A real repair is still billed as a copy; the rename rides along for free. */
  it('bills a file that needs real work as the work it needs', () => {
    const mkvFile = mkv([video({ language: 'eng' }), mainAudio({ index: 1, codec: 'aac', language: 'eng' })], {
      path: '/library/TV/Barry/barry.s01e08.mkv',
      fileName: 'barry.s01e08.mkv',
      tags: TAGS
    })
    const summary = summarizeReason(analyzeFile(mkvFile, settings()))
    expect(summary.outcome).toBe('fixed by remux')
  })
})

/**
 * A pattern that cannot be filled in is not a reason to say nothing.
 *
 * `nameFor` hands back the name the file had, and the stem genuinely stays —
 * but the extension is settled separately, and the runner renames on that
 * alone. A check that stayed quiet here would be hiding a rename that happens
 * anyway the moment the file is repaired for any other reason.
 */
describe('when only the extension can be put right', () => {
  const noTitle = { show: 'Barry' }

  it('offers the rename, and says it is the extension', () => {
    const result = analyzeFile(clean('barry.s01e08.mp4', noTitle), settings({ mp4Extension: 'm4v' }))
    expect(result.plan.rename?.to).toBe('barry.s01e08.m4v')
    const finding = result.findings.find((one) => one.code === 'naming-mismatch')
    expect(finding?.title).toContain('Extension')
    expect(finding?.detail).toContain('{season}')
  })

  it('still says nothing when the name comes out the same', () => {
    const result = analyzeFile(clean('barry.s01e08.m4v', noTitle), settings({ mp4Extension: 'm4v' }))
    expect(result.plan.rename).toBeUndefined()
  })
})

/**
 * A rename rides along; it never becomes the answer.
 *
 * Checking it first made a file that needs its video re-encoded read as
 * Fixable — promising a lossless repair that was not going to happen. The
 * rename is the last thing asked, after everything about the file's contents.
 */
describe('a file that needs real work and a rename', () => {
  const needsEncoding = (fileName: string): MediaFile =>
    mkv(
      [
        video({ language: 'eng', profile: 'High 10', pixFmt: 'yuv420p10le', bitDepth: 10 }),
        mainAudio({ index: 1, codec: 'aac', language: 'eng' })
      ],
      { path: `/library/TV/Barry/${fileName}`, fileName, tags: TAGS }
    )

  it('is still reported as needing a re-encode', () => {
    const result = analyzeFile(needsEncoding('barry.s01e08.mkv'), settings())
    expect(result.plan.rename).toBeDefined()
    expect(result.plan.requiresTranscode).toBe(true)
    expect(fileStatus(result)).toBe('reencode')
  })

  it('is still reported as blocked when something has no fix', () => {
    const blocked = mp4([video({ language: 'eng', codecTag: 'drmi' }), mainAudio({ index: 1 })], {
      path: '/library/TV/Barry/barry.s01e08.m4v',
      fileName: 'barry.s01e08.m4v',
      tags: TAGS
    })
    const result = analyzeFile(blocked, settings())
    expect(fileStatus(result)).toBe('manual')
  })
})

/**
 * The extension may only move when the file really is being rewrapped.
 *
 * `state.targetContainer` starts as the Output setting and stays there for a
 * file nothing is converting, so an MKV left as an MKV still reads as "headed
 * for MP4". Naming it `.mp4` on that basis would put an MP4 extension on a
 * Matroska file — the rename copies nothing, so the bytes stay Matroska and
 * every player that trusts the extension is lied to. `containerChange` is the
 * signal that the file is genuinely being written into the other container.
 */
describe('the extension a rename gives', () => {
  const matroska = (fileName: string): MediaFile =>
    mkv([video({ language: 'eng' }), mainAudio({ index: 1, codec: 'aac', language: 'eng' })], {
      path: `/library/TV/Barry/${fileName}`,
      fileName,
      tags: TAGS
    })

  it('becomes the target container when the file is being rewrapped', () => {
    const result = analyzeFile(matroska('barry.s01e08.mkv'), settings())
    // The MKV check is on, so this really is being remuxed into an MP4.
    expect(result.plan.rename?.to).toBe('Barry - S1E8 - Know Your Truth.mp4')
  })

  it('keeps the file’s own container when nothing is rewrapping it', () => {
    const result = analyzeFile(
      matroska('barry.s01e08.mkv'),
      settings({ disabledModules: ['check.container-mkv'] })
    )
    // Still renamed — the stem is wrong — but it stays an .mkv, because an
    // .mkv is what it still is.
    expect(result.plan.rename?.to).toBe('Barry - S1E8 - Know Your Truth.mkv')
    expect(result.plan.strategy).toBe('none')
  })

  it('says nothing about a file already named what it should be', () => {
    const result = analyzeFile(
      matroska('Barry - S1E8 - Know Your Truth.mkv'),
      settings({ disabledModules: ['check.container-mkv'] })
    )
    expect(result.plan.rename).toBeUndefined()
    expect(result.findings.map((finding) => finding.code)).not.toContain('naming-mismatch')
  })
})
