/**
 * A fake machine, so the interface can be looked at without one.
 *
 * Video File Fixer's UI only exists inside a Tauri window: everything it draws comes
 * from `window.videofilefixer`, and in an ordinary browser that object is not there,
 * so the first thing `App` does — ask for the settings — throws before anything
 * renders. That makes the interface unreviewable except by building an
 * installer, installing it, and finding a film to point it at.
 *
 * This stands in for the machine. It answers every call the UI makes at render
 * time with plausible, fixed data — a small library with one clean file, one
 * that needs work and one that cannot be read — so `npm run renderer:dev`
 * shows the real components, with the real stylesheet, in a browser.
 *
 * **It is for looking at, not for using.** Nothing here touches a file, runs
 * ffmpeg or remembers anything past a reload. Anything that would do real work
 * resolves to a believable answer and says so in the console. It is installed
 * only when the page is not running under Tauri, so a real build never sees it.
 *
 * The cast at the bottom is deliberate. The API surface is some hundred
 * methods and a review harness needs perhaps thirty of them; writing the rest
 * as stubs to satisfy the type would be more code than the thing being
 * reviewed, and every one of them would be a lie of the same kind. What is
 * missing throws a clear error when something reaches for it, which is the
 * honest failure for a harness.
 */

import { analyzeFile } from '@shared/plex/analyze.js'
import { isImageSubtitle } from '@shared/plex/rules.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import { languageName } from '@shared/languages.js'
import { adviseCopyBack, copyBackWidth } from '@shared/plex/copy-back.js'
import { ARTWORK_REFUSED } from '@shared/plex/pasted-artwork.js'
import type { IntakeItem } from '@shared/intake/types.js'
import type {
  AboutInfo,
  Job,
  AnalysisResult,
  AppSettings,
  EnvironmentInfo,
  MediaFile,
  MediaStream,
  StreamDisposition
} from '@shared/types.js'
import type { VideoFileFixerApi } from './tauri.js'
import type { UpdateOffer } from '@shared/updates.js'

const NO_FLAGS: StreamDisposition = {
  default: false,
  forced: false,
  hearingImpaired: false,
  visualImpaired: false,
  commentary: false,
  dub: false,
  original: false,
  attachedPic: false
}

const flags = (overrides: Partial<StreamDisposition> = {}): StreamDisposition => ({ ...NO_FLAGS, ...overrides })

function video(overrides: Partial<Extract<MediaStream, { kind: 'video' }>> = {}): MediaStream {
  return {
    index: 0,
    kind: 'video',
    codec: 'h264',
    language: 'und',
    disposition: flags({ default: true }),
    tags: {},
    width: 1920,
    height: 1080,
    profile: 'High',
    level: 40,
    pixFmt: 'yuv420p',
    frameRate: 23.976,
    ...overrides
  } as MediaStream
}

function audio(overrides: Partial<Extract<MediaStream, { kind: 'audio' }>> = {}): MediaStream {
  return {
    index: 1,
    kind: 'audio',
    codec: 'aac',
    language: 'eng',
    disposition: flags({ default: true }),
    tags: {},
    channels: 2,
    channelLayout: 'stereo',
    sampleRate: 48_000,
    ...overrides
  } as MediaStream
}

function subtitle(overrides: Partial<Extract<MediaStream, { kind: 'subtitle' }>> = {}): MediaStream {
  const codec = overrides.codec ?? 'subrip'
  return {
    index: 2,
    kind: 'subtitle',
    codec,
    language: 'eng',
    disposition: flags(),
    tags: {},
    // The prober derives this from the codec, and so must this: a PGS track
    // that does not say it is picture-based is a fixture that tests the wrong
    // thing, and the panel would offer to retime a picture.
    isImageBased: isImageSubtitle(codec),
    ...overrides
  } as MediaStream
}

function file(path: string, streams: MediaStream[], overrides: Partial<MediaFile> = {}): MediaFile {
  const fileName = path.split('/').pop() ?? path
  return {
    path,
    fileName,
    extension: fileName.split('.').pop() ?? 'mkv',
    sizeBytes: 8_000_000_000,
    container: 'matroska',
    formatName: 'matroska,webm',
    durationSeconds: 7200,
    bitRate: 8_800_000,
    streams,
    tags: {},
    ...overrides
  }
}

/**
 * A library with one of each kind of problem, because a screen full of green
 * rows shows none of the interface worth reviewing.
 */
