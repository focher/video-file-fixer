# Whole-branch review — release 0.8.11, the lookup loose ends

Range `eb226e6..635bf5a`, 18 commits. Reviewed against the plan, the design,
`docs/reference/thetvdb-v4-api.md`, the controller's ledger and the five task
reviews plus two re-reviews.

This review deliberately spends most of its time outside the diff. Everything
inside it has been read five times already; the two previous features each
shipped a whole-branch Critical that lived in a file no task had touched, and
all three of the substantive findings below are in files no commit on this
branch modified.

| Severity | Count |
|---|---|
| Critical | 1 |
| Important | 2 |
| Minor | 11 |

**Verdict: not safe to release as it stands.** C1 is a licence condition that
the project itself ruled on during this release, and the re-reviewer of Task 3
predicted the exact case and said it would need the credit — it already exists
and was not found because it is in `runner.ts`. It is a small fix. I2 is a
dead control that only became reachable because this release ships the first
TV-only provider. I1 is a silent loss of a working feature for the exact user
this release is built for.

---

## Verification, run here

| Command | Result |
|---|---|
| `npm run typecheck` | **pass**, exit 0 (`tsc -p tsconfig.node.json && tsc -p tsconfig.web.json`) |
| `npx vitest run` | **pass** — `Test Files 183 passed \| 1 skipped (184)`, `Tests 2798 passed (2798)`, 41.18s. Matches the expected 2798 across two projects exactly. |
| `npm run renderer:build` | **pass**, exit 0, built in 169ms. Pre-existing chunk-size warning only. |
| `cd src-tauri && cargo check` | **pass**, exit 0 |

Local node is v26.15.0; CI pins `node-version: 22`. See M4 and the CI note
below.

### Sweeps

- **No Claude/AI attribution.** `git log eb226e6..635bf5a --format='%h%n%an
  <%ae>%n%b'` piped through a case-insensitive grep for
  `claude|anthropic|co-authored|generated with` returns nothing. Author is
  `Timothy Weaver` on all 18.
- **No previous product name.** `grep -rni 'plexfixer|plex fixer'` over `src`,
  `src-tauri`, `tests`, `docs`, `README.md`, `NOTICE.md` hits only three
  historical review documents under `docs/superpowers/reviews/`, each of which
  is quoting the check itself. Nothing in shipped code or copy.
- **No key, PIN or signing key printed or logged.** `tvdbApiKey`/`tvdbPin`
  appear only in `defaults.ts`, `types.ts`, `credentials.ts`, the two
  `<input type="password">` fields in `SettingsPanel.tsx`, and the comment in
  `trace.ts`. The one place a TheTVDB secret leaves the renderer in plain text
  is the `login` POST body (`tvdb.ts:253-260`); I checked the trace path
  specifically, because `trace.ts`'s `SECRET` regex matches *field names* and
  would not have redacted a JSON string. `ipc.ts:35-38` special-cases
  `key === 'request'` and prints only `METHOD safeUrl(url)` — the body never
  reaches `describe`, and `ipc.ts:44-46` would reduce any stray `body` to a
  byte count anyway. `src-tauri/src/net.rs`'s `net_fetch` logs nothing. The
  session memo key (`service.ts:274-277`) does contain bearer tokens as
  substrings, but `inFlight` is a `Map` inside one closure and is never read
  out. Clean.
- **`tokenRejected` is set by exactly one site**, `tvdb.ts:71`, reached from
  the three `readSearch`/`readDetails`/`readEnrich` 401 branches. No other
  provider in either folder sets it; `grep` over `src` confirms. The subtitle
  layer still signs in on `needsLogin` at `subtitles/service.ts:300` and is
  untouched by the split — the only subtitle change on this branch is
  `bazarr.ts`'s `ready()` returning `ProviderProblem` instead of a structural
  copy, which is strictly more correct and is what stopped the new optional
  field breaking narrowing there.

---

## Critical

### C1 — the Jobs-panel job log prints TheTVDB's answer with no attribution, on the one path where no credited screen is ever opened

