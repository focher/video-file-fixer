# Scoped re-review — final fix wave, artwork

*Range `c7860b3..163da21`, seven commits, re-reviewed 27 December 2026.*

**All nine items ADDRESSED.** One **Important** new defect introduced by the I5
fix, and one **Critical** pre-existing defect found while hunting the Primary
Directive — the same bug as C1/I1 in a **fourth** predicate the fix wave did not
touch. Recommendation below.

---

## Finding verdicts

- **C1 + I1 + I2 — the three predicates** — **ADDRESSED.** `RepairPlan.userRewrites?:
  string[]` (`src/shared/types.ts:484`), carried on `PlanFragment`
  (`modules/framework.ts:381`), merged by the engine (`modules/engine.ts:182-184`),
  set by `customRequests` (`modules/repairs/custom-requests.ts:85`), classified
  `'needs-a-rewrite'` (`mp4-tags.ts:195`). The table's one reading is
  `rewriteFields()` (`mp4-tags.ts:216`), consumed by `isHeaderOnlyPlan`
  (`mp4-tags.ts:248`) and `isIndexMoveOnly` (`faststart.ts:58`). `isTagEditOnly`
  is fixed by the field alone, with no new code in it.
- **I3 — `writeCost` lied about an artwork-only save** — **ADDRESSED.**
  `edit-only.ts:263-264` returns *"Written into the file's header — nothing is
  copied."* for `isArtworkEditOnly` on an MP4; MKV still bills as a copy.
- **I4 — `blocked` with no reason, and a false "no room"** — **ADDRESSED** at all
  three sites. `TagWrite.why` (`itunes-atoms.ts:645`) is set at each of
  `putHeader`'s five exits; `putArtworkInPlace` (`runner.ts:1519`) returns three
  answers and logs the missing/empty case; `tryArtworkOnly` reports
  `already-right` (`runner.ts:1686`); `intake/run.ts:733` gained the zero-length
  guard and the same three-way wording.
- **I5 — a Library file with no artwork could never be given one** —
  **ADDRESSED.** `MetadataEdit.setArtwork` (`types.ts:1372`), counted by
  `isEmptyEdit`/`changesAnything` (`metadata.ts:346,374`), by `wantsArtwork`
  (`edit-only.ts:151`), recorded in `askedFor` (`edit-only.ts:564`), offered as
  the other arm of `hasArtwork` in `MetadataDialog.tsx:398-414`. End-to-end test
  writes the neighbour's bytes with `job.command` undefined and the file size
  unchanged. **See New Breakage 1 — the control is offered on Matroska files too.**
- **I6 — the episode rung discarded `guessEpisode`'s `show`** — **ADDRESSED.**
  `ArtworkRequest.show` (`artwork-source.ts:40`), enforced at
  `artwork-source.ts:248` via `sameShow` (whole-string compare after stripping
  case and punctuation, so `The Office` cannot answer for `The Office UK`), and
  carried in the scan cache key (`:286`). Both callers set it:
  `library-artwork.ts:188` and `intake/run.ts:856`, each `tags.show ||
  guessEpisode(fileName)?.show`.
- **`identified` going stale after a hand edit** — **ADDRESSED.** One `editTag`
  writer (`MetadataDialog.tsx:227-230`) clears it; all three input kinds route
  through it; the lookup's own `setTags` (`:323`) is separate so `setIdentified(full)`
  (`:333`) survives.
- **Missing `finally` on the staged poster** — **ADDRESSED.** `intake/run.ts:938-945`.
  Verified the throw still degrades safely: `advance()` wraps `step()` and moves
  the item to `failed` (`intake/run.ts:468-471`), so nothing hangs an arrival.
- **Spec §7.4 line 371** — **ADDRESSED.** Now says the Library shows the picture
  the file carries now, with the §7.5 reason.

---

## Mutation table — re-run independently

Baseline `tests/header-only-plan.test.ts`: **95 passed**. Each entry flipped one
at a time, file restored between runs.

| `PLAN_FIELDS` entry flipped to `header-safe` | header-only family | index-move family | total red |
|---|---|---|---|
| `userRewrites` | pin + `custom-requests` row + "refuses the tag write when a rule…" + "refuses a plan the rules built, twice over" | pin + `custom-requests` row | **6** |
| `dolbyVision7To81` | pin | pin + "refuses the index move for a Dolby Vision 7 file already tagged dvh1" | **3** |
| `addCompatibilityAudio` | pin | pin | **2** |
| `firstTracks` | pin + `order-tracks` row | pin + `order-tracks` row | **4** |
| `replaceAudio` | pin | pin | **2** |
| `transcodeReason` | pin | pin | **2** |
| `videoCodecTag` | pin | pin | **2** |
| `videoLevel` | pin + `relabel-h264-level` row | pin + `relabel-h264-level` row | **4** |
| `videoTranscode` | pin | pin | **2** |

