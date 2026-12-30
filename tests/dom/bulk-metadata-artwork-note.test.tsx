/**
 * Why the bulk metadata screen has no thumbnails on it.
 *
 * The screen reads one header per row to show the picture each file
 * carries, and refuses to do it at all past fifty rows — a library of two
 * thousand files would be two thousand header reads over a share before the
 * first picture appeared. Refusing is right. Refusing silently is not: the
 * rows are the only thing left answering the question, and what a column of
 * rows with no thumbnail in it says is "none of these files has artwork",
 * which for this library is the opposite of the truth.
 *
 * So these press on the rendered screen rather than on the constant. Whether
 * anything on screen accounts for the empty column is not a question the
 * threshold's own value can answer, and it is the question that was wrong.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import BulkMetadataDialog from '../../src/renderer/src/components/BulkMetadataDialog.js'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults.js'
import { mainAudio, mp4, video } from '../fixtures.js'
import type { MediaFile } from '../../src/shared/types.js'

afterEach(cleanup)

/** A key, so the screen has something to ask and reaches the review phase. */
const SETTINGS = { ...DEFAULT_SETTINGS, tmdbCredential: '0123456789abcdef0123456789abcdef' }

function films(count: number): MediaFile[] {
  return Array.from({ length: count }, (_, index) => {
    const fileName = `Film ${String(index + 1).padStart(4, '0')} (2021).m4v`
    return mp4([video(), mainAudio({ index: 1 })], {
      container: 'mp4',
      extension: '.m4v',
      path: `/library/Movies/${fileName}`,
      fileName,
      tags: { title: `Film ${index + 1}`, date: '2021-01-01' }
    })
  })
}

/**
 * The reader the rows show a picture from.
 *
 * It answers `undefined` throughout — a file with no picture, an unreadable
 * one and a share that went away are one answer on this screen — so what is
 * asserted is whether it was *asked*, which is the whole of the behaviour.
 * Nothing here needs a thumbnail to render.
 */
let read: ReturnType<typeof vi.fn>

/** Rendered, and waited on until the opening sweep has put rows on screen. */
async function open(count: number): Promise<void> {
  render(
    <BulkMetadataDialog files={films(count)} settings={SETTINGS} onApply={vi.fn()} onClose={vi.fn()} />
  )
  await screen.findByText('Film 0001 (2021).m4v')
}

const NOTE = /no row shows the picture its file carries/

beforeEach(() => {
  read = vi.fn(async () => undefined)
  Object.defineProperty(window, 'videofilefixer', {
    configurable: true,
    value: {
      metadata: {
        // Nothing is found for any of them, which leaves the rows unticked
        // and on screen — all this needs from the lookup.
        fetch: async () => ({ status: 200, text: JSON.stringify({ results: [] }) }),
        artwork: read
      }
    }
  })
})

describe('the bulk metadata screen above its artwork threshold', () => {
  it('says why there are no pictures rather than letting the rows imply there are none', async () => {
    await open(51)

    expect(screen.getByText(NOTE), 'one sentence above the list').not.toBeNull()
    expect(read, 'and not one header was read').not.toHaveBeenCalled()
  })

  it('says nothing of the kind where the pictures were actually looked for', async () => {
    await open(2)

    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    expect(screen.queryByText(NOTE), 'a fixture reporting the absence of an event').toBeNull()
  })
})
