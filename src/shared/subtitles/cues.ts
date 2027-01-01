/**
 * The cue list: the one shape every subtitle in this app passes through.
 *
 * A subtitle track reaches Video File Fixer four ways — pulled out of the film,
 * downloaded from a service, transcribed from the audio, or translated from
 * another track — and all four want the same things done to them: shifted,
 * stretched, compared against speech, written back out. So they all become a
 * list of cues first, and everything downstream is written against that one
 * type rather than against four file formats.
 *
 * Milliseconds, as integers, because that is the finest unit any of the
 * formats can express and the only one that survives a round trip. SRT writes
 * hundredths of a second in some tools and thousandths in others; ASS writes
 * hundredths. Keeping the internal unit finer than every format means nothing
 * is lost on the way in, and rounding happens once, on the way out.
 */

/** One subtitle, with the time it appears and the time it goes away. */
export interface Cue {
  /** Milliseconds from the start of the film. */
  startMs: number
  endMs: number
  /**
   * The text, with its line breaks as newlines.
   *
   * Styling that SRT itself understands (`<i>`, `<b>`, `<u>`) is kept, because
   * Plex renders it and throwing it away would flatten emphasis the author
   * meant. Everything else — ASS override blocks, positioning, karaoke timing —
   * is gone by this point: it describes where on screen the words go, which is
   * exactly what plain SRT cannot promise.
   */
  text: string
}

/** What a parse turned up, and what it had to tolerate to get there. */
export interface ParsedCues {
  cues: Cue[]
  /** The format it turned out to be. */
  format: 'srt' | 'vtt' | 'ass' | 'unknown'
  /**
   * Blocks that were skipped because they had no usable timecode.
   *
   * Reported rather than thrown: a downloaded file with three bad blocks out
   * of nine hundred is a usable subtitle, and refusing all of it over them
   * helps nobody. A file where this is most of the blocks is a different
   * matter, which is why the count is here to be judged.
   */
  skipped: number
}

/* ------------------------------------------------------------------ *
 * Decoding
 * ------------------------------------------------------------------ */

/**
 * Legacy encodings by the language the subtitle claims to be in.
 *
 * Subtitle files are old. A Russian subtitle from a tracker is far more often
 * windows-1251 than UTF-8, and decoded as UTF-8 it is not merely wrong — every
 * Cyrillic byte is invalid, so the text comes out as replacement characters and
 * the file looks empty of words. There is no byte order mark and no header to
 * say so; the only hints are the bytes themselves and what language the file
 * was offered as.
 *
 * So this is a fallback list, consulted only after strict UTF-8 has already
 * failed. It cannot be wrong in the dangerous direction: a file that decodes
 * cleanly as UTF-8 never reaches it.
 */
const LEGACY_ENCODINGS: Record<string, string> = {
  rus: 'windows-1251',
  ukr: 'windows-1251',
  bul: 'windows-1251',
  srp: 'windows-1251',
  mac: 'windows-1251',
  bel: 'windows-1251',
  gre: 'windows-1253',
  ell: 'windows-1253',
  tur: 'windows-1254',
  heb: 'windows-1255',
  ara: 'windows-1256',
  pol: 'windows-1250',
  cze: 'windows-1250',
  ces: 'windows-1250',
  slo: 'windows-1250',
  slk: 'windows-1250',
  hun: 'windows-1250',
  rum: 'windows-1250',
  ron: 'windows-1250',
  hrv: 'windows-1250',
  slv: 'windows-1250',
  chi: 'gb18030',
  zho: 'gb18030',
  jpn: 'shift_jis',
  kor: 'euc-kr',
  tha: 'windows-874'
}

/** What a byte order mark at the front says the file is. */
function byteOrderMark(bytes: Uint8Array): { encoding: string; skip: number } | undefined {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { encoding: 'utf-8', skip: 3 }
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return { encoding: 'utf-16le', skip: 2 }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return { encoding: 'utf-16be', skip: 2 }
  return undefined
}

/**
 * Turn a downloaded subtitle's bytes into text.
 *
 * In order: a byte order mark if there is one, then strict UTF-8, then the
 * legacy encoding that goes with the language it was offered as, then
 * windows-1252 — which is the one encoding that cannot fail, since every byte
 * maps to something. The result of that last step may be mojibake, and that is
 * the honest outcome: the bytes did not say what they were and nothing in the
 * file disagreed.
 *
 * `language` is the ISO 639-2/B tag the *service* said the file was in, not
 * anything read out of the file. It is a hint about which legacy codepage to
 * reach for and is used for nothing else.
 */
