/**
 * Shared domain types for Video File Fixer.
 *
 * These are used by the main process (analysis + job execution), the preload
 * bridge and the renderer. Keep this file dependency-free so the pure analysis
 * code in `src/shared/plex` stays unit-testable outside Electron: the one
 * import below is a type and nothing else, erased at compile time, so no
 * module stands behind this one at run time.
 *
 * It is worth being exact about which half of that sentence is doing the
 * work, because the obvious shorter version is false. The module imported
 * from is not itself nothing but types — `metadata/providers/types.ts` also
 * carries a `baseUrl` helper and re-exports the HTTP module — so what keeps
 * this file free of dependencies is the `import type`, not the name of the
 * file it points at. Everything else here must arrive the same way, and
 * nothing here may import a value.
 *
 * This is also why nothing in this file reaches into `src/shared/plex`. Types
 * that a module in there needs are declared here, beside the interface whose
 * fields hold them, so the arrows all run one way; two type-only arrows
 * between the same pair of files compile cleanly today and become a run-time
 * cycle the first time somebody adds a value import to either end.
 */

import type { MetadataMatch } from './metadata/providers/types.js'

/* ------------------------------------------------------------------ *
 * Probe results (normalised ffprobe output)
 * ------------------------------------------------------------------ */

/**
 * The shape of picture to put in a file.
 *
 * Only two, because only two exist: TMDB serves posters at 2:3 (0.667) and
 * backdrops at 16:9 (1.778) and nothing square. A third "square" option had no
 * source left once Apple's catalogue stopped answering, and 0.667 is nearer to
 * 1.0 than 1.778 is, so it would simply have picked the poster every time.
 */
export type ArtworkShape = 'poster' | 'wide'

export type TrackKind = 'video' | 'audio' | 'subtitle' | 'attachment' | 'data'

export interface StreamDisposition {
  default: boolean
  forced: boolean
  hearingImpaired: boolean
  visualImpaired: boolean
  commentary: boolean
  /** ffprobe `dub` flag — often used for alternate-language dubs. */
  dub: boolean
  original: boolean
  /** Embedded artwork (a poster muxed in as a still-image video stream). */
  attachedPic: boolean
}

export interface BaseStream {
  /** ffprobe stream index, i.e. the `0:<index>` specifier. */
  index: number
  kind: TrackKind
  codec: string
  codecLongName?: string
  /** Normalised ISO 639-2/B three-letter tag, or `und` when missing. */
  language: string
  /** Raw language tag exactly as stored in the file (may be absent). */
  rawLanguage?: string
  title?: string
  disposition: StreamDisposition
  bitRate?: number
  /** Per-stream tags we keep for display / round-tripping. */
  tags: Record<string, string>
}

export interface VideoStream extends BaseStream {
  kind: 'video'
  width: number
  height: number
  /** e.g. "High", "Main 10", "High 10" */
  profile?: string
  /** ffprobe `level`, raw integer form: 41 means Level 4.1 */
  level?: number
  pixFmt?: string
  /** Bits per colour component, derived from pixFmt when absent. */
  bitDepth?: number
  chromaSubsampling?: '4:2:0' | '4:2:2' | '4:4:4' | 'unknown'
  frameRate?: number
  /** MP4 codec tag, e.g. `hvc1` / `hev1` / `avc1`. Critical for Apple clients. */
  codecTag?: string
  fieldOrder?: string
  isInterlaced: boolean
  colorPrimaries?: string
  colorTransfer?: string
  colorSpace?: string
  /** True when HDR10 / HLG static metadata is present. */
  isHdr: boolean
  /** Dolby Vision profile when a DV configuration record is present. */
  dolbyVisionProfile?: number
  dolbyVisionBlSignalCompatibilityId?: number
  /**
   * Reference frames the stream uses: `max_num_ref_frames` from its SPS when
   * that could be read, otherwise ffprobe's own figure.
   */
  refFrames?: number
  /**
   * H.264 only: the level in the MP4/Matroska `avcC` header, a separate copy
   * of the one in the SPS. Tools such as Subler show this one; decoders and
   * Plex read the SPS, which is `level`.
   */
  headerLevel?: number
  /** Non-square pixels (anamorphic). */
  sampleAspectRatio?: string
  isAnamorphic: boolean
}

export interface AudioStream extends BaseStream {
  kind: 'audio'
  channels: number
  channelLayout?: string
  sampleRate?: number
  /** e.g. "LC", "HE-AAC", "DTS-HD MA" */
  profile?: string
}

/**
 * What a subtitle track is for, once something has worked it out.
 *
 * Declared here rather than beside the classifier because it is the type of a
 * field on `SubtitleStream` below, and every surface that reads that field
 * already imports from this file. The classifier itself — the thresholds, the
 * order of the tests and the rule that a count may never claim more than a
 * count can know — is `plex/subtitle-kind.ts`. `duplicate` and `sdh` are
 * reachable only from cue text; nothing arrived at from counts alone can be
 * either.
 */
export type SubtitleTrackKind = 'junk' | 'duplicate' | 'forced' | 'sdh' | 'full'

/**
 * How that answer was arrived at, which is not the same question as what the
 * answer is. A count-only classification and a text-confirmed one are
 * different claims, and the rule that drops tracks has to be able to tell
 * them apart before it drops anything: a count alone may never cost somebody
 * a track.
 */
export type SubtitleKindConfidence = 'counted' | 'read'

export interface SubtitleStream extends BaseStream {
  kind: 'subtitle'
  /** Image-based subtitles (PGS/VobSub) cannot be direct-played. */
  isImageBased: boolean
  /**
   * How many cues the track holds, from ffprobe's frame count. Optional
   * because Matroska files written without statistics tags do not report it,
   * and "the container did not say" is not the same as "there are no cues".
   */
  cueCount?: number
  /**
   * What the track is for, once something has worked it out. Optional because
   * "not classified" is a real state and not a gap to be filled: an image
   * track seen only by the cheap pass, a Matroska file that reported no cue
   * count, a container the probe could not read, or a track whose size says
   * only that it is large — which is true of a full track and an SDH track
   * alike. The field is named `identity` rather than `kind` because `kind` is
   * already this union's discriminant and says `'subtitle'`.
   */
  identity?: SubtitleTrackKind
  /**
   * Whether the words were read anywhere in reaching that classification, or
   * whether cue counts alone settled it. The two are different claims, and a
   * rule that drops a track has to be able to tell them apart: a count alone
   * may never cost somebody a track. Always present when `identity` is, and
   * absent when it is not.
   *
   * Read the boundary carefully, because it is not quite where the names
   * suggest. `read` does **not** promise that this track's own cues were
   * read. A track can be classified `forced` on its container's frame count
   * and still be marked `read`, because the yardstick it came in under was
   * raised by cues parsed out of a *sibling* track — the answer leaned on
   * words, just not on this track's. For the one thing this field exists to
   * guarantee that is exactly right, since `duplicate` and `sdh` are only
   * ever reachable by reading the track itself. A rule asking "may I drop
   * this?" is answered correctly. A rule asking "did we look at this track?"
   * is not, and must not use this field to ask it.
   */
  identityConfidence?: SubtitleKindConfidence
}

export interface OtherStream extends BaseStream {
  kind: 'attachment' | 'data'
}

export type MediaStream = VideoStream | AudioStream | SubtitleStream | OtherStream

export type ContainerFormat = 'matroska' | 'mp4' | 'other'

export interface MediaFile {
  path: string
  fileName: string
  /** Lowercased extension without the dot. */
  extension: string
  sizeBytes: number
  /** File modification time when probed; a stored scan is stale once it differs. */
  modifiedMs?: number
  container: ContainerFormat
  /** Raw ffprobe `format_name`, e.g. "matroska,webm" or "mov,mp4,m4a,3gp,3g2,mj2". */
  formatName: string
  durationSeconds?: number
  bitRate?: number
  /** True when the MP4 `moov` atom precedes `mdat` (required for streaming). */
  faststart?: boolean
  streams: MediaStream[]
  tags: Record<string, string>
}

