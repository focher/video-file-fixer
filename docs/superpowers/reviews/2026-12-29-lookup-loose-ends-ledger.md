# SDD ledger — plan: docs/superpowers/plans/2026-12-29-lookup-loose-ends.md

Release 0.8.11. Working on `main` by the standing ruling from the two
previous features; the user chose that for the identical workflow and has
not objected.

Pre-flight: two self-inconsistencies found in my own plan and fixed before
Task 1 was dispatched.
- Ruling: Task 1 said "thread the credential through `step`" while its own
  trap paragraph said "make the token a local the whole of `ask` reads".
  Settled on the second, which is what `subtitles/service.ts:307` already
  does — cost if wrong: a parameter nobody needed.
- Ruling: Task 2 said `/series/{id}/extended?short=false`. `short=true` is
  documented to drop `characters`, which is where every credit comes from,
  so passing the parameter at all invites the opposite mistake. Dropped it
  — cost if wrong: none, it is the documented default.

## Ruling — the controller stops committing while an implementer is live

I committed four documentation commits to `main` while the Task 1
implementer was working in the same working tree. Nothing collided, and
`git status` was clean at the check, but that was luck rather than design:
an implementer running `git add -A` would have swept my files into its
commit, and two processes staging into one index can fail outright.

From here: while any implementer is live, I write only into this
git-ignored workspace. Documentation commits wait for the gap between
tasks.

Cost if wrong: a little less parallelism between my own writing and the
implementers' work. Cost if I had kept going: a task commit containing
files its reviewer never asked about, which is exactly the kind of thing
a per-task review is structurally unable to catch.

- Task 1: dispatched, BASE 64ac6a0, running.

## Task 1 — returned DONE_WITH_CONCERNS, commit a6d4a94

Tests 2719 → 2725. Five mutations, all red on the intended test; the
implementer added two of those five itself, including one pinning a change
the brief never asked for.

**The brief missed a defect that made the whole mechanism inert.** The
session memoises in-flight GETs by URL so Radarr's whole-library listing is
fetched once per session rather than once per file. The request refused for
want of a token and the retry carrying one are the same URL — a token is a
header — so the memo handed the refusal straight back to the retry and the
sign-in bought nothing, for ever. The implementer found it, fixed it by
folding sorted headers into the key, and pinned it with a mutation. I read
the change myself before dispatching the review and it is right; Radarr's
requests in one session all carry the same header, so the dedupe the memo
exists for is untouched.

- Ruling: the review package was first generated from the plan's BASE,
  which swept in three documentation commits of my own. Regenerated against
  the implementer's actual parent so the reviewer sees one commit. Cost if
  wrong: none — it is strictly less noise. This is the same hazard as the
  concurrent-commit ruling above, showing up a second way.

Carried into the fix round rather than decided now, because the reviewer
should see them cold:
- `fillIn` and `tellTheLibrary` neither carry nor earn a token. Task 2's
  `details` and `enrich` go through `fillIn`, so TheTVDB would 401 on every
  details call. My inclination is that this is Task 1's own incompleteness
  and belongs in its fix round, not shunted into Task 2 unreviewed.
- The fake provider in the test wears themoviedb.org's id and stands in its
  registry slot, restored in `afterEach`.
- The memo key now holds API keys and bearer tokens as substrings.

## Task 1 fix round 1 — dispatched

Review: spec ✅, quality changes needed. 0 Critical, 2 Important, 9 Minor.
The reviewer reproduced the memo-key mutation itself and confirmed both
halves: three sign-in tests go red without the fix, and every Radarr
dedupe test in `metadata-service.test.ts` stays green with it. Totals
matched the implementer's report exactly.

Rulings made dispatching the fix round:

- **I1, fixed in full rather than at the minimum.** The reviewer's minimum
  was to seed `fillIn` from the cache or else write down that the pair is
  honoured by `search`/`also` only. I required seeding *and* the retry, in
  one shared implementation. Cost if wrong: a little more machinery than
  today strictly needs. Cost of the minimum: Task 2's `details`/`enrich`
  reach the service through `fillIn`, so TheTVDB would lose every episode
  title, overview and cast behind a 401 — and that failure is silent.