**All nine fail a test in both predicate families.** The standard is met. The
fixer's table is accurate row for row.

`metadataTags` (a `header-safe` entry), both directions:

| Mutation | Red |
|---|---|
| `metadataTags` → `needs-a-rewrite` in `PLAN_FIELDS` | **23** (every header-safe pin, plus "lets a tag-only edit through") |
| delete `if (plan.metadataTags && …)` from `isIndexMoveOnly` | **3** — the index-move pin, `repair.manual-metadata`, "refuses the index move when the plan also has tags to write" |

The index move's own extra conditions, deleted one at a time:

| Condition deleted | Red |
|---|---|
| `!plan.faststart` (keeping `file.faststart !== false`) | **1** — "a plan that declined the move does not get it done anyway" |
| the whole `rewriteFields(asked)` guard | **14** |
| `plan.trackChanges.length / plan.resyncSubtitles.length` | **5** |
| `if (plan.requiresTranscode) return false` | **0** — see note |

**Note on `requiresTranscode`:** unfalsifiable because it is dead code, not
because it is untested. `engine.ts:255` sets `plan.requiresTranscode = settled
=== 'transcode-video'`, and `isIndexMoveOnly` has already returned `false` on
`plan.strategy !== 'remux'` two lines earlier. The identical check in
`isHeaderOnlyPlan` (`mp4-tags.ts:254`) is dead for the same reason. Belt and
braces; not a gap.

### Verified by reading, as asked

- **`isIndexMoveOnly` reads the plan's faststart state.** `faststart.ts:44` —
  `if (file.faststart !== false || !plan.faststart) return false`. Both halves:
  the file's (nothing to move) *and* the plan's (`analyzeEditOnly` declined it).
- **`userRewrites` is populated on every path that can produce a rewrite.**
  `kind: 'rewrite'` has exactly one producer in the app
  (`modules/script/module.ts:82`) and one consumer (`custom-requests.ts:50`),
  which pushes into `rewrites`; the field is set whenever `rewrites.length > 0`
  (`:85`). Nothing else in `src/` constructs a rewrite request. The engine merge
  is the only plan-building path the rules take.

### Tree-clean confirmation

After every mutation was restored: `git status --porcelain` **empty**, `git diff`
**empty**, `git diff --cached` **empty**, `HEAD = 163da21a1fa366c26d6a9e42ec15072072141a86`.
The working tree is byte-identical to `163da21`. Scratch files live only in the
session scratchpad; the one temporary probe test written under `tests/` was
deleted and the tree re-verified. Nothing under `/Volumes/MEDIA` was touched.

### History-rewrite casualty check (independent confirmation)

No content casualty. Per-commit `--shortstat` sums to **1094 insertions / 101
deletions**, exactly the cumulative `c7860b3..163da21` stat — a hunk dropped or
duplicated by the rewrite would not reconcile. Seven distinct, non-empty commits;
`refs/original` absent (`fatal: Needed a single revision`); `c7860b3` still an
ancestor of HEAD; typecheck clean; every change the fix report claims is present
in the live source at the line cited above. No duplicated declarations
(`rewriteFields`, `sameShow`, `userRewrites` each defined once).

### Tests run here

`npm run typecheck` — clean. The six touched test files
(`artwork-library`, `artwork-source`, `edit-only`, `header-only-plan`,
`itunes-atoms`, `intake-artwork`): **244 passed, 0 skipped, 0 failed.** ffmpeg is
present in this environment, so the `skipIf(!enabled)` end-to-end artwork tests
— including I5's "writes the neighbour's picture in without copying the film"
and I4's three — actually ran. **Nothing skipped.** The full suite was not
re-run.

---

## New breakage in the fix diff

**1. Important — I5's new control is offered on Matroska files, where it costs a
full copy of the film and writes nothing.** `MetadataDialog.tsx:398`
(`{hasArtwork ? (…) : (… "Give this file artwork" …)}`).

The dialog has no container awareness at all — `hasArtwork` is
`coverArtStreams(file).length > 0`, and an MKV with no cover art makes that
`false`, so the new box is shown for essentially every Matroska file in the
Library. Measured on this checkout:

