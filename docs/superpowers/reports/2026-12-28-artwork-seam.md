# Making the artwork source a seam

Written 2026-12-28. Base commit `b5246c7`. **No behaviour change intended or
made.** The ladder is still `sibling() ?? fetched()`, `fetched()` is still
backed by themoviedb.org and nothing else, and no new source was added.

The problem, from §5 of `specs/2026-12-28-artwork-lookup-intent.md`:
`artworkFinder` injected its *transport* but reached around that seam for the
*vocabulary*, so adding Apple would have meant editing the ladder.

## What moved, and where

| File | What it is now |
|---|---|
| `src/shared/metadata/artwork.ts` | **Source-neutral.** `ImageCandidate {url, aspectRatio}`, the `TARGET` ratio table, `pickImage`. Nothing in it names a database. |
| `src/shared/metadata/tmdb-artwork.ts` | **New. Wholly TMDB.** `imageRequests`, `imageUrl`, `parseImages`, the `SIZE` tokens, and the 21 December measurements that justify them. |
| `src/shared/plex/artwork-source.ts` | **The ladder, and only the ladder.** Declares `ArtworkProvider`; `ArtworkDeps` takes `providers` instead of `ask`/`get`. Imports nothing TMDB. |
| `src/shared/plex/artwork-providers.ts` | **New. The register.** `tmdbImages()` (now returning a whole `ArtworkProvider`, name included) and `artworkProviders(settings, fetch)`, which both call sites use. |

### Why this layout

The reviewer offered a choice: rename `metadata/artwork.ts` to
`tmdb-artwork.ts` and keep `pickImage` somewhere shared, or split the two
apart. I split them, and kept the *neutral* half under the generic name. The
generic name is the one a second source will import, so the one that should
keep it is the one a second source can use. `TARGET` went with `pickImage`
because 2:3 and 16:9 are what the two shapes *mean*, not numbers TMDB
happens to serve — Apple's `contentImageTall` is ~0.46 and is ranked against
the same table.

Provider implementations went into a new `plex/artwork-providers.ts` rather
than staying in `artwork-source.ts`. If they had stayed, adding Apple would
still mean opening the ladder's file, which is the thing this change exists
to stop.

### The seam itself

```ts
export interface ArtworkProvider {
  readonly name: string
  ask: (match: MetadataMatch, shape: ArtworkShape) => Promise<readonly ImageCandidate[]>
  get: (url: string) => Promise<Uint8Array | undefined>
}
```

`fetched()` now asks each registered provider in turn, picks by shape, fetches
`candidate.url`, and reports `from: provider.name`. It names no database, no
path and no host. `artworkProviders()` returns exactly one entry today, so
with one provider the loop is the old straight line.

The four couplings the reviewer named:

1. **Vocabulary reached around the seam** — `imageRequests` and `imageUrl` now
   run inside `tmdbImages`, behind `ask`. Candidates leave the provider
   carrying a whole, already-sized URL.
2. **`from: 'themoviedb.org'` as a literal** — gone from `fetched()`; it is
   `tmdbImages`' `name`.
3. **`metadata/artwork.ts` generically named but wholly TMDB** — split, above.
4. **Two call sites each spelling `...tmdbImages(...)`** — `intake/run.ts:667`
   and `library-artwork.ts:143` both now say
   `providers: artworkProviders(settings, fetch)`. Adding a source is one edit
   in `artwork-providers.ts`.

## Proof the seam works

`tests/artwork-source.test.ts`, new block *"a second service registered beside
the first"* (8 tests). It registers fake providers with their own names, their
own URL shapes (`is1-ssl.mzstatic.example/…/800x450.jpg`) and their own
pictures, and asserts the ladder: consults them; reports `from` as the
provider's own name; asks the second only after the first came back empty;
never asks the second when the first answered; carries on past a provider
whose `ask` **throws**; carries on past a provider that served bytes that are
not a picture; ranks a provider's own candidates by the shape setting (poster
takes the 0.46, wide takes the 16:9); asks nobody at all with `artwork` off;
and returns nothing when the register is empty.

**Not one line of `artwork-source.ts` is TMDB-specific, and no line of it was
needed to make those pass.**

## Every test that changed, and why it is a rename

Four test files touched. Everything else in the suite passed unmodified.

**`tests/artwork-fetch.test.ts`** — imports split between the two modules.

- `pickImage` pool literals: `{filePath: '/b.jpg', …}` → `{url: '/b.jpg', …}`,
  assertions `?.filePath` → `?.url`. Pure field rename; the same two
  candidates, the same winner, the same tie-break. One test title changed from
  "keeps TMDB's own order" to "keeps the offering service's own order" —
  `pickImage` is no longer TMDB's.
- `imageUrl`: was `imageUrl({filePath: '/x.jpg', aspectRatio: 0.667}, 'poster')`,
  now `imageUrl('/x.jpg', 'poster')`. The expected URLs are byte-for-byte
  unchanged. The argument narrowed to the only field the function ever read;
  the aspect ratio was never used. A narrowing, not a weakening.
- `parseImages`: was `[{filePath: '/p.jpg', aspectRatio: 0.667}]`, now
  `[{url: 'https://image.tmdb.org/t/p/w780/p.jpg', aspectRatio: 0.667}]` (and
  `…/w1280/b.jpg` for wide, `…/w780/ok.jpg` in the skip-bad-entries case).
  This is **stronger** than before: the test now pins the host and the size
  token as well as the path, which it previously left to `imageUrl`'s test.
  The rubbish-input cases (`'not json'`, `'null'`, `{"posters":"nope"}`,
  entries missing a path or a ratio) are untouched and still expect `[]`.