**Files:** `src/shared/plex/runner.ts:976-996` (produces it, text at `:982`),
`src/renderer/src/components/JobsPanel.tsx:54-67` (renders it),
`src/renderer/src/bridge/tauri.ts:1849` (fills it),
`src/shared/plex/auto-metadata.ts:222-231` (`label`).

`runner.ts:976` pushes, as the first entry of every job that was identified
automatically:

```
text:   `Identified as ${lookup.label}`
detail: `searched   ${lookup.asked}\ntaken      ${lookup.why}\n\n…`
```

`lookup.label` is `proposal.found.label`, i.e. `labelFor(match)` over the match
the lookup settled — for an episode, the series name, the numbers and
`match.episodeTitle`. When `namingOrder` holds `tvdb`, that episode title is
TheTVDB's and nothing else's. `JobLog` renders `entry.text` and `entry.detail`
verbatim; the panel carries no credit, and `JobsPanel.tsx:423` and `:431-444`
let the whole log be copied to the clipboard and saved to a file.

**Why the five per-task reviews could not see this.** Task 3's re-reviewer
enumerated the surfaces honestly and reached row 9 of its own table — "Jobs
panel job log — `JobsPanel.tsx:56-62`, fed by `runner.ts:3476-3492`" — looked
at `runner.ts:3486`, found `You asked for: • Title to be "…"`, correctly
reasoned that an echo of an instruction the user issued from a credited screen
is second-order, and wrote:

> I would note that if the job log ever grows a "here is what was fetched"
> step, that step is a new surface and needs the credit.

It already has one, 2,500 lines higher in the same file. `runner.ts:976` is not
an echo of anything the user typed. It is the app reporting an answer a service
gave, on a path where the user typed nothing, opened nothing and chose nothing.

**Failure scenario.** A user pastes a TheTVDB key into Settings → Metadata and
ticks TheTVDB (the registry order at `providers/index.ts:38` lands them on
`['tvdb', 'tmdb']`). The credit appears beside the key field, as designed. They
close Settings, select forty episodes of *Dark* whose names carry no tags, and
press Repair. `repair.look-up-metadata` sets `plan.lookup`;
`tauri.ts:1834-1852` runs `lookUpForRepair` per file; every job's log opens with
`Identified as Dark S1E3 — Past and Present`, which is TheTVDB's episode title.
The user never opens the metadata dialog, the bulk dialog, Arrivals, About or
Settings again. Across that entire session they view TheTVDB metadata on a
screen with no attribution on it, which is the thing the licence names and the
thing this release's own anti-goal §4 names.

**Why Critical rather than Important.** The project ruled on this during Task
3's fix round, in the controller's own words: *"Attribution now goes on every
surface that displays metadata which could have come from TheTVDB."* The
argument the ruling rests on — that the licence's separate concession for
command-line products and libraries to use an about page exists precisely
because a GUI product may not — applies with full force here. I note the
mitigation honestly: `AboutDialog.tsx:102` carries the credit unconditionally,
so the app is not silent. But that is exactly the about-page position the
project examined and rejected.

**Shape of the fix** (not applied, per instructions): the lookup note already
carries everything needed except the provider. Either put `provider` on
`LookupNote` and have `JobsPanel` render `TvdbCredit` when any visible job's
note names TheTVDB, or — cheaper and consistent with surfaces 1–5 — append the
credit sentence to the entry's `detail` when the match came from TheTVDB. The
predicate already exists and is already tested without a DOM
(`credit.ts:36`).

---

## Important

### I1 — a file TheTVDB identifies can never get artwork from themoviedb.org, because a TheTVDB match carries no `tmdbId`

**Files:** `src/shared/metadata/providers/tvdb.ts:342-363` (the match it
builds), `src/shared/metadata/tmdb-artwork.ts:38-48` (`imageRequests`),
`src/shared/plex/artwork-providers.ts:43-74` (`tmdbImages.ask`).

