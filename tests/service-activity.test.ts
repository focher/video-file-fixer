/**
 * Finding out what a file is from what a service has been *doing* with it.
 *
 * The case that drove this: a download lands in a watch folder and nothing
 * can say what it is. Radarr's library is asked and honestly answers no — it
 * has not imported the file and will not for a while — and for as long as
 * that ended the conversation, the one moment this app most needed an answer
 * was the one moment it got none. The queue and the history both had it.
 *
 * The other half is how a match is made at all. Three systems disagree about
 * where everything is, and all three agree about what it is called, so the
 * name is what is compared — exactly, once the dots and dashes that separate
 * words are treated as the same thing.
 */

import { describe, expect, it } from 'vitest'
import {
  folderNames,
  matchesByName,
  namesForFile,
  normalizeName,
  samePath,
  worthMatching
} from '@shared/metadata/providers/names.js'
import { historyRequest, readHistory, readQueueMatches } from '@shared/metadata/providers/activity.js'
import { radarr } from '@shared/metadata/providers/radarr.js'
import { sonarr } from '@shared/metadata/providers/sonarr.js'
import { isProblem } from '@shared/metadata/providers/types.js'
import type { HttpReply, MetadataQuery } from '@shared/metadata/providers/types.js'

const ok = (body: unknown): HttpReply => ({ status: 200, text: JSON.stringify(body) })

/* ------------------------------------------------------------------ *
 * Names
 * ------------------------------------------------------------------ */