function library(settings: AppSettings): AnalysisResult[] {
  const root = '/library/Movies'

  const clean = file(
    `${root}/Arrival (2016)/Arrival (2016).mp4`,
    [video({ codec: 'h264' }), audio({ codec: 'aac', channels: 2 })],
    {
      extension: 'mp4',
      container: 'mp4',
      formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
      faststart: true,
      sizeBytes: 4_200_000_000
    }
  )

  const anime = file(
    `${root}/Ghost in the Shell (1995)/Ghost in the Shell (1995).mkv`,
    [
      video({ codec: 'h264', profile: 'High 10', pixFmt: 'yuv420p10le', level: 51 }),
      audio({ codec: 'flac', language: 'jpn', channels: 6, channelLayout: '5.1' }),
      subtitle({ index: 2, codec: 'ass', language: 'eng', disposition: flags({ default: true }) }),
      subtitle({ index: 3, codec: 'ass', language: 'eng', title: 'Signs & Songs', disposition: flags({ forced: true }) })
    ],
    { sizeBytes: 12_400_000_000 }
  )

  const bluray = file(
    `${root}/Heat (1995)/Heat (1995).mkv`,
    [
      video({ codec: 'hevc', profile: 'Main 10', pixFmt: 'yuv420p10le' }),
      audio({ codec: 'dts', language: 'eng', channels: 6, channelLayout: '5.1' }),
      audio({ index: 2, codec: 'ac3', language: 'fre', channels: 6, channelLayout: '5.1', disposition: flags() }),
      subtitle({ index: 3, codec: 'hdmv_pgs_subtitle', language: 'eng' }),
      subtitle({ index: 4, codec: 'subrip', language: 'fre' })
    ],
    { sizeBytes: 31_800_000_000, durationSeconds: 10_260 }
  )

  const interlaced = file(`${root}/Casablanca (1942)/Casablanca (1942).mkv`, [
    video({ codec: 'mpeg2video', width: 720, height: 576, profile: 'Main', level: 8 }),
    audio({ codec: 'mp3', language: 'eng', channels: 2 })
  ])

  // An episode, so the Type column and the SxEy code have something to show.
  // The season and episode come from the name, which is the commoner case: a
  // ripped file rarely carries show tags.
  const episode = file(
    `${root}/The Expanse/Season 2/The Expanse - S2E06 - Paradigm Shift.mkv`,
    [
      video({ codec: 'hevc', profile: 'Main 10', pixFmt: 'yuv420p10le' }),
      audio({ codec: 'eac3', language: 'eng', channels: 6, channelLayout: '5.1' }),
      subtitle({ index: 2, codec: 'subrip', language: 'eng', disposition: flags({ default: true }) })
    ],
    { sizeBytes: 2_900_000_000, durationSeconds: 2_820, tags: { title: 'Paradigm Shift' } }
  )

  const tagged = file(
    `${root}/Severance/Season 1/Severance - S1E01.mkv`,
    [video({ codec: 'h264' }), audio({ codec: 'aac', language: 'eng', channels: 6, channelLayout: '5.1' })],
    {
      sizeBytes: 3_400_000_000,
      durationSeconds: 3_300,
      tags: { show: 'Severance', season_number: '1', episode_id: '1', title: 'Good News About Hell' }
    }
  )

  return [clean, anime, bluray, interlaced, episode, tagged].map((media) => ({
    ...analyzeFile(media, settings, undefined, ENVIRONMENT.capabilities),
    scannedAt: Date.now(),
    scanRoot: root
  }))
}

/**
 * A queue with one of each state, because the Queue screen is mostly about
 * telling them apart: a running job with a bar, one waiting, one finished, one
 * that failed with a reason, and one skipped because nothing needed doing.
 */
/** The waiting repairs' order, which the harness's own reordering mutates. */
const waitingOrder: string[] = ['preview-queued', 'preview-queued-2', 'preview-queued-3']