`readSearch` fills `tvdbId` and `imdbId` and nothing else by way of foreign
ids. `imageRequests` opens with `if (match.tmdbId == null) return []`, and
`tmdbImages.ask` turns an empty path list into `[]`, which the ladder reads as
"no picture" and walks past. So the TMDB artwork rung is structurally incapable
of answering for any file TheTVDB identified.

This is new. The comment at `tmdb-artwork.ts:40` says "A Sonarr match may carry
only a TVDB id" — but `sonarr.ts:106` does set `tmdbId: asNumber(series.tmdbId)`
from Sonarr's own series record, so in practice the pre-existing providers all
hand the artwork ladder something it can spend. TheTVDB is the first that never
can.

**Failure scenario.** The user from C1 — TheTVDB key pasted, `namingOrder`
`['tvdb', 'tmdb']`, `artworkOrder` left at the shipped
`['neighbours', 'apple', 'tmdb']` — selects a season of a British series Apple
TV has never carried and presses the artwork button.
`lookUp` returns at the first provider with matches (`service.ts:516`), which is
TheTVDB, so themoviedb.org is never asked to identify anything. The neighbours
rung finds nothing (no episode in the folder has a picture yet). The Apple rung
asks `/search` for the series and gets nothing. The TMDB rung *is* set up, so
the new skip at `artwork-source.ts:552` does not fire, `whoThisIs()` hands over
the TheTVDB match, `imageRequests` returns `[]`, and every row of the run comes
back `nothing-found`. With `namingOrder` at the default `['tmdb']` the same
season gets its posters. Nothing anywhere says why, and the artwork report's
explanatory sentence (`App.tsx:1728-1733`) does not fire either, because
something *is* set up to identify files.

**Severity.** Important, not Critical: Apple TV covers most mainstream series,
nothing is corrupted, and reordering the naming list restores it. But it is a
working feature silently lost by the exact user the release is built for, and
it is the kind of loss nobody reports because it looks like TMDB not having the
picture.

**⚠️ Cannot verify the cheapest fix.** The obvious remedy is to read a TMDB id
out of `remote_ids` in `readSearch` the way `imdbFrom` reads the IMDB one.
`docs/reference/thetvdb-v4-api.md:55-56` records only that `remote_ids` is
`{ id, type, sourceName }[]` and that "this is where an IMDB id appears"; it
does not say whether a TMDB entry appears there or what `sourceName` would
read. One live `/search?query=…&type=series` response, or one
`/series/{id}/extended`, would settle it. Until it is settled, the honest
alternative is to say so on the artwork run's report, or to accept the loss and
document it.

### I2 — the first TV-only naming provider makes "nothing can answer about a film" reachable, and three gates outside the metadata layer assume it is not

**Files:** `src/renderer/src/App.tsx:1951-1955` (`lookUpDisabledHint`),
`src/renderer/src/components/MetadataDialog.tsx:478` and `:768`,
`src/renderer/src/components/ResultsTable.tsx:96` and `:435-440`,
`src/shared/metadata/providers/index.ts:94-98` (`askOrder`).

`askOrder` keeps a provider when `provider.matchesByPath || provider.kinds
.includes(guess)`. Before this branch the four possible configured providers
were `radarr` (`matchesByPath: true`), `sonarr` (`matchesByPath: true`) and
`tmdb` (`kinds: ['movie', 'tv']`) — so *any* provider being set up made
`anythingAskable(settings, 'movie')` true. TheTVDB is `kinds: ['tv']`,
`matchesByPath: false`. It is the first provider for which
`anythingAskable(movie) === false` and `anythingAskable(tv) === true` can both
hold.

Three call sites gate on the disjunction of both kinds and therefore stay open:

- `App.tsx:1951` — `lookUpDisabledHint` is `undefined`, so every row's Look-up
  button is enabled, including film rows.
- `App.tsx:1589` — the bulk "Metadata lookup" menu item is enabled. This one is
  harmless: `BulkMetadataDialog.tsx:237-248` re-checks per kind and prints
  "Nothing is set up to look films up." with the remedy. Correct.
