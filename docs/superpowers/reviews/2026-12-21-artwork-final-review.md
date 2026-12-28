# Final whole-branch review — artwork

*Range `54fe09d..c7860b3`, 23 commits, reviewed 27 December 2026.*

Reviewed in four passes: the header writer and the ladder; the two consumers
(Arrivals, Library); the runner's fast paths against the Primary Directive;
then the renderer and the accumulated deferred list. Everything below that is
stated as fact was either read in the file named or demonstrated with a
throw-away test run against this checkout. The working tree is clean and no
scratch file survives.

**Verdict: ship with fixes.** One Critical and seven Important, of which the
Critical and two Importants are Primary-Directive failures of the same class
the plan spent three rounds on — found in predicates the plan's fix did not
reach. None of them is caused by the artwork code itself, but one of them is
made live by it, and all three are closed by the same change.

---

## Strengths

Worth saying first, because the rest is a list of faults and the work is
better than that list reads.

- **`putHeader`'s `free` absorption is correct and carefully bounded**
  (`src/shared/plex/itunes-atoms.ts:796-880`). The three disqualifiers — a
  size-zero box that swallows `mdat`, a 64-bit header the undo could not
  reproduce byte-for-byte, a combined span past 4 GB — are each the right
  guard for the right reason, and the undo restores the original `moov` *and*
  the eight bytes of the absorbed `free` header, which is exactly what the
  walk needs to not run off the chain. `neverAppend` is the whole of the
  difference between the tag writer and the picture writer, and it is not a
  public choice. This is the part of the feature that could have produced
  §5.5 and does not.

- **The ladder cannot fail a repair.** Every `await` in
  `artwork-source.ts` is wrapped where it happens, not left to a caller:
  `names()` swallows a list failure, `firstPicture()` swallows a read
  failure, `sibling()` caches the `.catch(() => undefined)` promise,
  `fetched()` wraps the whole rung, and `find()` is the only export. I could
  not construct a path through it that throws.

- **Nothing writes to an arrival's source.** `putArtwork` is called with
  `target` in both branches (`intake/run.ts:860`, `:1095`); `stageArtwork`
  writes into the staging folder; `conversionSettings` forces
  `outputPlacement: 'output-dir'`, which is what makes every in-place path in
  the runner decline. Verified by reading all four call sites, not inferred.

- **`tests/header-only-plan.test.ts` is the best test file on the branch.**
  The two-table shape — one row per repair module asked twice, once as the
  file really is and once with the anchor satisfied, plus one row per plan
  field in isolation — is what R17 insisted on, and it does what a guard is
  supposed to do: nineteen of twenty-one classifications fail a test if
  flipped, and the two that do not are marked as such. The row for
  `repair.custom-requests` even records *why* it is header-only anyway.

- **`-tag:v`, `-c:v`, `-profile:v`, `-filter:v` and `-bsf:v` are all scoped to
  the real video ordinal** (`command.ts:447, 605, 611`), the poster is mapped
  last with its own `copy` codec, and `coverTracks = toMp4 && !poster` means a
  new picture replaces rather than joins. The one thing that makes an MP4
  muxer refuse a header is tested rather than merely commented.

- **The report-mode and setting-off gates are in the right place** — before
  the write, not after it (`library-artwork.ts:159`, `tauri.ts` computes
  `runAs` before `posters.stage`). The comment explaining why is accurate.

- **`posterStore`'s "no exit that does not pass through here"** is the right
  shape for a resource whose owner outlives the batch that made it, and the
  `noteJob(job)` immediately after `hold()` — for jobs `enqueue` finishes
  where it stands — is the kind of thing that is usually found in production.

---

## Constraint checks

