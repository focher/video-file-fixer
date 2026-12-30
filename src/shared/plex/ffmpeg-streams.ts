/**
 * Saying which track ffmpeg was talking about.
 *
 * When ffmpeg refuses a packet it names the stream in its own terms:
 *
 *     [aost#0:2/copy @ 000001e3...] Error submitting a packet to the muxer
 *
 * `aost#0:2` is the third **audio** stream of the first output file — not the
 * third stream, and nothing at all to do with the numbering on the file's own
 * track list. Working out which track that is means replaying the `-map`
 * order the command was built from, which is exactly the thing the person
 * reading the message does not have.
 *
 * So the app does it for them. It built the mapping, so it knows that
 * `aost#0:2` is input stream 2 — the Russian E-AC-3 track — and can say so.
 * The alternative is what this replaced: a report naming a stream index that
 * appears nowhere else in the app, in a message whose only other content is
 * "Invalid data found".
 *
 * The numbering is ffmpeg's per-type output ordinal, the same one `-c:a:2`
 * and `-disposition:v:1` use. Verified against two real failures: a 26-stream
 * file where `aost#0:2` was the third mapped audio track, and the same track
 * muxed on its own, where it became `aost#0:0`.
 */

import type { MediaFile, MediaStream } from '../types.js'
import { languageName } from '../languages.js'
import { isCoverArt } from './tracks.js'

/**
 * The picture a repair is adding, standing where an input stream would.
 *
 * Staged artwork is an input of its own rather than a track of the film's, so
 * there is no `MediaStream` behind it and no row on the metadata screen it
 * answers to. It still belongs here, because ffmpeg counts it among the
 * output video streams and will name it in a refusal exactly as it names any
 * other — and a reference nothing can place is the one shape this module must
 * never read as certainty about some other stream.
 */
export interface AddedPoster {
  kind: 'poster'
}

/** The only value of `AddedPoster`; a command never carries two posters. */
export const ADDED_POSTER: AddedPoster = { kind: 'poster' }

/**
 * The AAC track a repair adds beside originals no client is sure to play.
 *
 * The poster's twin, with one difference that matters: there *is* a track of
 * the input's behind it, and this is not that track. The two sit side by side
 * in the output and only one of them is what ffmpeg encoded, so naming the
 * source here would give two output streams the same answer — and two
 * references collapsing onto one source is the exact shape `blamedTrack`
 * reads as certainty. The source is carried alongside instead, to say where
 * the new track came from without claiming to be it.
 */
export interface AddedAudio {
  kind: 'added-audio'
  /** The track it was encoded from. */
  from: MediaStream
}

export function addedAudio(from: MediaStream): AddedAudio {
  return { kind: 'added-audio', from }
}

/**
 * What an output stream was made of: a track of the input's, or one of the
 * two streams a repair brings with it rather than carries over.
 */
export type OutputSource = MediaStream | AddedPoster | AddedAudio

/** One output stream, as the command builder laid it out. */
export interface OutputStream {
  /** The ffmpeg stream-specifier letter: v, a, s or t. */
  specifier: 'v' | 'a' | 's' | 't'
  /** Its index among the output streams of that type. */
  ordinal: number
  /** What it was mapped from: an input stream, or the poster being added. */
  source: OutputSource
  /**
   * True when the bytes came from a file beside the input rather than from
   * the track named in `source` — a retimed subtitle, or the Dolby Vision
   * picture `dovi_tool` rewrote earlier in the run.
   *
   * `source` is still the original track, and deliberately so: it is what the
   * plan reasoned about and what the person reading the message has a row
   * for. But the advice is a different question from the name. "Its data is
   * what ffmpeg will not take" is a claim about bytes, and these bytes are
   * not the track's — they were written minutes ago by something else. A
   * refusal of a replaced stream says nothing about the track it stands in
   * for, so the adviser must not offer to delete it.
   */
  replaced?: boolean
}

const PREFIX: Record<string, OutputStream['specifier']> = {
  vost: 'v',
  aost: 'a',
  sost: 's',
  dost: 't'
}

