# Fix-wave re-review — release 0.8.11

Scope: the three whole-branch findings (C1, I1, I2) and whether the fix wave
introduced a regression. Range `635bf5a..17306fe`, 3 commits. Everything else
on the branch was reviewed in `whole-branch-review.md` and is not re-reviewed
here.

**Verdict: safe to cut.** All three findings are genuinely fixed. The
implementer's report is accurate everywhere I checked it, including the two
places where it reports against its own interest (the surviving mutation, and
the correction to the review's account of the metadata dialog). Nothing in the
fix wave regresses anything. Four items are carried forward as notes, none of
them blocking; the sharpest is the `withCredits` knock-on, which I rule
acceptable for this release and record as the first thing to look at in the
next.

---

## Verification, run here

| Command | Result |
|---|---|
| `npm run typecheck` | **pass**, exit 0 (`tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.web.json`) |
| `npx vitest run` | **pass**, exit 0 — `Test Files 185 passed \| 1 skipped (186)`, `Tests 2818 passed (2818)`, 41.54s |
| `npm run renderer:build` | **pass**, exit 0, built in 169ms, pre-existing chunk-size warning only |
| `cd src-tauri && cargo check` | **pass**, exit 0, finished in 0.61s |

Exactly the claimed 2818 tests and 185 files + 1 skipped. Up from the
whole-branch run's 2798 / 183 + 1; +20 tests and +2 files, both of the new
files under `tests/dom`, as reported.

### Sweeps

- **No Claude or AI attribution.** `git log 635bf5a..17306fe` with author,
  subject and body piped through a case-insensitive grep for
  `claude|anthropic|co-authored|generated with|🤖` returns nothing. Author is
  `Timothy Weaver <timothyweaver+github@gmail.com>` on all three. The same
  grep over every added line of the diff returns nothing, so no comment
  carries it either.
- **No previous product name.** No added line matches `plexfixer|plex fixer`,
  case ignored.
- **No key, PIN or token printed or logged.** Nothing added by these three
  commits logs, traces or prints a credential. The only new value that travels
  anywhere is `tmdbId`, a public series number, and `tmdbFrom`'s own comment
  is right that it never reaches a tag — `grep tmdbId` over
  `src/shared/metadata/tags.ts` and `src/shared/plex` finds no writer.
- **`src/shared/release-notes.ts` untouched**, and so are `package.json`,
  `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`. The version reads
  `0.8.10` in all three. Expected: the release step is the controller's and
  has not run.
- **Tree clean** after every mutation below: `git status --porcelain` and
  `git diff --stat` both empty.

---

## C1 — the credit on the Jobs panel and in the job log

**Satisfied.** The licence condition is honoured in both the forms the surface
needs, and the four specific questions in the brief answer as follows.

### The flag comes from the existing predicate, not a second comparison

`runner.ts:1003`:

```ts
const creditTvdb = lookup?.found === true && creditsTvdb([lookup.match])
if (creditTvdb) base.creditsTvdb = true
```

That is `creditsTvdb` from `src/shared/metadata/credit.ts`, the predicate the
other four surfaces already use. There is no `provider === 'tvdb'` anywhere in
`runner.ts` or `JobsPanel.tsx`; `tests/lookup-order-ui.test.ts` now pins both
files into the "credits from the data, never the setting" list and asserts
`runner.ts` contains `creditsTvdb(` and not `namingOrder.includes`, and that
`JobsPanel.tsx` reads `job.creditsTvdb` and never `namingOrder`.

The plain-text wording is a second copy of a licence sentence, which is the
real risk here. It is held to the component's wording by a test that asserts
each of the three fragments appears in both `TVDB_CREDIT_LINE` and
`TvdbCredit.tsx`. That is the right guard for the right reason.

### Every path that can put a TheTVDB-derived label on that screen

There are two `enqueue` call sites and one `enqueueTask` family:

- `tauri.ts:1904` — the Library repair batch, the path C1 named. `lookupNote`
  is now built with `match: outcome.match`, and `LookedUp.match`
  (`auto-metadata.ts:136`) is **required**, so a found outcome always carries
  one. Every job on this path that TheTVDB answered gets the flag. ✅
- `tauri.ts:501` — Arrivals' `convert`. Passes `edits` and no `lookup`, so no
  flag. See the note below; it is second-order and out of this fix's scope.
- `enqueueTask` (`tauri.ts:1111`, `:1179`) — subtitle and artwork tasks. No
  metadata label; the log entry is `Queued: ${what}`.

`update()` rebuilds the job with `{ ...job, updatedAt }` on every state change,
so the flag survives the whole lifecycle. The runner lives in the renderer and
the `Job` is passed by reference — there is no serialization boundary to drop
an unknown field.

### "Hide completed" takes the credit only when the credited answers go

`JobsPanel.tsx:476`:

```ts
const visible = visibleJobs(jobs, hideCompleted).filter((job) => !focused || focused.matches(job))
```

and the credit is `visible.some((job) => job.creditsTvdb)`. `visible` is
literally the array the draw loop at `:768` maps over — there is no cap, no
pagination and no second filter between them. So the credit is on screen
exactly when a credited row is, including the asymmetric case (one TheTVDB
repair done and hidden, another failed and still drawn → credit stays, and the
title it belongs to is still on screen). ✅

### A job restored from disk across a restart

**There is no such restore.** `RepairRunner.jobs` is a `Map` in the renderer
process; nothing writes it to disk, to `localStorage` or through the Rust side.
`src/renderer/src/prefs.ts` persists only booleans and strings for UI
preferences, and `src-tauri` has no job store. The queue is empty after a
restart, so the question cannot arise. Had it been persisted as JSON, the flag
is a plain optional boolean on `Job` and would have round-tripped.

### Is there any sequence where a TheTVDB title is visible with no credit?

On the surface C1 named, no. I enumerated:

| Sequence | Credited? |
|---|---|
| Library repair, automatic lookup, TheTVDB answered | yes — flag set, link on panel, address in the log entry |
| …then "Hide completed" or an outcome filter covers it | the title goes with the credit |
| …then the log is copied, or the report saved | `buildJobReport` prints every entry's `detail`, so the address travels; asserted by a test |
| Metadata dialog / Bulk dialog apply → repair | the dialog that produced the answer carries `TvdbCredit` |
| Arrivals convert → repair | see the note below |

The one residual is Arrivals (next section, item 2) and it is second-order by
the project's own ruling, because the Arrivals panel is itself credited.

A smaller observation, recorded rather than raised: `LookupNote.match` is
**optional**. The single producer always sets it and `LookedUp.match` is
required, so there is no live gap — but a future second producer that omits it
loses the credit silently rather than failing to compile.

---

## I1 — the TMDB id off a TheTVDB match

**Satisfied in code.** The matching is defensive in the right way, and the
unverified fact is correctly declared.

### The shape of the matching

`tmdbFrom` (`tvdb.ts:131-153`) requires *both* a source-name match
(case-insensitive containment over `moviedb`, `tmdb`, `movie database`) *and*
`Number.isInteger(id) && id > 0`. Too narrow would mean never firing; too wide
would mean reading a TV Maze or IMDB id as a TMDB one. Neither failure mode is
present: the three spellings cover every plausible rendering of the one source
name, and the numeric guard is a second, independent filter. Absence returns
`undefined`, which `imageRequests` already reads as "nothing to ask", so the
ladder walks past exactly as it did before. The comment says in terms that the
value set is not in the recorded document and names `/sources/types` as the
call that would settle it — which is what
`docs/reference/thetvdb-v4-api.md:55-56` supports and no more: the document
records that `remote_ids` is `{ id, type, sourceName }[]` and that an IMDB id
appears there, and says nothing about a TMDB entry.

`readDetails` reads `remoteIds` off the extended record as a second chance and
never overwrites what the search found (`match.tmdbId ?? tmdbFrom(...)`). That
ordering is right: the ladder reads the filled-in match.

### How much weight the fixture carries — less than the report allows

The report's circumstantial evidence is that `tests/tvdb-provider.test.ts` has
carried `{ id: '11280740', type: 2, sourceName: 'TheMovieDB.com' }` in its
`SearchResult` fixture since the provider was written. I confirmed the history:
`git log -S'TheMovieDB.com' -- tests/tvdb-provider.test.ts` shows the entry
added by `ffaf4ee` ("Ask TheTVDB about an episode"), and `7d2b498` did **not**
touch `RESULT`. So the provenance claim is true.

But the id itself undercuts it. The fixture is *Severance*, whose IMDB id is
`tt11280740` — sitting in the very next entry of the same list. The "TMDB" id
`11280740` is that number with the `tt` stripped. themoviedb.org's actual id
for *Severance* is `95396`, which is the number the implementer used in its own
new extended-record test. Whoever wrote the original fixture therefore did not
copy a real `/search` reply: they invented the TMDB entry by reusing the IMDB
digits. The fixture is evidence that somebody *expected* a TMDB entry to exist,
not evidence that one does.

That does not change the ruling. The implementer's own framing is the right
one and it is stated plainly in both the report and the commit message: if
TheTVDB supplies no TMDB entry, the change costs nothing and the artwork gap
remains as the review described it. The code is correct for the case it is
written for, declares the case it cannot verify, and fails to the pre-existing
behaviour otherwise. The right follow-up is one live
`/search?query=…&type=series` call, not a change to this code.

### The "widen to any source" mutation, re-run here

Applied by deleting the source-name guard from `tmdbFrom`:

```
FAIL tests/tvdb-provider.test.ts > searching >
  leaves the id unset when no source offers one, and reads no other service as TMDB
AssertionError: expected 41428 to be undefined
Test Files 1 failed (1) | Tests 1 failed | 39 passed (40)
```

Killed, by exactly the one test that claims it, on the TV Maze id.

I also reproduced the implementer's reported *survival*, which is the part
worth checking. With the mutation still applied, I removed
`{ id: '41428', type: 4, sourceName: 'TV Maze' }` from the test's fixture
override, leaving only the non-numeric IMDB entry:

```
Test Files 1 passed (1) | Tests 40 passed (40)
```

The mutation survives. So the report's account is exactly right: the first
draft of that test proved only that a non-numeric id is refused, and the added
numeric foreign id is what makes it prove what its name says. Both reverted.

---

## I2 — the per-kind gate

**Satisfied**, and the implementer's correction to the brief is **accurate**.

The three gates the review named:

- `App.tsx:1951` — `lookUpDisabledHint` is now `(kind) => anythingAskable(settings, kind) ? undefined : nothingCanLookUp(settings, kind)`. The OR of the two kinds is gone, and `tests/lookup-order-ui.test.ts` asserts both the new expression and the absence of `anythingAskable(settings, 'movie')` in that slice.
- `ResultsTable.tsx` — asks per row about `kindOf(result.file)`, disables on that answer, and the working-row tooltip no longer names themoviedb.org. The stale `onLookUp` doc comment (Minor 2) went with it.
- `MetadataDialog` — `whyNoSearch` goes on the disabled Search button's `title` and into the note at the foot of the section, per kind, with the way-out clause naming the selector when the other kind *is* askable.

The remaining two sites the review itself called harmless and cosmetic
(`App.tsx:1589`, the bulk menu re-checked by `BulkMetadataDialog.tsx:237`; and
`App.tsx:1730`, the artwork report sentence) are unchanged, as ruled.

### The correction to my brief, checked

`git show 635bf5a:src/renderer/src/components/MetadataDialog.tsx` lines 805-810
read:

```tsx
<p className="block-note">
  {canAsk
    ? 'Radarr and Sonarr, where they are ticked …'
    : `Nothing is set up to look this up. ${howToSetUpNaming(settings, 'either')}`}
</p>
```

So the dialog did render an explanation whenever `canAsk` was false, visible
without hovering anything. The whole-branch review's "The dialog offers no
explanation of any kind" was wrong; the defect was that the remedy was written
for `'either'` and said nothing about the selector. The implementer's
correction stands, and it says the right thing about what that changes: the
remedy was still wrong for the kind, and the reachable-but-dead row button was
the real damage.

### What shipped is right for both kinds

`KIND_LABEL` is `{ movie: 'Film', tv: 'Series' }`, so:

- film, with episodes askable → *"Nothing is set up to look films up. Paste a themoviedb.org key under Settings → Metadata, or add Radarr's address and key under Settings → Services… What is set up answers about episodes — switching the selector beside the search box to Series lets you search."*
- episode, with films askable → the mirror image, naming Sonarr and `Film`.
- neither askable → the lead and remedy for the kind, with no way-out clause.
- askable → `whyNoSearch` is `undefined`, the button carries no `title`, and the note falls back to the "what each service is told" sentence.

`howToSetUpNaming` is already per-kind in the remedy half (Radarr for films,
Sonarr for episodes, with the tick clause conditional on `namingOrder`), so
`nothingCanLookUp` is a lead-plus-remedy pair that agrees with itself. The
review's requirement — remedy from `howToSetUpNaming`, not a new hand-written
copy — is met, and the source-shape test now forbids all four screens from
writing either per-kind lead themselves.

---

## Mutation spot-checks

Five mutations applied and reverted (plus one control), chosen to cover all
three findings and both test styles:

| # | Mutation | Reported | Observed here |
|---|---|---|---|
| I1-3 | `tmdbFrom`'s source-name guard deleted (widen to any source) | 1 failed | **1 failed** — `leaves the id unset when no source offers one…`, on the TV Maze id |
| I1-3' | *control:* same mutation, with the TV Maze entry removed from the fixture | survives | **survives** — 40 passed |
| C1-3 | `if (creditTvdb) base.creditsTvdb = true` deleted | 1 failed | **1 failed** — `credits TheTVDB in the log entry…` |
| C1-5 | panel credit keyed on `jobs` rather than `visible` | 1 failed (DOM) | **2 failed** — the DOM test `takes the credit away with the rows it belonged to`, plus the source-shape test `wires the credit into each of the four screens…` (the report ran only the DOM file) |
| I2-2 | `ResultsTable` asks the gate about a fixed `'tv'` | 2 failed (DOM) | **2 failed** — `offers the episode and refuses the film…`, `says on the film row why it cannot…` |
| I2-5 | `title={whyNoSearch}` removed from the dialog's Search button | 1 failed (DOM) | **1 failed** — `says why Search cannot be pressed, on the button and on the screen` |

Every mutation died on the test that claims it and on nothing unrelated. Tree
clean afterwards.

---

## `tsconfig.web.json` gaining `tests/fixtures.ts`

**Verified true.** Removing the entry and running `npx tsc --noEmit -p
tsconfig.web.json`:

```
tests/dom/jobs-panel-credit.test.tsx(24,39): error TS6307: File '…/tests/fixtures.ts'
is not listed within the file list of project '…/tsconfig.web.json'.
  Imported via '../fixtures.js' from file '…/tests/dom/jobs-panel-credit.test.tsx'
  Imported via '../fixtures.js' from file '…/tests/dom/look-up-gate.test.tsx'
```

while `npx vitest run` on those files passes. That is precisely the green-suite
/ red-typecheck shape the CI note warns about, and the entry is the fix.

**Nothing unwanted comes into the renderer build.** `tests/fixtures.ts` has
exactly one import — `import type { … } from '@shared/types.js'`, type-only —
and is otherwise pure object literals and factory functions. No node builtin,
no `fs`, no test framework. More to the point, `tsconfig.web.json`'s `include`
governs typechecking only: the npm script is `tsc --noEmit`, and the Vite/
rolldown bundle is built from the `index.html` entry's module graph, which
nothing under `tests/` is in. `npm run renderer:build` passes and the bundle
sizes are unchanged from the whole-branch run.

Reverted; tree clean.

---

## The `withCredits` knock-on — my ruling

**Acceptable for 0.8.11. Record it; do not gate the release on it.**

The facts, read out of `service.ts:627-674`. `fillIn` ends with
`return (await withCredits(filled)) ?? filled`. `withCredits` returns early on
`match.provider === 'tmdb'`, on `match.tmdbId == null`, on `match.cast !== undefined`,
and when TMDB is not askable. A TheTVDB match now carries a `tmdbId`, so the
remaining gate is "the extended record listed no `characters`". Where that
holds and TMDB is set up, the match is sent round to TMDB under the TMDB series
id and the season/episode numbers TheTVDB's own `enrich` just corrected, and
the result is merged.

**Is it honestly attributed?** Mostly. `provider` stays `tvdb` and the match
keeps TheTVDB's `id`, `title`, `episodeTitle`, `date`, `year`, `genres`,
`network`, `certification` and `studios` wherever TheTVDB supplied them — the
merge preserves each explicitly. But the return is `{ ...filled, …overrides }`,
and **`overview` and `seriesOverview` are not in the override list**, so TMDB's
prose replaces TheTVDB's whenever this fires, on a match that will then be
shown under a TheTVDB credit and written to `synopsis`/`description`/`sdes` by
`tags.ts:121,143`. That is mixed-source presented as single-source. It is not a
licence breach — the licence asks that TheTVDB be credited where its metadata
is shown, not that nothing else appear beside it — but it is less honest than
the `provider` field implies.

**Is the extra round trip acceptable?** Yes. It is one details call plus one
enrich per match, only for series whose TheTVDB record has no characters, only
where TMDB is set up, and the session memo already shares it across a batch.
The function's own header describes wanting exactly this, and suppressing it
for one provider would be the special case the implementer says it would be.

**Could it produce a wrong tag rather than merely a mixed-source one?** Yes, in
one narrow case, and this is the part worth recording. The TMDB call is
addressed by TheTVDB's series id translated through `remote_ids`, with season
and episode numbers in TheTVDB's **`default`** ordering (`readEnrich` overwrites
them from `episode.seasonNumber` / `episode.number`). Where TMDB's own
numbering for that series disagrees — anime, and any series where aired, DVD
and production orders diverge — TMDB returns a *different* episode, and its
`overview` is written into the file unreviewed on the automatic repair path.
`episodeTitle` and `date` are protected by the `??` guards as long as TheTVDB
supplied them, so the visible title stays right; it is the synopsis that goes
wrong. The same hazard applies to the artwork rung, which now builds
`tv/{tmdbId}/season/{season}/images` from the same pair — a season mismatch
fetches the wrong season's poster or 404s into "no picture".

