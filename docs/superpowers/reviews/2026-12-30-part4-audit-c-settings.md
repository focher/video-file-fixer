# Audit C — Settings today vs. spec Part 4 (read-only)

File: src/renderer/src/components/SettingsPanel.tsx (2562 lines). All line numbers below are that file unless stated.

## 1. The sections as they exist today — exactly TWELVE (spec is correct)

Section list is data: `src/shared/settings-sections.ts:30-43` (`SETTINGS_SECTIONS`, type `SettingsSectionId` at :16-28). Left-nav order (= order below):

| # | id | nav label | heading (<h3>) | component lines |
|---|----|-----------|----------------|-----------------|
| 1 | languages | Languages | Languages (:1243) | LanguagesSection 1237-1321 |
| 2 | modes | Repair modes | Repair modes (:1340) | ModesSection 1323-1394 |
| 3 | compatibility | Compatibility | Compatibility targets (:1402) | CompatibilitySection 1396-1553 |
| 4 | modules | Checks & repairs | Checks & repairs (:396) | ModulesSection 351-495 (+ ModuleRow ~245-349, defined before it) |
| 5 | metadata | Metadata | Metadata (:684) | MetadataSection 654-848 (ModelField 872-877 that follows belongs to Subtitles) |
| 6 | services | Services | Services (:570) | ServicesSection 564-622 (+ ServiceFields ~497-562) |
| 7 | subtitles | Subtitles | Subtitles (:978) | SubtitlesSection 969-1235 |
| 8 | output | Output | Output (:1815) | OutputSection 1809-1943 (+ TemplateField 1564, FilenameTemplateField 1641, CopyBackField 1704, ScratchFolderField 1763) |
| 9 | watch | Watch folders | Watch folders (:1963) | WatchSection 1955-2100 (+ DismissRules 2114-2154) |
| 10 | transcoding | Transcoding | Transcoding (:2171) | TranscodingSection 2156-2228 |
| 11 | remote | Remote host | Remote host (:2379) | RemoteSection 2326-~2503 (+ CheckReport 2505) |
| 12 | ffmpeg | FFmpeg | FFmpeg (:2236) | FfmpegSection 2230-2315 |

Dispatch: SettingsPanel :146-175 (`section === 'x' ? <XSection/>`). Only one section is on screen at a time; remembered in localStorage key `videofilefixer.settingsSection` (:46). Cross-reference: App.tsx:2186 calls `setSettingsSection('watch')` ("Open Watch folders" on Arrivals) — this id must survive or be remapped. `sectionFrom()` (settings-sections.ts:54-58) already falls back to the first section for an unknown stored id, so a stale localStorage value is harmless. tests/settings-sections.test.ts exists and pins this list.

Note the spec's table says "Repair modes: unchanged" and "Watch folders: unchanged" — both exist as stand-alone sections today. Good.

## 2. Mapping worksheet
Format: control | current section | key(s) | target (spec) | confidence. Line = where the control is rendered.
Confidence: H = spec names it; M = clear by its subject, spec doesn't name it; L = ambiguous. "UNASSIGNED" = spec table does not place it.

### 1 Languages (1237-1321)
| control | key | target | conf |
|---|---|---|---|
| Preferred audio language (:1250) | preferredAudioLanguage | Rules (spec: "Languages" → Rules) | H |
| Preferred subtitle language (:1259) | preferredSubtitleLanguage | Rules | H |
| Fallback audio language (:1268; UI edits [0] only) | fallbackAudioLanguages | Rules | H |
| Treat untagged tracks as (:1280) | assumeUndefinedIs | Rules | H |
| Forced subtitles toggle (:1289) | preferForcedSubtitles | Rules | H |
| Foreign-language audio toggle (:1298) | defaultSubtitleWhenForeignAudio | Rules | H |
| Commentary tracks toggle (:1311) | avoidCommentaryAsDefault | Rules | H |

