/**
 * Writing a file's own tags without rewriting the file.
 *
 * Language tags and default flags are fixed-width fields, so `mp4-patch.ts`
 * overwrites them where they lie. A title is text of any length: `moov` changes
 * size and everything after it would have to shift, which is why a tag edit has
 * always meant a full remux — reading and writing every byte of the film to
 * change two words.
 *
 * `mp4tags`, from mp4v2, does it properly: it keeps `free` padding beside the
 * header and rewrites the chunk-offset tables when the header has to grow, so
 * `mdat` never moves. Measured on a 12 MB file, the same inode came back with
 * 0.00s of CPU and the only changed bytes in the header. It is the same library
 * Subler is built on, which is why that app writes tags instantly.
 *
 * This module is the translation between the two vocabularies, and nothing
 * else: Video File Fixer names its tags the way ffmpeg does, and mp4tags takes flags
 * of its own. Every pairing below was checked by writing the tag and reading it
 * back with ffprobe, because a mapping that is merely plausible is how you end
 * up writing an episode number into a field nothing reads.
 */

import type { AnalysisResult, RepairPlan } from '../types.js'
import { isFreeformTag } from './itunes-atoms.js'

/**
 * Video File Fixer's tag key to the mp4tags flag that writes it.
 *
 * Two of these are worth their own sentence:
 *
 * `title` is `-song`, not `-title`. mp4tags has no `-title`: the field a
 * player shows for a single item is the song name, `©nam`, whatever kind of
 * file it is.
 *
 * `episode_id` is `-episodeid`, not `-episode`. They are different atoms and
 * ffprobe reports them under different names — `-episode` writes `tves`, which
 * comes back as `episode_sort`. Using it would mean writing the number into a
 * field Video File Fixer never reads, so an edit would look applied and then be gone
 * on the next scan.
 */
export const MP4_TAG_FLAGS: Readonly<Record<string, string>> = {
  title: '-song',
  artist: '-artist',
  album_artist: '-albumartist',
  album: '-album',
  // `stik`. mp4tags documents a word here — `tvshow`, `movie` — but takes the
  // atom's own number as well, and the number is what ffprobe reads back, so
  // there is one vocabulary rather than two and nothing to translate.
  media_type: '-type',
  hd_video: '-hdvideo',
  genre: '-genre',
  date: '-year',
  track: '-track',
  show: '-show',
  // `tves`, the episode number itself. Written beside `-episodeid` so the
  // fast path can write everything an edit asks for; without it, any edit
  // naming an episode fell back to a full rewrite of the file.
  episode_sort: '-episode',
  season_number: '-season',
  network: '-network',
  episode_id: '-episodeid',
  description: '-description',
  synopsis: '-longdesc',
  // `©wrt`. mp4tags calls it the writer and means the composer, which is what
  // the atom is and what ffprobe reports it as.
  composer: '-writer',
  comment: '-comment'
}

/**
 * The code for the Encoding Tool atom, for `mp4tags -r`.
 *
 * `©too` is what every muxer stamps its own name into, and it is wrong more
 * often than it is right: a file that has been through here would say it was
 * made by Lavf, which says nothing about where the film came from and
 * overwrites whatever really made it. The remux path drops it with
 * `+bitexact`; this is the same decision on the path that does not remux.
 */
export const ENCODING_TOOL_CODE = 'E'

/**
 * Whether every tag in this edit can be written without rewriting the film.
 *
 * mp4tags writes most of them. The other three — the rating, the cast and the
 * series description — are written straight into the header by
 * `itunes-atoms.ts`, which also leaves the film where it lies, so an edit
 * holding one of those is still an edit worth doing the fast way. Sending it
 * down the remux path instead would copy a six-gigabyte film to write a
 * certificate, and the remux could not write it anyway.
 */
export function canWriteWithMp4Tags(tags: Record<string, string>): boolean {
  const keys = Object.keys(tags)
  return keys.length > 0 && keys.every((key) => key in MP4_TAG_FLAGS || isFreeformTag(key))
}

/**
 * The container extensions mp4tags understands.
 *
 * Matroska is a different format entirely and mp4v2 will refuse it — correctly,
 * but the refusal would arrive as a failed repair rather than as a decision, so
 * it is made here instead.
 */
export function isMp4Container(extension: string): boolean {
  const normalised = extension.replace(/^\./, '').toLowerCase()
  return normalised === 'mp4' || normalised === 'm4v' || normalised === 'm4a'
}

/**
 * The arguments to write these tags into this file.
 *
 * Tags are written in a fixed order rather than whatever order the object
 * happens to iterate in, so the same edit produces the same command every time
 * — which is what makes the command worth putting in a log or a test.
 *
 * An empty value clears the tag: mp4tags removes an atom when it is given one,
 * which is the behaviour Video File Fixer wants, since clearing a field somebody no
 * longer wants is as much an edit as setting one.
 */
