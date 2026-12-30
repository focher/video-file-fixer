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
  /**
   * What to say instead of `hint` when the action is offered over a selection.
   * Most actions leave it out: the one sentence is true at both scopes. It is
   * for an action whose promise differs — about a run over many files, which
   * reports counts, rather than about one file.
   */
  selectionHint?: string
  scopes: readonly ActionScope[]
}

export const LIBRARY_ACTIONS: readonly LibraryAction[] = [
  {
    id: 'repair',
    label: 'Repair',
    hint: "Fix what is wrong, as each file's mode allows. A file set to Report only, or one that needs a re-encode its mode does not allow, is skipped.",
    scopes: ['file', 'selection']
  },
  {
    id: 'look-up',
    label: 'Look up metadata',
    hint: 'Look up the metadata and show the answers to review. Nothing is written until you press Apply.',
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
    hint: 'Look for a picture for this file, if it has none, and write it into the header without copying the film. If one is found the file is also renamed to your naming pattern, where that changes the name, as any repair does; if nothing is found it is left exactly as it was. A file on another machine, not an MP4, or with repairs set to be written somewhere else is skipped rather than copied.',
    // The sentence the button carried before it had a row menu, kept whole: it
    // is the only warning given before a run over many files, and the banner
    // that follows the run says what happened, not what will.
    selectionHint:
      'Find a picture for the selected files that have none \u2014 from wherever Settings \u2192 Actions says to look \u2014 and write it into the header without copying the film. A file this cannot be done for \u2014 on another machine, not an MP4, or repairs set to be written somewhere else \u2014 is skipped rather than copied, and the run says how many of each and why. A file a picture is found for is also renamed to your naming pattern, where that changes the name, as any repair does; one nothing is found for is left exactly as it was',
    scopes: ['file', 'selection']
  },
  {
    id: 'edit-tracks',
    label: 'Edit tracks',
    hint: "Set the video track's language. Nothing else in the file is changed, and a file already set to that language is left alone.",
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

/** What an action says about itself in one scope: its own hint there, else the one. */
export function hintFor(action: LibraryAction, scope: ActionScope): string {
  return scope === 'selection' ? (action.selectionHint ?? action.hint) : action.hint
}
