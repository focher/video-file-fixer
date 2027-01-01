import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import {
  CUE_GAP_MS,
  LINE_LIMIT,
  MIN_CUE_MS,
  WIDE_LINE_LIMIT,
  cutText,
  lineLimitFor,
  splitLongCues,
  wrapCueText,
  type Cue
} from '@shared/subtitles/cues.js'

describe('the line budget', () => {
  it('gives a wide script a shorter line', () => {
    expect(lineLimitFor('I told him it was over.')).toBe(LINE_LIMIT)
    expect(lineLimitFor('彼にもう終わりだと言った。')).toBe(WIDE_LINE_LIMIT)
    expect(lineLimitFor('그에게 끝났다고 말했어요.')).toBe(WIDE_LINE_LIMIT)
    // A Latin name inside Japanese dialogue is still Japanese.
    expect(lineLimitFor('マイケルは帰ってこなかった。')).toBe(WIDE_LINE_LIMIT)
  })

  /*
   * Thai used to be given the wide budget, on the strength of being
   * spaceless. Those are two different facts about a script and only one of
   * them is about width: Thai letters are drawn about as wide as Latin ones,
   * and its tone marks and vowel signs stack above and below without taking
   * any width at all. Sixteen characters is less than half a line of it, so
   * every Thai cue longer than about four words was cut to pieces that did
   * not need cutting — and the broadcast guideline for Thai is the same
   * forty-two as for Latin.
   */
  it('gives Thai the full line, because it is narrow even though it has no spaces', () => {
    expect(lineLimitFor('ฉันบอกเขาไปแล้วว่ามันจบแล้ว')).toBe(LINE_LIMIT)
  })

  it('still breaks Thai between characters, because there is no space to break at', () => {
    const text = 'ฉันบอกเขาไปแล้วว่ามันจบแล้วและไม่มีอะไรจะพูดอีกต่อไปในคืนนั้น'
    const wrapped = wrapCueText(text, LINE_LIMIT)
    expect(wrapped).toBeDefined()
    const lines = wrapped!.split('\n')
    expect(lines).toHaveLength(2)
    // Joined back with nothing, not with a space: Thai has no word space to
    // put back, and inserting one would change the text.
    expect(lines.join('')).toBe(text)
  })

  /*
   * Breaking between any two characters is right for Japanese, where every
   * character stands on its own. Thai stacks: a tone mark or a vowel sign is
   * drawn onto the consonant before it and has no width of its own. Cut
   * between the two and the mark starts the next line attached to nothing,
   * which is a rendering artefact rather than a line break.
   */
  it('never starts a Thai line with a mark that belongs to the letter before it', () => {
    /*
     * Over a spread of Thai lines rather than one. Where the break lands
     * depends on the length, and a single sentence only ever exercises one
     * position — the first version of this test passed with the guard taken
     * out, because its own midpoint happened to be a consonant.
     */
    let checked = 0
    for (const text of thaiLines()) {
      const wrapped = wrapCueText(text, LINE_LIMIT)
      if (!wrapped) continue
      checked++
      for (const line of wrapped.split('\n')) expect(line).not.toMatch(/^\p{M}/u)
    }
    expect(checked).toBeGreaterThan(50)
  })

  it('does the same when a long Thai cue is cut in time rather than wrapped', () => {
    let checked = 0
    for (const text of thaiLines()) {
      const pieces = cutText(text + text, LINE_LIMIT)
      if (pieces.length < 2) continue
      checked++
      for (const piece of pieces) expect(piece).not.toMatch(/^\p{M}/u)
      expect(pieces.join('')).toBe(text + text)
    }
    expect(checked).toBeGreaterThan(50)
  })
})

/**
 * A spread of Thai lines of different lengths, built from real syllables so
 * the tone marks and vowel signs fall where they really fall.
 *
 * Deterministic, because a test that fails on one run in ten is a test
 * nobody trusts. The point is the range of lengths: the break position is a
 * function of the length, and a guard at one position proves nothing about
 * the rest.
 *
 * Lehmer rather than the usual `seed * 1103515245 + 12345`, because that
 * multiplication leaves the range a double holds exactly and the sequence
 * collapses onto a handful of values. It did, here: the corpus came out
 * almost all one syllable, the mark density was a thousandth of Thai's, and
 * the guard below could be deleted with every test still green.
 */
