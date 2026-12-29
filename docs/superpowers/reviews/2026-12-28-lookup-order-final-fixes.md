# Final fix pass — lookup order setting, whole-branch review

**Date:** 2026-12-28 · **Base:** `b35b189` · **Head:** `8bcb9dd` · branch `main`

All nine findings are fixed. Four gates green on the final tree:
`npm run typecheck`, `npx vitest run` (179 files, 1 skipped, **2718 passed**),
`npm run renderer:build`, `cd src-tauri && cargo check`.

## Commits

| SHA | Subject |
|---|---|
| `c05ab74` | Let the ladder ask who a file is, instead of the run deciding for it |
| `f6fac64` | Give both saved orders one policy, and stop the editor deleting ids |
| `2436a09` | Stop the artwork copy asserting an order, and settle on one name for one service |
| `8bcb9dd` | Tell each state the truth about what it is missing |

---

## Important 1 + 2 — the bulk run replicated the ladder's order (`c05ab74`)

Fixed as ruled: `identify` is threaded **into** the ladder, not kept in front of it.

`ArtworkRequest` (`src/shared/plex/artwork-source.ts`) gains

```ts
identify?: () => Promise<MetadataMatch | undefined>
```

and `find()` holds a memoised `whoThisIs()` — `known` seeded from `request.match`,
`identified` seeded from whether that is set — called lazily at the one place a
provider rung needs a title. A throw is the same answer as `undefined`, and the
flag (rather than a null check) means "nobody could say" also stops the second
service rung asking again.

`LibraryArtworkRequest` gains the same optional and `stage()` passes it to
`find()`. `oneFileInTheRun` now makes **one** `stage()` call, handing over
`identify ? () => identify(file) : undefined`. The old withhold/lookup/retry
sequence is gone, and with it the comment "The neighbours had nothing."

Consequences, as the ruling predicted:

* **Demotion is honoured.** `['apple','neighbours','tmdb']` now asks Apple
  first and never reads the folder.
* **Important 2 falls out for free.** `['neighbours']` reaches no rung that
  needs a title, so `identify` is never called — zero round trips.
* **The economy is kept and is now conditional on the setting.** Under the
  default order a season whose neighbour answers performs **zero** identify
  calls; that is pinned by count, in two tests, at both levels.

Unchanged, as required: nothing throws; the scan cache, `heldPictures` and
`READ_CAP` are untouched; `settings.artwork === false` still short-circuits
above everything (pinned: `still asks nobody with the artwork switch off`).

The two callers that already had a match — `bridge/tauri.ts` (single-file
repair) and `intake/run.ts` (Arrivals) — needed no change; `match` still wins
over `identify` and is pinned by `never looks anybody up when the match is
already in hand`.

### Tests added

`tests/artwork-source.test.ts` → `describe('finding out who this file is')`, 8 cases:
no lookup when the neighbours answer under the shipped order (counted);
a lookup when a service is put first, with the folder never listed; **one**
lookup however many service rungs the order holds; **no** lookup when no rung
needs a title; no second ask after an unsure answer; a throwing lookup treated
as "nobody knows" with the walk carrying on; no lookup when the match is in
hand; no lookup with the switch off.

`tests/artwork-bulk.test.ts`:
* `takes the picture from whichever source the order puts first` (ffmpeg-gated)
  — one folder, two orders. Default: `from` is the neighbour, `identify` called
  **zero** times, no HTTP. Demoted: `from` is `tv.apple.com`, `identify` called
  once, Apple's search URL in the conversation.
* `looks nobody up when the order has no service left in it` (no ffmpeg) —
  three lone films under `['neighbours']`, three `nothing-found`, zero lookups,
  zero requests.

### Mutation evidence

| Mutation | Result |
|---|---|
| `await whoThisIs()` moved above the walk (eager) | ✗ `does not look anybody up when the neighbours answer first`, ✗ `asks nobody at all when no rung left in the order needs a title` |
| `identified = true` removed from `whoThisIs` (memo gone) | ✗ `looks the file up once however many services the order holds`, ✗ `does not ask again after nobody could say who this is` |
| `if (true \|\| !request.identify) return undefined` (identify ignored) | ✗ 4 tests incl. `looks the file up when a service is put ahead of the neighbours` |
| `identify: request.identify` dropped from `stage()`'s `find()` call | ✗ 5 tests incl. `takes the picture from whichever source the order puts first` |
| `if (identify) await identify(file)` added before `stage()` in `oneFileInTheRun` | ✗ 6 tests incl. `looks nobody up when the order has no service left in it` |

