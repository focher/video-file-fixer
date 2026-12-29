/**
 * What a subtitle track is for, worked out from how many cues it holds.
 *
 * Three subtitle rules in this app have never done anything, because they ask
 * a file what its subtitle tracks are and this library's files do not say:
 * no track titles, and largely no dispositions. The cheapest evidence that
 * survives that silence is the cue count, which the probe now reads off
 * ffprobe's frame count during an ordinary scan. This module is the half of
 * the classifier that reads counts and nothing else.
 *
 * It is deliberately a poor classifier, and that is the point. A count can
 * tell a junk track from a real one and a forced track from a full one,
 * because both of those distinctions are about size. It cannot tell a full
 * track from an SDH track — an SDH track of a film is a full track with the
 * sounds added, so both are large — and it cannot tell two tracks apart at
 * all, because two tracks with the same number of cues are not the same
 * track. Those answers need the words, they cost a full read of the film to
 * get, and they arrive from the text pass later. Here the honest answer is
 * no answer: this function returns `undefined` for a track it cannot place,
 * and `undefined` is a state the panel and the rules show rather than guess
 * at. Answering `full` would be the free pass asserting something it has no
 * evidence for, and what a later rule does with that assertion is write it
 * into the file as a track name that travels into Plex.
 *
 * Nothing here performs work or reads a file, and nothing here may start to:
 * it is imported by the probe's consumers, the rules and the panel, and a
 * classification is a question with one answer given the same inputs.
 */

import type { SubtitleStream } from '../types.js'

/**
 * The kinds a subtitle track can be found to be, from either half of the
 * classifier. `duplicate` and `sdh` are only ever reachable from cue text;
 * see `classifyByCueCount`, which cannot return them.
 */
export type SubtitleTrackKind = 'junk' | 'duplicate' | 'forced' | 'sdh' | 'full'

/**
 * How the answer was arrived at, which is not the same question as what the
 * answer is. A count-only classification and a text-confirmed one are
 * different claims, and the rule that drops tracks has to be able to tell
 * them apart before it drops anything: a count alone may never cost somebody
 * a track.
 */
export type SubtitleKindConfidence = 'counted' | 'read'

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
 *   between two separated populations should have. It is unused by the
 *   count-only pass below and belongs here anyway, because the text pass that
 *   does use it is the other half of this same decision.
 * - `JUNK_AT_MOST` and `FORCED_FLOOR` and `FORCED_SHARE` are the design's
 *   figures, chosen to match what forced and junk tracks look like rather than
 *   derived from a measured distribution. A forced track carries the foreign
 *   dialogue and the signs of a film, which is tens to low hundreds of cues
 *   against a full track's thousands; the share catches that on a long film
 *   and the floor catches it on a short one, where 15% of a modest full track
 *   would fall below a legitimate forced track's own size.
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
  SDH_BRACKET_SHARE: 0.03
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
 */
function believableCueCount(stream: SubtitleStream): number | undefined {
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

  const { JUNK_AT_MOST, FORCED_FLOOR, FORCED_SHARE } = SUBTITLE_KIND_THRESHOLDS

  if (count <= JUNK_AT_MOST) return { identity: 'junk', identityConfidence: 'counted' }

  const largest = largestSubtitleCueCount(fileSubtitles) ?? 0
  const forcedCeiling = Math.max(FORCED_FLOOR, FORCED_SHARE * largest)
  if (count < forcedCeiling) return { identity: 'forced', identityConfidence: 'counted' }

  // Everything else is undecided and stays that way until something reads the
  // words. See the note at the top of the file: `full` is not an answer a
  // count is entitled to give, because an SDH track is the same size.
  return undefined
}