describe('reading a release name', () => {
  it('treats every way of writing a gap between words as the same', () => {
    expect(normalizeName('Dune.2021.1080p.BluRay.x264-GROUP')).toBe('dune 2021 1080p bluray x264 group')
    expect(normalizeName('Dune 2021 1080p BluRay x264 GROUP')).toBe('dune 2021 1080p bluray x264 group')
    expect(normalizeName('Dune_2021_1080p_BluRay_x264_GROUP')).toBe('dune 2021 1080p bluray x264 group')
  })

  it('reduces a path to its last part, whichever slash it used', () => {
    expect(normalizeName('C:\\downloads\\Dune.2021')).toBe('dune 2021')
    expect(normalizeName('/downloads/complete/Dune.2021/')).toBe('dune 2021')
  })

  /*
   * The bug that made this a named list rather than "whatever is after the
   * last dot": `Dune.2021` ends in four characters that look exactly like an
   * extension, and stripping them leaves `Dune` to match every other film of
   * that name.
   */
  it('strips a media extension and leaves a year alone', () => {
    expect(normalizeName('dune.mkv')).toBe('dune')
    expect(normalizeName('Dune.2021')).toBe('dune 2021')
  })

  /*
   * The reduction used to keep `[a-z0-9]` and throw the rest away, which is
   * not what a word is made of. A series named in Cyrillic came out of it as
   * the empty string, and `sonarr.ts` reads `wanted === '' ? []` — so Sonarr
   * name matching returned no matches at all for it, in the path that decides
   * what a file *is*. Letters and digits are now letters and digits in any
   * script, and accents are folded rather than deleted.
   */
  it('reads a name that is not written in Latin letters', () => {
    expect(normalizeName('Со мною вот что происходит (1981)')).toBe('со мною вот что происходит 1981')
    expect(normalizeName('Со.мною.вот.что.происходит.1981.1080p.mkv')).toBe(
      'со мною вот что происходит 1981 1080p'
    )
    expect(worthMatching(normalizeName('Со мною вот что происходит'))).toBe(true)
  })

  it('folds an accent to its letter instead of deleting it', () => {
    expect(normalizeName('Amélie.2001.1080p.mkv')).toBe('amelie 2001 1080p')
    expect(normalizeName('Amelie 2001 1080p')).toBe('amelie 2001 1080p')
    expect(normalizeName('Mluvčí.S01E01')).toBe('mluvci s01e01')
  })

  /*
   * Only the Latin accent block is folded. Everywhere else a mark is part of
   * the word, not an ornament on it, and flattening them would make two
   * different releases reduce to one name — which `matchesByName` would then
   * report as a service *stating* what a file is.
   */
  it('keeps a mark that is part of its word rather than an accent on it', () => {
    expect(normalizeName('ゴジラ.1954.1080p.mkv')).toBe('ゴジラ 1954 1080p')
    expect(normalizeName('ゴジラ')).not.toBe(normalizeName('コシラ'))
    expect(normalizeName('ガンダム')).not.toBe(normalizeName('カンタム'))
    expect(normalizeName('バス')).not.toBe(normalizeName('パス'))
    expect(normalizeName('किताब')).not.toBe(normalizeName('कताब'))
    // And the same name still reduces to itself, however it was composed.
    expect(normalizeName('ゴジラ.1954')).toBe(normalizeName('ゴジラ 1954'))
  })

  /*
   * The guard on `\p{Mark}` being in the kept class, which the four pairs
   * above do not actually provide.
   *
   * Kana cannot provide it: NFC puts コ and its dakuten back together, so by
   * the time the character class is applied there is no loose mark left for
   * it to decide about, and `ゴジラ` survives either way. Devanagari is where
   * it bites, because NFC does not compose a matra into its consonant — and
   * even there, inequality is the wrong assertion: drop the marks and the
   * matras become *spaces* rather than vanishing, so `किताब` and `कताब` still
   * come out different, by accident, while both have been shredded into
   * separate letters.
   *
   * So this pins the output itself, and the collision the shredding actually
   * causes: a word is not the same release name as its own letters spelt out
   * with spaces between them.
   */
  it('keeps an Indic word whole instead of splitting it at every matra', () => {
    expect(normalizeName('किताब')).toBe('किताब')
    expect(normalizeName('किताब.1990.1080p.WEB-DL')).toBe('किताब 1990 1080p web dl')
    expect(normalizeName('किताब')).not.toBe(normalizeName('क त ब'))
  })

  /*
   * The guard on the change above. Release names are overwhelmingly ASCII,
   * and for ASCII this reduction must be the same function it has always
   * been, character for character — a widened character class that quietly
   * moved a space would break matching for everything.
   */
  it('reduces a pure-ASCII name exactly as it always has', () => {
    const asIs: [string, string][] = [
      ['Dune.2021.2160p.UHD.BluRay.x265-TERMiNAL', 'dune 2021 2160p uhd bluray x265 terminal'],
      ['Severance.S02E07.1080p.ATVP.WEB-DL.DDP5.1.H.264-NTb', 'severance s02e07 1080p atvp web dl ddp5 1 h 264 ntb'],
      ['[SubsPlease] Frieren - 28 (1080p) [A1B2C3D4].mkv', 'subsplease frieren 28 1080p a1b2c3d4'],
      ['Mission.Impossible.-.Dead.Reckoning.Part.One.2023', 'mission impossible dead reckoning part one 2023'],
      ["Marvel's.Daredevil.S03.COMPLETE.720p.NF.WEBRip", 'marvel s daredevil s03 complete 720p nf webrip'],
      ['9-1-1.Lone.Star.S05E01.WEB.h264-ETHEL', '9 1 1 lone star s05e01 web h264 ethel'],
      ['WALL·E (2008) [1080p]', 'wall e 2008 1080p'],
      // The two ASCII characters Unicode itself calls diacritics. Folding on
      // "diacritic" rather than on combining marks would delete these and
      // close the gap they stand for.
      ['Spinal^Tap`1984', 'spinal tap 1984'],
      ['  ', ''],
      ['dune.mkv', 'dune']
    ]
    for (const [raw, expected] of asIs) expect(normalizeName(raw), raw).toBe(expected)
  })

  it('refuses to match on the name of a cupboard', () => {
    expect(worthMatching('downloads')).toBe(false)
    expect(worthMatching('seedbox')).toBe(false)
    expect(worthMatching('movies')).toBe(false)
    expect(worthMatching('dune 2021')).toBe(true)
  })

  it('knows a file by its folders and by its own name', () => {
    expect(folderNames('/Volumes/MEDIA/seedbox/Dune.2021.BluRay/dune.mkv')).toEqual(['dune 2021 bluray'])
    expect(namesForFile('/Volumes/MEDIA/seedbox/Dune.2021.BluRay/dune.mkv')).toEqual([
      'dune 2021 bluray',
      'dune'
    ])
  })

  it('looks two folders up, for a season pack', () => {
    expect(folderNames('/seedbox/Severance.S01.COMPLETE/Season 1/s01e01.mkv')).toEqual([
      'severance s01 complete',
      'season 1'
    ])
  })
})