- `App.tsx:1730-1733` — the artwork report's explanatory sentence is suppressed
  for a film-only selection that could not be identified. Cosmetic.

The damaging one is the first, because of where it leads.
`MetadataDialog.tsx:478` computes `canAsk = anythingAskable(settings, kind)`
per the dialog's own kind state, and `:768` disables Search on `!canAsk`. There
is no `title` on that button for the disabled case, and the only message slot
on the screen is `lookup.state === 'failed'` (`:773`), which can never be
reached because the search never runs. The dialog offers no explanation of any
kind.

**Failure scenario.** A user who wants better episode titles registers a
TheTVDB key and pastes it. They never had a themoviedb.org key and do not get
one. They run neither Radarr nor Sonarr. `namingOrder` is `['tvdb', 'tmdb']`;
`isSetUp('tmdb')` is false, so `askable()` returns `['tvdb']`. Episodes work
perfectly. They then open Edit metadata on a film. The row's button was enabled
and its tooltip read *"Metadata lookup — search themoviedb.org and review the
answer before writing"* (`ResultsTable.tsx:439`, hard-coded, and now naming the
one service that is not involved). The dialog opens with the kind select on
Film and the Search button permanently grey. Nothing on the screen says why,
and nothing hints that changing the select to Series would enable it. The only
route out is guessing.

This needs the same treatment `BulkMetadataDialog` already has: compute the
hint per kind. `howToSetUpNaming(settings, 'movie')` already writes the exact
sentence required.

---

## Minor

1. **`tokenCache`'s own comment contradicts the design and the provider.**
   `service.ts:187` — "A token lasts about a day"; `tvdb.ts:13` and design §5.3
   say about a month, which is what the reactive-rather-than-up-front argument
   rests on. No behaviour depends on either number; the sentence is the one a
   future implementer would read first.
2. **`ResultsTable.tsx:96`** — the doc comment on `onLookUp` still reads "Look
   one file up on themoviedb.org." Stale for the same reason as the tooltip in
   I2; listed separately because fixing I2 should not leave this behind.
3. **`howToSetUpNaming` (`service.ts:119-136`) never offers TheTVDB.** A person
   with nothing set up, asking about an episode, is told to get a TMDB key or
   set up Sonarr. Neither half is wrong and TheTVDB is a third route that now
   exists. No constructible failure — the advice given does work — so Minor.
4. **The node project's `exclude` replaces vitest's defaults.**
   `vitest.config.ts` sets `exclude: ['tests/dom/**']` on the node project,
   which discards vitest's built-in exclude list (`**/node_modules/**`,
   `**/dist/**`, and the config-file globs). The `include` is
   `tests/**/*.test.ts` and nothing matching lives under those paths today, so
   there is no observed effect — the run is 183 files + 1 skipped as expected.
   Worth `...configDefaults.exclude` if the folder ever gains a fixture tree.
5. **`lookUp`'s `needsLogin: false` (`service.ts:548`) is read by nobody.**
   `grep` over `src` finds no consumer of the flag outside the provider files
   and the two service layers. It is a deliberate statement with no reader; a
   comment or removal, not a defect.
6. **A second `tokenRejected` after the retry has no hint.** `step` retries
   exactly once; if the second reply is also a 401 the user sees "TheTVDB
   turned the token down." with no `hint` and nothing to act on. `tokenRefused()`
   (`tvdb.ts:70-72`) could carry one. Rare, and the message is at least true.
7. **`tokenCache` and `signingIn` are never evicted.** Keyed by provider + key +
   PIN, so a changed credential mints a fresh entry rather than reusing a stale
   one — correct, and verified by `tests/metadata-login.test.ts:369-373` and
   `:462-491`. The superseded entries stay for the life of the process. Bounded
   by the number of distinct keys a person types in one session, so this is a
   note rather than a leak. The ledger's accepted M5 (`tokenKey` ignores
   `credential.url`) remains correct for a service at a fixed address and the
   comment at `service.ts:224-228` records what would force the change.
