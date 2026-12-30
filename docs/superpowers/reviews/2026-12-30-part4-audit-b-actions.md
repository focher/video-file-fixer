# Audit B — Actions rename, menu contents, selection (state at 40b7995)

All paths under /Users/timothyweaver/Documents/Claude/Projects/PlexFixer/src/. R = renderer/src.

## 0. Two facts that contradict the brief's premises
1. There are THREE "Bulk" MenuButtons, not one: Library (R/App.tsx:1531), Arrivals (R/components/IntakePanel.tsx:282), Queue (R/components/JobsPanel.tsx:521). Each has different contents. LibraryControls.tsx is NOT involved (it holds SearchBox, HidePassed, FilterMenu only).
2. There is NO per-file MENU. The "per-file" controls are icon buttons: five in each ResultsTable row, three in FileDetail's `.detail-actions` strip, plus buttons in TrackList and a mode <select>. The spec's "same list as the per-file menu" has no menu to copy; the plan must define the list.
3. The Queue ALREADY HAS the header select-all checkbox (JobsPanel.tsx:733-751). The spec's "the Queue gains the header box it lacks" is stale/wrong. See §5.

## 1. Library Bulk menu — R/App.tsx:1531-1668 (label="Bulk", title "Actions for the selected files", disabled when selectedPaths.length===0)
Toolbar neighbours (App.tsx:~1500-1530): "{n} selected" count (tooltip says "what Bulk acts on" — string must be renamed), "Clear selection" button (sets selected=∅, anchor=undefined).
Items, in order:
| # | key / label | handler | lives | notes |
|---|---|---|---|---|
| 1 | rescan / "Rescan" ("Rescanning…") | `refreshSelected(selectedPaths)` | App.tsx:851 (4 workers calling `refreshFile`) | disabled while scanning or refreshing. Not destructive; read-only. |
| 2 | repair / "Repair" | `repair(selectedPaths)` (mode undefined) | App.tsx:929 | each file in its own resolved mode. Long-running; re-encodes ask first via RepairDialog (setConfirming) |
| 3 | remux / "Force lossless remux" | `repair(selectedPaths,'safe-remux')` | same | long-running; skips files needing re-encode |
| 4 | transcode / "Force transcode" | `repair(selectedPaths,'force-transcode')` | same | LONGEST/destructive-ish: re-encodes; confirm dialog if summary.reencode>0 |
| 5 | tracks / "Edit tracks…" | `setEditingTracks(selectedPaths)` → BulkTracksDialog (App.tsx:2525) | dialog has a review step; sets video-track language only | opens dialog, then queues |
| 6 | artwork / "Give artwork" ("Finding artwork…") | `giveArtwork(selectedPaths)` | App.tsx:1162 | long-running; queues a repair per file a poster was found for, which also RENAMES to the naming pattern; disabled unless settings.artwork on and no artworkRun active. Has a huge comment+hint block (App.tsx:1573-1635) |
| 7 | metadata / "Metadata lookup" | `setLookingUp(selectedPaths)` → BulkMetadataDialog (App.tsx:2510) | review dialog before writing | disabled unless a naming source is set up |
No "Name"/rename item, no "Subtitles" item, no Copy-report item.

## 2. Per-file controls (no menu exists)
### 2a. ResultsTable row `.actions` — R/components/ResultsTable.tsx:433-508 (icon buttons)
1. CopyReportButton (component, ~l.200-238) — copies a report for the file.
2. Re-scan (RefreshIcon) → `props.onRefresh(path)` = App `refreshFile`. l.457.
3. Look up (TagIcon) → `props.onLookUp?.(path)` = App `setLookingUp([path])` (App.tsx:1980) → same BulkMetadataDialog with one file. l.466.
4. "Safe remux" (WrenchIcon) → `props.onRepair([path],'safe-remux')` l.488. Disabled if nothingToDo, plan.requiresTranscode, or reportOnly.
5. "Force transcode" (BoltIcon) → `props.onRepair([path],'force-transcode')` l.499. Disabled if nothingToDo or reportOnly.
(While a job is active the two repair buttons are replaced by a % badge.) There is NO plain "Repair" button on the row today — the spec's "the row keeps a direct Repair button" describes something that doesn't exist yet; today it's Safe remux + Force transcode.
### 2b. FileDetail panel — R/components/FileDetail.tsx
- `.detail-actions` (l.333-360): Show in folder (`onReveal`), Copy report (`copyReport`), Edit metadata (`openMetadata` → MetadataDialog; only if onApplyMetadata && settings).
- Mode <select> (l.52/113, onSetMode l.415): sets per-file/folder repair mode override (report/safe-remux/force-transcode) — a setting, not an action.
- Output override control (onSetOutput) — a setting.
- TrackList (R/components/TrackList.tsx:189 Add subtitle → `onOpenSubtitles` → App 2023 `setSubtitleWork` → SubtitleDialog; per-track Resync l.253 and Translate l.279 → FileDetail l.452+ via `onTrack`, which calls `window.videofilefixer.subtitles.resync/translate` directly — NOT queued; this is the "second implementation" the spec mentions).
- Subtitles (add/extract/etc.) all live inside SubtitleDialog (App.tsx:2394), reached from FileDetail only.