/* ------------------------------------------------------------------ *
 * Findings
 * ------------------------------------------------------------------ */

/**
 * How badly a finding hurts streaming to a remote Plex client.
 *
 * - `blocker`  : forces a full video transcode, or outright fails, on most clients
 * - `warning`  : direct play fails on a meaningful subset of clients
 * - `info`     : metadata / cosmetic; no transcode impact
 */
export type Severity = 'blocker' | 'warning' | 'info'

/**
 * What it would take to resolve the finding.
 *
 * - `lossless`  : container/metadata only — stream copy, seconds to run
 * - `transcode` : requires re-encoding a video or audio stream
 * - `manual`    : needs a human decision or external tooling
 * - `none`      : nothing to do (informational)
 */
export type RemedyClass = 'lossless' | 'transcode' | 'manual' | 'none'

export type FindingCode =
  | 'drm-protected'
  // container
  | 'container-not-mp4'
  | 'mp4-not-faststart'
  | 'container-unsupported'
  | 'container-blocked-by-stream'
  // video
  | 'video-codec-unsupported'
  | 'video-codec-limited'
  | 'video-encoding-off-target'
  | 'video-high10-profile'
  | 'video-level-too-high'
  | 'video-chroma-unsupported'
  | 'video-interlaced'
  | 'video-hevc-wrong-tag'
  | 'video-dolby-vision-profile'
  | 'video-resolution-high'
  | 'video-anamorphic'
  | 'video-refframes-high'
  | 'video-missing'
  | 'video-multiple'
  // audio
  | 'audio-codec-unsupported'
  | 'audio-codec-limited'
  | 'audio-channels-high'
  | 'audio-no-compatible-track'
  | 'audio-missing'
  /** MP4 has nowhere to put this track, so it is re-encoded rather than kept. */
  | 'audio-unsupported-in-mp4'
  // subtitles
  | 'subtitle-image-based'
  | 'subtitle-image-default'
  | 'subtitle-styled-ass'
  | 'subtitle-unsupported-in-mp4'
  // tracks / language metadata
  | 'language-missing'
  | 'language-nonstandard'
  | 'default-audio-missing'
  | 'default-audio-multiple'
  | 'default-audio-language-mismatch'
  | 'default-subtitle-multiple'
  | 'default-subtitle-unwanted'
  | 'default-subtitle-language-mismatch'
  | 'forced-subtitle-not-flagged'
  /** The subtitle tracks carry no name saying what each one is for. */
  | 'subtitle-tracks-unnamed'
  | 'preferred-audio-language-absent'
  | 'video-language-missing'
  | 'audio-order-first-wrong'
  | 'subtitle-order-first-wrong'
  // the file's own name
  | 'naming-mismatch'
  /** The pattern is fillable in principle; the file just does not say what it is. */
  | 'naming-needs-lookup'
  // what the file says about itself
  | 'metadata-missing'
  /**
   * Anything a rule the user wrote reported.
   *
   * One code for all of them rather than a code each: a code is how the rest
   * of the app recognises a finding it has built-in knowledge about, and there
   * is none to have about a rule written this morning.
   */
  | 'custom'

export interface Finding {
  code: FindingCode
  severity: Severity
  remedy: RemedyClass
  /** Short human-readable headline. */
  title: string
  /** Why this matters for remote streaming. */
  detail: string
  /** Stream indexes this finding refers to, when applicable. */
  streamIndexes?: number[]
}

/* ------------------------------------------------------------------ *
 * Repair plan
 * ------------------------------------------------------------------ */

export type PlanStrategy =
  /** Nothing to do. */
  | 'none'
  /** Container/metadata rewrite with `-c copy`. */
  | 'remux'
  /** Stream copy for video, re-encode of one or more audio tracks. */
  | 'transcode-audio'
  /** Re-encode video (and whatever else is needed). */
  | 'transcode-video'

export interface TrackPlanChange {
  streamIndex: number
  kind: TrackKind
  /** Language to write, when it differs from what is in the file. */
  setLanguage?: string
  /**
   * Track name to write.
   *
   * Set by hand on the metadata screen, and — since the rule that names
   * subtitle tracks arrived — by one rule as well, which is the first thing
   * in this app with an opinion about what a track should be called.
   *
   * That rule ships switched off, and the reason is this field rather than
   * any doubt about the rule. Unlike a language or a flag, a name is not a
   * fixed-width field: there is no room in the header to grow one, so
   * writing a name means writing the whole file again. Switched on against a
   * library whose files carry no track names — which is most libraries — it
   * would ask to rewrite every one of them at once.
   *
   * An empty string is a real instruction and not an absent one: it clears a
   * name somebody wants gone. Everything that reads this field tests for it
   * being present rather than for it being truthy.
   */
  setTitle?: string
  setDefault?: boolean
  setForced?: boolean
  /**
   * The hearing-impaired flag to write.
   *
   * A track an SDH classification has identified should say so in the one
   * place a client reads rather than only in its name: Plex offers and
   * avoids these tracks on the flag, and a viewer who does not want captions
   * for the doorbell should not have to read track names to escape them.
   *
   * It is **not** a field that can be edited where it lies, whatever the
   * word "flag" suggests. Matroska omits `FlagHearingImpaired` entirely when
   * it is false, so setting it grows the header, and MP4 gains a box — the
   * same shape as `setForced`, and refused for the same reason in
   * `plex/inplace.ts`. A plan carrying this takes the full remux. Anything
   * that comes to believe otherwise writes a file that reports success with
   * the flag never written, which is why the belief is worth contradicting
   * here rather than only in the module that acts on it.
   */
  setHearingImpaired?: boolean
  /** Stream is dropped from the output entirely. */
  drop?: boolean
  /**
   * Rewrite this subtitle track in another format on the way through.
   *
   * The one lossy thing a stream copy does, and deliberately narrow: `srt` for
   * a styled track whose fonts and positioning no client can reproduce, and
   * `mov_text` for a text track MP4 would otherwise have nowhere to put. The
   * words survive; the styling does not. The point of it is that the track
   * stays in the file rather than becoming a second file beside it.
   */
  convertSubtitleTo?: 'srt' | 'mov_text'
  /**
   * Retime this subtitle track against the audio while the file is open.
   *
   * Only ever set for a text subtitle, and only when the measurement found a
   * constant offset or a drift worth correcting. The shift and stretch
   * themselves are not here: they are measured during the run, because the
   * speech has to be found first and that takes longer than planning does.
   */
  resync?: boolean
  /** Reason shown in the UI next to the change. */
  reason: string
}

/**
 * The track that should come first in the output, within its own kind.
 *
 * A flag saying which audio track is the default is a statement, and a client
 * is free not to read it. Many do not: they play whichever audio track is
 * first in the file and nothing else. The order is the one thing every player
 * agrees on, so a file whose first track is the right one plays correctly
 * everywhere — including on the clients that would have ignored the flag.
 *
 * These are *source* stream indexes, not output ordinals: the track named
 * here is moved to the front of its own kind and everything else keeps the
 * order it had. Nothing is dropped, nothing is re-encoded, and the flags are
 * written as well — the order is a second statement of the same thing, for
 * the clients that cannot hear the first.
 */
export interface FirstTracks {
  /** The audio track to write first, when it is not first already. */
  audioStreamIndex?: number
  /** The subtitle track to write first, when it is not first already. */
  subtitleStreamIndex?: number
}

export interface PlanAction {
  /** Short label, e.g. "Remux to MP4" or "Re-encode audio track 2 to AAC 5.1". */
  label: string
  detail: string
}

