# Two orders you can set: naming and artwork

**Date:** 2026-12-28
**Status:** design, awaiting approval

## Intent, and the why

Video File Fixer asks a short list of services two different questions — *what
is this file?* and *where does its picture come from?* — and today the order it
asks them in is written into the code in two places, from two different
assumptions I made.

The naming order comes from [`providers/index.ts:44`](../../../src/shared/metadata/providers/index.ts),
which sorts anything that identifies a file by its path ahead of anything that
has to guess from the name. The artwork order comes from
[`artwork-providers.ts:82`](../../../src/shared/plex/artwork-providers.ts),
which puts Apple ahead of themoviedb.org, with the folder next door hard-wired
above both in [`artwork-source.ts`](../../../src/shared/plex/artwork-source.ts).

Both assumptions are defensible and both are mine. The person who knows which
service is right about *their* library is the person who owns it, and today
they cannot say so without a rebuild. This change moves the decision out of the
code and into Settings, as two lists they can reorder and prune.

## Goals

- Two independently ordered lists in Settings: one for naming, one for artwork.
- Each list decides **both** order and whether a source is consulted at all.
  Dragging something out of a list is how you switch it off.
- The folder next door is an ordinary entry in the artwork list — movable and
  switchable like Apple and themoviedb.org.
- Nobody's behaviour changes on upgrade until they change a setting.
- Exactly one place decides each order. The registry stops having an opinion.

## Non-goals

- **TheTVDB.** It is unbuilt and needs a key the owner would register
  themselves. If it is ever added it becomes one more entry in the naming list;
  nothing in this design has to change to admit it.
- **Apple as a naming source.** Apple's `uts-api` does return titles, but the
  provider written against it is artwork-only. Teaching it to name files is a
  separate piece of work with its own matching questions.
- **Per-folder or per-kind orders.** One naming order and one artwork order,
  both global. Radarr being films-only and Sonarr series-only is already
  handled by each provider's declared `kinds`; a file simply skips the entries
  that cannot answer about it.
- **Drag to reorder.** Buttons, for the reason under *Decisions*.
- **Changing what any service is asked or how its answer is read.** This is
  ordering and inclusion only.

## Anti-goals — things that would make this a failure even if it works

- **A silent behaviour change on upgrade.** Somebody who runs Radarr and has
  never thought about order must get the same answers after updating as before.
- **A second place that decides order.** If the registry sort is left in and
  merely bypassed, the two will disagree within a release. It is deleted.
- **A picture failing a repair.** Every rung stays bound by the policy the
  ladder already states: no network, no key, a service that is down, bytes that
  arrived empty — all of them are "no picture, carry on".
- **Anything touching the Primary Directive.** None of this bears on whether a
  file direct plays; it decides what a file is called and what picture it
  carries.

## Constraints

- `AppSettings` is persisted as JSON and merged over defaults by
  [`withDefaults`](../../../src/shared/defaults.ts). Any change to the shape of
  a saved value is a migration there, and that function runs on **every** load
  — so a migration must be of the form "new key absent, old key present →
  derive", never "re-sort what is there", which would run forever and make the
  new setting unusable.
- [`settings-writes.ts`](../../../src/shared/settings-writes.ts) tracks
  in-flight writes per settings key. Two independently edited lists must be two
  keys.
- The renderer test suite has **no jsdom and no testing-library**. Renderer
  assertions are made by reading the `.tsx` as text; the pattern is at
  `tests/lookup-kind.test.ts:36-38`.
- **CI has no ffmpeg.** Any new test that shells out to it must sit behind the
  same `it.skipIf(!enabled)` gate as its siblings, or the suite is green here
  and red on the release build.
- `MetadataDialog` has no host access and reaches the filesystem only through
  `window.videofilefixer.*`. Nothing here changes that.

## Approaches

Three were considered. The owner picked the first.