function thaiLines(): string[] {
  const syllables = ['เขา', 'ไม่', 'ได้', 'บอก', 'ใคร', 'เลย', 'ว่า', 'จะ', 'ไป', 'ที่', 'ไหน', 'คืน', 'นั้น', 'กลัว', 'พูด', 'ด้วย']
  const lines: string[] = []
  let seed = 1
  for (let count = 12; count < 34; count++) {
    for (let attempt = 0; attempt < 6; attempt++) {
      let text = ''
      for (let index = 0; index < count; index++) {
        seed = (seed * 48271) % 2147483647
        text += syllables[seed % syllables.length]
      }
      lines.push(text)
    }
  }
  return lines
}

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

describe('cutting a long cue', () => {
  it('leaves text that already fits as one untouched piece', () => {
    expect(cutText('I told him it was over.', 42)).toEqual(['I told him it was over.'])
  })

  it('prefers a sentence end to any other boundary', () => {
    const pieces = cutText(
      'I told him it was over. He did not believe me, and he said so, loudly, in front of everyone.',
      42
    )
    expect(pieces[0]).toBe('I told him it was over.')
  })

  it('does not mistake an abbreviation or a decimal for a sentence end', () => {
    const pieces = cutText(
      'Dr. Mitchell said the reading was 98.6 degrees, which was not what the chart in his hand said at all.',
      42
    )
    expect(pieces.some((piece) => piece.endsWith('Dr.'))).toBe(false)
    // The decimal needs no assertion of its own: "98.6" has no space after its
    // stop, and a Latin cut is only ever made at whitespace, so it cannot be cut.
    expect(pieces.join(' ')).toContain('98.6')
  })

  it('does not treat a bare angle bracket as the start of a tag', () => {
    // `<3` never closes, so it is text. Reading it as an open tag used to rule
    // out every cut after it, leaving a one-letter flash and a line too long.
    const pieces = cutText('I <3 you so much and I will never forget what you did for me in that awful summer', 42)
    expect(pieces.join(' ')).toContain('<3 you')
    expect(pieces[0].length).toBeGreaterThan(10)
    const wrapped = wrapCueText(pieces[0], 42)
    expect(wrapped).toBeDefined()
    expect(wrapCueText('I <3 you so much and I will never forget what you did for me', 42)).toContain('\n')
  })

  it('never cuts at a no-break space, which an author put there to forbid it', () => {
    const text = `${'x'.repeat(41)}\u00a0${'y'.repeat(41)} zzz`
    const pieces = cutText(text, 42)
    // The two words either side of the no-break space stay together, and the
    // character itself is neither swallowed nor left at the edge of a piece.
    expect(pieces[0]).toBe(`${'x'.repeat(41)}\u00a0${'y'.repeat(41)}`)
    expect(pieces.join(' ')).toBe(text)
  })

  it('falls back to a clause boundary when there is no sentence end', () => {
    const pieces = cutText(
      'He did not believe me, and he said so, loudly, in front of everyone who was still standing in that room',
      42
    )
    expect(pieces[0].endsWith(',')).toBe(true)
  })

  it('never cuts inside a word, and loses nothing', () => {
    const text = 'He said he would be back before the others noticed that anything at all had gone missing from the house'
    const pieces = cutText(text, 42)
    expect(pieces.join(' ')).toBe(text)
    expect(pieces.length).toBeGreaterThan(1)
  })

  it('lets a single enormous word overflow rather than hyphenating it', () => {
    const word = 'Donaudampfschiffahrtselektrizitaetenhauptbetriebswerkbauunterbeamtengesellschaft'
    expect(cutText(word, 42)).toEqual([word])
  })

  it('closes a style at the cut and opens it again after', () => {
    const pieces = cutText(
      '<i>He did not believe me, and he said so, loudly, in front of everyone who was still standing in that room</i>',
      42
    )
    expect(pieces.length).toBeGreaterThan(1)
    expect(pieces[0].endsWith('</i>')).toBe(true)
    expect(pieces[1].startsWith('<i>')).toBe(true)
    expect(pieces[pieces.length - 1].endsWith('</i>')).toBe(true)
  })

  it('does not invent a closing tag for one that was never opened', () => {
    const pieces = cutText(
      'He did not believe me, and he said so, </i>loudly, in front of everyone who was still standing in that room',
      42
    )
    // The cut lands before the closer, so it would open the second piece:
    // stray markup that styles nothing. It is dropped, and no opener is made up.
    expect(pieces.length).toBeGreaterThan(1)
    expect(pieces[1].startsWith('</')).toBe(false)
    expect(pieces.join('')).not.toContain('</i>')
    expect(pieces.join('')).not.toContain('<i>')
  })

  it('does not leave a two-word runt at the end', () => {
    // One boundary of each rank would let rank alone decide; this text has only
    // plain spaces, so the choice among them is the tie-break and nothing else.
    // Greedy filling gives 80 and 22 characters here, the middle gives 49 and 51.
    const pieces = cutText(
      'He said he would be back before the others noticed that anything at all had gone missing from the house',
      42
    )
    expect(pieces).toHaveLength(2)
    for (const piece of pieces) expect(piece.length).toBeGreaterThan(40)
  })

  it('cuts a long Japanese cue after a full stop, which is not followed by a space', () => {
    const text = '彼にもう終わりだと言った。彼は信じなかったし、みんなの前で大声でそう言った。'
    const pieces = cutText(text, WIDE_LINE_LIMIT)
    expect(pieces[0]).toBe('彼にもう終わりだと言った。')
    expect(pieces.join('')).toBe(text)
  })

  it('cuts an unpunctuated Japanese cue at a character boundary, since it has nothing else', () => {
    const text = '彼は誰にも何も言わずに夜の間にこっそりと家を出て二度と戻ってはこなかった'
    const pieces = cutText(text, WIDE_LINE_LIMIT)
    expect(pieces.length).toBeGreaterThan(1)
    expect(pieces.join('')).toBe(text)
    for (const piece of pieces) expect(wrapCueText(piece, WIDE_LINE_LIMIT)).toBeDefined()
  })

  it('keeps a font tag whole when it reopens it after a cut', () => {
    const pieces = cutText(
      '<font color="red">He did not believe me, and he said so, loudly, in front of everyone who was still there</font>',
      42
    )
    expect(pieces[0].endsWith('</font>')).toBe(true)
    expect(pieces[1].startsWith('<font color="red">')).toBe(true)
  })

  it('emits a word longer than two whole lines as one overflowing piece', () => {
    const huge = 'a'.repeat(100)
    expect(cutText(huge, 42)).toEqual([huge])
  })

  it('cuts after a year that ends a sentence', () => {
    const pieces = cutText(
      'He was born in 1998. He left the town in the spring and never once wrote back to anyone there.',
      42
    )
    expect(pieces[0]).toBe('He was born in 1998.')
  })

  it('treats a short sentence such as "No." as a sentence, not an abbreviation', () => {
    const pieces = cutText(
      'No. I will not go back there, not for you, not for anyone, and not for all the money in the world.',
      42
    )
    expect(pieces[0]).toBe('No.')
  })

  it('never starts a Japanese piece with punctuation', () => {
    // The stop is the 33rd character, one too many for a piece, so the cut that
    // lies nearest the middle falls just before it and would orphan it.
    const text = '彼は誰にも何も言わずに夜の間にこっそりと家を出て二度と戻ってはこ。そして誰も彼を探さなかったし探そうともしなかったので町の人々は静'
    const pieces = cutText(text, WIDE_LINE_LIMIT)
    expect(pieces.join('')).toBe(text)
    for (const piece of pieces) expect(/^[。、！？；：」』）]/.test(piece)).toBe(false)
  })
})

