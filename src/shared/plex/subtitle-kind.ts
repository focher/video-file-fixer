/**
 * What a subtitle track is for, worked out from its cues.
 *
 * Three subtitle rules in this app have never done anything, because they ask
 * a file what its subtitle tracks are and this library's files do not say:
 * no track titles, and largely no dispositions. So the app works it out from
 * the cues instead, and it does that in two passes which cost wildly
 * different amounts.
 *
 * The count pass is free. The probe reads ffprobe's frame count off every
 * subtitle stream during an ordinary scan, so a count is in hand before
 * anything has been opened for this question's sake. It is deliberately a
 * poor classifier and that is the point. A count can tell a junk track from a
 * real one and a forced track from a full one, because both of those
 * distinctions are about size. It cannot tell a full track from an SDH track
 * — an SDH track of a film is a full track with the sounds added, so both are
 * large — and it cannot tell two tracks apart at all, because two tracks with
 * the same number of cues are not the same track. For those two it gives no
 * answer at all: `undefined` is a state the panel and the rules show rather
 * than guess at, and answering `full` would be the free pass asserting the
 * one thing it has no evidence for, which a later rule would write into the
 * file as a track name that travels into Plex.
 *
 * The text pass is what lets it stop refusing, and it is not free: it needs
 * the words, and the words cost a full read of the film. So its input is
 * that text already in hand — strings, never a path — which means it can only
 * be reached where something has read the subtitles out for its own reasons
 * anyway. The reading, the decoding and the choosing of which tracks to read
 * belong to the caller; the arithmetic belongs here.
 *
 * Nothing in the text pass may throw, and that is a requirement rather than
 * good manners. It is built to be called from inside a repair, on text that
 * came out of a film that may be truncated, malformed, or not subtitles at
 * all. An empty file, a parse that comes back `unknown`, a track that decoded
 * to garbage: every one of those leaves the track undecided and raises
 * nothing, because a caller halfway through rewriting somebody's film must
 * never have to wrap a classification in a `try`.
 *
 * Nothing here performs work or reads a file, and nothing here may start to:
 * it is imported by the probe's consumers, the rules and the panel, and a
 * classification is a question with one answer given the same inputs.
 */

import { normalizeLanguage } from '../languages.js'
import { parseCues, type Cue, type ParsedCues } from '../subtitles/cues.js'
import type { SubtitleKindConfidence, SubtitleStream, SubtitleTrackKind } from '../types.js'

/*
 * `SubtitleTrackKind` and `SubtitleKindConfidence` are declared in
 * `../types.js`, beside the `SubtitleStream` fields that hold them, and are
 * not re-exported from here. A type that is a field's type belongs with the
 * field: every call site that will read `stream.identity` is already
 * importing `SubtitleStream` from there, so one home means one place to look
 * and no second path for the two to be imported by. This file owns the
 * question and the answer — the thresholds, the order of the tests and what
 * a count is entitled to conclude — and the vocabulary the answer is spoken
 * in is shared.
 */

/**
 * A classification and its standing, returned together on purpose. The two
 * fields on `SubtitleStream` are only meaningful as a pair, and a caller that
 * could write one without the other would eventually write a `read` kind with
 * no reading behind it.
 */
export interface SubtitleIdentityVerdict {
  identity: SubtitleTrackKind
  identityConfidence: SubtitleKindConfidence
}

/**
 * Every number the classifier turns on, in one place because they are
 * **measured starting points and not constants handed down**, and the next
 * person to hold a counter-example should be able to find all of them at once
 * and move one without hunting through the code for its twin.
 *
 * What was measured, on this library:
 *
 * - `SDH_BRACKET_SHARE` is the one with real evidence behind it. Two SDH
 *   tracks came out at 7% and 14% of their cues bracketed, parenthesised or
 *   prefixed with a speaker label; the full tracks of the same two files came
 *   out at 0%. 3% sits well under the lower of the two observed SDH tracks and
 *   well clear of the noise in a full track, which is the shape a threshold
 *   between two separated populations should have. It is a share of the
 *   track's own cues rather than a count of marked-up ones, because a
 *   two-hour film's SDH track carries several times the sound descriptions of
 *   a short's and both sit far above 3% of themselves; a count would have to
 *   be set low enough for the short and would then catch a long full track
 *   that happens to label a dozen off-screen speakers.
 * - `JUNK_AT_MOST` and `FORCED_FLOOR` and `FORCED_SHARE` are the design's
 *   figures, chosen to match what forced and junk tracks look like rather than
 *   derived from a measured distribution. A forced track carries the foreign
 *   dialogue and the signs of a film, which is tens to low hundreds of cues
 *   against a full track's thousands; the share catches that on a long film
 *   and the floor catches it on a short one, where 15% of a modest full track
 *   would fall below a legitimate forced track's own size.
 *
 * - `DUPLICATE_READ_SHARE` has no measurement behind it at all and is
 *   reasoned rather than observed, which is worth saying plainly because the
 *   other three at least come from somewhere. It asks how much of a track a
 *   read has to recover before the result may be treated as that track, and
 *   it is set low rather than high for one specific reason: ffprobe's
 *   `nb_frames` and a count of parsed cues are not always the same number on
 *   a legitimate file. An MP4 text track interleaves empty samples between
 *   the real ones, so the frame count can be around twice the cues, and a
 *   threshold at a half would call those perfectly good reads failures. A
 *   quarter sits clear of that and still catches the case it is for, which is
 *   an extraction that died partway and came back with the opening of the
 *   film. The direction of error is nearly free: this figure can only ever
 *   stop a track being dropped, never cause one to be, because `junk` is
 *   read off the container's own count and `duplicate` needs a signature
 *   this test can refuse to grant.
 *
 *   It is not free of everything, and the cost is the reason to think
 *   before moving it. A refused read withholds the *name* as well as the
 *   signature — `sdh` and `full` are gated on the same test, since a
 *   bracketed share measured over a fifth of a track is not a measurement
 *   of that track. So a container that inflated its frame counts far
 *   beyond the MP4 case this figure was set for would classify nothing at
 *   all, quietly and with no diagnostic saying why.
 *
 * - `READ_REACHES_SHARE` is reasoned too, and it is the other half of that
 *   test rather than a figure of its own: it asks the same question — did
 *   this read come back whole? — where the container promised no count to
 *   measure against, by looking at how far into the film the recovered cues
 *   reach. Half is deliberately far below where any complete subtitle track
 *   ends. Dialogue stops before the credits roll, a film can close on ten
 *   minutes of action with nothing said, and a track whose last line lands
 *   at the hour mark of a two-hour film is still plausibly whole; a read
 *   that died in the opening act is not, and that is the only case this is
 *   for. It fails the same safe way as the figure above — a refused read
 *   leaves the track where it is, unsigned and unnamed — and it needs the
 *   film's duration, which the caller has and this module never will.
 *
 * Treat a figure that misclassifies a real file as evidence, not as a rule
 * being broken.
 */
