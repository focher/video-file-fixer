/**
 * What the app can be asked to do to a file, named once.
 *
 * The toolbar, the row menu and the selection menu all draw from this list, so
 * an action that exists in one place exists in all of them, under the same
 * name and with the same hint. A scope says where an action is offered: `file`
 * for one file on its own, `selection` for every file that is ticked.
 *
 * Rescan is not here: it re-reads the library rather than acting on a file.
 * The force variants of repair are not here either: they are how Repair is
 * asked to run, not actions of their own.
 */

export type ActionScope = 'file' | 'selection'

export type ActionId =
  | 'repair'
  | 'look-up'
  | 'edit-metadata'
  | 'give-artwork'
  | 'edit-tracks'
  | 'subtitles'
  | 'copy-report'
  | 'show-in-folder'

export interface LibraryAction {
  id: ActionId
  label: string
  /** One sentence: what will happen, and to what. */
  hint: string
  scopes: readonly ActionScope[]
}

export const LIBRARY_ACTIONS: readonly LibraryAction[] = [
  {
    id: 'repair',
    label: 'Repair',
    hint: 'Fix each file so Plex can direct play it. Only what is wrong is changed.',
    scopes: ['file', 'selection']
  },
  {
    id: 'look-up',
    label: 'Look up metadata',
    hint: "Find the best match for each one's title and fill in its metadata",
    scopes: ['file', 'selection']
  },
  {
    id: 'edit-metadata',
    label: 'Edit metadata',
    hint: 'Change what Plex shows for this file',
    scopes: ['file']
  },
  {
    id: 'give-artwork',
    label: 'Give artwork',
    hint: 'Find artwork for each one and attach it, so Plex shows a poster rather than a blank',
    scopes: ['file', 'selection']
  },
  {
    id: 'edit-tracks',
    label: 'Edit tracks',
    hint: "Change the names, order and default of each one's audio and subtitle tracks",
    scopes: ['file', 'selection']
  },
  {
    id: 'subtitles',
    label: 'Subtitles',
    hint: 'Find or sync subtitles for this file',
    scopes: ['file']
  },
  {
    id: 'copy-report',
    label: 'Copy report',
    hint: 'A full report for each one, on the clipboard',
    scopes: ['file', 'selection']
  },
  {
    id: 'show-in-folder',
    label: 'Show in folder',
    hint: 'Open the folder this file is in, with the file selected',
    scopes: ['file']
  }
]

/** The actions offered in one scope, in list order. */
export function actionsFor(scope: ActionScope): readonly LibraryAction[] {
  return LIBRARY_ACTIONS.filter((action) => action.scopes.includes(scope))
}
