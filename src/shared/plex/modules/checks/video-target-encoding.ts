/**
 * Whether the video is in the encoding the library is meant to end up in.
 */

import type { CheckModule } from '../framework.js'
import { hasHardwareEncoder } from '../../encoders.js'

const FAMILY: Record<string, 'h264' | 'hevc'> = {
  h264: 'h264',
  avc1: 'h264',
  hevc: 'hevc',
  h265: 'hevc'
}

export const videoTargetEncoding: CheckModule = {
  id: 'check.video-target-encoding',
  title: 'Preferred video encoding',
  summary: 'Video that is not in the encoding you chose as the final one',
  whatItDoes:
    'Compares the video with the final encoding chosen under Compatibility. A file in some other encoding ' +
    'still plays, so this is a preference rather than a fault: it is reported, and the re-encode is only ' +
    'started on a machine with a hardware encoder.',
  howItWorks:
    'Does nothing while the preference is "as is". Otherwise a video whose codec is not the chosen one is ' +
    'reported as off-target. The report does not depend on this machine: a computer with no hardware ' +
    'encoder still says the file is off-target, it just does not start the work.',
  ifDisabled:
    'Files are never measured against a preferred encoding, and nothing is re-encoded to reach one.',
  raises: ['video-encoding-off-target'],

  run({ video, settings, capabilities }) {
    const target = settings.preferredVideoEncoding
    if (target === 'as-is') return {}
    const stream = video[0]
    if (!stream) return {}
    if (FAMILY[stream.codec.toLowerCase()] === target) return {}

    const label = target === 'hevc' ? 'HEVC' : 'H.264'
    return {
      // The machine decides whether the work is attempted, never whether the
      // file is off-target.
      signals: hasHardwareEncoder(capabilities)
        ? { needsTranscode: true, transcodeReason: 'preference' }
        : undefined,
      findings: [
        {
          code: 'video-encoding-off-target',
          severity: 'warning',
          remedy: 'transcode',
          title: `Video is ${stream.codec.toUpperCase()}, not the preferred ${label}`,
          detail:
            `The preferred final encoding is ${label}. This file plays as it is; re-encoding it is a preference, ` +
            'and is only started on a machine with a hardware encoder.',
          streamIndexes: [stream.index]
        }
      ]
    }
  }
}
