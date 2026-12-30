# Settings and Actions Implementation Plan — release 0.8.14

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Settings goes from twelve sections to seven, each rule carries its own
dials, and the word *Bulk* is retired in favour of *Actions* — one vocabulary,
one list, the same selection behaviour in all three lists.

**Architecture:** `AppSettings` is a flat interface of 85 keys and the stored
JSON is an opaque map of those keys, so regrouping Settings moves React, not
data. A new shared module states where every key lives and which rule owns it;
a test asserts the map is total, which is what makes a 12→7 move provably
lossless. The Actions half defines the canonical action list once in shared
code and renders it in both scopes.

**Tech Stack:** Tauri 2, React 19, TypeScript, vitest (node + jsdom projects),
@testing-library/react.

**Spec:** `docs/superpowers/specs/2026-12-15-rules-and-actions-review-design.md`,
Part 4 (line 451), with §6.5 (the rule→setting table), §6.6 and §7.2.

**Audits this plan argues from** — read the one your task names, not all three:
- `docs/superpowers/reviews/2026-12-30-part4-audit-b-actions.md` — the three
  Bulk menus, the per-file controls, selection in all three lists.
- `docs/superpowers/reviews/2026-12-30-part4-audit-c-settings.md` — the
  control-by-control mapping worksheet. **Task 2 onwards: this worksheet is
  your inventory. Work from it, not from a fresh reading of the panel.**

## What this release is not

The Library workbench — the fixed action bar, `SubtitleDialog`'s deletion, and
per-track Translate and Resync becoming queued actions — is **release 0.8.15**,
planned separately from
`docs/superpowers/reviews/2026-12-30-part4-audit-a-workbench.md`. Part 4 is split
because that half is architectural (it must not reintroduce the 0.7.11 orphaning
defect) and this half is broad and shallow. No task here adds an *Audio* or a
*Name* action: the spec names them in the action bar, and the action bar is
0.8.15.

## Three places the spec is stale, and what to do instead

The spec was written 2026-12-15; releases 0.8.9–0.8.13 have landed since.

1. **§6.6 says the Queue has no header select-all box.** It has one
   (`JobsPanel.tsx:733`), and shift-click works there. Do not add it. Task 8
   fixes the differences that *do* exist.
2. **"Actions carries the same list as the per-file menu."** There is no
   per-file menu — per-file controls are icon buttons on the row and in
   `FileDetail`. Task 7 creates the list and renders it in both scopes.
3. **§7.2 says exactly two settings are read by more than one rule.** Four are:
   `preferredVideoEncoding` (3 rules), `preferredSubtitleLanguage` (2),
   `aacBitratePerChannel` (2), and the naming templates. The *count* is stale;
   the *rule* §7.2 states is not — see Global Constraints.

## Global Constraints

Every task's requirements include these.

- **Primary directive.** A file this application has fixed and approved must
  direct play on a remote Plex client. Approval never depends on what this
  machine can do. No task here changes what a rule decides — only where its dial
  is drawn.
- **No `AppSettings` key is renamed, retyped, or given a new default.** That is
  the whole of "no user re-configures anything": the keys are flat and the
  stored JSON is an opaque map of them, so a key that keeps its name and type
  keeps its value. A rename would need a guarded block in `withDefaults`; no
  task needs one.
- **A shared dial appears on every card that reads it, editing the same value,
  each noting the other rules that use it.** No "shared settings" page — that
  rebuilds the problem being removed. (§7.2.)
- **The word *Bulk* never appears in live user-visible text.** Past entries in
  `src/shared/release-notes.ts` keep it: they record what the app said at the
  time and are not live text. Code comments are rewritten where touched.
- **Never reference the previous product name.**
- **Never credit Claude as a contributor or committer.**
- `/Volumes/MEDIA` is read-only. Never write to it.
- **CI has no ffmpeg.** Gate any test that shells out to it.
- `src/shared/release-notes.ts` is not prettier-formatted. Add entries by hand;
  never run prettier over it.