export const SUBTITLE_KIND_THRESHOLDS = {
  /** A track of this many cues or fewer holds no usable subtitles. */
  JUNK_AT_MOST: 5,
  /** No track above this many cues is forced, however large the file's largest is. */
  FORCED_FLOOR: 150,
  /** A forced track sits below this share of the file's largest subtitle track. */
  FORCED_SHARE: 0.15,
  /** Above this share of marked-up cues, a track is SDH rather than full. */
  SDH_BRACKET_SHARE: 0.03,
  /**
   * Below this share of the cues the container promised, a read did not
   * come back whole — so it neither signs the track for the duplicate
   * comparison nor names it.
   */
  DUPLICATE_READ_SHARE: 0.25,
  /**
   * How far into the film a read has to reach before it may be treated as
   * the whole of a track the container gave no count for.
   */
  READ_REACHES_SHARE: 0.5
} as const

/**
 * A track's cue count, but only when it is a count worth believing.
 *
 * The probe's number helper is `Number(value)` behind a finiteness check, and
 * `Number('')` is `0` rather than `NaN` — so an empty `nb_frames` string would
 * reach this module as a confident zero instead of as "the container did not
 * say". ffprobe writes `N/A` and not an empty string, so no file known to us
 * takes that path today, and the parser was rightly left alone over it. But
 * the damage would land here and not there: zero is five cues or fewer, five
 * cues or fewer is junk, junk is dropped, and a real subtitle track would go
 * missing from somebody's film because a string was empty.
 *
 * So a zero is not junk. It is undecided, which keeps the track and leaves the
 * question to the text pass, where an empty track reads as empty and a track
 * that was never empty reads as what it is. The opposite view is arguable — a
 * track genuinely reporting no cues is not worth keeping either — but the two
 * zeroes are indistinguishable from here and the costs are not: discarding a
 * lying zero loses somebody their subtitles, while keeping a truthful one
 * costs a line in the panel and a few bytes in the file. This guard is the
 * reason, and it is not paranoia to be tidied away.
 *
 * Anything that is not a whole number above zero is refused for the same
 * reason, since a negative or fractional frame count is a container lying in a
 * way we have no way to repair.
 *
 * Exported because the panel asks the same question before it prints a cue
 * count, and "0 cues" under a track full of subtitles is the app stating
 * something false about somebody's file. Two copies of this predicate is two
 * places for the zero to stop being refused.
 */
export function believableCueCount(stream: SubtitleStream): number | undefined {
  const count = stream.cueCount
  if (count == null) return undefined
  if (!Number.isInteger(count) || count <= 0) return undefined
  return count
}

/**
 * The largest cue count among a file's subtitle tracks, which is the yardstick
 * a forced track is short against.
 *
 * A track whose count is unknown contributes nothing rather than contributing
 * zero: the file's full English track being an MKV track with no statistics
 * tags must not drag the yardstick down and turn every other track forced.
 * Image-based tracks count towards it like any other — a PGS full track is
 * still the file's largest subtitle track, and the question being asked is
 * about sizes and not about formats. The answer is `undefined` when no track
 * in the file reported anything we believe.
 */
export function largestSubtitleCueCount(streams: readonly SubtitleStream[]): number | undefined {
  let largest: number | undefined
  for (const stream of streams) {
    const count = believableCueCount(stream)
    if (count == null) continue
    if (largest == null || count > largest) largest = count
  }
  return largest
}