8. **`isSetUp` asks `ARTWORK_SOURCES` before the metadata registry**
   (`credentials.ts:50-58`). Today `tmdb` is in both and the two branches agree
   (`tmdb-credential` vs `api-key` over the same field), and `tvdb` is in
   neither artwork registry, so nothing is wrong. But the order is load-bearing
   and undocumented: an id shared by both registries whose requirements ever
   diverge would silently take the artwork answer in the naming list too.
9. **Arrivals' `item.choices` credit asymmetry still has no comment.** Task 3's
   re-reviewer cleared it on the grounds that `choices` and `best` always come
   from one provider's answer (`intake/run.ts:1384`) and said it was "worth a
   comment it does not have". It still does not have one. The reasoning is
   correct; the comment is what keeps it correct.
10. **Version numbers are still `0.8.10`** in `package.json:3`,
    `src-tauri/tauri.conf.json:4` and `src-tauri/Cargo.toml:3`. This is
    expected — `git log -- package.json` shows every previous bump landing in
    its own `Release 0.8.x` commit after the feature work — but it is
    outstanding, as is the What's New entry, and both are prerequisites for
    tagging.
11. **Two documented guesses in the TheTVDB provider remain guesses.**
    `certificationFrom`'s `'usa'` country code (`tvdb.ts:137-151`) and
    `composer` in `CREDIT_OF` (`tvdb.ts:166-172`) are inferences the reference
    document does not contain. Both fail safe — a missed country falls through
    to the first rating, an unrecognised `peopleType` is dropped rather than
    misfiled — and both say so in the code. `/content/ratings` and
    `/people/types` would settle them. Recorded, not a blocker.

---

## What I checked and found correct

These are the places the brief asked about where I found nothing wrong, listed
because "I looked and it holds" is the useful half of a last gate.

**Every `MetadataSession` gets the sign-in.** There are six construction sites —
`App.tsx:514`, `BulkMetadataDialog.tsx:144`, `MetadataDialog.tsx:475`,
`tauri.ts:1031`, `tauri.ts:1844`, `intake/run.ts:589`, `:1327`, `:1422` — and
every one of them goes through `metadataSession`, which is the only thing that
builds a `Talking`. There is no second path to a provider. `talkingTo`
(`service.ts:353`) is reached by `ask`, `fillIn` and `tellTheLibrary` alike, so
search, each `also` lookup, `details`, `enrich` and the rescan write all carry a
token. `tauri.ts:1844` builds a *new session per file* inside the batch loop,
which is exactly the case the module-level cache exists for: file 1 pays the
401 and the login, files 2..N read the token out of `tokenCache`. Verified by
reading, and `tests/metadata-login.test.ts:355-359` pins it across sessions.

**The default settings are unchanged for an existing user, and `withDefaults`
does nothing new.** The only change to `defaults.ts` is two empty strings
(`tvdbApiKey`, `tvdbPin`) added to `DEFAULT_SETTINGS`. `namingOrder` stays
`['tmdb']`. The `metadataProviders` → `namingOrder` migration at
`defaults.ts:272-287` runs on every load but is already guarded on
`partial.namingOrder == null`, and — this is the part I went looking for — its
registry is the frozen literal `['radarr', 'sonarr', 'tmdb']` with a comment
saying in terms that a fourth provider must not change how an old save
upgrades. It does not. An existing installation upgrades to
`isSetUp('tvdb') === false`, so TheTVDB is absent from `askable()`, never
asked, and never credited. No migration is needed and none was added, correctly.

**`askOrder` returning an empty list for one kind is handled where it matters.**
`lookUp` (`service.ts:500-507`) answers with "Nothing is set up to look this
up." plus the remedy; `BulkMetadataDialog.tsx:237` splits the message by kind;
`tauri.ts:244` and `:1834` both gate per kind, so neither the artwork identify
nor the automatic repair lookup can reach a provider that cannot answer. The
three sites that do not are I2.