### 1. Two ordered id lists; the artwork ladder keeps its two kinds of rung — **chosen**

The naming list and the artwork list are each a `string[]` of source ids, and
the ladder walk reads them. The artwork walk gains one branch: if the id is the
folder next door, scan the folder; otherwise ask that service.

*Trades:* one permanent special case in the walk, which has to be documented so
that a later tidy-up does not "simplify" it away.

*Why it wins:* scanning a folder genuinely is not the same act as asking a web
service, and the cheapest way to handle a real difference is to say it out
loud. It also leaves the artwork ladder — reviewed hard three days ago, and the
place the last Critical was found — structurally intact.

### 2. Make the folder scan implement the same interface as Apple and themoviedb.org

The walk becomes one loop with no special case and a fourth source is a
registry line.

*Trades:* `ArtworkProvider` stops being honest. A service takes a title and a
shape and answers with URLs; the folder scan takes a directory, a stem, a
season and a file to exclude, and answers with bytes off disk. Widening the
interface to fit both makes it vaguer for both, and it is the option most
likely to reintroduce something into the file that has had the most defects in
it.

### 3. One `lookupOrder` setting holding both lists

*Rejected on a concrete defect:* `settings-writes.ts` numbers writes per key, so
two independent lists under one key would have each one's edits claiming the
other's — a lost edit for anyone changing both quickly.

## What gets built

### Settings

| Key | Type | Default | Notes |
|---|---|---|---|
| `namingOrder` | `string[]` | `['tmdb']` | Replaces `metadataProviders`. Ids: `radarr`, `sonarr`, `tmdb`. Membership means "ask it"; position means "ask it in this place". |
| `artworkOrder` | `string[]` | `['neighbours', 'apple', 'tmdb']` | New. The default reproduces today's behaviour exactly. |
| `artwork` | `boolean` | `true` | **Kept**, as the master switch. Unchanged. |
| `artworkShape` | `ArtworkShape` | `'poster'` | Unchanged. |
| `metadataProviders` | — | — | **Removed** from `AppSettings`; read once by the migration below. |

`metadataProviders` is renamed rather than reused because its meaning changes.
Its order has never been read, so an existing saved value carries an arbitrary
one — `['tmdb','radarr']` is what you get from switching TMDB on first — and
reusing the key would silently invert that user's ladder on upgrade. The rename
*is* the migration marker: a saved file either has `namingOrder`, in which case
it is used verbatim, or it does not, in which case it is derived once.

### Migration, in `withDefaults`

Following the four migrations already in that function:

> If `namingOrder` is absent and `metadataProviders` is present, set
> `namingOrder` to those ids sorted the way the registry sorts them today —
> anything with `matchesByPath` first, otherwise registry order.

That is today's effective order written down, so the first load after the
update changes nothing. Every load after that uses the saved `namingOrder` and
the old key is ignored. `artworkOrder` needs no migration: its default *is*
today's hard-coded ladder.

### The naming walk

Three functions in [`providers/index.ts`](../../../src/shared/metadata/providers/index.ts)
and [`service.ts`](../../../src/shared/metadata/service.ts) decide order today,
and all three must come to read the setting:

- **`askable(settings)`** currently filters `METADATA_PROVIDERS` and so returns
  registry order no matter what is saved. It iterates `settings.namingOrder`
  instead, keeping its second job — dropping a service switched on but missing
  its address or key.
- **`askOrder(guess, enabled)`** loses its sort entirely and returns `enabled`
  in the order given. It keeps its **filter**, which is doing real work: a
  service that identifies by path is asked about a file even when the guessed
  kind is not its kind, because the guess came out of a file name and may be
  wrong.

  Its second sort key goes with the first, and that is deliberate. Today a
  TV-guessed file is asked Sonarr before Radarr; with a flat
  `['radarr','sonarr','tmdb']` it is asked Radarr first, which answers "no film
  at that path" and falls through. The *answer* is unchanged — a flat list
  cannot encode a kind-dependent order, and keeping a hidden tie-break so it
  could would put a second opinion about order back into the registry, which is
  the thing this change exists to remove. What it costs somebody running both
  is one wasted round trip per file and a reordered line in the refusal text at
  `service.ts:290`. That is the honest price of "you set the order", and anyone
  who minds it can put Sonarr first.
