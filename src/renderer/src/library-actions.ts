/**
 * The library's Actions menus, built from the one list of actions.
 *
 * The toolbar menu (a selection) and the row menu (one file) are the same
 * thing at two scopes, so both are made here from `actionsFor(scope)`: the
 * label and the hint come from the list and are never written again at a
 * call site. What a call site supplies is what each action *does* in its
 * place, and why one cannot be used right now.
 */

import type { MenuButtonItem } from './components/MenuButton.js'
import { actionsFor, hintFor, type ActionId, type ActionScope } from '@shared/actions.js'
import { buildFileReport } from '@shared/report.js'
import { resolveMode } from '@shared/mode.js'
import { thisPlatform } from './platform.js'
import type { AnalysisResult, AppSettings, EnvironmentInfo, Job, ModeOverrides } from '@shared/types.js'

export interface ActionWiring {
  /** What each action does here. An action with no entry is not offered. */
  run: Partial<Record<ActionId, () => void>>
  /** Why an action cannot be used right now. Present means disabled. */
  blocked?: Partial<Record<ActionId, string>>
}

export function libraryActionItems(scope: ActionScope, wiring: ActionWiring): MenuButtonItem[] {
  return actionsFor(scope).flatMap((action) => {
    const run = wiring.run[action.id]
    if (!run) return []
    const why = wiring.blocked?.[action.id]
    return [
      {
        key: action.id,
        label: action.label,
        hint: hintFor(action, scope),
        disabled: why !== undefined,
        disabledHint: why,
        onSelect: run
      }
    ]
  })
}

/** The full report for one file, as Copy report puts it on the clipboard. */
export function fileReportText(input: {
  result: AnalysisResult
  job?: Job
  settings?: AppSettings
  environment?: EnvironmentInfo
  appVersion?: string
  overrides: ModeOverrides
  defaultMode: AppSettings['defaultMode']
}): string {
  const mode = resolveMode(input.result.file.path, input.overrides, input.defaultMode)
  return buildFileReport({
    result: input.result,
    job: input.job,
    settings: input.settings,
    environment: input.environment,
    appVersion: input.appVersion,
    mode: mode.mode,
    modeSource: mode.source === 'default' ? 'the default' : `set on ${mode.from}`,
    platform: thisPlatform()
  })
}

/** What separates one file's report from the next on the clipboard. */
export const REPORT_SEPARATOR = '\n\n' + '='.repeat(72) + '\n\n'
