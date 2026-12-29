# Plan — release 0.8.11, the lookup loose ends

**Spec:** `docs/superpowers/specs/2026-12-29-lookup-loose-ends-design.md`
**API reference, which is the authority for every wire detail:**
`docs/reference/thetvdb-v4-api.md`

Five tasks. Tasks 1→2→3 are a chain. Task 4 and Task 5 touch nothing the
others touch and could be done in any order.

---

## Global Constraints

These bind every task. A reviewer checks them.

1. **Never write to `/Volumes/MEDIA`.** Read-only, always.
2. **Never credit Claude** as contributor, committer or co-author, in any
   commit message or comment.
3. **Never name the previous product name.** The app is Video File Fixer.
4. **Never print or transmit the signing key or any API key value.**
5. **CI has no ffmpeg.** Any test needing it is gated with
   `describe.runIf(...)` or `it.skipIf(...)`, as `tests/intake-run.test.ts`
   does. Nothing in this release should need it at all.
6. **No provider performs a request.** A provider describes an
   `HttpRequest` and reads an `HttpReply`. This is enforced by the module
   boundary and is not to be worked around.
7. **Every wire-format detail comes from `docs/reference/thetvdb-v4-api.md`.**
   If the reference does not state something, the code must tolerate both
   possibilities and say so in a comment. Do not invent a field name.
8. **Reply reading goes through the `asRecord` / `asArray` / `asText` /
   `asNumber` helpers** in `src/shared/providers/http.ts`. JSON from a
   service is not a type.
9. **Comments say why, not what.** Match the voice of the files around you:
   full sentences, the reason a thing is the way it is, and the defect it
   prevents where there was one.
10. **`src/shared/release-notes.ts` is not prettier-formatted** and no task
    here touches it. The release step adds its entry by hand.
11. **Tests must be able to fail.** A test whose name claims more than its
    assertions check is a defect. Before claiming a test passes, change the
    thing it covers and confirm it goes red.
12. **No subagents.** The implementer does the work itself.

## Review Focus

Beyond the constraints, a reviewer of any task in this release checks:

- **Does a test assert what its name says?** This branch's predecessor
  produced five tests whose names outran their assertions. Mutate the
  controller and prove each new test can go red.
- **Is anything deciding order?** The order is the user's. A sort, a
  `kinds`-based tie-break or a "prefer X" anywhere in a walk is a defect.
- **Is a credential read in more than one place?** `isSetUp` and
  `credentialFor` are the two, and there are no others.
- **Would this cost a network request that cannot be spent?**

---

## Task 1 — A metadata provider can sign in

**Why.** TheTVDB hands out a bearer token from a `POST /login` and takes it
on every other call. Nothing in the metadata layer can do that today. The
subtitle layer already can, and this is that mechanism, moved.

**Read first:** `src/shared/subtitles/service.ts:150-175` and `:280-310` —
this is the pattern being copied, including the reasoning in its comments.

### What to build

**1a. In `src/shared/metadata/providers/types.ts`**, add to
`MetadataProvider`, as an optional pair beside `details`/`readDetails`:

```ts
  /**
   * Trade a key for a bearer token, for a service that works that way.
   *
   * Optional, and only TheTVDB has it. The pair is shaped exactly like the
   * subtitle providers' own `login`/`readLogin` so there is one idiom here
   * and not two.
   */
  login?(credential: ServiceCredential): HttpRequest | ProviderProblem
  readLogin?(reply: HttpReply): { token: string } | ProviderProblem
```

Document on the interface that a provider wanting this must also return a
refusal carrying `needsLogin: true` when a reply says the token is missing
or stale — that refusal is the whole trigger.

**1b. In `src/shared/metadata/service.ts`**, add a module-level token cache
with the same reasoning as the subtitle one, and never written to disk:

```ts
const tokenCache = new Map<string, string>()
```

Key it by `${provider.id}\u0000${credential.apiKey ?? ''}`, so changing the
key in Settings stops using a token minted from the old one. Write the
reason in the comment.

**1c. `credentialFor` in `src/shared/metadata/credentials.ts`** does not
change in this task.

**1d. Teach `step` to sign in once and retry once.** `step` currently
builds, performs and reads. It gains: if the result is a problem with
`needsLogin` **and** the provider has both `login` and `readLogin`, then
perform the login request, read it, cache the token, and run the original
`build`/`read` again — exactly once, with the token in the credential.