/** A fixed set of arrivals: one placed, one held, one still working. */
function arrivals(): IntakeItem[] {
  const now = Date.now()
  const note = (text: string, back: number): IntakeItem['log'][number] => ({
    at: now - back,
    level: 'info',
    text
  })

  return [
    {
      id: 'intake-held',
      sourcePath: '/downloads/complete/Heat.1995.1080p.BluRay.DTS.x264-GROUP/heat.1995.mkv',
      fileName: 'heat.1995.mkv',
      watchRoot: '/downloads/complete',
      seenAt: now - 1000 * 60 * 20,
      stage: 'held',
      since: now - 1000 * 60 * 14,
      note: 'No universally compatible audio track — the rules still want work done on it.',
      match: {
        provider: 'radarr',
        id: '412',
        kind: 'movie',
        title: 'Heat',
        year: '1995',
        pathMatch: true
      },
      writtenTo: '/library/Movies/.videofilefixer-hold/Heat (1995).m4v',
      heldFor: [
        'No universally compatible audio track — every audio track in this file is DTS, which many clients will not decode.',
        'The rules still want a remux plus an added AAC track done to it. The conversion did not leave it in a state the library would accept.'
      ],
      log: [
        note('Found in /downloads/complete', 1000 * 60 * 20),
        note('Radarr reports “Heat 1995 1080p BluRay DTS x264-GROUP” as downloaded.', 1000 * 60 * 19),
        note('Identified as Heat (1995).', 1000 * 60 * 18),
        note('Queued: stream copy into an m4v', 1000 * 60 * 17),
        note('Converted; reading it back.', 1000 * 60 * 15),
        note('Held: the rules still want work done on it.', 1000 * 60 * 14)
      ]
    },
    {
      /*
       * The case the Identify button exists for, and the commonest row in a
       * real hold list: nothing could say what this is, so it was never
       * converted at all. Until somebody says, there is nothing to convert.
       */
      id: 'intake-unknown',
      sourcePath: '/downloads/complete/tt0133093.remux/VTS_01_1.mkv',
      fileName: 'VTS_01_1.mkv',
      watchRoot: '/downloads/complete',
      seenAt: now - 1000 * 60 * 41,
      stage: 'held',
      since: now - 1000 * 60 * 40,
      note: 'Nothing could say what this file is.',
      heldFor: [
        'Nothing could say what this file is.',
        'Radarr found nothing.',
        'Sonarr found nothing.'
      ],
      log: [
        note('Found in /downloads/complete', 1000 * 60 * 41),
        note('Nothing claims this download; taking it anyway.', 1000 * 60 * 41),
        note('Held: nothing could say what this file is.', 1000 * 60 * 40)
      ]
    },
    {
      id: 'intake-done',
      sourcePath: '/downloads/complete/Severance.S01E01.1080p.WEB-DL/severance.s01e01.mkv',
      fileName: 'severance.s01e01.mkv',
      watchRoot: '/downloads/complete',
      seenAt: now - 1000 * 60 * 12,
      stage: 'done',
      since: now - 1000 * 60 * 6,
      note: 'Placed as Severance - S1E1 - Good News About Hell.m4v.',
      match: {
        provider: 'sonarr',
        id: '88',
        kind: 'tv',
        title: 'Severance',
        year: '2022',
        episodeTitle: 'Good News About Hell',
        season: 1,
        episode: 1,
        pathMatch: true
      },
      writtenTo: '/library/TV Shows/Severance (2022)/Season 01/Severance - S1E1 - Good News About Hell.m4v',
      log: [
        note('Found in /downloads/complete', 1000 * 60 * 12),
        note('Sonarr reports “Severance S01E01 1080p WEB-DL” as downloaded.', 1000 * 60 * 11),
        note('Identified as Severance S1E1 — Good News About Hell.', 1000 * 60 * 11),
        note('Queued: stream copy into an m4v', 1000 * 60 * 10),
        note('Converted; reading it back.', 1000 * 60 * 7),
        note('It passes; putting it in the library.', 1000 * 60 * 6),
        note('Placed as Severance - S1E1 - Good News About Hell.m4v.', 1000 * 60 * 6)
      ]
    },
    {
      id: 'intake-working',
      sourcePath: '/downloads/complete/Arrival.2016.2160p.UHD.BluRay/arrival.2016.mkv',
      fileName: 'arrival.2016.mkv',
      watchRoot: '/downloads/complete',
      seenAt: now - 1000 * 150,
      stage: 'converting',
      since: now - 1000 * 95,
      note: 'Queued: stream copy into an m4v',
      match: {
        provider: 'radarr',
        id: '7',
        kind: 'movie',
        title: 'Arrival',
        year: '2016',
        pathMatch: true
      },
      log: [
        note('Found in /downloads/complete', 1000 * 150),
        note('Radarr reports “Arrival 2016 2160p UHD BluRay” as downloaded.', 1000 * 140),
        note('Identified as Arrival (2016).', 1000 * 120),
        note('Queued: stream copy into an m4v', 1000 * 95)
      ]
    },
    {
      /*
       * A dismissed row, which is the only way to see the two things the
       * dismissal filter does: the row itself, greyed, and the "Hide
       * dismissed" toggle, which is not shown at all when there is nothing
       * dismissed to hide.
       */
      id: 'intake-dismissed',
      sourcePath: '/downloads/complete/Some.Sample.File/sample.mkv',
      fileName: 'sample.mkv',
      watchRoot: '/downloads/complete',
      seenAt: now - 1000 * 60 * 90,
      stage: 'held',
      since: now - 1000 * 60 * 88,
      dismissedAt: now - 1000 * 60 * 80,
      note: 'Stopped offering this.',
      log: [
        note('Found in /downloads/complete', 1000 * 60 * 90),
        note('Held: nothing could say what this file is.', 1000 * 60 * 88),
        note('Stopped offering this. The file was left where it is.', 1000 * 60 * 80)
      ]
    },
    {
      id: 'intake-waiting',
      sourcePath: '/downloads/incomplete/Dune.Part.Two.2024.2160p/dune.part.two.mkv',
      fileName: 'dune.part.two.mkv',
      watchRoot: '/downloads/complete',
      seenAt: now - 1000 * 46,
      stage: 'waiting',
      since: now - 1000 * 40,
      note: 'Radarr is still downloading “Dune Part Two 2024 2160p”.',
      log: [note('Found in /downloads/complete', 1000 * 45)]
    }
  ]
}

/** Whoever is watching the queue, so a job queued later can still report. */
const jobListeners = new Set<(job: Job) => void>()

/**
 * A subtitle job, queued and then getting on with it.
 *
 * The sample queue is a fixed list; this is the other half — what happens
 * when something is queued *now*. It reports itself the way the real runner
 * does, one update at a time, so the Queue can be watched filling up from the
 * subtitle screen without a machine that has Whisper on it.
 */
function pretendToQueue(sourcePath: string, what: string, ending: string): Job {
  const job: Job = {
    id: `preview-${what}-${Date.now()}`,
    kind: 'subtitle',
    what,
    sourcePath,
    outputPath: sourcePath,
    strategy: 'none',
    mode: 'safe-remux',
    state: 'queued',
    stage: 'waiting',
    progress: { fraction: 0 },
    log: [{ at: Date.now(), level: 'info', text: `Queued: ${what}` }]
  }
  const tell = (next: Job): void => {
    for (const listener of jobListeners) listener(next)
  }
  let current = job
  const steps = 12
  for (let step = 1; step <= steps; step++) {
    setTimeout(() => {
      current = {
        ...current,
        state: 'running',
        stage: 'planning',
        startedAt: current.startedAt ?? Date.now(),
        message: step < steps - 1 ? what : 'Putting the track into the file',
        progress: { fraction: step / steps }
      }
      tell(current)
    }, step * 400)
  }
  setTimeout(
    () => {
      current = {
        ...current,
        state: 'done',
        stage: 'finished',
        outcome: 'repaired',
        progress: { fraction: 1 },
        message: ending,
        finishedAt: Date.now(),
        log: [...current.log, { at: Date.now(), level: 'info', text: ending }]
      }
      tell(current)
    },
    (steps + 1) * 400
  )
  setTimeout(() => tell(job), 0)
  return job
}