- **`preferred(kind, enabled)`** loses its sort for the same reason. Its one
  caller, `tellTheLibrary`, filters to Radarr and Sonarr and returns on the
  first success, so this is a behaviour change only for somebody running both.

The reporting path at `service.ts:282` — the one that says "No Radarr address"
so a half-finished setting is told apart from a file nobody can name — reads
`namingOrder` in place of `metadataProviders` and otherwise stands.

### The artwork walk

`ArtworkProvider` gains a `readonly id: string` beside its existing `name`
(`name` is the human string that completes "Took the artwork from …" and stays
that). `artworkProviders()` keeps returning every service provider it knows
about, unfiltered — which services are consulted, and in what order, becomes
the walk's business and nothing else's.

`find()` becomes a single pass over `settings.artworkOrder`, keeping the
`settings.artwork` short-circuit above it:

- `neighbours` → the existing sibling scan, including the held-pictures cache
  and the `READ_CAP`, unchanged.
- any other id → the provider with that id, asked exactly as `fromProvider`
  asks it today.
- an id naming nothing → skipped, so a settings file edited by hand or written
  by a newer build cannot empty the ladder or throw.

An id absent from the list is never consulted. An empty list means no artwork,
which is the same outcome as the master switch being off and needs no special
handling.

**An empty naming list is supported too**, and gets no guard. Nothing today can
empty it — `setProvider` is only wired for Radarr and Sonarr, so `tmdb` is
always in there — but every source becomes removable, and "I fill metadata in
myself" is a position the app already supports and says so: the metadata screen
works whole without a lookup behind it. `anythingAskable` already answers false
for it and every caller already handles that. A list emptied on purpose is not
a broken setting.

### The Settings screen

Both lists live in **Metadata**, whose stated job is already "Where titles and
episodes are looked up". They sit next to each other so the two ladders read as
one idea.

Each list shows its enabled entries in order, each row carrying a checkbox, the
source's name, a line on what it is good for, and **▲ / ▼** buttons. Below them
is a short "not asked" group of the unchecked sources, so nothing can be
switched off with no route back.

**Ticking one puts it where the migration would have put it** — the same rule,
so a ladder never depends on whether somebody switched a service on before the
update or after it. For the naming list that means a newly ticked Radarr or
Sonarr lands above themoviedb.org and a newly ticked themoviedb.org lands below
anything that identifies a file by its path. For the artwork list it means the
default order is the placement rule: the folder next door, then Apple, then
themoviedb.org, and a tick slots in at its place in that sequence rather than
at the end.

This is the one spot where the old built-in opinion survives — as a starting
position and nothing more. The owner chose it with that in view: a default you
can drag away from is a different thing from an order you cannot reach.

A row whose service is switched on but has no address or key says so inline and
names where to set it. That distinction already exists inside `askable`; this
is the first time it is visible before a lookup fails.

**Both lists get that notice, from one control.** The artwork list has the same
failure in a quieter form: `tmdb` as an artwork rung needs `tmdbCredential`, and
without it `tmdbImages.ask` returns an empty list in silence
(`artwork-providers.ts:46`). Apple needs nothing and the folder next door needs
nothing, so TMDB is the only artwork row that can be ticked and dead — which is
precisely the row worth saying it about. So the per-row "set up / not set up"
status is an input to the shared list control rather than something the naming
list owns, and the credential check inside `askable` is factored out of
`service.ts` into something both lists can ask. One control, used twice.