**Do this the way the subtitle layer does it.** In `ask`, make
`credential` a `let`. On a successful login, reassign it —
`credential = { ...credential, token }` — exactly as
`subtitles/service.ts:307` does. `step`'s `build` argument is already a
closure over that local, so re-invoking `build()` after the reassignment
produces a request carrying the token with no new parameter anywhere.

A login that itself fails is returned as the problem. There is **never** a
second login attempt for one `step`.

**The trap this avoids:** the credential used by the *retry*, and by every
later `step` in the same `ask`, has to carry the token. If `step` kept the
token privately instead, the second lookup in the same `ask` would build
its request from a credential without one, earn another 401, and sign in
again — one extra round trip per request, for ever. Reassigning the local
is what makes the token outlive the one `step` that earned it.

### Tests — `tests/metadata-login.test.ts` (new)

Use a fake provider, not TheTVDB; this task is the mechanism.

1. A provider with no `login` whose search refuses with `needsLogin` is
   **not** retried — one request only.
2. A provider with `login` whose search refuses with `needsLogin` signs in
   and retries, and the retried request carries the token in the place the
   fake provider puts it. Assert the exact request sequence: search, login,
   search.
3. The second file in the same session does **not** sign in again — assert
   the login request appears exactly once across two `lookUp` calls.
4. Changing the API key makes it sign in again. (Build a second session
   with different settings; assert a second login.)
5. A login that refuses is reported as that refusal, and the original
   request is not retried.
6. A refusal **without** `needsLogin` is not retried even when the provider
   can log in.

**Prove they bite.** Delete the retry and confirm 2 goes red; make the
cache key the provider id alone and confirm 4 goes red; drop the
`needsLogin` check and confirm 6 goes red.

### Verify

`npm run typecheck && npx vitest run`

---

## Task 2 — TheTVDB, written against the specification

**Depends on Task 1.**

**Read first:** `docs/reference/thetvdb-v4-api.md` in full, and
`src/shared/metadata/providers/tmdb.ts` for the house shape of a provider.

### What to build

**2a. Settings.** In `src/shared/types.ts` add `tvdbApiKey: string` and
`tvdbPin: string`. In `src/shared/defaults.ts` default both to `''`.

**No migration, and do not touch the existing one.** The frozen registry
`['radarr', 'sonarr', 'tmdb']` inside the `metadataProviders` migration is
a record of what could appear in a save written before the rename. It must
**not** gain `tvdb`. Its own comment says so; leave it exactly as it is.

**2b. `credentialFor`** gains a `tvdb` case returning
`{ apiKey: settings.tvdbApiKey.trim() || undefined }`. The PIN is not part
of the credential shape, so carry it as `password: settings.tvdbPin.trim()
|| undefined` — `ProviderCredential` already has that field and a PIN is
what it is.

**2c. `src/shared/metadata/providers/tvdb.ts`** (new). Export
`TVDB_ID = 'tvdb'` and `tvdb: MetadataProvider`.

| Field | Value |
|---|---|
| `id` | `'tvdb'` |
| `name` | `'TheTVDB'` |
| `site` | `'https://thetvdb.com'` |
| `needs` | `'api-key'` |
| `kinds` | `['tv']` |
| `matchesByPath` | `false` |
| `summary` | Leads with the word *Television*. See 2e. |

Base URL `https://api4.thetvdb.com/v4`, in one named constant.

- **`login(credential)`** — `POST /login`, `content-type: application/json`,
  body `{ apikey }` plus `pin` **only when the PIN is non-empty**. The
  specification says to remove it entirely otherwise; an empty string is not
  the same thing. Refuse with a hint when there is no key — and that refusal
  carries `needsLogin`, never `tokenRejected`, or an empty key is POSTed in
  a loop.
- **`readLogin(reply)`** — `data.token`. A 401 is "TheTVDB did not accept
  that key." Anything else without a token is a refusal naming the status.
- **`search(query, credential)`** — refuse unless `query.title` is set.
  `GET /search?query=<title>&type=series`, plus `&year=` when
  `query.year` is four digits. `Authorization: Bearer <credential.token>`.
  When there is no token, still build the request: the 401 it earns is what
  triggers the login, and that is the design.