- Tests live in `tests/` (node) or `tests/dom/` (jsdom). **The folder decides the
  project, not the extension.** A component test goes in `tests/dom/`.

## Review Focus

Five things the spec implies, no task's happy path exercises, and a person would
meet. Each has a test, in the task named.

1. **A stored section id from 0.8.13 — `'compatibility'`, `'languages'` — is
   read on first launch after upgrade.** `sectionFrom` must return a real
   section, not leave the pane empty. (Task 1.)
2. **A settings key exists that no new section claims.** A 12→7 move that
   silently drops a control is invisible in a typecheck and in every
   screenshot. (Task 1: the totality test.)
3. **A shared dial is edited on one card.** The other cards showing it must
   show the new value, because they are the same key. (Task 2.)
4. **An Actions menu is opened over a selection containing a file the filters
   have since hidden.** `actionableSelection` already answers this; the renamed
   menu must still route through it rather than through the raw tick set.
   (Task 7.)
5. **Shift-click in Arrivals after a select-all.** Arrivals' select-all replaces
   the selection where the other two merge, so the anchor and the run differ
   between lists for the same gesture. (Task 8.)

---

### Task 1: Where every setting lives

The map first, so tasks 2–6 move controls into a structure that already exists
and is already proved total.

**Files:**
- Modify: `src/shared/settings-sections.ts` (the 12-id union and list → 7)
- Create: `src/shared/settings-homes.ts`
- Modify: `src/renderer/src/App.tsx:2186` (`setSettingsSection('watch')`)
- Test: `tests/settings-sections.test.ts` (rewrite), `tests/settings-homes.test.ts` (create)

**Interfaces:**
- Produces: `SettingsSectionId = 'rules' | 'actions' | 'modes' | 'places' | 'connections' | 'watch' | 'advanced'`;
  `SETTINGS_SECTIONS: readonly SettingsSection[]` in that order;
  `sectionFrom(stored: string | null | undefined): SettingsSectionId` — unchanged signature, now also mapping the twelve old ids;
  `SETTING_HOMES: Readonly<Record<keyof AppSettings, SettingsSectionId>>`;
  `RULE_DIALS: Readonly<Record<string, readonly (keyof AppSettings)[]>>` keyed by module id;
  `rulesUsing(key: keyof AppSettings): readonly string[]` — the module ids that read a key, for the "also used by" note a shared dial carries.

- [ ] **Step 1: Write the failing tests** in `tests/settings-homes.test.ts`

```ts
test('every setting has exactly one home', () => {
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[]) {
    expect(SETTING_HOMES[key], `${key} has no section`).toBeDefined()
    expect(SETTINGS_SECTIONS.map((s) => s.id)).toContain(SETTING_HOMES[key])
  }
})

test('no home names a section that does not exist', () => {
  const ids = new Set(SETTINGS_SECTIONS.map((s) => s.id))
  for (const [key, id] of Object.entries(SETTING_HOMES)) expect(ids, key).toContain(id)
})

test('every dial a rule reads is filed under Rules', () => {
  for (const [module, keys] of Object.entries(RULE_DIALS))
    for (const key of keys) expect(SETTING_HOMES[key], `${module}/${key}`).toBe('rules')
})

test('a shared dial names every rule that reads it', () => {
  expect(rulesUsing('preferredSubtitleLanguage')).toEqual(
    expect.arrayContaining(['check.track-default-subtitle', 'check.track-order'])
  )
  expect(rulesUsing('aacBitratePerChannel')).toEqual(
    expect.arrayContaining(['repair.add-compatibility-audio', 'repair.replace-incompatible-audio'])
  )
  expect(rulesUsing('preferredVideoEncoding').length).toBeGreaterThanOrEqual(3)
})
```

and in `tests/settings-sections.test.ts`, replacing the list that pinned twelve ids:

