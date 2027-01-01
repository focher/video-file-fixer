# The whole remaining backlog, in the order it gets done

Written 2026-12-29, when the standing instruction became *do all of it*: the
0.8.10 loose ends, rules-and-actions releases 2, 3 and 4, and the thirty
deferred artwork findings. This file is the map. It outlives any one session,
and a session that has lost its place reads it before doing anything else.

Each release below gets its own plan under `docs/superpowers/plans/` and its
own execution run. **Nothing here is started without the release above it
being shipped**, except where a line says otherwise.

Version line stays **0.8.x**. A new minor is the user's call and nobody
else's.

---

## Release 0.8.11 — the lookup loose ends — **SHIPPED 2026-12-29**

Three things the lookup-order work left behind.

1. **TheTVDB becomes a naming source.** One more entry in
   `METADATA_PROVIDERS`, written against the published v4 documentation and
   not against a guess. It joins `namingOrder` like any other id; a person
   who wants it ticks it on and pastes a key. It is **not** added to
   `artworkOrder` in this release.
2. **A rung that cannot be used stops costing a lookup.** Today
   `artwork-source.ts` calls `identify` when a provider rung is *reached*,
   not when it is *usable*, so `['neighbours','tmdb']` with no key still
   pays for a match nobody can spend. Recorded as R27 in the lookup-order
   ledger and deferred there; it is not a regression, the old code paid it
   unconditionally.
3. **The by-hand pass.** There is no DOM in this test suite, so
   `SourceOrderList`'s real rendering, its keyboard route and its "not set
   up" notices are pinned by reading the source. One pass in the built app,
   with findings written down.

### What 0.8.11 actually cost, and what it left behind

Shipped as `v0.8.11`. Two things worth carrying as lessons rather than
as tasks:

- **The release was tagged on a green suite and failed its own build.**
  jsdom supplies `localStorage` under the node CI runs and not under the
  node on this machine, so a test that leaked a persisted preference
  passed here and failed there. Fixed at the environment rather than in
  the test (`tests/dom/setup.ts`). The 0.8.9 lesson was "CI has no
  ffmpeg"; this one is "CI is a different browser".
- **Every outward link in the app had been dead**, through no fault of
  this release: the app could ask for a browser but had never been
  granted a URL scope. Found only because the attribution work needed a
  link that worked.

**Carried into 0.8.12**, all found by the whole-branch review or its
re-review and all deliberately not fixed in 0.8.11:

1. **`withCredits` clobbers the synopsis.** `overview` and
   `seriesOverview` are not in the preserved list, so TMDB's prose
   replaces TheTVDB's on a match still labelled `tvdb` — and because
   TMDB is addressed by TheTVDB's season and episode numbers, a series
   whose orderings disagree (anime, aired versus DVD) gets a genuinely
   wrong episode's synopsis. One line to fix. **The whole-branch
   review's cleared finding that "a TheTVDB match is not sent round to
   TMDB for credits" is stale and must not be carried forward as
   settled.**
2. **Arrivals' converted repairs** (`tauri.ts:501` → `intake/run.ts:570`)
   pass `edits` and no `lookup`, so no credit flag is set, yet the job's
   first log entry prints the naming template applied to
   TheTVDB-derived tags.
3. `buildDiagnosticsReport` (`report.ts:552`) truncates a log entry's
   detail to six lines, and the credit sits at index 5 — inside, but
   exactly on the boundary.
4. `LookupNote.match` is optional; making it required would turn a
   future omission into a compile error rather than a missing credit.
5. **Whether TheTVDB supplies a TMDB id at all is unverified.** The code
   reads `remote_ids` for one and fails safe if absent, but no live call
   was made and the recorded specification does not enumerate
   `sourceName` values. If it supplies none, a file TheTVDB identified
   still cannot get artwork from themoviedb.org.

## Release 0.8.12 — subtitle tracks get identities

Rules-and-actions **Part 2**, specified at
`docs/superpowers/specs/2026-12-15-rules-and-actions-review-design.md:375`.
The largest engine piece left. A classifier (`junk` / `duplicate` / `forced`
/ `sdh` / `full`), a **Subtitle track names** rule that ships switched off,
cue counts taken off the `ffprobe -show_streams` call already being made,
and cue text extracted inside the repair's own ffmpeg invocation rather than
in a second pass. `looksForced()` and `looksSdh()` take the classification as
their first source of truth, which is what makes `track-order` and
`track-default-subtitle` start working at all.