export function decodeSubtitleBytes(bytes: Uint8Array, language?: string): string {
  const mark = byteOrderMark(bytes)
  if (mark) {
    const body = bytes.subarray(mark.skip)
    try {
      return new TextDecoder(mark.encoding).decode(body)
    } catch {
      // A runtime without UTF-16 support is not one this app runs in, but a
      // decoder that cannot be constructed must not lose the file.
    }
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    // Not UTF-8. Which is ordinary for a subtitle, and the reason this
    // function exists at all.
  }

  const legacy = language ? LEGACY_ENCODINGS[language.toLowerCase()] : undefined
  if (legacy) {
    try {
      return new TextDecoder(legacy).decode(bytes)
    } catch {
      // An encoding the webview does not carry; fall through to the one it
      // certainly does.
    }
  }

  return new TextDecoder('windows-1252').decode(bytes)
}

/* ------------------------------------------------------------------ *
 * Timecodes
 * ------------------------------------------------------------------ */

/**
 * `HH:MM:SS,mmm` and every variation of it these formats actually use.
 *
 * Hours are optional because WebVTT makes them optional. The separator before
 * the fraction may be a comma or a full stop because SRT says comma, WebVTT
 * says full stop, and real files of both kinds use either. The fraction may be
 * two digits (ASS) or three (everything else), and is read as a fraction of a
 * second rather than as milliseconds so that `.5` means half a second and not
 * five.
 */
const TIMECODE = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/

export function parseTimecode(value: string): number | undefined {
  const match = TIMECODE.exec(value.trim())
  if (!match) return undefined
  const [, hours, minutes, seconds, fraction] = match
  const whole = Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds)
  // "5" is five tenths, "05" is five hundredths, "005" is five thousandths.
  const fractional = fraction ? Number(fraction) / 10 ** fraction.length : 0
  return Math.round(whole * 1000 + fractional * 1000)
}