- **I2, narrow the trigger rather than document around it.** `needsLogin`
  already means "the credential in Settings is absent or wrong" at nine
  sites across five provider files. Reusing it as the sign-in trigger makes
  a ticked-but-keyless TheTVDB POST an empty key once per file and replaces
  an actionable message with a misleading one. A new, narrower
  `tokenRejected` on `ProviderProblem` means what the retry actually needs:
  a request was made and the service refused the token. Cost if wrong: one
  more optional field on a shared type.

- **M5 accepted, not fixed.** `tokenKey` ignores `credential.url`, so two
  self-hosted servers reached with one key would share a token. TheTVDB is
  at a fixed address and no other provider can sign in, so it cannot bite;
  a comment records what would force the change. Cost if wrong: nothing
  until a second, self-hosted, login-capable provider exists.

- **M1 and M2 promoted from Minor to must-fix.** M1 because the bulk dialog
  runs four lookups over one session and the mechanism's whole claim is
  that a login is paid for once; M2 because it is a consequence of the memo
  change this task introduced, so it is this task's to close.

Everything else fixed as found.

Task 1: complete (commits a6d4a94..10ce928, re-review clean, all eleven
items verified in the code rather than from the report). Tests 2719 →
2731. The re-reviewer also probed two cases no shipped test covers — a
failed shared login does not poison later callers, and four concurrent
askers share one failed login too — and both behave.

- Ruling: I fixed the re-review's one soft spot myself rather than
  opening a second fix round. It is comment-only, in `http.ts`, and it is
  the sentence that would most likely mislead the very next implementer:
  `needsLogin` was still documented as "true when signing in would fix
  it" directly above the field that exists because that is wrong on a
  401. Verified all five line references I cited before committing;
  typecheck clean, 2731 passing. Cost if wrong: a comment a reviewer
  never saw. Cost of a round trip: one more review cycle for prose.

Carried out of scope, for the final whole-branch review rather than now:
- `sonarr.ts:56` carries the same hand-copied refusal shape `bazarr.ts`
  had, surviving only because it narrows with `'problem' in state`.
- `signingIn` is keyed like `tokenCache`, so it inherits M5's
  url-blindness and extends it to the login request.
- `step`'s retry now reaches the rescan POST. Inert today because
  `rescan.ts:71` answers a 401 with `needsLogin`; changing that one line
  would switch a retry on for a write.

## Task 2 — returned DONE_WITH_CONCERNS, commit ffaf4ee

Tests 2731 → 2766 (35 new). Five mutations red, including one on each
refusal flag.

**My plan contradicted itself and the implementer refused it.** When I
amended the plan with the `needsLogin` / `tokenRejected` table I left the
test item below it still asking for `needsLogin` on the 401 — the exact
bug the table exists to prevent. The implementer wrote `tokenRejected`,
and asserted `needsLogin` absent as well. That is the third defect of my
own making this release: two were caught by the pre-flight scan, this one
by an implementer declining to build what was written. Plan corrected in
19cac56.

- Ruling: the implementer added `credential.password` to `tokenKey` in a
  Task 1 file without being asked. The reasoning is right — the PIN is
  part of what mints the token, so changing a PIN against an unchanged
  key would otherwise keep handing back the old token — and the
  alternative is a stale-token bug nobody could clear without restarting
  the app. Sent to the reviewer to confirm it touches no other provider.
  Cost if wrong: one more component in a cache key, affecting only a
  provider that has a PIN.

Carried, unfixed, by the implementer's own note: registering the provider
makes a TheTVDB row appear in Settings whose "set up at" text sends
people to Services for a key that will live under Metadata. That is
Task 3's, and the plan already names it as 3c.

**Not forgotten:** TheTVDB's attribution link is a licence condition and
is still unbuilt. 0.8.11 does not ship without it. It is Task 3b.

Task 2: complete (commit ffaf4ee, review clean — spec ✅, quality
approved, 0 Critical, 0 Important, 8 Minor). Tests 2731 → 2766. The
reviewer independently re-ran all five of the implementer's mutations and
added two of its own.

