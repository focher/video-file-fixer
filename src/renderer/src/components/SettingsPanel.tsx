import { Fragment, useCallback, useEffect, useState } from 'react'
import type { AppSettings, ArtworkShape, EnvironmentInfo, ModeOverrides, RemoteCheck, RepairMode } from '@shared/types.js'
import { compareNames } from '@shared/natural-order.js'
import {
  CONNECTIONS,
  connectionConfigured,
  type ConnectionCheck,
  type ConnectionId
} from '@shared/connections.js'
import { languageName } from '@shared/languages.js'
import LanguagePicker from './LanguagePicker.js'
import { MODE_LABEL, resolveMode } from '@shared/mode.js'
import { RETENTION_CHOICES } from '@shared/backups.js'
import { MOST_COPIES_AT_ONCE } from '@shared/plex/copy-back.js'
import {
  SETTINGS_SECTIONS,
  sectionFrom,
  type SettingsSectionId
} from '@shared/settings-sections.js'
import { formatBytes, shortenPath } from '../format.js'
import { CHECK_MODULES, REPAIR_MODULES } from '@shared/plex/modules/registry.js'
import { isModuleEnabled, withModuleEnabled, type ModuleDescription, type ModuleSwitch } from '@shared/plex/modules/framework.js'
import { newUserModuleId, readUserModules } from '@shared/plex/modules/script/module.js'
import { LLM_ENGINES, llmEngine, type LlmModel } from '@shared/subtitles/llm.js'
import { ASR_SERVICES, asrService } from '@shared/subtitles/asr.js'
import { BAZARR_ID, OPENSUBTITLES_ID } from '@shared/subtitles/providers/index.js'
import { METADATA_PROVIDERS, TVDB_ID } from '@shared/metadata/providers/index.js'
import { savedOrder } from '@shared/metadata/order.js'
import { readCredential } from '@shared/tmdb.js'
import { isSetUp } from '@shared/metadata/credentials.js'
import { ARTWORK_SOURCES, ARTWORK_SOURCE_ORDER, type ArtworkSourceNeeds } from '@shared/plex/artwork-order.js'
import WhisperBuild from './WhisperBuild.js'
import WhisperModels from './WhisperModels.js'
import SourceOrderList, { type SourceRow } from './SourceOrderList.js'
import TvdbCredit from './TvdbCredit.js'
import {
  SUGGESTED_EPISODE_TEMPLATES,
  SUGGESTED_MOVIE_TEMPLATES,
  TEMPLATE_TOKENS,
  explainProblem,
  nameFor
} from '@shared/plex/naming.js'
import { parseScript } from '@shared/plex/modules/script/parse.js'
import { RULE_DIALS, rulesUsing } from '@shared/settings-homes.js'
import ModuleEditor, { NEW_RULE_TEMPLATE } from './ModuleEditor.js'

/** Where the chosen section is remembered between visits. */
const SECTION_KEY = 'videofilefixer.settingsSection'

interface FieldProps {
  label: string
  hint?: string
  children: React.ReactNode
  inline?: boolean
  /**
   * The `AppSettings` key this field reads and writes, left on the wrapper as
   * `data-setting` so a test can ask whether a given setting is on screen
   * without knowing what its label says.
   */
  setting?: keyof AppSettings
  /** A line under the control that is not part of it. */
  note?: React.ReactNode
  /**
   * The `id` of the control the label names. Only needed where two fields share
   * a label's words, or where nothing but the label says what the box is for.
   */
  htmlFor?: string
}

function Field({ label, hint, children, inline, setting, note, htmlFor }: FieldProps): React.JSX.Element {
  return (
    <div className="field" data-setting={setting}>
      <label htmlFor={htmlFor}>
        {label}
        {hint ? <span className="hint">{hint}</span> : null}
      </label>
      <div className={`control${inline ? ' inline' : ''}`}>{children}</div>
      {note}
    </div>
  )
}

/**
 * Several languages, added and removed one at a time.
 *
 * Nothing here needed one of these before — the fallback audio language is a
 * list in the settings and a single picker on screen, which is a loose end of
 * its own. A subtitle search genuinely wants more than one: somebody watching
 * a Russian film will take English or Russian subtitles and would rather see
 * both offered than search twice.
 */
function LanguageList({
  value,
  preferred,
  removeLabel,
  onChange
}: {
  value: readonly string[]
  /** Pinned to the top of the list to add from. */
  preferred?: readonly string[]
  /** What taking one off this particular list means, for a screen reader. */
  removeLabel: (language: string) => string
  onChange: (languages: string[]) => void
}): React.JSX.Element {
  return (
    <div className="language-list">
      {value.map((language) => (
        <span className="chip" key={language}>
          {languageName(language)}
          <button className="ghost" aria-label={removeLabel(language)} onClick={() => onChange(value.filter((entry) => entry !== language))}>
            ×
          </button>
        </span>
      ))}
      <LanguagePicker
        label="Add a language"
        value=""
        placeholder="Add a language…"
        preferred={preferred}
        omit={value}
        onChange={(language) => onChange([...value, language])}
      />
    </div>
  )
}

function LanguageSelect({
  value,
  preferred,
  label,
  onChange
}: {
  value: string
  preferred?: readonly string[]
  label?: string
  onChange: (value: string) => void
}): React.JSX.Element {
  return <LanguagePicker value={value} onChange={onChange} preferred={preferred} label={label} />
}

export interface SettingsPanelProps {
  settings: AppSettings
  environment?: EnvironmentInfo
  /** Per-file and per-folder mode overrides. */
  overrides: ModeOverrides
  onSetMode: (path: string, mode: RepairMode | null) => void
  /** Pick a folder and give it an override of its own. */
  onAddFolderOverride: () => void
  onChange: (patch: Partial<AppSettings>) => void
  onReset: () => void
  /** Pick a folder for one of the folder settings in Output or Watch folders. */
  onPickDirectory: (
    field: 'outputDirectory' | 'scratchDirectory' | 'intakeMoviesRoot' | 'intakeSeriesRoot' | 'intakeHoldFolder'
  ) => void
  /** Choose another folder to watch, and add it to the list. */
  onAddWatchFolder: () => void
  /**
   * Open this section instead of the remembered one.
   *
   * Sent by something elsewhere in the app that is pointing at a setting —
   * "Open Watch folders" on the arrivals tab — so the click lands on the
   * screen it named rather than wherever Settings was left last time.
   */
  openSection?: SettingsSectionId
  onPickBinary: (name: 'ffmpeg' | 'ffprobe' | 'whisper' | 'whisper-model') => void
  onRefreshEnvironment: () => void
  /** Find every backup under the library, confirm, and remove them. */
  onRemoveAllBackups: () => void
  onRemoveDuplicates: () => void
  /** A backup search or removal is under way. */
  removingBackups?: boolean
  removingDuplicates?: boolean
  /** False when there is no library to look in. */
  canRemoveBackups: boolean
  /**
   * Ask the translation endpoint what models it has.
   *
   * Through a prop rather than reached for directly, like everything else this
   * panel does to the machine: the panel decides what to show and the app
   * decides how to get it.
   */
  onDetectModels: () => Promise<LlmModel[] | { problem: string }>
}

export default function SettingsPanel(props: SettingsPanelProps): React.JSX.Element {
  // The chosen section is remembered: Settings is somewhere you come back to,
  // usually to the same place. A stored id from an older build, or one edited
  // by hand, names no section and falls back to the first rather than leaving
  // the pane empty.
  const [section, setSection] = useState<SettingsSectionId>(() => {
    try {
      return sectionFrom(localStorage.getItem(SECTION_KEY))
    } catch {
      return sectionFrom(undefined)
    }
  })

  // Keyed on the request rather than applied on every render, so choosing a
  // different section by hand afterwards is not undone by the next render.
  const asked = props.openSection
  useEffect(() => {
    if (asked) setSection(asked)
  }, [asked])

  const show = useCallback((id: SettingsSectionId): void => {
    setSection(id)
    try {
      localStorage.setItem(SECTION_KEY, id)
    } catch {
      /* a section that is not remembered is not worth an error */
    }
  }, [])

  return (
    <div className="settings">
      <nav className="settings-nav" aria-label="Settings sections">
        {SETTINGS_SECTIONS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            aria-selected={entry.id === section}
            onClick={() => show(entry.id)}
          >
            <span className="nav-label">{entry.label}</span>
            <span className="nav-hint">{entry.hint}</span>
          </button>
        ))}
        <span className="nav-spacer" />
        <button className="ghost nav-reset danger" onClick={props.onReset}>
          Reset all settings to defaults
        </button>
      </nav>

      <div className="settings-pane">
        {section === 'rules' ? <RulesSection {...props} /> : null}
        {section === 'actions' ? <ActionsSection {...props} /> : null}
        {section === 'modes' ? <ModesSection {...props} /> : null}
        {section === 'places' ? <PlacesSection {...props} /> : null}
        {section === 'connections' ? <ConnectionsSection {...props} /> : null}
        {section === 'watch' ? <WatchSection {...props} /> : null}
        {section === 'advanced' ? <AdvancedSection {...props} /> : null}
      </div>
    </div>
  )
}

/** A rule's name for the line that says another rule reads the same dial. */
function ruleTitle(id: string): string {
  return [...CHECK_MODULES, ...REPAIR_MODULES].find((module) => module.id === id)?.title ?? id
}

/**
 * For a dial more than one rule reads: which others. The same value is drawn on
 * each of those cards, so this says that editing it here edits it there rather
 * than leaving anyone to wonder whether the copies are separate.
 */
function alsoUsedBy(key: keyof AppSettings, moduleId: string): React.ReactNode {
  const others = rulesUsing(key)
    .filter((id) => id !== moduleId)
    .map(ruleTitle)
  if (others.length === 0) return null
  return (
    <p className="muted dial-shared">
      Also used by {others.join(', ')}. It is one setting: changing it here changes it there.
    </p>
  )
}