/**
 * Add a universally-compatible AAC track alongside the existing audio.
 *
 * The originals are kept, so nothing is lost; the new track exists purely so
 * that clients without a TrueHD/DTS-HD/FLAC decoder have something to direct
 * play.
 */
export interface CompatibilityAudioSpec {
  /** Stream to derive the new track from. */
  sourceStreamIndex: number
  channels: number
  language: string
  bitrateKbps: number
}

/**
 * One audio track to re-encode in place of itself.
 *
 * Distinct from `CompatibilityAudioSpec`, which *adds* a track: this one
 * replaces, so it carries no language — the track keeps whatever it had, being
 * the same track. Only the named tracks are encoded; everything else in the
 * file, the video above all, is still copied.
 */
/**
 * Converting a Dolby Vision profile 7 stream to profile 8.1.
 *
 * Profile 7 is what a UHD Blu-ray carries: a base layer, an enhancement layer
 * and an RPU. Profile 8.1 is the single-layer form whose base layer *is*
 * HDR10, so a client that cannot decode Dolby Vision gets a correct picture
 * instead of nothing. The conversion discards the enhancement layer, which is
 * a real loss on a full-enhancement-layer disc and no loss at all on a
 * minimum-enhancement-layer one — and the base layer, the picture itself, is
 * copied through untouched either way.
 */
export interface DolbyVision7Spec {
  /** The video track to convert, by its index in the source file. */
  sourceStreamIndex: number
  /**
   * Frames per second, carried from the probe.
   *
   * The converted stream comes back as raw HEVC, which holds no timing of its
   * own. Muxing it without saying the rate makes ffmpeg assume 25, and a
   * 23.976 film then runs fast and drifts out of step with its own audio.
   */
  frameRate?: number
}

export interface AudioReplacementSpec {
  /** The track to encode, by its index in the source file. */
  sourceStreamIndex: number
  channels: number
  bitrateKbps: number
}

/** Everything the command builder needs for a video re-encode. */
export interface VideoTranscodeSpec {
  sourceStreamIndex: number
  codec: 'h264' | 'hevc'
  /** Apply a deinterlacing filter before encoding. */
  deinterlace: boolean
  /** Downscale to this height when set. */
  scaleHeight?: number
  /** Force 8-bit 4:2:0 output (needed for High 10 and 4:2:2/4:4:4 sources). */
  forceYuv420p: boolean
  /**
   * Apply the Dolby Vision RPU and write plain BT.2020 PQ HDR10.
   *
   * Only ever set for profile 5, and only when the active ffmpeg has a working
   * libplacebo. The Dolby Vision layer is deliberately gone from the output:
   * the alternative is a file whose colours are wrong on everything that
   * cannot decode DV.
   */
  dolbyVisionToHdr10?: boolean
  /** Constant-quality target. */
  quality: number
}

export interface RepairPlan {
  strategy: PlanStrategy
  /** Target container extension for the output, e.g. "mp4" or "mkv". */
  targetContainer: 'mp4' | 'mkv'
  actions: PlanAction[]
  trackChanges: TrackPlanChange[]
  /**
   * Subtitle streams to measure against the audio and retime, in the same pass.
   *
   * Measuring is the expensive half — silence detection reads the whole audio
   * track — so this is only ever populated when the setting asking for it is
   * on, or when a rule asked for these tracks by name.
   */
  resyncSubtitles: number[]
  /**
   * Subtitle streams whose cues are wanted in words, so that what each track
   * is for can be worked out from them.
   *
   * It costs nothing on its own. The tracks named here are read out by the
   * same pass `resyncSubtitles` already makes, which writes every track it
   * was asked for to SRT in one read of the film; asking for a track that
   * pass is reading anyway adds no work at all. Where that pass would not
   * otherwise run, this is what makes it run, and then it costs that one
   * read.
   *
   * It asks for nothing beyond that, and never for the film to be rewritten.
   * A plan carrying only this is still a header edit if that is all the rest
   * of it needs, because reading the words is worth a pass over a film
   * something is already reading and is not worth copying one that nothing
   * is. The price of that choice is a repair which took the cheap path and
   * left its subtitle tracks undecided, to be settled the next time the film
   * is actually written.
   */
  readSubtitleText: number[]
  /**
   * Tracks to move to the front of their own kind in the output.
   *
   * Only ever set when the move actually changes the order, so its presence
   * means the file has to be rewritten: stream order is the one thing a
   * header edit cannot change.
   */
  firstTracks?: FirstTracks
  /** Set when a companion AAC track should be added. */
  addCompatibilityAudio?: CompatibilityAudioSpec
  /**
   * Audio tracks to re-encode in place of themselves.
   *
   * Empty or absent on almost every plan. When it is set, the video is still
   * copied: this is the cheap kind of encode, and the list says exactly which
   * tracks pay for it.
   */
  replaceAudio?: AudioReplacementSpec[]
  /** Set when the video stream must be re-encoded. */
  videoTranscode?: VideoTranscodeSpec
  /**
   * Set when a Dolby Vision profile 7 stream should be converted to 8.1.
   *
   * Not a transcode, which is why it is not one of the fields above: the
   * picture is copied untouched and only the Dolby Vision metadata changes.
   * The work happens before ffmpeg is asked to write anything — the video
   * stream goes through `dovi_tool` and comes back as a file the mux reads in
   * place of the original track.
   */
  dolbyVision7To81?: DolbyVision7Spec
  /** Write the MP4 index to the front of the file. */
  faststart: boolean
  /** Retag the video stream (e.g. HEVC as `hvc1` for Apple clients). */
  videoCodecTag?: string
  /**
   * Relabel the H.264 level (e.g. 41) without re-encoding, when the stream's
   * label is too high but its demands fit. Only set when the video is copied.
   */
  videoLevel?: number
  /**
   * File-level tags to write, by the names ffmpeg knows.
   *
   * Only ever set by hand, like `setTitle`, and only from a closed list of
   * keys — nothing reaches ffmpeg's argument list that was not on it.
   */
  metadataTags?: Record<string, string>
  /**
   * The name this file should be given, when that differs from the one it has.
   *
   * A rename is the one repair that touches no byte of the file, which is why
   * it needs saying separately: a plan whose strategy is `none` still has
   * something to do when this is set, and without it a wrongly named file
   * reads as "nothing to do" and is never offered.
   */
  rename?: {
    /** The basename it has now. */
    from: string
    /** The basename the Output pattern asks for, extension included. */
    to: string
  }
  /**
   * Find out what this file is before anything else happens to it.
   *
   * Set when the naming pattern has tokens the file has nothing to fill them
   * with — a title, a year — which is the one gap a search can close. It is
   * acted on before the job is queued, not inside it, so that what the lookup
   * writes is in `metadataTags` by the time the name is worked out: one pass
   * that identifies the file, tags it and renames it, rather than a repair
   * that renames nothing followed by a trip through Identify and a second
   * repair that does. See `auto-metadata`.
   */
  lookup?: true
  /**
   * The rules of the user's own that asked for the whole file to be written
   * again, by name.
   *
   * A rule saying `fix remux` asks for the most expensive thing this app
   * does and used to record it nowhere: `customRequests` turned it into
   * `strategy: 'remux'` and a phrase in the plan's prose, and prose is not
   * something a predicate can read. So every predicate that asks "is there
   * anything in this plan that needs the film copied?" answered no, and a
   * rule-requested rewrite finished as a tag write or an index move with the
   * rewrite never run.
   *
   * It is a field now, so the whitelist in `mp4-tags.ts` has something to
   * refuse. The names are the rules' own, so the plan can still say who
   * asked.
   */
  userRewrites?: string[]
  /** Findings this plan does not address. */
  unresolved: Finding[]
  /** True when a safe (lossless) plan cannot fix every blocker. */
  requiresTranscode: boolean
  /**
   * Why a re-encode is wanted. `'unplayable'` (cannot direct play; the repair
   * mode does not get a say) beats `'requested'` (a user script rule asked; not
   * dropped for want of a GPU, but the repair mode still applies) beats
   * `'preference'` (plays fine, merely off-target; needs a hardware encoder).
   * Undefined means "do not drop" — never read absence as permission to skip.
   */
  transcodeReason?: 'unplayable' | 'requested' | 'preference'
  /** Rough note about cost, e.g. "stream copy" / "GPU video re-encode". */
  costNote: string
  /**
   * What somebody asked for by hand, when this plan is an instruction rather
   * than an opinion about the file.
   *
   * Set whether or not the file turns out to need any of it, and that is the
   * point: a plan built from an instruction can come out empty because the
   * file already says what was asked, which is a completely different event
   * from a file having nothing wrong with it. The row the edit was typed
   * against is as old as the last scan, and the job re-reads the file — so
   * "I set it and nothing happened" is usually "it already said so", and
   * without this the queue reported that as "Already Plex-ready".
   */
  askedFor?: string[]
}