describe('a word too long for its line', () => {
  it('is refused rather than broken down the middle', () => {
    const word = 'Donaudampfschiffahrtselektrizitaetenhauptbetriebswerkbauunterbeamtengesellschaft'
    expect(wrapCueText(word, 42)).toBeUndefined()
    expect(cutText(word, 42)).toEqual([word])
  })

  it('still breaks a script written without spaces at a character', () => {
    expect(wrapCueText('彼にもう終わりだと言ったが、彼は信じなかった', 16)).toBeDefined()
    expect(wrapCueText('a'.repeat(50) + ' bb', 42)).toBeUndefined()
  })
})

const cue = (startMs: number, endMs: number, text: string): Cue => ({ startMs, endMs, text })

describe('splitting long cues', () => {
  it('returns a cue that already fits as the very same object', () => {
    const fine = cue(0, 2000, '- Where are you going?\n- To the store.')
    const out = splitLongCues([fine])
    expect(out).toHaveLength(1)
    expect(out[0]).toBe(fine)
  })

  it('keeps the start of the first piece and the end of the last', () => {
    const out = splitLongCues([
      cue(10_000, 22_000, 'I told him it was over. He did not believe me, and he said so, loudly, in front of everyone.')
    ])
    expect(out.length).toBeGreaterThan(1)
    expect(out[0].startMs).toBe(10_000)
    expect(out[out.length - 1].endMs).toBe(22_000)
  })

  it('divides the span by how much there is to read', () => {
    const out = splitLongCues([
      cue(0, 20_000, 'I told him it was over. He did not believe me, and he said so, loudly, in front of everyone.')
    ])
    // The first sentence is about a quarter of the characters, so about a
    // quarter of the span — not half of it.
    expect(out[0].endMs).toBeGreaterThan(2_500)
    expect(out[0].endMs).toBeLessThan(8_000)
  })

  it('leaves a gap between pieces so the swap is visible', () => {
    const out = splitLongCues([
      cue(0, 20_000, 'I told him it was over. He did not believe me, and he said so, loudly, in front of everyone.')
    ])
    for (let at = 1; at < out.length; at++) {
      expect(out[at].startMs - out[at - 1].endMs).toBe(CUE_GAP_MS)
    }
  })

  it('gives every piece a second on screen when the span allows it', () => {
    const out = splitLongCues([
      cue(0, 9_000, 'Yes. He did not believe me, and he said so, loudly, in front of absolutely everyone still in that room.')
    ])
    for (const piece of out) expect(piece.endMs - piece.startMs).toBeGreaterThanOrEqual(MIN_CUE_MS)
  })

  it('takes the time for a short last piece from the sibling before it', () => {
    const out = splitLongCues([
      cue(0, 5_000, 'He did not believe me, and he said so, loudly, in front of everyone in that room. Yes.')
    ])
    // The lone "Yes." would get about 200 ms in proportion.
    expect(out.map((piece) => piece.text).pop()).toBe('Yes.')
    expect(out[1].endMs - out[1].startMs).toBeGreaterThanOrEqual(MIN_CUE_MS)
    expect(out[1].endMs).toBe(5_000)
  })

  it('divides a span too short for a second each without inventing time', () => {
    const out = splitLongCues([
      cue(0, 900, 'I told him it was over. He did not believe me, and he said so, loudly, in front of everyone.')
    ])
    expect(out[0].startMs).toBe(0)
    expect(out[out.length - 1].endMs).toBe(900)
    for (const piece of out) expect(piece.endMs).toBeGreaterThan(piece.startMs)
  })

  it('survives a cue with no span at all', () => {
    const out = splitLongCues([
      cue(5_000, 5_000, 'I told him it was over. He did not believe me, and he said so, loudly, in front of everyone.')
    ])
    for (const piece of out) {
      expect(Number.isFinite(piece.startMs)).toBe(true)
      expect(Number.isFinite(piece.endMs)).toBe(true)
      expect(piece.endMs).toBeGreaterThanOrEqual(piece.startMs)
    }
    expect(out.map((piece) => piece.startMs)).toEqual([...out.map((piece) => piece.startMs)].sort((a, b) => a - b))
  })

  it('survives an inverted span', () => {
    const out = splitLongCues([
      cue(9_000, 1_000, 'I told him it was over. He did not believe me, and he said so, loudly, in front of everyone.')
    ])
    for (const piece of out) expect(piece.endMs).toBeGreaterThanOrEqual(piece.startMs)
  })

  it('keeps an empty cue rather than dividing nothing', () => {
    const blank = cue(0, 2_000, '   ')
    expect(splitLongCues([blank])).toEqual([blank])
  })

  it('lays every piece onto at most two lines', () => {
    const out = splitLongCues([
      cue(0, 20_000, 'I told him it was over. He did not believe me, and he said so, loudly, in front of everyone.')
    ])
    for (const piece of out) {
      const lines = piece.text.split('\n')
      expect(lines.length).toBeLessThanOrEqual(2)
      for (const line of lines) expect(line.replace(/<[^>]+>/g, '').length).toBeLessThanOrEqual(42)
    }
  })

  it('leaves the cues it did not split in place, in order', () => {
    const short = cue(0, 1_000, 'Yes.')
    const long = cue(2_000, 20_000, 'I told him it was over. He did not believe me, and he said so, loudly, in front of everyone.')
    const after = cue(21_000, 22_000, 'No.')
    const out = splitLongCues([short, long, after])
    expect(out[0]).toBe(short)
    expect(out[out.length - 1]).toBe(after)
    expect(out.length).toBeGreaterThan(3)
  })

  it('holds a long Japanese cue to the short line, end to end', () => {
    const text = '彼にもう終わりだと言った。しかし彼は信じてくれなかったし、みんなの前で大声でそう言い張った。それでも私は黙って待ち続けた。'
    const out = splitLongCues([cue(0, 30_000, text)])
    expect(out.length).toBeGreaterThan(1)
    for (const piece of out) {
      const lines = piece.text.split('\n')
      expect(lines.length).toBeLessThanOrEqual(2)
      for (const line of lines) {
        expect(line.length).toBeLessThanOrEqual(WIDE_LINE_LIMIT)
        // Neither a piece nor the second line inside one starts with a mark that
        // belongs to the clause before it.
        expect(line).not.toMatch(/^[、。，．！？）」』】]/)
      }
    }
    expect(out.map((piece) => piece.text.replace(/\n/g, '')).join('')).toBe(text)
  })
})