Chapter tracks are not subtitle tracks and are excluded by handler type
wherever the container is read directly.

## Release 0.8.13 — artwork: the gap check and the deferred findings

Two things that belong together because they touch the same files.

1. **Part 3 gap check.** Most of Part 3 shipped in 0.8.9 and 0.8.10. What is
   wanted is an audit against the spec text, not a rebuild: what the design
   asked for, what is actually there, and a short list of the difference.
   Anything the audit finds is fixed in this release.
2. **The thirty deferred findings** at
   `docs/superpowers/reviews/2026-12-21-artwork-final-review.md`. Triaged
   first — some will have been overtaken by 0.8.9 and 0.8.10 — then fixed.

## Release 0.8.14 — the restructure (shipped)

The restructure half of Part 4: *Bulk* became **Actions** in all three lists,
with a row menu built from the same list; Force lossless remux and Force
transcode became options inside Repair; Rescan moved to the list controls;
selection behaves the same in the Library, Arrivals and the Queue; and Settings
went from twelve sections to seven, with each rule's dials on its own card.

## Release 0.8.15 — connections and three Arrivals faults (shipped)

Not from this backlog. A Test button beside every entry in Connections; the
duplicate Settings button off the Arrivals toolbar; and three faults that met
in `intake/run.ts` — artwork and naming asked the hold folder instead of the
library root, hand-identified files reached no service rung, and the dismiss
rules only ever looked at waiting rows. Underneath them, the box walker in
`itunes-atoms.ts` could not step over a 64-bit `mdat`, so every tag on a film
over four gigabytes read as empty.

## Release 0.8.16 — the diagnostics report stopped erasing itself (shipped)

A night of watching a folder used to push the whole day out of the running
account the report is built from; repeated lines now fold, the timings cover
the session rather than whatever survived, and there is a section for the
arrivals conveyor.

## Release 1.0.0 — the app updates itself (shipped)

Checks the releases page at launch, offers what it finds in About, and
refuses to install while a repair is running or queued or an arrival is
part-way through the conveyor.

## Release 1.0.1 — the Dolby Vision working file goes local again (shipped)

A regression from 0.8.15: giving Windows a volume id made chooseScratch's
same-volume refusal fire, and the Dolby Vision conversion was taking its
working directory from that decision — so the intermediate went to the
source folder, on a share.

## Release 1.0.2 — the workbench

The other half of Part 4, from the audit at
`docs/superpowers/reviews/2026-12-30-part4-audit-a-workbench.md`.

The Library panel becomes the workbench: a fixed action bar, actions opening
inline beneath it with the track list still visible, `SubtitleDialog` deleted,
and per-track Translate and Resync becoming queued actions like everything
else.

---

## Parked — both done, 2026-12-31

The user asked for the backlog to be cleared, so neither is parked any more.

- `place.ts` writing `Show/Season NN/` into a flat library. **Done.** An
  existing series folder that keeps its episodes loose now wins; a new one,
  or one that already has a season folder, gets the Plex layout as before.
- Thai wrongly assigned `WIDE_LINE_LIMIT = 16` in the cue splitter.
  **Done.** "No space to break at" and "twice as wide" were one predicate
  and are now two. Thai keeps the first and gets the full forty-two, and no
  break lands before a combining mark.

---

## Standing constraints that bind every release here

- **Primary directive.** A file this application has fixed and approved as
  optimal must direct play on a remote Plex client. Approval never depends on
  what this machine can do.
- `/Volumes/MEDIA` is **read-only**. Never write to the seedbox, Movies or TV
  Shows folders, or any file in them.
- Never credit Claude as a contributor or committer.
- Never reference the previous product name anywhere.
- Releases stay on **0.8.x**. After publishing, delete every older GitHub
  release so exactly one remains; tags are kept.
- Signed, never notarized. Never ask for an Apple Developer account.
- CI has no ffmpeg: a green local suite can still fail the release build.
  Gate every ffmpeg-dependent test.
- `src/shared/release-notes.ts` is not prettier-formatted. Add entries by
  hand; never run prettier over it.