export type FileVerdict =
  /** Direct plays on essentially every Plex client. */
  | 'ok'
  /** Works, but some clients will transcode or mis-handle something. */
  | 'warn'
  /** Will force a transcode or fail for most remote clients. */
  | 'fail'
  /** ffprobe could not read the file. */
  | 'error'

export interface AnalysisResult {
  file: MediaFile
  verdict: FileVerdict
  findings: Finding[]
  plan: RepairPlan
  /** The language chosen as the file's primary/original language. */
  primaryLanguage: string
  /** How `primaryLanguage` was determined, for display. */
  primaryLanguageSource:
    | 'set-by-hand'
    | 'video-stream-tag'
    | 'preferred-setting'
    | 'majority-audio'
    | 'first-audio'
    | 'fallback'
  /** When the file was probed (ms since epoch); set by the scanner, not by analysis. */
  scannedAt?: number
  /** The folder this file was found under, for mirroring into an output directory. */
  scanRoot?: string
}

export interface ScanError {
  path: string
  message: string
}

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

/** What a repair is allowed to do: per file, per folder, or globally. */
export type RepairMode =
  /** Analyse only; never write. */
  | 'report'
  /** Analyse and apply lossless fixes; flag anything needing a transcode. */
  | 'safe-remux'
  /** Apply lossless fixes and re-encode whatever a safe remux cannot fix. */
  | 'force-transcode'

export type OutputPlacement =
  /** Write `name.plexfixed.ext` beside the original. */
  | 'sibling'
  /** Replace the original (original moved aside first when backups are on). */
  | 'in-place'
  /** Write into a user-chosen output directory, mirroring the input tree. */
  | 'output-dir'

/**
 * Where one run's repaired files go, when that is not what Settings says.
 *
 * Settings holds the standing answer; this is the answer for the repair about
 * to be queued and nothing else. A re-encode is the slow, lossy, hard-to-undo
 * repair, and "write it somewhere else this once" — a scratch disk with room,
 * a folder to check the result in before it goes near the library — is a
 * decision made at the moment of starting it, not months earlier in Settings.
 */
export interface OutputOverride {
  placement: OutputPlacement
  /** Required by `output-dir`, and ignored by the other two. */
  directory?: string
}

export interface AppSettings {
  /** Mode for files with no override of their own, and no overridden folder above them. */
  defaultMode: RepairMode

  /** Preferred language for the default audio track (ISO 639-2/B). */
  preferredAudioLanguage: string
  /** Preferred language for subtitles. */
  preferredSubtitleLanguage: string
  /** Fallback audio languages, in priority order, when the preferred one is absent. */
  fallbackAudioLanguages: string[]
  /** Write this language onto any track tagged `und`. */
  assumeUndefinedIs: string
  /** Mark a forced subtitle in the preferred language as default. */
  preferForcedSubtitles: boolean
  /** Set a full subtitle track as default when no audio matches the preferred language. */
  defaultSubtitleWhenForeignAudio: boolean
  /** Never set commentary / SDH tracks as default. */
  avoidCommentaryAsDefault: boolean

  /** Target container for remuxes. */
  targetContainer: 'mp4' | 'mkv'
  /** Convert MKV to MP4 where the streams allow it. */
  remuxMkvToMp4: boolean
  /** Drop image-based (PGS/VobSub) subtitles when remuxing to MP4. */
  dropImageSubtitlesOnMp4: boolean
  /**
   * What to do with a file whose every audio track needs converting.
   *
   * `add` keeps the originals and puts one AAC track beside them, which is the
   * right answer for a disc rip: the lossless track is the reason the file is
   * forty gigabytes, and throwing it away to fix a compatibility problem is a
   * poor trade. `replace` re-encodes the offending tracks in place of
   * themselves, for somebody who wants one audio track and wants it to play.
   * `off` leaves the file alone and says so — the findings stay on the report
   * as unresolved, because they are.
   */
  compatibilityAudio: 'add' | 'replace' | 'off'
  /** Do not warn about HEVC (modern client fleet only). It warns; it never forces a re-encode. */
  allowHevc: boolean
  /**
   * What the final encoding should be: a deliberate preference, not a verdict.
   *
   * A file in some other encoding still plays, so this never makes it fail; it
   * is only acted on (a re-encode is started) when the machine has a hardware
   * encoder to do it well. `as-is` has no preference.
   */
  preferredVideoEncoding: 'as-is' | 'h264' | 'hevc'
  /** Highest H.264 level to accept without flagging, e.g. 41 for Level 4.1. */
  maxH264Level: number
  /** Flag resolutions above this height. */
  maxHeight: number

  /** Where repaired files are written. */
  outputPlacement: OutputPlacement
  outputDirectory: string
  /**
   * A folder to write a repair into before it is moved to its destination.
   *
   * Empty — the default — writes straight to the destination, which is the
   * only arrangement where the final step is a rename and nothing is copied
   * twice. Set it to somewhere on a fast local disk when the library is on a
   * network share: ffmpeg's output then lands locally at local speed, and the
   * share sees one sequential copy at the end instead of a whole mux.
   *
   * It is a path on the machine that runs the work, so it is ignored in
   * remote mode — there the work already runs where the files are, and a
   * scratch folder would only add a copy.
   */
  scratchDirectory: string
  /**
   * Copy more than one finished repair back at once.
   *
   * Off, and the copies out of the scratch folder go strictly one at a time:
   * two writes to one disk make it seek between two streams, and two
   * transfers over one share split the upstream in half. On a link where a
   * single stream cannot fill the pipe — a fast share with a round trip worth
   * speaking of — that is leaving half the link idle, and a second copy uses
   * it. Which one a library is gets measured rather than guessed; see
   * `@shared/plex/copy-back`.
   */
  copyBackParallel: boolean
  /**
   * How many to copy back at once when that is on.
   *
   * Capped by `concurrency`: a copy belongs to a repair, so there can never
   * be more copies in flight than there are repairs being worked on.
   */
  copyBackAtOnce: number
  /** Keep the original file alongside/aside when writing in place. */
  keepBackups: boolean
  /** Days a backup is kept before it is removed automatically; 0 keeps it until removed by hand. */
  backupRetentionDays: number
  /** Suffix used for sibling output. */
  outputSuffix: string
  /**
   * Patterns for naming repaired files, in `{field}` tokens.
   *
   * Two of them, because the two kinds of file are named differently and
   * always have been: a film is its title and its year, an episode is its
   * series, its numbers and then its own name. One pattern covering both
   * would decline to use itself on half a library.
   *
   * Empty, the default, means a repaired file keeps the name its source had.
   * See src/shared/plex/naming.ts for what a token may be and for what
   * happens when one of them has nothing behind it.
   */
  /**
   * Which extension an MP4 is written with.
   *
   * `.m4v` is an MP4 — Apple's name for one with video in it, and what an
   * iTunes library is full of. `keep` leaves a file that is already one of
   * the two alone, which is the only answer that never renames anything.
   */
  mp4Extension: 'keep' | 'mp4' | 'm4v'
  /**
   * The naming patterns, used by every repair and by the intake alike.
   *
   * There was a second pair for arrivals until 0.7.6, which meant a file
   * could be named one way coming out of a watch folder and another way when
   * the same rule was run against it in the library. One pattern is one
   * answer: what the Output section says is what every file is called.
   */
  movieTemplate: string
  episodeTemplate: string

