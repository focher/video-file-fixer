# Plan: Apple artwork, the clipboard, and artwork in bulk

Spec: `docs/superpowers/specs/2026-12-28-artwork-lookup-intent.md`.
Base: `ddea42f`. Four tasks, then a release.

## Global Constraints

These bind every task. A reviewer checks each one.

- **The Primary Directive outranks everything.** A file this app has fixed and
  approved as optimal must direct play on a remote Plex client. Nothing here may
  cause a file to be reported repaired when the work did not happen.
- **Nothing in this feature may fail, block or hold a repair or an arrival.**
  No credential, a refused request, bad bytes, no room in the header: every one
  of them is "no picture", and the file is processed exactly as it is today.
  `artwork-providers.ts` already states this policy; keep it true.
- **`-c copy` always.** No re-encode. MKV never gets artwork.
- **A new picture replaces an existing one; it never joins it.** A file that
  already has artwork is left alone unless the user asks.
- **Report mode writes nothing at all**, not even a temp file.
- **Nothing ever writes to an arrival's source file.**
- **The `artwork` setting off means today's behaviour exactly** — no scan, no
  request, no temp file.
- **Never write to `/Volumes/MEDIA`** or any path under it. It is the user's
  real library, mounted read-only, and is not a test target.
- Renderer tests are source assertions: no jsdom, no testing-library,
  `include: ['tests/**/*.test.ts']`. Pattern at `tests/lookup-kind.test.ts:36`.
- No commit message may carry a `Co-Authored-By` trailer or mention Claude,
  Anthropic or "Generated with", or use the product's former name.
- Gate: `npm run typecheck && npx vitest run` (+ `npm run renderer:build` for
  renderer tasks, `cd src-tauri && cargo check` for Task 1).
- Baseline on `ddea42f`: **174 passed / 1 skipped files, 2556 tests.**

## Review Focus

- Apple is reached through the seam, not around it. Adding it must not change
  `artwork-source.ts`.
- Every network answer is untrusted input. Apple's JSON is shaped by Apple, not
  by us; a missing key, a null, a zero dimension or a non-numeric width must
  yield no candidate rather than a throw or a NaN.
- The clipboard carries whatever the user copied. Bytes that are not an image,
  are enormous, or are a zero-length read must be refused before they reach a
  media file.

---

## Task 1: Ask Apple for the picture

**Files:** create `src/shared/metadata/apple-artwork.ts`; modify
`src/shared/plex/artwork-providers.ts`, `src-tauri/src/net.rs`;
test `tests/apple-artwork.test.ts` (create).

**Interfaces:** produces an `ArtworkProvider` named `tv.apple.com`, registered
in `artworkProviders()` **ahead of** `tmdbImages`. Consumes `ArtworkProvider`
from `artwork-source.ts` and `ImageCandidate {url, aspectRatio}` / `pickImage`
from `metadata/artwork.ts`.

**The service.** Verified live 2026-12-27. No API key, no account.

```
GET https://uts-api.itunes.apple.com/uts/v3/configurations
      ?caller=js&v=82&sf=143441&locale=en-US
   → data.applicationProps.requiredParamsMap.Default
     — an object of query params including `utsk`. Echo the whole object on
       every later call. Cache it for the life of the provider.
GET /uts/v3/search?<those params>&searchTerm=<title>
GET /uts/v3/movies/{id}   |   /uts/v3/shows/{id}
   → data.content.images — a map of name → {width, height, url}
```

Storefront `143441` is the US. Subler reads a `utscf` key as well; it is gone
from the reply now and things work without it, so do not require it.

**Picking the image.** `data.content.images` holds `posterArt` (16:9),
`contentImageTall` (~0.46), `contentImage` (4:3) and `contentLogo`. Map the
shape setting: **`wide` → `posterArt`**, **`poster` → `contentImageTall`**,
each falling back to the other if its own is absent. Ignore `contentLogo`.

