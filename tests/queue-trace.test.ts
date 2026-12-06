/**
 * What the queue says about itself.
 *
 * "Nothing is running" used to have three quite different causes — the queue
 * was held while a batch arrived, every slot was busy, or there was nothing to
 * run — and on screen they looked identical. The hold is gone, so a queue that
 * is not starting anything is a queue with no free slot or nothing to put in
 * one. The report still has to say which, because only one of them is worth
 * reading twice.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import { TaskQueue } from '../src/shared/plex/queue.js'
import { clearTrace, traceEntries, traceReport } from '../src/shared/trace.js'

beforeEach(() => clearTrace())

const never = (): Promise<void> => new Promise<void>(() => {})
const said = (): string => traceEntries().map((entry) => entry.text).join('\n')

describe('a queue that is not starting anything', () => {
  it('says why only once, however many files arrive behind it', () => {
    const queue = new TaskQueue(1)
    for (const id of ['a', 'b', 'c', 'd', 'e']) void queue.add({ id, run: never })

    expect(said()).toContain('the only slot is busy')
    // Said once, not once per file: a batch of eighty would otherwise bury
    // the one stretch of log worth reading under eighty copies of it.
    expect(traceEntries().filter((entry) => entry.text.startsWith('nothing is starting'))).toHaveLength(1)
    expect(traceReport().join('\n')).toContain('1 of 1 running, 4 waiting')
  })

  it('says when every slot is busy, which is not a fault', () => {
    const queue = new TaskQueue(1)
    void queue.add({ id: 'a', run: never })
    void queue.add({ id: 'b', run: never })
    expect(said()).toContain('the only slot is busy')
  })

  it('says nothing of the sort when there is simply nothing waiting', () => {
    const queue = new TaskQueue(2)
    void queue.add({ id: 'a', run: never })
    expect(said()).not.toContain('and none started')
  })

  it('states where the queue stands, as it stands now', () => {
    const queue = new TaskQueue(2)
    void queue.add({ id: 'a', run: never })
    void queue.add({ id: 'b', run: never })
    void queue.add({ id: 'c', run: never })
    expect(traceReport().join('\n')).toContain('2 of 2 running, 1 waiting')
  })
})

describe('what the queue records about each task', () => {
  it('ties a task to the slot it took and the time it took', async () => {
    const queue = new TaskQueue(2)
    await queue.add({ id: 'abcdef12-0000', run: async () => undefined })
    // The caller's promise settles a tick before the queue frees the slot:
    // `add` resolves from inside the task, and the slot is given back in the
    // `finally` that follows it.
    await Promise.resolve()
    await Promise.resolve()
    const text = said()
    expect(text).toContain('added')
    expect(text).toContain('started (1 of 2 now running)')
    expect(text).toContain('finished')
    expect(traceEntries().find((entry) => entry.text === 'finished')?.ref).toBe('abcdef12-0000')
  })

  it('notes a change to how many may run at once', () => {
    const queue = new TaskQueue(2)
    queue.setConcurrency(3)
    expect(said()).toContain('how many run at once: 2 -> 3')
  })

  it('says nothing when the number is set to what it already was', () => {
    const queue = new TaskQueue(3)
    queue.setConcurrency(3)
    expect(said()).not.toContain('how many run at once')
  })
})