```ts
test('the sections are the seven the restructure settled on', () => {
  expect(SETTINGS_SECTIONS.map((s) => s.id)).toEqual([
    'rules', 'actions', 'modes', 'places', 'connections', 'watch', 'advanced'
  ])
})

test.each([
  ['languages', 'rules'], ['compatibility', 'rules'], ['modules', 'rules'], ['transcoding', 'rules'],
  ['metadata', 'actions'], ['subtitles', 'actions'],
  ['output', 'places'], ['services', 'connections'], ['remote', 'connections'],
  ['ffmpeg', 'advanced'], ['modes', 'modes'], ['watch', 'watch']
])('a remembered %s from 0.8.13 opens %s', (stored, expected) => {
  expect(sectionFrom(stored)).toBe(expected)
})

test('an id from nowhere still opens a real section', () => {
  expect(SETTINGS_SECTIONS.map((s) => s.id)).toContain(sectionFrom('nonsense'))
})
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run --project node tests/settings-homes.test.ts tests/settings-sections.test.ts`
Expected: FAIL — `settings-homes.ts` does not exist, and the id list is the old twelve.

- [ ] **Step 3: Rewrite `SETTINGS_SECTIONS` as the seven**

Labels and hints, in order. Keep each hint one line, in the voice of the
existing file:

| id | label | hint |
|---|---|---|
| `rules` | Rules | What makes a file correct, and the dials each rule uses |
| `actions` | Actions | What you can ask for on a file, and what it does by default |
| `modes` | Repair modes | What a repair may do, per folder and file |
| `places` | Places | Where repaired files, originals and temporary copies go |
| `connections` | Connections | Services, keys and the remote host |
| `watch` | Watch folders | Take new downloads, convert them, and file them away |
| `advanced` | Advanced | Binaries, extensions, and how hard this machine works |

- [ ] **Step 4: Teach `sectionFrom` the old ids**

Add a `const MOVED: Record<string, SettingsSectionId>` with the twelve→seven
mapping from the Step 1 table, consulted after the exact-id check and before the
default. The existing fallback stays: an id in neither list opens the first
section.

- [ ] **Step 5: Write `settings-homes.ts`**

`SETTING_HOMES` names every key in `DEFAULT_SETTINGS`. Take the assignment from
the audit worksheet (`…-audit-c-settings.md` §2), with these rulings for the
controls that worksheet marks UNASSIGNED or ambiguous:

| key / control | home | why |
|---|---|---|
| `preferredLanguages` | `rules` | It orders every language list in the app; the language rules are its main readers, and it heads the Rules section rather than hiding in Advanced. |
| every credential and endpoint — `openSubtitlesKey`, `openSubtitlesUsername`, `openSubtitlesPassword`, `subtitleTranscriptionCredential`, `subtitleTranscriptionEndpoint`, `subtitleTranslationCredential`, `subtitleTranslationEndpoint`, `tmdbCredential`, `tvdbApiKey`, `tvdbPin` | `connections` | Connections is where the app is told how to reach something that is not this machine. The spec files metadata keys there; a subtitle key is the same kind of thing. The *choice* of engine stays in Actions and says where its key lives, exactly as the artwork rows already do. |
| `subtitleProvider` (Bazarr "look here instead") | `actions` | It chooses which engine a subtitle search uses. Its Bazarr address stays in Connections. |
| `whisperPath`, `whisperModelPath` | `advanced` | Binaries and model files on this machine, beside ffmpeg's. The Actions card picks Whisper and says where the binary is set. |
| `mp4Extension` | `places` | What the written file is called. |
| `concurrency`, `recursive`, `mediaExtensions`, `ffmpegPath`, `ffprobePath` | `advanced` | How hard this machine works and what it looks at. |
| `intakeMode` | `watch` | A repair-mode choice, but the spec calls Watch folders unchanged and it is meaningless away from the conveyor. Repair modes cross-references it. |

