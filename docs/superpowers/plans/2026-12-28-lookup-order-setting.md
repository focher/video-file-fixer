# Two Settable Lookup Orders Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the two hard-coded lookup orders — which service names a file, and where its picture comes from — out of the code and into two reorderable, prunable lists in Settings.

**Architecture:** Two ordered `string[]` settings, `namingOrder` and `artworkOrder`, are the single source of truth for both order and inclusion. The registry's `matchesByPath` sort is deleted from `preferred` and `askOrder`, and survives only as the rule for where a newly ticked source lands. The artwork walk becomes one pass over `artworkOrder` with a documented branch for the folder-scan rung, which is a genuinely different act from asking a web service.

**Tech Stack:** TypeScript, React 18, Vitest (node environment), Tauri 2.

**Spec:** `docs/superpowers/specs/2026-12-28-lookup-order-setting-design.md`

## Global Constraints

- **`withDefaults` runs on every load.** A migration must be of the form "new key absent, old key present → derive", never "re-sort what is there", which would run forever and make the new setting unusable.
- **Two independently edited lists must be two settings keys.** `settings-writes.ts` numbers in-flight writes per key; one key for both lists loses edits.
- **Provider and source ids are stable and never renamed once shipped** (`providers/types.ts:144`).
- **Nothing in the artwork ladder throws.** No network, no key, a service that is down, bytes that arrived empty — every one of them is "no picture, carry on". A picture is never worth failing a repair over.
- **The test suite has no jsdom and no testing-library.** Renderer assertions are made by reading the `.tsx` as text and matching it; the idiom is `tests/lookup-kind.test.ts:36-38` (`fileURLToPath(new URL('../src/renderer/src/components/X.tsx', import.meta.url))`, then `readFileSync`).
- **CI has no ffmpeg; this machine has it.** Any test that shells out to ffmpeg sits behind `it.skipIf(!enabled)` or the suite is green locally and red on the release build.
- **Never reference the previous product name** in code, comments, commit messages or copy.
- **Never write to `/Volumes/MEDIA`.** Read-only, as test source files.
- **Gates, all four, before each task is called done:** `npm run typecheck`, `npx vitest run`, `npm run renderer:build`, `cd src-tauri && cargo check`.
- **Commits carry no AI attribution.** No `Co-Authored-By`, no generated-with trailer.

## Review Focus

Five conditions the design implies that no task's happy path exercises. Each has its test placed in the task that owns the code.

1. **A saved order naming an id that does not exist** — hand-edited settings, or a source removed in a later build. It is skipped; the rest of the ladder still runs. (Tasks 2 and 3)
2. **A saved order containing the same id twice** — the write ledger plus a fast hand can produce it. It is asked once, not twice. (Tasks 2 and 3)
3. **`artworkOrder` without `neighbours`, with `artwork: true`** — the folder scan must not run at all: no folder read, no `READ_CAP`, no held pictures. Demoting the rung is the feature; leaving the scan running under it is the bug. (Task 3)
4. **Ticking a source already in the list** — must not duplicate it or move it. (Task 1)
5. **`artwork: false` with a non-empty `artworkOrder`** — still no artwork and still no folder read; the master switch outranks the list. (Task 3)

---

### Task 1: The two settings, the migration, and the placement rule

The settings shape changes and every reader is ported mechanically. **No behaviour changes in this task** — the registry sorts stay exactly where they are, so the suite proves the port was faithful before anything is built on it.