describe('matching a file to what a service calls it', () => {
  const file = '/Volumes/MEDIA/seedbox/Dune.2021.1080p.BluRay.x264-GROUP/dune.mkv'

  it('matches through a different mount point', () => {
    expect(matchesByName(file, ['/data/downloads/Dune.2021.1080p.BluRay.x264-GROUP'])).toBe(true)
  })

  it('matches the release title when the service reports no path', () => {
    expect(matchesByName(file, [undefined, 'Dune 2021 1080p BluRay x264 GROUP'])).toBe(true)
  })

  it('does not match a different release', () => {
    expect(matchesByName(file, ['/data/downloads/Heat.1995.1080p.BluRay.x264-GROUP'])).toBe(false)
  })

  /*
   * The correction worth having a test for. `Dune` is the first word of the
   * folder this file is sitting in, and that folder says the rest of them: a
   * download by that shorter name is a different, less specific thing, and
   * letting the file's own name match it would hand back a wrong film with
   * the confidence of a path match.
   */
  it('refuses a name that is only the first words of the folder it is in', () => {
    expect(matchesByName(file, ['/data/downloads/Dune'])).toBe(false)
  })

  it('still uses the file name where there is no folder worth the name', () => {
    expect(matchesByName('/Volumes/MEDIA/seedbox/Dune.2021.1080p.mkv', ['/data/downloads/Dune.2021.1080p'])).toBe(
      true
    )
  })

  it('never matches on the name of the folder everything is kept in', () => {
    expect(matchesByName('/Volumes/MEDIA/seedbox/dune.mkv', ['/data/seedbox'])).toBe(false)
  })

  it('keeps an exact path as the strongest answer there is', () => {
    expect(samePath('C:\\Films\\x.mkv', 'C:/Films/x.mkv')).toBe(true)
  })
})

/* ------------------------------------------------------------------ *
 * The queue and the history
 * ------------------------------------------------------------------ */

const ARRIVAL = '/Volumes/MEDIA/seedbox/Dune.2021.1080p.BluRay.x264-GROUP/dune.mkv'
const movieQuery: MetadataQuery = { kind: 'movie', filePath: ARRIVAL }

const QUEUED = {
  title: 'Dune.2021.1080p.BluRay.x264-GROUP',
  outputPath: '/data/downloads/Dune.2021.1080p.BluRay.x264-GROUP',
  status: 'downloading',
  trackedDownloadState: 'downloading',
  movie: { id: 42, title: 'Dune', year: 2021, tmdbId: 438631, releaseDate: '2021-10-22' }
}

describe('what the queue says a file is', () => {
  it('names the film, and says the download is not finished', () => {
    const found = readQueueMatches(ok({ records: [QUEUED] }), 'radarr', movieQuery)
    if (isProblem(found)) throw new Error(found.problem)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ provider: 'radarr', title: 'Dune', pathMatch: true })
    expect(found[0].note).toContain('still downloading')
  })

  it('leaves alone a download that is not this file', () => {
    const other = { ...QUEUED, outputPath: '/data/downloads/Heat.1995.1080p', title: 'Heat.1995.1080p' }
    const found = readQueueMatches(ok({ records: [other] }), 'radarr', movieQuery)
    if (isProblem(found)) throw new Error(found.problem)
    expect(found).toEqual([])
  })

  it('says nothing about a queued download it cannot name', () => {
    const unknown = { ...QUEUED, movie: undefined }
    const found = readQueueMatches(ok({ records: [unknown] }), 'radarr', movieQuery)
    if (isProblem(found)) throw new Error(found.problem)
    expect(found).toEqual([])
  })
})