Why this is still not a blocker: the identical path has shipped for **Sonarr**
matches since before this branch — `sonarr.ts:106` sets `tmdbId`, Sonarr
matches are `kind: 'tv'` and carry no cast — so no existing user's behaviour
regresses, and the primary directive (a fixed file direct-playing on a remote
client) is untouched by a synopsis. What does change is that the whole-branch
review's "What I checked and found correct" entry — *"`withCredits` returns
early on `match.tmdbId == null`, so a TheTVDB match is not sent round to TMDB
for credits — correct, since TheTVDB supplies its own"* — is now **stale**, and
should not be carried forward as a cleared finding.

The cheapest honest fix for next release is one line: add `overview` and
`seriesOverview` to the preserved list in `withCredits`, so the database fills
only what the naming service had nothing to say about. That is what the
function's own comment already claims it does.

---

## Noted, out of scope

Genuinely new, on code this fix wave did not touch. None blocks the release.

1. **`withCredits` drops `overview` and `seriesOverview` to the database.**
   Above, in full. Pre-existing for Sonarr; newly reachable for TheTVDB. First
   candidate for 0.8.12.

2. **Arrivals' converted repairs carry a TheTVDB-derived name into the Jobs
   panel with no flag.** `tauri.ts:501` calls `runner.enqueue` with `edits`
   built from the intake match (`intake/run.ts:570` → `:944`) and no `lookup`,
   so `Job.creditsTvdb` is never set. The job's first log entry prints
   `target ${outputPath}`, and `outputPath` is the naming template applied to
   those tags — so for an episode identified by TheTVDB, the episode title is
   on the Jobs panel inside that entry, uncredited. Second-order by the
   project's own standard: the Arrivals panel showed that match and carries
   `TvdbCredit`, and the row's own title falls back to the source file name
   because an arrival is not usually in `resultsByPath`. Weaker than C1 was,
   where the title was the row heading and the first log line. The fix is as
   cheap as C1's: pass the match through `convert` so `enqueue` can ask.