- `imageRequests` — **entirely unchanged**, all six cases, including the Sonarr
  match with only a TVDB id.

**`tests/artwork-source.test.ts`** — the ladder is built from providers now.

- `make()` was `artworkFinder({host, settings, ask, get})`; it is now
  `artworkFinder({host, settings, providers: [{name: 'themoviedb.org', ask, get}]})`
  and takes an optional provider list. Every existing assertion about `from`
  — `'themoviedb.org'` in three places — is **unchanged and still asserted**;
  it now comes from the fake provider's name, which is the point.
- The fake `ask` was `async (path: string) => [{filePath: '/x.jpg', …}]`; it is
  now `async (match, shape) => [{url: 'https://pictures.example/x.jpg', …}]`
  and it *reads `match.tmdbId`* to build what it records. That read matters:
  the test "comes back empty when working out the request itself throws" uses
  a match with a throwing `tmdbId` getter, and the throw has to land somewhere.
  With a fake that ignored its argument, that test would have passed
  vacuously. It now still throws, inside `fetched()`'s `try`, and the same
  guarantee is additionally asserted at its real new home — see below.
- "asks for the shape the settings name": was
  `expect(ask).toHaveBeenCalledWith('movie/5/images', 'wide')`. The ladder no
  longer builds that path, so it is now
  `expect(ask).toHaveBeenCalledWith(expect.objectContaining({kind: 'movie', tmdbId: 5}), 'wide')`
  plus `expect(asked).toEqual(['movie/5:wide'])`. The shape — which is what the
  test is named for — is asserted exactly as before. The lost half, that a
  movie match with id 5 becomes `movie/5/images`, is asserted in three other
  places: `imageRequests(movie(530915), 'wide')` in `artwork-fetch.test.ts`,
  the new URL table in `artwork-providers.test.ts`, and end-to-end against the
  real transport in `artwork-library.test.ts:388` and
  `intake-artwork.test.ts:482`, both of which spell out
  `https://api.themoviedb.org/3/movie/438631/images?api_key=…` and both of
  which pass unmodified.

**`tests/artwork-display.test.ts`** — one line *added*:
`expect(call).not.toContain('artworkProviders')`, beside the existing
`not.toContain('tmdbImages')`. The bridge's one-covr read must not grow a
ladder, and the ladder now has a second name to not grow. Strengthening.

**`tests/artwork-providers.test.ts`** — new, 12 tests. The TMDB vocabulary at
its new home: the three addresses a movie / an episode / an episode wanting
wide produce, with the key in the query string; a token in the `Authorization`
header and never in the URL; candidates carrying whole `image.tmdb.org` URLs;
no request at all without a credential; no request at all for a match carrying
only a TVDB id; `[]` for 401, for a transport that rejects, for HTML, for an
empty body, and **for a match that throws while being read**; `get` returning
bytes, and `undefined` for 404, a rejection and an empty body; and
`artworkProviders` holding `['themoviedb.org']` and nothing else.

## Constraints

- **Nothing can fail a repair.** `fetched()` keeps a `try` around the whole of
  each provider call — `ask`, `pickImage`, `get` and `sniffArtwork` — and
  `tmdbImages` swallows independently, so a provider is wrapped twice. Three
  tests assert a throwing provider degrades rather than propagates.
- **`artwork` off means nothing happens.** `find()` still returns before
  anything is read or asked; asserted twice, once per describe block.
- **Nothing written under `/Volumes/MEDIA`**; no file outside the repo touched.
- **Renderer tests stay source assertions**; no jsdom, `include` untouched.
- Version, release notes and prettier untouched. No deferred finding taken on.

## Gate

```
$ npm run typecheck
> tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.web.json
(clean)

$ npx vitest run
 Test Files  174 passed | 1 skipped (175)
      Tests  2556 passed (2556)
   Duration  42.00s

$ npm run renderer:build
✓ 233 modules transformed.
out/tauri/renderer/assets/index-DuGHl-FC.js     822.67 kB │ gzip: 258.25 kB
✓ built in 167ms
(!) Some chunks are larger than 500 kB after minification.   ← pre-existing
```

173 → 174 files and 2536 → 2556 tests: one new file (12) and the seam block
(8). No file lost a test.

## Concerns

1. **`guessEpisode` is still imported from `tmdb.ts`** by both
   `artwork-source.ts` and `library-artwork.ts`. It parses filenames and has
   nothing to do with the database; it only lives there. The ladder therefore
   still imports from a file called `tmdb.ts`, which reads worse than it is.
   Out of scope here, worth a move later.
2. **`imageRequests` still returns a list the provider reads one element of**
   (`const [path] = …`). That is deferred finding 1 in the final review,
   untouched on purpose — but it moved house, so anyone looking for it should
   now look in `artwork-providers.ts:41`.
3. **Nothing yet proves two providers behave well against the real transport.**
   The second-provider tests use fakes. The first real second provider should
   bring an integration test through `intake/run.ts`'s path, as
   `intake-artwork.test.ts` does for TMDB.
4. **`ArtworkDeps.providers` is a list, which is slightly ahead of today's
   need** — one entry. I judged that justified by §2 of the spec being a
   ladder of five rungs and by the brief's requirement that a fake second
   provider be demonstrable. With one entry the loop is behaviourally
   identical to the old straight line.
5. **The dialogs' user-facing copy still hardcodes "themoviedb.org"**
   (`MetadataDialog.tsx:444,459`, `SettingsPanel.tsx:666`). That is prose, not
   the seam, and changing it would be a behaviour change. It will need an edit
   when a second source actually lands.