- **`readSearch(reply, query)`** — **a 401 must return a refusal carrying
  `tokenRejected: true`.** This is the trigger for everything in Task 1,
  and it is a contract no type can enforce, so read this twice.

  `ProviderProblem` carries two flags that look interchangeable and are
  not:

  | Flag | Means | Set it when |
  |---|---|---|
  | `needsLogin` | the credential in Settings is absent or wrong | **no key has been pasted** — the refusal built before any request |
  | `tokenRejected` | a request was made and the service refused or demanded a token | **the 401 path** |

  Every other provider in this folder uses `needsLogin` for "no key in
  Settings" (`tmdb.ts:71`, `radarr.ts:50`, `sonarr.ts:58`, `queue.ts:108`,
  `activity.ts:136`). Following that pattern for the 401 as well — which is
  the natural thing to do — means TheTVDB **never signs in at all**, and
  there is no symptom that looks like a bug: lookups simply always fail.

  Setting `tokenRejected` on the no-key refusal is the opposite mistake and
  is just as bad: a ticked-but-keyless TheTVDB would POST an empty key once
  per file and replace "No TheTVDB key — paste one under Metadata" with
  "that key was not accepted", sending the user to check a key they never
  entered.

  So: **no key → `needsLogin`. 401 → `tokenRejected`.** Write a test for
  each, asserting the flag, not just that a refusal happened.
  Otherwise read `data[]` into `MetadataMatch[]`:
  `provider: 'tvdb'`, `id` from **`tvdb_id`** (not `id`, which carries the
  `series-` prefix — this is the single easiest mistake in this task),
  `kind: 'tv'`, `title` from `name`, `year`, `overview`,
  `tvdbId` from `tvdb_id` as a number, `imdbId` from the `remote_ids` entry
  whose `sourceName` names IMDB, `network`, `genres`, `pathMatch: false`,
  and carry `season`, `episode` and `filePath` through from the query.
  Keep only results whose `type` is `series`.
- **`details(match, credential)`** — `GET /series/{id}/extended`. Do not
  pass `short=true`: that is documented to drop `characters`, which is
  where every credit comes from. Reads: `overview` → `seriesOverview`,
  `genres[].name`, `originalNetwork.name` (falling back to
  `latestNetwork.name`) → `network`, and `contentRatings` → `certification`,
  choosing the entry whose `country` is `usa` where there is one and
  otherwise the first. From `characters[]`, group by `peopleType`:
  `Actor` → `cast`, `Director` → `directors`, `Writer` → `screenwriters`,
  `Producer` → `producers`, `Composer` → `composers`, taking `personName`
  and **not** `name`, which is the character. Sort cast by `sort` where it
  is present. Cap `cast` at a sane number and say what the cap is and why.
- **`enrich(match, credential)`** — only when `match.season` and
  `match.episode` are both set:
  `GET /series/{id}/episodes/default?page=0&season=<s>&episodeNumber=<e>`.
  Read the first entry of `data.episodes` into `episodeTitle` (`name`),
  `date` (`aired`), `overview` and `episode`/`season`.
  The specification notes an unknown `season-type` returns an **empty list,
  not an error** — so an empty `episodes` array is "nothing to add", not a
  refusal.

Every one of these reads replies through the `http.ts` helpers.

**2d. Register it.** `METADATA_PROVIDERS` becomes
`[radarr, sonarr, tvdb, tmdb]`.

**TheTVDB sits before themoviedb.org on purpose**, and the array order is
the registry order `placeInOrder` is handed — so a person who ticks
TheTVDB while holding the default `['tmdb']` gets `['tvdb', 'tmdb']`, which
is what somebody adding a television database to a list wants. Say this in
a comment.

**The default `namingOrder` stays `['tmdb']`.** Nobody acquires a source
they did not ask for.

**2e. The registry's own header comment currently begins "Three, and they
are not alternatives…"** It is now four. Rewrite that paragraph so it is
true, and so it says what TheTVDB is for — television, in depth, where a
guessed episode title does worst — and that it needs a key the user
registers. Keep the paragraph about the bar for adding one.

### Tests — `tests/tvdb-provider.test.ts` (new)

Against saved replies, as every provider test here is. Cover:

0. **The two flags, each on its own path.** No key pasted → the refusal
   carries `needsLogin` and **not** `tokenRejected`. A 401 from the service
   → the refusal carries `tokenRejected` and **not** `needsLogin`. Assert
   both halves of each; an assertion that only checks the flag you want
   present passes on a refusal that sets both.