**Files:**
- Modify: `src/shared/types.ts:835-843` (replace `metadataProviders` with `namingOrder`; add `artworkOrder` near `artworkShape`)
- Modify: `src/shared/defaults.ts:166` (defaults), `:191-230` (the migration, beside the four already there)
- Create: `src/shared/metadata/order.ts`
- Modify: `src/shared/metadata/service.ts:93`, `:282`
- Modify: `src/renderer/src/components/SettingsPanel.tsx:561-562`, `:583`, `:596`
- Test: `tests/lookup-order.test.ts` (new), `tests/settings-defaults.test.ts`
- Test fixtures to port: `tests/metadata-service.test.ts`, `tests/metadata-ask-order.test.ts`, `tests/intake-refusals.test.ts`, `tests/intake-ask.test.ts`, `tests/intake-choices.test.ts`, `tests/intake-run.test.ts`, `tests/intake-progress-rounds.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `AppSettings.namingOrder: string[]`, default `['tmdb']`
  - `AppSettings.artworkOrder: string[]`, default `['neighbours', 'apple', 'tmdb']`
  - `AppSettings.metadataProviders` — **removed**
  - `export function placeInOrder(list: readonly string[], id: string, registry: readonly string[]): string[]` in `src/shared/metadata/order.ts`

- [ ] **Step 1: Write the failing tests** in `tests/lookup-order.test.ts`

```ts
describe('placeInOrder', () => {
  const REGISTRY = ['radarr', 'sonarr', 'tmdb']

  it('puts a newly ticked service where the registry would have put it', () => {
    expect(placeInOrder(['tmdb'], 'radarr', REGISTRY)).toEqual(['radarr', 'tmdb'])
  })

  it('reaches the same list from the other direction', () => {
    expect(placeInOrder(['radarr'], 'tmdb', REGISTRY)).toEqual(['radarr', 'tmdb'])
  })

  it('leaves a source already in the list exactly where it is', () => {
    expect(placeInOrder(['tmdb', 'radarr'], 'radarr', REGISTRY)).toEqual(['tmdb', 'radarr'])
  })

  it('keeps an order the registry disagrees with, around the new entry', () => {
    expect(placeInOrder(['tmdb', 'sonarr'], 'radarr', REGISTRY)).toEqual(['tmdb', 'radarr', 'sonarr'])
  })
})

describe('the upgrade from the old enabled-set setting', () => {
  it('reads a saved set in the order it effectively had', () => {
    const settings = withDefaults({ metadataProviders: ['tmdb', 'radarr'] } as never)
    expect(settings.namingOrder).toEqual(['radarr', 'tmdb'])
  })

  it('uses a saved order verbatim and ignores the old key', () => {
    const settings = withDefaults({
      namingOrder: ['tmdb', 'radarr'],
      metadataProviders: ['radarr']
    } as never)
    expect(settings.namingOrder).toEqual(['tmdb', 'radarr'])
  })

  it('gives a fresh install the default', () => {
    expect(withDefaults(undefined).namingOrder).toEqual(['tmdb'])
    expect(withDefaults(undefined).artworkOrder).toEqual(['neighbours', 'apple', 'tmdb'])
  })
})
```

The fourth `placeInOrder` case is the one that decides the algorithm, and it
rules out the obvious reading. Placement is **before the entry the registry
ranks nearest after `id`** — not before the *first* such entry, and not a
re-sort. On `['tmdb','sonarr']` the first entry ranked after `radarr` is
`tmdb`, which would put radarr at the head and throw away a deliberate
TMDB-first choice; the nearest is `sonarr`, which keeps that choice and still
places radarr sensibly. An id the registry has never heard of goes last.

`as never` is the house idiom for handing `withDefaults` a key that is no
longer on `AppSettings`; seven existing tests in `tests/settings-defaults.test.ts`
do exactly this.

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/lookup-order.test.ts`
Expected: FAIL — `placeInOrder` is not exported, `namingOrder` is not a property.

- [ ] **Step 3: Add the settings fields**

In `src/shared/types.ts`, replace `metadataProviders: string[]` with `namingOrder: string[]` and add `artworkOrder: string[]` beside `artworkShape`. Write each one's doc comment to say that **position means when it is asked and membership means whether it is asked at all** — the old comment said the opposite, and this is the one place that records the change.

In `src/shared/defaults.ts`, `namingOrder: ['tmdb']` and `artworkOrder: ['neighbours', 'apple', 'tmdb']`.

- [ ] **Step 4: Implement `placeInOrder` in `src/shared/metadata/order.ts`**

A new file, because both lists use it and neither the metadata registry nor the artwork ladder should own a rule the other depends on. It knows nothing about providers — it takes the registry order as an argument.

- [ ] **Step 5: Add the migration to `withDefaults`**

Beside the four already there, in the same style, with a comment saying why the key was renamed rather than reused: the old order was never read, so a saved `['tmdb','radarr']` would silently invert on upgrade. Derive only when `namingOrder` is absent from the saved partial.

- [ ] **Step 6: Port every reader, changing no behaviour**