  /** Hardware encoder preference for forced transcodes. */
  hardwareEncoder: 'auto' | 'nvenc' | 'videotoolbox' | 'qsv' | 'amf' | 'none'
  /** Constant-quality target for video re-encodes (lower = better). */
  videoQuality: number
  /** Codec to use when re-encoding video. */
  transcodeVideoCodec: 'h264' | 'hevc'
  /** Bitrate per channel for AAC re-encodes, in kbps. */
  aacBitratePerChannel: number
  /** How many files to process at once. */
  concurrency: number

  /** Override for the bundled ffmpeg binaries. */
  ffmpegPath: string
  ffprobePath: string

  /**
   * Run ffprobe and ffmpeg on the machine that holds the files, over SSH.
   *
   * A remux copies every byte; across a mounted share that is two network
   * trips per byte. Running it where the disk is makes it one local copy.
   */
  remoteEnabled: boolean
  /** `user@host`, or a Host alias from the user's ssh config. */
  remoteHost: string
  /** 0 means whatever ssh would use by itself. */
  remotePort: number
  /**
   * Private key to authenticate with; blank uses whatever ssh would (your
   * agent, then the default identities).
   */
  remoteKeyPath: string
  /** Remote binaries; blank means look on the remote PATH. */
  remoteFfmpegPath: string
  remoteFfprobePath: string
  /**
   * Where the remote browser opens.
   *
   * Blank means the account's home directory. A library is rarely there — it
   * is usually several levels down a mount point — so walking to it from home
   * every time is most of the browsing.
   */
  remoteDefaultPath: string

  /**
   * What to do with Dolby Vision profile 5, which has no HDR10 base layer.
   *
   * `keep` leaves it alone and reports it, which is what every earlier version
   * did. `hdr10` re-encodes it to plain HDR10 through libplacebo: the picture
   * is rebuilt, the Dolby Vision layer is dropped on purpose, and the colours
   * come out right on every client instead of only on DV-capable ones.
   */
  dolbyVision5: 'keep' | 'hdr10'
  /**
   * What to do with Dolby Vision profile 7, the dual-layer form.
   *
   * `profile8` converts to 8.1: the enhancement layer is discarded and the RPU
   * rewritten, which is a stream rewrite rather than a re-encode — the picture
   * is not touched and the result is the same HEVC base layer with metadata
   * every client understands. It needs `dovi_tool`, which ffmpeg cannot
   * replace. `keep` reports the file and leaves it alone.
   */
  dolbyVision7: 'keep' | 'profile8'

  /**
   * A key of your own for themoviedb.org, used to look a film up.
   *
   * Yours rather than one shipped with the app: TMDB gives one away for the
   * asking and asks that it not be passed around, which rules out putting one
   * in a binary anybody can open. Empty until you paste one in, and the lookup
   * simply says so until then.
   */
  /**
   * The languages to put at the top of every language picker.
   *
   * Ordering, and nothing else. Nothing is defaulted, tagged or searched for
   * because of what is on this list — which audio track is default is
   * `preferredAudioLanguage` and what subtitles are searched for is
   * `subtitleSearchLanguages`, and both remain the settings that decide it.
   * This is the list of languages somebody actually uses, so that choosing
   * one is not a scroll through seventy.
   */
  preferredLanguages: string[]

  tmdbCredential: string

  /**
   * A key of your own for TheTVDB, used to look a series up.
   *
   * Yours for the same reason TMDB's is: TheTVDB licenses by the revenue of
   * whoever is using the key, so the only honest key is the one registered by
   * the person running this. Empty until you paste one in, and TheTVDB is
   * simply never asked until then.
   *
   * It is traded for a bearer token rather than sent with each request, which
   * is why nothing on disk is a token: see `metadata/service.ts`.
   */
  tvdbApiKey: string
  /**
   * The subscriber PIN that goes with a user-supported TheTVDB key.
   *
   * Only a user-supported key has one, and a blank PIN is not the same as an
   * empty one — TheTVDB's own instruction is to leave the field out of the
   * sign-in entirely when there is none, which is what the provider does.
   */
  tvdbPin: string

  /**
   * Whether a processed file is given artwork at all.
   *
   * On by default, because a file with no picture is a grey tile in Plex and
   * the rest of the folder usually has one. When it is off the feature does
   * nothing: no folder is scanned for a neighbour to copy from, and nothing is
   * fetched from any service. A file that already carries artwork is not
   * touched either way.
   */
  artwork: boolean

  /**
   * Which shape of picture to fetch: a poster (2:3) or a wide backdrop
   * (16:9).
   *
   * Applies to fetching only. Artwork copied from a neighbouring file keeps
   * whatever shape that neighbour has — matching what is already there is the
   * point of copying, and where that copy sits in the ladder is
   * `artworkOrder`'s to say, not this setting's. Poster by default because
   * it is the shape Plex's tile is cut for; a 16:9 image letterboxes badly in
   * it. There is no square: TMDB serves none, and the only catalogue that did
   * has been shut down.
   */
  artworkShape: ArtworkShape

  /**
   * Where artwork comes from, by source id.
   *
   * Position means when it is asked and membership means whether it is asked
   * at all: the first entry is tried first, and a source not in the list is
   * never tried.
   */
  artworkOrder: string[]

  /**
   * Which metadata services name a file, by provider id.
   *
   * Position means when it is asked and membership means whether it is asked
   * at all: the first entry is asked first, and a service not in the list is
   * never asked. (Before this was an order, the list was only a set and the
   * registry decided the order whatever this said.)
   */
  namingOrder: string[]

  /* ---------------------------------------------------------------- *
   * Services of your own
   *
   * Radarr, Sonarr and Bazarr live wherever the person running them put them,
   * so unlike every other address this app uses, these are not known at build
   * time. Each is a field here, which is what makes it reachable at all: the
   * network layer allows an address because *Settings* names it, read from
   * the saved settings rather than handed over beside the request it would be
   * vouching for.
   * ---------------------------------------------------------------- */

  /** e.g. `http://nas:7878`. Empty means not configured. */
  radarrUrl: string
  radarrApiKey: string
  /** e.g. `http://nas:8989`. */
  sonarrUrl: string
  sonarrApiKey: string
  /** e.g. `http://nas:6767`. */
  bazarrUrl: string
  bazarrApiKey: string

  /* ---------------------------------------------------------------- *
   * Subtitles
   * ---------------------------------------------------------------- */

  /**
   * Which service to look for subtitles on, by provider id.
   *
   * One of them at the moment; an id rather than a boolean so that the second
   * one does not need a settings migration.
   */
  subtitleProvider: string
  /**
   * An OpenSubtitles API key of your own, for the same reason TMDB needs one:
   * they give one away for the asking and ask that it not be passed around,
   * which rules out shipping one inside a binary anybody can open.
   */
  openSubtitlesKey: string
  /**
   * The account a download is counted against.
   *
   * Searching needs only the key. Downloading spends one of a daily allowance
   * that belongs to an account, so it needs the account.
   *
   * The password is kept in `settings.json` in the clear, like every other
   * credential here. That is worth knowing before typing one in: this app has
   * no keychain integration, and a file in the application support directory
   * is readable by anything running as you. It is an account for downloading
   * subtitles, which is about the lowest-value password there is, and it is
   * still a password — if that is not a trade worth making, leave it empty and
   * the rest of the subtitle features work without it.
   */
  openSubtitlesUsername: string
  openSubtitlesPassword: string
  /**
   * Which languages to look for, over and above the preferred subtitle
   * language. Empty means just that one.
   */
  subtitleSearchLanguages: string[]
  /** Leave a subtitle alone if it is already within this many milliseconds. */
  subtitleSyncToleranceMs: number

