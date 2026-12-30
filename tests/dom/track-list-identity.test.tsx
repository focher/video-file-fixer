/**
 * What the Tracks panel says a subtitle track is.
 *
 * Working out what a subtitle track is for costs nothing once the cues have
 * been counted, so the panel says it whether or not any rule ever writes the
 * answer into the file. What it must not do is say more than it knows, and
 * there are four different amounts of knowing to tell apart: an answer read
 * out of the words, an answer guessed from the track's size, a text track
 * nothing has opened yet, and a picture track nothing ever can.
 *
 * The last pair is the reason this is a document test rather than a reading
 * of the source. Showing "undecided until something reads the words" and
 * "undecided for ever" the same way invites somebody to run a repair that
 * cannot possibly help them, and then to run it again — and whether the two
 * read differently on the screen is a question only the rendered row can
 * answer.
 */

import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import TrackList from '../../src/renderer/src/components/TrackList.js'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults.js'
import { analyzeFile } from '../../src/shared/plex/analyze.js'
import { mainAudio, mkv, subtitle, video } from '../fixtures.js'
import type { MediaFile, SubtitleStream } from '../../src/shared/types.js'

/** The subtitle rows' own detail text, in file order. */
function detailsOf(streams: SubtitleStream[]): string[] {
  const file: MediaFile = mkv([video(), mainAudio({ index: 1 }), ...streams])
  const { container } = render(<TrackList result={analyzeFile(file, DEFAULT_SETTINGS)} settings={DEFAULT_SETTINGS} />)
  return [...container.querySelectorAll('.track-detail')].slice(2).map((node) => node.textContent ?? '')
}

describe('an answer the words settled', () => {
  it('names the track and counts its cues', () => {
    expect(
      detailsOf([subtitle({ index: 2, cueCount: 1_812, identity: 'sdh', identityConfidence: 'read' })])
    ).toEqual(['SDH · 1,812 cues'])
  })

  it('puts the whole of it in one row beside the language', () => {
    // The row as a person reads it, which is the thing being designed here.
    render(
      <TrackList
        result={analyzeFile(
          mkv([
            video(),
            mainAudio({ index: 1 }),
            subtitle({ index: 2, language: 'eng', cueCount: 1_812, identity: 'sdh', identityConfidence: 'read' })
          ]),
          DEFAULT_SETTINGS
        )}
        settings={DEFAULT_SETTINGS}
      />
    )
    const row = screen.getByText('SDH · 1,812 cues').closest('.track')
    expect(row?.textContent).toContain('English')
    expect(row?.textContent).toContain('SDH · 1,812 cues')
  })

  it('says what a full track is, rather than leaving it to be guessed at', () => {
    expect(
      detailsOf([subtitle({ index: 2, cueCount: 2_400, identity: 'full', identityConfidence: 'read' })])
    ).toEqual(['full · 2,400 cues'])
  })
})

describe('an answer only the cue count gave', () => {
  it('is hedged, because a count is a measurement of size and nothing else', () => {
    expect(
      detailsOf([subtitle({ index: 2, cueCount: 120, identity: 'forced', identityConfidence: 'counted' })])
    ).toEqual(['likely forced · 120 cues'])
  })

  it('reads differently from the same answer with the words behind it', () => {
    const counted = detailsOf([subtitle({ index: 2, cueCount: 120, identity: 'forced', identityConfidence: 'counted' })])
    const read = detailsOf([subtitle({ index: 2, cueCount: 120, identity: 'forced', identityConfidence: 'read' })])
    expect(counted).not.toEqual(read)
    expect(read).toEqual(['forced · 120 cues'])
  })
})

describe('the three ways of not knowing', () => {
  it('says a text track has not been read, which a repair would change', () => {
    expect(detailsOf([subtitle({ index: 2, cueCount: 2_400 })])).toEqual(['not read yet · 2,400 cues'])
  })

  it('says the same of a track whose container never counted its cues', () => {
    // Deliberately not a state of its own: reading the words settles this
    // one too, because the classifier falls back on the cues it parsed.
    expect(detailsOf([subtitle({ index: 2 })])).toEqual(['not read yet'])
  })

  it('says a picture track has no words to read, which no repair will change', () => {
    // Once, not twice. The row used to read `picture · no text to read`,
    // which is the same fact in two phrases, and `no text to read` is the
    // half that also says why the row has no buttons on it.
    const picture = subtitle({ index: 2, codec: 'hdmv_pgs_subtitle', isImageBased: true, cueCount: 900 })
    expect(detailsOf([picture])).toEqual(['no text to read · 900 cues'])
  })

  it('tells the two apart', () => {
    // Same size, same lack of an answer, and the only difference that
    // matters is whether reading the film would ever produce one.
    const [text, picture] = detailsOf([
      subtitle({ index: 2, cueCount: 900 }),
      subtitle({ index: 3, codec: 'hdmv_pgs_subtitle', isImageBased: true, cueCount: 900 })
    ])
    expect(picture, 'nothing invites a repair that cannot help').not.toContain('not read yet')
    expect(picture).not.toEqual(text)
  })

  it('still places a picture track the count could place', () => {
    // An image track can be junk or forced on its size like any other, and
    // "no text to read" is only the answer where there is no answer. The
    // word `picture` comes back here, because `likely forced` on its own
    // would not say which kind of track it is.
    const signs = subtitle({
      index: 2,
      codec: 'hdmv_pgs_subtitle',
      isImageBased: true,
      cueCount: 90,
      identity: 'forced',
      identityConfidence: 'counted'
    })
    expect(detailsOf([signs])).toEqual(['picture · likely forced · 90 cues'])
  })
})

describe('a cue count that is not one', () => {
  it('is left off rather than printed as nothing', () => {
    // `Number('')` is 0, so an empty `nb_frames` reaches the app as a
    // confident zero. "0 cues" under a track full of subtitles would be the
    // panel stating something false about somebody's file.
    expect(detailsOf([subtitle({ index: 2, cueCount: 0 })])).toEqual(['not read yet'])
  })
})