Each restored by editing back; verified `diff` against pre-mutation copies in
the scratchpad reported **identical**, and the suite green again. No
`git checkout --` was used.

---

## Minor 3 — `namingOrder` hardened the same way as `artworkOrder` (`f6fac64`)

New `savedOrder(value: unknown): string[]` in `src/shared/metadata/order.ts` —
not an array means no order; non-string entries are not ids and are dropped.
One policy, read by all four places: `artwork-source.ts` `find()` (replacing
its local cast), `service.ts` `askable()` and `lookUp()`'s `unfinished` filter,
and `SourceOrderList.tsx`.

Tests: `tests/lookup-order.test.ts` → `describe('an order saved as something
that is not a list')`, over the same five inputs the artwork test uses
(`undefined | null | 'tmdb' | 7 | {0:'tmdb'}`), asserting `askable` does not
throw, returns `[]`, and `anythingAskable` is false — plus the mixed-list case.

Mutation: `for (const id of settings.namingOrder)` restored in `askable` →
✗ 4 of the 5 cases (`'tmdb'` alone survives, since iterating a string yields
characters that match no provider; `savedOrder('tmdb')` pins that one).

## Minor 4 — artwork copy that stated the old fixed order (`2436a09`)

All seven places:

| Where | Was | Now |
|---|---|---|
| `App.tsx` Give artwork hint | "from the files beside it, and online for the ones with nobody beside them" | "from wherever Settings → Metadata says to look" |
| `App.tsx` gate comment | "the ladder reaches Apple first and Apple asks for none" | which sources are asked is the list under Settings → Metadata, and two of the three need nothing |
| `types.ts` `artworkShape` | "the copy is tried first" | where the copy sits is `artworkOrder`'s to say |
| `library-artwork.ts:6-13` | "Where the ladder starts" | "Which folder the neighbour rung reads" |
| `library-artwork.ts:407-415` | "asked only of the files their neighbours could not answer for" | "asked only when the ladder needs to know" |
| `library-artwork.ts:506` | "The neighbours had nothing." | gone with the two-phase split |
| `SettingsPanel.tsx` artwork hint | "the others are for where there is nothing to copy" | "the catalogues can answer for a file with nothing beside it to copy" |
| `bridge/tauri.ts:1016-19` | "comes from Apple and wants none of them" | whether a match is wanted at all is `artworkOrder`'s business |

Pinned by `no longer states the artwork order anywhere it used to` in
`tests/lookup-order-ui.test.ts`. Mutation: all eight strings reverted →
✗ that test (and its two siblings for Minor 6).

## Minor 5 — the editor no longer deletes ids it has no row for (`f6fac64`)

`SourceOrderList` now keeps two lists: `order` (everything saved, deduped,
unknown ids included) and `asked` (`order` filtered to the ids with a row).
Every edit returns a derivative of `order`: untick filters it, tick calls
`placeInOrder(order, …)`, and a move exchanges the two ids **where they sit in
`order`**, so an unknown id between two rows keeps its slot rather than being
carried along. Duplicates are still collapsed.

Pinned by `edits the saved order, not the rows it can draw` and `reads a saved
order that is not a list through the same guard both walks use`. Mutation:
all three edit paths reverted to the `asked`-derived forms → ✗ both, plus
✗ `places a ticked source with placeInOrder`.

## Minor 6 — one service, one name (`2436a09`)

`tmdb.name` is now `'themoviedb.org'`, matching the key field label and the
artwork row; the naming row's "Paste a key in the field above" now points at a
field carrying the same name. The provider name reaches refusal text, so three
assertions and two comments in `tests/metadata-service.test.ts` moved with it
("themoviedb.org found nothing").