- Ruling: I fixed two of the eight Minors myself, in one commit, because
  both were false claims my own brief put into the code — comments
  asserting the specification gives `usa` as a country and `Composer` as
  a people type, neither of which the recorded document contains. The
  rest went to Task 3. Cost if wrong: comment edits no reviewer saw.
- Ruling: also fixed the PIN redaction gap in the same commit rather than
  deferring it. `tvdbPin` matched nothing in `trace.ts`'s secret pattern
  while `tvdbApiKey` matched on "key". Nothing traces it today so nothing
  leaked, but it is one word and it concerns a credential. Used `pin\b`
  rather than `pin`, and checked the boundary against `mapping`,
  `spinner` and `pinned` before committing. Cost if wrong: an
  over-redacted field name.

Carried into Task 3 as named work: the untested `tokenKey` password
component (Minor 1), the 403-as-stale-token question (Minor 4), the two
uncovered `noKey()` paths (Minor 5), and the dead-end TheTVDB row
(Minor 6, which was already Task 3c).

## Task 3 — returned complete, commit d527ca3

Tests 2766 → 2773. Eight mutations run, all red on a named test,
including deleting the attribution and restoring the `'tmdb'` ternary.
All three carried-over findings from the Task 2 review cleared.

On the 403 question the implementer left behaviour unchanged and
commented all three sites: the reference does not say what an expired
token earns, a wrong guess costs a login plus a retry on every
entitlement failure and replaces a readable status with a false sentence
about the token, and the cache is in-memory so an in-process expiry
needs a month of uptime. I accept that reasoning.

**The open question is the licence surface, and it is mine to have got
wrong.** My design put the attribution on the Settings screen. The
implementer flagged in its own report that TheTVDB's term is "displayed
to end users viewing metadata from our API", which points at
`MetadataDialog` and `BulkMetadataDialog`, not at Settings. I think the
implementer is right and my design was the weaker reading. Sent to the
reviewer to establish the real compliance surface independently rather
than confirm either of us — if it agrees, the fix round adds attribution
wherever a TheTVDB-sourced match is shown, and Settings keeps its copy.

Also carried: nothing asserts that a provider needing a key has an input
on screen, which is exactly how TheTVDB stayed unreachable for two
commits. Likely belongs with Task 5, which brings jsdom.

## Task 3 fix round 1 — dispatched

Review: spec ✅, quality changes needed. 1 Critical, 2 Important, 4 Minor.

- **Ruling: my design was wrong about the attribution and I have reversed
  it.** I specified Settings. Settings is the one screen that never shows
  a byte of TheTVDB metadata. The argument that settles it is the licence's
  own carve-out: a separate permission for command-line products and
  libraries to use an about or readme page only makes sense if a GUI
  product may not, and Settings is weaker than an about page. Attribution
  now goes on every surface that displays metadata which could have come
  from TheTVDB, and Settings keeps a copy. Cost if wrong: a credit line on
  four screens that nobody required.

- **Ruling: the credit keys off the match's own `provider`, not off
  `namingOrder`.** Neither the implementer nor I saw this; the reviewer
  did. Conditioning a credit on a live setting means unticking TheTVDB
  removes the credit while Arrivals rows and already-written files still
  carry TheTVDB's answers. The question is "did this come from TheTVDB",
  not "is TheTVDB switched on".

- **Ruling: the `target="_blank"` uncertainty gets resolved by precedent,
  not by a running build.** The reviewer could not verify a plain anchor
  opens a browser in the Tauri webview, and I cannot launch the built app
  to find out. Matching whatever the existing About → Releases link
  already does settles it either way and removes a second way of doing one
  thing. Cost if wrong: nothing — it is the mechanism already shipping.

- **Ruling: the api-key-has-an-input guard belongs in this task, not in
  the jsdom one.** The implementer thought it needed a DOM; the reviewer
  showed it does not — `credentialFor` on a probe `AppSettings` whose
  fields hold their own names yields the field name, and the panel source
  must reference it. This is the task whose entire premise is that a
  provider was unreachable for two commits.

- I3 accepted: `MetadataDialog.tsx:793` is the app's disclosure of what
  leaves the machine and to whom, and with TheTVDB ticked it is now an
  incomplete paragraph made of individually true clauses. That is the
  version of this defect that matters.