  /** Where a transcription is done. */
  transcriptionEngine: 'whisper-local' | 'groq' | 'openai'
  /** The `whisper-cli` binary, for a transcription done on this machine. */
  whisperPath: string
  /** The model file it loads — a `ggml-*.bin`. */
  whisperModelPath: string
  /** Threads for a local run; 0 lets Whisper decide. */
  whisperThreads: number
  /**
   * The speech endpoint, when the transcription is not local.
   *
   * Read by the native side to decide what it may fetch, so an address typed
   * here is an address this app will talk to. Blank uses whatever the chosen
   * service's own default is.
   */
  subtitleTranscriptionEndpoint: string
  subtitleTranscriptionCredential: string
  subtitleTranscriptionModel: string
  /** How much audio goes in one upload, in minutes. */
  transcriptionChunkMinutes: number

  /** Which shape of model endpoint a translation talks to. */
  translationEngine: 'ollama' | 'openai' | 'anthropic'
  /** Same as above: named here, and therefore fetchable. */
  subtitleTranslationEndpoint: string
  subtitleTranslationCredential: string
  subtitleTranslationModel: string
  /** How many lines go to the model at once. */
  translationBatchSize: number

  /** Extensions treated as media when walking folders. */
  mediaExtensions: string[]
  /** Recurse into subfolders when a folder is scanned. */
  recursive: boolean

  /**
   * Check and repair modules the user has switched off, by id.
   *
   * A list of what is *off* rather than what is on, so a module added in a
   * later version arrives switched on. The opposite — storing what is enabled —
   * would silently leave every new rule out for anyone who had ever opened
   * this screen.
   */
  disabledModules: string[]
  /**
   * Modules that ship switched off, and that you have switched on.
   *
   * The mirror of `disabledModules`, and a separate list because an id that
   * is absent from one list has to be able to mean "on" in one case and
   * "off" in the other.
   */
  enabledModules: string[]

  /**
   * Rules the user wrote, as the text they typed.
   *
   * Only the script is kept: the name, the explanations and everything else
   * are read back out of it, so there is one copy of each and no way for the
   * two to disagree. A script that no longer parses keeps its place in the
   * list and is shown as broken rather than being dropped.
   */
  userModules: { id: string; script: string }[]

  /* ---------------------------------------------------------------- *
   * Watch folders
   *
   * The one part of this app that acts without being asked. Everything else
   * waits for a scan and a click; this watches a folder a download client
   * writes into and carries what lands there all the way into the library.
   * It runs only while the app is open, which is worth knowing before relying
   * on it: there is no background service, and nothing is queued for later.
   * ---------------------------------------------------------------- */

  /** Nothing is watched, taken or written until this is on. */
  intakeEnabled: boolean
  /** The folders a download client writes into. */
  intakeWatchFolders: string[]
  /** Where finished films go. Empty means films are held rather than placed. */
  intakeMoviesRoot: string
  /** Where finished episodes go. */
  intakeSeriesRoot: string
  /**
   * Where a file that does not comply is parked.
   *
   * Empty puts it in a `.videofilefixer-hold` folder under the root it would
   * have gone to, which is on the right volume and so costs a rename rather
   * than a copy of the film.
   */
  intakeHoldFolder: string
  /** How often the watch folders and the download queues are read. */
  intakePollSeconds: number
  /**
   * How long a file nobody has vouched for must hold still before it counts
   * as finished.
   *
   * Only ever consulted for a file Radarr and Sonarr have not claimed: their
   * word is a statement and this is a guess, so the guess is not added on top
   * of the statement.
   */
  intakeQuietSeconds: number
  /** Take files no download queue has heard of, once they have settled. */
  intakeTakeUnclaimed: boolean
  /**
   * Names that are somebody else's to deal with.
   *
   * A watch folder is shared, and not everything landing in it is this app's
   * work. A talk show a script of your own renames and files every night
   * still arrives here, and dismissing each night's episode by hand is the
   * wrong shape of work: the decision is about the programme.
   *
   * Each entry is matched against the whole path, as words — separators do
   * not matter, so `The Daily Show` catches `The.Daily.Show.2026.12.19`.
   * Anything matching is dismissed on sight and left exactly where it is,
   * with the rule that did it written on the row.
   */
  intakeDismissPatterns: string[]
  /**
   * What the conversion is allowed to do.
   *
   * `safe-remux` by default, so an arrival that would need its video
   * re-encoded is held and said so rather than quietly costing two hours of
   * GPU time per file at three in the morning.
   */
  intakeMode: RepairMode
}

/**
 * Mode overrides keyed by absolute path.
 *
 * A key may be a file or a folder; `resolveMode` in `shared/mode.ts` picks the
 * most specific one that covers a given file.
 */
export type ModeOverrides = Record<string, RepairMode>

/* ------------------------------------------------------------------ *
 * Jobs
 * ------------------------------------------------------------------ */

export type JobState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'skipped'

export interface JobProgress {
  /** 0..1 */
  fraction: number
  /** Output position in seconds, parsed from ffmpeg progress. */
  outTimeSeconds?: number
  speed?: string
  fps?: number
  /** Bytes written so far; the only progress signal on some sources. */
  bytesWritten?: number
}

export type JobLogLevel = 'info' | 'warn' | 'error'

export interface JobLogEntry {
  /** Epoch milliseconds, so the UI can show elapsed time per step. */
  at: number
  level: JobLogLevel
  /** One step, e.g. "Promoted output" or "ffmpeg exited with code 1". */
  text: string
  /** Multi-line payload shown indented under the step (a command, stderr). */
  detail?: string
}

/* ------------------------------------------------------------------ *
 * Repair performance
 * ------------------------------------------------------------------ */

/** The measurable stages of a repair. */
export type JobPhase =
  /** Deciding whether the repair fits in the file's header. */
  | 'in-place-check'
  /** Writing those header fields. */
  | 'in-place-edit'
  /** ffmpeg, start to exit. */
  | 'ffmpeg'
  /** qt-faststart moving the MP4 index, when that is the whole repair. */
  | 'qt-faststart'
  /** The tail of the ffmpeg run after the last progress report — the MP4 index move. */
  | 'finalise'
  /** Re-probing the output to confirm it is what was asked for. */
  | 'verify'
  /** Waiting for another repair's copy to the destination to finish. */
  | 'copy-wait'
  /** Copying the finished file out of the scratch folder to the destination's volume. */
  | 'stage'
  /** Backing up the original and moving the output into place. */
  | 'promote'
  /** Measuring subtitle timing against the audio and correcting it. */
  | 'subtitles'
  /** Rewriting a Dolby Vision profile 7 stream as single-layer 8.1. */
  | 'dolby-vision'
  /** Queued to finished. */
  | 'total'

export interface JobPhaseTiming {
  phase: JobPhase
  ms: number
  /** Bytes the phase moved, where it moved any. */
  bytes?: number
  /** Why it took the path it did, when that is the interesting part. */
  note?: string
}

/** Whether a path is on a local disk or across a network, and where. */
export interface VolumeInfo {
  /** Mount point, e.g. `/` or `/Volumes/Media`. */
  mount?: string
  /** What is mounted there: a device node, or `//user@host/share` for SMB. */
  filesystem?: string
  kind: 'local' | 'network' | 'unknown'
  /** Device id from stat(2); equal ids mean a move is a rename, not a copy. */
  device?: number
  /** Filesystem type on macOS, e.g. `apfs`, `hfs`, `exfat`, `smbfs`. */
  type?: string
}

