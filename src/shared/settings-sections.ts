/**
 * The sections Settings is split into.
 *
 * Settings used to be one long scroll: every section stacked, with the remote
 * host somewhere in the middle. Anything that changed how tall that column was
 * — toggling the remote host, which adds and removes fields — moved everything
 * under it, and the page could end up scrolled past its own content. One
 * section on screen at a time removes the problem rather than papering over it,
 * and it means the fields on screen are the ones the chosen section is about.
 *
 * The list lives here, away from the component, so the remembered choice can be
 * checked against it: an id from an older build, or from a storage value that
 * has been edited by hand, must not leave the pane empty.
 */

export type SettingsSectionId =
  | 'rules'
  | 'actions'
  | 'modes'
  | 'places'
  | 'connections'
  | 'watch'
  | 'advanced'

export interface SettingsSection {
  id: SettingsSectionId
  /** The entry in the list on the left. */
  label: string
  /** One line under the label; the section's own heading repeats on the right. */
  hint: string
}

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: 'rules', label: 'Rules', hint: 'What makes a file correct, and the dials each rule uses' },
  { id: 'actions', label: 'Actions', hint: 'What you can ask for on a file, and what it does by default' },
  { id: 'modes', label: 'Repair modes', hint: 'What a repair may do, per folder and file' },
  { id: 'places', label: 'Places', hint: 'Where repaired files, originals and temporary copies go' },
  { id: 'connections', label: 'Connections', hint: 'Services, keys and the remote host' },
  { id: 'watch', label: 'Watch folders', hint: 'Take new downloads, convert them, and file them away' },
  { id: 'advanced', label: 'Advanced', hint: 'Binaries, extensions, and how hard this machine works' }
]

export const DEFAULT_SETTINGS_SECTION: SettingsSectionId = SETTINGS_SECTIONS[0].id

/**
 * Where each of the twelve sections a build up to 0.8.13 could remember now
 * lives. `modes` and `watch` survive unchanged, so the exact-id check finds
 * them and they are not listed here.
 */
export const MOVED: Readonly<Record<string, SettingsSectionId>> = {
  languages: 'rules',
  compatibility: 'rules',
  modules: 'rules',
  transcoding: 'rules',
  metadata: 'actions',
  subtitles: 'actions',
  output: 'places',
  services: 'connections',
  remote: 'connections',
  ffmpeg: 'advanced'
}

/**
 * The remembered section: the id itself, or where an older build's section
 * went, or the first section when it names nothing that exists.
 */
export function sectionFrom(stored: string | null | undefined): SettingsSectionId {
  const match = SETTINGS_SECTIONS.find((section) => section.id === stored)
  if (match) return match.id
  if (stored != null && Object.prototype.hasOwnProperty.call(MOVED, stored)) return MOVED[stored]
  return DEFAULT_SETTINGS_SECTION
}
