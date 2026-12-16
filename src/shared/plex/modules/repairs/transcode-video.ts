/**
 * Re-encoding the video, which is the expensive repair and the last resort.
 */

import type { RepairModule } from '../framework.js'
import type { Finding, VideoStream, VideoTranscodeSpec } from '../../../types.js'
import { HEVC_SAFE_PROFILES } from '../../rules.js'

const VIDEO_REENCODE_CODES: ReadonlySet<string> = new Set([
  'video-codec-unsupported',
  'video-codec-limited',
  'video-high10-profile',
  'video-level-too-high',
  'video-chroma-unsupported',
  'video-interlaced',
  'video-resolution-high',
  'video-anamorphic',
  'video-refframes-high',
  'video-dolby-vision-profile'
])

/** True when a finding is one of the video checks asking for a re-encode. */
function demandsVideoReencode(finding: Finding, source: VideoStream): boolean {
  if (finding.remedy !== 'transcode' || !VIDEO_REENCODE_CODES.has(finding.code)) return false
  if (finding.code !== 'video-codec-limited') return true
  // HEVC in a safe profile can only have this note because "Treat HEVC as
  // compatible" is off. That is a preference, and signals nothing.
  const codec = source.codec.toLowerCase()
  const profile = (source.profile ?? '').toLowerCase()
  const hevc = codec === 'hevc' || codec === 'h265'
  return !(hevc && (!profile || HEVC_SAFE_PROFILES.has(profile)))
}

export const transcodeVideo: RepairModule = {
  id: 'repair.transcode-video',
  title: 'Re-encode video',
  summary: 'Encodes the picture again, once, so it never has to be encoded again',
  whatItDoes:
    'Encodes the video again into a format every client can play. This is the only repair that touches the ' +
    'picture itself, and the only one that takes real time — minutes to hours for one film. It exists because ' +
    'the alternative is the server doing the same work, worse, every time anybody presses play.',
  howItWorks:
    'Runs when a check has concluded the video cannot be played as it is: an undecodable codec, a profile no ' +
    'hardware implements, a level too high to relabel, 4:2:2 colour, or interlaced fields. The target codec ' +
    'and quality come from Transcoding, and hardware encoding is used where the machine has it. Everything ' +
    'the checks asked for happens in the same pass — deinterlacing, downscaling, converting to 8-bit — ' +
    'because a second pass would mean encoding twice. Dolby Vision profile 5 is the exception that names its ' +
    'own codec: it has to come out as 10-bit HEVC or the conversion would be pointless.',
  ifDisabled:
    'Nothing is ever re-encoded. Files that genuinely cannot direct play are still reported, and still ' +
    'listed as unresolved, but no repair will be offered for them — which is a reasonable way to run a ' +
    'library you only ever want remuxed.',
  answers: [
    'video-codec-unsupported',
    'video-codec-limited',
    'video-encoding-off-target',
    'video-high10-profile',
    'video-chroma-unsupported',
    'video-interlaced',
    'video-resolution-high',
    'video-anamorphic',
    'video-refframes-high',
    'video-dolby-vision-profile'
  ],

  run({ video, settings, state, findings }) {
    if (!state.needsTranscode) return {}
    const source = video[0]
    if (!source) return {}

    const convertDolbyVision = state.convertDolbyVision

    // One answer to "what comes out", used everywhere below. Dolby Vision
    // names its own codec (a deliberate exception: a user who prefers H.264
    // and converts a Dolby Vision file gets HEVC). Otherwise a stated
    // preference wins, so a re-encode done for the preference ends on it
    // rather than on a different codec that is still off-target; with no
    // preference the transcode setting decides, as it always has.
    const outputCodec: 'h264' | 'hevc' = convertDolbyVision
      ? 'hevc'
      : settings.preferredVideoEncoding !== 'as-is'
        ? settings.preferredVideoEncoding
        : settings.transcodeVideoCodec
    const outputName = outputCodec === 'hevc' ? 'HEVC Main 10' : 'H.264 High @ 8-bit'

    // HDR10 is 10-bit BT.2020 PQ, which H.264 cannot carry: converting Dolby
    // Vision to it and then flattening the result to 8-bit would throw away the
    // very thing the conversion is for. So the conversion names its own codec
    // and keeps the depth, whatever the transcode setting says.
    const videoTranscode: VideoTranscodeSpec = {
      sourceStreamIndex: source.index,
      codec: outputCodec,
      deinterlace: state.needsDeinterlace,
      scaleHeight: state.scaleHeight,
      // HEVC Main 10 can carry 10-bit; H.264 cannot, so anything above
      // 8-bit has to be converted when targeting H.264.
      forceYuv420p:
        !convertDolbyVision &&
        (state.needsPixelFormatChange ||
          outputCodec === 'h264' ||
          (source.bitDepth ?? 8) > 10),
      dolbyVisionToHdr10: convertDolbyVision || undefined,
      quality: settings.videoQuality
    }

    // Demanded only by the preferred encoding: the off-target finding is there
    // and nothing else asks for a *video* re-encode. Judged on which finding it
    // is rather than on its remedy class, because audio findings and the
    // HEVC-is-merely-limited note both carry the "transcode" remedy without
    // asking for a video re-encode at all.
    const onlyByPreference =
      !convertDolbyVision &&
      findings.some((f) => f.code === 'video-encoding-off-target') &&
      !findings.some((f) => demandsVideoReencode(f, source))

    const action = convertDolbyVision
      ? {
          label: 'Convert Dolby Vision profile 5 to HDR10',
          detail:
            'The Dolby Vision RPU is applied to the picture and the result is written as HEVC Main 10 in BT.2020 ' +
            'PQ. The Dolby Vision layer is not carried over — that is the point: an HDR10 file looks right on ' +
            'every client, where profile 5 only looks right on a Dolby Vision one.'
        }
      : {
          label: `Re-encode video to ${outputName}`,
          detail:
            (onlyByPreference
              ? `The video plays as it is, but it is not in the preferred encoding. Re-encoding to ${outputName} ` +
                'brings it into line, at the cost of one encode now.'
              : `The current video stream cannot be direct played. Re-encoding to ${outputName} makes it play natively on ` +
                'every client, at the cost of one encode now.')
        }

    return { strategy: 'transcode-video', actions: [action], plan: { videoTranscode } }
  }
}