/**
 * What a repair actually cost, measured rather than guessed.
 *
 * A remux is a byte copy, so "slower than expected" is nearly always one of
 * four things: the source is read over a network, the MP4 index move is a
 * second pass over the file, the finished file lands on a different volume and
 * has to be copied there, or the disk is simply slow. Timing each stage
 * separately is what tells those apart.
 */
export interface JobMetrics {
  sourceBytes?: number
  outputBytes?: number
  /** Running time of the media, for the realtime multiple. */
  durationSeconds?: number
  phases: JobPhaseTiming[]
  /** Output bytes over the ffmpeg phase, in MB/s. */
  mbPerSecond?: number
  /** ffmpeg's own speed figure at the end, e.g. `12.4x`. */
  ffmpegSpeed?: string
  source?: VolumeInfo
  output?: VolumeInfo
  /** False when the output had to cross volumes to reach its destination. */
  sameVolume?: boolean
}

/**
 * Where a repair has got to, as a step rather than a percentage.
 *
 * A percentage only exists while ffmpeg is copying. Everything either side of
 * that — connecting, re-probing the output, moving the file into place — can
 * take minutes on a big file or a slow link, and without a step to show, the
 * bar sits at 100% and the repair looks hung when it is working.
 */
export type JobStage =
  | 'waiting'
  /** Reaching the machine that holds the file, and looking at where it lives. */
  | 'connecting'
  /** Working out what to run. */
  | 'planning'
  /** ffmpeg, copying. */
  | 'copying'
  /** The second pass that moves an MP4 index to the front. */
  | 'finalising'
  /** Re-probing the output to confirm it is what was asked for. */
  | 'verifying'
  /** Copying the finished file from the scratch folder back beside its destination. */
  | 'staging'
  /** Backing up the original and moving the output into place. */
  | 'promoting'
  /** Measuring subtitle timing against the audio and correcting it. */
  | 'subtitles'
  /** Rewriting a Dolby Vision profile 7 stream as single-layer 8.1. */
  | 'dolby-vision'
  | 'finished'

/**
 * What a finished job actually did, as against what state it ended in.
 *
 * `state` answers "did it work", which is the wrong question for a run of
 * forty files: a hundred rows all saying `skipped` cover a file that was
 * already perfect, a file nothing can fix, and a file whose repair this mode
 * declines to run — three different things, needing three different answers
 * from the person reading. The message said which, in prose, one row at a
 * time. This says it in a form that can be counted.
 */
export type JobOutcome =
  /** Something in the file changed. */
  | 'repaired'
  /** Only the name changed; not a byte of the file was copied. */
  | 'renamed'
  /** Nothing to do, and nothing wrong — the file was already right. */
  | 'already-right'
  /** Something is wrong and no repair this app has addresses it. */
  | 'blocked'
  /** A repair exists, but this file's mode will not run it. */
  | 'needs-transcode'
  /**
   * Everything the mode allowed was done, and a video re-encode it did not
   * allow is still wanted. Never an approval: the finding is still on the file.
   */
  | 'partly-repaired'
  /** The mode forbade writing anything. */
  | 'report-only'

/** The machine a job is running on, recorded when it starts. */
export interface JobHost {
  kind: 'local' | 'remote'
  /** `this machine`, or `plex@nas`. */
  label: string
}

export interface Job {
  id: string
  /**
   * What sort of work this is.
   *
   * Absent means a repair, which is all the queue used to hold. A `subtitle`
   * job writes a subtitle track into the film — transcribing it from the
   * audio, or translating one that is already there — and has none of a
   * repair's shape: no plan, no strategy, no stages, no backup of a copy that
   * was never made. It is here rather than in a queue of its own because the
   * reason to queue it is the reason to queue a repair: one machine, one GPU,
   * and a person who wants to start the next film without stopping this one.
   */
  kind?: 'repair' | 'subtitle'
  /** For a job that is not a repair: the line under the film's name. */
  what?: string
  sourcePath: string
  /** What it did, once it has finished doing it. */
  outcome?: JobOutcome
  outputPath: string
  strategy: PlanStrategy
  mode: RepairMode
  state: JobState
  progress: JobProgress
  /** Final ffmpeg command, for transparency / copy-paste. */
  command?: string[]
  message?: string
  startedAt?: number
  finishedAt?: number
  /** Ordered record of what the repair actually did, for sharing in a report. */
  log: JobLogEntry[]
  /**
   * Whether this job's log shows an answer that came from TheTVDB.
   *
   * A licence term rather than a detail. A repair that identified its own
   * file writes that answer — the series, the numbers and the episode's own
   * title — into the first line of its log, and that log is read on a screen
   * where nothing else about the lookup appears: no dialog was opened and no
   * list of matches was shown. So the Jobs panel has to be able to ask
   * whether anything it is showing is owed the attribution, and the only
   * thing that outlives the lookup is the job. Set by `enqueue` from
   * `creditsTvdb` over the match the lookup settled; never from a setting,
   * for the reason written on that predicate.
   */
  creditsTvdb?: boolean
  /**
   * The analysis this job was decided from.
   *
   * Every file is probed again on its way into the queue, and that probe — not
   * the one the library row was built from — is what the plan and the skip are
   * decided by. Kept here because a report that shows a different analysis
   * from the one the job acted on is a report that cannot be read: a skipped
   * job printed "nothing to change" underneath the blocker and the two-step
   * plan its stale row still claimed.
   */
  analysis?: AnalysisResult
  /** What each stage of the repair cost; filled in as the job runs. */
  metrics?: JobMetrics
  /** Where it has got to. */
  stage?: JobStage
  /** The machine it is running on. */
  host?: JobHost
  /**
   * When this job last reported anything at all.
   *
   * A remote repair can stop reporting because the link went quiet rather than
   * because it failed; this is what lets the queue say "no update for 40s"
   * instead of showing a bar that has silently stopped moving.
   */
  updatedAt?: number
}

/* ------------------------------------------------------------------ *
 * IPC payloads
 * ------------------------------------------------------------------ */

export interface ScanRequest {
  paths: string[]
  mode?: RepairMode
}

export interface ScanProgressEvent {
  scanId: string
  processed: number
  total: number
  currentPath?: string
  /**
   * The analysis of `currentPath`, when it probed cleanly. Results stream in
   * here, one per file, so the table fills and the library is saved as the scan
   * goes rather than all at the end; failures arrive in `ScanCompleteEvent`.
   */
  result?: AnalysisResult
}

/** Re-analysis of one file, for the per-row refresh button. */
export interface RescanResult {
  /** The analysis, when the file could be read. */
  result?: AnalysisResult
  /** Set when the file is gone — e.g. an in-place repair renamed it. */
  missing?: boolean
  /** Set when the file is present but could not be probed. */
  error?: string
}

export interface ScanCompleteEvent {
  scanId: string
  /** The paths the scan was started with. */
  inputPaths: string[]
  errors: ScanError[]
  /** Every media file the walk found, probed or not. */
  foundPaths: string[]
  /** True when the scan was cancelled part-way: files not reached say nothing. */
  cancelled: boolean
  /** Leftover repair temporary files the scan found and removed. */
  cleaned?: { path: string; bytes: number }[]
}

/**
 * A file the renderer wants repaired. The library holds the scan, which may be
 * from an earlier session; the main process uses it only if the file on disk
 * still matches, and re-probes otherwise.
 */
/** What a person can change about one track, on the metadata screen. */
export interface TrackEdit {
  /** The track's name, as a player shows it. */
  title?: string
  /** ISO 639-2 code. */
  language?: string
  /** Plays, or appears, without being chosen. */
  default?: boolean
  /** Shown automatically for foreign dialogue. */
  forced?: boolean
  /**
   * Leave this track out of the file.
   *
   * Unlike the rest of a track edit this cannot be written where the file
   * lies: a language tag is a fixed-width field in a header, and a track is
   * every byte of itself. Removing one means writing the file again without
   * it, which the in-place check already refuses for exactly this reason.
   */
  remove?: boolean
}