| Constraint | Result |
|---|---|
| No commit mentions Claude / Anthropic / Co-Authored-By / Generated with / the other product name | **Pass** — `git log --format='%H%n%B'` over all 23, case-insensitive, zero hits for `claude|anthropic|co-authored|generated with|video file fixer|plexfixer|noreply` |
| `-c copy` always for real video | **Pass** — no new encoder path; the poster is `-c:v:N copy` |
| MKV never gets artwork | **Pass** — `toMp4` gate in `command.ts:261`, `targetContainer !== 'mp4'` in `intake/run.ts:809` and `library-artwork.ts:155` |
| A new picture replaces, never joins | **Pass** — `coverTracks = toMp4 && !poster`; `moovWithTags` writes `covr` as a single entry |
| A file with artwork is left alone unless asked | **Pass**, with a caveat — Arrivals test with `readArtwork`, the Library with `coverArtStreams`; see Minor 4 |
| Report mode writes nothing, not even a temp file | **Pass** — `library-artwork.ts:159`; `intakeMode` cannot be `report` from the UI (`SettingsPanel.tsx:1907-1908`) |
| Setting off means today's behaviour | **Pass**, with a caveat — see Minor 5 |
| Nothing writes to an arrival's source | **Pass** — verified at all four call sites |
| No test writes to `/Volumes/MEDIA` | **Pass** — every new test uses `mkdtemp(tmpdir())`; the only `/Volumes` strings in `tests/` are in pre-existing fixtures that never touch a filesystem |
| Targeted suite | **Pass** — the 11 artwork-touching files: 243 tests, all green; `npm run typecheck` clean |

---

## Issues

### Critical

**C1. A Dolby Vision profile 7 conversion can be replaced by an index move and
reported `repaired`.**

- `src/shared/plex/faststart.ts:14-32` (`isIndexMoveOnly`), consumed at
  `src/shared/plex/runner.ts:1922`.
- `isIndexMoveOnly` enumerates what disqualifies a plan — the same failing-open
  shape `isHeaderOnlyPlan` had, and it does not name `dolbyVision7To81`. A
  profile-7 MP4 already tagged `dvh1`, with its index at the back, plans a DV
  conversion and an index move; `isIndexMoveOnly` says true; `repair()` runs
  `qt-faststart` instead of ffmpeg, the converted video stream produced two
  statements earlier is cleaned up unused at `runner.ts:2385`, and
  `indexMoveMismatch` passes because the stream list and the duration are
  unchanged. The job finishes `repaired` with a profile-7 file that will not
  direct play.
- Demonstrated: with `codecTag: 'hvc1'` the plan's `videoCodecTag` is `dvh1`
  and the mismatch check saves it (`isIndexMoveOnly` false); with
  `codecTag: 'dvh1'` it returns **true**, with `dolbyVision7To81` set,
  `strategy: 'remux'`, `requiresTranscode: false`, no track changes.
- Pre-existing — `faststart.ts` is not in this diff. It is here because the
  brief asked for every remaining way a file can be reported fixed when the
  work did not happen, and because this is the third predicate answering the
  same question with a different answer.
- Fix: see "The one change that closes all three", below.

### Important

**I1. `isTagEditOnly` has no `askedFor` anchor, so a rule-requested rewrite
plus any tag write finishes as `repaired` with only the tag written.**

- `src/shared/plex/mp4-tags.ts:146-150`, consumed at `runner.ts:1680`.
- This is deferred finding **[220]**, and it is worse than its label and worse
  than the ledger's note that "it needs a hand edit to reach". A user script
  with `fix remux` produces a `UserRequest{kind:'rewrite'}`
  (`modules/script/module.ts:81`), which `customRequests` turns into
  `strategy: 'remux'` plus an action label and **no plan field at all**
  (`repairs/custom-requests.ts:68-74`). Any tag write on the same file —
  by hand, or from a lookup, since `auto-metadata` folds the looked-up tags
  into `planEdits` and `manualMetadata` lifts them into `plan.metadataTags` —
  gives `isTagEditOnly` everything it wants.
- Demonstrated: an MP4 with one rule (`fix remux`) and one hand tag produces
  `actions: ["Remux: rewrite the file, asked for by “Normalise everything”",
  "Write the metadata you set (1 file tag)"]`, `isHeaderOnlyPlan: true`,
  `isTagEditOnly: true`, `canWriteWithMp4Tags: true`. The job writes the
  title with `mp4tags` and reports `repaired`. The plan's own action list,
  which `describePlan` puts in the log, says the file was going to be
  rewritten.