/** The control for one setting a rule reads, drawn on that rule's card. */
function RuleDial({
  setting,
  moduleId,
  panel
}: {
  setting: keyof AppSettings
  moduleId: string
  panel: SettingsPanelProps
}): React.JSX.Element | null {
  const { settings, environment } = panel
  const set = panel.onChange
  const note = alsoUsedBy(setting, moduleId)

  switch (setting) {
    case 'preferredSubtitleLanguage':
      return (
        <Field
          setting={setting}
          note={note}
          label="Preferred subtitle language"
          hint="Used when subtitles need to come up automatically."
        >
          <LanguageSelect
            label="Preferred subtitle language"
            preferred={settings.preferredLanguages}
            value={settings.preferredSubtitleLanguage}
            onChange={(value) => set({ preferredSubtitleLanguage: value })}
          />
        </Field>
      )
    case 'fallbackAudioLanguages':
      return (
        <Field
          setting={setting}
          note={note}
          label="Fallback audio language"
          hint="Used when no audio track matches the file’s primary language."
        >
          <LanguageSelect
            label="Fallback audio language"
            preferred={settings.preferredLanguages}
            value={settings.fallbackAudioLanguages[0] ?? 'eng'}
            onChange={(value) => set({ fallbackAudioLanguages: [value] })}
          />
        </Field>
      )
    case 'assumeUndefinedIs':
      return (
        <Field setting={setting} note={note} label="Treat untagged tracks as" hint="Written onto any track with no language tag.">
          <LanguageSelect
            label="Treat untagged tracks as"
            preferred={settings.preferredLanguages}
            value={settings.assumeUndefinedIs}
            onChange={(value) => set({ assumeUndefinedIs: value })}
          />
        </Field>
      )
    case 'preferForcedSubtitles':
      return (
        <Field
          setting={setting}
          note={note}
          label="Forced subtitles"
          inline
          hint="Auto-show signs/songs subtitles when the audio already matches."
        >
          <input
            type="checkbox"
            checked={settings.preferForcedSubtitles}
            onChange={(event) => set({ preferForcedSubtitles: event.target.checked })}
          />
          <span className="muted">Default the forced track in the preferred language</span>
        </Field>
      )
    case 'defaultSubtitleWhenForeignAudio':
      return (
        <Field
          setting={setting}
          note={note}
          label="Foreign-language audio"
          inline
          hint="When the audio is not in your preferred subtitle language."
        >
          <input
            type="checkbox"
            checked={settings.defaultSubtitleWhenForeignAudio}
            onChange={(event) => set({ defaultSubtitleWhenForeignAudio: event.target.checked })}
          />
          <span className="muted">Default a full subtitle track</span>
        </Field>
      )
    case 'avoidCommentaryAsDefault':
      return (
        <Field setting={setting} note={note} label="Commentary tracks" inline>
          <input
            type="checkbox"
            checked={settings.avoidCommentaryAsDefault}
            onChange={(event) => set({ avoidCommentaryAsDefault: event.target.checked })}
          />
          <span className="muted">Never mark a commentary or audio-description track as default</span>
        </Field>
      )
    case 'targetContainer':
      return (
        <Field
          setting={setting}
          note={note}
          label="Target container"
          hint="This is the last word. Asked for MP4, a track MP4 cannot store is re-encoded so the file can get there; asked for MKV, nothing is re-encoded to satisfy a container."
        >
          <select
            value={settings.targetContainer}
            onChange={(event) => set({ targetContainer: event.target.value as 'mp4' | 'mkv' })}
          >
            <option value="mp4">MP4 — direct plays on every client</option>
            <option value="mkv">MKV — keep the original container</option>
          </select>
          {settings.targetContainer === 'mp4' ? (
            <span className="muted">
              MP4 cannot hold TrueHD, DTS-HD MA or FLAC. Those tracks are re-encoded as AAC in place of
              themselves, which means the lossless original does not survive. Choose MKV to keep them.
            </span>
          ) : null}
        </Field>
      )
    case 'remuxMkvToMp4':
      return (
        <Field
          setting={setting}
          note={note}
          label="MKV files"
          inline
          hint="MKV forces a Direct Stream remux on browsers and some TVs."
        >
          <input
            type="checkbox"
            checked={settings.remuxMkvToMp4}
            onChange={(event) => set({ remuxMkvToMp4: event.target.checked })}
          />
          <span className="muted">Rewrap to MP4 when the streams allow it</span>
        </Field>
      )
    case 'allowHevc':
      return (
        <Field
          setting={setting}
          note={note}
          label="HEVC / H.265"
          inline
          hint="Untick this if any client is a browser or a streaming box older than about 2017, to be warned about HEVC files. It only warns and never re-encodes by itself, and it is independent of Preferred final encoding. Unticking it on an older settings file may already have set an H.264 target in Preferred final encoding; ticking it again does not undo that."
        >
          <input
            type="checkbox"
            checked={settings.allowHevc}
            onChange={(event) => set({ allowHevc: event.target.checked })}
          />
          <span className="muted">Do not warn about HEVC</span>
        </Field>
      )
    case 'preferredVideoEncoding':
      return (
        <Field
          setting={setting}
          note={note}
          label="Preferred final encoding"
          hint="The video codec a finished file should have. A file that does not match is always reported, but it is only re-encoded on a machine with a hardware encoder."
        >
          <select
            value={settings.preferredVideoEncoding}
            onChange={(event) =>
              set({ preferredVideoEncoding: event.target.value as AppSettings['preferredVideoEncoding'] })
            }
          >
            <option value="as-is">Leave as it is</option>
            <option value="h264">H.264</option>
            <option value="hevc">HEVC</option>
          </select>
        </Field>
      )
    case 'dolbyVision5':
      return (
        <Field
          setting={setting}
          note={note}
          label="Dolby Vision profile 5"
          hint="Profile 5 has no HDR10 base layer, so anything that cannot decode Dolby Vision shows it with skewed colours."
        >
          <select
            value={settings.dolbyVision5}
            onChange={(event) => set({ dolbyVision5: event.target.value as AppSettings['dolbyVision5'] })}
          >
            <option value="keep">Keep it — report it and leave the file alone</option>
            <option value="hdr10">Convert to HDR10 — re-encode, Dolby Vision is dropped</option>
          </select>
          {settings.dolbyVision5 === 'hdr10' && environment?.capabilities && !environment.capabilities.libplacebo ? (
            <span className="muted">
              This ffmpeg has no working libplacebo, so the conversion cannot run here. It needs a build with the
              filter and a Vulkan device for it to run on.
              {/*
                What the test run printed. The sentence above is the same on a
                build without the filter, on a machine without a driver, and
                on a probe that was asking wrongly; this is the only part that
                says which, and it is the part somebody can act on.
              */}
              {environment.capabilities.libplaceboWhy ? (
                <>
                  {' '}
                  The test run said: <span className="mono">{environment.capabilities.libplaceboWhy}</span>
                </>
              ) : null}
            </span>
          ) : null}
        </Field>
      )
    case 'dolbyVision7':
      return (
        <Field
          setting={setting}
          note={note}
          label="Dolby Vision profile 7"
          hint="The dual-layer form a UHD Blu-ray carries. Converting to 8.1 discards the enhancement layer and rewrites the metadata; the picture is copied, not re-encoded."
        >
          <select
            value={settings.dolbyVision7}
            onChange={(event) => set({ dolbyVision7: event.target.value as AppSettings['dolbyVision7'] })}
          >
            <option value="keep">Keep it — report it and leave the file alone</option>
            <option value="profile8">Convert to profile 8.1 — one pass, no re-encode</option>
          </select>
          {settings.dolbyVision7 === 'profile8' && environment && !environment.doviToolPath ? (
            <span className="muted">
              This needs dovi_tool, which is not available here — nothing in ffmpeg can rewrite a Dolby Vision
              RPU. Files will be reported and left alone until it is.
            </span>
          ) : settings.dolbyVision7 === 'profile8' ? (
            <span className="muted">
              Needs scratch space about the size of the film&rsquo;s video track while it runs. On a
              full-enhancement-layer disc the discarded layer carries real detail; on a minimum-enhancement-layer
              one it carries nothing the base layer does not already have.
            </span>
          ) : null}
        </Field>
      )
    case 'maxH264Level':
      return (
        <Field setting={setting} note={note} label="Maximum H.264 level" hint="Older Apple TVs, Rokus and smart TVs commonly cap at 4.1.">
          <select value={settings.maxH264Level} onChange={(event) => set({ maxH264Level: Number(event.target.value) })}>
            <option value={40}>Level 4.0</option>
            <option value={41}>Level 4.1</option>
            <option value={42}>Level 4.2</option>
            <option value={50}>Level 5.0</option>
            <option value={51}>Level 5.1</option>
            <option value={62}>Level 6.2 (no practical limit)</option>
          </select>
        </Field>
      )
    case 'maxHeight':
      return (
        <Field setting={setting} note={note} label="Maximum height" hint="Flag anything taller as likely to be downscaled server-side.">
          <select value={settings.maxHeight} onChange={(event) => set({ maxHeight: Number(event.target.value) })}>
            <option value={720}>720p</option>
            <option value={1080}>1080p</option>
            <option value={2160}>2160p (4K)</option>
            <option value={4320}>4320p (8K)</option>
          </select>
        </Field>
      )
    case 'compatibilityAudio':
      return (
        <Field
          setting={setting}
          note={note}
          label="Compatible audio"
          hint="What to do with a file where not one audio track plays everywhere. Only the offending tracks are ever encoded — the video is copied either way."
        >
          <select
            value={settings.compatibilityAudio}
            onChange={(event) => set({ compatibilityAudio: event.target.value as AppSettings['compatibilityAudio'] })}
          >
            <option value="add">Add an AAC track beside the originals, keeping them</option>
            <option value="replace">Replace the tracks with AAC — the originals are not kept</option>
            <option value="off">Neither — report it and leave the file alone</option>
          </select>
          {settings.compatibilityAudio === 'replace' ? (
            <span className="muted">
              A disc rip&rsquo;s lossless track is usually the reason the file is as large as it is, and replacing
              is how you lose it. &ldquo;Add&rdquo; costs one more track and keeps it.
            </span>
          ) : null}
          {settings.compatibilityAudio === 'off' ? (
            <span className="muted">
              Files like this will keep reporting as blocked, because nothing will be fixing them.
            </span>
          ) : null}
          {settings.targetContainer === 'mp4' ? (
            <span className="muted">
              This choice is about what clients can play, not about what the container can hold. With MP4 as the
              target, a track MP4 has nowhere to put is re-encoded whichever option is chosen here — including
              &ldquo;Neither&rdquo;.
            </span>
          ) : null}
        </Field>
      )
    case 'dropImageSubtitlesOnMp4':
      return (
        <Field setting={setting} note={note} label="Image subtitles" inline hint="PGS/VobSub cannot be stored in MP4 at all.">
          <input
            type="checkbox"
            checked={settings.dropImageSubtitlesOnMp4}
            onChange={(event) => set({ dropImageSubtitlesOnMp4: event.target.checked })}
          />
          <span className="muted">Drop PGS/VobSub tracks when writing MP4</span>
        </Field>
      )
    case 'movieTemplate':
      return <MovieTemplateField settings={settings} set={set} note={note} />
    case 'episodeTemplate':
      return <EpisodeTemplateField settings={settings} set={set} note={note} />
    case 'hardwareEncoder': {
      const encoderOptions: { value: AppSettings['hardwareEncoder']; label: string; available: boolean }[] = [
        { value: 'auto', label: 'Automatic', available: true },
        { value: 'nvenc', label: 'NVIDIA NVENC', available: environment?.capabilities?.nvenc ?? false },
        { value: 'qsv', label: 'Intel Quick Sync', available: environment?.capabilities?.qsv ?? false },
        { value: 'amf', label: 'AMD AMF', available: environment?.capabilities?.amf ?? false },
        {
          value: 'videotoolbox',
          label: 'Apple VideoToolbox',
          available: environment?.capabilities?.videotoolbox ?? false
        },
        { value: 'none', label: 'CPU only (libx264/libx265)', available: true }
      ]
      return (
        <Field
          setting={setting}
          note={note}
          label="Hardware encoder"
          hint="Hardware encoders are verified with a real test encode at startup, so a build that merely advertises one will not be offered here."
        >
          <select
            value={settings.hardwareEncoder}
            onChange={(event) => set({ hardwareEncoder: event.target.value as AppSettings['hardwareEncoder'] })}
          >
            {encoderOptions.map((option) => (
              <option key={option.value} value={option.value} disabled={!option.available}>
                {option.label}
                {option.available || option.value === 'auto' || option.value === 'none' ? '' : ' — not available here'}
              </option>
            ))}
          </select>
        </Field>
      )
    }
    case 'transcodeVideoCodec':
      return (
        <Field
          setting={setting}
          note={note}
          label="Re-encode to"
          hint="HEVC is about half the size at the same quality and is what every current client plays. Choose H.264 if anything on your network is old enough to need it."
        >
          <select
            value={settings.transcodeVideoCodec}
            onChange={(event) => set({ transcodeVideoCodec: event.target.value as 'h264' | 'hevc' })}
          >
            <option value="h264">H.264</option>
            <option value="hevc">HEVC (Main 10)</option>
          </select>
        </Field>
      )
    case 'videoQuality':
      return (
        <Field setting={setting} note={note} label="Re-encode quality" hint="Lower is better quality and a larger file. 21 is a good default.">
          <input
            type="number"
            min={14}
            max={34}
            value={settings.videoQuality}
            onChange={(event) => set({ videoQuality: Math.max(14, Math.min(34, Number(event.target.value) || 21)) })}
          />
        </Field>
      )
    case 'aacBitratePerChannel':
      return (
        <Field setting={setting} note={note} label="AAC bitrate per channel" hint="96 kbps per channel is transparent for most material.">
          <input
            type="number"
            min={48}
            max={256}
            step={16}
            value={settings.aacBitratePerChannel}
            onChange={(event) =>
              set({ aacBitratePerChannel: Math.max(48, Math.min(256, Number(event.target.value) || 96)) })
            }
          />
        </Field>
      )
    default:
      return null
  }
}

/**
 * Every dial a rule reads, for its card; nothing at all for a rule that reads none.
 *
 * "Reads none" is decided by what actually gets drawn, not by what the table
 * lists: a key `RuleDial` has no case for draws nothing, and counting it would
 * put a heading over an empty box. A test holds the two in step as well, so
 * that case is a failure rather than something quietly absent.
 */
function dialsFor(moduleId: string, panel: SettingsPanelProps): React.ReactNode {
  const keys = RULE_DIALS[moduleId] ?? []
  const drawn = keys.flatMap((key) => {
    const dial = RuleDial({ setting: key, moduleId, panel })
    return dial ? [<Fragment key={key}>{dial}</Fragment>] : []
  })
  if (drawn.length === 0) return undefined
  return (
    <>
      {drawn}
      {keys.includes('movieTemplate') || keys.includes('episodeTemplate') ? (
        <TemplateTokensNote settings={panel.settings} />
      ) : null}
    </>
  )
}

/**
 * One rule, with its own switch and its own explanation.
 *
 * The explanation is folded away rather than left out: the list is only useful
 * as a list if you can run your eye down it, and the prose is only useful when
 * you have stopped on one and want to know what turning it off would cost.
 *
 * Not a `<details>`, though it looks like one. The switch has to sit inside the
 * row, and a checkbox inside a `<summary>` cannot both toggle the rule and
 * leave the fold alone: suppressing the fold also suppresses the browser's own
 * tick, and the box ends up showing the opposite of what it controls. A button
 * beside the switch does the folding instead, and each does exactly one thing.
 */
