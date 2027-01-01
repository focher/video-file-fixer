/**
 * Where the repaired file is headed, and what can stop it going there.
 */

import type { CheckModule } from '../framework.js'
import { canStreamCopyIntoMp4 } from '../../rules.js'

export const containerTarget: CheckModule = {
  id: 'check.container-target',
  title: 'Target container',
  summary: 'Decides whether the repair can produce MP4, or has to stay MKV',
  whatItDoes:
    'Settles where a repaired file is going before anything else plans around it. MP4 is the preferred target ' +
    'because it plays everywhere, but not every file can get there: MP4 simply cannot store some codecs. This ' +
    'module decides, and says so when the answer is no.',
  howItWorks:
    'Starts from the target container set on this card. A Matroska file is only converted when "MKV files" is ' +
    'ticked. After that, MP4 wins: when you have asked for MP4, audio MP4 cannot store does not send the file ' +
    'back to MKV — the track is re-encoded as AAC so it can come along, because a file that direct plays is ' +
    'the point and a lossless track nothing will direct play is not. Video is the one thing that can still ' +
    'force MKV, and only when it is being copied: a re-encode produces H.264 or HEVC, which MP4 takes happily, ' +
    'but a copied VC-1 track has nowhere to go. Set the target container to MKV and none of this applies — ' +
    'your setting is the last word.',
  ifDisabled:
    'The target container is whatever the Target container setting says, with no sanity check. A file whose video MP4 cannot ' +
    'store will have the repair attempted into MP4 anyway, and audio MP4 cannot store will not be re-encoded to fit.',
  raises: ['container-blocked-by-stream', 'audio-unsupported-in-mp4'],

  run({ file, video, audio, settings, state, reencodeDeclined }) {
    let targetContainer = settings.targetContainer

    if (file.container === 'matroska' && !(settings.remuxMkvToMp4 && settings.targetContainer === 'mp4')) {
      targetContainer = 'mkv'
    }

    /*
     * Everything below is about reaching MP4. A file already in MP4 is not
     * asked the question: whatever is in it got in, so by definition it fits,
     * and asking again would flag a DTS-HD MA track for re-encoding on the
     * strength of a rule about what may *enter* an MP4.
     */
    if (targetContainer !== 'mp4' || file.container === 'mp4') return { signals: { targetContainer } }

    // A video codec MP4 cannot hold only forces MKV if we are not re-encoding
    // the video anyway — a re-encode produces H.264/HEVC, which MP4 accepts.
    const videoBlocksMp4 =
      video[0] != null && !canStreamCopyIntoMp4('video', video[0].codec) && !(state.needsTranscode && !reencodeDeclined)

    if (videoBlocksMp4) {
      const reason = `${video[0]?.codec.toUpperCase()} video`
      return {
        signals: { targetContainer: 'mkv' },
        findings: [
          {
            code: 'container-blocked-by-stream',
            severity: 'info',
            remedy: 'manual',
            title: `Cannot rewrap to MP4: ${reason} is not storable in MP4`,
            detail:
              `MP4 cannot hold ${reason}, and the picture is being copied rather than re-encoded, so there is ` +
              'nothing that would change it on the way. The file stays MKV. Clients that cannot read MKV will ' +
              'Direct Stream it, which is cheap compared with a full transcode.'
          }
        ]
      }
    }

    /*
     * Audio MP4 has nowhere to put.
     *
     * This used to send the whole file back to MKV to keep the track intact.
     * That protected the archive and lost the argument that matters: MKV with
     * a TrueHD track is the combination remote clients are least able to
     * direct play, so the file was being kept pristine and unplayable. Asked
     * for MP4, the container now wins and the track is re-encoded as AAC in
     * place of itself — the mix survives, the losslessness does not. Anyone
     * who would rather keep it sets the target container to MKV, which is
     * checked above and returns before reaching here.
     *
     * Tracks a compatibility repair is already replacing are left out: they
     * are going to be re-encoded anyway, and naming them twice would put two
     * specs on one stream.
     */
    const alreadyReplacing = new Set(
      state.needsAudioReplacement ? state.incompatibleAudio.map((stream) => stream.index) : []
    )
    const unstorableAudio = audio.filter(
      (stream) =>
        !canStreamCopyIntoMp4('audio', stream.codec, stream.profile) && !alreadyReplacing.has(stream.index)
    )

    if (unstorableAudio.length === 0) return { signals: { targetContainer } }

    const names = [...new Set(unstorableAudio.map((stream) => stream.codec.toUpperCase()))].join(' and ')
    const count = unstorableAudio.length
    return {
      signals: { targetContainer: 'mp4', unstorableAudio },
      findings: [
        {
          code: 'audio-unsupported-in-mp4',
          severity: 'warning',
          remedy: 'transcode',
          title: `MP4 cannot store ${names} audio`,
          detail:
            `MP4 has nowhere to put ${names}, so ${count === 1 ? 'the track is' : `all ${count} tracks are`} ` +
            're-encoded as AAC in place of themselves, keeping language, name and position. The original ' +
            'audio does not survive this. If that track is the reason you keep the file, set the target ' +
            'container to MKV and it will be left alone.',
          streamIndexes: unstorableAudio.map((stream) => stream.index)
        }
      ]
    }
  }
}