**A TV-only provider cannot reach the film paths.** For a `kind: 'movie'` query
with `tvdb` in `namingOrder`, `askOrder` filters it out of both `asking` and the
`unfinished` sweep at `service.ts:530-535`, so a ticked-but-keyless TheTVDB
produces no "No TheTVDB key." noise on a film lookup, and a set-up one is never
asked about a film. `preferred(kind, …)` in `tellTheLibrary` is additionally
narrowed to `radarr`/`sonarr` by id. `withCredits` (`service.ts:619-651`)
returns early on `match.tmdbId == null`, so a TheTVDB match is not sent round to
TMDB for credits — correct, since TheTVDB supplies its own from
`/series/{id}/extended`.

**Nothing stages or replicates the artwork ladder in its own control flow.**
This was the previous feature's whole-branch Critical and I went straight at it.
`library-artwork.ts:519-545` holds the fix from that review — one
`picker.stage` call, `identify` handed to the ladder as a means rather than an
answer, with the reasoning written out — and it is intact. `intake/run.ts:664`
builds one `artworkFinder` per run and `artworkFor` calls `find` once per item.
`tauri.ts:1065-1072` calls `posters.stage` once. `artworkForSelection` calls
`oneFileInTheRun` once per file. There is exactly one walk of
`settings.artworkOrder` in the codebase, at `artwork-source.ts:493`.

**The new skip cannot change a result, only a cost.** `isSetUp(id, settings)` at
`artwork-source.ts:552` sits below the `deps.providers.find` guard and above
both `whoThisIs()` and the provider call. A rung that is not set up could never
have produced a picture — `tmdbImages.ask` returns `[]` on
`readCredential(...) === undefined` — so skipping it changes nothing but the
round trip, and because the skip is above the `identified` memo, a later rung
that *is* set up still gets its lookup. I walked `['tmdb', 'apple']` with no
TMDB key by hand: before, two rungs and one wasted lookup; after, one rung and
the same Apple picture. The `ArtworkProvider.id` tightening to
`ArtworkSourceId` (`artwork-source.ts:143-155`) closes the hole that made the
skip dangerous — an unregistered id would have answered "not set up" and been
listed, switched on and never asked. That is now a compile error.

**The opener widening is appropriate and nothing depended on the old
behaviour.** `opener:allow-default-urls` supplies the `http://*` and `https://*`
URL scope that `is_url_allowed` reads; without it `opener:allow-open-url`
granted a command that refused everything. The app has exactly three anchors —
`AboutDialog.tsx:105` (`RELEASES_URL`), `WhatsNewDialog.tsx:80`
(`releaseUrl(version)`) and `TvdbCredit.tsx:50` (a literal) — all of them
app-constructed, none of them built from file paths, settings or service
replies. There is no `dangerouslySetInnerHTML` anywhere in the renderer, so
service-supplied text cannot become an anchor. Nothing in the codebase was
written against links being dead. The grant is the minimum that makes the three
links work.

**CI.** The `check` job runs `npm ci && npm run typecheck && npm test` on
`ubuntu-latest` / `node-version: 22`, with no ffmpeg; every ffmpeg-dependent
suite already skips itself, and all four local commands pass. `jsdom@31.3.0`
declares `engines: ^22.22.2 || ^24.15.0 || >=26.0.0`; `package.json` has no
`engines` field and there is no `.npmrc`, so `engine-strict` is false and a
mismatch warns rather than fails — and `setup-node` with `node-version: 22`
resolves to the newest 22.x, which satisfies it. `package-lock.json` carries all
four new dev dependencies (+567 lines), so `npm ci` is reproducible.
`tsconfig.web.json` now includes `tests/dom/**/*` and `tsconfig.node.json`
excludes `tests/dom`, and `tests/test-projects.test.ts` holds both globs and
both config files to agreeing that the folder is what decides — which is the
right guard, given the controller's own note that fixing this the obvious way
left a `.ts` file under `tests/dom` running in neither project. I found nothing
that would fail in CI and not here.
