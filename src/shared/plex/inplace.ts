/**
 * Deciding whether a repair is only metadata, and so can be written straight
 * into the file instead of rewriting it.
 *
 * True of both containers this app writes, by different means: an MP4 keeps
 * the language in `mdhd` and the default flag in `tkhd`, a Matroska keeps
 * them in `Language` and `FlagDefault`, and in both they are fixed-width
 * fields with nothing after them that moves.
 *
 * This is deliberately strict. Getting it wrong means editing bytes of
 * someone's media in place, so anything not clearly expressible as a
 * fixed-width field edit goes down the ordinary remux path, which copies to a
 * scratch file and re-probes it before replacing anything.
 */

import type { AnalysisResult, RepairPlan, TrackPlanChange } from '../types.js'
import { rewriteFields } from './mp4-tags.js'

export type InPlaceRefusal =
  | 'not-editable'
  | 'container-change'
  | 'not-a-remux'
  | 'needs-reencode'
  | 'adds-audio'
  | 'replaces-audio'
  | 'converts-dolby-vision'
  | 'a-rewrite-was-asked-for'
  | 'needs-a-rewrite'
  | 'drops-a-track'
  | 'resyncs-subtitles'
  | 'converts-a-subtitle'
  | 'moves-the-index'
  | 'reorders-tracks'
  | 'changes-the-codec-tag'
  | 'changes-the-level'
  | 'changes-a-forced-flag'
  | 'changes-a-hearing-impaired-flag'
  | 'changes-a-track-name'
  | 'changes-the-file-tags'
  | 'nothing-to-do'

/**
 * Why a repair had to copy the file, in the user's terms.
 *
 * A metadata-only change that nevertheless rewrites gigabytes looks like a bug
 * unless the reason is stated, so every refusal has a sentence here and the
 * runner puts it in the job log.
 */
export const REFUSAL_REASON: Record<InPlaceRefusal, string> = {
  'not-editable': 'only MP4 and Matroska headers can be edited in place, and this file is neither',
  'container-change': 'the repair changes the container, which means writing a new file',
  'not-a-remux': 'the repair is not a stream copy',
  'needs-reencode': 'the video has to be re-encoded',
  'adds-audio': 'an AAC track is being added, which has to be encoded and written in',
  'replaces-audio': 'an audio track is being re-encoded in place of itself, which means writing the file again',
  'converts-dolby-vision':
    'the Dolby Vision metadata is being converted from profile 7 to 8.1, which replaces the video track',
  'a-rewrite-was-asked-for': 'a rule you wrote asked for this file to be written again',
  'needs-a-rewrite': 'the repair asks for something a header edit cannot do',
  'drops-a-track': 'a track is being dropped, which means rewriting the file without it',
  'resyncs-subtitles': 'a subtitle track is being retimed, which rewrites its cues',
  'converts-a-subtitle': 'a subtitle track is being rewritten in another format',
  'moves-the-index': 'the MP4 index is at the end of the file and has to be moved to the front, which rewrites every byte',
  'reorders-tracks':
    'a track is being moved to the front of the file, and the order the tracks sit in is not something a header edit can change',
  'changes-the-codec-tag': 'the video codec tag is changing, which is left to ffmpeg',
  'changes-a-forced-flag': 'a forced-subtitle flag is changing, which makes the header longer',
  'changes-a-hearing-impaired-flag':
    'a hearing-impaired subtitle flag is changing, which makes the header longer in the same way the forced flag does',
  'changes-a-track-name': 'a track is being renamed, and a name is not a fixed-width field — the file has to be rewritten',
  'changes-the-file-tags': 'the file\'s own tags are being written, and text of any length cannot be slotted into the header',
  'changes-the-level': 'the H.264 level is being relabelled, which rewrites the stream itself, not just the header',
  'nothing-to-do': 'there is nothing to change'
}

export interface InPlaceVerdict {
  /** The changes to write, when the whole plan is expressible. */
  changes?: TrackPlanChange[]
  /** Why not, otherwise — reported so the behaviour is never a mystery. */
  refusal?: InPlaceRefusal
}

/**
 * The sentence each refused plan field earns, in the order one wins.
 *
 * Every key here is a field `PLAN_FIELDS` classifies as `needs-a-rewrite`,
 * and the classification is what refuses it — this only chooses the words.
 * That is the whole of the change: this predicate used to enumerate the
 * fields that disqualify a plan, which is the shape that had already been
 * found wrong in three other predicates, and it was wrong in the same way.
 * It had never heard of `dolbyVision7To81`, `replaceAudio` or
 * `userRewrites`, so a profile 7 film with its index already at the front
 * and one untagged audio track had four bytes patched into its header and
 * was reported repaired, with the Dolby Vision conversion never run.
 *
 * A field classified as needing a rewrite and given no words here still
 * refuses the edit; it merely says so in general terms. That is the safe
 * direction, and `Record<keyof RepairPlan, …>` over in `mp4-tags.ts` is
 * what makes somebody notice the new field in the first place.
 *
 * The order is the order the old checks ran in, so the plans that carry two
 * of these still explain themselves the same way: the biggest piece of work
 * is the one worth naming.
 */