/** `HH:MM:SS,mmm`, which is the only form SRT is reliably read in. */
export function formatTimecode(ms: number): string {
  const clamped = Math.max(0, Math.round(ms))
  const hours = Math.floor(clamped / 3_600_000)
  const minutes = Math.floor((clamped % 3_600_000) / 60_000)
  const seconds = Math.floor((clamped % 60_000) / 1000)
  const milliseconds = clamped % 1000
  const pad = (value: number, width = 2): string => String(value).padStart(width, '0')
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)},${pad(milliseconds, 3)}`
}

/* ------------------------------------------------------------------ *
 * Text
 * ------------------------------------------------------------------ */

/** ASS override blocks: `{\an8}`, `{\pos(192,230)}`, `{\k45}`. */
const ASS_OVERRIDES = /\{[^}]*\}/g
/** Everything SRT does not render, which is every tag but these four. */
const UNRENDERED_TAGS = /<(?!\/?(?:i|b|u|font)\b)[^>]*>/gi

/**
 * Reduce one cue's text to what plain SRT can honestly carry.
 *
 * Positioning is the thing being dropped, and dropping it is the point: an ASS
 * subtitle places a sign translation in the top-right corner over the sign it
 * translates, and plain SRT has no way to say that. Keeping the override
 * block would put `{\an8}` on screen as text. So the words survive and the
 * staging does not, which is the same trade the app already makes when it
 * writes a styled track out rather than burning it in.
 */
export function cleanCueText(raw: string): string {
  return raw
    .replace(ASS_OVERRIDES, '')
    // ASS writes its line breaks as \N (hard) and \n (soft).
    .replace(/\\N/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(UNRENDERED_TAGS, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim()
}

/* ------------------------------------------------------------------ *
 * Fitting text onto the screen
 * ------------------------------------------------------------------ */

/** The most lines a cue may show: a third line starts covering the picture. */
export const MAX_LINES = 2
/** Characters a line may hold before a viewer has to hunt along it for the end. */
export const LINE_LIMIT = 42
/**
 * The same budget for full-width scripts, whose characters are about twice as
 * wide as a Latin letter and so fill the screen in about half as many.
 */
export const WIDE_LINE_LIMIT = 16

/** CJK ideographs, kana and Hangul: the scripts drawn a full cell wide. */
const FULL_WIDTH = /[ᄀ-ᇿ぀-ヿ㐀-䶿一-鿿가-힯豈-﫿ｦ-ﾟ]/u
/**
 * The scripts with no word space to break at: the full-width ones, and Thai.
 *
 * These were one list, and Thai was in it, which made Thai full width. It is
 * not. Thai letters are about as wide as Latin ones, and its tone marks and
 * vowel signs stack above and below taking no width at all, so the sixteen
 * characters the wide budget allows is less than half a line of it — every
 * Thai cue past about four words was cut into pieces that did not need
 * cutting. The broadcast guideline for Thai is the same forty-two as Latin.
 *
 * Two facts about a script had been written down as one. "No space to break
 * at" is the one Thai shares with Japanese; "twice as wide" is the one it
 * does not, and only the second decides the budget.
 */
const SPACELESS = /[฀-๿ᄀ-ᇿ぀-ヿ㐀-䶿一-鿿가-힯豈-﫿ｦ-ﾟ]/u
/**
 * A combining mark: a Thai tone mark or vowel sign, and the same thing in any
 * other script.
 *
 * It is drawn onto the character before it and has no width of its own, so a
 * break between the two puts it at the head of the next line attached to
 * nothing. Only the between-characters break has to care — a break at a space
 * can never land here, because a mark never follows one.
 */
const COMBINING = /\p{M}/u
/** A letter in any script; spaces, digits and punctuation say nothing about language. */
const LETTER = /\p{L}/u
/** Any tag at all: none of them occupy a pixel, so none of them count. */
const TAG = /<[^>]*>/g

/** How many characters of the text land on screen, with the markup left out. */
function visibleLength(text: string): number {
  return [...text.replace(TAG, '')].length
}

/**
 * Where each tag sits in the text, as [start, end) offsets.
 *
 * Read from the whole string rather than guessed from what precedes a cut: a
 * `<` that never closes (`I <3 you`) is just a character, and judging by the
 * prefix alone would call every position after it "inside a tag" and so rule
 * out every cut the text has.
 */
function tagSpans(text: string): Array<readonly [number, number]> {
  return [...text.matchAll(TAG)].map((tag) => [tag.index, tag.index + tag[0].length] as const)
}

/** Whether a cut at this offset would leave a tag open: `<font` on one line, `color=...>` on the next. */
function insideTag(spans: ReadonlyArray<readonly [number, number]>, at: number): boolean {
  return spans.some(([start, end]) => start < at && at < end)
}

/**
 * Whitespace a line may be broken at. A no-break space is left out because an
 * author puts one there precisely to forbid a break, and cutting at it would
 * both defy that and swallow the character.
 */
const BREAKABLE_SPACE = /[^\S\u00a0\u202f]/
const BREAKABLE_GAP = /[^\S\u00a0\u202f]+/g

/**
 * The line budget for a piece of text.
 *
 * Decided by the majority of the letters rather than by all of them, because
 * real dialogue mixes scripts: a Japanese line that names Michael in katakana,
 * or quotes a brand in Latin letters, is still a Japanese line and still needs
 * the short budget. Counting only letters keeps the spaces, digits and
 * punctuation — which every script shares — from tipping the vote.
 */
export function lineLimitFor(text: string): number {
  return mostly(text, FULL_WIDTH) ? WIDE_LINE_LIMIT : LINE_LIMIT
}

/** Whether most of the letters in the text belong to a given script family. */
function mostly(text: string, script: RegExp): boolean {
  let hits = 0
  let letters = 0
  for (const char of text.replace(TAG, '')) {
    if (!LETTER.test(char)) continue
    letters++
    if (script.test(char)) hits++
  }
  return hits * 2 > letters
}

/**
 * Whether the text is in a script that offers no word space to break at, and
 * so may be broken between characters.
 *
 * Asked apart from the budget, because the two answers differ for Thai. It
 * says what the script allows, not what this line contains — the callers
 * still check that the line really has no breakable space in it, because a
 * Japanese cue with spaces in it has somewhere better to break.
 */
export function spacelessScript(text: string): boolean {
  return mostly(text, SPACELESS)
}

/**
 * Lay text onto at most two lines of at most `limit` characters, or say it
 * cannot be done.
 *
 * Text that already fits is left exactly as the author wrote it, hard breaks
 * and the two-speaker dashes included — re-flowing a line someone broke on
 * purpose would only be changing it. Anything else is flattened and broken at
 * the space that leaves the two lines most nearly even, because a short line
 * stacked on a long one reads as a stutter, where two similar ones read as one
 * thought. It breaks only at a space: a word split down the middle is worse
 * than a cue that is refused and handed to something that can cut it in time.
 *
 * The exception is a script written without spaces. Japanese, Chinese and Thai
 * have no space to break at, and a break between any two characters is where
 * those scripts are subtitled anyway. The condition is the script, not merely
 * the absence of whitespace: a Latin run with no space in it is one word, too
 * long for the line, and cutting it down the middle would be exactly the harm
 * the rule above exists to prevent. Likewise text that has spaces but no space
 * that fits is a spaced script with a word too long for the line.
 */
export function wrapCueText(text: string, limit: number): string | undefined {
  const lines = text.split('\n')
  if (lines.length <= MAX_LINES && lines.every((line) => visibleLength(line) <= limit)) return text

  // Whether the script uses spaces is a fact about what the author wrote, so it
  // is read before the lines are joined: joining with a space would otherwise
  // make every hard-broken Japanese cue look like it had one.
  const spaceless = !BREAKABLE_SPACE.test(text.replace(/\n/g, '')) && spacelessScript(text)
  const flat = spaceless ? lines.join('') : lines.join(' ').replace(/ {2,}/g, ' ').trim()
  if (visibleLength(flat) <= limit) return flat

  if (spaceless) {
    const chars = [...flat]
    const spans = tagSpans(flat)
    let best: string | undefined
    let bestGap = Infinity
    let offset = chars[0].length
    for (let at = 1; at < chars.length; offset += chars[at].length, at++) {
      if (insideTag(spans, offset)) continue
      // Japanese typesetting never starts a line with a stop or a closing
      // bracket, nor ends one on an opening bracket.
      if (NO_LINE_START.test(chars[at]) || NO_LINE_END.test(chars[at - 1])) continue
      if (COMBINING.test(chars[at])) continue
      const first = chars.slice(0, at).join('')
      const second = chars.slice(at).join('')
      const firstLength = visibleLength(first)
      const secondLength = visibleLength(second)
      if (firstLength > limit || secondLength > limit) continue
      const gap = Math.abs(firstLength - secondLength)
      if (gap < bestGap) {
        bestGap = gap
        best = `${first}\n${second}`
      }
    }
    return best
  }

  const spans = tagSpans(flat)
  let best: string | undefined
  let bestGap = Infinity
  for (let at = flat.indexOf(' '); at >= 0; at = flat.indexOf(' ', at + 1)) {
    // A tag may carry a space of its own, and that one is not a break.
    if (insideTag(spans, at)) continue
    const first = flat.slice(0, at)
    const second = flat.slice(at + 1)
    const firstLength = visibleLength(first)
    const secondLength = visibleLength(second)
    if (firstLength > limit || secondLength > limit) continue
    const gap = Math.abs(firstLength - secondLength)
    if (gap < bestGap) {
      bestGap = gap
      best = `${first}\n${second}`
    }
  }
  return best
}

/** Where a cut would land: the first piece ends at `at`, the rest begins at `restAt`. */
interface CutPoint {
  at: number
  restAt: number
  rank: number
}

const RANK_SENTENCE = 4
const RANK_CLAUSE = 3
const RANK_CLOSER = 2
const RANK_SPACE = 1
const RANK_CHARACTER = 0

/** Characters that may not begin a line, and those that may not end one. */
const NO_LINE_START = /^[、。，．！？；：）」』】]$/
const NO_LINE_END = /^[（「『【]$/

const SENTENCE_MARKS = '.!?…。！？'
const CLAUSE_MARKS = ',;:—、；：'
/** Marks that end a thought in a script written without spaces, so need no space after them. */
const WIDE_MARKS = '。！？、；：'
const CLOSERS = ')\\]}"”’»」』）'
const TRAILING_TAGS = /(?:<[^>]*>)+$/
const TRAILING_CLOSERS = new RegExp(`[${CLOSERS}]+$`)
/**
 * Words whose full stop is part of the word: a cut after one would strand a
 * title from its name. A list rather than "any short capitalised word" because
 * that rule also swallows "No." and "Go.", which are whole sentences, and a cut
 * missed at an unlisted abbreviation costs far less than a wrong one at a real
 * sentence end.
 */
const ABBREVIATIONS = new Set(['mr.', 'mrs.', 'ms.', 'dr.', 'prof.', 'sr.', 'jr.', 'st.', 'mt.', 'vs.', 'capt.', 'col.', 'gen.', 'gov.', 'lt.', 'sgt.'])
const STYLE_TAG = /^<(\/?)(i|b|u|font)\b[^>]*>$/i

/** Whether the full stop ending this text belongs to an abbreviation, an initial or a list marker. */
function endsInAbbreviation(text: string): boolean {
  const word = (text.match(/(\S+)$/)?.[1] ?? '').replace(/^[(["“‘]+/, '')
  return (
    ABBREVIATIONS.has(word.toLowerCase()) ||
    // An initial, but not "I": "so did I." is a sentence that happens to end there.
    /^[A-HJ-Z]\.$/.test(word) ||
    /^(?:[a-z]\.){2,}$/i.test(word) ||
    // A list marker ("1.", "12."), but not a year: "born in 1998." ends a sentence.
    /^\d{1,2}\.$/.test(word)
  )
}

/** How good a place the end of this text is to cut, by how complete a thought it closes. */
function rankEnd(head: string): number {
  const bare = head.replace(TRAILING_TAGS, '')
  const core = bare.replace(TRAILING_CLOSERS, '')
  const mark = core.slice(-1)
  if (SENTENCE_MARKS.includes(mark) && !(mark === '.' && endsInAbbreviation(core))) return RANK_SENTENCE
  if (CLAUSE_MARKS.includes(mark)) return RANK_CLAUSE
  return core !== bare ? RANK_CLOSER : RANK_SPACE
}

/** Every place the text could be cut, each ranked by the pause a reader would expect there. */
function cutPoints(text: string): CutPoint[] {
  const points = new Map<number, CutPoint>()
  const spans = tagSpans(text)
  const add = (at: number, restAt: number, rank: number): void => {
    if (at <= 0 || restAt >= text.length || insideTag(spans, at)) return
    const known = points.get(at)
    if (!known || known.rank < rank) points.set(at, { at, restAt, rank })
  }

  for (const gap of text.matchAll(BREAKABLE_GAP)) {
    add(gap.index, gap.index + gap[0].length, rankEnd(text.slice(0, gap.index)))
  }

  // A script written without spaces marks its pauses with full-width
  // punctuation and nothing after it, so the boundary is the mark itself, taken
  // together with whatever closes around it.
  const spaceless = !BREAKABLE_SPACE.test(text) && spacelessScript(text)
  let offset = 0
  for (const char of text) {
    offset += char.length
    if (WIDE_MARKS.includes(char) || /[」』）]/.test(char)) {
      let end = offset
      for (;;) {
        const closing = text.slice(end).match(/^(?:<\/[^>]*>|[」』）])/)
        if (!closing) break
        end += closing[0].length
      }
      if (!/\s/.test(text.charAt(end))) add(end, end, rankEnd(text.slice(0, end)))
    } else if (spaceless) {
      // Never cut just before a mark or a closing tag: it would begin the next
      // piece with punctuation that belongs to the end of this one.
      const next = text.charAt(offset)
      if (WIDE_MARKS.includes(next) || /[」』）]/.test(next) || text.startsWith('</', offset)) continue
      if (COMBINING.test(next)) continue
      add(offset, offset, RANK_CHARACTER)
    }
  }
  return [...points.values()]
}

/**
 * Close what a cut leaves open and open it again on the far side, so each piece
 * is styled on its own. A closing tag with nothing to close is dropped rather
 * than carried: it styled nothing where it was, and at the front of a piece it
 * would only be stray markup.
 */
function balanceStyles(pieces: readonly string[]): string[] {
  const open: string[] = []
  return pieces.map((piece) => {
    const reopened = open.join('')
    const body = piece.replace(/<[^>]*>/g, (tag) => {
      const style = STYLE_TAG.exec(tag)
      if (!style) return tag
      const name = style[2].toLowerCase()
      if (!style[1]) {
        open.push(tag)
        return tag
      }
      const at = open.map((opener) => STYLE_TAG.exec(opener)?.[2].toLowerCase()).lastIndexOf(name)
      if (at < 0) return ''
      open.splice(at, 1)
      return tag
    })
    const closers = [...open]
      .reverse()
      .map((opener) => `</${STYLE_TAG.exec(opener)?.[2].toLowerCase()}>`)
      .join('')
    return reopened + body + closers
  })
}

/**
 * Break text that is too long for one cue into pieces that each are not.
 *
 * Each cut goes where a reader would pause anyway: the end of a sentence if
 * one is within reach, failing that a clause, failing that after a closing
 * bracket or quote, failing that at any space. A boundary only counts if the
 * piece before it can be laid out, which is the same test the screen applies,
 * so no second idea of "fits" can drift from it. Among boundaries of equal
 * standing the one nearest the middle of what is left wins, which is what keeps
 * a two-word runt from being stranded at the end.
 *
 * It never cuts inside a word. A word too long for any line overflows as a
 * piece of its own rather than being hyphenated; only a script written without
 * spaces, which has no words to protect, is ever cut at an arbitrary character.
 */
export function cutText(text: string, limit: number): string[] {
  const pieces: string[] = []
  let rest = text
  while (wrapCueText(rest, limit) === undefined) {
    const points = cutPoints(rest)
    if (points.length === 0) break
    const fitting = points.filter(
      (point) =>
        visibleLength(rest.slice(0, point.at)) <= limit * MAX_LINES &&
        wrapCueText(rest.slice(0, point.at), limit) !== undefined
    )
    let chosen: CutPoint
    if (fitting.length > 0) {
      const gap = (point: CutPoint): number =>
        Math.abs(visibleLength(rest.slice(0, point.at)) - visibleLength(rest.slice(point.restAt)))
      chosen = fitting.reduce((best, point) =>
        point.rank > best.rank || (point.rank === best.rank && gap(point) < gap(best)) ? point : best
      )
    } else {
      // Nothing fits, so a word is longer than the screen: cut straight after it.
      chosen = points.reduce((best, point) => (point.at < best.at ? point : best))
    }
    pieces.push(rest.slice(0, chosen.at))
    rest = rest.slice(chosen.restAt)
  }
  if (pieces.length === 0) return [text]
  pieces.push(rest)
  return balanceStyles(pieces)
}

/* ------------------------------------------------------------------ *
 * Parsing
 * ------------------------------------------------------------------ */

/** Everything before the first cue, plus the line endings, normalised away. */
function normalise(text: string): string {
  return text.replace(/^﻿/, '').replace(/\r\n?/g, '\n')
}

/**
 * Read an SRT or WebVTT file.
 *
 * The two differ in their header, their decimal separator and their optional
 * cue settings, and in nothing else that matters here — so one parser reads
 * both rather than two parsers sharing most of their code. Sequence numbers
 * are ignored entirely: they are decoration, they are wrong in plenty of real
 * files, and nothing downstream needs them.
 */
function parseSrtLike(text: string, format: 'srt' | 'vtt'): ParsedCues {
  const cues: Cue[] = []
  let skipped = 0

  for (const block of normalise(text).split(/\n{2,}/)) {
    const lines = block.split('\n').filter((line) => line.trim() !== '')
    if (lines.length === 0) continue
    // WebVTT's header, and the NOTE / STYLE / REGION blocks, are not cues.
    if (/^(?:WEBVTT|NOTE|STYLE|REGION)\b/.test(lines[0])) continue

    const arrow = lines.findIndex((line) => line.includes('-->'))
    if (arrow < 0) {
      skipped++
      continue
    }

    const [from, to] = lines[arrow].split('-->')
    const startMs = parseTimecode(from ?? '')
    // A WebVTT cue may carry settings after the end time — `line:90% align:middle`.
    const endMs = parseTimecode((to ?? '').trim().split(/\s+/)[0] ?? '')
    if (startMs === undefined || endMs === undefined) {
      skipped++
      continue
    }

    const body = cleanCueText(lines.slice(arrow + 1).join('\n'))
    if (body === '') continue
    cues.push({ startMs, endMs, text: body })
  }

  return { cues: sortCues(cues), format, skipped }
}

/**
 * Read the dialogue out of an SSA/ASS file.
 *
 * Only the events section, and only the `Dialogue:` lines in it. The field
 * order is declared by the section's own `Format:` line rather than fixed,
 * which real files do vary, so it is read rather than assumed — and the text
 * field is last by definition, since it is the one field allowed to contain
 * commas.
 */
function parseAss(text: string): ParsedCues {
  const cues: Cue[] = []
  let skipped = 0
  let fields: string[] = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text']

  for (const line of normalise(text).split('\n')) {
    const trimmed = line.trim()
    if (/^Format\s*:/i.test(trimmed)) {
      fields = trimmed
        .slice(trimmed.indexOf(':') + 1)
        .split(',')
        .map((field) => field.trim().toLowerCase())
      continue
    }
    if (!/^Dialogue\s*:/i.test(trimmed)) continue

    const startAt = fields.indexOf('start')
    const endAt = fields.indexOf('end')
    const textAt = fields.indexOf('text')
    if (startAt < 0 || endAt < 0 || textAt < 0) {
      skipped++
      continue
    }

    // Split only as far as the text field, so commas inside the text survive.
    const parts = trimmed.slice(trimmed.indexOf(':') + 1).split(',')
    const head = parts.slice(0, textAt)
    const body = parts.slice(textAt).join(',')
    const startMs = parseTimecode(head[startAt] ?? '')
    const endMs = parseTimecode(head[endAt] ?? '')
    if (startMs === undefined || endMs === undefined) {
      skipped++
      continue
    }

    const cleaned = cleanCueText(body)
    if (cleaned === '') continue
    cues.push({ startMs, endMs, text: cleaned })
  }

  return { cues: sortCues(cues), format: 'ass', skipped }
}

/**
 * Read a subtitle file of whichever kind it turns out to be.
 *
 * Sniffed from the content rather than taken from the file extension: a
 * download named `.srt` by a service is routinely an ASS file, and the
 * extension is the one piece of evidence nobody checked.
 */
export function parseCues(text: string): ParsedCues {
  const head = normalise(text).slice(0, 4096)
  if (/^\s*WEBVTT/.test(head)) return parseSrtLike(text, 'vtt')
  if (/\[Script Info\]/i.test(head) || /^\s*Dialogue\s*:/im.test(head)) return parseAss(text)
  if (head.includes('-->')) return parseSrtLike(text, 'srt')
  return { cues: [], format: 'unknown', skipped: 0 }
}

/* ------------------------------------------------------------------ *
 * Writing
 * ------------------------------------------------------------------ */

/**
 * Write cues out as SRT.
 *
 * SRT rather than anything richer because this is what goes beside the film:
 * every Plex client renders it without the server doing any work, which is the
 * entire reason the app rewrites a styled track as plain text in the first
 * place.
 */
export function formatSrt(cues: readonly Cue[]): string {
  const lines: string[] = []
  let index = 1
  for (const cue of cues) {
    if (cue.text.trim() === '') continue
    lines.push(String(index++))
    lines.push(`${formatTimecode(cue.startMs)} --> ${formatTimecode(cue.endMs)}`)
    lines.push(cue.text)
    lines.push('')
  }
  return lines.join('\n')
}

/* ------------------------------------------------------------------ *
 * Transforms
 * ------------------------------------------------------------------ */

/** In time order, which parsing does not guarantee and correlation requires. */
export function sortCues(cues: readonly Cue[]): Cue[] {
  return [...cues].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
}

/**
 * Move every cue by the same amount.
 *
 * A cue pushed before zero is clamped rather than dropped: the words are still
 * said, and a subtitle that begins at 00:00:00 is a far smaller wrong than one
 * whose opening lines are missing. A cue whose whole span lands before zero is
 * dropped, because there is nothing left of it to show.
 */
export function shiftCues(cues: readonly Cue[], deltaMs: number): Cue[] {
  const moved: Cue[] = []
  for (const cue of cues) {
    const endMs = cue.endMs + deltaMs
    if (endMs <= 0) continue
    moved.push({ ...cue, startMs: Math.max(0, cue.startMs + deltaMs), endMs })
  }
  return moved
}

/**
 * Stretch the timeline about a fixed point.
 *
 * This is the PAL speedup and its undoing: a subtitle timed against a 25 fps
 * broadcast transfer, laid over a 23.976 fps source, drifts apart steadily
 * rather than sitting at a constant offset — by the end of a two-hour film it
 * is nearly five minutes out. A shift cannot fix that and a scale can.
 *
 * `anchorMs` is the point that does not move. Zero is right for a pure frame
 * rate conversion, where the two timelines genuinely start together.
 */
export function scaleCues(cues: readonly Cue[], factor: number, anchorMs = 0): Cue[] {
  if (!Number.isFinite(factor) || factor <= 0) return [...cues]
  const at = (ms: number): number => Math.round(anchorMs + (ms - anchorMs) * factor)
  const scaled: Cue[] = []
  for (const cue of cues) {
    const endMs = at(cue.endMs)
    if (endMs <= 0) continue
    scaled.push({ ...cue, startMs: Math.max(0, at(cue.startMs)), endMs })
  }
  return scaled
}

/** The least a reader needs to take in a piece of a split cue, when the span has it to give. */
export const MIN_CUE_MS = 1000
/** Dark time between two pieces of one cue, so the change of text registers as a change. */
export const CUE_GAP_MS = 40

/**
 * Break every cue too long to read comfortably into several that are not.
 *
 * Whisper hands back cues that hold four or five sentences, which no one can
 * read before they are replaced. A cue that already fits is returned as the
 * very same object, hard line breaks and all: that is what makes this safe to
 * run over subtitles someone else wrote, and why the timing rules below apply
 * only to cues that were actually split.
 *
 * The original span is divided by how much each piece has to read, since a
 * three-word sentence and a thirty-word one do not deserve the same time. A
 * piece left under a second is given more from whichever sibling can spare it,
 * never from a neighbouring cue and never by running past the original end. A
 * span too short for that is divided as it stands rather than made up.
 */
export function splitLongCues(cues: readonly Cue[]): Cue[] {
  const out: Cue[] = []
  for (const cue of cues) {
    const limit = lineLimitFor(cue.text)
    if (cue.text.trim() === '' || wrapCueText(cue.text, limit) === cue.text) {
      out.push(cue)
      continue
    }
    const pieces = cutText(cue.text, limit)
    const count = pieces.length
    // An inverted cue collapses to a point rather than running backwards.
    const span = Math.max(0, cue.endMs - cue.startMs)
    // Floored at one so a piece that is only punctuation cannot zero the total.
    const weights = pieces.map((piece) => Math.max(1, visibleLength(piece)))
    const total = weights.reduce((sum, weight) => sum + weight, 0)
    const bounds: number[] = [cue.startMs]
    let running = 0
    for (const weight of weights) {
      running += weight
      bounds.push(cue.startMs + Math.round((span * running) / total))
    }
    // A piece's second is what it shows for, so every piece but the last also
    // has to cover the gap that is carved off its end.
    const slot = MIN_CUE_MS + CUE_GAP_MS
    if (span >= count * MIN_CUE_MS + (count - 1) * CUE_GAP_MS) {
      // Forward, then back: the first pass can push a late boundary past what
      // the end allows, and the second pulls it home, so the shortfall comes
      // from whichever sibling has the most to give.
      for (let at = 1; at < count; at++) bounds[at] = Math.max(bounds[at], bounds[at - 1] + slot)
      for (let at = count - 1; at >= 1; at--) {
        bounds[at] = Math.min(bounds[at], bounds[at + 1] - (at === count - 1 ? MIN_CUE_MS : slot))
      }
    }
    pieces.forEach((piece, at) => {
      const startMs = bounds[at]
      const gapped = bounds[at + 1] - CUE_GAP_MS
      // The gap is dropped for a piece it would reduce to nothing.
      const endMs = at < count - 1 && gapped > startMs ? gapped : bounds[at + 1]
      out.push({ ...cue, startMs, endMs, text: wrapCueText(piece, limit) ?? piece })
    })
  }
  return out
}

/**
 * The frame rate ratios worth testing when a subtitle drifts.
 *
 * Not an open search over every possible stretch: the ones that happen are
 * conversions between the four frame rates film and broadcast actually use,
 * and searching only those is both faster and far less likely to find a
 * convincing-looking ratio that is really just noise.
 */
export const FRAME_RATE_RATIOS: readonly { factor: number; label: string }[] = [
  { factor: 1, label: 'no change' },
  { factor: 25 / 23.976, label: '23.976 → 25 fps (PAL speedup)' },
  { factor: 23.976 / 25, label: '25 → 23.976 fps (PAL slowdown)' },
  { factor: 24 / 23.976, label: '23.976 → 24 fps' },
  { factor: 23.976 / 24, label: '24 → 23.976 fps' },
  { factor: 25 / 24, label: '24 → 25 fps' },
  { factor: 24 / 25, label: '25 → 24 fps' },
  { factor: 30 / 29.97, label: '29.97 → 30 fps' },
  { factor: 29.97 / 30, label: '30 → 29.97 fps' }
]

/** When the last cue goes away, which is as much of the film as it covers. */
export function cuesDurationMs(cues: readonly Cue[]): number {
  let last = 0
  for (const cue of cues) if (cue.endMs > last) last = cue.endMs
  return last
}