- The implementer's 403 reasoning is accepted unchanged, and its analysis
  of `howToSetUpNaming` was independently verified by the reviewer as
  correct. Neither is reopened.

## Task 3 fix round 1 — re-review returned "fixes incomplete", one blocker

Everything the fix round was asked for landed and was verified in code:
the credit on the metadata dialog (match list and tag fields), the bulk
dialog (chosen answer and alternatives), Arrivals, Settings, About
unconditionally, NOTICE and README; all keyed off the match's own
`provider`; Arrivals' raw id replaced by the display name; I2 built and
biting; I3 both sentences corrected; the 403 code byte-identical.

The blocker was the link mechanism, and it is a **pre-existing bug this
work surfaced rather than caused**: `opener:allow-open-url` grants the
command, but the URL scope comes only from `opener:allow-default-urls`,
which `capabilities/default.json` never granted. `open_url` ends in
`is_url_allowed`, which is `allowed.iter().any(...)` over an empty list,
so the plugin's click handler cancelled the navigation and the command
then refused. **About → Releases and What's New have been dead links,
and nothing said so.**

- Ruling: I verified the chain myself in the plugin source at
  `~/.cargo/registry/.../tauri-plugin-opener-2.7.3` — `default.toml`
  bundles the three permissions, `allow-default-urls.toml` is where
  `http://*` and `https://*` come from, and `commands.rs:36` is the
  `is_url_allowed` branch — rather than accept a claim that shipped
  features are broken on report. Confirmed, and fixed in cccb1c8.

- **Correction worth recording: the re-reviewer's own falsification test
  was wrong, and following it would have buried the bug.** It proposed
  that if "Show in Finder" works in a running build, the reading of the
  opener chain is mistaken. But `reveal_item_in_dir` in `commands.rs`
  takes no `command_scope` or `global_scope` and performs no scope check
  at all — it is scope-free by construction. So Show in Finder works
  whatever the URL scope says, and would have "disproved" a real defect.
  I could not have run that test anyway, which is the only reason I went
  to the source instead.

- Ruling: I made this fix myself rather than opening a second round. It
  is one permission and two test assertions, I had just read the plugin
  source end to end, and the test that claimed to cover it was green on a
  dead link — the kind of thing that should not wait. Mutation-checked
  (both tests red without the grant), then typecheck, 2784 passing,
  `cargo check`, `renderer:build`, and confirmed the permission resolves
  into `gen/schemas/capabilities.json`. Cost if wrong: a capability the
  app's own links already assumed it had.

Task 3: complete (commits d527ca3..cccb1c8). Tests 2766 → 2784.

Task 4: complete (commits 7e0bb25, then 3a-of-mine below). Tests 2784 →
2787. Review: spec ✅, quality approved, 0 Critical, 1 Important, 3 Minor.

The reviewer independently falsified a worry rather than confirming it:
it stripped `tmdbCredential` from the base `beforeEach` and showed that
exactly the four tests the implementer named still pass while eleven
others fail — which proves the key stops those four passing vacuously
rather than masking them.

- Ruling: I fixed the Important myself. The implementer's justification
  for accepting the seam narrowing was that the type system forces a new
  provider to be registered, and the reviewer showed it does not —
  `ArtworkProvider.id` was `string`. Rather than take the reviewer's
  cheaper suggestion (a sentence in the header) I typed the id to
  `ArtworkSourceId`, which makes the failure impossible instead of
  documented, and corrected the header that actively said the opposite.
  Proved it by mutation: an unregistered id is now TS2322. Cost if
  wrong: a provider author has to touch one more file, which is the
  file that makes their provider work.

- **My own mistake, recorded because it is a standing rule I broke.**
  Restoring that mutation I ran `git checkout -- artwork-providers.ts`
  on a file that had uncommitted work of mine, and lost the header edit.
  The rule is to restore from a scratchpad copy, precisely so this
  cannot happen. I caught it by grepping for the text before moving on
  and re-applied it; nothing shipped wrong. The lesson is to take the
  backup before the mutation, not to rely on noticing afterwards.