/**
 * Whether a track of this many cues holds no usable subtitles.
 *
 * A one-line test given its own name for the same reason `forcedCeiling` has
 * one: it is asked in three places that must not be able to drift apart.
 * Two of them ask it of the container's own count — the count-only pass and
 * the ladder — and that is the question it was written for, the one whose
 * answer drops a track.
 *
 * The third asks it of a count of cues actually parsed, which is a
 * different question wearing the same number: not "is this track empty"
 * but "did this read come back with too little to mean anything". They
 * share a threshold because five is five either way, and they are kept in
 * one place so that a future reader moving the figure for one use cannot
 * move it for the other without seeing that they have done so.
 */
function isJunkSize(count: number): boolean {
  return count <= SUBTITLE_KIND_THRESHOLDS.JUNK_AT_MOST
}

/**
 * The size a track has to come in under to be forced, given the file's largest
 * subtitle track.
 *
 * One expression, shared by both passes, because they are the same test asked
 * of two different sources for the number. A forced track carries the foreign
 * dialogue and the signs of a film, which is tens to low hundreds of cues
 * against a full track's thousands: the share catches that on a long film and
 * the floor catches it on a short one, where 15% of a modest full track would
 * fall below a legitimate forced track's own size.
 */
function forcedCeiling(largest: number): number {
  const { FORCED_FLOOR, FORCED_SHARE } = SUBTITLE_KIND_THRESHOLDS
  return Math.max(FORCED_FLOOR, FORCED_SHARE * largest)
}

/**
 * Whether this track is far shorter than the largest subtitle track in the
 * same file — the share half of the forced test, asked on its own.
 *
 * The forced test is `count < max(FORCED_FLOOR, FORCED_SHARE × largest)`, and
 * the two halves of that maximum are not equally trustworthy. The share is a
 * comparison: a track under a seventh of the file's biggest subtitle track is
 * short *relative to the subtitles this film actually has*, and there is a
 * sibling standing there to prove it. The floor is not a comparison at all.
 * It answers on one number, and it is the one path where a count is confident
 * with nothing to check itself against — so a lone 140-cue track comes out
 * `forced` whether it is a genuine signs-and-songs track on a feature or the
 * only full subtitle track on a twenty-minute episode.
 *
 * Which matters because of what is done with the answer. Writing `forced` on
 * what is really the file's only subtitle track makes Plex hide it by
 * default, and the viewer loses their subtitles with nothing on screen to say
 * why. Choosing that same track as the default subtitle is the identical harm
 * from the other side — full English subtitles over English dialogue — and it
 * is the cheaper of the two to inflict, because a default flag is a
 * fixed-width field and a whole library of them can be written in an
 * afternoon. That is a file made worse by this app, and it is far worse than
 * a track left unnamed and unflagged — the state every one of these files is
 * in today.
 *
 * The name says the strong thing this tests rather than the weak thing it
 * could be read as. It is not "the file holds something larger"; it is "this
 * track is under a seventh of the largest", which is a claim about this
 * track's size and not about the company it keeps. An earlier name promised
 * the weaker reading, and the gap between the two is where a 120-cue track
 * beside a 600-cue one lived: forced enough to be chosen as somebody's
 * default subtitle, not forced enough to have the flag written on it.
 *
 * So this is asked once, inside `whyForced`, rather than by each rule that
 * acts on a forced verdict. Both of those rules used to ask it for
 * themselves and `looksForced` did not ask it at all, which is two predicates
 * disagreeing about one track — the shape of bug this release has already
 * paid for once. The classification itself is untouched: the panel still says
 * `forced`, because that is what the measurement says and the panel acts on
 * nothing.
 *
 * It answers from the container's own counts, which is all a check can see —
 * the parsed sizes the ladder may have used are not kept anywhere. A file
 * whose tracks report no counts therefore gets no forced name even where a
 * read settled it, and that is the intended direction: a name withheld costs
 * a line in a panel, and a wrong one survives into Plex and is read back as
 * truth by the next scan.
 */
export function farShorterThanTheLargestTrack(
  stream: SubtitleStream,
  fileSubtitles: readonly SubtitleStream[]
): boolean {
  const count = believableCueCount(stream)
  if (count == null) return false
  const largest = largestSubtitleCueCount(fileSubtitles) ?? 0
  return count < SUBTITLE_KIND_THRESHOLDS.FORCED_SHARE * largest
}

/**
 * Classify one subtitle track from cue counts alone, given the file's subtitle
 * tracks for the comparison the forced test needs.
 *
 * The order is the design's order and it matters, because a track can satisfy
 * more than one test: a junk track of three cues is also far below the forced
 * threshold, and calling it forced would keep it and name it rather than drop
 * it. The design puts `duplicate` between the two, and this pass cannot reach
 * it — identical cue counts are not an identical track, and the design is
 * explicit that a count alone never drops a track. This is where that is
 * enforced rather than merely intended.
 *
 * `isImageBased` is not consulted, deliberately. An image track can be junk or
 * forced on its size like any other, and it can never be anything else here or
 * anywhere: there is no cue text in a bitmap to read, so for those tracks this
 * answer is not the cheap first pass but the final one. Nothing in this
 * function can hand an image track a kind that only text could establish,
 * which is the whole of what that flag would be guarding.
 *
 * Takes the file's subtitle streams rather than a pre-computed maximum so that
 * a caller cannot quietly supply the wrong yardstick; passing the one stream
 * on its own is a legitimate call and means "no siblings to compare against".
 */