**Sizing.** A URL arrives templated, e.g.
`…/pr_source.lsr/{w}x{h}.{f}`. Replace the **last path component** with
`1600x1600.jpg`. The service fits the image inside that box and keeps its
aspect ratio, so this yields 1600×900 for a 16:9 image. Verified: 411,082 bytes.

**Matching a title.** Apple has no id we hold, so `ask` searches by title. Take
`match.title` (a film) or `match.show` (an episode). Prefer a result whose
`title` matches, under a lowercase/strip-non-alphanumeric reduction, compared
whole. A film with a `year` prefers a result whose `releaseDate` falls in that
year — the field is epoch milliseconds. **A result whose title does not match
is never chosen, even when it is the only one.** Searching `1917` really does
return `Dunkirk` and a ten-film bundle; taking the first result of the right
`type` would write those posters into unmatched films. A wrong poster is worse
than none, and that is the rule the whole ladder is built on. (Corrected
2026-12-28, ruling R1 — the original text here said to fall back to the first
result, which was wrong.)

`MetadataMatch` has **no `show` field**. For a tv match `title` is the series
title and `episodeTitle` is the episode's, so `match.title` serves both and an
episode resolves under `/shows/{id}`. (Ruling R2.)

- [ ] **Step 1: Write the failing tests** in `tests/apple-artwork.test.ts`,
      against saved replies, never the live service.

```ts
it('echoes the configuration parameters on every later call', …)
it('asks for the configuration once and reuses it', …)
it('takes posterArt for wide and contentImageTall for poster', …)
it('falls back to the other shape when its own is absent', …)
it('sizes a templated URL by replacing the last path component', …)
it('prefers an exact title match over the first result', …)
it('prefers the result released in the year the match names', …)
it('offers nothing when no result is the right kind', …)
it('offers nothing when the configuration call fails', …)
it('offers nothing, and does not throw, on malformed JSON', …)
it('offers nothing when an image has a zero or missing dimension', …)
it('returns no bytes rather than throwing when the image 404s', …)
```

The malformed-JSON and zero-dimension cases are the ones that matter: Apple's
reply is untrusted input.

- [ ] **Step 2: Run them and watch them fail.** `npx vitest run tests/apple-artwork.test.ts`

- [ ] **Step 3: Write the provider.** Everything about Apple lives in the new
      file; `artwork-providers.ts` gains an import and one array entry.

- [ ] **Step 4: Open the door in Rust.** `src-tauri/src/net.rs` `FIXED` gains
      `https://uts-api.itunes.apple.com/uts/v3/` and the image hosts. Apple
      rotates `is1`–`is5`, so add each
      `https://isN-ssl.mzstatic.com/image/` prefix rather than a bare host.
      Comment why, in the voice of the entries already there.

- [ ] **Step 5: Gate.** `npm run typecheck && npx vitest run && cd src-tauri && cargo check`

- [ ] **Step 6: Commit.** `git commit -m "Ask Apple for the picture first"`

---

## Task 2: Say where a picture came from, in words that are true

**Files:** `src/renderer/src/components/MetadataDialog.tsx` (~444, ~459),
`src/renderer/src/components/SettingsPanel.tsx` (~666); test
`tests/artwork-display.test.ts`.

Three pieces of user-facing prose hardcode "themoviedb.org". With Apple ahead
of it in the ladder, each is now wrong more often than right. Say what the
ladder actually does without naming one service as though it were the only one.
The `from` string a provider supplies already reaches the user correctly —
these three are static copy, not that.

- [ ] Write a source assertion that none of the three names a single database.
- [ ] Reword. Gate. Commit: `"Stop naming one database as though it were the only one"`

---

## Task 3: Copy a picture out, paste one in

**Files:** `src/renderer/src/components/Artwork.tsx`,
`src/renderer/src/components/MetadataDialog.tsx`,
`src/renderer/src/bridge/tauri.ts`, `src/renderer/src/bridge/preview.ts`,
`src/shared/types.ts`, `src/renderer/src/styles.css`; test
`tests/artwork-clipboard.test.ts` (create).

