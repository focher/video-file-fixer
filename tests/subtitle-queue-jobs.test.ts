/**
 * The bridge's half: what the two long subtitle errands become.
 *
 * Each is one job that does the whole thing — listen, or read and translate,
 * then put the result where it was asked for. A job that stops half way and
 * waits to be collected by a dialog is the problem being fixed, so there is
 * no half way.
 */

import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

const read = (path: string): Promise<string> =>
  readFile(new URL(`../${path}`, import.meta.url), 'utf8')

const bridge = async (name: 'queueTranscription' | 'queueTranslation'): Promise<string> => {
  const source = await read('src/renderer/src/bridge/tauri.ts')
  const start = source.indexOf(`${name}: async`)
  const after = source.indexOf('      queueTranslation: async', start + 1)
  const end = name === 'queueTranscription' ? after : source.indexOf('search: (opId: string', start)
  return source.slice(start, end)
}

describe('queueing a transcription', () => {
  it('is a job, not a run inside the dialog', async () => {
    const job = await bridge('queueTranscription')
    expect(job).toContain('active.enqueueTask({')
    expect(job).toContain("kind: 'subtitle'")
    expect(job).toContain('sourcePath: result.file.path')
  })

  it('does the whole errand: listen, then put the result where it was asked for', async () => {
    const job = await bridge('queueTranscription')
    expect(job).toContain('await transcribe(shop, result, {')
    expect(job).toContain('await writeSubtitleTracks(')
    // Or beside the film, when that is what was asked for.
    expect(job).toContain("if (options.as === 'file')")
    expect(job).toContain('sidecarFor(shop, result.file.path, written.language)')
  })

  it('builds its workshop when it runs, not when it is queued', async () => {
    const job = await bridge('queueTranscription')
    const body = job.slice(job.indexOf('run: async'))
    expect(body).toContain('const shop = await workshop()')
  })

  it('fails on what the engine actually said, hint included', async () => {
    const job = await bridge('queueTranscription')
    expect(job).toContain('written.hint ? `${written.problem}\\n\\n${written.hint}` : written.problem')
  })
})

describe('queueing a translation', () => {
  it('reads the track when its turn comes', async () => {
    const job = await bridge('queueTranslation')
    expect(job).toContain('await readEmbedded(shop, request.result.file.path, request.streamIndex, signal)')
    // Or translates cues it was handed, for a subtitle already on screen.
    expect(job).toContain('let cues = request.cues')
  })

  it('says in the log when the model would not translate some lines', async () => {
    const job = await bridge('queueTranslation')
    expect(job).toContain('done.untranslated.length > 0')
    expect(job).toContain('kept the original wording')
  })
})

describe('the subtitle screen afterwards', () => {
  it('hands over and gets out of the way', async () => {
    const app = await read('src/renderer/src/App.tsx')
    const handler = app.slice(app.indexOf('onQueued={(job) => {'), app.indexOf('onQueued={(job) => {') + 400)
    // The row is re-read when the job lands.
    expect(handler).toContain('rescanAfterRef.current.add(job.id)')
    // The screen closes and the queue is shown, because that is where it is now.
    expect(handler).toContain('setSubtitleWork(undefined)')
    expect(handler).toContain("setTab('jobs')")
  })

  it('reports a refusal to queue on the screen that asked', async () => {
    const dialog = await read('src/renderer/src/components/SubtitleDialog.tsx')
    const queue = dialog.slice(dialog.indexOf('const queue = (work'), dialog.indexOf('const fromAudio'))
    expect(queue).toContain('onQueued(await work())')
    expect(queue).toContain('setProblem({ problem:')
  })
})
