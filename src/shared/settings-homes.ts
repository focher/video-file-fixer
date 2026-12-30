/**
 * Where every setting lives in the seven-section Settings.
 *
 * `AppSettings` is flat and stays flat: a setting moving between sections
 * changes nothing that is stored. This file is only the map — the section each
 * key is shown in — and it is total by construction, because the record is
 * keyed by every `AppSettings` key and the compiler rejects a key left out.
 */

import type { AppSettings } from './types.js'
import type { SettingsSectionId } from './settings-sections.js'

export const SETTING_HOMES: Readonly<Record<keyof AppSettings, SettingsSectionId>> = {
  // Rules: the dials the rules read, the rule list and the rules you wrote
  preferredAudioLanguage: 'rules',
  preferredSubtitleLanguage: 'rules',
  fallbackAudioLanguages: 'rules',
  assumeUndefinedIs: 'rules',
  preferForcedSubtitles: 'rules',
  defaultSubtitleWhenForeignAudio: 'rules',
  avoidCommentaryAsDefault: 'rules',
  preferredLanguages: 'rules',
  targetContainer: 'rules',
  remuxMkvToMp4: 'rules',
  dropImageSubtitlesOnMp4: 'rules',
  compatibilityAudio: 'rules',
  allowHevc: 'rules',
  preferredVideoEncoding: 'rules',
  maxH264Level: 'rules',
  maxHeight: 'rules',
  dolbyVision5: 'rules',
  dolbyVision7: 'rules',
  movieTemplate: 'rules',
  episodeTemplate: 'rules',
  hardwareEncoder: 'rules',
  videoQuality: 'rules',
  transcodeVideoCodec: 'rules',
  aacBitratePerChannel: 'rules',
  disabledModules: 'rules',
  enabledModules: 'rules',
  userModules: 'rules',

  // Actions: what an action defaults to, and which engine it uses
  namingOrder: 'actions',
  artwork: 'actions',
  artworkShape: 'actions',
  artworkOrder: 'actions',
  subtitleProvider: 'actions',
  subtitleSearchLanguages: 'actions',
  subtitleSyncToleranceMs: 'actions',
  transcriptionEngine: 'actions',
  whisperThreads: 'actions',
  subtitleTranscriptionModel: 'actions',
  transcriptionChunkMinutes: 'actions',
  translationEngine: 'actions',
  subtitleTranslationModel: 'actions',
  translationBatchSize: 'actions',

  // Repair modes
  defaultMode: 'modes',

  // Places: what the written file is called, and where it and its originals go
  outputPlacement: 'places',
  outputDirectory: 'places',
  outputSuffix: 'places',
  mp4Extension: 'places',
  scratchDirectory: 'places',
  copyBackParallel: 'places',
  copyBackAtOnce: 'places',
  keepBackups: 'places',
  backupRetentionDays: 'places',

  // Connections: how to reach something that is not this machine, and the keys for it
  radarrUrl: 'connections',
  radarrApiKey: 'connections',
  sonarrUrl: 'connections',
  sonarrApiKey: 'connections',
  bazarrUrl: 'connections',
  bazarrApiKey: 'connections',
  tmdbCredential: 'connections',
  tvdbApiKey: 'connections',
  tvdbPin: 'connections',
  openSubtitlesKey: 'connections',
  openSubtitlesUsername: 'connections',
  openSubtitlesPassword: 'connections',
  subtitleTranscriptionCredential: 'connections',
  subtitleTranscriptionEndpoint: 'connections',
  subtitleTranslationCredential: 'connections',
  subtitleTranslationEndpoint: 'connections',
  remoteEnabled: 'connections',
  remoteHost: 'connections',
  remotePort: 'connections',
  remoteKeyPath: 'connections',
  remoteDefaultPath: 'connections',
  remoteFfmpegPath: 'connections',
  remoteFfprobePath: 'connections',

  // Watch folders
  intakeEnabled: 'watch',
  intakeWatchFolders: 'watch',
  intakeMoviesRoot: 'watch',
  intakeSeriesRoot: 'watch',
  intakeHoldFolder: 'watch',
  intakePollSeconds: 'watch',
  intakeQuietSeconds: 'watch',
  intakeTakeUnclaimed: 'watch',
  intakeDismissPatterns: 'watch',
  intakeMode: 'watch',

  // Advanced: binaries on this machine, what is scanned, how hard it works
  concurrency: 'advanced',
  recursive: 'advanced',
  mediaExtensions: 'advanced',
  ffmpegPath: 'advanced',
  ffprobePath: 'advanced',
  whisperPath: 'advanced',
  whisperModelPath: 'advanced'
}

/**
 * The dials each built-in rule reads, by module id. A dial a rule reads is
 * filed under Rules (a test holds that), so each rule's card can carry its own.
 * `preferredAudioLanguage` appears nowhere here: no module reads it through
 * `settings.`; track resolution does.
 */
export const RULE_DIALS: Readonly<Record<string, readonly (keyof AppSettings)[]>> = {
  'check.container-target': ['targetContainer', 'remuxMkvToMp4'],
  'check.video-codec': ['allowHevc', 'preferredVideoEncoding'],
  'check.video-target-encoding': ['preferredVideoEncoding'],
  'check.video-h264-level': ['maxH264Level'],
  'check.video-resolution': ['maxHeight'],
  'check.video-dolby-vision': ['dolbyVision5', 'dolbyVision7'],
  'check.audio-compatible-track': ['compatibilityAudio'],
  'check.subtitle-image': ['dropImageSubtitlesOnMp4'],
  'check.track-default-audio': ['avoidCommentaryAsDefault', 'fallbackAudioLanguages'],
  'check.track-default-subtitle': [
    'preferForcedSubtitles',
    'defaultSubtitleWhenForeignAudio',
    'preferredSubtitleLanguage'
  ],
  'check.track-order': ['preferredSubtitleLanguage'],
  'check.track-language-missing': ['assumeUndefinedIs'],
  'check.naming-mismatch': ['movieTemplate', 'episodeTemplate'],
  'repair.transcode-video': ['preferredVideoEncoding', 'transcodeVideoCodec', 'videoQuality', 'hardwareEncoder'],
  'repair.add-compatibility-audio': ['aacBitratePerChannel'],
  'repair.replace-incompatible-audio': ['aacBitratePerChannel']
}

/** The module ids that read a key — what a shared dial's "also used by" note lists. */
export function rulesUsing(key: keyof AppSettings): readonly string[] {
  return Object.entries(RULE_DIALS)
    .filter(([, keys]) => keys.includes(key))
    .map(([module]) => module)
}