`service.ts:93` and `:282`, and `SettingsPanel.tsx:561-562`/`:583`/`:596`. `setProvider` switches from append to `placeInOrder`. The registry sorts in `providers/index.ts` are **not touched in this task**.

- [ ] **Step 7: Port the test fixtures**

Seven test files build `metadataProviders` fixtures. Rename the key. Their assertions must not change — if one does, the port was not faithful and that is the finding.

- [ ] **Step 8: Run the gates**

Run: `npm run typecheck && npx vitest run && npm run renderer:build && (cd src-tauri && cargo check)`
Expected: all clean; the whole suite green with every pre-existing assertion intact.

- [ ] **Step 9: Commit**

```bash
git add -u && git add src/shared/metadata/order.ts tests/lookup-order.test.ts
git commit -m "Give the saved service list an order, without yet reading it"
```

---

### Task 2: The naming order becomes the user's

**Files:**
- Modify: `src/shared/metadata/providers/index.ts:33-67` (`preferred`, `askOrder`)
- Modify: `src/shared/metadata/service.ts:90-98` (`askable`)
- Test: `tests/metadata-ask-order.test.ts`

**Interfaces:**
- Consumes: `AppSettings.namingOrder` (Task 1).
- Produces: `askable`, `preferred` and `askOrder` all return providers in the user's saved order. `askOrder` keeps its filter signature `(guess: MetadataKind, enabled: readonly string[]) => MetadataProvider[]`.

- [ ] **Step 1: Write the failing tests** in `tests/metadata-ask-order.test.ts`

Rewrite the two order assertions at lines 16-24 — they currently pin the sort being deleted — and add the rest:

```ts
it('asks in the order that was set, not the order the registry prefers', () => {
  expect(askOrder('movie', ['tmdb', 'radarr', 'sonarr']).map((p) => p.id))
    .toEqual(['tmdb', 'radarr', 'sonarr'])
})

it('asks the other way round when that is the order that was set', () => {
  expect(askOrder('tv', ['sonarr', 'tmdb']).map((p) => p.id)).toEqual(['sonarr', 'tmdb'])
})

it('still asks a service that identifies by path about a file read as the other kind', () => {
  expect(askOrder('movie', ['sonarr', 'tmdb']).map((p) => p.id)).toEqual(['sonarr', 'tmdb'])
})

it('still asks the database only about the kind that was guessed', () => {
  expect(askOrder('tv', ['tmdb', 'radarr']).map((p) => p.id)).toEqual(['radarr'])
})

it('skips an id no provider answers to', () => {
  expect(askOrder('movie', ['thetvdb', 'tmdb']).map((p) => p.id)).toEqual(['tmdb'])
})

it('asks a service named twice only once', () => {
  expect(askOrder('movie', ['tmdb', 'tmdb']).map((p) => p.id)).toEqual(['tmdb'])
})

it('treats an emptied list as a deliberate choice rather than a broken setting', () => {
  expect(askOrder('movie', []).map((p) => p.id)).toEqual([])
  expect(anythingAskable({ ...DEFAULT_SETTINGS, namingOrder: [] }, 'movie')).toBe(false)
})
```

Nothing can empty the list today — `setProvider` is only wired for Radarr and
Sonarr, so `tmdb` is always in there — and Task 4 makes every source removable.
"I fill metadata in myself" is a position the app already supports and says so,
so this gets no guard; the last test is what keeps it from acquiring one by
accident.

And for `askable`, against a settings object with `namingOrder: ['tmdb', 'radarr']` and both credentialled:

```ts
it('offers the services in the order they were set', () => {
  expect(askable(SETTINGS)).toEqual(['tmdb', 'radarr'])
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/metadata-ask-order.test.ts`
Expected: FAIL — the registry sort still forces `radarr`/`sonarr` to the front.

- [ ] **Step 3: Rewrite `askable`**

It currently filters `METADATA_PROVIDERS`, which returns registry order whatever is saved. Iterate `settings.namingOrder` instead, resolving each id through `metadataProviderById`, dropping ids that resolve to nothing and ids already seen. Keep its second job unchanged: a service switched on but missing its address or key is dropped here.

- [ ] **Step 4: Delete the sorts in `preferred` and `askOrder`**