/**
 * Metadata asked for by hand.
 *
 * The one instruction this app takes rather than works out. The rules that
 * apply it, and the list of file tags that may be written, are in
 * `plex/metadata.ts`; only the shape is here, with the other domain types.
 */
export interface MetadataEdit {
  /** File-level tags, by the names ffmpeg knows. */
  tags?: Record<string, string>
  /** Per-track changes, by stream index. */
  tracks?: Record<number, TrackEdit>
  /**
   * A picture to carry in as the file's artwork.
   *
   * A file on disk written earlier in the run — the same shape as a retimed
   * subtitle's path, and for the same reason: ffmpeg takes it as an input of
   * its own.
   */
  artworkPath?: string
  /**
   * Give this file a new picture even though it already has one.
   *
   * The standing rule is that a file carrying artwork is left alone: whoever
   * put it there knew something this app does not. This is the one way past
   * that rule, and nothing sets it on its own — it is the checkbox on the
   * metadata screen, ticked by hand, for the one file on screen.
   */
  replaceArtwork?: boolean
  /**
   * Give this file a picture, where it has none.
   *
   * The other half of `replaceArtwork`, and a different question: that one
   * asks permission to overwrite what somebody else chose, and this one
   * only asks for an empty slot to be filled. They are separate because the
   * screen offers one control or the other and never both, and because
   * "replace the artwork this file already has" is a sentence that means
   * nothing about a file with none.
   *
   * Without it a file carrying no picture could never be given one: no
   * control, so an empty edit, so both Save buttons disabled, and Repair
   * planning nothing to do. Which is the file somebody most wants to give a
   * picture to, and most of this library.
   */
  setArtwork?: boolean
  /**
   * The answer this edit came from, where it came from one.
   *
   * Not written anywhere — `tags` is what gets written, and it was made from
   * this. It is carried because an edit made by hand means no lookup runs,
   * and without it anything downstream that needs to ask the same service a
   * second question about the same thing has nothing to ask about. The
   * artwork ladder's database rung is that: a file identified on the
   * metadata screen can be given that film's poster, and one identified by
   * nobody cannot.
   */
  match?: MetadataMatch
}

export interface RepairRequest {
  file: MediaFile
  scanRoot?: string
  /**
   * Metadata asked for by hand, when this came from the metadata screen.
   *
   * Carried with the request rather than stored anywhere: an edit is made,
   * previewed and applied in one go, so there is no pending state to go stale
   * against a file that changed underneath it.
   */
  edits?: MetadataEdit
  /**
   * Write the edit and nothing else.
   *
   * The ordinary repair folds a hand edit into everything else the rules want
   * done to the file. This says to do only what was asked — which for a
   * language tag or a default flag is a few bytes written where the file
   * lies, rather than a copy of the whole film. What else the file needs is a
   * question for the next scan, which will be reading a file that now says
   * what it is.
   */
  editsOnly?: boolean
}

/** What the main process found when it looked for the ffmpeg toolchain. */
export interface EnvironmentInfo {
  ffmpegPath?: string
  ffprobePath?: string
  /** Moves an MP4's index in one pass; optional, ffmpeg does it otherwise. */
  qtFaststartPath?: string
  /**
   * Writes a file's own tags without rewriting it; optional.
   *
   * Without it a tag edit goes through ffmpeg, which copies every byte of the
   * film to change two words.
   */
  mp4tagsPath?: string
  /**
   * Converts a Dolby Vision profile 7 stream to 8.1; optional.
   *
   * Nothing in ffmpeg writes a Dolby Vision RPU, so without this the app can
   * report a profile 7 file and nothing more.
   */
  doviToolPath?: string
  ffmpegSource?: 'settings' | 'bundled' | 'path'
  ffprobeSource?: 'settings' | 'bundled' | 'path'
  ffmpegVersion?: string
  ready: boolean
  /** Why the toolchain is unusable, when `ready` is false. */
  problem?: string
  /** What to do about `problem`, when there is something to do. */
  hint?: string
  capabilities?: EncoderCapabilities
  /** Set when scans and repairs run on another machine over SSH. */
  remote?: { host: string; platform?: string }
}

/** What the About panel reports: the build, and the runtime under it. */
export interface AboutInfo {
  version: string
  /** False in a dev run, where the version is the working tree's, not a build's. */
  packaged: boolean
  /** The Tauri version the app is built on. */
  tauri: string
  /** The system webview rendering it: WKWebView on macOS, WebView2 on Windows. */
  webview: string
  /** Node's name for the platform — `darwin`, `win32`, `linux`. */
  platform: string
  arch: string
  /** The OS version: macOS `15.1`, Windows `10.0.22631`. */
  systemVersion: string
  /** The folder holding `settings.json` and the repair-mode overrides. */
  userDataPath: string
}

/** What a connection test found on the machine that holds the files. */
export interface RemoteCheck {
  ok: boolean
  host: string
  /** `Linux x86_64`, when it answered. */
  platform?: string
  ffmpegPath?: string
  ffmpegVersion?: string
  ffprobePath?: string
  ffprobeVersion?: string
  /** Optional: when present, index-only repairs use it instead of a remux. */
  qtFaststartPath?: string
  /** POSIX utilities the scan and repair need that are not there. */
  missing: string[]
  /** The ones that are, so a passing check still shows its working. */
  found: string[]
  /** Why the check failed. */
  problem?: string
  /** What to do about it, when there is something to do. */
  hint?: string
  /**
   * The host is reachable but its key is not in `known_hosts` yet. The
   * fingerprints below are what it offered; trusting it writes them there.
   */
  hostKeyUnknown?: boolean
  /**
   * There *is* an entry for this host and it no longer matches. Never
   * offered as something to accept: this is either a rebuilt machine or
   * someone else answering at that address, and only the user knows which.
   */
  hostKeyChanged?: boolean
  fingerprints?: HostKeyFingerprint[]
}

export interface HostKeyFingerprint {
  /** `ssh-ed25519`, `ssh-rsa`… */
  type: string
  /** `SHA256:…`, as `ssh-keygen -l` prints it. */
  fingerprint: string
}

/** One entry in the remote file browser. */
export interface RemoteEntry {
  name: string
  path: string
  isDirectory: boolean
  sizeBytes?: number
  /** True for a file Video File Fixer would scan. */
  isMedia?: boolean
}

export interface RemoteListing {
  /** The directory that was listed, absolute. */
  path: string
  /** The parent, or undefined at the root. */
  parent?: string
  entries: RemoteEntry[]
  problem?: string
}

export interface EncoderCapabilities {
  /** Node's name for it — `darwin`, `win32`, `linux` — whichever machine it is. */
  platform: string
  /** Encoder names ffmpeg reports as available, e.g. `h264_nvenc`. */
  available: string[]
  nvenc: boolean
  videotoolbox: boolean
  qsv: boolean
  amf: boolean
  /**
   * The `libplacebo` filter, proven by running it rather than by being listed.
   *
   * It is the only thing in ffmpeg that can apply a Dolby Vision RPU, which is
   * what converting profile 5 to HDR10 needs. It also needs a Vulkan device,
   * so a build that has the filter on a machine with no Vulkan driver still
   * cannot use it — which is why this is a test run, not a list lookup.
   */
  libplacebo: boolean
  /**
   * What the probe printed when libplacebo could not run.
   *
   * Swallowing it is how a typo in the probe's own arguments survived a
   * month: the screen said “this ffmpeg has no working libplacebo”, which was
   * a true statement about a probe that could never have succeeded, and
   * indistinguishable from the same sentence on a machine with no Vulkan
   * driver. A refusal that cannot be read is a refusal that cannot be
   * checked.
   */
  libplaceboWhy?: string
  ffmpegVersion?: string
}