Per-rule owners (grep of `settings.X` in src/shared/plex/modules): preferredAudioLanguage — **no rule reads it via `settings.`** (unclear which rule consumes it; likely track-resolution.ts or analyze; would need a grep of `preferredAudioLanguage` outside modules). preferredSubtitleLanguage → check.track-default-subtitle, check.track-order. fallbackAudioLanguages + avoidCommentaryAsDefault → check.track-default-audio. preferForcedSubtitles + defaultSubtitleWhenForeignAudio → check.track-default-subtitle. assumeUndefinedIs → check.track-language-missing.

### 2 Repair modes (1323-1394)
| Default mode select (:1348) | defaultMode | Repair modes | H |
| Per-folder/per-file override list (:1362-1388), "Add folder…" (:1390) | NOT in settings — `ModeOverrides` prop, stored as `modeOverrides` beside `settings` (settings.rs:36-37), written by `onSetMode`/`onAddFolderOverride` | Repair modes | H |

### 3 Compatibility (1396-1553) — spec: Compatibility → Rules
| Target container (:1408) | targetContainer | Rules | H |
| MKV files toggle (:1418) | remuxMkvToMp4 | Rules | H |
| HEVC / H.265 toggle (:1427) | allowHevc | Rules | H |
| Preferred final encoding (:1440) | preferredVideoEncoding | Rules | H |
| Dolby Vision profile 5 (:1454) | dolbyVision5 | Rules | H |
| Dolby Vision profile 7 (:1473) | dolbyVision7 | Rules | H |
| Maximum H.264 level (:1498) | maxH264Level | Rules | H |
| Maximum height (:1509) | maxHeight | Rules | H |
| Compatible audio (:1518) | compatibilityAudio | Rules | H |
| Image subtitles toggle (:1543) | dropImageSubtitlesOnMp4 | Rules | H |
(Read-only hints at :1465, :1484-1495 depend on `environment.capabilities.libplacebo` / `doviToolPath` — they need `environment` prop in whatever component hosts them.)

### 4 Checks & repairs (351-495) — spec: → Rules
| "Put them all back" button (:~412) | disabledModules, enabledModules | Rules | H |
| Your own rules list + New rule + Edit/Delete + ModuleEditor (:~425-480) | userModules (+ clears disabledModules/enabledModules on delete, :~383) | Rules | M (spec says "Checks & repairs" → Rules, user rules are a sub-list of it) |
| One switch per built-in check (CHECK_MODULES, :~457) | disabledModules / enabledModules (module ids; `withModuleEnabled`) | Rules | H |
| One switch per built-in repair (REPAIR_MODULES, :~470) | same | Rules | H |

### 5 Metadata (654-848) — spec splits it: "Metadata keys" → Connections; "metadata provider preferences" → Actions
| Preferred languages (:690) LanguageList | preferredLanguages | **UNASSIGNED** — a UI-wide ordering of every language picker, not a metadata thing and not obviously a rule | L |
| themoviedb.org key (:701) | tmdbCredential | Connections ("Metadata keys") | H |
| TheTVDB API key (:728) | tvdbApiKey | Connections | H |
| TheTVDB subscriber PIN (:742) | tvdbPin | Connections | H |
| TvdbCredit attribution (inline) | — | must travel WITH wherever TVDB answers show (memory: licence requires visible attribution) | H |
| Who names a file — SourceOrderList (:774) | namingOrder | Actions ("metadata provider preferences") | M — this is a lookup-order list; spec wording "metadata provider preferences" fits. But its rows say "set up at Services/field above" (whereToSetUp :648), so it cross-references Connections. |
| Artwork toggle (:786) | artwork | Actions | M |
| Shape to fetch (:799) | artworkShape | Actions | M |
| Where artwork comes from — SourceOrderList (:813) | artworkOrder | Actions | M |
Caveat: `check.metadata-missing` and `repair.look-up-metadata` are Rules/Repairs whose behaviour these control. So "Rules" is a defensible alternative home for namingOrder/artwork*; spec says Actions.