Both return the providers in the order of the `enabled` argument. `askOrder` keeps its filter — a service that identifies by path is asked about a file even when the guessed kind is not its kind, because the guess came out of a file name and may be wrong.

Rewrite both doc comments. The current ones explain a sort that no longer exists, and `askOrder`'s must now record what was given up and why: a flat list cannot encode a kind-dependent order, so a user running both Radarr and Sonarr pays one wasted round trip on a kind mismatch rather than have a second opinion about order live in the registry.

- [ ] **Step 5: Run the gates**

Run: `npm run typecheck && npx vitest run && npm run renderer:build && (cd src-tauri && cargo check)`
Expected: all clean.

- [ ] **Step 6: Commit**

```bash
git add -u
git commit -m "Ask the naming services in the order that was set"
```

---

### Task 3: The artwork ladder reads its order

**Files:**
- Modify: `src/shared/plex/artwork-source.ts:103-117` (`ArtworkProvider`), `:412-430` (`find`)
- Modify: `src/shared/plex/artwork-providers.ts:28-82`, `src/shared/metadata/apple-artwork.ts:1-10`
- Create: `src/shared/plex/artwork-order.ts`
- Test: `tests/artwork-source.test.ts`, `tests/artwork-providers.test.ts`

**Interfaces:**
- Consumes: `AppSettings.artworkOrder` (Task 1).
- Produces:
  - `ArtworkProvider` gains `readonly id: string` beside its existing `readonly name: string`. `name` stays the human string that completes "Took the artwork from …".
  - `src/shared/plex/artwork-order.ts` exports `ARTWORK_SOURCES: Record<ArtworkSourceId, { name: string; hint: string; needs: 'nothing' | 'tmdb-credential' }>` and `type ArtworkSourceId = 'neighbours' | 'apple' | 'tmdb'`, plus `ARTWORK_SOURCE_ORDER: readonly ArtworkSourceId[]` — the registry order `placeInOrder` is given for this list.
  - `appleImages` gets `id: 'apple'`; `tmdbImages` gets `id: 'tmdb'`.

A `Record` keyed by the id union rather than an array, so a fourth source is a TS2741 until it has been given a name and a hint — the discipline `PLAN_FIELDS` already uses in `runner.ts`.

- [ ] **Step 1: Write the failing tests** in `tests/artwork-source.test.ts`

Using the file's existing fake host and a pair of stub providers that record whether they were asked, and a folder whose neighbour carries a picture:

```ts
it('asks Apple before the folder next door when that is the order', ...)
  // artworkOrder: ['apple', 'neighbours'] — the answer comes from Apple
it('does not read the folder at all when the neighbour rung is switched off', ...)
  // artworkOrder: ['apple'] — host.list is never called
it('gives nothing when the order is empty', ...)
it('skips an id no source answers to', ...)
  // artworkOrder: ['thetvdb', 'apple'] — Apple answers
it('asks a source named twice only once', ...)
  // artworkOrder: ['apple', 'apple'] — one ask
it('still reads nothing when the artwork switch is off', ...)
  // artwork: false, artworkOrder: ['neighbours', 'apple'] — host.list never called
```