describe('what the history says a file is', () => {
  const GRABBED = {
    eventType: 'downloadFolderImported',
    sourceTitle: 'Dune.2021.1080p.BluRay.x264-GROUP',
    data: { droppedPath: '/data/downloads/Dune.2021.1080p.BluRay.x264-GROUP/dune.mkv' },
    movie: { id: 42, title: 'Dune', year: 2021, tmdbId: 438631 }
  }

  it('asks for the recent records with the film attached', () => {
    const request = historyRequest('radarr', { url: 'http://radarr.test', apiKey: 'key' })
    if (isProblem(request)) throw new Error(request.problem)
    expect(request.url).toContain('/api/v3/history?')
    expect(request.url).toContain('includeMovie=true')
    // Ten records is the default and is nowhere near a glance at a busy
    // library; the ones that fell off the end are the recent downloads.
    expect(request.url).toContain('pageSize=500')
    expect(request.headers?.['X-Api-Key']).toBe('key')
  })

  it('ignores history records that are not a download', () => {
    const matches = readHistory(ok({ records: [{ ...GRABBED, eventType: 'movieFileRenamed' }] }), 'radarr', movieQuery)
    if (isProblem(matches)) throw new Error(matches.problem)
    expect(matches).toEqual([])
  })

  /*
   * An older or proxied install may not say what kind of event a record was.
   * Dropping such a record would throw away a real answer.
   */
  it('still reads a record that does not say what kind of event it was', () => {
    const { eventType, ...noType } = GRABBED
    expect(eventType).toBeDefined()
    const matches = readHistory(ok({ records: [noType] }), 'radarr', movieQuery)
    if (isProblem(matches)) throw new Error(matches.problem)
    expect(matches).toHaveLength(1)
  })

  it('reads a download that was imported by hand, from either service', () => {
    const radarr = readHistory(ok({ records: [{ ...GRABBED, eventType: 'movieFolderImported' }] }), 'radarr', movieQuery)
    if (isProblem(radarr)) throw new Error(radarr.problem)
    expect(radarr).toHaveLength(1)

    const episode = {
      eventType: 'seriesFolderImported',
      sourceTitle: 'Dune.2021.1080p.BluRay.x264-GROUP',
      data: { droppedPath: '/data/downloads/Dune.2021.1080p.BluRay.x264-GROUP/dune.mkv' },
      series: { id: 7, title: 'Dune Prophecy', year: 2024 },
      episode: { seasonNumber: 1, episodeNumber: 1 }
    }
    const sonarr = readHistory(ok({ records: [episode] }), 'sonarr', movieQuery)
    if (isProblem(sonarr)) throw new Error(sonarr.problem)
    expect(sonarr).toHaveLength(1)
  })

  it('asks Sonarr for five hundred records too', () => {
    const request = historyRequest('sonarr', { url: 'http://sonarr.test', apiKey: 'key' })
    if (isProblem(request)) throw new Error(request.problem)
    expect(request.url).toContain('pageSize=500')
  })

  it('names the film from a record about this release', () => {
    const found = readHistory(ok({ records: [GRABBED] }), 'radarr', movieQuery)
    if (isProblem(found)) throw new Error(found.problem)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ title: 'Dune', pathMatch: true })
    expect(found[0].note).toContain('Dune.2021.1080p.BluRay.x264-GROUP')
  })

  /*
   * A release that was grabbed, failed, grabbed again and imported leaves
   * four records about one film. One answer, not four.
   */
  it('says each film once, however many records it left', () => {
    const found = readHistory(
      ok({ records: [GRABBED, { ...GRABBED, eventType: 'grabbed' }, { ...GRABBED, eventType: 'downloadFailed' }] }),
      'radarr',
      movieQuery
    )
    if (isProblem(found)) throw new Error(found.problem)
    expect(found).toHaveLength(1)
  })

  it('ignores the rest of a busy library’s history', () => {
    const other = { ...GRABBED, sourceTitle: 'Heat.1995.1080p.BluRay', data: {}, movie: { id: 9, title: 'Heat' } }
    const found = readHistory(ok({ records: [other] }), 'radarr', movieQuery)
    if (isProblem(found)) throw new Error(found.problem)
    expect(found).toEqual([])
  })

  it('reports a rejected key as something to go and fix', () => {
    const found = readHistory({ status: 401 }, 'sonarr', movieQuery)
    expect(isProblem(found) && found.needsLogin).toBe(true)
  })
})

describe('what a library provider offers to be asked', () => {
  it('asks Radarr’s queue and then its history, after the library', () => {
    expect(radarr.also?.map((lookup) => lookup.id)).toEqual(['radarr-queue', 'radarr-history'])
  })

  it('asks Sonarr’s queue and then its history, after the library', () => {
    expect(sonarr.also?.map((lookup) => lookup.id)).toEqual(['sonarr-queue', 'sonarr-history'])
  })
})