### 6 Services (564-622) — spec: → Connections
| Radarr URL + key (:~585) | radarrUrl, radarrApiKey | Connections | H |
| Sonarr URL + key | sonarrUrl, sonarrApiKey | Connections | H |
| Bazarr URL + key | bazarrUrl, bazarrApiKey | Connections | H |
| Bazarr "Look for subtitles here instead" toggle | subtitleProvider (=== 'bazarr' ? 'bazarr' : 'opensubtitles') | **Ambiguous**: it is a Services control today but it flips the subtitle search engine, which is an Actions/Subtitles default | L (propose Connections, mirrored as a read-only state in Actions→Subtitles) |

### 7 Subtitles (969-1235) — spec: → Actions ("engines, models")
| OpenSubtitles API key (:992) | openSubtitlesKey | Actions per spec wording, BUT it is a credential → Connections is the consistent home | L — **ambiguous** |
| OpenSubtitles username (:1005) | openSubtitlesUsername | same | L |
| OpenSubtitles password (:1014) | openSubtitlesPassword | same | L |
| Also look for (:1028) | subtitleSearchLanguages | Actions | M |
| Close enough, ms (:1038) | subtitleSyncToleranceMs | Actions (Resync default) | M |
| Transcribe with (:1060) | transcriptionEngine | Actions | H |
| Whisper build (WhisperBuild, :1079) | whisperPath | Actions | H |
| Whisper binary + Choose… (:1085) | whisperPath (`onPickBinary('whisper')`) | Actions (or Advanced — it IS a binary path, parallel to FFmpeg binaries) | L |
| Whisper model (WhisperModels :1095) / Model file + Choose… (:1101) | whisperModelPath (`onPickBinary('whisper-model')`) | Actions ("models") | M |
| Threads (:1111) | whisperThreads | Actions | M |
| Transcription API token (:1123) | subtitleTranscriptionCredential | Actions per spec text / Connections by nature | L |
| Transcription Endpoint (:1132) | subtitleTranscriptionEndpoint | same | L |
| Transcription Model (:1141) | subtitleTranscriptionModel | Actions | M |
| Audio per upload, minutes (:1150) | transcriptionChunkMinutes | Actions | M |
| Translate with (:1177) | translationEngine | Actions | H |
| Translation API token (:1191) | subtitleTranslationCredential | Actions / Connections | L |
| Translation Endpoint (:1201) | subtitleTranslationEndpoint | Actions / Connections | L |
| Translation Model (ModelField :872, used :~1213) | subtitleTranslationModel | Actions | M |
| Lines per request (:1219) | translationBatchSize | Actions | M |
Note: the 8 credential/endpoint fields are the same kind of thing Connections absorbs ("Services, Metadata keys, Remote host"), but the spec's Actions row says "Subtitles (engines, models)" with no mention of keys. Needs a ruling (see §6).

### 8 Output (1809-1943) — spec: "Output, backups" → Places; "naming templates from Output" → Rules
| Write repaired files (:1818) | outputPlacement | Places | H |
| Filename suffix (:1830) | outputSuffix | Places | H |
| Output folder + Choose… (:1840) | outputDirectory (`onPickDirectory('outputDirectory')`) | Places | H |
| Write through a temp folder (ScratchFolderField :1763) | scratchDirectory (`onPickDirectory('scratchDirectory')`) | Places | M (folder; spec silent) |
| Copy several back at once (CopyBackField :1718) | copyBackParallel | Places | M (child of scratch folder) |
| How many at once (:1736) | copyBackAtOnce (clamped by `concurrency`, :1713) | Places | M — **depends on `concurrency`, which is in Output too; see below** |
| MP4 extension (:1850) | mp4Extension | **UNASSIGNED** — an output-naming choice; could be Places (what the file is called) or Rules (container-target). Spec lists only "naming templates" → Rules. | L |
| Name films template (:1651) | movieTemplate | Rules | H |
| Name episodes template (:1663) | episodeTemplate | Rules | H |
| Originals (keep backups) toggle (:1866) | keepBackups | Places | H |
| Delete backups after (:1879) | backupRetentionDays | Places | H |
| Remove all backups… button (:1900) | action (`onRemoveAllBackups`), no key | Places | H |
| Remove duplicate copies… button (:1910) | action (`onRemoveDuplicates`), no key | **UNASSIGNED** — it is a library-clean-up action, not backups, not an Action-bar action either | L |
| Files at once (:1923) | concurrency | **UNASSIGNED** — throughput, not a place; nearest is Advanced | L |
| Scan subfolders (:1933) | recursive | **UNASSIGNED** — scan behaviour; sits next to "File extensions" (Advanced → "extensions") so Advanced by neighbour | L |