- `isArtworkEditOnly` is closed against exactly this by R18's `askedFor`
  anchor. `isTagEditOnly` is the same predicate with the anchor missing.

**I2. `isIndexMoveOnly` also ignores `metadataTags`, so a tag edit can be
silently replaced by an index move the plan explicitly declined.**

- Same predicate as C1; `runner.ts:2024-2035` writes `plan.metadataTags` into
  the header only inside the `if (!probed)` branch, so the qt-faststart path
  writes no tags at all, and the `-metadata` arguments in `finalArgs` are
  never run.
- `analyzeEditOnly` on a non-faststart MP4 sets `plan.faststart: false` — it
  deliberately leaves the index where it is — but `isIndexMoveOnly` reads
  `file.faststart === false`, not the plan's answer. Demonstrated: a hand
  title edit on a non-faststart MP4 gives `metadataTags: {title: …}`,
  `strategy: remux`, `planFaststart: false`, `isIndexMoveOnly: **true**`.
- `tryTagsOnly` normally catches this first, so the live routes are the three
  places it declines: a remote host (`runner.ts:1671`), an output placement
  that is not in-place (`:1674`), and no `mp4tags` binary (`:1670`). The
  second of those is an ordinary setting. The result is the index moved
  against the plan, the tags dropped, and `repaired`.
- Any staged poster is dropped on this path too, silently — no log line, since
  `putArtworkInPlace` is not on it either. That part *is* this feature's.

**I3. The dialog tells the user an artwork-only save copies the film and
changes nothing.**

- `src/shared/plex/edit-only.ts:235-250` (`writeCost`), shown as the
  "Save this alone" cost line in `MetadataDialog.tsx:616`.
- `writeCost` has a branch for `isTagEditOnly` and none for
  `isArtworkEditOnly`, so an artwork-only edit falls through to
  `inPlaceVerdict`, which refuses it with `nothing-to-do`, and the line reads:

  > **Copies the file once — there is nothing to change.**

  Demonstrated on an in-place, faststart MP4 with `{replaceArtwork: true}`:
  `plan.actions: ["Write what you set (new artwork)"]`,
  `isArtworkEditOnly: true`, `writeCost: "Copies the file once — there is
  nothing to change."` Both halves are false — `tryArtworkOnly` writes the
  header where the file lies and copies nothing, and the picture is the
  change.
- This matters more than a wrong string usually would: R13 declined the cheap
  option precisely because "a control that silently does nothing directly
  contradicts" the direction the user gave. A control that tells the user it
  will copy a 60 GB film to do nothing is the same untruth wearing a sentence.
- Fix: one branch beside the existing one —
  `if (isArtworkEditOnly(result) && isMp4Container(result.file.extension))
  return 'Written into the file’s header — nothing is copied.'`

**I4. The artwork-only path's only failure report is `blocked`, and its reason
is either missing or false.**