Task 5: complete (commit 599fca6, plus my config fix). Node project
unchanged at 2787 as required; DOM project 8; total now 2798 with the
new config guard. Review: spec ✅, quality approved, 0 Critical, 1
Important, 5 Minor.

The implementer ran five mutations rather than the brief's three,
having noticed the brief's end-guard mutation was caught by the
attribute assertion before the behavioural one was reached. That is the
right instinct and the reviewer confirmed the five together pin both
halves. The reviewer also proved the keyboard route is real rather than
a no-op: mutation 1c fails with "called 2 times", which only happens if
`user.keyboard('{Enter}')` genuinely reaches `onClick`.

- Ruling: I fixed the Important myself, and **my first fix was wrong in
  a way worth recording.** The reviewer's remedy was one line —
  `exclude: ['tests/dom/**']` on the node project. Applied alone it
  turns a loud failure into a silent one: a `.ts` file under
  `tests/dom` then matched neither project's include and ran nowhere,
  with the suite green. I caught it with a probe file immediately after
  applying it. The DOM project's include now takes `{ts,tsx}` as well,
  so both globs agree the folder is what decides, and
  `tests/test-projects.test.ts` holds them to it. Both halves
  mutation-checked. Cost if wrong: a config comment and three
  assertions.
- Restored from a scratchpad copy this time rather than `git checkout
  --`, per the standing rule I broke in Task 4.

CI engines note, checked and closed: `jsdom@31` wants node ^22.22.2 and
the workflows say `node-version: 22`, which resolves to the newest 22.x.
There is no `.npmrc` anywhere and `engine-strict` is false, so a
mismatch would warn rather than fail. 45 packages added, none with an
install script. No workflow change needed.

ALL FIVE TASKS COMPLETE. Next: the whole-branch review.

## Whole-branch review — 1 Critical, 2 Important, 11 Minor

It earned its place for the third feature running, and all three
findings are seam defects that no per-task review could have seen.

- **C1**: `runner.ts:982` pushes `Identified as <label>` as the first log
  entry of every auto-identified job, rendered verbatim and copyable from
  the Jobs panel. The label is TheTVDB's episode title, and this is the
  one path where the user opens no credited screen at all. Task 3's
  re-reviewer *did* examine the job log, found only the second-order
  echo at `runner.ts:3486`, and wrote that a "here is what was fetched"
  step would be a new surface — it already existed, 2,500 lines higher
  in the same file.
- **I1**: a TheTVDB match carries `tvdbId` and `imdbId` but no `tmdbId`,
  and `tmdb-artwork.ts:41` returns nothing without one. So ticking
  TheTVDB silently removes themoviedb.org as an artwork source for every
  series Apple has never carried — for exactly the user this release is
  aimed at.
- **I2**: TheTVDB is the first provider that is neither `matchesByPath`
  nor both-kinds, so `anythingAskable(settings,'movie') === false` is
  newly reachable, and three gates outside the metadata layer were
  written when it could not be. A film row keeps an enabled Look up
  button, the tooltip hard-codes themoviedb.org, and the dialog opens
  with a permanently grey Search and no explanation.

Verification the reviewer ran itself: typecheck, 2798 passing across two
projects, renderer:build, cargo check — all clean. Attribution,
product-name and secret sweeps clean across all 18 commits, including
tracing the TheTVDB login body specifically, since `trace.ts` redacts
field names rather than values.

Single fix wave dispatched for all three.

- Ruling: I1 is to be attempted via `remote_ids`, not redesigned. The
  recorded specification does not enumerate `sourceName` values, so the
  scan is defensive and absence is "nothing to add". If TheTVDB does not
  supply a TMDB id, the gap stands and the report must say so rather
  than implying a fix. Cost if wrong: a few lines that never match.
- Ruling: I2's remedy sentence comes from `howToSetUpNaming`, which
  already exists for exactly this, rather than a fourth hand-written
  copy of the same advice.

## Fix wave re-review — SAFE TO CUT

All three findings genuinely fixed; typecheck, 2818 passing across two
projects (185 files + 1 skipped), renderer:build and cargo check all
clean, observed rather than claimed. Five mutations plus a control
reproduced, including the control that reproduces the implementer's own
reported mutation survival exactly.

Two things the re-review established that are worth keeping:

- **It falsified the implementer's own supporting evidence for I1.** The
  implementer offered, as circumstantial support that TheTVDB supplies a
  TMDB id, that its test fixture had carried
  `{ id: '11280740', sourceName: 'TheMovieDB.com' }` since it was
  written. The re-reviewer noticed `11280740` is the IMDB id
  `tt11280740` from the next entry with `tt` stripped, and that the real
  TMDB id for that series is `95396` — which the implementer had used in
  its own new test. So the fixture entry was invented, not copied from a
  live reply. It shows somebody expected a TMDB entry, not that one
  exists. The ruling stands because the code declares the unverified
  fact, fails safe, and costs nothing if wrong — but the evidence was
  worth nothing and now says so.

- **A brief of mine was wrong again and the implementer corrected it.**
  I wrote that the metadata dialog offered "no explanation anywhere" when
  Search was grey. It already rendered a remedy; the defect was that the
  remedy was wrong for the kind. The re-reviewer verified the correction
  against `git show 635bf5a`.

- Ruling on the `withCredits` knock-on, which the implementer flagged
  and I had not ruled on: **left in for this release, fixed in 0.8.12.**
  The re-review sharpened it — `overview` and `seriesOverview` are not
  in the preserved list, so TMDB's prose replaces TheTVDB's on a match
  still labelled `tvdb`, and because TMDB is addressed by TheTVDB's
  episode numbers, a series whose orderings disagree gets the wrong
  episode's synopsis. Not a blocker: the identical path has shipped for
  Sonarr matches since before this branch and nothing about direct play
  is affected. Cost if wrong: a wrong synopsis on anime, for one release.

**Carried into 0.8.12** (added to the backlog file): the `withCredits`
overview clobber; Arrivals' converted repairs printing a TheTVDB-derived
output path with no flag set; `buildDiagnosticsReport` truncating a log
entry at six lines with the credit at index 5; making `LookupNote.match`
required. **And a correction: the whole-branch review's cleared finding
"a TheTVDB match is not sent round to TMDB for credits — correct" is now
stale and must not be carried forward as settled.**

## The release failed its own build, and the local green was the lie

Tagged v0.8.11 on a suite that was green four ways locally. CI failed
sixty seconds later, in `tests/dom/jobs-panel-credit.test.tsx`:
"Unable to find an accessible element with the role button and name
/1 step/".

**Root cause, found by reading the rendered DOM in the CI log rather
than by guessing.** The dump ended in `<div class="empty">` while the
panel header said "1 of 1 finished" — so the panel had drawn no rows
at all, which only happens when "Hide completed" is on. `hideCompleted`
is a *persisted* preference (`prefs.ts`, `localStorage`), the test
before it clicks that switch, and `cleanup` cannot undo a preference
because outliving the tree is the whole point of one.

**Why it passed here.** jsdom 31 supplies `localStorage` under the
node 22 CI runs and **not** under the node 26 on this machine — I
confirmed `window.localStorage` is `undefined` locally with the URL
correctly set to `http://localhost:3000/`. `prefs.ts` reads through a
`try`, so with no storage every preference silently reads `false` and
the leak could not happen. The test file was order-dependent all along
and this machine could not show it.

This is the 0.8.9 lesson in a new costume, and worse: not "CI lacks
ffmpeg" but "CI and this machine are different browsers". Release
0.8.14 is almost entirely user interface and would have been built on
that.

- Ruling: fixed the environment rather than the test. A `beforeEach`
  clearing storage inside the one test file would have shipped, and the
  next file would have had the same latent split. `tests/dom/setup.ts`
  now guarantees two things for every document test — storage that
  exists, polyfilled where jsdom does not supply it, and storage that is
  empty at the start of each test — and `tests/dom/environment.test.ts`
  asserts both, so the guarantee fails on the machine where it has gone
  rather than three files later as a missing button. Cost if wrong: a
  stand-in Storage that is not a browser's.
- Proof, not inference: with the clear removed I reproduced CI's failure
  locally, assertion text identical, and restoring it turned the file
  green. The environment test's own mutation goes red too.

Tests 2818 → 2821. Stale tag deleted, re-tagged at c04cd3e.
