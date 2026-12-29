# SDD ledger — plan: docs/superpowers/plans/2026-12-28-lookup-order-setting.md

Spec: docs/superpowers/specs/2026-12-28-lookup-order-setting-design.md (read)
Workspace: main, no worktree.

Ruling: execute on `main` with no worktree — the owner chose "Directly on main"
for the identical workflow in this repo on 2026-12-28 (the artwork plan), and
the release that follows is cut from main. Cost if wrong: a dirty main the
owner has to reset, recoverable from git log.

## Pre-flight scan

### Pairs sharing a file or an interface

| Tasks | Produced → consumed | Found |
|---|---|---|
| 1 → 2 | `AppSettings.namingOrder`; `askable` ported then rewritten | Clean. T1 ports the membership check only and states the sorts are untouched; T2 rewrites the function. |
| 1 → 2 | `providers/index.ts` sorts | Clean. T1 explicitly does not touch them; T2 deletes them. |
| 1 → 3 | `AppSettings.artworkOrder` | T1 adds it unused; T3 is its first reader. See ruling R1. |
| 1 → 4 | `placeInOrder(list, id, registry)` | Clean. T1 wires it into `setProvider`; T4 replaces `setProvider` with the list control. Churn is intentional — T1 must be self-consistent and green on its own. |
| 2 → 4 | `askable` | Clean, sequential. T2 rewrites it to iterate `namingOrder`; T4 extracts its credential half into `isSetUp`. |
| 2 → 5 | `service.ts` | Clean. T2 touches `askable` and the registry comments; T5 touches `lookUp`'s hint at :261-263. Disjoint. |
| 3 → 4 | `ARTWORK_SOURCES`, `ARTWORK_SOURCE_ORDER`, `ArtworkSourceId` | Clean. |
| 3 → 4 | the id `tmdb` is in both registries | Not a collision: two separate settings keys, and `isSetUp('tmdb')` is the same question either way. |
| 4 → 5 | `SettingsPanel.tsx`, `tests/lookup-order-ui.test.ts` | Clean, sequential. T4 creates the test file; T5 appends to it. |

### Each task against itself

| Task | Found |
|---|---|
| 1 | **Defect.** Its migration tests cast `{ metadataProviders: [...] } as Partial<AppSettings>`, but the task removes that key from `AppSettings`, so the cast cannot compile. See R2. |
| 2 | Agrees with itself. `anythingAskable` and `DEFAULT_SETTINGS` are both exported and reachable. Unknown/duplicate ids are surfaceable only after the rewrite, which is the point of the tests. |
| 3 | Agrees with itself. `ArtworkDeps.host` is `Pick<RepairHost,'list'|'stat'|'readRange'|'paths'>`, so the "`host.list` is never called" assertions have something to assert against. |
| 4 | Agrees with itself. |
| 5 | **Gap.** Four strings named; the scan found a fifth and a sixth. See R3 and R4. |

### Against the review rubric

| Mandate | Rubric risk | Ruling |
|---|---|---|
| T1 adds `artworkOrder`, unread until T3 | YAGNI: an unused setting | R1 |
| T1 ports fixtures with assertions unchanged | none — that is the task's proof | — |

## Rulings

- **R1** — `artworkOrder` lands in Task 1 unused and is first read in Task 3.
  Why: `withDefaults` and the settings type are one blast radius, and splitting
  them across two tasks means two migrations-adjacent reviews instead of one.
  A reviewer flagging it as unused is correct on the rubric and overruled here.
  Cost if wrong: one dead settings key for the length of two tasks.
- **R2** — Task 1's migration tests use `as never`, not `as Partial<AppSettings>`.
  Why: `as never` is the established idiom for a removed key in this suite —
  seven existing tests in `tests/settings-defaults.test.ts` do exactly this
  (`ensureAacStereo`, `intakeMovieTemplate`). `as Partial<AppSettings>` will not
  compile once the key is gone. Cost if wrong: none; it is the house pattern.
