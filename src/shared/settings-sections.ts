/**
 * The seven sections Settings is split into, and why these seven.
 *
 * Settings used to be one long scroll, and then twelve sections that had grown
 * by accretion: a control lived wherever it was added. Seven is what is left
 * when a section is named for the question somebody arrives with rather than
 * for the feature that happened to need a setting:
 *
 * - Rules — what makes a file correct. The checks and repairs, the languages
 *   they read, the naming patterns, and the dial each rule uses on its own card.
 * - Actions — what you can ask for on a file (find, time, write, translate,
 *   look up), and what each does by default.
 * - Repair modes — what a repair may do, per folder and file.
 * - Places — where repaired files, originals and temporary copies go.
 * - Connections — every key, address and account, and the remote host.
 * - Watch folders — the one part that acts unattended.
 * - Advanced — binaries, extensions, and how hard this machine works.
 *
 * The line that keeps them apart: a rule says what is right, an action does
 * something about one file, and a connection is only the means of asking. A
 * key is therefore never on an action's card, and the engine an action uses is
 * never on a connection. `settings-homes.ts` names the section every setting
 * lives in; a test fails if a control is missing from it.
 *
 * One section shows at a time. Anything that changed how tall the column was —
 * toggling the remote host, which adds and removes fields — used to move
 * everything under it, and the page could end up scrolled past its own content.
 * One section on screen removes the problem rather than papering over it, and
 * the fields on screen are the ones the chosen section is about.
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