function queue(): Job[] {
  const now = Date.now()
  const root = '/library/Movies'
  return [
    {
      id: 'preview-running',
      sourcePath: `${root}/Ghost in the Shell (1995)/Ghost in the Shell (1995).mkv`,
      outputPath: `${root}/Ghost in the Shell (1995)/Ghost in the Shell (1995).mp4`,
      strategy: 'transcode-video',
      mode: 'force-transcode',
      state: 'running',
      stage: 'copying',
      progress: { fraction: 0.42, speed: '3.1x', fps: 74, outTimeSeconds: 2_180 },
      startedAt: now - 7 * 60_000,
      updatedAt: now - 1_000,
      log: [{ at: now - 7 * 60_000, level: 'info', text: 'Re-encoding the video to HEVC' }]
    },
    {
      id: 'preview-queued',
      sourcePath: `${root}/Casablanca (1942)/Casablanca (1942).mkv`,
      outputPath: `${root}/Casablanca (1942)/Casablanca (1942).mp4`,
      strategy: 'transcode-video',
      mode: 'force-transcode',
      state: 'queued',
      progress: { fraction: 0 },
      log: []
    },
    {
      id: 'preview-queued-2',
      sourcePath: `${root}/Seven Samurai (1954)/Seven Samurai (1954).mkv`,
      outputPath: `${root}/Seven Samurai (1954)/Seven Samurai (1954).mp4`,
      strategy: 'remux',
      mode: 'safe-remux',
      state: 'queued',
      progress: { fraction: 0 },
      log: []
    },
    {
      // Three waiting, not one: with a single queued row both arrows are at an
      // end of the queue and disabled, which shows nothing of what they do.
      id: 'preview-queued-3',
      sourcePath: `${root}/La Haine (1995)/La Haine (1995).mkv`,
      outputPath: `${root}/La Haine (1995)/La Haine (1995).mp4`,
      strategy: 'remux',
      mode: 'safe-remux',
      state: 'queued',
      progress: { fraction: 0 },
      log: []
    },
    {
      id: 'preview-done',
      sourcePath: `${root}/Arrival (2016)/Arrival (2016).mp4`,
      outputPath: `${root}/Arrival (2016)/Arrival (2016).mp4`,
      strategy: 'remux',
      mode: 'safe-remux',
      state: 'done',
      outcome: 'repaired',
      stage: 'finished',
      progress: { fraction: 1 },
      startedAt: now - 22 * 60_000,
      finishedAt: now - 21 * 60_000,
      message: 'Replaced the original (backed up first)',
      log: [{ at: now - 22 * 60_000, level: 'info', text: 'Tagged the video track as English' }]
    },
    {
      id: 'preview-failed',
      sourcePath: `${root}/Heat (1995)/Heat (1995).mkv`,
      outputPath: `${root}/Heat (1995)/Heat (1995).mp4`,
      strategy: 'transcode-audio',
      mode: 'safe-remux',
      state: 'failed',
      progress: { fraction: 0.08 },
      startedAt: now - 40 * 60_000,
      finishedAt: now - 39 * 60_000,
      message: 'No space left on the destination volume',
      log: [{ at: now - 39 * 60_000, level: 'error', text: 'ffmpeg exited 1: No space left on device' }]
    },
    {
      id: 'preview-skipped',
      sourcePath: `${root}/The Expanse/Season 2/The Expanse - S2E06 - Paradigm Shift.mkv`,
      outputPath: `${root}/The Expanse/Season 2/The Expanse - S2E06 - Paradigm Shift.mkv`,
      strategy: 'none',
      mode: 'safe-remux',
      state: 'skipped',
      outcome: 'needs-transcode',
      progress: { fraction: 0 },
      finishedAt: now - 60 * 60_000,
      message: 'Needs a re-encode, and this run was a safe remux',
      log: []
    },
    /*
     * The two skips that are not the one above.
     *
     * They are in the sample for the same reason the summary exists: all three
     * draw the word "skipped", and a harness that only ever shows one of them
     * cannot show whether the line that tells them apart is doing its job.
     */
    {
      id: 'preview-skipped-fine',
      sourcePath: `${root}/Severance/Season 1/Severance - S1E01 - Good News About Hell.mp4`,
      outputPath: `${root}/Severance/Season 1/Severance - S1E01 - Good News About Hell.mp4`,
      strategy: 'none',
      mode: 'safe-remux',
      state: 'skipped',
      outcome: 'already-right',
      progress: { fraction: 0 },
      finishedAt: now - 58 * 60_000,
      message: 'Already Plex-ready — nothing to change',
      log: []
    },
    {
      id: 'preview-skipped-blocked',
      sourcePath: `${root}/Dune Part Two (2024)/Dune Part Two (2024).mkv`,
      outputPath: `${root}/Dune Part Two (2024)/Dune Part Two (2024).mp4`,
      strategy: 'none',
      mode: 'force-transcode',
      state: 'skipped',
      outcome: 'blocked',
      progress: { fraction: 0 },
      finishedAt: now - 57 * 60_000,
      message: 'No repair fixes this — Dolby Vision profile 7 without an HDR10 fallback',
      log: []
    },
    {
      id: 'preview-renamed',
      sourcePath: `${root}/Blade Runner (1982)/blade.runner.1982.2160p.mp4`,
      outputPath: `${root}/Blade Runner (1982)/Blade Runner (1982).mp4`,
      strategy: 'none',
      mode: 'safe-remux',
      state: 'done',
      outcome: 'renamed',
      stage: 'finished',
      progress: { fraction: 1 },
      startedAt: now - 56 * 60_000,
      finishedAt: now - 56 * 60_000,
      message: 'renamed to Blade Runner (1982).mp4 — nothing copied',
      log: []
    }
  ]
}