export function buildMp4TagsCommand(mediaPath: string, tags: Record<string, string>): string[] {
  const args: string[] = []
  for (const key of Object.keys(MP4_TAG_FLAGS)) {
    const value = tags[key]
    if (value === undefined) continue
    args.push(MP4_TAG_FLAGS[key], value)
  }
  if (args.length === 0) return []
  // The file last, which is where mp4tags expects it.
  args.push(mediaPath)
  return args
}

/**
 * Whether writing the file's own tags is the *whole* of this repair.
 *
 * The tag edit writes a few bytes into the header and leaves the film where
 * it lies, so it is only ever right when nothing else in the plan needs the
 * file rewritten. A plan that also drops a track, moves one to the front, or
 * re-encodes has to copy the file anyway, and doing both would write it
 * twice — and, worse, the tags would be written to a file that is about to be
 * replaced by one without them.
 *
 * Only the plan is judged here. Whether the tool exists, whether the file is
 * an MP4 and whether the repair is being written back over the original are
 * the caller's to answer.
 *
 * There is no `askedFor` anchor on this one and there cannot be: it has to
 * serve plans the rules built, because a looked-up title arrives in
 * `metadataTags` on an ordinary analysis. That left one hole — a rule saying
 * `fix remux` asked for the whole film and set no field — and the hole is
 * closed by `userRewrites` rather than by an anchor this predicate could
 * never have.
 */
export function isTagEditOnly(result: AnalysisResult): boolean {
  const { plan } = result
  if (!plan.metadataTags || Object.keys(plan.metadataTags).length === 0) return false
  return isHeaderOnlyPlan(result)
}

/**
 * Every field a plan can carry, and whether a header write may carry it.
 *
 * A whitelist, and typed as one on purpose. This used to be a list of the
 * fields that disqualify a plan, and that list was wrong twice: it never
 * knew about `replaceAudio`, and it never knew about `dolbyVision7To81` — so
 * a film needing a Dolby Vision conversion, handed a poster, finished as
 * "repaired" with the conversion never run. An app whose whole promise is
 * that an approved file direct plays cannot have a predicate that fails open.
 *
 * `Record<keyof RepairPlan, …>` is what keeps it honest: adding a field to
 * `RepairPlan` and not classifying it here does not compile. The cost of
 * marking one wrongly as `needs-a-rewrite` is a header edit that takes the
 * slow path, which is slow and still correct; the cost of the other mistake
 * is a repair that silently did not happen.
 */
const PLAN_FIELDS: Record<keyof RepairPlan, 'header-safe' | 'needs-a-rewrite'> = {
  // Said rather than done: descriptions, costs, verdicts, and the name.
  //
  // Two of those six are not self-evident, and the argument for them does
  // not live here, which is the thing to know before adding another reader
  // of this table.
  //
  // `rename` is a write — of a directory entry, not of the film — and it is
  // safe here only because every path that reaches the runner deals with
  // it. `tryInPlace` and `tryArtworkOnly` do the rename themselves, after
  // the header is written; `tryTagsOnly` refuses outright when
  // `outputPath !== result.file.path`, which is how a rename shows up; and
  // the `isIndexMoveOnly` shortcut is a substitution inside the full
  // rewrite, which writes to the output path in the first place. (Those are
  // four paths through three call sites of `rewriteFields`:
  // `isHeaderOnlyPlan`, `isIndexMoveOnly` and `inPlaceVerdict`.) A consumer
  // that does none of those would carry a rename it never performed, and
  // report a file renamed that was not — which is how the fourth predicate
  // came to be found.
  //
  // `lookup` is safe for a different reason: it is acted on before the job
  // is queued, never inside it, so by the time any of these predicates runs
  // it is a record of something already done. Whatever it found is in
  // `metadataTags`, which is classified on its own account.
  actions: 'header-safe',
  askedFor: 'header-safe',
  costNote: 'header-safe',
  lookup: 'header-safe',
  rename: 'header-safe',
  unresolved: 'header-safe',
  // Allowed, and then checked for a value below.
  faststart: 'header-safe',
  metadataTags: 'header-safe',
  requiresTranscode: 'header-safe',
  resyncSubtitles: 'header-safe',
  // Reading a track's words writes nothing into the file, so it is no reason
  // to copy one. It is not a reason to skip the reading either: all three
  // header paths — the tag write, the picture, and the in-place edit — run
  // the subtitle pass themselves before they finish, which costs a read of
  // the film and is still far cheaper than rewriting one to find out what
  // its subtitles are. Three, because this table governs all three and the
  // first version of this fix reached only the last of them: an MP4 whose
  // repair writes metadata tags takes the tag path, which runs ahead of the
  // in-place edit, and that is the commonest shape on a library like this
  // one. An earlier note here said the tracks simply stayed undecided, and
  // that was this field quietly turning a rule off.
  readSubtitleText: 'header-safe',
  strategy: 'header-safe',
  targetContainer: 'header-safe',
  trackChanges: 'header-safe',
  // Every one of these is a reason to write the file again.
  addCompatibilityAudio: 'needs-a-rewrite',
  // A rule of the user's own asking for the whole film to be written again.
  // It used to be prose in the action list and nothing else, which is how a
  // `fix remux` rule came to finish as a tag write with no rewrite run.
  userRewrites: 'needs-a-rewrite',
  dolbyVision7To81: 'needs-a-rewrite',
  // Which track comes first is part of the file's layout, not its header.
  firstTracks: 'needs-a-rewrite',
  replaceAudio: 'needs-a-rewrite',
  transcodeReason: 'needs-a-rewrite',
  videoCodecTag: 'needs-a-rewrite',
  videoLevel: 'needs-a-rewrite',
  videoTranscode: 'needs-a-rewrite'
}