**Services** keeps all three address-and-key blocks. Radarr's and Sonarr's
"Ask it about files" toggles are removed — that is the merge the owner asked
for — and replaced by a line saying where they are now switched on. Bazarr's
toggle is untouched: it is `subtitleProvider` and has nothing to do with
either list.

The section's opening paragraph currently asserts that Radarr and Sonarr "are
asked first when they are switched on". That stops being true and must be
reworded to say they are asked wherever you put them.

### Copy that stops being true

Four shipped strings claim the old order or point at deleted controls, and all
four are in scope — a setting that contradicts the text beside it is worse than
no setting:

- the Services opening paragraph, above;
- `lookUp`'s hint at `service.ts:261-263`, *"Paste a themoviedb.org key under
  Metadata, or switch on Radarr or Sonarr under Services"*, which names a
  control this change removes;
- `README.md:275`, "Radarr and Sonarr are asked first";
- the doc comment on `metadataProviders` at `types.ts:835-842`, which exists to
  say the order is ignored.

The sibling spec `docs/superpowers/specs/2026-12-28-artwork-lookup-intent.md`
carries an open question about whether Radarr and Sonarr lead for *matching*.
This change dissolves it rather than answers it — the order is the owner's now
— and that spec should be amended to say so.

## Decisions made, and whose they are

**The owner's:**

- Two lists, not one: naming and artwork are separate questions.
- The lists control on/off as well as order.
- Approach 1.
- A newly ticked source lands where the migration would have put it, rather
  than at the end or at the top.

**Mine, in this document, open to correction:**

- **The folder next door stays movable.** Put first by default and for good
  reason, but a folder of bad pictures is exactly the case a configurable order
  exists for.
- **"Give files artwork" survives as a master switch.** The merge was about
  per-service toggles; "should files get artwork at all" is a different
  question from "from where", and it is one click rather than unchecking three
  boxes and losing your order.
- **Buttons, not drag.** `blocks-drag.ts` exists but is built for the rule
  canvas's two drop zones, not a single list; and drag with no keyboard route
  is unreachable for anyone not using a mouse.
- **`metadataProviders` is renamed, not reused** — see above.
- **Both lists go in Metadata**, which splits Radarr's on-switch from its
  address. The alternative — naming order in Services beside the credentials —
  separates the two lists from each other, which seemed the worse of the two.
  Easily reversed if the owner disagrees once they see it.

## What is left to the builder

- Whether the ordered-list control is a component of its own file or lives in
  `SettingsPanel.tsx` beside `LanguageList`.
- The exact copy on each row, subject to the house rule that it says what the
  source is good for rather than what it is.
- How the registry of artwork source ids is expressed. It wants the same
  treatment `PLAN_FIELDS` got — a `Record` keyed by the id union, so a fourth
  source fails to compile until it has been given a name, a hint and a place —
  rather than a bare array a new entry can be left out of.

## Verification

- `npm run typecheck`, `npx vitest run`, `npm run renderer:build`,
  `cd src-tauri && cargo check`.
- Unit tests for placement: ticking Radarr into `['tmdb']` yields
  `['radarr','tmdb']`, and ticking themoviedb.org into `['radarr']` yields
  `['radarr','tmdb']` — the same list from either direction.
- Unit tests for each walk: a naming order the user set is the order asked;
  `askOrder` still includes a path-matcher against a mismatched guess; each
  permutation of the three artwork sources is honoured; a source left out is
  never asked; an unknown id is skipped; `artwork: false` still short-circuits.
- Migration tests: a saved `['tmdb','radarr']` becomes `['radarr','tmdb']`; a
  saved `namingOrder` is used verbatim and the legacy key ignored; a fresh
  install gets the default.
- Renderer assertions by source reading, per the no-jsdom pattern: the Services
  toggles are gone, the lists are rendered, the reworded paragraph no longer
  claims Radarr is asked first.
- Any test that reaches for ffmpeg sits behind `it.skipIf(!enabled)`.