const ABOUT: AboutInfo = {
  version: '0.3.0',
  packaged: false,
  tauri: 'preview',
  webview: 'this browser',
  platform: 'darwin',
  arch: 'arm64',
  systemVersion: 'preview',
  userDataPath: '/preview/Application Support/Video File Fixer'
}

const ENVIRONMENT: EnvironmentInfo = {
  ffmpegPath: '/preview/bin/ffmpeg',
  ffprobePath: '/preview/bin/ffprobe',
  ffmpegSource: 'bundled',
  ffprobeSource: 'bundled',
  ffmpegVersion: 'ffmpeg 7.1 (preview)',
  ready: true,
  capabilities: {
    platform: 'darwin',
    available: ['h264_videotoolbox', 'hevc_videotoolbox', 'libx264', 'libx265'],
    nvenc: false,
    videotoolbox: true,
    qsv: false,
    amf: false,
    libplacebo: true,
    ffmpegVersion: 'ffmpeg 7.1 (preview)'
  }
}

/** Nothing listens, so every subscription hands back a no-op. */
const never = (): (() => void) => () => undefined

/** Everything watching a preview operation's progress. */
const subtitleWatchers = new Set<(progress: { opId: string; step: string; fraction?: number }) => void>()
/** How to stop one, by the id it was started under. */
const subtitleStops = new Map<string, () => void>()

/**
 * An operation that takes a few seconds and says how far through it is.
 *
 * Long enough to click away from, which is the whole point of having it here.
 */
function pretendToWork<T>(opId: string, step: string, outcome: T): Promise<T | { problem: string }> {
  return new Promise((resolve) => {
    let tick = 0
    const timer = setInterval(() => {
      tick += 1
      for (const watcher of subtitleWatchers) watcher({ opId, step, fraction: tick / 20 })
      if (tick >= 20) {
        clearInterval(timer)
        subtitleStops.delete(opId)
        resolve(outcome)
      }
    }, 300)
    subtitleStops.set(opId, () => {
      clearInterval(timer)
      subtitleStops.delete(opId)
      resolve({ problem: 'Stopped.' })
    })
  })
}

