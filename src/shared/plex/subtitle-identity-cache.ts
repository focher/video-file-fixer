/**
 * What a read already settled about a subtitle track, kept so the next probe
 * does not have to ask again.
 *
 * Every route that builds a plan probes the file first and analyses the fresh
 * result. `identity` is a field on a stream and nothing persists it, so the
 * verdicts a repair worked out by reading a film's words — `sdh`, `full` and
 * `duplicate`, the three a cue count can never reach — died with the
 * `AnalysisResult` that held them. The second repair re-probed, saw nothing,
 * asked for the words again and named nothing again. The naming rule could
 * not reach its main branch on any number of runs, and the design's promise
 * that a read improves "the next repair's plan" was false.
 *
 * **Why the key is the track and not the file.** The obvious cache is the
 * file's path and its modification time, and it cannot work here, for a
 * reason worth writing down so nobody reaches for it again: *the repair that
 * reads the words is also the repair that rewrites the file*. Reading
 * populates the entry, muxing invalidates it, and the second repair misses —
 * the same bug, reintroduced by its own fix.
 *
 * So the key is what identifies the **track**: the file's path, the stream
 * index, the cue count the container reports, the language and the codec. A
 * track whose cue count, language and codec are unchanged is the same
 * subtitle, whatever the container around it did. Every part of it earns its
 * place: the index and the path say which track of which film, and the other
 * three are what a remux cannot alter without the track having genuinely
 * changed. A track the container gave no cue count for has one fewer thing
 * to be sure of and is keyed on the rest, which is the honest best available
 * rather than a claim that those four are enough.
 *
 * Two limits, stated rather than papered over. A file that is renamed or
 * moved loses its entries, because the path is part of the key and the new
 * path has never been seen; the next repair reads the words again, which is
 * what happens today on every repair. And this lives in memory only — it is
 * not a persistence feature, and closing the app forgets everything. Both
 * fail the same way: a miss costs a read the app was already paying for.
 *
 * Only `read` verdicts are kept. A `counted` one is free to work out again,
 * every probe does so, and storing it would be two answers to a question
 * with one cheap source.
 */

import type { SubtitleStream } from '../types.js'
import type { SubtitleIdentityVerdict } from './subtitle-kind.js'

/**
 * How many tracks are remembered at once.
 *
 * A library of this app's size is a couple of thousand files of two or three
 * subtitle tracks each, so this holds a whole one. It is a bound and not a
 * target: the entries are a string key and two short strings, so a full shelf
 * is a megabyte or two, and the point of the number is that a long-running
 * app cannot grow without limit rather than that five thousand is special.
 */
const MOST_TRACKS_REMEMBERED = 5_000

/**
 * The shelf. Insertion-ordered, which is what makes the eviction below the
 * oldest entry rather than an arbitrary one.
 */
const verdicts = new Map<string, SubtitleIdentityVerdict>()

/**
 * What identifies this track, across a container being rewritten around it.
 *
 * `\u0000` separates the parts because it cannot occur in a path, a language
 * tag or a codec name, so no two different tracks can be spelled into the
 * same key by a value that happens to contain the separator.
 */
function fingerprint(filePath: string, stream: SubtitleStream): string {
  const count = stream.cueCount == null ? '?' : String(stream.cueCount)
  return [filePath, stream.index, count, stream.language, stream.codec].join('\u0000')
}

/**
 * Write down what this track turned out to be, or forget what it used to be.
 *
 * Both halves, because a pass that has just read a track and cannot place it
 * has overruled whatever an earlier pass said, and a verdict the classifier
 * has withdrawn must not come back off a shelf on the next probe. So a stream
 * whose identity did not come from the words takes its entry with it.
 */
export function rememberSubtitleIdentity(filePath: string, stream: SubtitleStream): void {
  const key = fingerprint(filePath, stream)
  // Deleted either way, so that a re-remembered track moves to the back of
  // the map and is the last thing the eviction below reaches for.
  verdicts.delete(key)
  if (stream.identity == null || stream.identityConfidence !== 'read') return
  verdicts.set(key, { identity: stream.identity, identityConfidence: stream.identityConfidence })
  if (verdicts.size <= MOST_TRACKS_REMEMBERED) return
  const oldest = verdicts.keys().next()
  if (!oldest.done) verdicts.delete(oldest.value)
}

/**
 * Put back onto a freshly probed file whatever a read has already settled
 * about its tracks.
 *
 * After the probe's own count pass and not before it, because that is the
 * precedence: a verdict the words produced outranks one arithmetic produced,
 * and `sdh`, `full` and `duplicate` are answers a count is not entitled to
 * give at all.
 *
 * A track with no entry is left exactly as the count pass left it, including
 * left undecided. Nothing here invents a verdict.
 */
export function applyRememberedIdentities(filePath: string, subtitles: readonly SubtitleStream[]): void {
  for (const stream of subtitles) {
    const remembered = verdicts.get(fingerprint(filePath, stream))
    if (!remembered) continue
    stream.identity = remembered.identity
    stream.identityConfidence = remembered.identityConfidence
  }
}

/**
 * Empty the shelf.
 *
 * For tests, which need to start from nothing and would otherwise be reading
 * each other's leftovers. Nothing in `src` calls it: the app has no moment at
 * which forgetting every verdict is the right thing to do, since a wrong
 * entry cannot survive its own fingerprint.
 */
export function forgetSubtitleIdentities(): void {
  verdicts.clear()
}
