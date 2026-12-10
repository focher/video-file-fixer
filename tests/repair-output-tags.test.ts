/**
 * What a repaired file actually comes out saying.
 *
 * Every other test here reasons about the arguments. This one runs them: it
 * builds the command the app would build, hands it to the real ffmpeg,
 * finishes the header the way the runner does, and then asks ffprobe what it
 * got. Three claims are only worth anything when something else confirms
 * them — that tracks come out with the four standard names whatever the
 * source called them, that nothing writes an Encoding Tool annotation, and
 * that a rating and a cast survive into fields a player reads.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { probeFile } from '@shared/plex/probe.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { buildRepairCommand } from '@shared/plex/command.js'
import { writeHeader } from '@shared/plex/itunes-atoms.js'
import { HANDLER_NAMES } from '@shared/plex/tracks.js'
import { localHost } from './node-host.js'

const run = promisify(execFile)

/**
 * ffmpeg, where this machine keeps it.
 *
 * The tests that write real files need a real ffmpeg, and the runner that
 * typechecks and runs the suite has none. They skip there rather than fail:
 * a missing tool is not a broken module, and a check job that cannot be
 * green is a check job nobody reads.
 */
function which(binary: string): string | undefined {
  for (const dir of [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin']) {
    if (dir && existsSync(join(dir, binary))) return join(dir, binary)
  }
  return undefined
}

const FFMPEG = which('ffmpeg')
const FFPROBE = which('ffprobe')
const hasFfmpeg = Boolean(FFMPEG && FFPROBE)

describe.skipIf(!hasFfmpeg)('a repaired file, end to end', () => {
  it('produces a file with standard track names, no encoding tool, and a rating', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vff-e2e-'))
    try {
      const source = join(dir, 'source.mkv')
      await run(FFMPEG!, ['-loglevel', 'error',
        '-f', 'lavfi', '-i', 'testsrc=duration=1:size=64x48:rate=5',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
        '-c:v', 'libx264', '-c:a', 'aac', '-shortest',
        '-metadata:s:v:0', 'handler_name=Whatever Made This',
        '-y', source])

      const file = await probeFile(source, { ffprobePath: FFPROBE!, host: localHost() })
      const settings = { ...DEFAULT_SETTINGS, remuxMkvToMp4: true }
      const result = analyzeFile(file, settings, {
        tags: { title: 'Heat', iTunEXTC: 'mpaa|R|400|', cast: 'Al Pacino, Robert De Niro' }
      })
      const out = join(dir, 'out.m4v')
      const { args } = buildRepairCommand({ result, settings, outputPath: out })
      await run(FFMPEG!, ['-loglevel', 'error', ...args])

      await writeHeader(
        out,
        {
          tags: { rating: 'mpaa|R|400|', people: { cast: ['Al Pacino', 'Robert De Niro'] } },
          chapterName: HANDLER_NAMES.chapter
        },
        localHost()
      )

      const { stdout } = await run(FFPROBE!, ['-v', 'error',
        '-show_entries', 'format_tags:stream_tags=handler_name', '-of', 'json', out])
      const probed = JSON.parse(stdout)
      const tags = probed.format.tags as Record<string, string>
      const handlers = probed.streams.map((s: { tags?: { handler_name?: string } }) => s.tags?.handler_name)

      expect(handlers).toEqual(['Video Track', 'Sound Track'])
      expect(tags.encoder).toBeUndefined()
      expect(tags.title).toBe('Heat')
      expect(tags.iTunEXTC).toBe('mpaa|R|400|')
      expect(tags.iTunMOVI).toContain('Robert De Niro')
      await run(FFMPEG!, ['-v', 'error', '-i', out, '-f', 'null', '-'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
