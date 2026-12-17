import { describe, expect, it } from 'vitest'
import { LINE_LIMIT, WIDE_LINE_LIMIT, lineLimitFor, wrapCueText } from '@shared/subtitles/cues.js'

describe('the line budget', () => {
  it('gives a wide script a shorter line', () => {
    expect(lineLimitFor('I told him it was over.')).toBe(LINE_LIMIT)
    expect(lineLimitFor('彼にもう終わりだと言った。')).toBe(WIDE_LINE_LIMIT)
    expect(lineLimitFor('그에게 끝났다고 말했어요.')).toBe(WIDE_LINE_LIMIT)
    // A Latin name inside Japanese dialogue is still Japanese.
    expect(lineLimitFor('マイケルは帰ってこなかった。')).toBe(WIDE_LINE_LIMIT)
  })
})

describe('wrapping a cue onto two lines', () => {
  it('leaves a line that already fits alone', () => {
    expect(wrapCueText('I told him it was over.', 42)).toBe('I told him it was over.')
  })

  it('keeps hard breaks that already fit, including the two-speaker dashes', () => {
    expect(wrapCueText('- Where are you going?\n- To the store.', 42)).toBe('- Where are you going?\n- To the store.')
  })

  it('breaks at a space, never inside a word', () => {
    const wrapped = wrapCueText('He said he would be back before the others noticed', 42)
    expect(wrapped?.split('\n')).toHaveLength(2)
    for (const line of wrapped!.split('\n')) expect(line.length).toBeLessThanOrEqual(42)
    expect(wrapped?.replace('\n', ' ')).toBe('He said he would be back before the others noticed')
  })

  it('balances the two lines rather than filling the first', () => {
    const lines = wrapCueText('He said he would be back before the others noticed', 42)!.split('\n')
    expect(Math.abs(lines[0].length - lines[1].length)).toBeLessThanOrEqual(12)
  })

  it('refuses text that cannot fit two lines', () => {
    expect(wrapCueText('x'.repeat(40) + ' ' + 'y'.repeat(40) + ' ' + 'z'.repeat(40), 42)).toBeUndefined()
  })

  it('treats exactly two full lines as fitting, and one character more as not', () => {
    const exact = 'a'.repeat(42) + ' ' + 'b'.repeat(42)
    expect(wrapCueText(exact, 42)).toBe('a'.repeat(42) + '\n' + 'b'.repeat(42))
    expect(wrapCueText(exact + 'c', 42)).toBeUndefined()
  })

  it('measures the words, not the markup', () => {
    expect(wrapCueText('<i>' + 'a'.repeat(40) + '</i>', 42)).toBe('<i>' + 'a'.repeat(40) + '</i>')
  })

  it('breaks a script without spaces at a character boundary', () => {
    const japanese = '彼にもう終わりだと言ったが、彼は信じなかった'
    const wrapped = wrapCueText(japanese, 16)
    expect(wrapped?.split('\n')).toHaveLength(2)
    for (const line of wrapped!.split('\n')) expect(line.length).toBeLessThanOrEqual(16)
    // Nothing is lost and nothing is added — a break between characters is
    // not a space.
    expect(wrapped?.replace('\n', '')).toBe(japanese)
  })

  it('still refuses to cut a word in half when there is whitespace to break at', () => {
    expect(wrapCueText('a'.repeat(50) + ' bb', 42)).toBeUndefined()
  })

  it('breaks a hard-broken script without spaces at a character boundary', () => {
    const lines = ['彼にもう終わりだと言ったが、彼は信じ', 'なかった']
    const wrapped = wrapCueText(lines.join('\n'), 16)
    expect(wrapped?.split('\n')).toHaveLength(2)
    for (const line of wrapped!.split('\n')) expect(line.length).toBeLessThanOrEqual(16)
    expect(wrapped).not.toMatch(/\s.*\s/s)
    expect(wrapped?.replace('\n', '')).toBe(lines.join(''))
  })

  it('joins three short lines of a spaceless script without inventing a space', () => {
    expect(wrapCueText('はい\nそうです\nわかった', 16)).toBe('はいそうですわかった')
  })

  it('does not break inside a tag that carries a space', () => {
    const text = 'He said he would be back <font color="red">before</font> the others'
    const wrapped = wrapCueText(text, 30)
    expect(wrapped?.split('\n')).toHaveLength(2)
    for (const line of wrapped!.split('\n')) {
      expect(line.lastIndexOf('<') > line.lastIndexOf('>')).toBe(false)
    }
    expect(wrapped).toContain('<font color="red">')
  })
})
