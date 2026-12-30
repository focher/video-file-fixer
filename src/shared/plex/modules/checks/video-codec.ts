/**
 * Whether the video codec itself direct plays.
 */

import type { CheckModule } from '../framework.js'
import { videoCodecTier } from '../../rules.js'

export const videoCodec: CheckModule = {
  id: 'check.video-codec',
  title: 'Video codec support',
  summary: 'Codecs clients cannot decode, or can only decode on recent hardware',
  whatItDoes:
    'Looks at what the video is encoded with and asks whether a Plex client can play it as-is. A codec no ' +
    'client can decode means the server re-encodes the video on every single play, which is the most expensive ' +
    'thing a Plex server ever does. A codec only recent devices handle means some of your clients will, and ' +
    'some will not.',
  howItWorks:
    'Each codec sits in one of three groups: decoded everywhere (H.264), decoded by recent hardware (HEVC, ' +
    'VP9, AV1), or decoded by essentially nothing (MPEG-2, VC-1, DivX and the rest). HEVC raises no warning ' +
    'when HEVC is the Preferred final encoding, or when "Do not warn about HEVC" is ticked on this card, ' +
    'which it is by default. The warning is advice only: nothing is re-encoded because of it. To have the app ' +
    're-encode, set Preferred final encoding, on this card, to H.264.',
  ifDisabled:
    'Nothing is said about the codec, so a library full of MPEG-2 or VC-1 will look healthy while the server ' +
    'transcodes every play.',
  raises: ['video-codec-unsupported', 'video-codec-limited'],

  run({ video, settings }) {
    const stream = video[0]
    if (!stream) return {}

    const codec = stream.codec.toLowerCase()
    const isHevc = codec === 'hevc' || codec === 'h265'
    const tier = videoCodecTier(codec)

    if (tier === 'none') {
      return {
        signals: { needsTranscode: true, transcodeReason: 'unplayable' },
        findings: [
          {
            code: 'video-codec-unsupported',
            severity: 'blocker',
            remedy: 'transcode',
            title: `Video codec ${stream.codec.toUpperCase()} is not direct-playable`,
            detail:
              `No mainstream Plex client can decode ${stream.codec.toUpperCase()}, so the server re-encodes the video ` +
              'on every play. Re-encoding once to H.264 removes that cost permanently.',
            streamIndexes: [stream.index]
          }
        ]
      }
    }

    // Asking for HEVC as the final encoding says HEVC is what is wanted, so
    // warning that it only plays on recent devices would contradict the
    // setting. The "Do not warn about HEVC" box stays for every other target.
    const wantsHevc = settings.preferredVideoEncoding === 'hevc'
    if (tier === 'limited' && !(isHevc && (settings.allowHevc || wantsHevc))) {
      // HEVC alone is demoted: with "Do not warn about HEVC" off it was only
      // ever a preference, and the target-encoding check owns that now. VP9,
      // AV1 and the old MPEG families are not a preference — a remote client
      // may not play them at all — so they still hold the file for a re-encode.
      const merelyLimited = isHevc
      return {
        signals: merelyLimited ? undefined : { needsTranscode: true, transcodeReason: 'unplayable' },
        findings: [
          {
            code: 'video-codec-limited',
            severity: 'warning',
            // Advisory for HEVC: nothing re-encodes it for this finding (the
            // target-encoding check owns that), so it must not claim to need
            // one. The others do signal a re-encode above.
            remedy: merelyLimited ? 'none' : 'transcode',
            title: `Video codec ${stream.codec.toUpperCase()} only direct plays on recent devices`,
            detail: isHevc
              ? 'HEVC direct plays on recent TVs, Apple devices and phones, but not in most browsers or on older ' +
                'streaming boxes. This is advice only and nothing is re-encoded for it. Set Preferred final encoding ' +
                'in Settings to H.264 to have the app convert it, or to HEVC (or tick "Do not warn about HEVC") if ' +
                'your clients all support it.'
              : `${stream.codec.toUpperCase()} has patchy hardware decoder coverage; a meaningful share of clients ` +
                'will transcode it.',
            streamIndexes: [stream.index]
          }
        ]
      }
    }

    return {}
  }
}