`ARTWORK_SOURCES.tmdb.hint` was "Needs a themoviedb.org key or token." — what it
requires, duplicating the "Switched on, but not set up" notice rendered right
beneath it. Now "A poster or a backdrop for almost anything, including what
Apple has never heard of.", which is the house rule the other two hints follow.

Pinned by `calls themoviedb.org the same thing in both lists and on the key
field` and `says what the artwork row is good for rather than what it needs`.

## Minor 7 — the tick clause is conditional (`8bcb9dd`)

New `howToSetUpNaming(settings, 'movie' | 'tv' | 'either')` in `service.ts`
returns the *remedy* sentence only; each caller keeps its own lead, because
"Nothing is set up to look episodes up" and "…to work out which film or
episode a file is" are different sentences about different screens.

Each half carries "and tick it in the naming list" only when the thing it names
is not already in `namingOrder`. On a fresh install (`['tmdb']`) the key half
drops the clause; somebody holding an unticked key still gets it.

Seven call sites converted: `service.ts` `lookUp`, `App.tsx` ×4 (the two the
review named, the Arrivals `lookUpHint`, **and** the artwork-report banner at
`App.tsx:1729`, which had the same defect in different words — "paste a
themoviedb.org key" with no tick advice; flagged here as the one place I went
slightly beyond the listed set), `MetadataDialog.tsx`, `BulkMetadataDialog.tsx`,
`bridge/tauri.ts`. No source file outside `service.ts` contains the phrase any more.

Tests: `describe('what the hints tell each state to do')` — seven cases over
the real function: the fresh-install state, held-but-unticked, unticked
manager, ticked manager (address only), kind-specific naming, a length bound
(<220 chars in the worst state, down from 260), and a non-list order.
Plus `builds the remedy in one place, and nowhere writes its own` and
`keeps each screen's own lead sentence` for the call sites.

Mutation A (uniform wording restored, both halves): ✗ `does not tell a fresh
install to tick what is already ticked`, ✗ `asks only for the address when the
service is already in the list`. Mutation B+C+D (never say tick / always name
both managers / drop `savedOrder`): ✗ 5 tests.

## Minor 8 — tests that could not catch what their names claimed (`f6fac64`)

* `tests/metadata-ask-order.test.ts` `asks the database once, for the kind that
  was guessed` **deleted**. "For the kind that was guessed" cannot fail —
  `tmdb.kinds` is `['movie','tv']` — and one input entry leaves nothing for
  "once" to bite on; both halves are pinned at `:32-34` and `:40-42`.
* `tests/lookup-order-ui.test.ts`: the `is switched on under Metadata` count
  is re-homed into `tells each of them where it is switched on now instead`;
  `no longer offers a switch for Radarr or Sonarr under Services` keeps only
  the assertion its name describes.

## Minor 9 — `namingOrder: null` no longer loses a configured Radarr (`f6fac64`)

`withDefaults`' guard is now `partial.namingOrder == null`. The merge above it
already declines a saved null, so such a file arrived with the key present and
no order in it, skipped the migration, and fell back to `['tmdb']`.

Three migration inputs added to `tests/lookup-order.test.ts`: the null case,
an empty saved set (stays empty — "I fill metadata in myself" is a supported
position, not a broken setting), and a set with a duplicate and an unknown id
(`['tmdb','radarr','tmdb','thetvdb']` → `['radarr','tmdb','thetvdb']`).

Mutation: guard reverted to `=== undefined` → ✗ the null case. Separately,
`wasASet.length > 0` added and the migration's filter narrowed to known ids →
✗ the empty case and ✗ the duplicate/unknown case.

---

## Constraints honoured

* No jsdom, no testing-library; every renderer assertion reads the `.tsx` as
  whitespace-normalised text, matching substrings and never line breaks.
  (One quirk worth knowing: the Give artwork hint is written with `\u2192`
  escapes in the source, so the assertion matches the escape, with a comment
  saying so.)
* Every test that shells out to ffmpeg sits behind `it.skipIf(!enabled)`; the
  one new ffmpeg test does, and the other two new bulk/ladder tests need none.
* Nothing was written to `/Volumes/MEDIA`.
* No previous product name anywhere; no AI attribution on any commit.
* `npx prettier --write` was not run.