export function installPreviewBridge(): void {
  // A key, so the metadata-lookup button renders in its live state rather
  // than greyed out. Nothing in the preview reaches themoviedb.org.
  let settings: AppSettings = {
    ...DEFAULT_SETTINGS,
    tmdbCredential: 'preview',
    // Languages to translate into, so the per-track picker has something in it.
    // With the defaults it holds one entry — the track's own — which is what
    // made it look broken.
    subtitleSearchLanguages: ['fre', 'spa', 'deu'],
    preferredLanguages: ['eng', 'spa', 'fre'],
    // On, so the Arrivals screen shows the list rather than the "switch this
    // on" panel. The whole point of the harness is to look at the list.
    intakeEnabled: true,
    intakeWatchFolders: ['/downloads/complete'],
    intakeMoviesRoot: '/library/Movies',
    intakeSeriesRoot: '/library/TV Shows',
    // Set, so the "ask the services" button shows live rather than disabled.
    radarrUrl: 'http://radarr.preview',
    radarrApiKey: 'preview',
    sonarrUrl: 'http://sonarr.preview',
    sonarrApiKey: 'preview'
  }
  let overrides: Record<string, string> = {}
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const progressListeners = new Set<(event: any) => void>()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const completeListeners = new Set<(event: any) => void>()

  const api = {
    app: {
      about: async (): Promise<AboutInfo> => ABOUT,
      // The library loads itself, so the first screen has something on it
      // rather than the empty state nobody needs to review twice.
      initialPaths: async (): Promise<string[]> => ['/library/Movies'],
      saveText: async (name: string): Promise<string> => `/preview/${name}`,
      /*
       * The preview offers an update, so the row and its gate can be looked
       * at without cutting a release to see them. Installing it does nothing
       * but wait: there is no binary here to replace.
       */
      checkForUpdate: async (): Promise<UpdateOffer | undefined> => ({
        version: '1.1.0',
        date: '2027-01-14T09:00:00Z'
      }),
      installUpdate: async (onProgress?: (fraction: number | undefined) => void): Promise<void> => {
        for (const step of [0.2, 0.5, 0.8, 1]) {
          await new Promise((wake) => setTimeout(wake, 300))
          onProgress?.(step)
        }
      },
      onShowAbout: never,
      onOpenPaths: never,
      onDragState: never,
      onDroppedPaths: never
    },
    settings: {
      get: async (): Promise<AppSettings> => settings,
      update: async (patch: Partial<AppSettings>): Promise<AppSettings> => {
        settings = { ...settings, ...patch }
        return settings
      },
      reset: async (): Promise<AppSettings> => {
        settings = { ...DEFAULT_SETTINGS }
        return settings
      }
    },
    overrides: {
      get: async (): Promise<Record<string, string>> => overrides,
      set: async (path: string, mode?: string): Promise<Record<string, string>> => {
        overrides = mode ? { ...overrides, [path]: mode } : Object.fromEntries(
          Object.entries(overrides).filter(([key]) => key !== path)
        )
        return overrides
      }
    },
    environment: {
      get: async (): Promise<EnvironmentInfo> => ENVIRONMENT,
      refresh: async (): Promise<EnvironmentInfo> => ENVIRONMENT
    },
    /*
     * The preview has no network, so every test fails — and says so in the
     * words a real failure uses, rather than pretending to pass. The point
     * of the preview is the layout of a result, and a result that is always
     * a tick would hide the half of it worth looking at.
     */
    connections: {
      test: async (id: string): Promise<{ ok: boolean; detail: string; hint?: string }> => ({
        ok: false,
        detail: `Nothing is reachable from the preview, so ${id} cannot be tested here.`,
        hint: 'Run the app to test a connection.'
      })
    },
    scan: {
      /**
       * Hand the fabricated library back the way a real scan does.
       *
       * Through the same two events, on a timer, so the progress line and the
       * rows arriving one at a time are the real behaviour rather than a
       * screen that is simply full from the start.
       */
      start: async (paths: string[], scanId: string): Promise<string> => {
        const found = library(settings)
        let processed = 0
        for (const result of found) {
          setTimeout(() => {
            processed++
            for (const listener of progressListeners) {
              listener({
                scanId,
                processed,
                total: found.length,
                currentPath: result.file.path,
                result
              })
            }
          }, processed * 120 + 120)
        }
        setTimeout(
          () => {
            for (const listener of completeListeners) {
              listener({
                scanId,
                inputPaths: paths,
                foundPaths: found.map((entry) => entry.file.path),
                errors: [],
                cleaned: [],
                cancelled: false
              })
            }
          },
          found.length * 120 + 240
        )
        return scanId
      },
      cancel: async (): Promise<void> => undefined,
      /*
       * Answered in the shape the real bridge answers in — `{ result }`,
       * `{ missing }` or `{ error }` — not with the result on its own. The
       * harness used to hand back the bare analysis, which matches none of
       * the three branches the window tests for, so every re-read quietly did
       * nothing: the metadata screen, which now re-reads the file before it
       * opens, had nothing to show for it here.
       */
      rescanFile: async (path: string) => {
        const found = library(settings).find((entry) => entry.file.path === path)
        if (found) return { result: { ...found, scannedAt: Date.now() } }
        /*
         * An arrival is not in the library, and the metadata screen is opened
         * against a reading of it — so without this the harness could only
         * ever show the "could not be read" message. Any library file stands
         * in; what is being looked at is the screen, not the film.
         */
        if (path.startsWith('/downloads/')) {
          const stand = library(settings)[0]
          if (stand) {
            return {
              result: {
                ...stand,
                scannedAt: Date.now(),
                file: { ...stand.file, path, fileName: path.split('/').pop() ?? stand.file.fileName }
              }
            }
          }
        }
        return { missing: true }
      },
      onProgress: (listener: (event: unknown) => void) => {
        progressListeners.add(listener)
        return () => progressListeners.delete(listener)
      },
      onComplete: (listener: (event: unknown) => void) => {
        completeListeners.add(listener)
        return () => completeListeners.delete(listener)
      }
    },
    /**
     * Arrivals, as a fixed scene rather than a running watcher.
     *
     * Three rows covering the three endings worth looking at — one placed, one
     * held with its reasons, one still converting — because the whole point of
     * this screen is what it says after the fact, and a harness that showed an
     * empty list would review none of it.
     */
    intake: {
      sync: async (): Promise<boolean> => true,
      list: async (): Promise<IntakeItem[]> => arrivals(),
      poll: async (): Promise<void> => undefined,
      identify: async (): Promise<void> => undefined,
      lookUp: async (): Promise<void> => undefined,
      chooseMatch: async (): Promise<void> => undefined,
      process: async (): Promise<void> => undefined,
      release: async (): Promise<void> => undefined,
      retry: async (): Promise<void> => undefined,
      discard: async (): Promise<void> => undefined,
      restore: async (): Promise<void> => undefined,
      clearSettled: async (): Promise<void> => undefined,
      onUpdate: (listener: (items: IntakeItem[]) => void) => {
        setTimeout(() => listener(arrivals()), 60)
        return () => undefined
      }
    },

    jobs: {
      enqueue: async (): Promise<void> => undefined,
      /** The sample queue arrives the way real ones do: one update per job. */
      onUpdate: (listener: (job: Job) => void) => {
        for (const job of queue()) setTimeout(() => listener(job), 60)
        // Kept, so a subtitle job queued from the dialog reports itself here
        // rather than vanishing into a list that was fixed at startup.
        jobListeners.add(listener)
        return () => jobListeners.delete(listener)
      },
      cancel: async (): Promise<void> => undefined,
      cancelAll: async (): Promise<string[]> => [],
      clearFinished: async (_ids?: readonly string[]): Promise<void> => undefined,
      clearQueued: async (): Promise<void> => undefined,
      /**
       * The same answer the real queue gives: the new order of what is
       * waiting. The harness keeps its own copy of that order, so a drag goes
       * on working past the first one — which is the only way to see whether
       * dropping something at the top or the bottom lands where it should.
       */
      move: async (id: string, index: number): Promise<string[] | undefined> => {
        const from = waitingOrder.indexOf(id)
        if (from < 0) return undefined
        const to = Math.max(0, Math.min(waitingOrder.length - 1, Math.trunc(index)))
        if (to === from) return undefined
        const [moved] = waitingOrder.splice(from, 1)
        waitingOrder.splice(to, 0, moved)
        return [...waitingOrder]
      },
      /**
       * A link that has been measured at both widths, so the advice the queue
       * offers can be looked at. The numbers are fixed, like everything here:
       * a 10 GbE share where one stream reaches 95 MB/s and two reach 171.
       */
      copyBack: () => {
        const width = copyBackWidth(settings)
        const rates = [
          { atOnce: 2, bytes: 24 * 1024 * 1024 * 1024, ms: 150_000, mbPerSecond: 171 },
          { atOnce: 1, bytes: 12 * 1024 * 1024 * 1024, ms: 135_000, mbPerSecond: 95 }
        ]
        return {
          width,
          running: 1,
          waiting: 2,
          ceiling: Math.max(2, settings.concurrency),
          rates,
          totalWaitMs: 240_000,
          howManyWaited: 3,
          advice: adviseCopyBack({
            rates,
            width,
            ceiling: Math.max(2, settings.concurrency),
            totalWaitMs: 240_000,
            howManyWaited: 3
          })
        }
      }
    },
    backups: {
      summary: async (): Promise<{ count: number; bytes: number }> => ({ count: 3, bytes: 24_000_000_000 }),
      removeAll: async (): Promise<{ removed: number }> => ({ removed: 3 })
    },
    duplicates: {
      summary: async (): Promise<{ count: number; bytes: number }> => ({ count: 2, bytes: 19_600_000_000 }),
      // One of the two kept, so the harness shows the message that matters:
      // the one explaining why a copy somebody asked about is still there.
      removeExtras: async (): Promise<{
        removed: number
        bytes: number
        kept: number
        reasons: string[]
        paths: string[]
      }> => ({
        removed: 1,
        bytes: 6_030_000_000,
        kept: 1,
        paths: ['/library/Movies/Dear Comrades! (2020)/Dear Comrades! (2020-09-14) (3).m4v'],
        reasons: [
          '/library/Movies/Father Figures (2017)/Father Figures (2017-12-21) (3).m4v: ' +
            'Father Figures (2017-12-21).m4v differs from it by more than 10%, so one of the two has been ' +
            're-encoded or left half written and they are not the same copy'
        ]
      })
    },
    dialog: {
      /*
       * The browser's own dialogs, which here really are synchronous and
       * really do block — so the harness shows the question being asked and
       * answered, which is the part worth reviewing.
       */
      confirm: async (text: string): Promise<boolean> => window.confirm(text),
      say: async (text: string): Promise<void> => window.alert(text),
      /*
       * A film and a trailer, because "Add files…" is a picker that shows
       * every file: the harness should be able to show both what happens to
       * the one that is scanned and what is said about the one that is not.
       */
      pickPaths: async (): Promise<string[]> => [
        '/library/Movies/Arrival (2016)/Arrival (2016).mkv',
        '/library/Movies/Arrival (2016)/Arrival trailer.avi'
      ],
      pickFolders: async (): Promise<string[]> => ['/library/Movies'],
      pickDirectory: async (): Promise<undefined> => undefined,
      pickBinary: async (): Promise<undefined> => undefined,
      pickSubtitle: async (): Promise<undefined> => undefined
    },
    shell: {
      reveal: async (): Promise<void> => undefined,
      fileMenu: async (): Promise<void> => undefined,
      openExternal: async (): Promise<void> => undefined
    },
    /** The preview has no outside world; a lookup says so rather than hanging. */
    metadata: {
      fetch: async (): Promise<{ status: number; text: string }> => ({
        status: 503,
        text: 'The preview does not reach the network.'
      }),
      /** No files, so no headers to read one out of — which the panes draw as no picture. */
      artwork: async (): Promise<undefined> => undefined,
      /*
       * The harness has no disk, so there is nowhere for a pasted picture to
       * wait. It answers with the refusal a read-only volume gives, which is
       * the one path through the dialog that is otherwise hard to look at.
       */
      stageArtwork: async (): Promise<{ problem: string }> => ({ problem: ARTWORK_REFUSED.notStaged }),
      dropArtwork: (): void => undefined,

      /*
       * The run over a selection, which the harness has no disk to do. It
       * answers as a run that reached nobody, which is the one answer that
       * cannot mislead: no rows, so nothing is queued and nothing is
       * claimed to have been written.
       */
      onArtworkProgress: (): (() => void) => () => undefined,
      stopArtworkRun: (): void => undefined,
      giveArtwork: async (files: { path: string }[]) => ({ rows: [], stopped: false, notReached: files.length })
    },

    subtitles: {
      onProgress: (listener: (progress: { opId: string; step: string; fraction?: number }) => void) => {
        subtitleWatchers.add(listener)
        return () => {
          subtitleWatchers.delete(listener)
        }
      },
      cancel: (opId: string): void => subtitleStops.get(opId)?.(),
      saveAsFile: async (name: string): Promise<string> => `/preview/${name}`,

      /*
       * A transcription that takes its time.
       *
       * The preview exists so the screens can be driven without Tauri, and
       * this is the screen with the most to get wrong: it is the only one with
       * an operation long enough that somebody clicks away from it, which is
       * exactly the case that used to throw the result away. A stub that
       * returned instantly could not show that, so this one reports its way up
       * from nothing like the real one does.
       */
      queueTranscription: async (
        result: { file: { path: string } },
        options: { translateToEnglish?: boolean; as: 'track' | 'file' }
      ): Promise<Job> =>
        pretendToQueue(
          result.file.path,
          options.translateToEnglish ? 'Transcribing the audio, in English' : 'Transcribing the audio',
          options.as === 'file'
            ? 'Saved Arrival (2016).eng.srt — 1,412 lines'
            : 'Added an English track — 1,412 lines'
        ),

      queueTranslation: async (request: {
        result: { file: { path: string } }
        to: string
        as: 'track' | 'file'
      }): Promise<Job> =>
        pretendToQueue(
          request.result.file.path,
          `Translating into ${languageName(request.to)}`,
          request.as === 'file'
            ? `Saved a ${languageName(request.to)} .srt — 1,412 lines`
            : `Added a ${languageName(request.to)} track — 1,412 lines`
        ),

      transcribe: (opId: string) =>
        pretendToWork(opId, 'Transcribing — this is the slow part', {
          cues: [
            { startMs: 1000, endMs: 3500, text: 'This is the preview speaking.' },
            { startMs: 4000, endMs: 6500, text: 'Nothing was really listened to.' }
          ],
          language: 'eng',
          how: 'Transcribed by Whisper, on this machine'
        }),

      /*
       * The real shape, not an approximation of it: the screen reads `how`
       * into the line that says where the subtitle came from, and counts
       * `untranslated` into a note. A stub missing either one throws on a
       * success path, which is the one path a harness has to get right.
       */
      translate: (opId: string) =>
        pretendToWork(opId, 'Translating', {
          cues: [{ startMs: 1000, endMs: 3500, text: 'Ceci est la prévisualisation.' }],
          language: 'fra',
          untranslated: [],
          how: 'Translated from eng to fra by a preview'
        }),

      readTrack: (opId: string) =>
        pretendToWork(opId, 'Reading the track', [
          { startMs: 500, endMs: 2500, text: 'A line already in the film.' }
        ]),

      readFile: (opId: string) =>
        pretendToWork(opId, 'Reading the file', [{ startMs: 0, endMs: 2000, text: 'From a file on disk.' }]),

      search: (opId: string) => pretendToWork(opId, 'Searching', []),

      check: (opId: string) =>
        pretendToWork(opId, 'Listening for speech', {
          report: {
            state: 'in-sync' as const,
            confidence: 'good' as const,
            summary: 'The preview did not listen to anything.',
            offsetMs: 0
          },
          audioStreamIndex: 1,
          audioLanguage: 'eng',
          speech: []
        }),

      write: (opId: string, mediaPath: string) =>
        pretendToWork(opId, 'Putting the track into the file', { path: mediaPath }),

      resync: (opId: string) => pretendToWork(opId, 'Resyncing', { tracks: [] }),
      // A believable Ollama, so the Detect button has something to find.
      models: async () => [
        { id: 'llama3.1:8b', parameters: '8B', quantisation: 'Q4_K_M', sizeBytes: 4_900_000_000 },
        { id: 'qwen2.5:14b', parameters: '14B', quantisation: 'Q4_K_M', sizeBytes: 9_000_000_000 },
        { id: 'gemma2:2b', parameters: '2B', quantisation: 'Q4_0', sizeBytes: 1_600_000_000 }
      ],
      whisper: {
        catalogue: [],
        directory: async (): Promise<string> => '/preview/models',
        installed: async (): Promise<[]> => [],
        onProgress: never,
        download: async (): Promise<{ cancelled: true }> => ({ cancelled: true }),
        cancel: async (): Promise<void> => undefined,
        remove: async (): Promise<void> => undefined,
        builds: async (): Promise<[]> => [],
        advice: async (): Promise<string> => 'This is the preview; nothing can be installed from it.',
        resolve: async (): Promise<{ source: 'none' }> => ({ source: 'none' }),
        builtins: async (): Promise<[]> => [],
        onInstallProgress: never,
        onInstallStage: never,
        install: async (): Promise<{ problem: string }> => ({ problem: 'Not in the preview.' }),
        cancelInstall: async (): Promise<void> => undefined,
        removeBuild: async (): Promise<void> => undefined
      }
    },
    /** The sample library, so a screen has something on it. */
    __preview: { library: () => library(settings) }
  }

  window.videofilefixer = api as unknown as VideoFileFixerApi
}

/** The fabricated library, for the harness to load without a scan. */
export function previewLibrary(settings: AppSettings): AnalysisResult[] {
  return library(settings)
}