export function classifyByCueCount(
  stream: SubtitleStream,
  fileSubtitles: readonly SubtitleStream[]
): SubtitleIdentityVerdict | undefined {
  const count = believableCueCount(stream)
  if (count == null) return undefined

  if (isJunkSize(count)) return { identity: 'junk', identityConfidence: 'counted' }

  if (count < forcedCeiling(largestSubtitleCueCount(fileSubtitles) ?? 0)) {
    return { identity: 'forced', identityConfidence: 'counted' }
  }

  // Everything else is undecided and stays that way until something reads the
  // words. See the note at the top of the file: `full` is not an answer a
  // count is entitled to give, because an SDH track is the same size.
  return undefined
}

/* ------------------------------------------------------------------ *
 * The text pass
 * ------------------------------------------------------------------ */

/**
 * One subtitle track together with whatever text was read out of it.
 *
 * `text` is the subtitle file as extracted, undecoded by anything here and
 * unparsed — the caller hands over what it has and this module decides what
 * that is worth. It is optional because a file's tracks do not all have text:
 * an image track has none and never will, and ffmpeg routinely refuses to
 * decode one track of a file whose others come out cleanly. A track with no
 * text is not an error and is not skipped; it is classified on its count like
 * any other, which is the whole reason the two passes share a function.
 */
export interface SubtitleTrackCues {
  stream: SubtitleStream
  text?: string
}

/**
 * What the file around the tracks can tell the ladder, beyond the tracks
 * themselves.
 *
 * One field, and it is here as an interface rather than an argument so that
 * the next fact worth passing does not change every call site. Everything in
 * it is optional and everything in it only ever makes the classification
 * stricter, so a caller that has none of it gets the same answers it always
 * did.
 */
export interface SubtitleFilmFacts {
  /**
   * How long the film runs, in seconds — `MediaFile.durationSeconds`, as the
   * probe reported it.
   */
  durationSeconds?: number
}

/**
 * Styling that SRT renders, which the cue parser keeps on purpose and these
 * measurements have to see past.
 *
 * `cleanCueText` strips everything plain SRT cannot carry but deliberately
 * leaves `<i>`, `<b>`, `<u>` and `<font>` in the cue, because Plex renders
 * them and throwing them away would flatten emphasis the author meant. That
 * is right for the cue and wrong for a test that asks what a cue starts with:
 * `<i>[DOOR CREAKS]</i>` is a sound description with italics round it, and a
 * speaker-label test reading the stored text would see a cue beginning with
 * `<`. So both tests below run on a copy with the tags taken out. The cue
 * itself is never touched — nothing in this module writes anything, and the
 * text that goes back into the file is the caller's, not ours.
 */
const STYLE_TAGS = /<[^>]*>/g

/**
 * A sound description or a parenthesised aside: `[DOOR CREAKS]`, `(SIGHS)`,
 * `[speaking Russian]`.
 *
 * Anywhere in the cue rather than only at its head, because SDH writes them
 * mid-line as often as alone — `I'll be right there. [DOOR SLAMS]` is one
 * cue. The span has to hold something, so a stray `[]` or a pair of brackets
 * round nothing does not count, and the opposite bracket has to arrive before
 * the end of the cue.
 */
const BRACKETED_SPAN = /\[[^\]]+\]|\([^)]+\)/

/**
 * A speaker label at the head of a line: `MAN:`, `NARRATOR:`, `- WOMAN #2:`.
 *
 * Three things keep this off ordinary dialogue. It is anchored to the start
 * of a line, so a cue that merely contains a colon somewhere — which is most
 * of what a colon is for — is not a label. It requires the label to open with
 * an upper-case letter and to be made of upper-case letters, digits and a
 * little punctuation throughout, which is the convention every SDH track in
 * this library follows and which ordinary sentence-cased dialogue breaks at
 * its second character. And it is short, because `BUT THERE IS ONE THING I
 * WILL SAY:` in an all-capitals track is a sentence and not a speaker.
 *
 * A leading dash is allowed first: a two-speaker cue writes the second
 * speaker as `- WOMAN:` and the dash is punctuation about the turn-taking,
 * not part of the name.
 *
 * It finds nothing in a script with no letter case, and what that costs
 * depends on the script, so it is worth being exact rather than reassuring.
 * Arabic and Hebrew subtitles write their sound descriptions in ASCII square
 * brackets, so `BRACKETED_SPAN` above still catches those tracks and the
 * missing speaker label costs them little. Japanese and Chinese are not
 * covered at all: they write sound descriptions in lenticular brackets
 * `【】` and full-width parentheses `（）`, and their speaker labels end in a
 * full-width colon `：`, none of which is in either pattern. A CJK SDH track
 * reads as `full` here, and nothing above rescues it.
 *
 * That gap stays open until somebody measures real tracks. Adding the
 * full-width forms is one character class and it is tempting, but no CJK SDH
 * track has been measured against the 3% threshold, and full-width
 * parentheses in particular do ordinary non-annotation work in Japanese — so
 * the change could as easily call full tracks SDH as find the SDH ones, and a
 * wrong `sdh` costs a viewer their default subtitle. This release's rule is
 * that an unmeasured threshold does not get written down as a finding, and
 * that applies to the markers it is measured with.
 */
