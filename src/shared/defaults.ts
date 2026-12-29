import type { AppSettings } from './types.js'
import { placeInOrder } from './metadata/order.js'

/**
 * Shipped defaults, tuned for "plays on anything, anywhere".
 *
 * The conservative choices here (MP4 target, H.264 Level 4.1 ceiling, HEVC
 * treated as limited) exist because the failure mode they prevent — a remote
 * client silently transcoding — is invisible until someone complains about
 * buffering.
 */
export const DEFAULT_SETTINGS: AppSettings = {
  defaultMode: 'safe-remux',

  preferredAudioLanguage: 'eng',
  preferredSubtitleLanguage: 'eng',
  fallbackAudioLanguages: ['eng'],
  assumeUndefinedIs: 'eng',
  preferForcedSubtitles: true,
  defaultSubtitleWhenForeignAudio: true,
  avoidCommentaryAsDefault: true,

  targetContainer: 'mp4',
  remuxMkvToMp4: true,
  dropImageSubtitlesOnMp4: true,
  compatibilityAudio: 'add',
  // On by default: HEVC direct plays on every current Apple device, Chromecast
  // with Google TV, the Nvidia Shield and most smart TVs sold in the last few
  // years, and a modern library is mostly HEVC — treating it as incompatible
  // proposes re-encoding the bulk of a library to fix a problem its clients do
  // not have. Turn it off for a fleet that includes browsers or an older
  // streaming box.
  allowHevc: true,
  preferredVideoEncoding: 'as-is',
  maxH264Level: 41,
  maxHeight: 2160,

  // Repairs replace the original; `keepBackups` is what makes that safe —
  // the original is moved into `.videofilefixer-backups/` beside it, not deleted.
  outputPlacement: 'in-place',
  outputDirectory: '',
  // Off: a repair writes straight to its destination, and the last step is a
  // rename rather than a copy. Worth setting only when the destination is
  // slow enough that writing there twice beats writing there once badly.
  scratchDirectory: '',
  copyBackParallel: false,
  copyBackAtOnce: 2,
  keepBackups: true,
  // A week to notice a repair that went wrong, then the space comes back.
  backupRetentionDays: 7,
  outputSuffix: '.plexfixed',
  mp4Extension: 'keep',
  /*
   * The names Plex is asked for, set from the start rather than left blank.
   *
   * These used to be empty, which meant "leave every name alone": a repair
   * wrote the file back under whatever it was called, and a library of
   * `the.film.2019.1080p.x264-GROUP.mkv` stayed that way. Nothing said so
   * either, since a file with nothing else wrong was simply listed as passing.
   *
   * Empty still means "leave names alone" — it is a real answer and the
   * naming check and its repair both stand down for it. It is just no longer
   * the answer nobody chose. Only somebody who has saved a pattern has these
   * replaced: settings are stored as the keys that have been set, so a field
   * never touched takes whatever is here, and a field deliberately cleared
   * stays cleared.
   */
  movieTemplate: '{title} ({date})',
  episodeTemplate: '{show} S{season}E{episode} - {title}',

  hardwareEncoder: 'auto',
  videoQuality: 21,
  /*
   * HEVC, which is the point of re-encoding at all.
   *
   * A re-encode is the one repair that costs hours and loses a generation of
   * quality, so it is worth getting something back for it: HEVC is roughly
   * half the size of H.264 at the same quality, and the files this app
   * re-encodes are the large ones. Every encoder it offers can produce it —
   * NVENC, VideoToolbox, QSV and AMF all have an HEVC path — and `allowHevc`
   * ships on, so the result is not then reported as a problem by the rules
   * that look at it afterwards.
   *
   * H.264 is still a click away for a fleet with something old in it.
   */
  transcodeVideoCodec: 'hevc',
  aacBitratePerChannel: 96,
  concurrency: 2,

  ffmpegPath: '',
  ffprobePath: '',

  // Off until a host is set: everything runs on this machine, as it always has.
  remoteEnabled: false,
  remoteHost: '',
  remotePort: 0,
  remoteKeyPath: '',
  remoteFfmpegPath: '',
  remoteFfprobePath: '',
  remoteDefaultPath: '',

  // Off by default: converting is a full re-encode that throws the Dolby
  // Vision layer away, and that is a choice to make deliberately rather than
  // one to find already made.
  dolbyVision5: 'keep',
  dolbyVision7: 'keep',

  // Empty until somebody pastes in a key of their own.
  // English alone, because that is what an unconfigured library is tagged
  // in more often than not, and an empty list would make this feature
  // invisible to anybody who never finds the setting.
  preferredLanguages: ['eng'],
  tmdbCredential: '',
  // Empty until somebody registers a key of their own with TheTVDB, and empty
  // for the PIN unless their key is a user-supported one, which most are not.
  tvdbApiKey: '',
  tvdbPin: '',
  // On, because a file with no picture is a grey tile and the folder it sits in
  // usually has one to copy. Poster, because that is the slot Plex fills and a
  // 16:9 image letterboxes in it; a copy from next door keeps whatever shape
  // that neighbour has wherever the order puts it, so this only decides a fetch.
  artwork: true,
  artworkShape: 'poster',

  // Neighbours first because copying what is already beside the file matches
  // it by construction; then the catalogues, best-matched first. Apple ahead
  // of TMDB because this library was tagged from Apple, so Apple's framing and
  // sizes are what the files already in it look like; a TMDB poster is right
  // in the abstract and wrong beside the eleven files it has to sit with.
  // TMDB stays behind for what Apple has never heard of.
  artworkOrder: ['neighbours', 'apple', 'tmdb'],

  subtitleProvider: 'opensubtitles',
  // Empty until somebody pastes in a key and an account of their own.
  openSubtitlesKey: '',
  openSubtitlesUsername: '',
  openSubtitlesPassword: '',
  // Just the preferred subtitle language until told otherwise.
  subtitleSearchLanguages: [],
  // A quarter of a second. Past that a person notices; inside it, moving the
  // file is churn.
  subtitleSyncToleranceMs: 250,

  // Local by default, because it is the one that costs nothing and sends
  // nothing anywhere. It does need a binary and a model file, and says so
  // until it has them.
  transcriptionEngine: 'whisper-local',
  whisperPath: '',
  whisperModelPath: '',
  whisperThreads: 0,
  subtitleTranscriptionEndpoint: '',
  subtitleTranscriptionCredential: '',
  subtitleTranscriptionModel: '',
  // Ten minutes: comfortably inside the 25 MB that both speech endpoints
  // accept, with room for a cut that lands late at a natural break.
  transcriptionChunkMinutes: 10,

  // Ollama for the same reason: a model on your own machine, no key, no bill.
  translationEngine: 'ollama',
  subtitleTranslationEndpoint: '',
  subtitleTranslationCredential: '',
  subtitleTranslationModel: '',
  // Forty lines is about two minutes of film — long enough for a scene to hold
  // together in one request, short enough that a batch to redo is cheap.
  translationBatchSize: 40,

  mediaExtensions: ['mkv', 'm4v', 'mp4'],
  recursive: true,

  // Every check and every repair, on. The list names what has been switched
  // off, so there is nothing to say here until someone switches something off.
  disabledModules: [],
  enabledModules: [],

  // TMDB alone until somebody says where their own services are. A library
  // manager is better at this than a database, but only for the person who
  // runs one, and a provider switched on with nowhere to reach is only an
  // error waiting to be reported.
  namingOrder: ['tmdb'],

  radarrUrl: '',
  radarrApiKey: '',
  sonarrUrl: '',
  sonarrApiKey: '',
  bazarrUrl: '',
  bazarrApiKey: '',

  // No rules of your own until you write one.
  userModules: [],

  /* --- watch folders: off, with nothing named --------------------------- */
  intakeEnabled: false,
  intakeWatchFolders: [],
  intakeMoviesRoot: '',
  intakeSeriesRoot: '',
  intakeHoldFolder: '',
  intakePollSeconds: 30,
  intakeQuietSeconds: 60,
  intakeTakeUnclaimed: true,
  intakeDismissPatterns: [],
  intakeMode: 'safe-remux'
}

