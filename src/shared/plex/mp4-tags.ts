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

import type { AnalysisResult } from '../types.js'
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
 */
export function isTagEditOnly(result: AnalysisResult): boolean {
  const { plan } = result
  if (!plan.metadataTags || Object.keys(plan.metadataTags).length === 0) return false
  return isHeaderOnlyPlan(result)
}

/**
 * Whether there is nothing in this plan that needs the film copied.
 *
 * The half of the question above that is not about tags. Two things can be
 * written into an MP4's header without touching the film — the tags, and the
 * picture — and both are only ever allowed when the rest of the plan is
 * empty, for the same reason and by the same list.
 */
export function isHeaderOnlyPlan(result: AnalysisResult): boolean {
  const { plan, file } = result
  if (plan.strategy === 'transcode-video' || plan.requiresTranscode) return false
  if (plan.videoTranscode || plan.addCompatibilityAudio) return false
  if (plan.trackChanges.length > 0 || plan.resyncSubtitles.length > 0) return false
  // Which track comes first is part of the file's layout, not its header.
  if (plan.firstTracks) return false
  if (plan.targetContainer !== 'mp4' || plan.videoCodecTag || plan.videoLevel != null) return false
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
 */
export function isArtworkEditOnly(result: AnalysisResult): boolean {
  const tags = result.plan.metadataTags
  if (tags && Object.keys(tags).length > 0) return false
  return isHeaderOnlyPlan(result)
}
