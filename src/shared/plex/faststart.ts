/**
 * When moving the MP4 index is the whole repair.
 *
 * ffmpeg's `+faststart` is a remux followed by a second pass over the whole
 * output to shift the media data down behind the index. `qt-faststart` does
 * the same move in one read and one write, patching the chunk offsets as it
 * goes — but it can do nothing else. It is used only when nothing else in the
 * plan would change the file.
 */

import type { AnalysisResult, MediaFile, RepairPlan } from '../types.js'
import { rewriteFields } from './mp4-tags.js'
import { videoStreams } from './tracks.js'

/**
 * Whether moving the index is the whole of this repair.
 *
 * A `true` here is permission to run qt-faststart *instead of* ffmpeg, and
 * the runner takes it as permission to finish: the converted stream ffmpeg
 * would have produced is thrown away, the output is verified against the
 * source — which it matches, because nothing else was done to it — and the
 * job reports `repaired`. So a wrong `true` is a repair that did not happen
 * and said it did.
 *
 * It used to enumerate what disqualifies a plan, which is the shape that had
 * already been wrong twice in `isHeaderOnlyPlan`. It was wrong here too, and
 * in the worst available way: it did not know about `dolbyVision7To81`, so a
 * profile 7 film already tagged `dvh1` with its index at the back had its
 * Dolby Vision conversion replaced by an index move and was approved.
 *
 * So the plan's fields are judged by `PLAN_FIELDS`, the same whitelist the
 * header write is judged by, and only the conditions that are genuinely this
 * question's own are written out below. The two differ in three places and
 * each one is argued where it is made.
 */
export function isIndexMoveOnly(result: AnalysisResult): boolean {
  const { plan, file } = result
  if (file.container !== 'mp4' || plan.targetContainer !== 'mp4') return false
  if (plan.strategy !== 'remux') return false
  // Where the index is now, and where the plan wants it. Both: a file whose
  // index is already at the front has nothing to move, and `analyzeEditOnly`
  // deliberately leaves the index where it is — a plan that declined the move
  // must not have it done to it by the shortcut that exists to do it cheaply.
  if (file.faststart !== false || !plan.faststart) return false

  /*
   * The tag the output should have, which on nearly every HEVC MP4 plan is
   * the tag the file already carries: the engine sets it whether or not it
   * is a change. A tag that asks for nothing is not a field the plan is
   * carrying, so it comes off before the table is consulted — and one that
   * asks for something stays on, where the table refuses it.
   */
  const asked: RepairPlan = { ...plan }
  if (plan.videoCodecTag) {
    const current = videoStreams(file)[0]?.codecTag ?? ''
    if (current.toLowerCase() === plan.videoCodecTag.toLowerCase()) delete asked.videoCodecTag
  }
  if (rewriteFields(asked).length > 0) return false

  /*
   * The three the table allows and then has checked for a value, because an
   * empty list is not a field the plan is carrying. Each is as much a reason
   * to run ffmpeg as any of the fields above: qt-faststart has no opinion
   * about streams at all, so it can neither drop one nor retime one, and a
   * plan that needs an encode needs an encoder.
   */
  if (plan.requiresTranscode) return false
  if (plan.trackChanges.length > 0 || plan.resyncSubtitles.length > 0) return false

  /*
   * Header-safe is not the same as qt-faststart-safe.
   *
   * `metadataTags` is allowed through the table because a header write is
   * exactly how tags are written. qt-faststart has no idea what a tag is: it
   * moves the index, patches the offsets, and copies the rest byte for byte.
   * The runner only writes the plan's tags into the header on the branch
   * that probed the output, so taking this path with tags in the plan drops
   * them silently and reports the job repaired.
   */
  if (plan.metadataTags && Object.keys(plan.metadataTags).length > 0) return false

  return true
}

/**
 * Why a file that only had its index moved does not match its source, or
 * `undefined` when it does. The move changes no stream, so the same streams of
 * the same kinds and codecs, and the same duration, are expected back — with
 * the index now at the front.
 */
export function indexMoveMismatch(source: MediaFile, output: MediaFile): string | undefined {
  if (output.faststart !== true) return 'the index is still not at the front of the output'
  const describe = (file: MediaFile): string => file.streams.map((s) => `${s.kind}:${s.codec}`).join(', ')
  if (describe(source) !== describe(output)) {
    return `the output's streams (${describe(output)}) differ from the original's (${describe(source)})`
  }
  if (source.durationSeconds != null && output.durationSeconds != null) {
    if (Math.abs(source.durationSeconds - output.durationSeconds) > 1) {
      return `the output runs ${output.durationSeconds.toFixed(1)}s, the original ${source.durationSeconds.toFixed(1)}s`
    }
  }
  return undefined
}