- **R3** — `providers/index.ts:13` ("a provider that matches by path is asked
  first") is a fifth stale string. Task 2 step 4 already says to rewrite both
  doc comments, which covers it; no plan change needed, but it is named here so
  a reviewer can check it landed.
- **R4** — `apple-artwork.ts:7` ("this source is asked first and TMDB is kept
  behind it") is a sixth, and no task owns it. Assigned to Task 3, which owns
  that file's seam. Plan amended.
- **R5** — `release-notes.ts:50`, `:1477` and `:1482` say "asked first" and are
  **left alone**. They are history: they describe what shipped in that release
  and were true then. Rewriting shipped release notes would be a lie about the
  past. Cost if wrong: none.

## Progress

### Task 1

Dispatched sonnet. BASE 2c3e39a. Returned DONE_WITH_CONCERNS at 9aefce5,
2644 passed / 1 skipped, all four gates clean.

- **R6** — The implementer is right that the brief's prose contradicted its own
  fourth test, and right to follow the test. Verified: on `['tmdb','sonarr']`
  the prose rule ("before the *first* entry the registry ranks below id") yields
  `['radarr','tmdb','sonarr']`, jumping radarr to the head and discarding a
  deliberate TMDB-first choice; the test wants `['tmdb','radarr','sonarr']`.
  The test is right and the prose was wrong. Plan amended. Cost if wrong: a
  newly ticked service lands one position off in a hand-reordered list.
- **R7** — The migration's `['radarr','sonarr','tmdb']` literal in `defaults.ts`
  stands, and for a better reason than the implementer gave. A migration must
  reproduce the order as it was *at migration time*, permanently; importing the
  live registry would mean a provider added in 2027 retroactively changes how a
  2026 settings file upgrades. The literal is the right call. Cost if wrong:
  nil — the ids being migrated come from the user's own saved file, and
  `placeInOrder` already appends ids the registry does not know.
- **Controller verification of the partial RED** (concern 3): mutation-tested
  `placeInOrder` directly, since the implementer never observed those four
  cases fail. M1 — drop the `list.includes(id)` guard → RED (1 failed).
  M2 — "first successor" instead of "nearest", i.e. the plan's own wrong prose
  → RED, `expected ['radarr','tmdb','sonarr'] to equal ['tmdb','radarr','sonarr']`.
  Restored from the scratchpad copy, not `git checkout --`; 7/7 green, tree clean.
  The TDD-evidence gap is closed.
Task 1 review (opus): spec ✅, quality **approved**. No Critical, no Important.
Five Minors. Reviewer independently confirmed "no behaviour changed" — the
registry sorts diff is empty, and all seven fixture ports are 1:1 line swaps
with identical `expect(` counts (32/24/4/10/35/20/62).

- **R8** — Two Minors applied by resuming the implementer: the frozen-literal
  comment in `defaults.ts` (the reviewer showed the implementer's stated reason
  was wrong while the decision was right — no import cycle exists; the real
  reason is that a migration must be frozen at the ids a pre-rename save could
  hold) and the `(p) =>` naming nit. Comment and identifier only. Not a
  fix-loop round: no Critical, Important or ❌ was raised, so the trigger never
  fired. Verified by reading the diff rather than dispatching a re-review,
  which would be disproportionate to two lines of prose.
- **R9 — carried into Task 2.** `placeInOrder` gives an id the registry has
  never heard of rank -1, so it is never anyone's successor and known ids
  insert *after* it. Harmless in Task 1 because every reader filters by
  `METADATA_PROVIDERS`. In Task 2 `askOrder` loses that sort and iterates
  `namingOrder` directly, so an unknown id must be skipped there — which the
  plan already requires a test for. Pointer goes in Task 2's dispatch.
- Deferred, not acted on: `namingOrder: null` skips the migration (house idiom,
  matches `intakeMovieTemplate`; nothing writes null); no test covers
  `setProvider`'s move to `placeInOrder` (Task 4 replaces that function
  outright, so a test written now would be deleted in two tasks).

Task 1: complete (commits 2c3e39a..8fe6aa7, review clean, 2 Minors applied)

### Task 2

Dispatched sonnet. BASE 8fe6aa7. Returned DONE_WITH_CONCERNS at 4a2064c,
2651/2651, all four gates clean.

- **R10** — The implementer is right that the brief's test
  `askOrder('tv', ['tmdb','radarr']) === ['radarr']` cannot hold. Verified:
  `tmdb.kinds` is `['movie','tv']` (`providers/tmdb.ts:85`), so TMDB is kept
  for a TV guess and the answer is `['tmdb','radarr']`. My plan was wrong; the
  replacement test is correct. Cost if wrong: nil.
- **R11** — The three existing tests they changed all pinned the sort this task
  deletes, so changing them is mandated, not weakening. Inspected each:
  the two `askOrder` assertions were named in the plan; the `EVERYTHING`
  fixture's reorder to `['radarr','sonarr','tmdb']` preserves the refusal-order
  assertions' original intent, since that was the effective order under the old
  sort.
- **Controller mutation checks.** M1 — restore the `matchesByPath` sort in
  `preferred` → RED on its first assertion, **GREEN on its second**. That
  second assertion is dead: the implementer changed its input from
  `['tmdb','sonarr']` to `['sonarr','tmdb']`, and sonarr is `matchesByPath`,
  so the restored sort leaves it first either way. Sent back for repair with
  the mutation to re-run. M2 — drop the `matchesByPath` half of `askOrder`'s
  filter → RED, 4 failures. Pinned.
- **R12** — M3: replacing the `kinds.includes(guess)` half of `askOrder`'s
  filter with `true` leaves all 17 tests green. **Not a test gap and not this
  task's defect**: the half is unreachable with today's three providers, since
  radarr and sonarr are both `matchesByPath` (so `||` short-circuits) and tmdb
  handles both kinds. Pre-existing. Recorded so nobody later writes a test
  claiming to pin it, or deletes the condition as dead — a fourth,
  single-kind, non-path provider would need it.

Task 2 review (opus): spec ✅, quality **changes requested** — 2 Important,
5 Minor. Reviewer verified by its own mutations that `askable` still drops a
credential-less service (3 tests red when the guards go) and that the
never-asked reporting path is still correct and now order-insensitive
(2 tests red when `unfinished` is forced empty). All three sets of changed
existing assertions ruled legitimate: each pinned the deleted sort.

- **R13** — Finding 5 (refusals from never-asked services are appended last,
  so a user who put Radarr first hears about it last) is **parked, code
  stands**. It is the honest shape of a two-phase report: what was asked,
  then what could not be. Interleaving costs real code for a cosmetic gain,
  and nothing pins either order. Cost if wrong: one oddly-ordered sentence in
  a refusal message.
- **R14** — Finding 7 is a **plan defect, not a Task 2 defect**:
  `MetadataDialog.tsx:793` ships "Radarr and Sonarr … are asked first and are
  told the file's path", and Task 5's file list named only four strings. Plan
  amended to five; it is the one a person reads while a lookup is running, so
  it matters most. Cost if wrong: nil — adding a file to a later task.
- Fix round 1 dispatched to the original implementer: both Importants (the
  `matchesByPath` doc at `providers/types.ts:171-176`, the `service.ts`
  module header) and Minors 3, 4 and 6.
Task 2: fix round 1/5 (4 addressed, 1 open — the `askable` comment reflow;
  commits 9671688..a540ab5). Trailing Minor sent back without a further
  re-review round: it is whitespace in a comment, objectively verifiable by
  measurement rather than judgement.
- **R15** — The implementer was right to push back on my verification command.
  `awk 'length > 95'` measures every line, so it flagged 12 pre-existing *code*
  lines at 96–115 columns and told us nothing about the comment. Re-checked
  with a comment-only predicate: zero comment lines over 85 characters in
  `service.ts`. Finding 4 addressed. The pre-existing long code lines are not
  this task's to fix.

Task 2: complete (commits 8fe6aa7..c45ff01, review clean after 1 fix round)
  All four gates at c45ff01: typecheck clean, 2651/2651, renderer:build,
  cargo check.

### Task 3

Dispatched sonnet. BASE c45ff01. Returned DONE at 54ec103, 2664 passed,
all four gates clean. 13 new tests; implementer flagged honestly that 6 of
them passed in the RED run because the old walk matches the default order.

- **Controller mutation checks**, aimed at exactly those 6:
  M1 — hoist `await sibling(request)` above the loop so the folder is read
  regardless of order, answer discarded → RED on 3 ("does not read the folder
  at all when the neighbour rung is switched off", "does not read the folder
  when Apple answers ahead of it", "gives nothing when the order is empty"),
  each `expected ['/lib/TV Shows/Andor', …] to deeply equal []`. The feature's
  load-bearing claim is pinned: the folder is not merely ignored, it is not
  read.
  M2 — drop the `walked` dedupe → RED on 1.
  M3 — drop the `settings.artwork` short-circuit → RED on 3.
  Restored from the scratchpad copy; tree clean.
Task 3 review (opus): spec ✅, quality **changes requested** — 1 Important,
6 Minor, no correctness bug. Reviewer ran its own mutations on a `git archive`
copy (checkout untouched, verified) and reported the falsifiability of all 13
new tests in a table. It also answered the four targeted questions: the
`make()` fixture hides nothing (the derivation reproduces the old hard-coded
walk; all pre-existing fake ids are distinct so the new dedupe cannot silently
drop one; the real default is still pinned at `artwork-source.test.ts:719-724`
and `artwork-providers.test.ts:73`), all 11 `ArtworkProvider` construction
sites carry ids, and both finder call sites need no change because
`artworkOrder` rides inside `AppSettings`.

- **R16** — Finding 6 (a non-iterable `artworkOrder` makes `find()` reject
  rather than return undefined) is **fixed, not parked**, even though both
  call sites already `.catch()`. The file states "nothing here throws" as an
  absolute policy, and an absolute that is not true is worse than no policy —
  it is exactly what a later editor relies on. Cost if wrong: one guard
  nobody reaches.
- **R17** — Finding 4 (a test that cannot fail for the reason its name gives:
  `sibling()`'s own cache satisfies it whether or not the walk dedupes) must
  be renamed or strengthened, not left. Same rule as the previous plan's R27.
  A test that looks like coverage and is not is worse than an absent one.
- Fix round 1 dispatched to the original implementer: the Important and all
  six Minors, plus strengthening 'falls on to the folder…', which the reviewer
  judged falsifiable but weak.
Task 3: fix round 1/5 (7 addressed, 1 open — finding 4's rename; commits
  54ec103..7c6d65b).
- **R18** — The re-reviewer is right and both the implementer and I had it
  wrong. The test cannot fail because **two** mechanisms each independently
  prevent a second folder listing: the walk's `walked` Set (which `continue`s
  before the `neighbours` branch is reached) and `sibling()`'s own scan cache.
  The first name credited the walk, the replacement credited the cache; both
  name one cause where there are two. Ruling: name it for what it
  demonstrates and attribute nothing, with a comment saying why it cannot
  distinguish them. **Not** strengthened by defeating the cache with a
  contrived `exclude` — the Set is already pinned on the provider path by
  'asks a source named twice only once', confirmed red when the Set is
  removed, and a second artificial test for the same guarantee buys nothing.
  Cost if wrong: the neighbours path's dedupe stays unpinned, which a
  refactor dropping the Set would not catch — accepted, because the cache
  would still make the behaviour correct.

Task 3: complete (commits c45ff01..45e05ba, review clean after 1 fix round +
  1 trailing rename, 2667 passed, all four gates)

### Task 4

Dispatched sonnet. BASE 45e05ba. Returned DONE_WITH_CONCERNS at 7742f3c,
2674 passed, all four gates clean. 7 files: new `SourceOrderList.tsx`,
new `credentials.ts`, new `tests/lookup-order-ui.test.ts`, plus
`SettingsPanel.tsx`, `styles.css`, `service.ts` and one existing test.

Three implementer concerns, all passed to the reviewer to judge rather than
accepted: the edited existing test in `tests/artwork-display.test.ts` (checked
myself first — a 1-line substitution of an exact-string pin, not a loosening,
and the old hint did have to change because it claimed neighbours-first);
`credentialFor` moved into `credentials.ts` with a re-export to avoid a cycle;
and the Services intro reworded, which is nominally Task 5's.

- **Flagged to the reviewer as a possible regression:** the replaced hint
  carried the fact that artwork lookup **works without a key** and the TMDB key
  "just gives it more places to look". That sentence is gone. It was a
  deliberate correction in the previous release — the old copy would have
  talked keyless users out of a feature that works for them. If it has not
  resurfaced where a person sees it, that is a real regression and not a
  wording nit.
Task 4 review (opus): spec ✅, quality **changes requested** — 2 Important,
6 Minor, plus 6 test gaps. Reviewer confirmed the four things I asked it to
judge: the edited existing test was mandated and not weakened in form; the
keyless fact survives in `ARTWORK_SOURCES.apple.hint`, rendered as the Apple
row; no import cycle (walked 14 files from `credentials.ts`, `service.ts` is
not among them); and `askable` is exactly equivalent after the extraction.
It also confirmed no user can get stuck: every source has a route back,
both ends are disabled, an emptied list is supported end to end.

- **R19** — Important 1 (three more shipped strings pointing at the deleted
  Services toggles: `BulkMetadataDialog.tsx:240-243`, `bridge/tauri.ts:1837-1838`,
  `App.tsx:2114`) is **routed to Task 5, not fixed in Task 4**. Task 5 owns
  copy and runs next, so nothing ships between the finding and the fix. Plan
  amended: the copy task is now eight strings, not five. Cost if wrong: nil,
  provided Task 5 actually runs — which the ledger now records as a dependency.
- **R20** — Important 2 (`isSetUp` hardcoding `neighbours`/`apple` instead of
  reading `ARTWORK_SOURCES[id].needs`, and `SettingsPanel.tsx:642` hardcoding
  one `setUpAt` for every artwork row) is **fixed in Task 4**. It is a second
  copy of a credential rule, which is the exact thing extracting `isSetUp` was
  meant to prevent. Today it resolves correctly for all three ids; a fourth
  rung would render a permanent "not set up" no key could clear.
- **R21** — Finding 13: `tests/artwork-display.test.ts`'s
  `not.toMatch(/needs the key/)` now passes vacuously, because the reworded
  hint no longer mentions keys. Ruled to fix it by **restoring the
  reassurance**, not by deleting the clause: for a keyless user the loudest
  thing in the new list is a red "not set up" on themoviedb.org with nothing
  nearby saying the feature works for them anyway. Same substance the previous
  release deliberately corrected.
- Fix round 1 dispatched: Important 2 and Minors 2-7, plus six test gaps,
  two of which (`placeInOrder` is used for ticking; both list ends disabled)
  are invariants the brief named that nothing pinned.
Task 4: fix round 1/5 (13 of 13 addressed; commits 7742f3c..826a2f7).
Re-reviewer confirmed each pin bites and said what would slip past each one.
- **R22** — The implementer departed from the brief's literal "disabled" for
  the list ends, using `aria-disabled` plus a no-op guard so a keyboard user
  keeps focus. **Upheld.** The brief's wording was the cause of finding 6 in
  the first place: a browser blurs a disabled element, so "disabled" was the
  defect, not the requirement. Behaviour verified right by the re-reviewer —
  focusable, action is a no-op at the bounds, reads unavailable to assistive
  technology, dimmed by CSS — and real `disabled` is still used when the whole
  list is off, where there is no focus to lose. Cost if wrong: nil.
- Three trailing one-liners sent back without another loop round: the
  `metadataSection` slice ran to end-of-file so a list moved to a later
  section would still satisfy the count; hover/active still fired on
  aria-disabled buttons; and "one only adds a place to look" reads loosely
  where "A key only adds a place to look" does not.

Task 4: complete (commits 45e05ba..c22c9f9, review clean after 1 fix round +
  3 trailing one-liners, 2680 passed, all four gates)

### Task 5

Dispatched sonnet. BASE c22c9f9. Returned DONE at 4ecaa7f, 2684 passed,
all four gates clean. Rewrote all eight plan-named strings plus a ninth the
implementer found in README. Review: spec ❌ (a tenth string), quality
changes requested.

- **R23** — `App.tsx:1591` and `:1950` gate Metadata lookup on
  `settings.tmdbCredential.trim() === ''`. A person who ticks only Radarr —
  the exact thing this feature invites — finds the action greyed out and is
  told to add a key for a service they deliberately left out. **Pre-existing,
  and ruled in scope anyway.** Shipping "the order is yours" while two entry
  points insist on themoviedb.org would make the feature untrue in its
  headline case. The correct gate already exists 150 lines away at
  `App.tsx:1727-1729`. Cost if wrong: a behaviour change inside a task scoped
  to copy, in two lines with an established pattern and new tests.
- **R24** — The implementer's `expect(sentence).not.toContain('under Services')`
  guard is **backwards**: it goes red on a correct rewrite and green on the
  wrong one it was meant to catch. Replaced with a positive assertion. This is
  the third time on this plan that a test has been written so it cannot catch
  the thing it names; it is the failure mode to watch for in the final review.
- Fix round 1 dispatched: the tenth string, both gates, and four Minors
  including the two weak test guards.

Task 5: complete (commits c22c9f9..b35b189, review clean after 1 fix round +
  2 trailing alignments, 2686 passed, all four gates)

ALL FIVE TASKS COMPLETE. Whole-branch review next: merge base 2c3e39a.

### Controller checks before the whole-branch review

- **CI/ffmpeg gate, checked properly.** A `grep -c skipIf` over the 13 touched
  test files returned 0 for all of them, which looked alarming for the three
  that mention ffmpeg. It was my grep that was wrong, not the tests:
  `tests/intake-run.test.ts:166` and `tests/intake-progress-rounds.test.ts:103`
  gate with **`describe.runIf(enabled)`**, a whole-describe gate my pattern
  could not see, and `tests/intake-ask.test.ts`'s only mention is a comment
  saying why it needs no ffmpeg. The two new files
  (`tests/lookup-order.test.ts`, `tests/lookup-order-ui.test.ts`) touch it
  nowhere. **This branch adds no ungated ffmpeg dependency.** Noted because
  the identical mistake — trusting one grep pattern over a per-test check —
  is what cost the 0.8.9 release build a round trip.
- Attribution grep over all 19 commits: **0**.

### Whole-branch review (opus) and its single fix wave

Found 2 Important + 7 Minor. **Both Importants were in
`src/shared/plex/library-artwork.ts`, a file none of the 19 commits touched,
so no per-task review ever read it** — the textbook seam, and the same shape
as the Critical the previous feature's whole-branch review found.

- **R25** — Important 1: the Library bulk "Give artwork" run called the ladder
  twice, the first call withholding the match. Since `find()` skips every
  provider rung on `!request.match`, phase one stayed neighbours-only
  **wherever `neighbours` sat in the order** — so demoting it was silently
  ignored, in the exact case the design names as the feature's motivation.
  **Verified myself** at `library-artwork.ts:502` against
  `artwork-source.ts:453` before dispatching. Ruled the fix is to **thread
  `identify` into the ladder**, memoised, called lazily when a rung needs a
  match — not to teach the caller about the order, since the caller
  replicating the order is the bug. That also fixes Important 2 for free.
  Cost if wrong: an architectural change to the ladder made in one pass.
  Re-review verified it on every axis, including by mutation with ffmpeg
  forced off, and confirmed the staging lifecycle and outcome mapping are
  byte-identical.
- **R26** — The run's zero-lookup economy (a season where one episode already
  has a picture costs no lookups) had to be **pinned by count**, not assumed,
  because the lazy call makes it a property of the order rather than of the
  control flow. Pinned at both levels and red under an eager mutation.
- **R27** — Ruled **no change** on two re-review observations: `whoThisIs()`
  firing when a rung is reached rather than usable (not a regression — the old
  code paid that cost unconditionally, and `identifyForArtwork` short-circuits
  on `!anythingAskable`), and somebody holding an unticked key still being told
  to paste one (exactly what R-Minor-7's conditional-on-membership ruling
  specified, and pinned).
- **R28** — The fix wave introduced one small regression: removing the tmdb
  artwork hint's key mention as a duplicate removed the only copy reachable
  from a row under **Not asked**, because the "not set up" notice renders only
  for ticked rows. Sent back with three other one-liners. This is outside the
  "one fix wave" rule, which constrains the wave mechanism; four one-line
  edits, one of them repairing damage the wave did, are not a second wave.

Re-review verdict: **safe to release.** All nine addressed.