`RULE_DIALS` is §6.5's table as data, plus `check.video-target-encoding →
preferredVideoEncoding` and `repair.transcode-video → hardwareEncoder`, which
§6.5 omits. Derive `rulesUsing` from it rather than writing a second table.

- [ ] **Step 6: Point `App.tsx:2186` at an id that still exists**

`setSettingsSection('watch')` — `'watch'` survives the move, so confirm rather
than change, and leave a comment saying the id is load-bearing.

- [ ] **Step 7: Run the tests**

Run: `npx vitest run --project node tests/settings-homes.test.ts tests/settings-sections.test.ts`
Expected: PASS. Then `npm run typecheck` — it will fail in `SettingsPanel.tsx`,
whose dispatch still names the twelve. **Leave it failing: Task 2 opens by
fixing it.** Say so in the report.

- [ ] **Step 8: Commit**

```bash
git add src/shared/settings-sections.ts src/shared/settings-homes.ts src/renderer/src/App.tsx tests/settings-homes.test.ts tests/settings-sections.test.ts
git commit -m "Say where every setting lives, in seven sections instead of twelve"
```

---

### Task 2: Rules

The largest move: four of today's sections become one, and sixteen rules get
their dials back.

**Files:**
- Modify: `src/renderer/src/components/SettingsPanel.tsx` (dispatch :146-175; `ModuleRow` ~245-349; `ModulesSection` 351-495; `LanguagesSection` 1237-1321; `CompatibilitySection` 1396-1553; `TranscodingSection` 2156-2228)
- Test: `tests/dom/settings-rules.test.tsx` (create)

**Interfaces:**
- Consumes: `SETTING_HOMES`, `RULE_DIALS`, `rulesUsing` from Task 1.
- Produces: `RulesSection` (props: the panel's existing section props plus `environment`); `ModuleRow` gains `dials?: ReactNode`, rendered inside its existing fold-out body.

- [ ] **Step 1: Make the panel compile against the seven**

Rewrite the `section === 'x' ? <XSection/>` dispatch to the seven ids. Point
`rules`, `actions`, `places`, `connections` and `advanced` at stubs that render
their heading and nothing else; `modes` and `watch` keep their existing
components. `npm run typecheck` passes from here on, and every later task in
this plan fills one stub.

- [ ] **Step 2: Write the failing tests** in `tests/dom/settings-rules.test.tsx`

```tsx
test('a rule that owns a dial draws it on its own card', async () => {
  // render RulesSection, expand check.video-resolution, expect the Maximum height field
})

test('a shared dial shows the same value on both cards', async () => {
  // preferredSubtitleLanguage, on check.track-order and check.track-default-subtitle;
  // type into one, expect the other to show it
})

test('a shared dial says which other rules read it', async () => {
  // expect text naming check.track-default-subtitle on check.track-order's card
})

