# Readable Subtitle Cues Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Break the long cues Whisper produces into cues of at most two readable lines, cut at sentence and clause boundaries, with plausible timings.

**Architecture:** Four pure functions added to `src/shared/subtitles/cues.ts`, the module that already owns cue arithmetic — one to lay text onto at most two lines, one to choose where to cut, one to divide a cue's span across its pieces, and the public transform that ties them together. Three producers in `service.ts` then call the public transform on their way out, so the cues the dialog previews are the cues that get muxed.

**Tech Stack:** TypeScript (strict), vitest, no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-16-subtitle-cue-splitting-design.md`

## Global Constraints

- At most **2 lines** per cue, at most **42 characters** per line; **16** for CJK and other full-width scripts.
- Minimum on-screen time **1000 ms** per piece, best-effort — only ever taken from siblings inside the same split, never from a neighbouring cue, never extending past the original span.
- A **40 ms** gap between consecutive pieces, carved off the end of the earlier piece, and dropped for any piece too short to afford it.
- Cut-point priority, highest first: sentence end (`.` `!` `?` `…` + whitespace, excluding abbreviations and decimals) → clause end (`,` `;` `:` `—` + whitespace) → after a closing bracket or quotation mark → the last whitespace that fits. **Never inside a word**; a single word longer than the limit overflows rather than being hyphenated.
- The first piece keeps the original `startMs`; the last keeps the original `endMs`.
- **A cue that already fits is returned as the same object**, hard line breaks intact. Minimum-duration and gap rules apply only to cues that were actually split.
- SRT styling that Plex renders (`<i>`, `<b>`, `<u>`) must be closed at the end of the earlier piece and reopened at the start of the later one when a cut lands inside it.
- Applied in `transcribe()`, `translate()` and `fetchSubtitle()`. **Not** in `readEmbedded()` or `readSubtitleFile()`.
- No new setting. No change to either engine's command line or request shape.
- No AI attribution in any commit message. Comments explain *why*, in prose, matching the file's existing voice.
- `npm run typecheck` (both tsconfigs) and `npx vitest run` pass at every commit.

## Review Focus

- **A cue with a zero or inverted span** (`endMs <= startMs`), which a bad engine or a bad download produces — proportional division must not emit `NaN` or out-of-order cues. *(Task 3)*
- **A cue whose text is empty or whitespace after cleaning** — the weight total must not be zero, and division must not produce a piece with no text. *(Task 3)*
- **A single word longer than the limit** — a URL, a German compound, a run of Thai — must overflow as one piece rather than loop forever or be cut mid-word. *(Task 2)*
- **Text exactly at the limit** (42 characters, two full lines of 42) must be left untouched, not split; 43 must be split. *(Task 1)*
- **An unclosed `<i>` already in the source text** — the balancer must not emit a `</i>` for a tag nobody opened. *(Task 2)*

---

### Task 1: Fitting text onto the screen

**Files:**
- Modify: `src/shared/subtitles/cues.ts` (new exports, after `cleanCueText`)
- Test: `tests/subtitle-readability.test.ts` (create)

**Interfaces:**
- Consumes: `Cue` from the same file.
- Produces:
  - `export const MAX_LINES = 2`
  - `export const LINE_LIMIT = 42`
  - `export const WIDE_LINE_LIMIT = 16`
  - `export function lineLimitFor(text: string): number` — `WIDE_LINE_LIMIT` when the text is predominantly full-width (CJK, Hangul, kana, Thai), `LINE_LIMIT` otherwise.
  - `export function wrapCueText(text: string, limit: number): string | undefined` — the text laid onto at most `MAX_LINES` lines of at most `limit` characters each, joined by `\n`; `undefined` when that is impossible.

- [ ] **Step 1: Write the failing tests**

```ts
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
})
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npx vitest run tests/subtitle-readability.test.ts`
Expected: FAIL — `lineLimitFor` and `wrapCueText` are not exported.

- [ ] **Step 3: Implement the three constants, `lineLimitFor` and `wrapCueText` in `cues.ts`**

Line length is measured on the text with SRT styling tags removed, because `<i>` occupies no pixels. `lineLimitFor` counts how many of the text's letters fall in the full-width ranges and takes the wide limit when they are the majority of them, so a Latin name inside Japanese dialogue does not flip the budget. `wrapCueText` returns the text unchanged when it already fits on one line, keeps existing hard breaks when there are at most `MAX_LINES` of them and each fits, and otherwise scans the candidate space positions for the one that leaves the two lines most even.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npx vitest run tests/subtitle-readability.test.ts`
Expected: PASS