```
MKV hasArtwork: false
MKV worthDoing: true              ← both Save buttons now enabled
MKV plan.strategy: remux          ← a full rewrap of the film
MKV actions: ["Write what you set (new artwork)"]
MKV isArtworkEditOnly: false      ← so tryArtworkOnly declines; the ordinary remux runs
MKV writeCost: Copies the file once — there is nothing to change.
```

`libraryArtwork.stage` returns `undefined` for `targetContainer !== 'mp4'`
(`library-artwork.ts:153`), so no poster is staged and the ffmpeg command has no
poster input — correct per "MKV never gets artwork", but it means the user ticks
a box, the app copies a 60 GB film, writes no picture, and the job reports
`repaired` while the plan's own action line says *"Write what you set (new
artwork)"*. The help text under the box ("written into the header where the file
lies, without copying the film") is false, and the cost line is the exact
sentence **I3 was raised to delete** — now live on a much larger population than
I3's was. By the brief's own test, this is a file "reported `repaired` while work
the plan called for did not happen".

Before this commit a file with no cover art had no box, an empty edit and two
disabled buttons, so there was no harm. This is strictly new.

Fix is one condition: gate the new arm on `isMp4Container(file.extension)` — which
also closes the pre-existing, narrower `replaceArtwork`-on-MKV case the fixer's
own new test pins as "still bills an artwork save on a Matroska file as a copy".

**2. Minor — nothing else.** The three-answer `ArtworkWrite` refactor is safe: the
other two `putArtworkInPlace` call sites (`runner.ts:1435`, `:1816`) discard the
return, so no truthiness bug. `tryArtworkOnly`'s new early finish runs before
`tryInPlace`, which has nothing to do for such a plan (`trackChanges` is empty by
`isArtworkEditOnly`).

---

## Out-of-scope observation — **Critical**, and it is C1/I1 again

**A fourth predicate answers "may this repair skip the rewrite?" and still
enumerates: `inPlaceVerdict` (`src/shared/plex/inplace.ts:76-132`), consumed by
`tryInPlace` (`runner.ts:1941`).** It names `videoTranscode`,
`requiresTranscode`, `addCompatibilityAudio`, `resyncSubtitles`, `faststart`,
`firstTracks`, `videoCodecTag`, `videoLevel` and `metadataTags` — and **does not
name `dolbyVision7To81`, `replaceAudio` or `userRewrites`.** It is *not* in the
fix diff, and the whole-branch review named three predicates, not four.

Demonstrated on this checkout, not inferred:

```
profile-7 HEVC MP4, codecTag dvh1, faststart TRUE, one untagged audio track
  plan.strategy        remux
  plan.dolbyVision7To81 {"sourceStreamIndex":0,"frameRate":23.976}
  plan.videoCodecTag   dvh1          ← equals the file's, so that check says nothing
  requiresTranscode    false          videoTranscode false
  inPlaceVerdict(r)    {"changes":[{"streamIndex":1,"setLanguage":"eng",…}]}
  isIndexMoveOnly      false (fixed)  isHeaderOnlyPlan false (fixed)
```

`tryInPlace` is gated only on host, output placement and this verdict, so it
patches four bytes of `mdhd`, calls `finishHeaderWrite(…, 'tags written in place
— nothing copied')` with the default outcome **`repaired`** (`runner.ts:1865`),
and the Dolby Vision conversion never runs. `leftovers` cannot save it: it is
only set for a declined re-encode (`runner.ts:857-874`), and this plan is
`strategy: 'remux'`, `requiresTranscode: false`.

This is **more reachable than C1 was** — C1 needed the index at the back; this
needs only a mislabelled language or a default flag, which is what most of this
library has.

The same predicate, same file shape, with the `userRewrites` route:

```
rule "fix remux" + one untagged audio track, faststart TRUE
  plan.userRewrites ["Normalise everything"]
  plan.actions      ["Remux: rewrite the file, asked for by “Normalise everything”",
                     "Fix 1 language tag"]
  inPlaceVerdict(r) {"changes":[{"streamIndex":1,"setLanguage":"eng",…}]}
```

Four bytes written, `repaired`, and the plan's own log line says the file was
going to be rewritten. That is I1 verbatim, one predicate over.

`replaceAudio` is unnamed there too; I did not construct a reachable plan for it,
so I state it as inspection only.