The second and last are the ones that matter most: demoting or removing the neighbour rung is the whole feature, and a folder scan that runs anyway under a switched-off rung is the defect this pins.

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/artwork-source.test.ts`
Expected: FAIL — the walk still runs `sibling` unconditionally and then every injected provider in list order.

- [ ] **Step 3: Create `src/shared/plex/artwork-order.ts`**

The id union, the `Record`, and the registry order. Nothing in it imports a provider: it is the description of the list, read by the ladder and by Settings alike.

- [ ] **Step 4: Add `id` to `ArtworkProvider` and to both providers**

- [ ] **Step 5: Rewrite `find` as one pass over `settings.artworkOrder`**

Keep the `settings.artwork` short-circuit above the loop. For each id, once: `neighbours` runs the existing `sibling` scan and its `bytesOf` lookup exactly as today, cache and `READ_CAP` untouched; any other id is resolved against `deps.providers` by `id` and asked through the existing `fromProvider`; an id matching neither is skipped.

Document the branch where it sits, saying why it is not a wart to be tidied away: a service takes a title and a shape and answers with URLs, and the folder scan takes a directory, a stem, a season and a file to exclude and answers with bytes off disk. Making one interface cover both would make it vaguer for both.

- [ ] **Step 6: Leave `artworkProviders()` returning both services unfiltered**

It keeps returning `[appleImages(fetch), tmdbImages(settings, fetch)]`. Which
are consulted, and in what order, is now the walk's business alone. Rewrite its
doc comment, which currently argues for Apple being first — that argument moves
to the default in `defaults.ts`.

`apple-artwork.ts:7` makes the same claim ("this source is asked first and TMDB
is kept behind it") and gets the same treatment. The entries in
`release-notes.ts` that say "asked first" are **left alone**: they describe what
shipped in those releases and were true then.

- [ ] **Step 7: Run the gates**

Run: `npm run typecheck && npx vitest run && npm run renderer:build && (cd src-tauri && cargo check)`
Expected: all clean.

- [ ] **Step 8: Commit**

```bash
git add -u && git add src/shared/plex/artwork-order.ts
git commit -m "Walk the artwork ladder in the order that was set"
```

---

### Task 4: The ordered list control, and the Settings screen

**Files:**
- Create: `src/renderer/src/components/SourceOrderList.tsx`
- Create: `src/shared/metadata/credentials.ts`
- Modify: `src/shared/metadata/service.ts` (move the credential check out)
- Modify: `src/renderer/src/components/SettingsPanel.tsx` (`MetadataSection`, `ServicesSection`, `ServiceFields`)
- Test: `tests/lookup-order-ui.test.ts` (new)

**Interfaces:**
- Consumes: `placeInOrder` (Task 1), `ARTWORK_SOURCES` / `ARTWORK_SOURCE_ORDER` (Task 3), `METADATA_PROVIDERS` for the naming registry.
- Produces: `export function isSetUp(id: string, settings: AppSettings): boolean` in `src/shared/metadata/credentials.ts`, used by `askable` and by both lists.

- [ ] **Step 1: Write the failing tests** in `tests/lookup-order-ui.test.ts`

Two kinds. Logic, directly:

```ts
it('says a service with no address is not set up', ...)   // isSetUp('radarr', { radarrUrl: '', ... })
it('says Apple is set up with nothing configured', ...)   // isSetUp('apple', DEFAULT_SETTINGS)
it('says the database needs a key, for artwork as well as naming', ...)
```

And source assertions on the `.tsx`, by the `tests/lookup-kind.test.ts:36-38` idiom:

```ts
it('renders both lists in the Metadata section', ...)
  // SettingsPanel.tsx mentions SourceOrderList twice
it('no longer offers a switch for Radarr or Sonarr under Services', ...)
  // the string 'Ask it about files' is gone from the Radarr and Sonarr blocks
it('still offers Bazarr its own switch', ...)
  // 'Look for subtitles here instead' survives
it('gives every row a keyboard route up and down', ...)
  // SourceOrderList.tsx carries aria-labels for both move buttons
```

The third is the distinction worth pinning: Bazarr's switch is `subtitleProvider` and has nothing to do with either list, so the merge must not take it.

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/lookup-order-ui.test.ts`
Expected: FAIL — neither file exists.

- [ ] **Step 3: Extract `isSetUp` into `src/shared/metadata/credentials.ts`**

`askable` currently makes this judgement inline at `service.ts:93-97`. Move it out and have `askable` call it, so the renderer can ask the same question of both lists rather than a second copy drifting from it. Extend it to the artwork ids: `neighbours` and `apple` need nothing; `tmdb` needs `tmdbCredential`.

- [ ] **Step 4: Build `SourceOrderList`**

Props: the ordered ids, the full registry in placement order, a per-id `{ name, hint, setUp }` lookup, and `onChange(ids: string[])`. It renders the ordered entries as rows — checkbox, name, hint, ▲ and ▼ — then a "not asked" group of the unchecked ones. Unchecking removes; checking calls `placeInOrder`. Both move buttons carry an aria-label naming the source and the direction; the first row's ▲ and the last row's ▼ are disabled.

A row whose source is checked but not set up carries an inline line saying so and naming where to set it — `tmdb` points at the key field above, `radarr` and `sonarr` at Services.

- [ ] **Step 5: Put both lists in `MetadataSection`**