/** `[aost#0:2/copy @ 0x...]` and `[vost#0:0 @ 0x...]`. */
const REFERENCE = /\[(vost|aost|sost|dost)#\d+:(\d+)([^\]]*)\]/g

const KIND_LABEL: Record<MediaStream['kind'], string> = {
  video: 'video',
  audio: 'audio',
  subtitle: 'subtitle',
  data: 'data',
  attachment: 'attachment'
}

/**
 * A track in the words the rest of the app uses for it.
 *
 * The index is the one on the file's own track list, which is what every
 * other screen shows and what the metadata screen's rows are numbered by —
 * so "audio track #2" here means the row numbered 2 there.
 */
export function describeTrack(stream: MediaStream): string {
  const parts: string[] = [`${KIND_LABEL[stream.kind]} track #${stream.index}`]
  const detail: string[] = [stream.codec]
  if (stream.language) detail.push(languageName(stream.language))
  if (stream.kind === 'audio' && stream.channelLayout) detail.push(stream.channelLayout)
  if (stream.title) detail.push(`“${stream.title}”`)
  parts.push(`(${detail.join(', ')})`)
  return parts.join(' ')
}

/**
 * How the poster reads in a message.
 *
 * No number, because there is nothing for the reader to look up: it is not on
 * the track list and it was not in the file an hour ago. The one thing they
 * need from the name is that the stream in question is the picture and not
 * their film.
 */
const POSTER_LABEL = 'the picture this repair is adding'

/** The same, for the added AAC track. `describeOutput` says what it came from. */
const ADDED_AUDIO_LABEL = 'the AAC track this repair is adding'

/** `describeTrack`, widened to the streams a repair brings with it. */
export function describeOutput(source: OutputSource): string {
  if (source.kind === 'poster') return POSTER_LABEL
  if (source.kind === 'added-audio') return `${ADDED_AUDIO_LABEL}, made from ${describeTrack(source.from)}`
  return describeTrack(source)
}

/**
 * Rewrite every stream reference in an ffmpeg message to name what it means.
 *
 * Anything it cannot place is left exactly as ffmpeg wrote it: a message with
 * one reference translated and one not is still better than a message with
 * none, and inventing a track for a reference that does not line up would be
 * worse than saying nothing.
 */
export function nameStreamsIn(message: string, outputs: readonly OutputStream[]): string {
  return message.replace(REFERENCE, (whole, prefix: string, index: string, rest: string) => {
    const specifier = PREFIX[prefix]
    if (!specifier) return whole
    const found = outputs.find((one) => one.specifier === specifier && one.ordinal === Number(index))
    if (!found) return whole
    return `[${describeOutput(found.source)}${rest}]`
  })
}

/**
 * The one output stream an ffmpeg failure blames, when it blames exactly one.
 *
 * Several references to the same stream is still one stream — ffmpeg repeats
 * itself — and that is the case worth acting on, because it is the case where
 * there is something specific to say about what to do next.
 *
 * A reference this module cannot place ends the search rather than being
 * skipped over, and the difference is not academic. Skipping it let a tail
 * that named two streams — one of them unplaceable — collapse to the single
 * one that did resolve, which is the exact shape this function reports as
 * certainty. The caller then told somebody a healthy audio track was the one
 * ffmpeg refused and advised them to delete it. Not knowing which stream was
 * meant has to leave the answer weaker, never stronger, and the only answer
 * weaker than naming one stream is naming none.
 */
export function blamedOutput(message: string, outputs: readonly OutputStream[]): OutputStream | undefined {
  const blamed = new Set<OutputSource>()
  const streams = new Set<OutputStream>()
  for (const match of message.matchAll(REFERENCE)) {
    const specifier = PREFIX[match[1]]
    const found = specifier
      ? outputs.find((one) => one.specifier === specifier && one.ordinal === Number(match[2]))
      : undefined
    if (!found) return undefined
    blamed.add(found.source)
    streams.add(found)
  }
  // Both, not either: one source reached through two output streams is two
  // streams, and nothing here can say which of them ffmpeg meant.
  return blamed.size === 1 && streams.size === 1 ? [...streams][0] : undefined
}

/** `blamedOutput`, reduced to the thing the stream was made of. */
export function blamedTrack(message: string, outputs: readonly OutputStream[]): OutputSource | undefined {
  return blamedOutput(message, outputs)?.source
}

/**
 * What to do about a track the muxer will not take, in the user's terms.
 *
 * Only offered for the one failure this can actually advise on: the muxer
 * refusing a packet. That is a property of the track's own data — the same
 * track muxed on its own fails the same way — so the two ways out are to
 * leave it out of the file or to re-encode it, and both are things the app
 * already does.
 *
 * The two streams a repair brings with it — the picture and the added AAC
 * track — can be refused as readily as any track, and neither way out applies
 * to them: there is no row on the metadata screen to remove, and re-encoding
 * a film over a JPEG or over a track ffmpeg has just encoded is no answer.
 * They get their own answers below, which say only what is known: which
 * stream it was, and which lever decides whether a repair carries it.
 */
export function adviseOnMuxerRefusal(
  message: string,
  outputs: readonly OutputStream[],
  file: MediaFile
): string | undefined {
  if (!/Error submitting a packet to the muxer|Error muxing a packet/i.test(message)) return undefined
  const output = blamedOutput(message, outputs)
  if (!output) return undefined
  const blamed = output.source

  if (blamed.kind === 'poster') {
    return (
      `${POSTER_LABEL} is the stream the muxer refused, not any of the tracks the file arrived with — its ` +
      'bytes are what ffmpeg will not take.\n\n' +
      'A repair without artwork does not carry that stream at all, and a different picture is the other way ' +
      'to keep one.'
    )
  }

  if (blamed.kind === 'added-audio') {
    return (
      `${ADDED_AUDIO_LABEL} is the stream the muxer refused. ffmpeg encoded it on this run from ` +
      `${describeTrack(blamed.from)}, so it is not a track the file arrived with and there is no row on the ` +
      'metadata screen to remove.\n\n' +
      'Compatible audio, on the settings screen, is what decides whether a repair adds it.'
    )
  }

  /*
   * A stream whose bytes came from a file beside the input. `blamed` is the
   * original track, because that is what the plan reasoned about and what
   * the person has a row for — but the data ffmpeg refused was written
   * minutes ago by `dovi_tool` or the resync, not read from that track. The
   * two sentences below are both about the data, so neither holds.
   *
   * Said plainly: the Dolby Vision case was a film whose only video track
   * this offered to delete, on the strength of a refusal that was nothing to
   * do with it. The replacement is the suspect, and re-running the step that
   * wrote it is the move — not reaching for the metadata screen.
   */
  if (output.replaced) {
    return (
      `${describeTrack(blamed)} is the stream the muxer refused — but on this run its data did not come ` +
      'from the file. It was written earlier in the repair and fed back in, so the refusal is about those ' +
      'bytes and says nothing about the track itself.\n\n' +
      'Repairing the file again rewrites them. Removing the track is not the answer here, and for the only ' +
      'video track it would leave nothing to play.'
    )
  }

  /*
   * Another track of the same kind, so this one could simply be left out.
   *
   * Cover art does not count. ffprobe calls an embedded poster a video
   * stream, so without this a film with artwork looks like a film with two
   * video tracks — and the advice became "remove that track" about the only
   * picture in the file. The container decides whether artwork survives a
   * repair; it was never a track somebody could lose instead.
   */
  const others = file.streams.filter(
    (one) => one.kind === blamed.kind && one.index !== blamed.index && !isCoverArt(one)
  )
  const canLoseIt = blamed.kind === 'subtitle' || others.length > 0

  return (
    `${describeTrack(blamed)} is the one the muxer refused. Its data is what ffmpeg will not take — the ` +
    'same track copied on its own fails the same way — so nothing about the rest of the file is wrong.\n\n' +
    (canLoseIt
      ? 'Open this file on the metadata screen and remove that track, and the repair goes through without ' +
        'it. Re-encoding it instead means setting the file to Force transcode.'
      : 'It is the only track of its kind, so it cannot simply be left out. Setting the file to Force ' +
        'transcode re-encodes it, which rebuilds the data the muxer is refusing.')
  )
}