## Concerns

* **`tmdb.name` reaches user-visible refusal text.** Renaming "The Movie
  Database" to "themoviedb.org" changes job-log and dialog wording for anyone
  whose lookup fails. That is the point of Minor 6, but it is a visible string
  change beyond Settings and worth the owner knowing.
* **Minor 5 is pinned by source-text assertions, not behaviour.** The no-jsdom
  rule leaves no way to render the control and click it, so the tests assert
  the two-list shape in the source. They bite on the exact defect, but a future
  rewrite that keeps the behaviour and changes the expressions will go red for
  the wrong reason.
* **`howToSetUpNaming(settings, 'either')` names both managers** and includes
  the tick clause if *either* is unticked. Where one is already ticked and the
  other is not, that over-instructs slightly; the alternative — omitting it and
  stranding somebody who picks the unticked one — seemed worse.

---

# Addendum — re-review follow-ups (`ad304ab`)

Four one-liners from the re-review, one of them a regression this wave
introduced. Gates re-run on `ad304ab`: typecheck clean, **2719 passed**
(179 files, 1 skipped), renderer:build clean, `cargo check` clean.

## 1. The tmdb artwork hint was the only copy an unticked row could show

My Minor 6 fix removed "Needs a themoviedb.org key or token." as a duplicate of
the "Switched on, but not set up" notice. It was not a duplicate: that notice
is rendered inside `asked.map` in `SourceOrderList.tsx` and never inside
`notAsked.map`, so a row sitting under **Not asked** had no other copy. Somebody
with no key read what the source is good for, ticked it, and learned about the
key afterwards.

Took the smaller of the two offered fixes — the hint, not the notice:

```ts
hint: 'A poster or a backdrop for almost anything, including what Apple has never heard of. Needs a key.'
```

What it is good for first, as the house rule has it; the key second, because
this is the copy read *before* ticking.

## 2. The test whose name outran its assertion

`says what the artwork row is good for rather than what it needs` asserted only
the absence of one old string, so deleting or emptying the hint left it green.
Renamed to `says what the artwork row is good for, and only then what it needs`
and rewritten to read `ARTWORK_SOURCES.tmdb.hint` directly: it must *start* with
the "good for" clause, must mention a key, must not be empty, and every row of
the registry must have a hint of real length. It also pins the premise — the
`Not asked` branch of the control carries no "Switched on, but not set up".

**Mutation evidence** (the three the re-review named or implied):

| Mutation | Result |
|---|---|
| `hint: ''` | ✗ `says what the artwork row is good for, and only then what it needs` |
| hint back to "good for" only, no key — i.e. the regression itself | ✗ same test |
| hint back to `'Needs a themoviedb.org key or token.'` — the other half missing | ✗ same test |

All three used to leave the old assertion green.

## 3. Disabled and silent while the settings load

`App.tsx:1590` went from a constant string to `settings ? … : undefined`, so
the Metadata-lookup menu item was disabled with no `disabledHint` during the
load; `App.tsx:2111` kept the tooltip "Look up metadata" on a button that was
disabled. Both now fall back to `'Still reading your settings'`.

Pinned by a new test, `always has something to say about a control it has
disabled`. Mutation: both fallbacks reverted (`: undefined` and
`: 'Look up metadata'`) → ✗ that test.

## 4. The last survivor of the Minor 4 sweep

`src/shared/defaults.ts:116`, the comment on `artworkShape`'s default, still
said "the neighbour copy runs first and keeps whatever shape the neighbours
already have". Now "a copy from next door keeps whatever shape that neighbour
has **wherever the order puts it**". Folded into `no longer states the artwork
order anywhere it used to`, which also asserts that `:121` — "Neighbours first
because copying what is already beside the file…" — is **kept**, since it
correctly describes the default value it sits on.

Mutation: the old sentence restored → ✗ that test.

## Not changed, per the coordinator's ruling

* `whoThisIs()` firing on a provider rung being *reached* rather than *usable*
  (`['neighbours','tmdb']` with no key can still cost a lookup).
* Somebody holding an unticked tmdb key still being told to paste one.