**What it does.** Beneath the artwork slot, two controls: **Copy** puts the
picture on the clipboard; **Paste** takes an image off the clipboard and makes
it the picture that will be written. Both appear only for a container that can
carry a picture — reuse `canCarryArtwork`, which `MetadataDialog` already has.
Paste appears on the empty slot too; that is the case it exists for.

**How a pasted picture reaches the file.** It does **not** take a new path
through the writer. Write the bytes to a temp file via `host.writeFile` and put
its path on `MetadataEdit.artworkPath`, exactly as the ladder's answer does
today — so a pasted picture and a found one are the same thing from there on,
and every guard already built applies to both.

**What must be refused**, before anything is written:
- bytes that do not sniff as JPEG or PNG — `sniffArtwork` already decides this
- zero length
- anything over a sane ceiling; **8 MiB**, stated in the refusal
Each refusal says why, in the dialog, and changes nothing.

- [ ] **Step 1: Write the failing tests** in `tests/artwork-clipboard.test.ts`

```ts
it('offers copy and paste only where the container can carry a picture', …)
it('offers paste on a file that has no picture', …)
it('offers no copy on a file that has no picture', …)
it('refuses bytes that are not an image, and says so', …)
it('refuses an empty clipboard read, and says so', …)
it('refuses a picture past the ceiling, and names the ceiling', …)
it('puts a pasted picture on the edit as a path, like any other', …)
it('revokes the object URL it made for a pasted preview', …)
```

- [ ] **Step 2: Run them and watch them fail.**
- [ ] **Step 3: Implement.** Keep `Artwork.tsx` presentational — the clipboard
      calls belong to whoever owns the host, as the existing component does.
- [ ] **Step 4: Gate**, including `npm run renderer:build`.
- [ ] **Step 5: Commit.** `"Let a picture be copied out and pasted in"`

---

## Task 4: Give a whole batch its artwork

**Files:** `src/renderer/src/App.tsx`,
`src/renderer/src/components/BulkMetadataDialog.tsx`,
`src/renderer/src/bridge/tauri.ts`, `src/shared/plex/library-artwork.ts`;
test `tests/artwork-bulk.test.ts` (create).

**What it does.** An action over a selection: resolve each file's artwork
through the ladder and write it, for every file in the selection that has none.
This is the Library, so it is deliberate — a button, never automatic.

**It reuses everything.** `library-artwork.ts` already resolves and stages one
file's artwork; this is that in a loop, with the finder built **once** so a
folder of forty episodes reads one neighbour. Do not write a second resolver.

**It must be bounded and interruptible.** The existing bulk artwork read stops
at 50 rows (`ARTWORK_ROWS`) because this user's library is on an SMB share and
they have reported the UI going unresponsive. A write is more expensive than a
read. So: report progress as it goes rather than at the end, let the user stop
it, and never hold more than a few pictures in memory at once.

**Its report must be honest.** Per file: given a picture, already had one,
nothing found, or no room. The last two are not failures and must not read as
failures. A file the ladder cannot answer for is left exactly as it was.

- [ ] **Step 1: Write the failing tests** in `tests/artwork-bulk.test.ts`

```ts
it('gives a picture to every file in the selection that has none', …)
it('leaves a file that already has one alone', …)
it('builds the finder once for the whole batch', …)
it('says what happened to each file, and does not call "none found" a failure', …)
it('stops when asked, and leaves the rest untouched', …)
it('carries on past a file that throws', …)
it('does nothing at all with the setting off', …)
```

- [ ] **Step 2: Run them and watch them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Gate**, including `npm run renderer:build`.
- [ ] **Step 5: Commit.** `"Give a whole selection its artwork at once"`

---

## Then: release 0.8.9

Patch bump; the line stays 0.8.x. Add release notes **by hand** —
`src/shared/release-notes.ts` is not prettier-formatted and must never be run
through it. Tag, let CI build, publish, then delete every older GitHub release
so the page keeps exactly one.
