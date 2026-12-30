import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

const read = (): Promise<string> =>
  readFile(new URL('../src/renderer/src/components/SettingsPanel.tsx', import.meta.url), 'utf8')

/** The rule dials, which is where the compatibility controls live now, so an assertion cannot pass on text elsewhere in the file. */
async function ruleDials(): Promise<string> {
  const source = await read()
  const start = source.indexOf('function RuleDial(')
  expect(start).toBeGreaterThan(-1)
  const next = source.indexOf('\nfunction ', start + 1)
  return source.slice(start, next === -1 ? undefined : next)
}

describe('preferred final encoding in Settings', () => {
  it('offers the preferred final encoding on the cards of the rules that read it', async () => {
    const source = await read()
    expect(source).toContain('preferredVideoEncoding')
    expect(source).toContain('Preferred final encoding')

    const section = await ruleDials()
    expect(section).toContain('label="Preferred final encoding"')
    expect(section).toContain('value={settings.preferredVideoEncoding}')
    expect(section).toContain('set({ preferredVideoEncoding:')
    expect(section).toContain('<option value="as-is">Leave as it is')
    expect(section).toContain('<option value="h264">H.264')
    expect(section).toContain('<option value="hevc">HEVC')
  })

  it('says a mismatch is reported even when it will not be fixed', async () => {
    const source = await read()
    expect(source).toMatch(/reported.*hardware encoder|hardware encoder.*reported/s)

    // Pinned to the control's own hint, not a comment elsewhere.
    const section = await ruleDials()
    const field = section.slice(section.indexOf('label="Preferred final encoding"'))
    expect(field.slice(0, field.indexOf('</Field>'))).toMatch(/always reported.*hardware encoder/s)
  })

  it('no longer claims the HEVC checkbox forces a re-encode', async () => {
    const section = await ruleDials()
    expect(section).not.toContain('Treat HEVC as compatible')
    expect(section).toContain('Do not warn about HEVC')
    expect(section).toMatch(/only warns and never re-encodes by itself/)
    expect(section).toContain('independent of Preferred final encoding')
    expect(section).toContain('older than about 2017')
    expect(section).toContain('ticking it again does not undo that')
    expect(section).toContain('set({ allowHevc:')
  })
})