/**
 * The text between two markers. It throws when either is missing, because
 * slicing from an index of -1 quietly yields an empty string, and every
 * `not.toContain` over an empty string passes.
 */
function region(source: string, from: string, to?: string): string {
  const start = source.indexOf(from)
  if (start < 0) throw new Error(`marker not found: ${from}`)
  if (to === undefined) return source.slice(start)
  const end = source.indexOf(to, start)
  if (end < 0) throw new Error(`marker not found: ${to}`)
  return source.slice(start, end)
}

const service = (): Promise<string> => readFile(new URL('../src/shared/subtitles/service.ts', import.meta.url), 'utf8')

describe('where the split runs', () => {
  it('imports the transform', async () => {
    expect(await service()).toMatch(/import \{[^}]*splitLongCues[^}]*\} from '\.\/cues\.js'/s)
  })

  it('splits what a download produced', async () => {
    const source = await service()
    const body = region(source, 'export async function fetchSubtitle', '* Waiting for a service')
    expect(body).toContain('splitLongCues(parsed.cues)')
  })

  it('splits what either engine transcribed, in one place', async () => {
    const source = await service()
    const body = region(source, 'export async function transcribe(', 'async function transcribeLocally')
    expect(body).toContain('splitLongCues(')
    // The two engine functions do not each do it for themselves.
    const local = region(source, 'async function transcribeLocally', 'async function transcribeRemotely')
    expect(local).not.toContain('splitLongCues')
  })

  it('splits what the model translated', async () => {
    const source = await service()
    const body = region(source, 'export async function translate(')
    expect(body).toContain('splitLongCues(applyTranslation(cues, translated))')
  })

  it('leaves what is read for inspection exactly as it is', async () => {
    const source = await service()
    const embedded = region(source, 'export async function readEmbedded', 'export async function readSubtitleFile')
    const file = region(source, 'export async function readSubtitleFile', 'export async function checkTiming')
    expect(embedded).not.toContain('splitLongCues')
    expect(file).not.toContain('splitLongCues')
  })
})