Naming first, then artwork under the master switch and the shape select. Each gets a `Field` label and hint in the house voice: what the list decides, not what a list is.

- [ ] **Step 6: Take the toggles out of Services**

`ServiceFields`' `enabled`/`onEnabled` become optional and are not passed for Radarr or Sonarr; Bazarr keeps its own. Each of the two gains a line saying it is switched on under Metadata.

- [ ] **Step 7: Run the gates**

Run: `npm run typecheck && npx vitest run && npm run renderer:build && (cd src-tauri && cargo check)`
Expected: all clean.

- [ ] **Step 8: Commit**

```bash
git add -u && git add src/renderer/src/components/SourceOrderList.tsx src/shared/metadata/credentials.ts tests/lookup-order-ui.test.ts
git commit -m "Let both lookup orders be set from Settings"
```

---

### Task 5: The copy that stopped being true

Eight shipped strings claim the old order or point at controls this work
deleted. A setting that contradicts the text beside it is worse than no
setting.

**Files:**
- Modify: `src/renderer/src/components/SettingsPanel.tsx` (the Services opening paragraph)
- Modify: `src/shared/metadata/service.ts:261-263` (`lookUp`'s hint)
- Modify: `README.md:275`
- Modify: `src/renderer/src/components/MetadataDialog.tsx:793`
- Modify: `src/renderer/src/components/BulkMetadataDialog.tsx:240-243`
- Modify: `src/renderer/src/bridge/tauri.ts:1837-1838`
- Modify: `src/renderer/src/App.tsx:2114`
- Modify: `docs/superpowers/specs/2026-12-28-artwork-lookup-intent.md`
- Test: `tests/lookup-order-ui.test.ts`

**Interfaces:**
- Consumes: the UI from Task 4.
- Produces: nothing other tasks read.

- [ ] **Step 1: Write the failing tests**

```ts
it('no longer tells anyone that Radarr and Sonarr are asked first', ...)
  // neither SettingsPanel.tsx nor README.md says 'asked first'
it('points a failed lookup at the list rather than at a switch that is gone', ...)
  // the hint names Metadata, and does not say 'under Services'
```

Match on whitespace-normalised substrings, not on line breaks — a reflow must stay green while a wording change goes red.

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/lookup-order-ui.test.ts`
Expected: FAIL on both.

- [ ] **Step 3: Rewrite the four strings**

The Services paragraph says they are asked wherever you put them. `lookUp`'s
hint names the naming list. `README.md:275` loses the claim.
`MetadataDialog.tsx:793` — *"Radarr and Sonarr, where they are switched on, are
asked first and are told the file's path"* — is the fifth, found by Task 2's
review and not in the design doc's list of four. It is the one a person reads
while a lookup is actually happening.

Three more, found by Task 4's review, all telling people to switch a service on
using a control Task 4 deleted: `BulkMetadataDialog.tsx:240-243` and
`bridge/tauri.ts:1837-1838` both say *"or switch on Radarr under
Settings → Services"*, and `App.tsx:2114` says *"set up Radarr or Sonarr under
Services"*. The failure is concrete: a person with nothing configured runs a
bulk lookup, is sent to Services, and finds an address field, a key field and
no switch — with no mention of the list that is now the only way in.

**Line numbers have shifted.** `lookUp`'s hint is at `service.ts:240`, not
`:261-263`: Task 4's extraction of `credentialFor` shortened the file. And the
first test below can now only fail on `README.md` — Task 4 already corrected the
Services paragraph, and the reviewer confirmed what it wrote is accurate, so do
not rewrite it again. The `namingOrder` doc comment was already rewritten in Task 1 — verify it reads right beside the finished behaviour rather than rewriting it again.

- [ ] **Step 4: Amend the sibling spec**

`docs/superpowers/specs/2026-12-28-artwork-lookup-intent.md` carries an open question about whether Radarr and Sonarr lead for *matching*. Record that this change dissolves it rather than answers it: the order is the owner's now, and the default is only a starting position.

- [ ] **Step 5: Run the gates**

Run: `npm run typecheck && npx vitest run && npm run renderer:build && (cd src-tauri && cargo check)`
Expected: all clean.

- [ ] **Step 6: Commit**

```bash
git add -u
git commit -m "Stop claiming an order nobody is bound by any more"
```