- `runner.ts:1503-1535` (`putArtworkInPlace`) and `:1596-1611`
  (`tryArtworkOnly`'s `written ? 'repaired' : 'blocked'`).
- Deferred **[216]** and **[217]**, which interact and are together worse than
  either. Two of the three ways the write can decline produce a red,
  `blocked` row with no true reason:
  - the staged picture is missing or zero-length → `return false` with **no
    log line at all** (`:1511`), so the row says blocked and the log says
    nothing;
  - the file already carries that exact picture → `moovWithTags` returns
    `undefined`, `putHeader` returns `'The file already said all of it.'`, and
    `putArtworkInPlace` reports it under the heading **"No artwork: there is
    no room for it beside the header"** followed by the R16 wording about
    nothing ever rewriting the file. The one case where everything is fine is
    reported as the one case where nothing can be done.
  - **[182]** is the same family: `putArtwork` in `intake/run.ts:720` lacks
    `stageArtwork`'s zero-length guard, giving Arrivals a second route into
    the same wording.
- This is the sole user-visible outcome of the path R13 built. Three strings
  and one branch.

**I5. There is no way to give a Library file with no artwork a picture.**

- `MetadataDialog.tsx:195` (`worthDoing`), `:657-661` (both buttons gated on
  it), `:372` (the replace control appears only when `hasArtwork`).
- For an MP4 that carries no `covr` and needs nothing else: the replace
  checkbox is not offered (correctly — there is nothing to replace), so the
  edit is empty, `worthDoing` is false, and **Save this alone** and **Save and
  repair** are both disabled. Pressing Repair instead plans `strategy: 'none'`,
  `enqueue` finishes it as nothing to do, and `posterStore.noteJob` removes
  the poster that was staged a line earlier. The file can never be given one.
- That is the majority case in the measured library — §5.1, twenty of
  twenty-five recent files carry no `covr` and nothing else is wrong with
  them — and §7.5's own words are "A file with no artwork is the one somebody
  most wants to give one to". `Artwork.tsx:76` says the empty slot is "where
  the control to do that will go".
- Strictly outside the plan: Task 9 Step 5 asked only for the replace
  checkbox, and §3 makes backfilling a non-goal. But giving one named file a
  poster is not backfilling, and the follow-on's bulk artwork application
  cannot be built without it. The back end is already there —
  `analyzeEditOnly` counts `wantsArtwork`, `isArtworkEditOnly` and
  `tryArtworkOnly` handle it — so this is a UI gate and an `isEmptyEdit`
  intent, not a new path.

**I6. The episode sibling rung trusts the folder and never checks the show.**

- `artwork-source.ts:191-213` (`fromEpisodes`); deferred **[146]**.
- `guessEpisode(name)` is called for its season and its `show` is discarded,
  so every readable file found under `request.directory` to a depth of 3 is a
  candidate, ranked only by distance from the wanted season number. The film
  rung refuses to do this — `sameFilm` insists on a stem match — and the spec
  gives the reason in §7.1: "a wrong poster written into a file is worse than
  no poster at all". The asymmetry has no stated justification.
- It is harmless under the layouts §5.6 measured (`TV Shows/Show/files`,
  because the Library roots at `dirname(file.path)` and Arrivals at the
  computed destination). It is not harmless under a fully flat
  `TV Shows/<every episode of every show>`, which is a layout plenty of
  libraries have and which this app does not control: a Landman S2 episode
  would be handed whichever S2 file sorts first, from any show.
- Fix: carry the show on `ArtworkRequest` (the Library already has it in
  `tags.show`, Arrivals in `item.match`) and, when it is known, require
  `guessEpisode(name)?.show` to match it. Fall back to today's behaviour when
  it is not.

**I7. Shipping as 0.8.8, whose release note says nothing about artwork.**

- `package.json:3`, `src-tauri/tauri.conf.json:4`, `src/shared/release-notes.ts:37`.
- Two new settings and a visible behaviour change land under a version whose
  in-app note is about arrival dismissals. The module's own header says
  "Adding a release means adding an entry here, newest first, in the same
  commit as the version bump."
- Flagged, not fixed: the standing rule is that a version bump is yours to
  call. 0.8.9 plus one entry is the whole of it.

### Minor

1. **`imageRequests` returns at most one path** while its name, its doc ("in
   the order to try them") and its caller's `const [path] = …`
   (`artwork-source.ts:267`) all imply a sequence. The consequence is that a
   TV season with no posters on TMDB — common for small shows — falls through
   to no artwork rather than to the series' posters, which the same module's
   header says has 181 of them. `metadata/artwork.ts:38-48`.
2. **The qt-faststart path drops a staged poster with no log line** — the
   feature's own half of I2. Harmless to the file, invisible to the user.
3. **`moovWithTags` assumes an 8-byte `moov` header**: it scans children from
   offset 8 (`itunes-atoms.ts:435, 474`) while `writeHeader` may hand it a box
   whose `header` is 16. Pre-existing and unreachable — a `moov` past 4 GB —
   but the failure mode is a rebuilt header with the real children lost, so it
   is worth a two-line guard rather than a comment.
4. **Two tests for one question.** Arrivals asks "does this file already carry
   a picture" with `readArtwork` (`intake/run.ts:680`); the Library and the
   dialog ask with `coverArtStreams` (`library-artwork.ts:169`,
   `MetadataDialog.tsx:99`). They disagree for a `covr` ffprobe does not
   surface as `attached_pic`, which shows up as a dialog that draws the
   picture and offers no replace control.
5. **With `artwork: false` the panes still read and draw `covr`.** Defensible —
   the setting is "Give files artwork", and a local header read is not a scan,
   a request or a temp file — but it is a read that did not happen before the
   branch. Worth a ruling rather than a change.
6. **`posters.stage()` is awaited per file inside the batch loop**
   (`tauri.ts:1709`). On a large selection of films with no siblings, every
   file costs a TMDB images call plus an image download before its job is
   queued. The finder's cache does nothing for films, which key by stem.
   Consistent with the loop's existing shape (the lookup is serialised too),
   so this is an observation, not a defect.
7. **The Library stages its poster beside the user's film**
   (`library-artwork.ts:194`) rather than in the scratch directory. It is a
   dotfile and it is removed when the job ends, but not on shutdown — the
   ledger's R14 already records that leak, and this is where it lands.
8. **Deferred [179], [180], [183], [221], [233], [239], [240], [141]–[147]
   excluding [146], [258], [259], [99]–[112], [124], [160]–[171], [181],
   [218], [219]** — triaged below rather than re-argued here.

---

## The one change that closes C1, I1 and I2

Three predicates answer "can this plan skip the rewrite?" and all three get it
wrong in the same direction:

| Predicate | File | Blind to |
|---|---|---|
| `isHeaderOnlyPlan` | `mp4-tags.ts:215` | **fixed this round** — now a total whitelist |
| `isTagEditOnly` | `mp4-tags.ts:146` | a rule-requested rewrite (no `askedFor` anchor) |
| `isIndexMoveOnly` | `faststart.ts:14` | `dolbyVision7To81`, `metadataTags`, a rule-requested rewrite |

R15's shape is right and should be finished rather than repeated. Two steps:

1. **Give the rewrite request a plan field.** `customRequests` is the only
   thing in the app that asks for the whole film to be written and records it
   nowhere — `remuxParts` is prose. Add `userRewrites?: string[]` to
   `RepairPlan`, set it in `custom-requests.ts` beside `remuxParts`, and
   classify it `'needs-a-rewrite'` in `PLAN_FIELDS`. The `Record<keyof
   RepairPlan, …>` then forces the classification, `isHeaderOnlyPlan` catches
   it without the `askedFor` anchor doing the work alone, and `isTagEditOnly`
   is fixed for free.
2. **Make `isIndexMoveOnly` a whitelist over the same table.** It is asking
   the same question with a narrower answer; it should share `PLAN_FIELDS` and
   add only its own extra conditions (`file.faststart === false`, the codec
   tag already matching). That is what kills C1 and I2 together, and it means
   the next plan field added fails one test instead of three.

Cost if the whitelist is initially too strict: a repair that could have been a
two-second index move takes the ordinary remux — slow, never incorrect. That
is the trade R15 already accepted.

---

## Triage of the 36 deferred findings

### Fix before shipping (6)

| # | What | Why it is worse than Minor |
|---|---|---|
| **[220]** | `isTagEditOnly` has `isHeaderOnlyPlan`'s old blind spot | Promoted to **I1**. Demonstrated reachable from a rules-built plan with a looked-up tag, not just by hand. Reports `repaired` without doing what the plan's own action list says. |
| **[216]** | missing/empty staged picture yields `blocked` with nothing in the log | With [217] and [182], the artwork-only path's only failure report is wrong or absent. Promoted to **I4**. |
| **[217]** | "already has the identical picture" reports "no room" | The one benign outcome is reported as the one hopeless one, in the R16 wording that was written to stop exactly this sort of untruth. |
| **[182]** | `putArtwork` lacks `stageArtwork`'s zero-length guard | Same wording, second route, Arrivals this time. One `if`. |
| **[146]** | `guessEpisode`'s `show` is discarded | Promoted to **I6**. The only deferred item that can write a *wrong* picture into a file, against the spec's own stated rule. |
| **[259]** | §7.4 line 371 contradicts the amended §7.5 | A doc edit with no risk. Leaving a self-contradicting spec is a cost the Apple follow-on pays, and R19's amendment is the thing it contradicts. |

Borderline, and cheap enough that I would take them in the same round:
**[221]** (`MetadataDialog`'s `identified` is never cleared, so a match can
drift from hand-edited tags and the database rung fetches another film's
poster — rung 1 usually saves it, but a film with no neighbours is exactly the
case the fetch rung exists for) and **[180]** (the temp poster leaks if
`convert()` throws between `stageArtwork` and the `!job` drop — one `finally`).

### Safe to defer (30)

Grouped by why.

- **Untested-but-correct paths (12)** — [80], [81], [99], [100], [110], [111],
  [112], [124], [181], [219], [239], [240]. Each names a branch whose
  behaviour I read and agree with; the gap is a pin, not a bug. [100]'s
  `skipIf(!hasFfmpeg)` is the repo's established pattern, and [239]/[240] are
  about a test file that is already the strongest on the branch.
- **Sibling-scan heuristics that degrade gracefully (5)** — [141] (` - `
  suffix lets an extra donate), [143] (the cap counts files that cost no
  read), [144] (`S02`-style folders unrecognised, so the show-wide fallback is
  lost), [145] (listing unbounded, walked once per season key), [147]
  (`names` declares an inline entry type). Every one of these costs a wrong
  *shape* or some wasted I/O, never a wrong film. The Apple follow-on
  re-points rung 2 and leaves rung 1 alone, so these stay worth fixing
  eventually — but not now.
- **Poster lifetime (3)** — [179] (`pendingArtwork` never cleared for a held
  item: a few hundred KB per item for the process's life), [183] (the
  recording stub's permanently-`running` job), and the shutdown leak R14
  records. All three are "a byte or a file outlives its use", none of them
  touches a media file.
- **Command-builder cosmetics (3)** — [160] (`args.filter('-i').length - 1`
  instead of a counter), [161] (the poster has no `outputs` entry, so an
  ffmpeg error naming its stream resolves to no track name), [162] (with no
  real video track at all the poster lands on `v:0`, which no repair
  produces). Only [161] is user-visible, and only in a failure that cannot
  currently happen.
- **Guards whose safety lives elsewhere (3)** — [171] (the poster guard
  accepts a directory or a zero-byte file — note the zero-byte half *is*
  checked at `runner.ts:1899` and `:1511`, so only the directory case
  remains), [233] (`rename`/`lookup` are header-safe only because their
  callers reject them), [142] (the film rung does not skip the request's own
  stem). Each is a correct outcome reached by an argument that is not written
  down in the predicate.
- **Documentation (2)** — [218] (the `types.ts` header's justification for its
  type-only import is false), [258] (above the 50-row ceiling nothing tells
  the user why the thumbnails are gone). [258] is one sentence and I would
  take it if the file is open anyway.
- **Already closed (2)** — Task 1's [66] records that nothing was deferred.
  The remaining entry is the Task 1 header itself.

**The pairs that interact**, since the brief asked: [216]+[217]+[182] are one
bug in three places (→ I4). [220]+[233] are both the `askedFor` anchor doing
work the plan's own fields should do (→ the `userRewrites` field above).
[141]+[142]+[146] are the sibling rung's three different standards of "is this
the same thing", of which only [146] can write a wrong picture.
[179]+[180]+R14's shutdown leak are one resource-lifetime question with three
exits.

---

## The rulings

Silence would mean agreement; I am not silent on three, and on two of those
the ruling is right and its execution is not.

- **R8, R9, R10, R11, R12, R14, R16, R17, R20 — agreed, no comment.** R9's
  guard is where the ruling put it (`runner.ts:1897-1899`) and the empty-file
  half closes most of [171] as a bonus. R17 was the right call and the test
  file it produced is the best thing on the branch.

- **R13 — the ruling is right; it shipped half-finished.** Declining the
  "make the inertness visible" option was correct, and `putArtworkInPlace`
  already existing made the implementer's "it would become a full rewrite"
  reasoning wrong, exactly as you said. But the path that got built tells the
  user two untrue things about itself: the cost line says it copies the film
  and changes nothing (**I3**), and its only failure report is a `blocked` row
  whose reason is missing or false (**I4**). A control that lies about what it
  will do and then lies about what it did is the same defect R13 refused to
  accept, arriving one layer down. These are four lines; they belong in the
  same round as the fix they complete.

- **R15 — right shape, applied to one of three predicates.** Not a wrong
  ruling: the whitelist is correct and `isHeaderOnlyPlan` is now sound. But
  the argument for it — "a predicate that must enumerate what disqualifies a
  plan will be wrong again the next time a plan field is added" — is true of
  `isTagEditOnly` and `isIndexMoveOnly` too, and both are still enumerating.
  C1 is that sentence coming true in a predicate nobody looked at.

- **R18 — agreed, with the consequence spelled out.** The `askedFor` anchor is
  doing load-bearing work that the plan's own fields should be doing, and
  because `isTagEditOnly` cannot use it (it must serve rules-built plans that
  carry looked-up tags), the custom-requests hole is closed on one path and
  open on the other. That is I1. The `userRewrites` field retires the anchor's
  second job and closes both.

- **R19 — agreed, and I checked the premise independently.**
  `MetadataMatch` (`src/shared/metadata/providers/types.ts:52-100`) carries
  `provider`, `id`, `kind`, titles, dates, ids, credits and a certification,
  and **no image field of any kind** — so there is genuinely nothing in hand.
  `find()` is `sibling() ?? fetched()` (`artwork-source.ts:278-282`), so for
  any file with a neighbour carrying a picture — most of this library, by §5.3
  — a fetched poster labelled "what would be written" would name a picture
  that will not be written, and the only way to produce the honest label is to
  run the ladder on pane open, which the same section forbids. The ruling is
  sound and the amendment is well written. Two notes, neither of which changes
  it: the amendment left §7.4 line 371 still promising the Library "shows what
  it is about to write before writing it (§7.5)" ([259], now in the fix list),
  and the dialogs' remaining single picture is drawn from `coverArtStreams`
  for the control and `readArtwork` for the image, which can disagree
  (Minor 4).

---

## What would make the Apple follow-on harder

The brief asked specifically about coupling between the ladder's rungs and the
database. Rung 1 is clean and needs nothing. Rung 2 is a half-seam.

1. **`fetched()` reaches around its own injection point.**
   `artwork-source.ts:262-275` calls `imageRequests()` and `imageUrl()`
   directly from `metadata/artwork.ts`, so only the *transport* is injected
   (`deps.ask`, `deps.get`) and the *vocabulary* is hard-wired. Adding Apple
   means editing `fetched()`, not adding a provider.
   **Recommend before the follow-on starts:** change `ArtworkDeps.ask` to
   return candidates that already carry a fetchable URL — `{url: string;
   aspectRatio: number}` — and move `imageRequests`/`imageUrl` inside
   `tmdbImages()`. Then `appleImages()` drops in beside it and
   `artwork-source.ts` never changes again.

2. **`metadata/artwork.ts` is named generically and is wholly TMDB.**
   `ImageCandidate.filePath` is a TMDB path fragment, `imageRequests` emits v3
   paths, `parseImages` reads the literal keys `posters`/`backdrops`,
   `imageUrl` hardcodes `image.tmdb.org/t/p/` and the `w780`/`w1280`
   vocabulary. Only `pickImage` and `TARGET` are provider-neutral. Either
   rename it `metadata/tmdb-artwork.ts` and keep `pickImage` where the ladder
   can share it, or split those two out now — it is a five-minute move today
   and a merge conflict later.

3. **`from: 'themoviedb.org'` is a literal in `fetched()`**
   (`artwork-source.ts:272`), and it reaches the user through
   `Took the artwork from …` in the Arrivals log and the Library job message,
   and through `MetadataDialog`'s help text ("or one fetched from
   themoviedb.org when nobody is in", `MetadataDialog.tsx:386`). Both are
   asserted in tests. It should come from the provider bundle.

4. **Two call sites build the finder,** each spelling
   `...tmdbImages(settings, fetch)` — `intake/run.ts:692` and
   `library-artwork.ts:135`. A single `artworkProviders(settings, fetch)`
   factory would make the swap one edit instead of two that can drift.

5. **The clipboard and bulk-apply work needs I5 first.** Pasting a picture
   onto a file, or applying one across a selection, is an edit whose only
   content is artwork on a file that has none — and today both dialog buttons
   are disabled for exactly that edit. The back end R13 built (`wantsArtwork`
   in `analyzeEditOnly`, `isArtworkEditOnly`, `tryArtworkOnly`) is the right
   shape and already handles it; what is missing is the UI gate and an
   `isEmptyEdit` that counts "set artwork" as well as "replace artwork".
   Building I5 now means the follow-on inherits a working path instead of
   discovering a disabled button.

6. **`net.rs` is a fixed prefix list** (`src-tauri/src/net.rs:51`), so Apple's
   `uts-api.itunes.apple.com` and `is*-ssl.mzstatic.com` are two more lines —
   no structural problem, just a reminder that the second one is a wildcard
   host and the list does not do wildcards.

7. **Not a problem, worth knowing:** `Artwork` is `{bytes, kind:'jpeg'|'png'}`
   and `sniffArtwork` decides by magic bytes, so whatever Apple serves is read
   and written correctly without a change. The `READ_CAP`, `DEPTH` and
   `sameFilm` constants in rung 1 are provider-independent and survive intact.

---

## Declined to judge

One line each, with the reason, for the executor to rule on.

- **The choice of TMDB as the database** — superseded by the user's direction;
  the brief rules it out of scope.
- **§5.6 / §10's `place.ts` season-folder mismatch** — the spec records it as
  found-here-not-fixed-here, and the sibling scan is deliberately written to
  work under either layout.
- **`qt-faststart`'s verification depth generally** — `indexMoveMismatch`
  compares stream kinds, codecs and duration and nothing else. I judged the
  predicate that routes work to it (C1, I2) and not the verifier itself, which
  is pre-existing and not this feature's.
- **The side-by-side layout at narrow widths** — spec §9 leaves it to the
  builder and the renderer tests here are source assertions, so I could read
  the CSS but could not exercise it.
- **Whether a `w780` poster reliably fits a typical `free` hole** — a
  measurement against real files, not a code question. §5.4 says the holes run
  to megabytes and §5.2 says the pictures run to 330 KB, which I took as
  settled.
- **`mp4tags`' own behaviour** — third-party, and the runner already puts the
  index back when it moves it.
- **`MetadataEdit.match` carrying a whole provider answer through the edit** —
  it is only read by the ladder and never written, which is what the comment
  says; I have no objection, only noted it because [221] is about it going
  stale.

---

## Assessment

**Ready to merge?** With fixes.

**Reasoning:** The artwork code itself is careful, degrades correctly at every
rung, and never writes a header past the film — the anti-goal this design was
built around is met. What is not met is the Primary Directive, in two
predicates nobody opened: `isIndexMoveOnly` will finish a Dolby Vision
conversion as `repaired` having only moved the index, and `isTagEditOnly` will
finish a rule-requested rewrite as `repaired` having only written a tag. Both
are pre-existing, both are the exact failure this plan spent three rounds
fixing in a third predicate, and both are closed by finishing R15's whitelist
rather than by anything new. Beside those, the control R13 insisted on
building still misreports its cost and its failures, which is four lines and
should not be the thing a user meets first.