test('a rule with no dials has no empty dials area', async () => {
  // check.mp4-faststart
})
```

- [ ] **Step 3: Run them and watch them fail**

Run: `npx vitest run --project dom tests/dom/settings-rules.test.tsx`
Expected: FAIL — `RulesSection` is the Step 1 stub.

- [ ] **Step 4: Give every field a handle, as you move it**

Every control this task moves gets a stable `data-setting={key}` attribute on
its field wrapper, naming the `AppSettings` key it reads and writes. Task 4
builds one exhaustive test on that attribute — "every key in `SETTING_HOMES`
is reachable in the section it was filed under" — which is the only mechanism
in this plan that catches a control dropped during a move. Tasks 3 and 4 add
the same attribute to the controls they move. Add it to the shared field
component if there is one, rather than to each call site.

- [ ] **Step 5: Give `ModuleRow` a dials slot**

A `dials?: ReactNode` prop rendered in the fold-out body, after the existing
"What it does / How it works / If you turn it off" prose. Absent prop draws
nothing — no heading, no empty box.

- [ ] **Step 6: Build `RulesSection`**

`preferredLanguages` at the head, then the rule list as `ModulesSection` draws it
today, each `ModuleRow` passed the controls for the keys `RULE_DIALS` gives it.
Move each control's JSX from the section it lives in now; do not rewrite the
fields. A control whose key no rule owns (`preferredAudioLanguage` — the audit
found no module reading it through `settings.`) sits in a plain group above the
rule list; **find its reader with `grep -rn preferredAudioLanguage src/shared`
and, if a rule does read it, file it under that rule instead and say so in your
report.**

Where `rulesUsing(key).length > 1`, the dial renders on each card with a line
naming the others. The read-only capability hints at :1465 and :1484-1495 need
`environment`, so `RulesSection` takes it.

- [ ] **Step 7: Delete the four absorbed sections**

`LanguagesSection`, `CompatibilitySection`, `ModulesSection`, `TranscodingSection`
and any helper left with no caller.

- [ ] **Step 8: Run the tests, the suite, and the typecheck**

Run: `npx vitest run --project dom tests/dom/settings-rules.test.tsx`, then
`npx vitest run`, then `npm run typecheck`.
Expected: PASS, PASS, clean.

- [ ] **Step 9: Commit**

```bash
git add -u && git commit -m "Give every rule its own dials, and fold four sections into Rules"
```

---

### Task 3: Actions

**Files:**
- Modify: `src/renderer/src/components/SettingsPanel.tsx` (`MetadataSection` 654-848; `SubtitlesSection` 969-1235; `ModelField` 872-877)
- Test: `tests/dom/settings-actions.test.tsx` (create)

**Interfaces:**
- Consumes: `SETTING_HOMES` (Task 1), the stub dispatch (Task 2).
- Produces: `ActionsSection`.

- [ ] **Step 1: Write the failing tests**

```tsx
test('an engine card says where its key is set when it has none', async () => {
  // transcriptionEngine = a remote engine, empty subtitleTranscriptionCredential
  // expect text pointing at Connections
})

test('an engine card stops saying so once the key is there', async () => {})

test('choosing Whisper points at Advanced for the binary', async () => {})

test('the artwork rows still credit Apple and TheTVDB', async () => {
  // the licence requires attribution wherever their answers show
})
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run --project dom tests/dom/settings-actions.test.tsx`
Expected: FAIL — stub.

- [ ] **Step 3: Build `ActionsSection`**

One card per action: **Find subtitles** (`subtitleProvider`,
`subtitleSearchLanguages`), **Time subtitles** (`subtitleSyncToleranceMs`),
**Write subtitles from the audio** (`transcriptionEngine`,
`subtitleTranscriptionModel`, `whisperThreads`, `transcriptionChunkMinutes`),
**Translate subtitles** (`translationEngine`, `subtitleTranslationModel`,
`translationBatchSize`), **Look up metadata** (`namingOrder`, `artwork`,
`artworkShape`, `artworkOrder`).

A card whose engine needs a credential or a binary it has not got says so and
names the section that holds it — the pattern `whereToSetUp` (:648) already
uses. Carry `TvdbCredit` with the rows that show TheTVDB's answers.

- [ ] **Step 4: Carry the `data-setting` handle onto every control you move**

Same attribute, same reason as Task 2 Step 4.

- [ ] **Step 5: Delete `MetadataSection` and `SubtitlesSection`**

- [ ] **Step 6: Run the tests and the suite**

Run: `npx vitest run --project dom tests/dom/settings-actions.test.tsx`, then `npx vitest run`.
Expected: PASS, PASS.

- [ ] **Step 7: Commit**

```bash
git add -u && git commit -m "Gather what an action does by default into Actions"
```

---

### Task 4: Connections, Places and Advanced

Three small sections, one task: each is a move with no new behaviour, and a
reviewer who accepted one would accept all three.

**Files:**
- Modify: `src/renderer/src/components/SettingsPanel.tsx` (`ServicesSection` 564-622; `OutputSection` 1809-1943 and its field helpers 1564/1641/1704/1763; `RemoteSection` 2326-2503; `FfmpegSection` 2230-2315)
- Test: `tests/dom/settings-moved.test.tsx` (create)

**Interfaces:**
- Consumes: `SETTING_HOMES` (Task 1).
- Produces: `ConnectionsSection`, `PlacesSection`, `AdvancedSection`.

- [ ] **Step 1: Write the failing test**

One table-driven test is worth more here than a test per field, because the
risk is a dropped control, not a wrong one:

```tsx
test.each(Object.entries(SETTING_HOMES))('%s is reachable in %s', async (key, id) => {
  // render SettingsPanel at section `id`, expect the control for `key` in the document
})
```

Tasks 2 and 3 have already put a `data-setting={key}` attribute on every
control they moved; this task adds it to the ones it moves, and the test above
then covers all seven sections at once. It is the only mechanism in this plan
that catches a control dropped during a move.

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run --project dom tests/dom/settings-moved.test.tsx`
Expected: FAIL — three stubs, and the controls this task has yet to move
carry no `data-setting` attribute.