const SPEAKER_LABEL = /^[-\u2013\u2014]?\s*\p{Lu}[\p{Lu}\p{N} .'\u2019#&_-]{0,23}:/u

/**
 * Whether one cue is the kind of cue an SDH track has and a full track does
 * not.
 *
 * The two tests are deliberately generous about what counts, and the
 * threshold rather than the test is what keeps a full track from being called
 * SDH. Generous in both directions, to be plain about it: `A: Yes.` reads as
 * a speaker label, and any parenthesised span at all reads as an aside. A
 * full track with one bracketed `[in Russian]` aside and two thousand other
 * cues is at 0.05% and nowhere near 3%; a full track where a twentieth of the
 * cues are bracketed is doing something an SDH track does. Tightening
 * the test instead would mean guessing which SDH conventions this library
 * uses, and the measurement is cheap enough to let the distribution answer.
 */
function isMarkedUpCue(text: string): boolean {
  const plain = text.replace(STYLE_TAGS, '')
  if (BRACKETED_SPAN.test(plain)) return true
  return plain.split('\n').some((line) => SPEAKER_LABEL.test(line.trim()))
}

/**
 * Parse a track's text, or decide there is nothing here to classify.
 *
 * This is the one place the "nothing may throw" promise is kept, and it is a
 * `try` round a parser that is not supposed to need one. `parseCues` tolerates
 * bad blocks by design and reports them rather than raising, so on everything
 * known to us this catch never fires — but what reaches it is bytes out of a
 * film, decoded by guesswork when they were not UTF-8, and the cost of being
 * wrong about that would be an exception thrown up through a repair that is
 * midway through rewriting somebody's file. The guard is cheap and the thing
 * it guards is not.
 *
 * A format of `unknown` means the sniffer found no timecode and no script
 * header, so the text is not a subtitle at all and there is nothing to
 * measure. No cues means the same in the other direction: an empty file, or
 * one where every block was skipped. Both are undecided rather than empty
 * answers, because this track still exists and somebody may want it.
 */
function readTrackCues(text: string | undefined): ParsedCues | undefined {
  if (typeof text !== 'string' || text.trim() === '') return undefined
  let parsed: ParsedCues
  try {
    parsed = parseCues(text)
  } catch {
    return undefined
  }
  if (parsed.format === 'unknown' || parsed.cues.length === 0) return undefined
  return parsed
}

/**
 * Separate an SDH track from a full one by reading its cues.
 *
 * This is the answer the count pass refuses to give, and giving it is what
 * the whole cost of reading the film buys. It is `read` rather than `counted`
 * because the words were actually read; a caller that can tell the two apart
 * is a caller that can decide how much to trust the answer, which is the
 * reason the pair exists.
 *
 * Note what this cannot return: `junk`, `forced` or `duplicate`. The first
 * two are size questions, and the third needs another track to compare
 * against, which a single string does not have. Taking just the text keeps
 * this function the honest shape of what it knows. In particular it does not
 * ask whether the track is large enough to be worth naming at all, so a
 * three-cue string comes back `full` here.
 *
 * Which is why this is not the front door. A caller holding a file's tracks
 * wants `classifySubtitleIdentities` below, which runs the whole ladder in
 * the design's order and asks that question first. This one is for a caller
 * that has a track's text and no file around it.
 */
export function classifyByCueText(text: string): SubtitleIdentityVerdict | undefined {
  const parsed = readTrackCues(text)
  if (parsed == null) return undefined
  return sdhOrFull(parsed.cues)
}

/**
 * The bracketed-share test itself, as one expression both entry points call
 * rather than each computing their own share of the same cues.
 *
 * It answers for every track that reaches it, which is the point of having
 * read the words: once the cues are in hand there is no third state left to
 * fall into, and a track that is not SDH is a full track. The caller is
 * responsible for not reaching here with cues that mean something else — an
 * empty parse, or a track the count pass already called junk.
 */
function sdhOrFull(cues: readonly Cue[]): SubtitleIdentityVerdict {
  const markedUp = cues.filter((cue) => isMarkedUpCue(cue.text)).length
  return markedUp / cues.length > SUBTITLE_KIND_THRESHOLDS.SDH_BRACKET_SHARE
    ? { identity: 'sdh', identityConfidence: 'read' }
    : { identity: 'full', identityConfidence: 'read' }
}

/**
 * What one track's cues come to as a single comparable string.
 *
 * `duplicate` is the only classification in this release that causes a track
 * to be removed from somebody's film, so everything about this comparison
 * leans the same way: when it is unsure, it does not match, and the track
 * survives. A missed duplicate costs a viewer one redundant line in a menu. A
 * false one costs them a subtitle track, in a file this app has already told
 * them is fixed.
 *
 * So the signature carries more than the words:
 *
 * - **Both timecodes of every cue.** The design called this a hash over the
 *   cue text, and timings are the one addition worth arguing for. Two tracks
 *   with the same words and different timings are not a copy and its
 *   original; they are a subtitle and a re-synced version of it, and which of
 *   the two fits this cut of the film is a question we have not asked. We
 *   would drop the later one, which is as likely as not the one somebody
 *   fixed. Including the timings costs nothing in the case this is for, since
 *   a track and its duplicate were muxed from the same file and agree to the
 *   millisecond.
 * - **The number of blocks the parser had to skip.** It is free
 *   conservatism: two copies of one file skip the same blocks, while a clean
 *   track and a damaged one whose junk happened to drop out leaving the same
 *   cues are not the same track and should not be treated as one.
 * - **The cue count**, up front, so two tracks where one is a prefix of the
 *   other cannot collide on a join.
 *
 * And one thing is normalised away. Runs of whitespace, including the line
 * breaks inside a cue, collapse to a single space, because where a tool chose
 * to wrap a line is not a difference in what the viewer reads. Nothing else
 * is: case stays, punctuation stays, and the styling tags the parser kept
 * stay, because every one of those surviving makes a match harder to get and
 * a match is the only outcome that loses a track.
 *
 * The result is compared as a string rather than digested. The tracks in one
 * file number a handful, the strings are tens of kilobytes, and a digest
 * would add a collision to worry about and a layer to debug through in
 * exchange for memory nobody is short of.
 */
function cueSignature(parsed: ParsedCues): string {
  const cues = parsed.cues.map((cue) => `${cue.startMs}>${cue.endMs}|${collapseWhitespace(cue.text)}`)
  return [`${parsed.cues.length}/${parsed.skipped}`, ...cues].join('\n')
}

/** Line breaks and runs of spaces, which say where a tool wrapped and nothing else. */
function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * The language two tracks have to share before either can be the other's
 * duplicate.
 *
 * Same-language is part of the test because of what a language tag means to
 * the person watching: Plex offers the tracks of a file as a list of
 * languages, and two differently-tagged tracks are two choices somebody can
 * make. Dropping one of them changes what they are offered, in a language
 * nobody here has verified — the whole premise of this release is that these
 * files are badly described, so a pair of tracks tagged `eng` and `spa` whose
 * cues come out identical is far more likely to be a tagging mistake we have
 * not diagnosed than a redundant track we may discard. Keeping both leaves
 * that mistake where it is, visible, for a language rule to fix. Dropping one
 * resolves it in the dark and in the direction nobody asked for.
 *
 * A missing tag reads as `und`, and two `und` tracks can be duplicates of
 * each other. That is a choice the design did not make, and the case for it is
 * not that there is no second language on offer to take away — which is true
 * but weak, since two untagged tracks are exactly where a hidden language
 * difference would hide. It is that the signature demands byte-identical cue
 * text at identical timings, and two tracks in genuinely different languages
 * cannot produce that. Whatever the tags do or do not say, cues that match to
 * the millisecond are the same cues.
 *
 * The tag is normalised by `normalizeLanguage` rather than lowercased here,
 * because "are these the same language?" is a question this codebase already
 * owns one answer to and a second one would be weaker. That function maps
 * `fr`, `fra` and `French` onto `fre` and strips BCP-47 subtags, so a stream
 * carrying `fra` against its twin's `fre` is one language and not two. Today
 * every stream reaching here has been through it already, in the probe —
 * which is the reason to call it rather than a reason not to, since the local
 * version would be correct only for as long as that stayed true of every
 * caller.
 */
function languageKey(stream: SubtitleStream): string {
  return normalizeLanguage(stream.language)
}

/**
 * A track's size, and whether we had to read the words to find it out.
 *
 * The container's own frame count is preferred when there is one, because it
 * is free and it is what an ordinary scan already classified the track on, so
 * taking it keeps a repair's answer agreeing with the scan's wherever the two
 * had the same evidence. When the container said nothing — a Matroska track
 * written without statistics tags, which the design names as common, or a
 * frame count of zero that `believableCueCount` rightly refuses — the parsed
 * cues stand in. That number is not a worse substitute for `nb_frames`, it is
 * a better one: it is the cues actually in hand rather than a figure the
 * container asserted about itself.
 *
 * With one limit, and it is the important part. **A count that came from
 * parsing may not answer `junk`**, which is the one verdict that removes a
 * track. The container claiming three frames is a statement about the track;
 * three cues recovered is a statement about our read of the track, and the
 * two come apart exactly where it matters — an extraction that failed early,
 * a decode that produced garbage, a track ffmpeg wrote two cues of before
 * giving up. Those are full tracks, and dropping them would be this app
 * destroying something on the strength of its own failure to read it. So a
 * parsed count at or below `JUNK_AT_MOST` leaves the track undecided, which
 * is where it sat before this release and is an answer the panel shows
 * honestly.
 *
 * Undecided, and not carried on to the words either. Five cues read as a full
 * track is the worse of the two wrong answers available: `full` is this
 * module's most confident verdict, it outranks a title under the rules, and
 * it would be asserted about a track we have just admitted we cannot measure.
 */
interface TrackSize {
  count: number
  /** True when the count came from parsing the cues rather than the container. */
  fromText: boolean
}

function trackSize(stream: SubtitleStream, parsed: ParsedCues | undefined): TrackSize | undefined {
  const container = believableCueCount(stream)
  if (container != null) return { count: container, fromText: false }
  // `readTrackCues` has already refused an empty parse, so this is at least 1.
  if (parsed != null) return { count: parsed.cues.length, fromText: true }
  return undefined
}

/**
 * The file's largest subtitle track, which is the yardstick a forced track is
 * short against, taken over whichever count each track had.
 *
 * Parsed counts belong in it for the same reason they belong in the test they
 * feed: a file whose tracks all lack statistics tags would otherwise have no
 * yardstick at all, every track would be measured against the bare floor of
 * 150 cues, and the release's whole payoff — a forced track named as forced —
 * would go missing on exactly the files the design says are common. The two
 * sources are the same quantity counted twice, not different units: ffprobe's
 * frame count for a text subtitle stream is its cues.
 *
 * It carries `fromText` so a verdict that leaned on it can say so. This is
 * `largestSubtitleCueCount`'s job done over a richer input rather than a
 * second answer to the same question — that function still answers for the
 * count-only pass, which has no parsed cues to offer it.
 */
function largestTrackSize(sizes: readonly (TrackSize | undefined)[]): TrackSize | undefined {
  let largest: TrackSize | undefined
  for (const size of sizes) {
    if (size == null) continue
    if (largest == null || size.count > largest.count) largest = size
  }
  return largest
}

/**
 * Whether a parse came back with enough of the track to be treated as that
 * track.
 *
 * This is the guard that stops a failed extraction answering any of the
 * questions only the words can answer, and it exists because an earlier
 * version of it asked the wrong thing. That one keyed on *where the count
 * came from* — a parsed count was not allowed to drop a track, a container
 * count was — and the hole in it is that the container's count is exactly
 * what a damaged track still has. Two real tracks of two thousand cues whose
 * extractions both collapsed to the same two cues matched each other
 * perfectly, and the second was removed. The question that actually matters
 * is not where the number came from, it is **how small the read was**.
 *
 * Two tests, and the first is absolute. A parse of five cues or fewer is not
 * evidence of anything, whatever the container said, so it is never signed
 * and never named. Five is `JUNK_AT_MOST` because this is the same judgement
 * that threshold makes — below it there is no track here to speak about —
 * and giving the two separate numbers would mean maintaining the claim that
 * they could sensibly differ.
 *
 * The second uses the container's own count as the thing the read is measured
 * against, which is a stronger test than the first and catches what the first
 * cannot. A read that collapses to two cues is obvious; a read that died a
 * fifth of the way through a film and came back with four hundred good cues
 * is not, and it is the more dangerous of the two, because two copies of one
 * track extracted by the same ffmpeg will fail at the same place and come
 * back with the *same* four hundred cues. That is the most likely way a false
 * duplicate ever gets made, and the simple test is blind to it. So a parse
 * that recovered less than `DUPLICATE_READ_SHARE` of what the container
 * promised is a failed read however many cues it holds.
 *
 * Where the container promised nothing there is no count to measure against,
 * and that used to be the honest limit of this: a truncated read of a track
 * with no frame count looks exactly like a complete read of a short one, and
 * nothing in the cues alone separates them. The film's own length does, and a
 * caller that has it hands it over — see `readReachesTheEnd`, which is this
 * same question asked of the clock instead of the count.
 *
 * The clock is asked only where the count cannot be, which is deliberate. A
 * track whose cues all fall in the first act is an ordinary forced track, not
 * a failed read, and where the container did give a count that case is
 * already answered correctly and without guessing at it.
 *
 * Note which way this fails. Refusing a read can only ever leave a track in
 * place — unsigned, unnamed, undecided — so a wrong refusal costs a duplicate
 * nobody noticed and a line in the panel. There is no input for which this
 * function being too strict removes somebody's subtitles.
 */
function readLooksComplete(stream: SubtitleStream, parsed: ParsedCues, durationSeconds?: number): boolean {
  if (isJunkSize(parsed.cues.length)) return false
  const promised = believableCueCount(stream)
  if (promised == null) return readReachesTheEnd(parsed, durationSeconds)
  return parsed.cues.length >= SUBTITLE_KIND_THRESHOLDS.DUPLICATE_READ_SHARE * promised
}

/**
 * Whether the cues recovered from a track reach far enough into the film to
 * be all of it.
 *
 * The last thing standing in the way of a track being dropped that nobody
 * meant to drop. Two copies of one track, extracted by the same ffmpeg from
 * the same file, fail at the same place and come back with the *same* opening
 * of the film — identical cues at identical times, which is a duplicate by
 * every test this module has. Where the container reported a frame count the
 * share of it that came back exposes that; where it reported nothing, this
 * does, because an extraction that stopped twenty minutes into a two-hour
 * film left its last cue twenty minutes in.
 *
 * Without a duration it answers yes, which is the behaviour this had before
 * there was anything to ask: a probe that could not time the film is not a
 * reason to refuse every read of it.
 *
 * The furthest cue rather than the last one in the array. The parser hands
 * them back sorted by where they start, so the last of them is the latest to
 * begin and not necessarily the latest to end — one overlapping line held on
 * screen is enough to make the two differ, and how far the read got is the
 * question being asked.
 */
function readReachesTheEnd(parsed: ParsedCues, durationSeconds: number | undefined): boolean {
  if (durationSeconds == null || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return true
  const furthest = parsed.cues.reduce((latest, cue) => Math.max(latest, cue.endMs), 0)
  return furthest >= SUBTITLE_KIND_THRESHOLDS.READ_REACHES_SHARE * durationSeconds * 1000
}

/**
 * Classify every subtitle track of one file, counts and text together.
 *
 * This is the whole ladder in one place, and it is one function rather than
 * two halves for a caller to interleave because the order is the design's and
 * a caller staging it in its own control flow would be free to get it wrong
 * quietly. The order, which matters because a track can satisfy more than one
 * test:
 *
 * 1. `junk`, on size. Five cues is five cues, and nothing the words say makes
 *    a five-cue track worth keeping.
 * 2. `duplicate`, from the text, against an earlier track of the same
 *    language. It sits above `forced` on purpose: a duplicate of a forced
 *    track is still a duplicate, and dropping it is the useful answer.
 * 3. `forced`, on size.
 * 4. `sdh` or `full`, from the text.
 *
 * Steps 1 and 3 take their number from `trackSize`, which prefers the
 * container's frame count and falls back on the cues actually parsed. That
 * fallback is the reason this function is not simply `classifyByCueCount`
 * followed by the words: a Matroska track written without statistics tags has
 * no frame count, and before the fallback existed such a track skipped both
 * size tests and was answered `full` — this module's most confident verdict
 * — on a forced track of forty cues. A parsed count may not answer `junk`,
 * for the reason `trackSize` gives at length.
 *
 * "Earlier" is the order of the array, which is the order the tracks sit in
 * the file. A caller that reorders them would change which of a pair is
 * dropped, so they arrive in file order and the first copy is the keeper.
 *
 * Four kinds of track never enter the duplicate comparison: a junk track, so
 * a later track cannot be a duplicate of something about to be thrown away;
 * one whose text would not parse; one too short to place; and one whose read
 * did not come back whole, which `readLooksComplete` decides. All four are
 * the conservative direction, and all four mean a track that survives this is
 * only ever measured against another track that also survived it.
 *
 * A track with no text — an image track, or one ffmpeg would not decode — is
 * placed on its own container count, but *not* on the answer an ordinary scan
 * would give it, and the difference is a real one rather than a matter of
 * confidence. The yardstick it is measured against may have been raised by
 * cues read out of a sibling, so a PGS track of 500 cues beside a track that
 * parsed to 4,000 comes out `forced` here where a scan, having no number for
 * the sibling, could only say nothing. That is the intended gain — the words
 * read for one track inform the sizes of all of them — and it is why such a
 * verdict is reported as `read`.
 *
 * Two things are asked of the caller, and neither can be checked from in
 * here:
 *
 * - **Pass every subtitle track of the file**, not only the ones text was
 *   read for. The yardstick the forced test measures against is taken over
 *   the array it is handed, so a caller passing a subset lowers it and fewer
 *   tracks come out forced. That errs safely — nothing is dropped — but it
 *   is wrong, and it is precisely the "a caller stages the ladder in its own
 *   control flow" hazard this function exists to prevent.
 * - **Pass no track twice.** `seen` is keyed on the cues and the language and
 *   never on `stream.index`, because two genuinely distinct tracks are what
 *   it is built to compare. A loop that appends the same track twice would
 *   therefore mark the second a `duplicate`, and this is the only contract in
 *   this file whose breach loses somebody a track.
 *
 * And one thing is offered rather than asked: the film's own length, where
 * the caller knows it. It is worth handing over — it is the only way to tell
 * a read that stopped early from a short track, on a file whose container
 * reported no cue counts — and leaving it out changes nothing but the
 * strictness of that one test. See `readReachesTheEnd`.
 */
export function classifySubtitleIdentities(
  tracks: readonly SubtitleTrackCues[],
  film: SubtitleFilmFacts = {}
): (SubtitleIdentityVerdict | undefined)[] {
  const parses = tracks.map((track) => readTrackCues(track.text))
  const sizes = tracks.map((track, index) => trackSize(track.stream, parses[index]))
  const yardstick = largestTrackSize(sizes)
  // Taken apart here so the forced test below needs no unreachable null check:
  // a track that has a size is itself a candidate, so the yardstick exists
  // whenever the test can run, and the zero only stands in where it cannot.
  const yardstickCount = yardstick?.count ?? 0
  const yardstickFromText = yardstick?.fromText ?? false
  const seen = new Set<string>()

  return tracks.map((track, index) => {
    const size = sizes[index]
    const parsed = parses[index]

    if (size != null && isJunkSize(size.count)) {
      // A count we read ourselves may not drop a track, so the ladder stops
      // here rather than falling through to the words: see `trackSize`.
      return size.fromText ? undefined : { identity: 'junk', identityConfidence: 'counted' }
    }

    // Everything below that answers from the words answers from this, and a
    // read that did not come back whole answers nothing at all.
    const read = parsed != null && readLooksComplete(track.stream, parsed, film.durationSeconds) ? parsed : undefined

    if (read != null) {
      const signature = `${languageKey(track.stream)}\u0000${cueSignature(read)}`
      if (seen.has(signature)) return { identity: 'duplicate', identityConfidence: 'read' }
      seen.add(signature)
    }

    if (size != null && size.count < forcedCeiling(yardstickCount)) {
      // `read` when either number behind this answer came from the words, and
      // the yardstick is one of those numbers: a track called forced because a
      // sibling's parsed cues raised the bar was not placed by the container
      // alone, and a caller weighing how much to trust this has to be able to
      // see that.
      const fromText = size.fromText || yardstickFromText
      return { identity: 'forced', identityConfidence: fromText ? 'read' : 'counted' }
    }

    if (read == null) return undefined
    return sdhOrFull(read.cues)
  })
}