/** Merge persisted settings over the defaults, dropping unknown keys. */
export function withDefaults(partial: Partial<AppSettings> | undefined | null): AppSettings {
  if (!partial) return { ...DEFAULT_SETTINGS }
  const merged = { ...DEFAULT_SETTINGS }
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[]) {
    const value = partial[key]
    if (value !== undefined && value !== null) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ;(merged as any)[key] = value
    }
  }

  // Before 0.3.7 this was a boolean: "always add a stereo AAC track". It grew a
  // third answer — replace the track rather than add beside it — so the saved
  // boolean is carried across rather than dropped, which would silently turn
  // the behaviour back on for anybody who had turned it off.
  const wasABoolean = (partial as { ensureAacStereo?: unknown }).ensureAacStereo
  if (typeof wasABoolean === 'boolean' && partial.compatibilityAudio === undefined) {
    merged.compatibilityAudio = wasABoolean ? 'add' : 'off'
  }

  // "Treat HEVC as compatible" turned off was the only way to say "I want
  // H.264", and it forced a re-encode. That intent is carried over as an
  // explicit target, so anyone who turned HEVC off on purpose keeps converting.
  // A target somebody has already chosen outranks it.
  if (partial.allowHevc === false && partial.preferredVideoEncoding === undefined) {
    merged.preferredVideoEncoding = 'h264'
  }

  // 0.2.8 had one naming pattern for everything. A single pattern was a film
  // pattern in practice, so it is carried over to films rather than silently
  // dropped on the one upgrade where somebody might have set it.
  const beforeTheSplit = (partial as { filenameTemplate?: unknown }).filenameTemplate
  if (typeof beforeTheSplit === 'string' && beforeTheSplit !== '' && merged.movieTemplate === '') {
    merged.movieTemplate = beforeTheSplit
  }

  /*
   * Up to 0.7.5 arrivals were named by a second pair of patterns, set under
   * Watch folders. They are gone: one pattern names every file, wherever it
   * reached the library from.
   *
   * A pattern somebody typed into those boxes is carried over rather than
   * dropped — but only onto an Output pattern that was never saved, which is
   * the test for "they left this at whatever shipped". An Output pattern they
   * set themselves outranks it, and so does one they deliberately cleared,
   * because an empty pattern is the real answer "leave names alone" and not
   * an absence.
   */
  const intakeMovie = (partial as { intakeMovieTemplate?: unknown }).intakeMovieTemplate
  if (typeof intakeMovie === 'string' && intakeMovie !== '' && partial.movieTemplate === undefined) {
    merged.movieTemplate = intakeMovie
  }
  const intakeEpisode = (partial as { intakeEpisodeTemplate?: unknown }).intakeEpisodeTemplate
  if (typeof intakeEpisode === 'string' && intakeEpisode !== '' && partial.episodeTemplate === undefined) {
    merged.episodeTemplate = intakeEpisode
  }

  /*
   * `metadataProviders` was a set: which services to ask, with the registry
   * deciding the order whatever the list said. `namingOrder` is an order that
   * is read, and it is a new key rather than the old one reused because the
   * old order was never read — a saved ['tmdb', 'radarr'] would silently
   * invert on upgrade if it were. So the set is carried over in the order it
   * effectively had, the registry's, and only when no order was ever saved:
   * this runs on every load, and anything that re-sorted a saved order would
   * make the setting impossible to use.
   */
  const wasASet = (partial as { metadataProviders?: unknown }).metadataProviders
  // `== null`, not `=== undefined`: the merge above already declines a saved
  // null, so a file holding `"namingOrder": null` reaches here with the key
  // present and no order in it. Tested for `undefined` alone, that file
  // skipped the migration and fell back to the default — throwing away a
  // configured Radarr on the one load that was meant to carry it over.
  if (Array.isArray(wasASet) && partial.namingOrder == null) {
    // A frozen list, deliberately not the provider registry: this is a one-time
    // migration, so it must stay at the ids that could appear in a save made
    // before the rename. A registry that later grows a fourth provider must not
    // change how an old save upgrades.
    const registry = ['radarr', 'sonarr', 'tmdb']
    merged.namingOrder = wasASet
      .filter((id): id is string => typeof id === 'string')
      .reduce<string[]>((list, id) => placeInOrder(list, id, registry), [])
  }

  return merged
}