/** Which fields a plan is actually carrying, ignoring ones set to nothing. */
function fieldsOn(plan: RepairPlan): string[] {
  return Object.entries(plan)
    .filter(([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0))
    .map(([key]) => key)
}

/**
 * The fields this plan carries that the table says need the film written again.
 *
 * The one reading of `PLAN_FIELDS`, shared by every predicate that asks "may
 * this repair skip the rewrite?" — the header write here, and the index move
 * in `faststart.ts`. They are the same question with different extra
 * conditions, and they were three separate enumerations of what disqualifies
 * a plan, each wrong about something different. Sharing the table means the
 * next field added to `RepairPlan` is answered once, for all of them, and
 * does not compile until it is.
 *
 * A field nobody has classified counts as a rewrite, which is the whole
 * point: an unrecognised field is a field this does not understand, and the
 * safe answer to not understanding a plan is to write the file properly.
 */
export function rewriteFields(plan: RepairPlan): string[] {
  return fieldsOn(plan).filter((field) => PLAN_FIELDS[field as keyof RepairPlan] !== 'header-safe')
}

/**
 * Whether there is nothing in this plan that needs the film copied.
 *
 * The half of the question above that is not about tags. Two things can be
 * written into an MP4's header without touching the film — the tags and the
 * picture — and both are only ever allowed when the rest of the plan is
 * empty.
 *
 * The table is read through `rewriteFields`, which the index-move predicate
 * reads too: the two questions differ in their extra conditions and not in
 * what a plan field means.
 */
export function isHeaderOnlyPlan(result: AnalysisResult): boolean {
  const { plan, file } = result

  if (rewriteFields(plan).length > 0) return false

  if (plan.strategy !== 'remux') return false
  // Both ends of it: a file that is not already an MP4 has no MP4 header to
  // write into, and one on its way to Matroska is being rewritten anyway.
  if (plan.targetContainer !== 'mp4' || file.container !== 'mp4') return false
  if (plan.requiresTranscode) return false
  if (plan.trackChanges.length > 0 || plan.resyncSubtitles.length > 0) return false
  // Moving the index is a rewrite of the file by definition.
  if (plan.faststart && file.faststart !== true) return false

  return true
}

/**
 * Whether a new picture is the *whole* of this repair.
 *
 * The case the metadata screen's replace box makes on its own: nothing to
 * type, nothing to re-encode, one `covr` to rewrite. Without a path for it
 * the plan would fall through to the ordinary remux and copy a
 * multi-gigabyte film to change a poster, which is the thing this app exists
 * not to do.
 *
 * `askedFor` is the second half of the test and it is not decoration. A plan
 * built by the rules is an *opinion about the file*; only `analyzeEditOnly`
 * builds one that is an *instruction*, and only an instruction sets
 * `askedFor`. Writing a picture into a file nobody asked to have one
 * replaced is not something an opinion should be able to reach.
 *
 * It used to be load-bearing for a second reason as well: a rewrite asked
 * for by somebody's own script rule set no plan field, so the anchor was the
 * only thing that could tell it from a header edit. `userRewrites` is that
 * field now, and the table refuses it — so this is back to being one test of
 * one thing.
 */
export function isArtworkEditOnly(result: AnalysisResult): boolean {
  const { plan } = result
  if (plan.metadataTags && Object.keys(plan.metadataTags).length > 0) return false
  if (plan.askedFor === undefined) return false
  return isHeaderOnlyPlan(result)
}