- [ ] **Step 3: Build the three sections**

`ConnectionsSection`: Radarr, Sonarr and Bazarr addresses and keys; the metadata
keys and the TheTVDB PIN; every subtitle credential and endpoint; the remote
host block entire. `RemoteSection` takes narrower props than its siblings
(:2326-2338) — give it the same shape as the others while moving it.

`PlacesSection`: output placement, suffix, folder, `mp4Extension`, the scratch
folder and its copy-back pair, backups and their retention, **Remove all
backups…** and **Remove duplicate copies…**.

`AdvancedSection`: the ffmpeg status paragraphs, ffmpeg and ffprobe paths, the
Whisper binary and model paths, detected encoders and Re-detect, file
extensions, Files at once, Scan subfolders.

- [ ] **Step 4: Run the tests and the suite**

Run: `npx vitest run --project dom`, then `npx vitest run`.
Expected: PASS — and the exhaustive test now covers all seven sections.

- [ ] **Step 5: Commit**

```bash
git add -u && git commit -m "Finish the seven: Connections, Places and Advanced"
```

---

### Task 5: The seven read as seven

Settings is now correct and probably ugly: five sections were assembled by
moving JSX, and nothing has yet looked at the result as a page.

**Files:**
- Modify: `src/renderer/src/components/SettingsPanel.tsx`
- Modify: `src/renderer/src/styles.css` (or wherever the panel's rules live — find it)
- Test: `tests/dom/settings-moved.test.tsx` (extend)

- [ ] **Step 1: Read each of the seven and fix what reads wrong**

Headings, the order of cards within a section, group spacing, and any hint that
still describes the old arrangement. The file-level comment in
`settings-sections.ts` explains the one-section-at-a-time choice and must now
also say what the seven are for.

- [ ] **Step 2: Add the test that a section is never empty**

```tsx
test.each(SETTINGS_SECTIONS)('$label draws at least one control', async (section) => {})
```

- [ ] **Step 3: Run the suite and the renderer build**

Run: `npx vitest run`, then `npm run renderer:build`.
Expected: PASS, clean.

- [ ] **Step 4: Commit**

```bash
git add -u && git commit -m "Read the seven sections as a page, not as a move"
```

---

### Task 6: One list of actions

The vocabulary, as data, before any menu renders it.

**Files:**
- Create: `src/shared/actions.ts`
- Test: `tests/actions.test.ts` (create)

**Interfaces:**
- Produces:
  `type ActionScope = 'file' | 'selection'`;
  `interface LibraryAction { id: ActionId; label: string; hint: string; scopes: readonly ActionScope[] }`;
  `LIBRARY_ACTIONS: readonly LibraryAction[]`;
  `actionsFor(scope: ActionScope): readonly LibraryAction[]`.

- [ ] **Step 1: Write the failing tests**

```ts
test('every action says which scopes it has', () => {
  for (const action of LIBRARY_ACTIONS) expect(action.scopes.length).toBeGreaterThan(0)
})

test('Repair is available in both scopes', () => {
  expect(actionsFor('file').map((a) => a.id)).toContain('repair')
  expect(actionsFor('selection').map((a) => a.id)).toContain('repair')
})

test('the force variants are not actions of their own', () => {
  const ids = LIBRARY_ACTIONS.map((a) => a.id)
  expect(ids).not.toContain('force-transcode')
  expect(ids).not.toContain('safe-remux')
})

test('Rescan is not an action', () => {
  expect(LIBRARY_ACTIONS.map((a) => a.id)).not.toContain('rescan')
})

test('no label or hint says Bulk', () => {
  for (const a of LIBRARY_ACTIONS) expect(`${a.label} ${a.hint}`).not.toMatch(/bulk/i)
})
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run --project node tests/actions.test.ts`
Expected: FAIL — the module does not exist.

- [ ] **Step 3: Write `LIBRARY_ACTIONS`**

From the audit's difference table (`…-audit-b-actions.md`), the union of both
scopes, minus Rescan and the two force variants:

| id | label | scopes |
|---|---|---|
| `repair` | Repair | file, selection |
| `look-up` | Look up metadata | file, selection |
| `edit-metadata` | Edit metadata | file |
| `give-artwork` | Give artwork | file, selection |
| `edit-tracks` | Edit tracks | file, selection |
| `subtitles` | Subtitles | file |
| `copy-report` | Copy report | file, selection |
| `show-in-folder` | Show in folder | file |

`edit-metadata` and `subtitles` are file-only for now — `MetadataDialog` takes
one file, and `SubtitleDialog` is 0.8.15's problem. `copy-report` gains a
selection scope because the Queue already proves the shape.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run --project node tests/actions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/shared/actions.ts tests/actions.test.ts
git commit -m "Name the actions once, for both scopes"
```

---

### Task 7: Actions, in all three lists

**Files:**
- Modify: `src/renderer/src/App.tsx` (the Library menu ~1512-1532; `repair`)
- Modify: `src/renderer/src/components/IntakePanel.tsx` (~282)
- Modify: `src/renderer/src/components/JobsPanel.tsx` (~509-522)
- Modify: `src/renderer/src/components/ResultsTable.tsx` (row controls; `onSubtitleWritten` is a dead prop — delete it and the regex hack in `App` that feeds it)
- Modify: `src/renderer/src/components/LibraryControls.tsx` (Rescan joins the list controls)
- Modify: `src/renderer/src/components/RepairDialog.tsx` (the mode choice)
- Test: `tests/dom/actions-menu.test.tsx` (create)

**Interfaces:**
- Consumes: `LIBRARY_ACTIONS`, `actionsFor` (Task 6); `actionableSelection`, `selectThrough` (`@shared/selection`); `summarizeRepair`, `repairOutcomes` (`@shared/bulk`).

- [ ] **Step 1: Write the failing tests**

```tsx
test('the toolbar menu is called Actions', async () => {})

test('no list says Bulk', async () => {
  // render each of the three panels; expect queryByText(/bulk/i) to be null
})

test('a row has its own Actions menu with the file-scope list', async () => {})

test('the row keeps a direct Repair button', async () => {})

test('Repair offers the three ways to run it', async () => {
  // the file's own mode, lossless only, allow a re-encode
})

test('an Action over a selection acts only on ticked rows that are on screen', async () => {
  // tick three, filter one away, open Actions, expect two paths and "1 hidden"
})

test('Rescan is in the list controls, not in Actions', async () => {})
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run --project dom tests/dom/actions-menu.test.tsx`

- [ ] **Step 3: Rename all three menus to Actions**

Label, `title`, `disabledTitle`, the selection-count tooltips, and every code
comment you touch. The Queue's menu keeps its three queue-management items —
Stop, Clear from the list, Copy reports — because that is what acting on a
queued repair means; it is renamed for the vocabulary, not re-stocked.

- [ ] **Step 4: Build the row's Actions menu**

`actionsFor('file')` through the existing `MenuButton`. The row keeps its direct
Repair button; the icon buttons that duplicate a menu item go.

- [ ] **Step 5: Fold the force variants into Repair**

`RepairDialog` gains a three-way choice — the file's own mode, lossless only
(`'safe-remux'`), allow a re-encode (`'force-transcode'`) — defaulting to the
file's own mode, and passes it as the existing `mode` argument to `repair`.
`summarizeRepair` already takes that argument and `repairOutcomes` already says
the counts back; re-summarise when the choice changes so the sentences follow
it. The menu items *Force lossless remux* and *Force transcode* go.

- [ ] **Step 6: Move Rescan to the list controls**

Same `refreshSelected` handler. Arrivals' "Rescan" is a different verb —
it restarts an arrival (`onRetry`) — so **leave Arrivals alone** and say so in
your report.

- [ ] **Step 7: Run the tests and the suite**

Run: `npx vitest run --project dom tests/dom/actions-menu.test.tsx`, then `npx vitest run`.

- [ ] **Step 8: Commit**

```bash
git add -u && git commit -m "Retire the word Bulk, and make Repair carry its own options"
```

---

### Task 8: The same selection everywhere

**Files:**
- Modify: `src/renderer/src/components/IntakePanel.tsx` (select-all; hidden ticks)
- Modify: `src/renderer/src/components/ResultsTable.tsx` (header box label and hint)
- Test: `tests/dom/selection-parity.test.tsx` (create)

**Interfaces:**
- Consumes: `selectThrough`, `actionableSelection` (`@shared/selection`).

The Queue already has its header box and shift-click — the spec is stale. Three
real differences remain (audit B §7).

- [ ] **Step 1: Write the failing tests**

```tsx
test.each(['library', 'arrivals', 'queue'])('%s select-all adds the visible rows to the selection', () => {
  // tick a row, filter it away, select-all: the hidden tick survives
})

test.each(['library', 'arrivals', 'queue'])('%s reports ticks the filters are covering', () => {})

test.each(['library', 'arrivals', 'queue'])('%s header box says what it will do', () => {})

test('shift-click after select-all takes the same run in every list', () => {})
```

- [ ] **Step 2: Run them and watch them fail**

- [ ] **Step 3: Make Arrivals' select-all merge rather than replace**

- [ ] **Step 4: Give Arrivals the hidden-tick count**

Through `actionableSelection`, which the other two already use.

- [ ] **Step 5: Give the Library header box the toggling label and the shift hint**

- [ ] **Step 6: Run the tests and the suite**

- [ ] **Step 7: Commit**

```bash
git add -u && git commit -m "One selection, three lists"
```

---

### Task 9: Say what changed

**Files:**
- Modify: `README.md`
- Modify: `src/shared/release-notes.ts` (a 0.8.14 entry, by hand)
- Modify: `docs/superpowers/specs/2026-12-15-rules-and-actions-review-design.md` (Part 4: mark the workbench half as 0.8.15; correct the three stale claims)
- Modify: `docs/superpowers/backlog/2026-12-29-everything-remaining.md`
- Test: `tests/release-notes.test.ts` (it pins the newest entry's shape — follow it)

- [ ] **Step 1: Write the 0.8.14 entry**

Lead with Settings, because that is what a person opens and finds rearranged.
Then the Actions rename, then Repair's options, then selection. Say plainly that
no setting changed its value and nothing needs reconfiguring — a user who opens
a rearranged Settings wonders exactly that.

- [ ] **Step 2: Correct Part 4 in the spec**

Mark the workbench half **0.8.15**. Strike §6.6's claim that the Queue has no
select-all box, the "same list as the per-file menu" phrasing, and §7.2's "exactly
two settings". Leave the design intact — only the stale facts go.

- [ ] **Step 3: Update the README's Settings description to the seven**

- [ ] **Step 4: Update the backlog**

0.8.14 shipped; 0.8.15 is the workbench, from audit A.

- [ ] **Step 5: Run the suite and the typecheck**

Run: `npx vitest run`, `npm run typecheck`, `npm run renderer:build`.

- [ ] **Step 6: Commit**

```bash
git add -u && git commit -m "Say what the restructure changed, and what it did not"
```
