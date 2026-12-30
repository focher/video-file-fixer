# What 0.8.14 was executed on

Release 0.8.14 shipped 2026-12-30 as the first half of rules-and-actions
Part 4. The SDD ledger that held these decisions is git-ignored scratch and
is gone; this is the part worth keeping.

Plan: `docs/superpowers/plans/2026-12-30-settings-and-actions.md`.
Spec: `docs/superpowers/specs/2026-12-15-rules-and-actions-review-design.md`,
Part 4. Range: `cef8cab..46e72d9`, 27 commits.

## The split

Part 4 ships as **two** releases. This one is broad and shallow — Settings
12→7, the word *Bulk* retired, Repair's options, selection parity. 0.8.15 is
the workbench: the fixed action bar, deleting `SubtitleDialog`, and per-track
Translate and Resync becoming queued actions. That half is architectural — it
must not reintroduce the 0.7.11 orphaning defect — and pairing a risky change
with a 2500-line move in one release served nobody.

No *Audio* and no *Name* action shipped here. The spec names them only as
buttons on an action bar that is 0.8.15's, and neither has existing content to
move into it. Inventing two feature surfaces is not restructuring.

## Three places the spec had gone stale

Found by audit before any code was written, corrected in the spec by Task 9:

1. §6.6 said the Queue has no header select-all box. It has one
   (`JobsPanel.tsx`), and shift-click works there. Three real differences
   existed instead, and those were fixed.
2. Part 4 said Actions "carries the same list as the per-file menu". There
   was no per-file menu — per-file controls were icon buttons. This release
   created the list (`src/shared/actions.ts`) and both menus that render it.
3. §7.2 said "exactly two settings are read by more than one rule". **Three**
   are: `preferredVideoEncoding` (3 rules), `preferredSubtitleLanguage` (2),
   `aacBitratePerChannel` (2). The naming templates are *not* shared —
   `RULE_DIALS` holds them under `check.naming-mismatch` alone. The count was
   stale; the rule §7.2 states was applied to all three.

## Why the Settings move was safe

`AppSettings` is a flat interface of 91 keys and the stored JSON is an opaque
map of them (`src-tauri/src/settings.rs`: "the shape is deliberately opaque
here"). Section identity lives only in `settings-sections.ts` and a
localStorage id that `sectionFrom` already tolerated being unknown. So
regrouping moved React, not data, and **no migration was needed** — the whole
of "no user reconfigures anything" is that no key was renamed or retyped.
`defaults.ts` and `types.ts` are byte-identical across the entire release.

Two mechanisms carried that claim rather than asserting it:

- **`src/shared/settings-homes.ts`** — `SETTING_HOMES` maps every key to its
  section and `RULE_DIALS` maps every rule to the dials it reads. A test
  proves `SETTING_HOMES` total over `DEFAULT_SETTINGS`.
- **A `data-setting` attribute on every control**, and one exhaustive DOM test
  asserting each of the 91 keys is reachable in the section it was filed
  under. The whole-branch review deleted one attribute in each of the seven
  sections in turn; every one went red, including a dial behind a collapsed
  card, a nested `RemoteHost` field and a shared `ServiceFields` prop.

`sectionFrom` gained a `MOVED` table for the ten retired section ids. Four of
those ten map to `rules`, which is also the fallback for an unknown id — so
deleting them left the suite green. `MOVED` is therefore exported and pinned
by its own test.

## The defect class, again

Eighteen instances of "a user-visible string that asserts more than the code
knows" were found across 0.8.12 and 0.8.13. This release produced **nine
more**, every one caught in review:

- Four action hints written from the action's name rather than its handler —
  `repair` ignoring Report-only and mode-forbidden re-encodes, `edit-tracks`
  claiming names and order when it sets one language, `give-artwork` claiming
  it attaches one to each, `look-up` claiming it writes.
- `give-artwork` then claimed a replace capability that only the metadata
  screen has.
- Nineteen strings across fourteen files still pointing at dissolved Settings
  sections, several printed on the card that now held the dial.
- The Preferred audio language hint saying "this decides" when
  `resolvePrimaryLanguage` consults it only first among several fallbacks.
- Three sentences in the release note itself: a wrong shared-dial count, a
  claim Rescan left all three menus when it left one, and a claim both menus
  carry the same list when they carry 8 and 5.

Two guards now exist against recurrence:
`tests/settings-dead-section-names.test.ts` fails the build when live text in
`src/` or the README points at a section that does not exist, and
`tests/artwork-bulk.test.ts` pins the Give artwork warning clause by clause.

## The warning that nearly left the product

Retiring *Bulk* replaced an inline menu hint with a shared one, and the
shared one was two sentences where the old was five. The three lost promises
were the ones 0.8.13 was built to add: that Give artwork **renames** a file to
the naming pattern, that it **refuses** files on another machine, non-MP4
files and files whose repairs are written elsewhere rather than copying them,
and that the run reports how many of each.

`ArtworkRunBanner` still carries the refusals and counts — but only *after*
the run, and the rename was in neither. Fixed by giving `LibraryAction` an
optional per-scope hint and restoring the old text byte for byte to the
selection scope, each clause re-derived as true of the code.

Then the seam itself turned out to be unpinned: changing
`hint: hintFor(action, scope)` to `hint: action.hint` at the call site left
the whole suite green. That is exactly how the warning was lost in the first
place — the unit tested, the caller not. A DOM test now asserts what the
rendered menus actually say.

## The pre-tag gate earned its keep

The CI simulation — the full suite with ffmpeg removed from `PATH` — failed
on `tests/runner-batch.test.ts` with `ENOTEMPTY` on `rmdir`. The file was
untouched by this release and passed 4/4 in isolation: a race that only loses
under full-suite parallelism, because `afterEach` called the synchronous
`cancelAll()` and then removed the directory while a cancelled job's child
process and the runner's own `mkdir` were still in flight.

Chasing it found **two real bugs in shipped runner code**:

1. `runFfmpeg` added its abort listener *after* spawning, so a signal that had
   already aborted never fired it.
2. A cancel landing during the pre-ffmpeg checks made `repair()` return
   quietly, leaving the job on `running` forever — "Cancel all" could strand
   a row in the app.

Both are gated on `signal.aborted`, so no uncancelled repair reaches either
line and the Primary Directive is untouched. **(1) is probably a no-op in the
packaged app**: `tauriHost.spawnProcess` does not start synchronously, so a
same-tick `terminate()` sends its IPC before the start IPC. The node host used
by tests does spawn synchronously, which is why the mutation is caught at all.
The release note therefore claims only (2), which is real in the app.

## Known open, carried forward

- A file whose mode is **Report only** is still counted by a Give artwork run
  as given a picture while the queued repair writes nothing and renames
  nothing. Pre-existing, on the 0.8.13 open-items list, and now also false for
  two clauses of both artwork hints. Fixing it means changing which files a
  run writes to.
- **Nobody has run the application.** Every judgement about layout in this
  release was made from CSS and the DOM. Two things only a screen settles: the
  new bare-`h4` group headings where a `[data-block] > h4` can sit next to a
  `section > h4` (Connections with the remote host on), and the Rules section
  with all ~50 cards expanded.
- Every row's Actions button shares the accessible name "Actions".