- [ ] **Step 5: Typecheck, then commit**

```bash
npm run typecheck
git add src/shared/subtitles/cues.ts tests/subtitle-readability.test.ts
git commit -m "Lay a cue's words onto at most two lines a viewer can read"
```

---

### Task 2: Choosing where to cut

**Files:**
- Modify: `src/shared/subtitles/cues.ts` (new export, after `wrapCueText`)
- Test: `tests/subtitle-readability.test.ts`

**Interfaces:**
- Consumes: `wrapCueText`, `MAX_LINES` from Task 1.
- Produces: `export function cutText(text: string, limit: number): string[]` — the text as one or more pieces, each of which `wrapCueText` can lay out at `limit` (except a piece that is a single over-long word), each with its styling tags balanced. Always returns at least one piece. Returns `[text]` unchanged when the text already fits.

- [ ] **Step 1: Write the failing tests**

```ts
import { cutText } from '@shared/subtitles/cues.js'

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
    expect(pieces.some((piece) => piece.endsWith('98.'))).toBe(false)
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
      'He did not believe me, and he said so,</i> loudly, in front of everyone who was still standing in that room',
      42
    )
    // The risk is conjuring an opener for it, and stranding a closer at a
    // piece's front where it styles nothing.
    expect(pieces.join(' ')).not.toContain('<i>')
    expect(pieces.some((piece) => piece.startsWith('</'))).toBe(false)
  })

  it('does not leave a two-word runt at the end', () => {
    const pieces = cutText(
      'He said he would be back before the others noticed that anything had gone, but he was wrong about that',
      42
    )
    expect(pieces[pieces.length - 1].split(' ').length).toBeGreaterThan(2)
  })
})
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npx vitest run tests/subtitle-readability.test.ts -t 'cutting a long cue'`
Expected: FAIL — `cutText` is not exported.

- [ ] **Step 3: Implement `cutText(text: string, limit: number): string[]` in `cues.ts`**

Recursive descent, not a single pass: when the whole text fits, return it; otherwise score every boundary that leaves a first piece which fits, by the priority in Global Constraints with a tie-break toward the boundary nearest the middle of what is left, cut there, and recur on the remainder. The runt rule falls out of preferring the middle. Abbreviations and decimals are excluded by requiring whitespace after the mark and rejecting a mark preceded by a digit or by a short capitalised token. After the pieces are chosen, walk each one tracking which of `<i>`, `<b>`, `<u>` are open: close what is open at the piece's end and reopen it at the next piece's start, ignoring a closing tag with no matching opener.

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npx vitest run tests/subtitle-readability.test.ts`
Expected: PASS

- [ ] **Step 5: Typecheck, then commit**

```bash
npm run typecheck
git add src/shared/subtitles/cues.ts tests/subtitle-readability.test.ts
git commit -m "Cut a long cue where a reader expects a pause, never inside a word"
```

---

### Task 3: The transform

**Files:**
- Modify: `src/shared/subtitles/cues.ts` (new export, beside `shiftCues` and `scaleCues`)
- Test: `tests/subtitle-readability.test.ts`

**Interfaces:**
- Consumes: `cutText` (Task 2), `wrapCueText` and `lineLimitFor` (Task 1), `Cue`.
- Produces:
  - `export const MIN_CUE_MS = 1000`
  - `export const CUE_GAP_MS = 40`
  - `export function splitLongCues(cues: readonly Cue[]): Cue[]`

- [ ] **Step 1: Write the failing tests**

```ts
import { CUE_GAP_MS, MIN_CUE_MS, splitLongCues, type Cue } from '@shared/subtitles/cues.js'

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
})
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npx vitest run tests/subtitle-readability.test.ts -t 'splitting long cues'`
Expected: FAIL — `splitLongCues` is not exported.

- [ ] **Step 3: Implement `MIN_CUE_MS`, `CUE_GAP_MS` and `splitLongCues(cues: readonly Cue[]): Cue[]` in `cues.ts`**

For each cue: take `limit = lineLimitFor(cue.text)`; if `wrapCueText(cue.text, limit)` returns the cue's own text, or the text is blank, push the original object and move on. Otherwise cut it, then divide the span.

The division, which the signature and tests do not determine:

- Span is `Math.max(0, endMs - startMs)`, so an inverted cue collapses to a point rather than running backwards.
- Each piece's weight is its visible character count with tags stripped, floored at 1 so a punctuation-only piece cannot make the total zero.
- Cumulative boundaries: `boundary(k) = startMs + Math.round(span * cumulativeWeight(k) / totalWeight)`.
- When `span >= pieces.length * MIN_CUE_MS`, walk the boundaries forward pushing any that leaves its piece shorter than `MIN_CUE_MS`, then walk back from the end doing the same, so the shortfall is taken from whichever sibling has the most to give. When the span is smaller than that, leave the proportional boundaries alone.
- Piece *k* runs from its boundary to the next, less `CUE_GAP_MS`, and the gap is dropped for any piece it would reduce to nothing or less. The first piece keeps `startMs`, the last keeps `endMs`.
- Each piece's text is `wrapCueText(piece, limit) ?? piece`, so a piece that cannot fit — one enormous word — still goes out rather than being dropped.

- [ ] **Step 4: Run the whole suite**

Run: `npm run typecheck && npx vitest run`
Expected: all tests pass, including the existing 2158.

- [ ] **Step 5: Commit**

```bash
git add src/shared/subtitles/cues.ts tests/subtitle-readability.test.ts
git commit -m "Divide a split cue's span across its pieces by how much there is to read"
```

---

### Task 4: Running it where cues are produced

**Files:**
- Modify: `src/shared/subtitles/service.ts` — `fetchSubtitle` return (`:341`), `transcribe` returns (both branches, around `:870`), `translate` return (`:1193`)
- Modify: `src/shared/subtitles/cues.ts` — nothing; import only
- Test: `tests/subtitle-readability.test.ts`

**Interfaces:**
- Consumes: `splitLongCues` (Task 3).
- Produces: nothing new. `Transcription`, `Translation` and `fetchSubtitle`'s return shape are unchanged. `Translation.untranslated` stays indexed against the pre-split list — only its length is read, at `tauri.ts:996`.

- [ ] **Step 1: Write the failing tests**

```ts
import { readFile } from 'node:fs/promises'