### 2c. THE TABLE — Library Bulk menu vs per-file controls
| Operation | Bulk menu (Library) | Per-file (row icons / FileDetail) |
|---|---|---|
| Rescan | YES (Rescan) | YES (row icon, Re-scan) |
| Repair (file's own mode) | YES | NO (no plain Repair button; mode is set in FileDetail select) |
| Safe/lossless remux (explicit) | YES "Force lossless remux" | YES row icon "Safe remux" (named differently!) |
| Force transcode | YES | YES row icon |
| Metadata lookup | YES (BulkMetadataDialog) | YES row icon (same dialog, 1 file) |
| Edit tracks (video language, bulk review) | YES "Edit tracks…" | NO (per-file equivalent is Edit metadata dialog) |
| Give artwork | YES | NO (artwork is only viewable in FileDetail's ArtworkRow; per-file poster edit happens inside MetadataDialog) |
| Edit metadata (MetadataDialog) | NO | YES (FileDetail pencil) |
| Subtitles (SubtitleDialog: add/extract/…) | NO | YES (TrackList "Add subtitle" → SubtitleDialog) |
| Per-track Translate / Resync | NO | YES (TrackList, run immediately, not queued) |
| Copy report | NO | YES (row + FileDetail) |
| Show in folder | NO | YES (FileDetail) |
| Name / rename | NO | NO (no explicit action anywhere; renaming happens as a side effect of every repair + Give artwork) |
| Set mode / output override | NO | YES (FileDetail; settings, not actions) |
Summary: Both = Rescan, Force lossless remux/Safe remux, Force transcode, Metadata lookup. Bulk only = Repair (plain), Edit tracks…, Give artwork. Per-file only = Edit metadata, Subtitles (dialog), Translate, Resync, Copy report, Show in folder, mode/output settings.

## 2d. The other two "Bulk" menus (for completeness — spec says rename applies to the toolbar menu; these are also labelled Bulk)
Arrivals (IntakePanel.tsx:282-337; disabled when `chosen.length===0`; counts per item): Rescan(n) → `onRetry(id)` per retryable (finished/dismissed) [this "Rescan" re-runs an arrival from the top — different meaning from Library's Rescan]; Look up metadata(n) → `onLookUp(id)` = `intake.lookUp`; Convert to hold(n) → `onProcess(id)` = `intake.process` (long-running, writes); Dismiss(n) → `onDiscard`; Restore(n) → `onRestore`. Each filters `chosen` by stage/dismissed.
Queue (JobsPanel.tsx:521-555; disabled when chosen.length===0; whole selection control group only renders when something is ticked or hidden-ticked): Stop(n) → `onCancel(id)` for queued/running; Clear from the list(n) → `onClear(ids)` + clearSelection; Copy reports(n) → clipboard. Also a separate "Diagnostics" MenuButton (l.592) — not bulk.
Tooltip strings mentioning "Bulk": App.tsx (title "what Bulk acts on" ~l.1511,1514), JobsPanel.tsx l.365 comment and l.508 string, IntakePanel comment l.206. Grep `Bulk` for the full set before renaming (also BulkTracksDialog / BulkMetadataDialog component names — these are file names, not UI labels; decide whether to rename).

## 3. Force lossless remux / Force transcode
- Today: BOTH menu items in Library Bulk (App.tsx:1550-1561) AND the two row icon buttons (ResultsTable.tsx:488,499). Not in Arrivals/Queue menus.
- Call: `repair(paths, mode?)` (App.tsx:929) with `mode = 'safe-remux' | 'force-transcode'`; plain Repair passes `undefined`. `RepairMode = 'report'|'safe-remux'|'force-transcode'` (shared/types.ts:693).
- What the arg does: `repairModeFor(path, overrides, default, explicit)` (shared/mode.ts:85): if the file's own resolved mode is `report` it STAYS report; else `explicit ?? own`. So explicit mode overrides per-file/folder/default mode for this run only; passed through `startRepair` → `window.videofilefixer.jobs.enqueue(requests, mode, output)` (bridge/tauri.ts:1741) → `repairModeFor` again at tauri.ts:1881.
- `summarizeRepair` (shared/bulk.ts:32) takes the same `mode` and drives the "re-encode N files?" RepairDialog.
- Conclusion: UI-ONLY change. Under a Repair submenu/option, call the same `repair(paths, undefined|'safe-remux'|'force-transcode')`. Note the label mismatch: menu says "Force lossless remux", row icon says "Safe remux", the mode is `safe-remux`; and note neither forces anything over a Report-only file. The row's "Safe remux" button also self-disables if plan.requiresTranscode; the menu item doesn't (it skips such files at run time).
- Only other caller of an explicit mode: metadata edits queue as 'safe-remux' (App.tsx ~1020 comment); intake uses force-transcode for byHand (shared/intake/run.ts:953).

## 4. Rescan
- Library Bulk item #1 (see above) → `refreshSelected` (App.tsx:851) → `refreshFile` per path, 4 concurrent. YES it is in the Library Bulk menu today, first item.
- Per-row: RefreshIcon button → `onRefresh`=`refreshFile` (also FileDetail has `onRefresh`).
- Separate list-level controls in the toolbar: "Refresh all" (App.tsx ~1560-1680 → `refreshAll` l.~860 → `startScan(refreshRoots(...), true)`), "Clear list", Add files…, Add folder…, "Cancel scan" while scanning.
- Arrivals Bulk also has an item called "Rescan(n)" but it means "take each arrival from the top again" (`onRetry`) — also a row-level data-label "Rescan" at IntakePanel.tsx:509. Name collision the plan must resolve; spec only speaks of the Library one. Unclear whether Arrivals' Rescan should leave the Actions menu — it is genuinely an action on an item (re-runs the pipeline), unlike re-reading a file. Needs a decision.
- To move out of the menu: it would become e.g. a "Rescan selected" button beside "Clear selection" in the toolbar; `refreshSelected` needs no change.

## 5. Selection in the three lists
Shared helpers: shared/selection.ts exports `selectThrough` (range logic), `actionableSelection` (visible ticks only; hidden counted), `pruneSelection`. R/shift.ts `shiftHeld(event)` reads nativeEvent.shiftKey.
| | Library (ResultsTable.tsx, rendered by App) | Arrivals (IntakePanel.tsx) | Queue (JobsPanel.tsx) |
|---|---|---|---|
| (a) header select-all | YES, ResultsTable.tsx:249-253, `aria-label="Select all files"` (no title attr, label doesn't toggle to "Unselect all") | YES, IntakePanel.tsx:354-361, label/title toggle Select/Unselect all | YES, JobsPanel.tsx:733-751, toggles label/title. SPEC IS WRONG that Queue lacks it |
| (b) shift-click range | YES via `onToggleSelect(path, shiftHeld(event))` ResultsTable.tsx:330 → App.tsx:1934-1947 `selectThrough(visibleResults paths, selected, selectAnchor, path, extend)`. Checkbox has no "Shift-click…" title | YES IntakePanel.tsx:413 → App.tsx:2158-2167 `selectThrough(visibleArrivals ids…)`; has the shift-click title | YES JobsPanel.tsx:787-798 `selectThrough(visible ids…)`; has the title |
| (c) state | App.tsx:189 `selected: Set<string>` (file paths) + :198 `selectAnchor: string\|undefined` | App.tsx:278 `selectedArrivals: Set<string>` (item ids) + `arrivalAnchor` (setter used l.2146; declared near 278) | LOCAL to JobsPanel: :351 `selected: Set<string>` (job ids), :352 `anchor: string\|undefined`. Comment at :344 explains why not lifted |
| (d) quirks | select-all toggles only VISIBLE rows (App.tsx:1949-1962), preserves hidden ticks; `allSelected` computed from props.results (= visible). Selection pruned when a changed file no longer passes filters (`pruneSelection` App.tsx:1412). Acts via `actionableSelection` (hidden ticks counted "· N hidden", not acted on). "Clear selection" always shown; Bulk disabled with none | select-all REPLACES the selection (new Set(visible ids)) / clears ALL (new Set()) — differs from the other two, which merge/remove only visible ids and keep hidden ticks. `allSelected` at IntakePanel.tsx:209 is computed over `items` (all props items) — App passes visibleArrivals? unclear whether `items` is already the visible list; settle by reading the `items=` prop at the IntakePanel call site (~App.tsx:2120). "Clear selection" only renders when selected.size>0. Bulk counts use `chosen` = items ∩ selected (NOT actionableSelection) so no hidden-tick count | Selection controls group renders only when something ticked/hidden-ticked (JobsPanel.tsx:505-ish) so Clear selection/Bulk appear/disappear (layout shift, unlike Library). Select-all merges/removes visible only (same as Library). Auto-prunes ticks for jobs cleared (effect l.366). Uses `actionableSelection` |
Inconsistencies a plan should fix for "behave the same": (1) Arrivals select-all replaces rather than merges, (2) Library header box lacks toggling label/title and shift-click title, (3) Arrivals lacks hidden-tick count, (4) Clear selection/count visibility differs across all three, (5) selection state lives in three places (App x2, JobsPanel local) — "Actions" would need Queue selection consumable by whatever toolbar hosts it (currently inside JobsPanel). The shared helper `selectThrough` is already common; a hook (`useListSelection`) would be the natural dedupe — not yet existing.

## 6. MenuButton.tsx API (R/components/MenuButton.tsx, 145 lines)
```ts
MenuButtonItem { key; label; hint (muted 2nd line); disabled?; disabledHint?; onSelect: () => void }
MenuButtonProps { label; title; disabled?; disabledTitle?; items: MenuButtonItem[] }
```
- Flat list only. NO submenus, NO nesting, NO checkable/radio items, NO separators/section headings, NO keyboard navigation (just buttons with role=menuitem; closing via `usePopover` — click-away/Escape presumably; see R/usePopover.ts to confirm).
- Portal into document.body, positioned by `placeMenu` (shared/menu-placement.js), re-measured on resize/scroll; popover has width from CSS `.menu-button-popover`, max-height capped to window.
- Every click calls `setOpen(false)` then `onSelect()`.
- Used by: App.tsx, IntakePanel, JobsPanel (x2 incl. Diagnostics), SubtitleDialog (x3).
- Therefore "Repair with options" needs NEW capability. Options, cheapest first: (i) add two items under a heading-less flat list ("Repair", "Repair — lossless only", "Repair — allow re-encode") (no primitive change); (ii) add optional `children?: MenuButtonItem[]` with an inline expansion/second-level flyout in MenuButton (new code, new CSS, a11y); (iii) split-button "Repair ▾" beside the menu. Whichever, handlers are unchanged (§3). Also: no group/heading support would be needed if Actions grows to ~10 items — items are 363px tall already per the component comment with 5; a longer list will hit the maxHeight/scroll path.

## 7. Other notes for the plan
- "Actions" toolbar rename touches: label strings in three MenuButtons; titles/disabledTitles ("Actions for …" already); tooltips that say "Bulk acts on" (App.tsx ~1511,1514; JobsPanel ~l.508, comments); possibly CSS if any class is named bulk (not checked); docs/tests (grep -rn "Bulk" tests e2e not done by me).
- Disabled behaviours differ: Library Bulk is disabled with no selection; the `Actions` list from spec applies to the Library menu. Arrivals/Queue menus have wholly different, list-specific verbs — the spec says nothing about them. Clarify whether they are just renamed.
- Library selection count/“Clear selection” are outside MenuButton in App.tsx:1496-1530.
- I did not read tests; not verified whether any test pins "Bulk" label text.