The fix is the one this wave already built: make `inPlaceVerdict` read
`rewriteFields(plan)` instead of its own list, keeping its existing
codec-tag-already-matches exemption and its per-change checks. Erring strict here
only means `writeCost` says "Copies the file once" and the ordinary remux runs —
slow, never incorrect.

---

## The five fixer concerns

1. **The unrequested change in `tryArtworkOnly`** (`runner.ts:1617-1631`) —
   **correct, keep it.** It can skip nothing. The guard above it is
   `isArtworkEditOnly`, which requires `askedFor` (so the plan came from
   `analyzeEditOnly`) plus the whitelist, and `analyzeEditOnly` builds a plan
   that carries only `strategy/targetContainer/actions/trackChanges(empty)/
   resyncSubtitles(empty)/faststart/metadataTags(undefined here)/unresolved/
   requiresTranscode:false/askedFor/costNote` — it never sets `rename` or
   `lookup` (`edit-only.ts:172-201`). The picture is the entire plan, so finishing
   in place forfeits nothing, and it runs before `tryInPlace`, which has no
   `trackChanges` to patch. **No Primary Directive risk.** Ship it with the rest;
   separating the commit buys nothing.
2. **I6 can lose a correct sibling** — **accepted, Minor, no change wanted.**
   Worst case is no picture, never a wrong one, which is §7.1's stated preference
   and what the review asked for. Measured the real exposure: `guessEpisode`
   strips a *bracketed* year but not a bare one, so
   `Landman.2024.S02E02.1080p.mkv` yields `show: "Landman 2024"` and will not
   match a `show` tag of `Landman`. Irrelevant to this user's measured layout
   (`TV Shows/Landman S2E2 - ….m4v` → `"Landman"` both ways). The real gap is the
   one the fixer names: nothing logs a rung declining — worth a line in the job
   log eventually, not now.
3. **Arrivals' zero-length guard and `already-said` branch unreachable** —
   **accepted.** `stageArtwork` already rejects empty bytes (`intake/run.ts:704`)
   and `fetched()` rejects an empty body, so both are genuinely defence in depth,
   which is what [182] asked for. The shared root is pinned at source
   (`itunes-atoms.test.ts`, two new cases) and covered end to end on the Library
   side. Not a defect.
4. **`already-right` for "already carries this picture"** — **correct call.** The
   member reads "Nothing to do, and nothing wrong", its chip is tone `neutral`
   with the hint "Nothing needed changing" (`jobs.ts:133-140`), and nothing treats
   it as whole-file approval: `withLeftover` (`runner.ts:626-638`) explicitly
   demotes an `already-right` job to `partly-repaired` when anything is
   outstanding, and the whole-file "Already Plex-ready" verdict is a separate site
   (`runner.ts:3506`). The job message says *"the file already carried this
   picture — nothing to write"*, which scopes it.
5. **Untouched: version, release notes, artwork database, 30 deferred, prettier**
   — **confirmed.** None of `package.json`, `src-tauri/tauri.conf.json`,
   `release-notes.ts` or `metadata/artwork.ts` is in the diff. Prettier is a
   non-issue: it reports 395 files repo-wide at HEAD, and `mp4-tags.ts`,
   `runner.ts`, `types.ts` and `faststart.ts` each already failed `--check` at
   `c7860b3`. Pre-existing; not a finding. I7 (version bump) remains the user's
   call and is untouched, as instructed.

---

## Verdict

**Ship — with one gate added first, and one Critical adjudication the user has
to make.**

All nine items are genuinely closed, not attempted: the shared table now binds
both predicates that read it, every classification is falsifiable in both, and
the three Primary-Directive routes the review demonstrated are each refused by a
test that goes red when the fix is undone. The fix diff is clean apart from one
thing.

What should not ship as it stands:

- **New Breakage 1 (Important).** Gate the "Give this file artwork" box on an MP4
  container. One condition in `MetadataDialog.tsx:398`. Without it, I5's fix
  hands most Matroska files a control that copies the film, writes nothing, and
  reports `repaired` — which is the defect this whole wave existed to remove.
- **The fourth predicate (Critical, pre-existing, outside this diff).** A Dolby
  Vision profile-7 file tagged `dvh1` with any language or default-flag fix is
  reported `repaired` after a four-byte patch, with the conversion never run. It
  is the Critical that was fixed this round, in the one predicate nobody counted.
  Fixing it is the same change already made twice: point `inPlaceVerdict` at
  `rewriteFields`. If it is not taken now, it must be recorded as a known
  Primary-Directive failure, because this is the last review.