const service = (): Promise<string> => readFile(new URL('../src/shared/subtitles/service.ts', import.meta.url), 'utf8')

describe('where the split runs', () => {
  it('imports the transform', async () => {
    expect(await service()).toMatch(/import \{[^}]*splitLongCues[^}]*\} from '\.\/cues\.js'/s)
  })

  it('splits what a download produced', async () => {
    const source = await service()
    const body = source.slice(source.indexOf('export async function fetchSubtitle'), source.indexOf('* Waiting for a service'))
    expect(body).toContain('splitLongCues(parsed.cues)')
  })

  it('splits what either engine transcribed, in one place', async () => {
    const source = await service()
    const body = source.slice(source.indexOf('export async function transcribe('), source.indexOf('async function transcribeLocally'))
    expect(body).toContain('splitLongCues(')
    // The two engine functions do not each do it for themselves.
    const local = source.slice(source.indexOf('async function transcribeLocally'), source.indexOf('async function transcribeRemotely'))
    expect(local).not.toContain('splitLongCues')
  })

  it('splits what the model translated', async () => {
    const source = await service()
    const body = source.slice(source.indexOf('export async function translate('))
    expect(body).toContain('splitLongCues(applyTranslation(cues, translated))')
  })

  it('leaves what is read for inspection exactly as it is', async () => {
    const source = await service()
    const embedded = source.slice(source.indexOf('export async function readEmbedded'), source.indexOf('export async function readSubtitleFile'))
    const file = source.slice(source.indexOf('export async function readSubtitleFile'), source.indexOf('export async function checkTiming'))
    expect(embedded).not.toContain('splitLongCues')
    expect(file).not.toContain('splitLongCues')
  })
})
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npx vitest run tests/subtitle-readability.test.ts -t 'where the split runs'`
Expected: FAIL — `splitLongCues` appears nowhere in `service.ts`.

- [ ] **Step 3: Add the import and the four call sites**

Add `splitLongCues` to the existing `./cues.js` import at `service.ts:46`. Then: `fetchSubtitle` returns `{ cues: splitLongCues(parsed.cues), text }`, leaving `text` the raw download. `transcribe` wraps the outcomes of both `transcribeLocally` and `transcribeRemotely` — split there, once, so the two engines cannot drift apart, and leave a `ProviderProblem` untouched. `translate` returns `cues: splitLongCues(applyTranslation(cues, translated))`, after `untranslated` has been computed from the pre-split list. A short comment at the `transcribe` site saying why it is there and not in the two engine functions.

- [ ] **Step 4: Run the whole suite and build**

Run: `npm run typecheck && npx vitest run && npm run renderer:build`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/shared/subtitles/service.ts tests/subtitle-readability.test.ts
git commit -m "Split long cues wherever a subtitle is produced, not where one is read"
```