3. **`buildDiagnosticsReport` truncates a log entry's detail to six lines.**
   `report.ts:552` does `entry.detail.split('\n').slice(0, 6)`. The credit line
   is at index 5 of the `Identified as` detail — inside, but exactly on the
   boundary. One more line in that entry pushes the attribution out of the
   saved diagnostics. Only for `state === 'failed'` jobs and only within the
   last eight entries, so in practice the "Identified as" entry is usually
   dropped whole (and with it the label), which is why this is a note and not a
   finding. A comment at that `slice` would keep it true.

4. **`LookupNote.match` is optional.** The one producer always sets it and
   `LookedUp.match` is required, so nothing is wrong today. Making it required
   would turn a future omission into a compile error instead of a silently
   missing credit — the same reasoning that made `ArtworkProvider.id` a
   compile error earlier on this branch.

Still outstanding from the whole-branch review, unchanged and unfixed by
design: Minors 1, 3, 4, 5, 6, 7, 8, 9, 10, 11. Minor 2 was folded into the I2
fix. Minor 3 (`howToSetUpNaming` never offers TheTVDB) reads slightly sharper
now that the per-kind sentence is the one most people will see, but the advice
it gives still works.

---

## Prerequisites for tagging, not defects

`package.json:3`, `src-tauri/tauri.conf.json:4` and `src-tauri/Cargo.toml:3`
all read `0.8.10`, and `src/shared/release-notes.ts` has no 0.8.11 entry. Per
the memory rule, patch bumps only — 0.8.11 — and exactly one release on the
GitHub page afterwards. Both are the controller's step and neither has run.