1. The login body **omits `pin` entirely** when the PIN is blank, and
   includes it when it is not. Assert on the parsed body object's keys, not
   on a substring — `'pin'` appears inside `apikey` values by chance.
2. A 401 from search returns a refusal with `tokenRejected: true`, and
   with `needsLogin` **not** set. (This line said `needsLogin` when the
   plan was first written, which contradicted the table above it and the
   doc comments in `http.ts`. The table is right; this was the stale half
   of an amendment and the implementer was correct to refuse it.)
3. `readSearch` takes the id from `tvdb_id`, not from the prefixed `id`.
4. A search result whose `type` is not `series` is dropped.
5. `imdbId` is found in `remote_ids` by `sourceName`.
6. `details` separates cast from directors by `peopleType` and uses
   `personName`, never the character's `name`.
7. `certification` prefers the US content rating when the list holds more
   than one.
8. `enrich` is refused — or returns nothing to add — when season and
   episode are not both known.
9. An empty `episodes` array from `enrich` adds nothing and is **not** a
   refusal.
10. `askOrder('movie', ['tvdb'])` is empty and `askOrder('tv', ['tvdb'])`
    is not: a TV-only provider is never asked about a film.

**Prove they bite.** Read `id` instead of `tvdb_id` and confirm 3 goes red;
read `name` instead of `personName` and confirm 6 goes red; send `pin: ''`
always and confirm 1 goes red.

### Verify

`npm run typecheck && npx vitest run`

---

## Task 3 — The key, the PIN, and the attribution

**Depends on Task 2.**

**Read first:** `src/renderer/src/components/SettingsPanel.tsx:622-700`
(`MetadataSection`).

### What to build

**3a. Two fields** under Metadata, below the themoviedb.org field:
*TheTVDB API key* (`type="password"`) and *TheTVDB subscriber PIN*
(`type="password"`, and its hint says it is only for a user-supported key
and is left empty otherwise).

**3b. The attribution, which is not optional.** A visible line with a real
link to `https://thetvdb.com`, rendered **whenever `tvdb` is in
`settings.namingOrder`**. The licence requires attribution displayed to end
users viewing metadata from the API, and this app is not a command line
tool, so the readme concession does not apply. Say in a comment that this
is a licence term and not decoration, so nobody tidies it away.

Use whatever the app already uses to open an external link; do not
introduce a bare `<a target="_blank">` if there is a house component or
handler for it. Check how the existing `themoviedb.org` copy and any other
outbound link are done and match it.

**3c. The `setUpAt` ternary is now wrong.** It currently reads
`provider.id === 'tmdb' ? 'Paste a key in the field above.' : 'Add its
address and key under Services.'` — which would tell a TheTVDB row to go
to Services, where there is nothing. Replace the ternary with something
driven by the provider rather than by a list of ids, so a fifth provider
cannot reintroduce this. The two true answers are "paste a key in the field
above" (for `needs: 'api-key'`) and "add its address and key under
Services" (for `needs: 'url-and-api-key'`).

**3d. Check `howToSetUpNaming`** in `src/shared/metadata/service.ts:118`.
It names themoviedb.org and the two library managers. Decide whether a
fourth source makes any sentence it produces untrue, and if it does, fix
it; if it does not, leave it alone and say why in the task report. Do not
widen it speculatively — it is the default-case sentence and it is already
conditional in the one way that matters.

### Tests — extend `tests/lookup-order-ui.test.ts`

These are the source-as-text kind; match the file's existing idiom.

1. The Metadata section holds a TheTVDB key field and a PIN field.
2. The attribution line and the `thetvdb.com` link are present, and the
   render is conditional on `namingOrder` holding `tvdb`.
3. No row's `setUpAt` is chosen by comparing against the literal `'tmdb'`.

**The guard trap from last release:** do not write an assertion of the form
`expect(text).not.toContain(...)` as the only check on a rewrite — it goes
green on a file that no longer has the feature at all. Assert what is
there.

### Verify

`npm run typecheck && npx vitest run && npm run renderer:build`

---

## Task 4 — A rung that cannot be used costs nothing

**Independent of Tasks 1-3.**

**Read first:** `src/shared/plex/artwork-source.ts:445-525` — the `find`
walk — and `src/shared/metadata/credentials.ts`.

### What to build

