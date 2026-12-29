# Artwork and metadata lookup: how it should work, and what is missing

Written 2026-12-28, after the ten-task artwork plan landed and after the
instruction to mimic Subler. This supersedes the source ladder in
`2026-12-21-artwork-design.md` §7.1. It describes the **intended** process and
marks every part not yet built.

## 1. Two different questions

Most of the confusion in this area comes from treating one question as two, or
two as one. They are:

- **Matching** — *which title is this file?* Answered best by whatever already
  knows this library. Radarr and Sonarr hold the user's own collection, with
  the user's own names, so they identify a file more reliably than a public
  database guessing from a filename.
- **Describing** — *what are this title's details, and what does it look like?*
  Answered best by whoever has the richest, most consistent data. For this
  library that is Apple, because the library was originally tagged from Apple
  and matching the existing files is the whole point.

The earlier instruction "prefer Radarr/Sonarr over TMDB" was about **matching**.
The 2026-12-27 instruction putting Radarr/Sonarr last is about **describing**.
They do not conflict once separated, and this document keeps them separate.

> **Open question for the user.** This split is my reading, not something they
> said. If they meant Radarr/Sonarr should also come last for *matching*, this
> section is wrong and the order below changes.

> **Dissolved, not answered (2026-12-28).** Naming and artwork are now two lists
> the owner orders in Settings → Metadata (`namingOrder`, `artworkOrder`), so
> whether Radarr and Sonarr lead for *matching* is no longer a question this
> document has to settle. The shipped default is a starting position, nothing
> more, and moving a service in either list changes the behaviour with no code
> change. See `2026-12-28-lookup-order-setting-design.md`.

## 2. The artwork ladder

For a file about to be written, in order. The first rung that answers, wins.

### Rung 1 — a neighbour already in the destination folder ✅ BUILT

Read the `covr` out of a file already sitting where this one is going.

- **Episodes:** scan the show folder, up to three levels deep, for `.m4v`,
  `.mp4` and `.mov` files. Keep only those whose filename parses as an episode
  **of the same show** and skip the file being written. Prefer the same season,
  then the nearest season, then alphabetical so the answer is repeatable. Stop
  after 24 files that carry no picture.
- **Films:** only a file in the same folder whose stem matches, allowing Plex's
  edition forms (`Film (1989) {edition-Extended}` and `Film (1989) - Extended`).
  A wrong poster is worse than none, so an unrelated neighbour never answers.

This rung deliberately **ignores the shape setting**: the point is to look like
the rest of the season, whatever shape that is.

### Rung 2 — Apple, by the shape setting ❌ NOT BUILT

Apple TV's own backend, which is what Subler uses and what originally tagged
this library. No API key and no account.

```
GET /uts/v3/configurations?caller=js&v=82&sf=143441&locale=en-US
    → data.applicationProps.requiredParamsMap.Default — echo it on every call
GET /uts/v3/search?…&searchTerm=…
GET /uts/v3/movies/{id} | /uts/v3/shows/{id} | /uts/v3/shows/{id}/episodes
```

Image URLs return templated as `…/{w}x{h}.{f}`; replace the last path component
to size them. `posterArt` is 16:9, `contentImageTall` is ~0.46, `contentImage`
is 4:3. The **shape setting** picks between them: `wide` takes `posterArt`,
`poster` takes `contentImageTall`.

**Proof this is the right source:** `1917`'s `posterArt` at `800x450.jpg` is
136,461 bytes; the `covr` already inside `1917 (2019-12-25).m4v` in this library
is 136,398 bytes at 800×450.

**Today TMDB stands in this rung instead**, which is why the pictures do not
match. TMDB serves nothing square and nothing in Apple's framing.

### Rung 3 — Apple artwork with TheTVDB metadata ❌ NOT BUILT

Where Apple answers for the picture but the tags need a better source, take the
picture from Apple and the metadata from TheTVDB.

TheTVDB v4 (`https://api4.thetvdb.com/v4/`, `POST /login` exchanging a key for a
bearer token) needs **an API key the user registers themselves**. Subler embeds
its own; that must not be reused. A blank key degrades to the next rung and
never fails anything.

### Rung 4 — Radarr and Sonarr ❌ NOT BUILT as an artwork rung

Last resort for describing. Already the first resort for matching (§1).

### Rung 5 — TMDB 🟡 BUILT, but currently sitting in rung 2's place

Demoted to last resort rather than removed. Removing it is a separate change
once Apple is proven against real files.

## 3. Where artwork gets written

| Path | Mechanism | State |
|---|---|---|
| A repair that is rewriting anyway | extra ffmpeg input, mapped last, `attached_pic` | ✅ built |
| An arrival needing no conversion | `writeArtwork` into the header after the copy | ✅ built |
| A Library file, edits only | `writeArtwork` in place, no film copy | ✅ built |
| A file that already has artwork | left alone unless **Replace** is ticked | ✅ built |
| MKV | never | ✅ by design |

A picture is only ever written into the existing free space in the header. If it
does not fit, nothing is written and the file says so. The header is never
appended past the film.

## 4. What the interface should do

| Capability | State |
|---|---|
| Show the picture a file carries | ✅ built |
| Show it beside what would be written | 🟡 arrivals only — see §7.5, and R19 |
| An empty slot on a file with no picture | ✅ built |
| **Copy the artwork to the clipboard** | ❌ not built |
| **Paste an image in to set it** | ❌ not built |
| **Apply artwork fixes in bulk during Library ingestion** | ❌ not built |
| Pick from all candidates (Subler's ArtworkSelector) | ❌ not built, not confirmed |
| Remove artwork | ❌ not built, not confirmed |

## 5. The structural problem to fix first

`artworkFinder` injects its transport (`ask` and `get`) but reaches around that
seam for the vocabulary, calling `imageRequests` and `imageUrl` directly. So
adding Apple means **editing the ladder** rather than adding a provider.

Before Apple: have `ask` return `{url, aspectRatio}` and move path and URL
construction inside the provider. Also `metadata/artwork.ts` is generically
named but wholly TMDB; `from: 'themoviedb.org'` is a literal that reaches the
user in three places and is asserted in tests.

## 6. Everything else known to be unfinished

- **30 deferred findings** from the final review, triaged in
  `docs/superpowers/reviews/2026-12-21-artwork-final-review.md`.
- **A file with no artwork and nothing else wrong** can now be given one — this
  was fixed, but it is the majority case in this library and deserves a real
  check against actual files.
- **`place.ts` writes `Show/Season NN/`** into a library that has no season
  folders anywhere. Recorded in the previous spec §10, still out of scope, still
  wrong.
- **Episode stills** — Apple serves per-episode images. A non-goal so far.
- **No fifth predicate was found** that reports a file repaired without
  repairing it, but the search was by reading, not by mechanism. The negative is
  not proven.
