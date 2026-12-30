import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { RescanSelected } from '../../src/renderer/src/components/LibraryControls.js'

afterEach(cleanup)

const draw = (busy: boolean, rescanning: boolean): HTMLButtonElement => {
  render(<RescanSelected count={2} busy={busy} rescanning={rescanning} onRescan={() => undefined} />)
  return screen.getByRole('button') as HTMLButtonElement
}

describe('the Rescan control', () => {
  it('says Rescanning… while a rescan is reading files, and is disabled', () => {
    const button = draw(true, true)
    expect(button.textContent).toBe('Rescanning…')
    expect(button.disabled).toBe(true)
  })

  it('stays Rescan, but disabled, while a full scan is the thing reading files', () => {
    const button = draw(true, false)
    expect(button.textContent).toBe('Rescan')
    expect(button.disabled).toBe(true)
  })

  it('is Rescan and enabled when nothing is reading', () => {
    const button = draw(false, false)
    expect(button.textContent).toBe('Rescan')
    expect(button.disabled).toBe(false)
  })
})