In the walk, after the provider for an id is found and **before**
`whoThisIs()` is called, skip the rung when `isSetUp(id, settings)` is
false.

Today `['neighbours', 'tmdb']` with no TMDB key still pays one `identify`
per file for a match that the next line cannot spend. Over a four-hundred
file run that is four hundred round trips for nothing.

Use `isSetUp`, not a fresh key check. It is already the one question the
engine and both lists ask, and a third opinion about whether a source is
usable is the defect this avoids, not a cost.

**Watch for an import cycle:** `artwork-source.ts` → `credentials.ts` →
`providers/index.ts`. If one appears, the fix is to move the question, not
to inline a copy of it. Report it rather than working around it quietly.

Explain in a comment why the check sits where it does: above
`whoThisIs()`, because the whole economy of that function is that it is
called when a rung that needs it is *reached*, and a rung that cannot use
the answer has not really been reached.

### Tests — extend the existing artwork ladder tests

1. `['neighbours', 'tmdb']` with **no** TMDB key performs **zero**
   `identify` calls. Assert on a counter, not on the result.
2. The same order **with** a key performs exactly one.
3. A rung that is skipped for not being set up does not stop the walk: a
   later rung that *is* set up still answers.

**Prove they bite.** Remove the check and confirm 1 goes red.

### Verify

`npm run typecheck && npx vitest run`

---

## Task 5 — The renderer gets a DOM

**Independent of Tasks 1-4.** Do not touch any existing test file.

**Why.** Ten test files read a `.tsx` as text and match substrings. That
catches copy and nothing else — which is why 0.8.10 shipped a list control
whose keyboard route and end-of-list behaviour were pinned by reading the
source. Release 0.8.14 is almost entirely user interface, so this is the
setup being proved on one small control before the release that needs it.

### What to build

**5a. Dev dependencies:** `jsdom`, `@testing-library/react`,
`@testing-library/dom`, `@testing-library/user-event`. Install with `npm
install --save-dev`, and let npm pick versions compatible with React 19,
Vite 8 and Vitest 4. If `@testing-library/react` will not resolve against
React 19, **stop and report it** rather than downgrading React.

**5b. `vitest.config.ts`** currently is a single project with
`environment: 'node'` and `include: ['tests/**/*.test.ts']`. Convert it to
two projects:

- the existing one, **unchanged** in environment and include, so nothing
  that passes today changes;
- a second with `environment: 'jsdom'`, `include:
  ['tests/dom/**/*.test.tsx']`, the React plugin, and the same `@shared`
  alias.

Confirm `npx vitest run` runs both and that the node count is unchanged
from before your change. State both counts in the report.

**5c. `tests/dom/source-order-list.test.tsx`** (new). Real tests, rendering
the real component:

1. Ticked sources render in saved order; unticked ones render under the
   "not asked" group.
2. **The down button on the last asked row does nothing and remains
   focusable.** It is `aria-disabled`, not `disabled`, precisely so the
   keyboard route survives — assert both halves: the attribute, and that
   activating it leaves the order unchanged.
3. The same for the up button on the first row.
4. Moving a row up changes the order by exactly one position and calls
   `onChange` once with the new list.
5. Ticking an unticked source places it where `placeInOrder` would, not at
   the end.
6. Unticking removes it from the order and leaves the rest in order.
7. **An id with no row is preserved through an unrelated edit.** Pass a
   saved order holding an id absent from `rows`, move something else, and
   assert the unknown id is still in the list `onChange` received. This is
   the behaviour the component's own header comment promises and the one
   a text test cannot check at all.
8. A ticked row that is not set up shows its `setUpAt` text; an unticked
   one does not show the "not set up" notice.

Drive the buttons with `user-event`, not by calling props.

**Prove they bite.** Make the end-of-list guard a real `disabled` attribute
and confirm 2 goes red. Make ticking append instead of place and confirm 5
goes red. Drop the unknown-id preservation and confirm 7 goes red.

**5d.** Check `tsconfig.web.json` / `tsconfig.node.json` cover the new
`.tsx` test files, and that `npm run typecheck` stays clean. If the new
files need to be added to an `include`, add them.

### Verify

`npm run typecheck && npx vitest run && npm run renderer:build`

---

## After all five

The release itself is the controller's, not a task: version bump in
`package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json` and
`Cargo.lock`; a release-notes entry added **by hand**; tag, build, publish,
and delete the previous release so exactly one remains.