### 9 Watch folders (1955-2100) — spec: unchanged
| Watching switch (:1969) | intakeEnabled | Watch folders | H |
| Folders to watch + Add a folder… (:1990) | intakeWatchFolders (`onAddWatchFolder`) | Watch folders | H |
| Films go in (:2010) | intakeMoviesRoot | Watch folders | H |
| Series go in (:2017) | intakeSeriesRoot | Watch folders | H |
| Hold folder (:2024) | intakeHoldFolder | Watch folders | H |
| Conversion (:2043) | intakeMode | Watch folders (note: it is a repair-mode choice, so Repair modes is a rival home; spec says Watch unchanged) | M |
| Check every (:2056) | intakePollSeconds | Watch folders | H |
| Files nobody claimed (:2069) | intakeTakeUnclaimed | Watch folders | H |
| Quiet period (:2083) | intakeQuietSeconds | Watch folders | H |
| Dismiss on sight (DismissRules :2124) | intakeDismissPatterns | Watch folders | H |

### 10 Transcoding (2156-2228) — spec: "encoder/quality from Transcoding" → Rules
| Hardware encoder (:2177) | hardwareEncoder | Rules (on repair.transcode-video's card) | H |
| Video codec (:2191) | transcodeVideoCodec | Rules (repair.transcode-video) | H |
| Quality (:2204) | videoQuality | Rules (repair.transcode-video) | H |
| AAC bitrate per channel (:2214) | aacBitratePerChannel | Rules (repair.add-compatibility-audio + repair.replace-incompatible-audio) | H/M — spec says "encoder/quality"; audio bitrate is quality of the audio repairs. Shared by two repairs: one dial, two cards. |

### 11 Remote host (2326-~2503) — spec: → Connections
| Host + Test (:2387) | remoteHost (test is local state `check`; `Trust` button :2538 writes known_hosts via bridge) | Connections | H |
| Use a remote host toggle (:2402) | remoteEnabled | Connections | H |
| Port (:2417) | remotePort | Connections | H |
| Private key + Choose/Clear (:2427) | remoteKeyPath | Connections | H |
| Default folder (:2457) | remoteDefaultPath | Connections | H |
| Remote ffmpeg (:2470) | remoteFfmpegPath | Connections (spec) — or Advanced beside FFmpeg binaries | M |
| Remote ffprobe (:2480) | remoteFfprobePath | Connections / Advanced | M |
Note: RemoteSection takes narrower props (settings, environment, onChange) than the others (:2326-2338) — no `{...props}`.

### 12 FFmpeg (2230-2315) — spec: "FFmpeg binaries, extensions" → Advanced
| Status paragraphs: ffmpeg version, qt-faststart (:2238-2253) | — (from `environment`) | Advanced | H |
| "These are the binaries on this machine…" note (:2255) | — | Advanced | H |
| ffmpeg path + Choose… (:2262) | ffmpegPath | Advanced | H |
| ffprobe path + Choose… (:2274) | ffprobePath | Advanced | H |
| Detected encoders + Re-detect (:2286) | — (environment; `onRefreshEnvironment`) | **Ambiguous**: Advanced (it sits in FFmpeg) vs Rules (hardware encoder dial's `available` flags, :2160-2166, already read the same data) | L |
| File extensions (:2299) | mediaExtensions | Advanced | H |

### Outside any section
| "Reset all settings to defaults" button (nav footer, :~138) | `onReset` → store `reset()` (settings.rs:132, keeps modeOverrides) | stays in the nav of whatever 7-section layout | H |

Keys in `DEFAULT_SETTINGS` (defaults.ts:14-205) with NO control in the panel: **none** (scripted check: every key's name occurs in SettingsPanel.tsx). Conversely, `userModules`/`enabledModules`/`disabledModules` have controls only through the Checks & repairs list.

## 3. The settings data model — DEFINITIVE: FLAT. Regrouping is UI-ONLY. No migration is required.

Evidence:
- Type: `export interface AppSettings` at `src/shared/types.ts:724` — a single flat interface (e.g. `defaultMode`, `preferredAudioLanguage` … all siblings; no nested objects by section).
- Defaults: `DEFAULT_SETTINGS: AppSettings = {...}` at `src/shared/defaults.ts:14` — a flat literal; the blank-line/comment groupings inside it are visual only, and they do NOT match the UI sections (e.g. `aacBitratePerChannel` sits under the transcode block, `recursive` beside `mediaExtensions`).
- Persistence: Rust treats it as an opaque map. `src-tauri/src/settings.rs:1-4`: "The shape is deliberately opaque here: `settings` is whatever map the TypeScript side keeps, and the defaults, the field list and the migrations all stay in `@shared/defaults`." Stored struct `Stored { settings: Map<String,Value>, mode_overrides: Map<..> }` (settings.rs:36-41) → file `settings.json` (lib.rs:235). `update(patch)` merges a flat patch (settings.rs:121).
- UI writes: every control calls `props.onChange(patch: Partial<AppSettings>)` with a flat key (e.g. `set({ maxHeight })`). Nothing in the panel builds a section-shaped object.
- Section identity lives only in `settings-sections.ts` (a UI list) and the localStorage key `videofilefixer.settingsSection` — neither is in settings.json. The only section-related state that persists is that localStorage id, and `sectionFrom()` (settings-sections.ts:54) already tolerates an id that no longer exists.
- Consequence for the spec's "preserve every stored value": satisfied automatically as long as release 0.8.14 does not rename/retype any `AppSettings` key. Where a key moves between sections, it stays the same key.
- Two things that are NOT strictly settings.json but ARE settings-like and cross the new boundaries: `modeOverrides` (stored beside `settings`, stays in Repair modes), and the localStorage section id (needs a mapping from the 12 old ids → 7 new ids, or just let `sectionFrom` fall back).
- Only caveat: if the release chooses to ADD new per-rule keys (the spec's per-card dials, e.g. a per-rule enable or a per-action default), those are new flat keys with defaults — `withDefaults` handles them with no migration. A key RENAME is the only thing that would need `withDefaults` migration code, and nothing in the table requires one.

Risk level: cosmetic/UI-only. The risk is in the React restructure (props plumbing, `environment` access, App.tsx's `setSettingsSection('watch')`, test pins), not in data.

## 4. Defaults and persistence

- Defaults: `src/shared/defaults.ts:14` (`DEFAULT_SETTINGS`), 290 lines.
- Load path: Rust returns the stored map as-is; TS fills it: `src/renderer/src/bridge/tauri.ts:536-538` `settingsFrom(promise)` → `withDefaults(partial)`. Comment tauri.ts:12-14: "adding a setting never means editing Rust."
- `withDefaults` (defaults.ts:~210-290): copies every KNOWN key from the stored value if non-null/undefined; unknown keys are dropped on read; then runs **in-line migrations on every load** (no version field):
  - `ensureAacStereo` boolean → `compatibilityAudio`
  - `allowHevc === false` → `preferredVideoEncoding = 'h264'`
  - `filenameTemplate` → `movieTemplate`
  - `intakeMovieTemplate` / `intakeEpisodeTemplate` → `movieTemplate` / `episodeTemplate`
  - `metadataProviders` (set) → `namingOrder` (ordered)
- Existing migration mechanism: **there is no schema/version field and no upgrade runner.** The "mechanism" is idempotent legacy-key reads inside `withDefaults`, each keyed on "new key absent in stored JSON". If 0.8.14 needs any key-level migration (it shouldn't, see §3) that is the tool: add another guarded block in `withDefaults`. Note it runs on every load, so a block must be a no-op once the new key is saved.
- Save path: UI → `onChange(patch)` → bridge → Rust `Store.update(patch)` (serialised read-modify-write, temp-file+rename, settings.rs:1-20, :121). Per-keystroke writes; ordering handled by `src/shared/settings-writes.ts` (write ledger/`reconcile`). Unreadable file is kept aside, not overwritten (settings.rs:66-79, test :226). `reset()` clears settings, keeps overrides (settings.rs:132).
- Stored file keeps "the keys that have been set" (defaults.ts:~52 comment): a never-touched key takes whatever default ships — relevant if 0.8.14 changes any default (it would change behaviour for users who never touched it).

## 5. Rule cards and action cards

- `RuleBlocks.tsx` (566 lines) is **not** a per-rule card. Its header (:1-18) says: "Building a rule by dragging rather than typing" — it is the block editor for USER-WRITTEN script rules (palette of conditions/fixes, drag/drop, SUBJECTS/OPERATORS/FIXES vocabulary), used only by `ModuleEditor.tsx` (grep: the two files that import it). It carries no built-in-rule dials. **No per-rule dial card exists for built-in rules or for Actions.**
- The closest existing thing is `ModuleRow` in SettingsPanel.tsx (~245-349): a card per rule with an on/off checkbox, title, one-line summary, a fold-out body ("What it does / How it works / If you turn it off" from `ModuleDescription`, framework.ts:60-80), and Edit/Delete for user rules. Fed by `CHECK_MODULES` / `REPAIR_MODULES` (registry) + `readUserModules(settings)`. It has **no slot for dials** (props: module, enabled, reports, onToggle, onEdit, onDelete, problems). A dials slot (children / render prop) is the missing piece; the fold-out body is the natural place.
- Distance from the spec: (a) card exists as toggle+prose; (b) dials need to be moved INTO it from five other sections; (c) there is no `ModuleDescription` field linking a module to the settings keys it owns — the link today exists only implicitly in module source (grep below), so a "keys owned by this rule" table must be authored; (d) there is no Action card at all (Actions are not in the module registry; they are a Library-panel concept, Part 4 first half).
- Rules whose dials are currently ELSEWHERE in Settings (from `settings.X` reads in src/shared/plex/modules):

| rule id | reads | dial lives today in |
|---|---|---|
| check.container-target | targetContainer, remuxMkvToMp4 | Compatibility |
| check.video-codec | allowHevc, preferredVideoEncoding | Compatibility |
| check.video-target-encoding | preferredVideoEncoding | Compatibility |
| check.video-h264-level | maxH264Level | Compatibility |
| check.video-resolution | maxHeight | Compatibility |
| check.video-dolby-vision | dolbyVision5, dolbyVision7 | Compatibility |
| check.audio-compatible-track | compatibilityAudio | Compatibility |
| check.subtitle-image | dropImageSubtitlesOnMp4 | Compatibility |
| check.track-default-audio | avoidCommentaryAsDefault, fallbackAudioLanguages | Languages |
| check.track-default-subtitle | preferForcedSubtitles, defaultSubtitleWhenForeignAudio, preferredSubtitleLanguage | Languages |
| check.track-order | preferredSubtitleLanguage | Languages |
| check.track-language-missing | assumeUndefinedIs | Languages |
| check.naming-mismatch | movieTemplate, episodeTemplate | Output |
| repair.transcode-video | preferredVideoEncoding, transcodeVideoCodec, videoQuality (hardwareEncoder is read in the transcode command builder, not the module — unclear exactly where; would need `grep hardwareEncoder src/shared`) | Compatibility + Transcoding |
| repair.add-compatibility-audio | aacBitratePerChannel | Transcoding |
| repair.replace-incompatible-audio | aacBitratePerChannel | Transcoding |

  Checks/repairs with no dials (≈ 30 of 52): all other ids in the module list (audio-channels, drm, mp4-faststart, retag-hevc, drop-cover-art, etc.).
- Shared dials are a design problem for "each rule carries its own": preferredVideoEncoding (3 rules), preferredSubtitleLanguage (2), aacBitratePerChannel (2), templates (naming check AND rename repair AND the whole Library "Name" action AND Arrivals), `preferredAudioLanguage` (reader not found in modules).

## 6. What the spec's 7-section table forgets (rulings needed)

UNASSIGNED / ambiguous controls (collected):
1. **Preferred languages** (`preferredLanguages`, Metadata :690) — a global "pin these to the top of every language picker" list. Not metadata keys, not a rule. Every picker in Languages/Subtitles/Metadata reads it.
2. **MP4 extension** (`mp4Extension`, Output :1850).
3. **Files at once** (`concurrency`, Output :1923) — also a ceiling for `copyBackAtOnce`.
4. **Scan subfolders** (`recursive`, Output :1933).
5. **Remove duplicate copies…** button (Output :1910) — action with no key.
6. **Detected encoders + Re-detect** (FFmpeg :2286) — Advanced vs. Rules.
7. **OpenSubtitles key/user/password** and the **transcription/translation tokens + endpoints** (Subtitles) — spec's Actions row says "engines, models"; Connections row lists only Services, Metadata keys, Remote host. Credentials are currently ruled neither way.
8. **Bazarr "Look for subtitles here instead"** (`subtitleProvider`) — switch lives on a Services row but chooses the subtitle engine.
9. **Remote ffmpeg / ffprobe** — spec says Remote host → Connections, so fine, but a "FFmpeg binaries" row exists in Advanced; they are the remote twin.
10. **Whisper binary path** — a binary path like ffmpeg's; Actions ("models") vs Advanced ("binaries").
11. **Who names a file / Artwork toggle, shape, order** — spec says "metadata provider preferences" → Actions; the three artwork controls are not named but fit; their "set it up at…" hints point at Connections.
12. **Repair modes** `intakeMode` ("Conversion" in Watch folders) — a repair-mode choice sitting in a section the spec calls unchanged.

Spec gaps / structural observations:
- **"Actions" has no source of actions today.** Settings has no action cards: Subtitles (find/time/transcribe/translate) maps to two Library actions; Metadata to Metadata; naming to Name. Nothing in Settings today corresponds to Repair/Audio defaults. "Each action card carries its defaults" has nothing to cluster for Repair and Audio.
- **Backups** are named in Places but Output has no separate "backups" subsection — they're 4 controls inside Output (keepBackups, backupRetentionDays, Remove all backups, plus the retention hint). Fine, but the "Duplicate copies" button is the orphan.
- **The nav hints** (`hint` field of `SettingsSection`) and `settings-sections.ts` comment ("one section on screen at a time") will need rewriting; `tests/settings-sections.test.ts` pins the 12-id list.
- The four sections with the heaviest content to move are Compatibility (10 controls → 8 rule cards), Subtitles (18 controls → Actions), Metadata (9 controls split three ways), Output (15 controls split three ways).
- The Reset button resets everything but keeps `modeOverrides`; if Repair modes stays a separate section, its text should still say so.
- No section "absorbs nothing and is absorbed by nothing" — all 12 current sections are named in the table's Absorbs column (Languages, Compatibility, Checks & repairs, Transcoding → Rules; Subtitles, Metadata → Actions(+Connections); Output → Places/Rules; Services, Remote → Connections; FFmpeg → Advanced; Modes, Watch → unchanged). The only literal omission is Metadata's *non-key* half, which the spec places in Actions ("metadata provider preferences") but does not itemize.