const REFUSAL_FOR_FIELD: Partial<Record<keyof RepairPlan, InPlaceRefusal>> = {
  videoTranscode: 'needs-reencode',
  transcodeReason: 'needs-reencode',
  addCompatibilityAudio: 'adds-audio',
  replaceAudio: 'replaces-audio',
  dolbyVision7To81: 'converts-dolby-vision',
  firstTracks: 'reorders-tracks',
  videoCodecTag: 'changes-the-codec-tag',
  videoLevel: 'changes-the-level',
  userRewrites: 'a-rewrite-was-asked-for'
}

/**
 * Whether this plan is nothing but language tags and default flags.
 *
 * The caller must also be writing back over the original: producing a copy
 * somewhere else is a copy however it is done.
 */
export function inPlaceVerdict(result: AnalysisResult): InPlaceVerdict {
  const { plan, file } = result

  // Both containers keep these fields at a fixed width, each in its own way:
  // MP4 in `mdhd` and `tkhd`, Matroska in `Language` and `FlagDefault`.
  const container = file.container === 'mp4' ? 'mp4' : file.container === 'matroska' ? 'mkv' : undefined
  if (!container) return { refusal: 'not-editable' }
  // Writing the header of a file that is about to become a different file is
  // writing the wrong file.
  if (plan.targetContainer !== container) return { refusal: 'container-change' }
  if (plan.strategy !== 'remux') return { refusal: plan.strategy === 'none' ? 'nothing-to-do' : 'not-a-remux' }
  if (plan.requiresTranscode) return { refusal: 'needs-reencode' }

  /*
   * Everything in the plan that the whitelist says needs the film written.
   *
   * The one reading of `PLAN_FIELDS`, which `isHeaderOnlyPlan` and
   * `isIndexMoveOnly` also read. A fourth copy of "here is what disqualifies
   * a plan" is a fourth thing to forget to update, and it had been forgotten
   * three times over.
   *
   * `videoCodecTag` comes off first where it asks for nothing: the engine
   * sets it on every HEVC MP4 plan whether or not it is a change, and a tag
   * the file already carries is not a field the plan is carrying. One that
   * asks for something stays on, where the table refuses it — the codec tag
   * also rewrites bits inside the codec configuration, which is ffmpeg's job.
   */
  const asked: RepairPlan = { ...plan }
  if (plan.videoCodecTag) {
    const primary = file.streams.find((s) => s.kind === 'video')
    const current = primary && 'codecTag' in primary ? (primary.codecTag ?? '') : ''
    if (current.toLowerCase() === plan.videoCodecTag.toLowerCase()) delete asked.videoCodecTag
  }
  const refused = new Set(rewriteFields(asked))
  if (refused.size > 0) {
    for (const [field, reason] of Object.entries(REFUSAL_FOR_FIELD)) {
      if (refused.has(field)) return { refusal: reason }
    }
    return { refusal: 'needs-a-rewrite' }
  }

  if (plan.resyncSubtitles.length > 0) return { refusal: 'resyncs-subtitles' }

  // Moving the index to the front is a rewrite of the whole file by
  // definition; only a file that already has it there can be edited in place.
  if (plan.faststart && file.faststart !== true) return { refusal: 'moves-the-index' }

  // Text set by hand is any length, so it cannot be written over what is
  // already there; only fixed-width fields can be edited where they lie.
  if (plan.metadataTags && Object.keys(plan.metadataTags).length > 0) return { refusal: 'changes-the-file-tags' }

  const changes = plan.trackChanges.filter((change) => !change.drop)
  if (changes.length !== plan.trackChanges.length) return { refusal: 'drops-a-track' }
  /*
   * ffmpeg stores `forced` in MP4 by adding a box, which changes the file's
   * length; Matroska leaves the element out when it is false, so setting it
   * means growing the header. Neither is an edit in place.
   *
   * `hearing_impaired` is the same flag written the same two ways —
   * Matroska's `FlagHearingImpaired` defaults to zero and is omitted when it
   * is false, exactly as `FlagForced` is — so it earns the same refusal
   * rather than being quietly absent from this list. Absent is what it would
   * otherwise be, and the failure is silent in the worst way: the filter at
   * the end of this function keeps only language and default changes, so a
   * plan carrying a hearing-impaired flag beside a language tag would pass
   * every test here, have its header patched, and be reported repaired with
   * the flag never written.
   */
  if (changes.some((change) => change.setForced != null)) return { refusal: 'changes-a-forced-flag' }
  if (changes.some((change) => change.setHearingImpaired != null)) {
    return { refusal: 'changes-a-hearing-impaired-flag' }
  }
  if (changes.some((change) => change.setTitle != null)) return { refusal: 'changes-a-track-name' }
  // Rewriting a subtitle's cues or its format replaces the track's payload,
  // which is the opposite of a fixed-width field edit.
  if (changes.some((change) => change.resync)) return { refusal: 'resyncs-subtitles' }
  if (changes.some((change) => change.convertSubtitleTo)) return { refusal: 'converts-a-subtitle' }

  const effective = changes.filter((change) => change.setLanguage != null || change.setDefault != null)
  if (effective.length === 0) return { refusal: 'nothing-to-do' }

  return { changes: effective }
}