function ModuleRow({
  module,
  enabled,
  reports,
  onToggle,
  onEdit,
  onDelete,
  problems,
  dials
}: {
  module: ModuleDescription
  enabled: boolean
  /** "Reports" for a check, "Fixes" for a repair — and what. */
  reports: { label: string; codes: readonly string[] }
  onToggle: (enabled: boolean) => void
  /** Only a rule the user wrote can be edited; a built-in one has nowhere to save to. */
  onEdit?: () => void
  onDelete?: () => void
  /** What is wrong with a hand-written rule, when something is. */
  problems?: { line: number; message: string }[]
  /**
   * The controls for the settings this rule reads, drawn at the foot of the
   * fold-out. Left out for a rule that reads none, which then draws nothing
   * here — no heading and no empty box.
   */
  dials?: React.ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const bodyId = `${module.id}-body`
  const broken = (problems?.length ?? 0) > 0

  return (
    <div className={`module${enabled && !broken ? '' : ' off'}`}>
      <div className="module-head">
        <input
          type="checkbox"
          checked={enabled}
          disabled={broken}
          aria-label={`${module.title} — ${enabled ? 'on' : 'off'}`}
          title={broken ? 'A rule that will not run cannot be switched on' : undefined}
          onChange={(event) => onToggle(event.target.checked)}
        />
        <button
          type="button"
          className="module-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((previous) => !previous)}
        >
          <span className="module-text">
            <span className="module-title">{module.title}</span>
            <span className="module-summary">{module.summary}</span>
          </span>
          {broken ? <span className="module-broken">Will not run</span> : null}
          <span className="module-state">{broken ? '' : enabled ? 'On' : 'Off'}</span>
          <span className="module-caret" aria-hidden="true">
            {open ? '▴' : '▾'}
          </span>
        </button>
        {onEdit ? (
          <button type="button" className="ghost module-action" onClick={onEdit}>
            Edit
          </button>
        ) : null}
        {onDelete ? (
          <button
            type="button"
            className="ghost module-action"
            onClick={() => {
              if (confirmingDelete) onDelete()
              else setConfirmingDelete(true)
            }}
            onBlur={() => setConfirmingDelete(false)}
          >
            {confirmingDelete ? 'Really delete?' : 'Delete'}
          </button>
        ) : null}
      </div>

      {open ? (
        <div className="module-body" id={bodyId}>
          {broken ? (
            <>
              <h4>This rule is not running</h4>
              <ul className="module-problems">
                {problems?.map((problem, index) => (
                  <li key={`${problem.line}-${index}`}>
                    Line {problem.line}: {problem.message}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <h4>What it does</h4>
          <p>{module.whatItDoes}</p>
          <h4>How it works</h4>
          <p>{module.howItWorks}</p>
          <h4>If you turn it off</h4>
          <p>{module.ifDisabled}</p>
          {dials ? (
            <div className="module-dials">
              <h4>What you can set</h4>
              {dials}
            </div>
          ) : null}
          {reports.codes.length > 0 ? (
            <p className="module-codes">
              <span className="module-codes-label">{reports.label}</span>
              {reports.codes.join(', ')}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export function RulesSection(props: SettingsPanelProps): React.JSX.Element {
  const { settings } = props
  const set = props.onChange

  // `undefined` means no editor is open; an entry with no id is a new rule.
  const [editing, setEditing] = useState<{ id?: string; script: string } | undefined>()

  const toggle = (module: ModuleSwitch, enabled: boolean): void => {
    set(withModuleEnabled(module, enabled, settings))
  }

  const userModules = readUserModules(settings)
  // Both kinds of "not running": switched off, and never switched on.
  const quiet = [...CHECK_MODULES, ...REPAIR_MODULES, ...userModules].filter(
    (module) => !isModuleEnabled(module, settings)
  )
  const offCount = quiet.length
  const total = CHECK_MODULES.length + REPAIR_MODULES.length + userModules.length

  const save = (script: string): void => {
    const list = [...settings.userModules]
    if (editing?.id) {
      const at = list.findIndex((record) => record.id === editing.id)
      // The id never changes with the script: it is what "switched off" is
      // remembered against, and renaming a rule should not switch it back on.
      if (at >= 0) list[at] = { ...list[at], script }
    } else {
      const name = parseScript(script).script?.name ?? 'rule'
      list.push({ id: newUserModuleId(name, list.map((record) => record.id)), script })
    }
    set({ userModules: list })
    setEditing(undefined)
  }

  const remove = (id: string): void => {
    set({
      userModules: settings.userModules.filter((record) => record.id !== id),
      // Nothing should be left behind pointing at a rule that is gone.
      disabledModules: settings.disabledModules.filter((entry) => entry !== id),
      enabledModules: settings.enabledModules.filter((entry) => entry !== id)
    })
  }

  return (
    <section>
      <h3>Rules</h3>
      <p className="section-hint">
        What makes a file correct, and the dials each rule uses. A rule&rsquo;s dials are on its own card — open the
        rule to see them — and a dial that two rules read is the same dial on both.
      </p>

      <h4 className="modules-heading">Languages every rule reads</h4>
      <Field
        setting="preferredLanguages"
        label="Preferred languages"
        hint="Put the languages you actually use at the top of every language list. Nothing else changes: what is tagged, defaulted and searched for is still decided by the settings that say so."
      >
        <LanguageList
          value={settings.preferredLanguages}
          removeLabel={(language) => `Stop putting ${languageName(language)} at the top of language lists`}
          onChange={(languages) => set({ preferredLanguages: languages })}
        />
      </Field>

      <Field
        setting="preferredAudioLanguage"
        label="Preferred audio language"
        hint="A file’s primary language is, in order: a language you set by hand on its video track, then the video track’s own tag. Only when neither is there is this language used, and then only if a tagged audio track (commentary left out) is in it. Otherwise the language most audio tracks share is used, then the first tagged audio track’s, then the setting for untagged audio. Every rule that asks what language a file is in reads the answer, so it is not on any one rule’s card."
      >
        <LanguageSelect
          label="Preferred audio language"
          preferred={settings.preferredLanguages}
          value={settings.preferredAudioLanguage}
          onChange={(value) => set({ preferredAudioLanguage: value })}
        />
      </Field>

      <h4 className="modules-heading">The rules</h4>
      <p className="section-hint">
        Every rule the app knows, one at a time. A <strong>check</strong> looks for one thing that can be wrong with a
        file; a <strong>repair</strong> does one thing about it. Open any of them to read what it looks for, how it
        decides, and what you give up by switching it off. Switching a check off means it is never reported; switching
        a repair off means the problem is still reported, but listed as something the app will not fix.
      </p>

      <div className="modules-actions">
        <span className="muted">
          {offCount === 0 ? 'Everything is on.' : `${offCount} not running — ${total - offCount} still on.`}
        </span>
        <span className="spacer" />
        <button
          className="ghost"
          disabled={offCount === 0 && settings.enabledModules.length === 0}
          onClick={() => set({ disabledModules: [], enabledModules: [] })}
        >
          Put them all back
        </button>
      </div>

      <div data-setting="userModules">
      <h4 className="modules-heading">Your own rules</h4>
      <p className="section-hint">
        Rules you write yourself, in a few lines each. They run after everything below and can report what they find
        and ask for a repair the app already has — they cannot invent a new way of writing a file.
      </p>
      {userModules.length > 0 ? (
        <div className="modules">
          {userModules.map((read) => (
            <ModuleRow
              key={read.id}
              module={
                read.module ?? {
                  id: read.id,
                  title: read.title,
                  summary: 'This rule has mistakes in it and is not running',
                  whatItDoes: 'Nothing, until the problems below are fixed.',
                  howItWorks: 'A rule that cannot be read is left out of the scan rather than guessed at.',
                  ifDisabled: 'It is already not running.'
                }
              }
              enabled={isModuleEnabled({ id: read.id }, settings) && read.problems.length === 0}
              problems={read.problems}
              reports={{ label: 'Reports', codes: read.module?.raises ?? [] }}
              onToggle={(enabled) => toggle({ id: read.id }, enabled)}
              onEdit={() => setEditing({ id: read.id, script: read.script })}
              onDelete={() => remove(read.id)}
            />
          ))}
        </div>
      ) : (
        <p className="muted modules-empty">You have not written any rules yet.</p>
      )}
      <div className="modules-actions">
        <button onClick={() => setEditing({ script: NEW_RULE_TEMPLATE })}>New rule</button>
      </div>
      </div>

      {/* Both lists write the same pair of settings: a switch lands in one or the other depending on the rule's default. */}
      <div data-setting="disabledModules">
      <div data-setting="enabledModules">
      <h4 className="modules-heading">Checks — what the app looks for</h4>
      <div className="modules">
        {CHECK_MODULES.map((module) => (
          <ModuleRow
            key={module.id}
            module={module}
            enabled={isModuleEnabled(module, settings)}
            reports={{ label: 'Reports', codes: module.raises }}
            onToggle={(enabled) => toggle(module, enabled)}
            dials={dialsFor(module.id, props)}
          />
        ))}
      </div>

      <h4 className="modules-heading">Repairs — what the app does about it</h4>
      <div className="modules">
        {REPAIR_MODULES.map((module) => (
          <ModuleRow
            key={module.id}
            module={module}
            enabled={isModuleEnabled(module, settings)}
            reports={{ label: 'Fixes', codes: module.answers }}
            onToggle={(enabled) => toggle(module, enabled)}
            dials={dialsFor(module.id, props)}
          />
        ))}
      </div>

      </div>
      </div>

      <p className="muted modules-footnote">
        The checks and repairs listed here ship with Video File Fixer. They can be switched off, but not edited or deleted — they
        are part of the app rather than part of your settings, so there would be nowhere to keep a change to one.
      </p>

      {editing ? (
        <ModuleEditor
          initialScript={editing.script}
          isNew={editing.id === undefined}
          onSave={save}
          onCancel={() => setEditing(undefined)}
        />
      ) : null}
    </section>
  )
}

/**
 * One service of one's own: an address and a key.
 *
 * The three are the same shape, so they are one component. The address is the
 * part that matters for more than convenience — a service is reachable at all
 * only because a field here names it, and the network layer reads that from
 * the saved settings rather than from whatever asked for the request.
 *
 * It does not carry the switch for using the service. Whether Bazarr is asked
 * for subtitles is `subtitleProvider`, which Actions draws with the guard and
 * the remedy text that belong to it; a second switch here would be a second
 * writer of one key, and the two would disagree about when it may be turned on.
 */
/**
 * The button that asks one service whether it answers, and what it said.
 *
 * Every connection gets one, because "the box has something in it" and "the
 * something works" are different facts and only the first was ever on this
 * screen. A key revoked last month, an address with a typo in the port, a
 * container that is not running: all of them read here as a service that is
 * set up, and all of them turn up later as a file that quietly did not get a
 * poster, three screens from the field that caused it.
 *
 * What it asks is `CONNECTIONS[id].asks`, shown as the tooltip rather than
 * left for somebody to wonder about — a button next to a paid service's key
 * ought to say what pressing it will do before it is pressed.
 *
 * The answer stays until it is asked again. A result that cleared itself
 * after a moment would be unreadable for the failures, which are the long
 * ones and the whole point; and a result left behind by an earlier key is not
 * a hazard, because the only thing that clears it is pressing the button.
 *
 * Disabled rather than hidden while there is nothing to test: a greyed button
 * beside an empty box says "this is how you will check it", where no button
 * says nothing at all. The sentence under the fields already explains what is
 * missing, so the tooltip does not repeat it.
 */
function TestConnection({ id, settings }: { id: ConnectionId; settings: AppSettings }): React.JSX.Element {
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<ConnectionCheck>()
  const ready = connectionConfigured(id, settings)

  const test = useCallback(async () => {
    setChecking(true)
    try {
      setResult(await window.videofilefixer.connections.test(id))
    } catch (error) {
      // The bridge already answers rather than throwing; this is the net
      // under that, because a diagnostic that fails silently is worse than
      // no diagnostic at all.
      setResult({ ok: false, detail: error instanceof Error ? error.message : String(error) })
    } finally {
      setChecking(false)
    }
  }, [id])

  return (
    <div className="connection-test" data-connection={id}>
      <button
        onClick={() => void test()}
        disabled={checking || !ready}
        title={ready ? CONNECTIONS[id].asks : `Fill in what ${CONNECTIONS[id].name} needs first`}
      >
        {checking ? 'Testing…' : 'Test'}
      </button>
      {result ? (
        <p className={result.ok ? 'connection-result ok' : 'connection-result bad'} role="status">
          <strong>{result.ok ? 'Works' : 'Did not work'}</strong> — {result.detail}
          {result.hint ? <span className="muted"> {result.hint}</span> : null}
        </p>
      ) : null}
    </div>
  )
}

function ServiceFields(props: {
  name: string
  hint: string
  where: string
  /** The port this service is usually on, so the example is its own. */
  example: string
  url: string
  apiKey: string
  urlSetting: keyof AppSettings
  apiKeySetting: keyof AppSettings
  onUrl: (value: string) => void
  onApiKey: (value: string) => void
  /** Which connection the Test button asks. */
  connection: ConnectionId
  settings: AppSettings
}): React.JSX.Element {
  const configured = props.url.trim() !== '' && props.apiKey.trim() !== ''

  return (
    <>
      <Field label={props.name} hint={props.hint} htmlFor={`${props.urlSetting}-input`}>
        <input
          type="url"
          id={`${props.urlSetting}-input`}
          aria-label={`${props.name} address`}
          data-setting={props.urlSetting}
          value={props.url}
          placeholder={props.example}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => props.onUrl(event.target.value)}
        />
        <input
          type="password"
          aria-label={`${props.name} API key`}
          data-setting={props.apiKeySetting}
          value={props.apiKey}
          placeholder="API key"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => props.onApiKey(event.target.value)}
        />
      </Field>
      <p className="section-hint">
        {configured
          ? props.where
          : `Both the address and the key are needed before ${props.name} can be asked anything. ${props.where}`}
      </p>
      <TestConnection id={props.connection} settings={props.settings} />
    </>
  )
}

/**
 * How to reach everything that is not this machine, and the keys for it.
 *
 * The services Video File Fixer asks, the accounts it signs in to, and the
 * remote host. Whether a service is asked, and in what order, is chosen under
 * Actions; this is only the address and the key that make it askable.
 */
// Exported on purpose, though nothing imports it: tests/lookup-order-ui.test.ts and
// tests/artwork-display.test.ts find this section in the source by the literal text
// `export function ConnectionsSection`. Making it local breaks them; do not tidy it.
export function ConnectionsSection(props: SettingsPanelProps): React.JSX.Element {
  const { settings } = props
  const set = props.onChange
  const credential = readCredential(settings.tmdbCredential)
  // Through `savedOrder`, as every other reader of this setting is: a
  // hand-edited `"namingOrder": 7` must not take the whole window down, and
  // the attribution below is decided by what this says.
  const namesFiles = savedOrder(settings.namingOrder)
  const engine = llmEngine(settings.translationEngine)
  const local = settings.transcriptionEngine === 'whisper-local'
  const speech = asrService(settings.transcriptionEngine)

  return (
    <section>
      <h3>Connections</h3>
      <p className="section-hint">
        If you run Radarr or Sonarr, they already know what every file in your library is — they put it there.
        That is a better answer than the one Video File Fixer gets by reading a title out of a file name, and it is
        why they are worth switching on under Actions, where you choose the order they are asked in. Bazarr is the same idea for subtitles: it already
        has your accounts, your languages and your scoring. Nothing here is required; without any of them,
        titles come from themoviedb.org and subtitles from OpenSubtitles.
      </p>

      <h4>Your library managers</h4>
      <ServiceFields
        name="Radarr"
        example="http://nas:7878"
        hint="Films. The address you open it at, and the key from Settings → General → Security inside Radarr."
        where="Radarr identifies a film by where the file is, so it is right even when the file name is not. Whether to ask it, and before or after what, is switched on under Actions."
        url={settings.radarrUrl}
        apiKey={settings.radarrApiKey}
        urlSetting="radarrUrl"
        apiKeySetting="radarrApiKey"
        onUrl={(radarrUrl) => set({ radarrUrl })}
        onApiKey={(radarrApiKey) => set({ radarrApiKey })}
        connection="radarr"
        settings={settings}
      />

      <ServiceFields
        name="Sonarr"
        example="http://nas:8989"
        hint="Series. The address you open it at, and the key from Settings → General → Security inside Sonarr."
        where="Sonarr knows which episode a file is because it imported it — which beats the numbers in the name whenever a release is numbered differently from the series itself. Whether to ask it, and before or after what, is switched on under Actions."
        url={settings.sonarrUrl}
        apiKey={settings.sonarrApiKey}
        urlSetting="sonarrUrl"
        apiKeySetting="sonarrApiKey"
        onUrl={(sonarrUrl) => set({ sonarrUrl })}
        onApiKey={(sonarrApiKey) => set({ sonarrApiKey })}
        connection="sonarr"
        settings={settings}
      />

      <ServiceFields
        name="Bazarr"
        example="http://nas:6767"
        hint="Subtitles. The address you open it at, and the key from Settings → General inside Bazarr."
        where="Asking Bazarr is asking every provider you have set up in it, under your own languages and scoring, instead of asking OpenSubtitles directly. It saves the subtitle into the film’s own folder and answers with nothing, so Video File Fixer waits for the file to appear and reads what actually arrived — up to a minute, and it says so if nothing does. Whether to ask it is chosen under Actions, in Find subtitles."
        url={settings.bazarrUrl}
        apiKey={settings.bazarrApiKey}
        urlSetting="bazarrUrl"
        apiKeySetting="bazarrApiKey"
        onUrl={(bazarrUrl) => set({ bazarrUrl })}
        onApiKey={(bazarrApiKey) => set({ bazarrApiKey })}
        connection="bazarr"
        settings={settings}
      />

      <p className="section-hint">
        Addresses typed here are the only outside addresses Video File Fixer will reach besides the ones built into
        it. They are read from your saved settings when a request is made, never passed in alongside one — so
        naming Radarr on one port does not let anything reach a different service on another.
      </p>

      <h4>Looking up titles and artwork</h4>
      <Field
        label="themoviedb.org"
        htmlFor="tmdb-credential"
        setting="tmdbCredential"
        hint="Your own, not one shipped with Video File Fixer. TMDB gives these away for the asking and asks that they not be passed around — which rules out putting one inside a program anybody can open."
      >
        <input
          type="password"
          id="tmdb-credential"
          aria-label="TMDB API key or read access token"
          value={settings.tmdbCredential}
          placeholder="API Key, or API Read Access Token"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => set({ tmdbCredential: event.target.value })}
        />
      </Field>

      <p className="section-hint">
        {credential === undefined
          ? 'Either of the two will do, and Video File Fixer works out which you pasted. Without one, everything on the metadata screen still works — you just fill it in yourself.'
          : credential.kind === 'token'
            ? 'That is a read access token, and it is sent as a header rather than in the address. Searching sends the title you typed and nothing else about the file.'
            : 'That is an API key, and it is sent in the address. Searching sends the title you typed and nothing else about the file.'}
      </p>
      <p className="section-hint">
        Both are free, on <code>themoviedb.org</code> → your account → Settings → API, where they are listed as
        <strong> API Key</strong> and <strong>API Read Access Token</strong>. Either works; you do not need both.
        Video File Fixer is not endorsed by or affiliated with TMDB.
      </p>
      <TestConnection id="tmdb" settings={settings} />

      <Field
        label="TheTVDB API key"
        htmlFor="tvdb-api-key"
        setting="tvdbApiKey"
        hint="Television, in depth: the episode’s own title, air date and summary, which is what a number read out of a file name usually gets wrong. Yours rather than one shipped inside this program, for the same reason as the key above — TheTVDB licenses by the revenue of whoever uses the key."
      >
        <input
          type="password"
          id="tvdb-api-key"
          value={settings.tvdbApiKey}
          placeholder="API Key"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => set({ tvdbApiKey: event.target.value })}
        />
      </Field>

      <Field
        label="TheTVDB subscriber PIN"
        htmlFor="tvdb-pin"
        setting="tvdbPin"
        hint="Only for a user-supported key, which is the kind that comes with a TheTVDB subscription. Leave it empty otherwise: an empty PIN is not the same as a blank one, and TheTVDB’s own instruction is to leave the field out of the sign-in entirely when there is none."
      >
        <input
          type="password"
          id="tvdb-pin"
          value={settings.tvdbPin}
          placeholder="Leave empty unless your key is user-supported"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => set({ tvdbPin: event.target.value })}
        />
      </Field>

      <p className="section-hint">
        A key is free to register at <code>thetvdb.com</code> → your account → API, under the revenue the project
        using it earns. Video File Fixer is not endorsed by or affiliated with TheTVDB.
      </p>
      <TestConnection id="tvdb" settings={settings} />

      {/*
        * The attribution, which is a licence term and not decoration.
        *
        * Written in `TvdbCredit`, shown wherever a TheTVDB answer is, and here
        * too because this is the screen somebody pastes the key on, so the
        * credit belongs beside the field. Under the same condition as in
        * Actions: only while TheTVDB is among the services that name files.
        */}
      {namesFiles.includes(TVDB_ID) ? <TvdbCredit className="section-hint" /> : null}

      <h4>Finding subtitles</h4>
      {settings.subtitleProvider === BAZARR_ID ? (
        <p className="section-hint">
          Subtitles are being looked for through <strong>Bazarr</strong>, set up above. These OpenSubtitles fields
          are kept and are not being used; turning Bazarr off under Actions brings them back into play.
        </p>
      ) : null}
      <Field
        label="OpenSubtitles API key"
        htmlFor="opensubtitles-key"
        setting="openSubtitlesKey"
        hint="Your own, like the TMDB one and for the same reason: they give these away for the asking and ask that they not be passed around, which rules out shipping one inside a program anybody can open."
      >
        <input
          type="password"
          id="opensubtitles-key"
          value={settings.openSubtitlesKey}
          placeholder="Api-Key from your consumer settings"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => set({ openSubtitlesKey: event.target.value })}
        />
      </Field>
      <Field
        label="OpenSubtitles username"
        htmlFor="opensubtitles-username"
        setting="openSubtitlesUsername"
        hint="Searching needs only the key. Downloading spends one of a daily allowance that belongs to an account, so it needs the account."
      >
        <input
          type="text"
          id="opensubtitles-username"
          value={settings.openSubtitlesUsername}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => set({ openSubtitlesUsername: event.target.value })}
        />
      </Field>
      <Field label="OpenSubtitles password" htmlFor="opensubtitles-password" setting="openSubtitlesPassword">
        <input
          type="password"
          id="opensubtitles-password"
          value={settings.openSubtitlesPassword}
          autoComplete="off"
          onChange={(event) => set({ openSubtitlesPassword: event.target.value })}
        />
      </Field>
      <p className="section-hint">
        Worth knowing before you type it: this goes into <code>settings.json</code> in the clear, like every other
        credential here, because Video File Fixer has no keychain integration. It is an account for downloading subtitles,
        which is about the lowest-value password there is — and it is still a password. Leave it empty and
        everything else here still works; only downloading needs it.
      </p>
      <TestConnection id="opensubtitles" settings={settings} />

      <h4>Writing subtitles from the audio</h4>
      <p className="section-hint">
        {local
          ? 'Whisper on this machine needs no key and nothing to pay for; its files are set under Advanced. The token below is for a hosted service, chosen under Actions.'
          : speech?.summary}
      </p>
      <Field
        label="Speech-to-text API token"
        htmlFor="transcription-token"
        setting="subtitleTranscriptionCredential"
        hint={local ? 'The engine chosen under Actions needs none.' : undefined}
      >
        <input
          type="password"
          id="transcription-token"
          value={settings.subtitleTranscriptionCredential}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => set({ subtitleTranscriptionCredential: event.target.value })}
        />
      </Field>
      {speech ? (
        <Field
          label="Speech-to-text endpoint"
          htmlFor="transcription-endpoint"
          setting="subtitleTranscriptionEndpoint"
          hint={`Blank uses ${speech.defaultEndpoint}. Whatever is here is an address Video File Fixer will talk to, and the only way to add one.`}
        >
          <input
            type="text"
            id="transcription-endpoint"
            value={settings.subtitleTranscriptionEndpoint}
            placeholder={speech.defaultEndpoint}
            spellCheck={false}
            onChange={(event) => set({ subtitleTranscriptionEndpoint: event.target.value })}
          />
        </Field>
      ) : null}
      <TestConnection id="transcription" settings={settings} />

      <h4>Translating subtitles</h4>
      <p className="section-hint">{engine?.summary}</p>
      <Field
        label="Translation API token"
        htmlFor="translation-token"
        setting="subtitleTranslationCredential"
        hint={engine?.needsKey ? undefined : 'The engine chosen under Actions needs none.'}
      >
        <input
          type="password"
          id="translation-token"
          value={settings.subtitleTranslationCredential}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => set({ subtitleTranslationCredential: event.target.value })}
        />
      </Field>
      {engine ? (
        <Field
          label="Translation endpoint"
          htmlFor="translation-endpoint"
          setting="subtitleTranslationEndpoint"
          hint={`Blank uses ${engine.defaultEndpoint}. Whatever is here is an address Video File Fixer will talk to, and the only way to add one.`}
        >
          <input
            type="text"
            id="translation-endpoint"
            value={settings.subtitleTranslationEndpoint}
            placeholder={engine.defaultEndpoint}
            spellCheck={false}
            onChange={(event) => set({ subtitleTranslationEndpoint: event.target.value })}
          />
        </Field>
      ) : null}
      <TestConnection id="translation" settings={settings} />

      <RemoteHost {...props} />
    </section>
  )
}

/**
 * What a row that is switched on but unfinished tells somebody to do.
 *
 * From what the source says it needs, never from its id: the version that
 * compared against `'tmdb'` sent every other provider to the wrong screen.
 *
 * One function for every card and both lists, because three ids are in both
 * lists — `tmdb`, `radarr` and `sonarr` each name a file and offer a picture —
 * and a service told one place in one list and another in the other would be
 * two answers about one thing. Every key and address lives in Connections, so
 * that is where a row that needs one points. "It needs nothing set up" is
 * reached only by the folder scan and Apple, the two sources with no credential
 * at all.
 *
 * Exported so that `tests/dom/source-order-list.test.tsx` can build the rows
 * this screen builds and read the sentence off a rendered row, rather than
 * matching the shape of this function in the source — which is the mistake
 * that folder exists to stop.
 */
export function whereToSetUp(needs: ArtworkSourceNeeds): string {
  if (needs === 'url-and-api-key') return 'Add its address and key under Connections.'
  if (needs === 'api-key') return 'Paste a key under Connections.'
  return 'It needs nothing set up.'
}

/**
 * What a card says when its engine needs a key that has not been given.
 *
 * Through `whereToSetUp`, so a missing key is told where to go in the words a
 * row in the order lists already uses, and not in a second set of its own.
 */
function missingKey(needs: ArtworkSourceNeeds): React.JSX.Element {
  return (
    <p className="section-hint problem" data-needs-connection>
      Not set up yet. {whereToSetUp(needs)}
    </p>
  )
}

/** One action, with the settings that say what it does by default. */
function ActionCard({
  id,
  title,
  children
}: {
  id: string
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="action-card" data-action={id}>
      <h4>{title}</h4>
      {children}
    </div>
  )
}

/**
 * Actions: what you can ask for on a file, and what each one does by default.
 *
 * One card per action. A card chooses an engine and its model and says how it
 * behaves; it does not hold the key the engine signs in with. Keys and
 * addresses are in Connections, and a card whose engine has none says so and
 * says where. The programs and files a local Whisper runs from are in Advanced.
 */
export function ActionsSection(props: SettingsPanelProps): React.JSX.Element {
  const { settings } = props
  const set = props.onChange
  const engine = llmEngine(settings.translationEngine)
  const local = settings.transcriptionEngine === 'whisper-local'
  const speech = asrService(settings.transcriptionEngine)
  const viaBazarr = settings.subtitleProvider === BAZARR_ID
  const bazarrReady = settings.bazarrUrl.trim() !== '' && settings.bazarrApiKey.trim() !== ''
  // Through `savedOrder`, as every other reader of this setting is: a
  // hand-edited `"namingOrder": 7` must not take the whole window down, and
  // the attribution below is decided by what this says.
  const namesFiles = savedOrder(settings.namingOrder)

  const namingRows: Record<string, SourceRow> = {}
  for (const provider of METADATA_PROVIDERS) {
    namingRows[provider.id] = {
      name: provider.name,
      hint: provider.summary,
      setUp: isSetUp(provider.id, settings),
      setUpAt: whereToSetUp(provider.needs)
    }
  }
  const artworkRows: Record<string, SourceRow> = {}
  for (const id of ARTWORK_SOURCE_ORDER) {
    artworkRows[id] = {
      name: ARTWORK_SOURCES[id].name,
      hint: ARTWORK_SOURCES[id].hint,
      setUp: isSetUp(id, settings),
      setUpAt: whereToSetUp(ARTWORK_SOURCES[id].needs)
    }
  }

  return (
    <section>
      <h3>Actions</h3>
      <p className="section-hint">
        Each of these is done per file, from the file’s own row. What is here is what it does when you do not say
        otherwise. Keys and addresses are in <strong>Connections</strong>.
      </p>

      <ActionCard id="find-subtitles" title="Find subtitles">
        <Field
          label="Look for subtitles in Bazarr instead"
          inline
          setting="subtitleProvider"
          hint="Bazarr already has your accounts, your languages and your scoring. Asking it is asking every provider you have set up in it, instead of asking OpenSubtitles directly."
        >
          <input
            type="checkbox"
            checked={viaBazarr}
            // Cannot be switched on before there is anywhere to ask. Left
            // enabled while it is already on, so a half-set-up Bazarr can
            // still be switched off.
            disabled={!viaBazarr && !bazarrReady}
            onChange={(event) => set({ subtitleProvider: event.target.checked ? BAZARR_ID : OPENSUBTITLES_ID })}
          />
          <span className="muted">Use Bazarr</span>
        </Field>
        {!viaBazarr && !bazarrReady ? (
          <p className="section-hint" data-bazarr-disabled>
            Bazarr needs its address and key before it can be asked anything. {whereToSetUp('url-and-api-key')}
          </p>
        ) : null}
        {viaBazarr
          ? bazarrReady
            ? null
            : missingKey('url-and-api-key')
          : settings.openSubtitlesKey.trim() === ''
            ? missingKey('api-key')
            : null}
        <Field
          label="Also look for"
          setting="subtitleSearchLanguages"
          hint="Over and above your preferred subtitle language, which is always included."
        >
          <LanguageList
            value={settings.subtitleSearchLanguages}
            preferred={settings.preferredLanguages}
            removeLabel={(language) => `Stop looking for ${languageName(language)} subtitles`}
            onChange={(languages) => set({ subtitleSearchLanguages: languages })}
          />
        </Field>
      </ActionCard>

      <ActionCard id="time-subtitles" title="Time subtitles">
        <Field
          label="Close enough, in milliseconds"
          setting="subtitleSyncToleranceMs"
          hint="A subtitle inside this much of the speech is left alone. Past about a quarter of a second a person starts to notice; inside it, rewriting the file is churn."
        >
          <input
            type="number"
            min={0}
            max={2000}
            step={50}
            value={settings.subtitleSyncToleranceMs}
            onChange={(event) =>
              set({ subtitleSyncToleranceMs: Math.max(0, Math.min(2000, Number(event.target.value) || 250)) })
            }
          />
        </Field>
      </ActionCard>

      <ActionCard id="write-subtitles" title="Write subtitles from the audio">
        <p className="section-hint">
          This is Whisper’s job, not a language model’s. Chat endpoints take text, and Ollama has no speech-to-text
          endpoint at all — so “local” here means a Whisper build on your own disk, and the hosted option is a speech
          endpoint, which is a different address from the chat endpoint translation uses, even at the same vendor.
        </p>
        <Field label="Transcribe with" setting="transcriptionEngine">
          <select
            value={settings.transcriptionEngine}
            onChange={(event) =>
              set({ transcriptionEngine: event.target.value as AppSettings['transcriptionEngine'] })
            }
          >
            <option value="whisper-local">Whisper, on this machine</option>
            {ASR_SERVICES.map((service) => (
              <option key={service.id} value={service.id}>
                {service.name}
              </option>
            ))}
          </select>
        </Field>
        <p className="section-hint">
          {local
            ? 'Nothing leaves this machine, and there is nothing to pay for. It is slow in proportion to how good a model you give it, and much faster on a graphics card.'
            : speech?.summary}
        </p>
        {local ? (
          <>
            <p className="section-hint" data-needs-advanced>
              It wants two files — whisper.cpp itself and a model. Where they are is set under <strong>Advanced</strong>.
            </p>
            <Field label="Threads" setting="whisperThreads" hint="0 lets Whisper decide, which is usually right.">
              <input
                type="number"
                min={0}
                max={64}
                value={settings.whisperThreads}
                onChange={(event) => set({ whisperThreads: Math.max(0, Math.min(64, Number(event.target.value) || 0)) })}
              />
            </Field>
          </>
        ) : (
          <>
            {settings.subtitleTranscriptionCredential.trim() === '' ? missingKey('api-key') : null}
            <Field
              label="Model"
              setting="subtitleTranscriptionModel"
              hint={`Blank uses ${speech?.defaultModel ?? 'the service’s default'}.`}
            >
              <input
                type="text"
                value={settings.subtitleTranscriptionModel}
                placeholder={speech?.defaultModel}
                spellCheck={false}
                onChange={(event) => set({ subtitleTranscriptionModel: event.target.value })}
              />
            </Field>
            <Field
              label="Audio per upload, in minutes"
              setting="transcriptionChunkMinutes"
              hint="A film goes up in pieces, cut at a silence rather than on the clock. Ten minutes fits inside the 25 MB these endpoints accept with room to spare."
            >
              <input
                type="number"
                min={1}
                max={13}
                value={settings.transcriptionChunkMinutes}
                onChange={(event) =>
                  set({ transcriptionChunkMinutes: Math.max(1, Math.min(13, Number(event.target.value) || 10)) })
                }
              />
            </Field>
            <p className="section-hint">
              A hosted endpoint has to be sent the audio, so this needs the film on this machine. With a remote host
              switched on, use a local Whisper instead.
            </p>
          </>
        )}
      </ActionCard>

      <ActionCard id="translate-subtitles" title="Translate subtitles">
        <p className="section-hint">
          This is where a language model belongs, and it is genuinely good at it. Whisper can also translate to
          English by itself in one pass, without any of this — that choice is on the subtitle screen, per file,
          because the two produce different results and which is better depends on the film.
        </p>
        <Field label="Translate with" setting="translationEngine">
          <select
            value={settings.translationEngine}
            onChange={(event) => set({ translationEngine: event.target.value as AppSettings['translationEngine'] })}
          >
            {LLM_ENGINES.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </select>
        </Field>
        <p className="section-hint">{engine?.summary}</p>
        {engine?.needsKey && settings.subtitleTranslationCredential.trim() === '' ? missingKey('api-key') : null}
        <ModelField
          settings={settings}
          defaultModel={engine?.defaultModel}
          onDetect={props.onDetectModels}
          onChange={(model) => set({ subtitleTranslationModel: model })}
        />
        <Field
          label="Lines per request"
          setting="translationBatchSize"
          hint="Forty is about two minutes of film — long enough that a scene holds together in one request, which is what makes pronouns and register come out right, and short enough that a request to redo is cheap."
        >
          <input
            type="number"
            min={5}
            max={200}
            value={settings.translationBatchSize}
            onChange={(event) =>
              set({ translationBatchSize: Math.max(5, Math.min(200, Number(event.target.value) || 40)) })
            }
          />
        </Field>
      </ActionCard>

      <ActionCard id="look-up-metadata" title="Look up metadata">
        <p className="section-hint">
          Changing what a file says about itself is done per file, from <strong>Edit metadata</strong> on any row.
          Here you choose who names a file and where its artwork comes from.
        </p>
        <Field
          label="Who names a file"
          setting="namingOrder"
          hint="Ticked services are asked about a file from the top down, and the first to know it wins. Put the one you trust most first; a service that does not know the file is skipped, not treated as a failure."
        >
          <SourceOrderList
            value={settings.namingOrder}
            registry={METADATA_PROVIDERS.map((provider) => provider.id)}
            rows={namingRows}
            onChange={(namingOrder) => set({ namingOrder })}
          />
        </Field>

        {/*
          * The attribution, which is a licence term and not decoration.
          *
          * Written in `TvdbCredit` and shown here as well as on every screen
          * that displays a TheTVDB answer — see the note on that component for
          * why a desktop program does not get the about-page concession. It
          * stays with the naming list, the row that offers TheTVDB, because no
          * metadata is shown on this screen: there is no match to ask.
          */}
        {namesFiles.includes(TVDB_ID) ? <TvdbCredit className="section-hint" /> : null}

        <Field
          label="Artwork"
          inline
          setting="artwork"
          hint="Switches the automatic search for artwork on or off. Where it looks, and in what order, is the list below. The search leaves a file that already has artwork alone unless you ask for it to be replaced. A picture you paste in yourself on a file’s metadata screen is not held back by this setting."
        >
          <input
            type="checkbox"
            checked={settings.artwork}
            onChange={(event) => set({ artwork: event.target.checked })}
          />
          <span className="muted">Give files artwork</span>
        </Field>

        <Field
          label="Shape to fetch"
          setting="artworkShape"
          hint="Applies to fetched images only. Artwork copied from a neighbouring file keeps whatever shape that neighbour has, so a folder stays consistent. Poster is the shape Plex cuts its tiles for; wide gets letterboxed there. It is the shape asked for, not a promise: each service is offered the choice and the nearest it has is taken, which for a tall poster is around 2:3 from some and noticeably taller from others."
        >
          <select
            value={settings.artworkShape}
            disabled={!settings.artwork}
            onChange={(event) => set({ artworkShape: event.target.value as ArtworkShape })}
          >
            <option value="poster">Poster (tall)</option>
            <option value="wide">Wide (16:9)</option>
          </select>
        </Field>

        <Field
          label="Where artwork comes from"
          setting="artworkOrder"
          hint="Ticked places are tried from the top down, and the first with a picture for the file is used. Files next door keeps a folder looking alike; the catalogues can answer for a file with nothing beside it to copy; Radarr and Sonarr answer for what is already in your library. It all works without a key: what a key — or a library manager’s address and key — adds is one more place to look."
        >
          <SourceOrderList
            value={settings.artworkOrder}
            registry={ARTWORK_SOURCE_ORDER}
            rows={artworkRows}
            disabled={!settings.artwork}
            onChange={(artworkOrder) => set({ artworkOrder })}
          />
        </Field>

        {/*
          * Where Apple's pictures come from, said beside the list that offers them.
          *
          * Not a licence term, and not written as one. For Apple the code knows
          * only that this program reaches the catalogue service with no key and no
          * account, so nothing the code knows obliges a notice. The reason for it is
          * smaller and still enough: a person looking at a picture should be able to
          * find out where it came from, and the disclaimer is true.
          *
          * Unconditional, rather than hung off the order, because a condition that
          * happens to be false is how an attribution goes missing, and this one
          * costs a line.
          */}
        <p className="section-hint">
          Pictures from Apple TV come from Apple’s catalogue service. Video File Fixer is not endorsed by or affiliated with
          Apple.
        </p>
      </ActionCard>
    </section>
  )
}

/**
 * The model to translate with, and a way to find out what there is.
 *
 * Typing a model name is guessing. A local Ollama knows exactly what it has
 * pulled, and the subtitle screen could already ask it — but only from the
 * subtitle screen, which is the wrong place to be configuring anything. So the
 * question is asked here, where the answer is used, and the field becomes a
 * list of what is actually installed.
 *
 * The text box stays. The endpoint may be down, a model may be pulled after
 * this was last asked, and a name typed by hand has to keep working.
 */
function ModelField({
  settings,
  defaultModel,
  onDetect,
  onChange
}: {
  settings: AppSettings
  defaultModel?: string
  onDetect: () => Promise<LlmModel[] | { problem: string }>
  onChange: (model: string) => void
}): React.JSX.Element {
  const [state, setState] = useState<
    { kind: 'idle' } | { kind: 'looking' } | { kind: 'found'; models: LlmModel[] } | { kind: 'failed'; problem: string }
  >({ kind: 'idle' })

  const detect = (): void => {
    setState({ kind: 'looking' })
    void onDetect().then((answer) => {
      if ('problem' in answer) return setState({ kind: 'failed', problem: answer.problem })
      if (answer.length === 0) {
        return setState({
          kind: 'failed',
          problem: 'That endpoint answered, and has no models pulled. `ollama pull llama3.1` gives it one.'
        })
      }
      setState({ kind: 'found', models: answer })
      // Nothing chosen yet, so take the first rather than leaving a list up
      // with the box still empty.
      if (settings.subtitleTranslationModel.trim() === '') onChange(answer[0].id)
    })
  }

  return (
    <>
      <Field
        label="Model"
        setting="subtitleTranslationModel"
        hint={
          settings.translationEngine === 'ollama'
            ? 'Detect asks this Ollama what it has pulled.'
            : `Blank uses ${defaultModel ?? ''}.`
        }
      >
        <div className="model-field">
          {state.kind === 'found' ? (
            <select value={settings.subtitleTranslationModel} onChange={(event) => onChange(event.target.value)}>
              {/* A model named by hand that this endpoint does not have is
                  still shown, rather than silently becoming another one. */}
              {state.models.every((model) => model.id !== settings.subtitleTranslationModel) &&
              settings.subtitleTranslationModel.trim() !== '' ? (
                <option value={settings.subtitleTranslationModel}>
                  {settings.subtitleTranslationModel} (not on this endpoint)
                </option>
              ) : null}
              {state.models.map((model) => (
                <option key={model.id} value={model.id}>
                  {describeModel(model)}
                </option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              value={settings.subtitleTranslationModel}
              placeholder={defaultModel}
              spellCheck={false}
              onChange={(event) => onChange(event.target.value)}
            />
          )}
          <button onClick={detect} disabled={state.kind === 'looking'}>
            {state.kind === 'looking' ? 'Asking…' : 'Detect'}
          </button>
          {state.kind === 'found' ? (
            <button className="ghost" onClick={() => setState({ kind: 'idle' })} title="Type a model name instead">
              Type it
            </button>
          ) : null}
        </div>
      </Field>
      {state.kind === 'failed' ? <p className="section-hint problem">{state.problem}</p> : null}
      {state.kind === 'found' ? (
        <p className="section-hint">
          {state.models.length} model{state.models.length === 1 ? '' : 's'} on this endpoint.
        </p>
      ) : null}
    </>
  )
}

/** A model as a line: its name, and what is worth knowing about it. */
function describeModel(model: LlmModel): string {
  const bits = [model.label ?? model.id]
  if (model.parameters) bits.push(model.parameters)
  if (model.quantisation) bits.push(model.quantisation)
  if (model.sizeBytes) bits.push(formatBytes(model.sizeBytes))
  return bits.join(' · ')
}

function ModesSection(props: SettingsPanelProps): React.JSX.Element {
  const { settings } = props
  const set = props.onChange

  // Longest paths last would put a nested folder above its parent; sorting by
  // path keeps a folder and the entries inside it together.
  const overrideKeys = Object.keys(props.overrides).sort(compareNames)

  /** What a path would fall back to if its own override were removed. */
  const inheritedFor = (path: string): RepairMode => {
    const rest = { ...props.overrides }
    delete rest[path]
    return resolveMode(path, rest, settings.defaultMode).mode
  }

  return (
    <section>
      <h3>Repair modes</h3>
      <p className="section-hint">
        What a repair is allowed to do. A folder listed below sets the mode for everything under it, and a file or a
        nested folder with its own entry wins over it — which is what lets a whole folder force-transcode while one
        episode inside it stays report-only. Individual files are easier to set from the library: open a row’s
        details.
      </p>

      <Field label="Default mode" setting="defaultMode" hint="Used by any file with no setting of its own, and no overridden folder above it.">
        <select value={settings.defaultMode} onChange={(event) => set({ defaultMode: event.target.value as RepairMode })}>
          <option value="report">Report only — never write</option>
          <option value="safe-remux">Safe remux — lossless fixes, flag the rest</option>
          <option value="force-transcode">Force transcode — re-encode when needed</option>
        </select>
      </Field>


      {overrideKeys.length === 0 ? (
        <div className="muted" style={{ marginBottom: 12 }}>
          Nothing is overridden — every file repairs in <strong>{MODE_LABEL[settings.defaultMode]}</strong>.
        </div>
      ) : (
        <div className="overrides">
          {overrideKeys.map((path) => (
            <div className="override-row" key={path}>
              <code className="override-path" title={path}>
                {shortenPath(path, 3)}
              </code>
              <select
                value={props.overrides[path]}
                onChange={(event) => props.onSetMode(path, event.target.value as RepairMode)}
              >
                <option value="report">Report only</option>
                <option value="safe-remux">Safe remux</option>
                <option value="force-transcode">Force transcode</option>
              </select>
              <button
                className="ghost"
                onClick={() => props.onSetMode(path, null)}
                title={`Remove this override — ${path} goes back to ${MODE_LABEL[inheritedFor(path)]}`}
                aria-label={`Remove the override on ${path}`}
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      )}

      <div style={{ marginTop: 12 }}>
        <button onClick={props.onAddFolderOverride}>Add folder…</button>
      </div>
    </section>
  )
}

/**
 * One naming pattern, with a worked example under it.
 *
 * A pattern is written blind otherwise: the fields are invented by this app,
 * the tags come out of the file, and nothing on screen would say which of the
 * two was wrong until a folder had been renamed. So the example is live, and
 * the second line is always a file that is *missing* something — because the
 * rule that matters is the one about what happens then.
 */
function TemplateField({
  setting,
  note,
  label,
  hint,
  placeholder,
  value,
  presets,
  full,
  short,
  shortNote,
  onChange
}: {
  setting: keyof AppSettings
  note?: React.ReactNode
  label: string
  hint: string
  placeholder: string
  value: string
  presets: readonly { template: string; label: string }[]
  /** A file with everything, for the first example. */
  full: Record<string, string>
  /** The same file missing one field, for the second. */
  short: Record<string, string>
  shortNote: string
  onChange: (template: string) => void
}): React.JSX.Element {
  const preview = nameFor(value, full, 'The.Source.Name.1080p')
  const lacking = nameFor(value, short, 'The.Source.Name.1080p')

  return (
    <Field label={label} hint={hint} setting={setting} note={note}>
      <input
        type="text"
        value={value}
        placeholder={placeholder}
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
      />
      <div className="template-presets">
        {presets.map((preset) => (
          <button key={preset.template} className="ghost" title={preset.label} onClick={() => onChange(preset.template)}>
            {preset.template}
          </button>
        ))}
        {value === '' ? null : (
          <button className="ghost" onClick={() => onChange('')}>
            Clear
          </button>
        )}
      </div>

      {value.trim() === '' ? null : (
        <div className="template-preview">
          {preview.problem ? (
            <p className="metadata-problem">{explainProblem(preview.problem)}</p>
          ) : (
            <>
              <p className="block-note">
                Written as <strong className="mono">{preview.stem}</strong>
              </p>
              <p className="block-note">
                {lacking.problem
                  ? `${shortNote} keeps the name it has.`
                  : `${shortNote} would be written as ${lacking.stem}`}
              </p>
            </>
          )}
        </div>
      )}
    </Field>
  )
}

/**
 * The two naming patterns, one component each.
 *
 * Two of them because the two kinds of file have never been named the same
 * way, and one pattern covering both would decline to use itself on half a
 * library — an episode has no release year and a film has no season.
 */
function MovieTemplateField({
  settings,
  set,
  note
}: {
  settings: AppSettings
  set: (patch: Partial<AppSettings>) => void
  note?: React.ReactNode
}): React.JSX.Element {
  return (
    <TemplateField
      setting="movieTemplate"
      note={note}
      label="Name films"
      hint="Leave empty to keep the name each file already has."
      placeholder="{title} ({year})"
      value={settings.movieTemplate}
      presets={SUGGESTED_MOVIE_TEMPLATES}
      full={{ title: 'Casino Royale', date: '2006-11-14', genre: 'Action' }}
      short={{ title: 'Casino Royale' }}
      shortNote="The same film with no release date"
      onChange={(movieTemplate) => set({ movieTemplate })}
    />
  )
}

function EpisodeTemplateField({
  settings,
  set,
  note
}: {
  settings: AppSettings
  set: (patch: Partial<AppSettings>) => void
  note?: React.ReactNode
}): React.JSX.Element {
  return (
    <TemplateField
      setting="episodeTemplate"
      note={note}
      label="Name episodes"
      hint="Used for any file whose tags or name say which season and episode it is."
      placeholder="{show} - S{season}E{episode} - {title}"
      value={settings.episodeTemplate}
      presets={SUGGESTED_EPISODE_TEMPLATES}
      full={{
        title: 'Ozymandias',
        show: 'Breaking Bad',
        season_number: '5',
        episode_id: '14',
        date: '2013-09-15'
      }}
      short={{ show: 'Breaking Bad', season_number: '5', episode_id: '14' }}
      shortNote="The same episode with no name of its own"
      onChange={(episodeTemplate) => set({ episodeTemplate })}
    />
  )
}

/** The fields a pattern may use, shown once there is a pattern to use them in. */
function TemplateTokensNote({ settings }: { settings: AppSettings }): React.JSX.Element | null {
  if (settings.movieTemplate.trim() === '' && settings.episodeTemplate.trim() === '') return null
  return (
    <p className="section-hint">
      Fields: {TEMPLATE_TOKENS.map((token) => `{${token.key}}`).join(' ')} — a file missing any field you use keeps the
      name it has, so nothing is ever written as half a title.
    </p>
  )
}

/**
 * How many finished repairs are copied back at once.
 *
 * One at a time is the safe default and was the only behaviour: two writes to
 * one disk make it seek between two streams, and two transfers over one share
 * split the upstream in half. But a single stream does not fill every link —
 * a fast share with a round trip worth speaking of sits half idle while one
 * copy waits for acknowledgements — and on those, two copies finish sooner
 * than two in turn.
 *
 * Which one a library is cannot be settled from here, so this says what it
 * does and leaves the number alone: the queue measures what each width
 * actually carried and offers the better one while the copies are running.
 */
function CopyBackField({
  settings,
  set
}: {
  settings: AppSettings
  set: (patch: Partial<AppSettings>) => void
}): React.JSX.Element {
  // A copy belongs to a repair, so there can never be more copies at once
  // than files at once — a higher number here would never be reached.
  const ceiling = Math.max(1, Math.min(MOST_COPIES_AT_ONCE, settings.concurrency))
  const asked = Math.max(1, Math.min(ceiling, settings.copyBackAtOnce))

  return (
    <>
      <Field
        label="Copy several back at once"
        setting="copyBackParallel"
        inline
        hint="Leave this off unless the queue says otherwise. It watches what the link carries at each setting and offers the faster one while files are copying."
      >
        <input
          type="checkbox"
          checked={settings.copyBackParallel}
          onChange={(event) => set({ copyBackParallel: event.target.checked })}
        />
        <span className="muted">
          {settings.copyBackParallel
            ? `Up to ${asked} at a time`
            : 'One at a time — the next copy waits for the one before it'}
        </span>
      </Field>

      {settings.copyBackParallel ? (
        <Field
          label="How many at once"
          setting="copyBackAtOnce"
          hint={`At most ${ceiling} — how many files are worked on at once; raise Files at once first for more. The temp folder then holds up to ${ceiling + asked} films, because a repair that is copying lets another file start being read.`}
        >
          <input
            type="number"
            min={1}
            max={ceiling}
            value={asked}
            onChange={(event) =>
              set({ copyBackAtOnce: Math.max(1, Math.min(ceiling, Number(event.target.value) || 1)) })
            }
          />
        </Field>
      ) : null}
    </>
  )
}

/**
 * The scratch folder: write here first, then copy the finished file across.
 *
 * It is the one Output setting that is a performance choice rather than a
 * filing one, and it is only ever worth making when the destination is slow.
 * So the field says what the app will actually do with it, step by step —
 * the order matters, and it is the order that makes it safe.
 */
function ScratchFolderField({
  settings,
  set,
  onPick
}: {
  settings: AppSettings
  set: (patch: Partial<AppSettings>) => void
  onPick: () => void
}): React.JSX.Element {
  const chosen = settings.scratchDirectory.trim()
  return (
    <>
      <Field
        label="Write through a temp folder"
        setting="scratchDirectory"
        hint="For a library on a network share. Point this at a fast local disk and the share sees one sequential copy instead of a whole mux."
      >
        <div className="control inline">
          <input
            type="text"
            value={settings.scratchDirectory}
            readOnly
            placeholder="Off — written straight to the destination"
          />
          <button onClick={onPick}>Choose…</button>
          {chosen.length > 0 ? <button onClick={() => set({ scratchDirectory: '' })}>Turn off</button> : null}
        </div>
      </Field>

      {chosen.length > 0 ? (
        <>
          <p className="section-hint">
            Every repair is done there from start to finish, and the file only leaves once it has passed. It is
            moved if the destination is on the same disk and copied if it is not, then checked, and only then is the
            original moved aside — so a promotion that fails costs nothing but the attempt. The backup is kept or
            removed exactly as the settings below say. Arrivals stage here too.
            {settings.remoteEnabled
              ? ' It is also ignored while a remote host is in use: the work already runs where the files are.'
              : ''}
          </p>
          <CopyBackField settings={settings} set={set} />
        </>
      ) : null}
    </>
  )
}

function PlacesSection(props: SettingsPanelProps): React.JSX.Element {
  const { settings } = props
  const set = props.onChange

  return (
    <section>
      <h3>Places</h3>
      <p className="section-hint">
        Where a repaired file goes, what becomes of the original, and the temporary copy a slow share is
        written through. What a file is called is set by the naming rules under <strong>Rules</strong>.
      </p>

      <h4>Where repaired files go</h4>
      <Field label="Write repaired files" setting="outputPlacement">
        <select
          value={settings.outputPlacement}
          onChange={(event) => set({ outputPlacement: event.target.value as AppSettings['outputPlacement'] })}
        >
          <option value="sibling">Beside the original, with a suffix</option>
          <option value="in-place">Replace the original</option>
          <option value="output-dir">Into a separate folder</option>
        </select>
      </Field>

      {settings.outputPlacement === 'sibling' ? (
        <Field label="Filename suffix" setting="outputSuffix">
          <input
            type="text"
            value={settings.outputSuffix}
            onChange={(event) => set({ outputSuffix: event.target.value })}
          />
        </Field>
      ) : null}

      {settings.outputPlacement === 'output-dir' ? (
        <Field label="Output folder" setting="outputDirectory" hint="The source folder structure is mirrored inside it.">
          <div className="control inline">
            <input type="text" value={settings.outputDirectory} readOnly placeholder="Not set" />
            <button onClick={() => props.onPickDirectory('outputDirectory')}>Choose…</button>
          </div>
        </Field>
      ) : null}

      <ScratchFolderField settings={settings} set={set} onPick={() => props.onPickDirectory('scratchDirectory')} />

      <Field
        label="MP4 extension"
        setting="mp4Extension"
        hint="An .m4v file is an MP4 — Apple's name for one with video in it. Plex plays either."
      >
        <select
          value={settings.mp4Extension}
          onChange={(event) => set({ mp4Extension: event.target.value as AppSettings['mp4Extension'] })}
        >
          <option value="keep">Keep what the file has — .mp4 for anything else</option>
          <option value="mp4">Always .mp4</option>
          <option value="m4v">Always .m4v</option>
        </select>
      </Field>

      <h4>Originals and backups</h4>
      <Field
        label="Originals"
        setting="keepBackups"
        inline
        hint={`Moved to a "${'.videofilefixer-backups'}" folder beside the file rather than deleted.`}
      >
        <input
          type="checkbox"
          checked={settings.keepBackups}
          onChange={(event) => set({ keepBackups: event.target.checked })}
        />
        <span className="muted">Keep a backup when replacing a file</span>
      </Field>

      <Field
        label="Delete backups after"
        setting="backupRetentionDays"
        hint="Long enough to notice a repair that went wrong. Backups are full-size copies, so they add up."
      >
        <select
          value={String(settings.backupRetentionDays)}
          disabled={!settings.keepBackups}
          onChange={(event) => set({ backupRetentionDays: Number(event.target.value) })}
        >
          {/* A value set by hand still shows, rather than reading as "Never". */}
          {RETENTION_CHOICES.some((choice) => choice.days === settings.backupRetentionDays) ? null : (
            <option value={String(settings.backupRetentionDays)}>{settings.backupRetentionDays} days</option>
          )}
          {RETENTION_CHOICES.map((choice) => (
            <option key={choice.days} value={String(choice.days)}>
              {choice.label}
            </option>
          ))}
        </select>
      </Field>

      <h4>Clearing up</h4>
      <Field label="Backups on disk" hint="Every backup folder under the scanned library, including old ones.">
        <button
          className="danger"
          onClick={props.onRemoveAllBackups}
          disabled={!props.canRemoveBackups || props.removingBackups}
        >
          {props.removingBackups ? 'Working…' : 'Remove all backups…'}
        </button>
      </Field>

      <Field
        label="Duplicate copies"
        hint="A second copy of a film in the library folder itself — Film (2) beside Film. The copy that stays is read back first."
      >
        <button
          className="danger"
          onClick={props.onRemoveDuplicates}
          disabled={!props.canRemoveBackups || props.removingDuplicates}
        >
          {props.removingDuplicates ? 'Working…' : 'Remove duplicate copies…'}
        </button>
      </Field>
    </section>
  )
}

/**
 * Watch folders — the one part of this app that acts on its own.
 *
 * Laid out in the order the questions actually arise: switch it on, say what
 * to watch, say where things go, and only then the two dials about when a
 * file counts as finished. The explanations are longer here than anywhere
 * else in Settings on purpose — everything on this screen happens while
 * nobody is looking, and a setting whose effect is invisible has to say what
 * it will do before it does it.
 */
function WatchSection(props: SettingsPanelProps): React.JSX.Element {
  const { settings } = props
  const set = props.onChange
  const folders = settings.intakeWatchFolders
  const noRoots = settings.intakeMoviesRoot.trim() === '' && settings.intakeSeriesRoot.trim() === ''

  return (
    <section>
      <h3>Watch folders</h3>
      <p className="section-hint">
        Take what a download client drops in a folder, convert it to an m4v, tag it, name it and file it away —
        without being asked. It runs only while Video File Fixer is open.
      </p>

      <Field
        setting="intakeEnabled"
        label="Watching"
        inline
        hint="Nothing is read, converted or written until this is on."
      >
        <input
          type="checkbox"
          checked={settings.intakeEnabled}
          onChange={(event) => set({ intakeEnabled: event.target.checked })}
        />
        <span className="muted">Watch these folders and process what arrives</span>
      </Field>

      {settings.intakeEnabled && (folders.length === 0 || noRoots) ? (
        <p className="settings-warn">
          {folders.length === 0
            ? 'Nothing is being watched yet — add a folder below.'
            : 'No library folder is set, so everything that arrives will be held rather than filed.'}
        </p>
      ) : null}

      <Field setting="intakeWatchFolders" label="Folders to watch" hint="Where your download client finishes files. Read only — nothing in them is moved, renamed or deleted.">
        <div className="watch-folders">
          {folders.length === 0 ? <p className="block-note">None yet.</p> : null}
          {folders.map((folder) => (
            <div className="watch-folder" key={folder}>
              <span className="mono" title={folder}>
                {folder}
              </span>
              <button
                onClick={() => set({ intakeWatchFolders: folders.filter((one) => one !== folder) })}
                aria-label={`Stop watching ${folder}`}
              >
                Remove
              </button>
            </div>
          ))}
          <button onClick={props.onAddWatchFolder}>Add a folder…</button>
        </div>
      </Field>

      <Field setting="intakeMoviesRoot" label="Films go in" hint="A folder per film underneath, named the same as the film, which is what Plex asks for.">
        <div className="control inline">
          <input type="text" value={settings.intakeMoviesRoot} readOnly placeholder="Not set" />
          <button onClick={() => props.onPickDirectory('intakeMoviesRoot')}>Choose…</button>
        </div>
      </Field>

      <Field setting="intakeSeriesRoot" label="Series go in" hint="A folder per series, then Season 01, Season 02 — and Specials for season zero.">
        <div className="control inline">
          <input type="text" value={settings.intakeSeriesRoot} readOnly placeholder="Not set" />
          <button onClick={() => props.onPickDirectory('intakeSeriesRoot')}>Choose…</button>
        </div>
      </Field>

      <Field
        setting="intakeHoldFolder"
        label="Hold folder"
        hint={`Where a file that fails the rules is parked. Empty puts it in a "${'.videofilefixer-hold'}" folder under the library root it would have gone to, which costs a rename rather than a copy.`}
      >
        <div className="control inline">
          <input type="text" value={settings.intakeHoldFolder} readOnly placeholder="Beside the library" />
          <button onClick={() => props.onPickDirectory('intakeHoldFolder')}>Choose…</button>
          {settings.intakeHoldFolder.trim() !== '' ? (
            <button onClick={() => set({ intakeHoldFolder: '' })}>Clear</button>
          ) : null}
        </div>
      </Field>

      <p className="section-hint">
        Arrivals are named by the patterns under <strong>Rules</strong>, the same ones a repair uses — so a
        file is called the same thing however it reached the library. A file whose pattern cannot be filled in
        is held rather than filed under a name nobody can read.
      </p>

      <Field
        setting="intakeMode"
        label="Conversion"
        hint="Safe remux holds anything that would need its video re-encoded, rather than spending hours on it unattended."
      >
        <select
          value={settings.intakeMode}
          onChange={(event) => set({ intakeMode: event.target.value as AppSettings['intakeMode'] })}
        >
          <option value="safe-remux">Lossless only — hold anything that needs a re-encode</option>
          <option value="force-transcode">Re-encode when a remux will not do it</option>
        </select>
      </Field>

      <Field setting="intakePollSeconds" label="Check every" hint="How often the folders and the Radarr/Sonarr queues are read.">
        <div className="control inline">
          <input
            type="number"
            min={5}
            max={3600}
            value={settings.intakePollSeconds}
            onChange={(event) => set({ intakePollSeconds: Number(event.target.value) })}
          />
          <span className="muted">seconds</span>
        </div>
      </Field>

      <Field
        setting="intakeTakeUnclaimed"
        label="Files nobody claimed"
        inline
        hint="Radarr and Sonarr saying a download is finished is a statement and is acted on at once. This is the fallback for anything they have never heard of."
      >
        <input
          type="checkbox"
          checked={settings.intakeTakeUnclaimed}
          onChange={(event) => set({ intakeTakeUnclaimed: event.target.checked })}
        />
        <span className="muted">Take them once they have stopped changing</span>
      </Field>

      {settings.intakeTakeUnclaimed ? (
        <Field setting="intakeQuietSeconds" label="Quiet period" hint="How long an unclaimed file must hold still — same size, same timestamp — before it counts as finished.">
          <div className="control inline">
            <input
              type="number"
              min={0}
              max={3600}
              value={settings.intakeQuietSeconds}
              onChange={(event) => set({ intakeQuietSeconds: Number(event.target.value) })}
            />
            <span className="muted">seconds</span>
          </div>
        </Field>
      ) : null}

      <DismissRules {...props} />
    </section>
  )
}

/**
 * Programmes something else already deals with.
 *
 * A watch folder is shared, and a nightly talk show that a script of your own
 * renames and files is not this app's work — but it lands in the same folder,
 * and every night it was offered, looked up and left for somebody to dismiss
 * by hand. The decision is about the programme, so it is written once.
 *
 * Deliberately plain text rather than a pattern language: these are typed by
 * somebody who knows what the show is called, and the matching reads them as
 * words, so the separators a tracker chose never come into it.
 */
function DismissRules(props: SettingsPanelProps): React.JSX.Element {
  const { settings } = props
  const set = props.onChange
  const rules = settings.intakeDismissPatterns

  const change = (index: number, value: string): void => {
    set({ intakeDismissPatterns: rules.map((one, at) => (at === index ? value : one)) })
  }

  return (
    <Field
      setting="intakeDismissPatterns"
      label="Dismiss on sight"
      hint="Anything whose path contains one of these is dismissed as it is found and left exactly where it is. Matched as words, so “The Daily Show” catches “The.Daily.Show.2026.12.19”."
    >
      <div className="watch-folders">
        {rules.length === 0 ? <p className="block-note">None — everything that arrives is offered.</p> : null}
        {rules.map((rule, index) => (
          // By position: these are edited as they are typed, and two rows
          // holding the same half-typed text would otherwise share a key and
          // swap the caret between them.
          <div className="watch-folder" key={index}>
            <input
              type="text"
              value={rule}
              placeholder="The Daily Show"
              aria-label={`Dismiss anything matching, rule ${index + 1}`}
              onChange={(event) => change(index, event.target.value)}
            />
            <button
              onClick={() => set({ intakeDismissPatterns: rules.filter((_, at) => at !== index) })}
              aria-label={`Stop dismissing ${rule.trim() || `rule ${index + 1}`}`}
            >
              Remove
            </button>
          </div>
        ))}
        <button onClick={() => set({ intakeDismissPatterns: [...rules, ''] })}>Add a name…</button>
      </div>
    </Field>
  )
}

/**
 * The binaries on this machine, what is scanned, and how hard it works.
 *
 * Nothing here is a choice about a file: it is what the machine has, and how
 * much of it Video File Fixer may use. The Whisper installer and model fetcher
 * sit beside the two paths they fill in, because "Settings → Advanced can
 * install a build and fetch a model" is what the rest of the app tells people.
 */
function AdvancedSection(props: SettingsPanelProps): React.JSX.Element {
  const { settings, environment } = props
  const set = props.onChange

  return (
    <section>
      <h3>Advanced</h3>
      <h4>Programs on this machine</h4>
      <p className="section-hint">
        {environment?.ready
          ? environment.ffmpegVersion ?? 'Found and working.'
          : environment?.problem ?? 'Looking for ffmpeg…'}
      </p>
      {environment?.ready ? (
        <p className="section-hint">
          {environment.qtFaststartPath ? (
            <>
              qt-faststart: <span className="mono">{environment.qtFaststartPath}</span> — used when moving the MP4
              index is the whole repair, which takes one pass instead of two.
            </>
          ) : (
            'qt-faststart not found — files that only need their MP4 index moved are remuxed by ffmpeg instead.'
          )}
        </p>
      ) : null}

      {settings.remoteEnabled && environment?.remote ? (
        <p className="section-hint">
          These are the binaries on <strong>this</strong> machine. Scans and repairs are running on{' '}
          <strong>{environment.remote.host}</strong>, which has its own pair — set those under Connections.
        </p>
      ) : null}

      <Field label="ffmpeg" setting="ffmpegPath" hint="Leave blank to use the bundled copy, or whatever is on PATH.">
        <div className="control inline">
          <input
            type="text"
            value={settings.ffmpegPath}
            placeholder={environment?.ffmpegPath ?? 'not found'}
            onChange={(event) => set({ ffmpegPath: event.target.value })}
          />
          <button onClick={() => props.onPickBinary('ffmpeg')}>Choose…</button>
        </div>
      </Field>

      <Field label="ffprobe" setting="ffprobePath">
        <div className="control inline">
          <input
            type="text"
            value={settings.ffprobePath}
            placeholder={environment?.ffprobePath ?? 'not found'}
            onChange={(event) => set({ ffprobePath: event.target.value })}
          />
          <button onClick={() => props.onPickBinary('ffprobe')}>Choose…</button>
        </div>
      </Field>

      <Field label="Detected encoders">
        <div>
          <div className="muted mono">
            {environment?.capabilities?.available.length
              ? environment.capabilities.available.join(', ')
              : 'none detected — transcodes will use the CPU'}
          </div>
          <button style={{ marginTop: 8 }} onClick={props.onRefreshEnvironment}>
            Re-detect
          </button>
        </div>
      </Field>

      {settings.transcriptionEngine === 'whisper-local' ? (
        <>
        <h4>Whisper, on this machine</h4>
        <p className="section-hint">
          Used when subtitles are written from the audio with Whisper on this machine, chosen under Actions. It wants
          two files — whisper.cpp itself and a model — and Video File Fixer will fetch both. Nothing leaves this
          machine, and nothing is installed system-wide.
        </p>
        <Field
          label="Build"
          hint="whisper.cpp itself, downloaded and unpacked into Video File Fixer’s own folder."
        >
          <WhisperBuild binaryPath={settings.whisperPath} onChoose={(path) => set({ whisperPath: path })} />
        </Field>
        <Field
          label="Whisper binary"
          setting="whisperPath"
          hint="Where the chosen build is. Fill this in by hand to use a whisper-cli of your own; empty means whichever one Video File Fixer found."
        >
          <input
            type="text"
            value={settings.whisperPath}
            placeholder="/usr/local/bin/whisper-cli"
            spellCheck={false}
            onChange={(event) => set({ whisperPath: event.target.value })}
          />
          <button onClick={() => props.onPickBinary('whisper')}>Choose…</button>
        </Field>
        <Field
          label="Model"
          hint="Nothing installs one of these, so Video File Fixer will fetch it. The large models are markedly better at accents and at names, and markedly slower."
        >
          <WhisperModels modelPath={settings.whisperModelPath} onChoose={(path) => set({ whisperModelPath: path })} />
        </Field>
        <Field
          label="Model file"
          setting="whisperModelPath"
          hint="Where the chosen model is. Fill this in by hand if you keep your models somewhere of your own."
        >
          <input
            type="text"
            value={settings.whisperModelPath}
            placeholder="ggml-large-v3-turbo-q5_0.bin"
            spellCheck={false}
            onChange={(event) => set({ whisperModelPath: event.target.value })}
          />
          <button onClick={() => props.onPickBinary('whisper-model')}>Choose…</button>
        </Field>
        </>
      ) : null}

      <h4>Scanning</h4>
      <Field label="File extensions" setting="mediaExtensions" hint="Comma-separated. Only these are scanned.">
        <input
          type="text"
          value={settings.mediaExtensions.join(', ')}
          onChange={(event) =>
            set({
              mediaExtensions: event.target.value
                .split(',')
                .map((part) => part.trim().replace(/^\./, '').toLowerCase())
                .filter(Boolean)
            })
          }
        />
      </Field>

      <Field label="Files at once" setting="concurrency" hint="Higher values saturate a slow disk or network share.">
        <input
          type="number"
          min={1}
          max={8}
          value={settings.concurrency}
          onChange={(event) => set({ concurrency: Math.max(1, Math.min(8, Number(event.target.value) || 1)) })}
        />
      </Field>

      <Field label="Scan subfolders" setting="recursive" inline>
        <input
          type="checkbox"
          checked={settings.recursive}
          onChange={(event) => set({ recursive: event.target.checked })}
        />
        <span className="muted">Walk into subfolders when a folder is scanned</span>
      </Field>
    </section>
  )
}

/**
 * Running the work on the machine that holds the files.
 *
 * The test button is the important part of this section: SSH has many ways to
 * not work, and each of them has a different fix. Rather than a red cross, the
 * check reports what answered — platform, both binaries with their versions,
 * and every utility the repair flow shells out to — so "it says no" is never
 * the whole message.
 */
function RemoteHost({ settings, environment, onChange }: SettingsPanelProps): React.JSX.Element {
  const [check, setCheck] = useState<RemoteCheck>()
  const [testing, setTesting] = useState(false)
  const [trusting, setTrusting] = useState(false)

  const asFailure = useCallback(
    (error: unknown): RemoteCheck => ({
      ok: false,
      host: settings.remoteHost,
      missing: [],
      found: [],
      problem: error instanceof Error ? error.message : String(error)
    }),
    [settings.remoteHost]
  )

  const test = useCallback(async () => {
    setTesting(true)
    try {
      setCheck(await window.videofilefixer.remote.check())
    } catch (error) {
      setCheck(asFailure(error))
    } finally {
      setTesting(false)
    }
  }, [asFailure])

  // Answering SSH's first-connection question: the key is recorded and the
  // connection tested again in one step, because the only reason to record it
  // is to get past this.
  const trust = useCallback(async () => {
    setTrusting(true)
    try {
      // The fingerprints on screen go with the request: what gets recorded is
      // the key that was looked at, not whatever answers a moment later.
      setCheck(await window.videofilefixer.remote.trustHost(check?.fingerprints ?? []))
    } catch (error) {
      setCheck(asFailure(error))
    } finally {
      setTrusting(false)
    }
  }, [asFailure, check])

  return (
    <div data-block="remote-host">
      <h4>Remote host</h4>
      <p className="section-hint">
        Run ffprobe and ffmpeg on the machine that holds the files, over SSH. A remux copies every byte: across a
        mounted share that is two network trips per byte, and on the machine itself it is one local copy. Video File Fixer
        uses your own <code>ssh</code>, so your keys, your <code>~/.ssh/config</code> and your known hosts apply — and
        it never asks for a password, so key-based login has to work on its own.
      </p>

      <Field label="Host" setting="remoteHost" hint="user@host, or a Host alias from your ssh config.">
        <div className="control inline">
          <input
            type="text"
            value={settings.remoteHost}
            placeholder="plex@nas.local"
            spellCheck={false}
            onChange={(event) => onChange({ remoteHost: event.target.value })}
          />
          <button onClick={() => void test()} disabled={testing || !settings.remoteHost.trim()}>
            {testing ? 'Testing…' : 'Test connection'}
          </button>
        </div>
      </Field>

      <Field label="Use a remote host" setting="remoteEnabled" hint="Scans and repairs run there instead of here.">
        <label className={`toggle${settings.remoteEnabled ? ' on' : ''}`}>
          <input
            type="checkbox"
            checked={settings.remoteEnabled}
            disabled={!settings.remoteHost.trim()}
            onChange={(event) => onChange({ remoteEnabled: event.target.checked })}
          />
          <span className="switch" aria-hidden="true" />
          {settings.remoteEnabled ? `On — ${settings.remoteHost}` : 'Off — everything runs on this machine'}
        </label>
      </Field>

      {settings.remoteHost.trim() ? (
        <>
          <Field label="Port" setting="remotePort" hint="Leave at 0 to use whatever ssh would.">
            <input
              type="number"
              min={0}
              max={65535}
              value={settings.remotePort}
              onChange={(event) => onChange({ remotePort: Math.max(0, Math.min(65535, Number(event.target.value) || 0)) })}
            />
          </Field>

          <Field
            label="Private key"
            setting="remoteKeyPath"
            hint="Blank uses your agent and ssh's usual identities, which is what most setups want."
          >
            <div className="control inline">
              <input
                type="text"
                value={settings.remoteKeyPath}
                placeholder="~/.ssh/id_ed25519"
                spellCheck={false}
                onChange={(event) => onChange({ remoteKeyPath: event.target.value })}
              />
              <button
                onClick={() => {
                  void (async () => {
                    const path = await window.videofilefixer.remote.pickKeyFile()
                    if (path) onChange({ remoteKeyPath: path })
                  })()
                }}
              >
                Choose…
              </button>
              {settings.remoteKeyPath ? (
                <button className="ghost" onClick={() => onChange({ remoteKeyPath: '' })}>
                  Clear
                </button>
              ) : null}
            </div>
          </Field>

          <Field
            label="Default folder"
            setting="remoteDefaultPath"
            hint="Where Browse opens. Blank starts in the account's home folder, which is rarely the library."
          >
            <input
              type="text"
              value={settings.remoteDefaultPath}
              placeholder="/mnt/media"
              spellCheck={false}
              onChange={(event) => onChange({ remoteDefaultPath: event.target.value })}
            />
          </Field>

          <Field label="Remote ffmpeg" setting="remoteFfmpegPath" hint="Blank means whatever is on the remote PATH.">
            <input
              type="text"
              value={settings.remoteFfmpegPath}
              placeholder={check?.ffmpegPath ?? '/usr/bin/ffmpeg'}
              spellCheck={false}
              onChange={(event) => onChange({ remoteFfmpegPath: event.target.value })}
            />
          </Field>

          <Field label="Remote ffprobe" setting="remoteFfprobePath">
            <input
              type="text"
              value={settings.remoteFfprobePath}
              placeholder={check?.ffprobePath ?? '/usr/bin/ffprobe'}
              spellCheck={false}
              onChange={(event) => onChange({ remoteFfprobePath: event.target.value })}
            />
          </Field>
        </>
      ) : null}

      {check ? <CheckReport check={check} onTrust={() => void trust()} trusting={trusting} /> : null}

      {settings.remoteEnabled && environment?.remote ? (
        <p className="section-hint">
          Scans and repairs are running on <strong>{environment.remote.host}</strong>
          {environment.remote.platform ? ` (${environment.remote.platform})` : ''}. Editing an MP4 header in place is
          only done on this machine; a remote repair always rewrites the file.
        </p>
      ) : null}
    </div>
  )
}

function CheckReport({
  check,
  onTrust,
  trusting
}: {
  check: RemoteCheck
  onTrust: () => void
  trusting: boolean
}): React.JSX.Element {
  return (
    <div className={`remote-check${check.ok ? ' ok' : ' bad'}`}>
      <div className="title">
        <span className={`badge ${check.ok ? 'ok' : check.hostKeyUnknown ? 'warn' : 'fail'}`}>
          {check.ok ? 'ready' : check.hostKeyUnknown ? 'new host' : 'not ready'}
        </span>
        {check.host}
        {check.platform ? <span className="muted"> · {check.platform}</span> : null}
      </div>
      {check.problem ? <div className="detail-text">{check.problem}</div> : null}
      {check.hint ? <div className="detail-text hint-line">{check.hint}</div> : null}

      {check.fingerprints && check.fingerprints.length > 0 ? (
        <div className="fingerprints">
          {check.fingerprints.map((key) => (
            <div key={key.fingerprint} className="mono">
              <span className="muted">{key.type}</span> {key.fingerprint}
            </div>
          ))}
        </div>
      ) : null}

      {check.hostKeyUnknown ? (
        <div>
          <button className="primary" onClick={onTrust} disabled={trusting} style={{ marginTop: 6 }}>
            {trusting ? 'Trusting…' : 'Trust this host'}
          </button>
          <div className="muted" style={{ marginTop: 6 }}>
            This writes the key above to <code>~/.ssh/known_hosts</code> — the same thing typing “yes” at an ssh prompt
            does. Only do it if the fingerprint matches the machine you mean.
          </div>
        </div>
      ) : null}
      {check.ffmpegVersion ? <div className="muted mono">{check.ffmpegVersion}</div> : null}
      {check.ffprobeVersion ? <div className="muted mono">{check.ffprobeVersion}</div> : null}
      {check.ffmpegPath ? (
        <div className="muted mono">
          {check.ffmpegPath} · {check.ffprobePath}
        </div>
      ) : null}
      {check.found.length > 0 ? (
        <div className="muted">
          utilities: {check.found.join(', ')}
          {check.missing.length > 0 ? ` — missing ${check.missing.join(', ')}` : ''}
        </div>
      ) : null}
    </div>
  )
}
