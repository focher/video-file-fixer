/**
 * Whether an arrival converted by hand is an episode or a film.
 *
 * This is the decision that put `Tulsa.King.S04E10.1080p.HEVC.x265-MeGusta`
 * into the films folder as `Tulsa King (2022-11-13).m4v` — the series' title
 * and the series' premiere date, under the films root, for episode ten of
 * season four. The lookup had answered "TV" and could not say which episode,
 * the tags therefore carried no show or season, and this path read the tags
 * and nothing else. The name said exactly which episode it was.
 */

import { describe, expect, it } from 'vitest'
import { episodeTagsFor, looksLikeEpisodeTags } from '@shared/intake/run.js'

const TULSA = 'Tulsa.King.S04E10.1080p.HEVC.x265-MeGusta[EZTVx.to].mkv'

describe('reading an arrival as an episode', () => {
  it('takes the tags at their word when they say it', () => {
    const tags = { show: 'Severance', season_number: '1', episode_sort: '3', title: 'In Perpetuity' }
    const read = episodeTagsFor(tags, 'whatever.mkv')
    expect(read.isEpisode).toBe(true)
    // Nothing invented over what a lookup already settled.
    expect(read.tags).toBe(tags)
  })

  it('never lets the name overrule the numbers a service gave', () => {
    // Sonarr imported this as episode 7; the release called it S02E06. The
    // service is right, and this must not undo it.
    const tags = { show: 'Severance', season_number: '2', episode_sort: '7' }
    const read = episodeTagsFor(tags, 'Severance.S02E06.1080p.mkv')
    expect(read.tags.episode_sort).toBe('7')
    expect(read.tags.season_number).toBe('2')
  })

  it('reads the show and the numbers off the name when the tags have none', () => {
    // What the lookup left: it found the series and could not say the episode,
    // so the series' title sits in `title` and the date is its premiere.
    const tags = { title: 'Tulsa King', date: '2022-11-13', media_type: '10' }
    const read = episodeTagsFor(tags, TULSA)

    expect(read.isEpisode).toBe(true)
    expect(read.tags.show).toBe('Tulsa King')
    expect(read.tags.season_number).toBe('4')
    expect(read.tags.episode_sort).toBe('10')
    expect(read.tags.episode_id).toBe('410')
    // The series' name is the show, not the episode's title: `{title}` in an
    // episode pattern would otherwise render "Tulsa King S4E10 - Tulsa King".
    expect(read.tags.title).toBeUndefined()
  })

  it('takes the show from the name when nothing identified the file at all', () => {
    const read = episodeTagsFor({}, TULSA)
    expect(read.isEpisode).toBe(true)
    expect(read.tags.show).toBe('Tulsa King')
    expect(read.tags.season_number).toBe('4')
  })

  it('keeps an episode title the lookup did supply', () => {
    const tags = { title: 'Dead Man’s Hand', show: '', media_type: '10' }
    const read = episodeTagsFor(tags, TULSA)
    expect(read.tags.show).toBe('Dead Man’s Hand')
  })

  it('believes a lookup that said TV even when the name says nothing', () => {
    // No numbers anywhere: it cannot be named, and being told so is right.
    // Filing it as a film would not be.
    const read = episodeTagsFor({ title: 'Tulsa King', media_type: '10' }, 'tulsa king finale.mkv')
    expect(read.isEpisode).toBe(true)
    expect(looksLikeEpisodeTags(read.tags)).toBe(false)
  })

  it('leaves a film a film', () => {
    const tags = { title: 'Working Girl', date: '1988-12-20', media_type: '9' }
    const read = episodeTagsFor(tags, 'Working Girl (1988) (1080p BluRay x265 10bit r00t).mkv')
    expect(read.isEpisode).toBe(false)
    expect(read.tags).toBe(tags)
  })

  it('does not read a number in a film’s title as a season', () => {
    const read = episodeTagsFor({ title: 'Se7en' }, 'Se7en (1995) 1080p.mkv')
    expect(read.isEpisode).toBe(false)
  })
})
