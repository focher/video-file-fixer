# Release 0.8.13 — artwork: what the design asked for and never got

**Spec:** `docs/superpowers/specs/2026-12-21-artwork-design.md`, plus
Part 3 of `docs/superpowers/specs/2026-12-15-rules-and-actions-review-design.md`.

**Built from two read-only investigations, both committed at `cdfa20c`:**
- `docs/superpowers/reports/2026-12-30-artwork-gap-audit.md`
- `docs/superpowers/reports/2026-12-30-artwork-findings-triage.md`

Part 3 is in better shape than the backlog implied. Thirty-six items
shipped as designed, six were superseded by the 0.8.10 lookup-order
setting, three are genuinely missing. Of the thirty deferred findings,
one is Important, fourteen are Minor, four were never defects, one is
already fixed, and nine survive only as a group label the reviewer had
already put in the not-a-defect class.

**So this release is not a rebuild.** It is one design violation, one
dead function, one piece of dangerous advice, one missing source, the
documentation, and a pile of small true things.

---

## The one that matters

`tryArtworkOnly` (`runner.ts:1801-1811`) returns `false` on a remote
host, on any `outputPlacement` that is not `in-place`, on any output
path that differs from the source, and on any non-MP4 container. When it
returns `false` the job falls through to the full repair path, **which
remuxes the film.**

Two user-visible strings promise the opposite — `App.tsx:1570` ("write
it into the header **without copying the film**") and `App.tsx:1721` —
and nothing gates the action. Over a selection it multiplies: four
hundred files is four hundred full film copies.

**This is a design violation, not a surprise.** The design says it twice:

> `artwork-design.md:355` — "…remuxed for a picture. Nothing is appended
> past `mdat`, ever."
>
> `plans/2026-12-21-artwork.md:17` — "**Artwork is never a reason to
> decode a video frame**, and never a reason to remux a file that needs
> no repair."

So the fix is not to warn better. **It is to stop doing it.**

---

## Global Constraints

These bind every task. A reviewer checks them.

1. **Never write to `/Volumes/MEDIA`.** Read-only, always, including any
   test that wants a real file.
2. **Never credit Claude** as contributor, committer or co-author.
3. **Never name the previous product name.** The app is Video File Fixer.
4. **CI has no ffmpeg.** Gate every test that shells out to a real binary
   with `describe.runIf` or `it.skipIf`. Component tests go in
   `tests/dom/`, which is what selects jsdom and `tests/dom/setup.ts`.
5. **The Primary Directive.** A file this app has fixed and approved must
   direct play on a remote Plex client, and approval never depends on
   what this machine can do.
6. **Artwork never costs a remux.** A file that needs no repair is never
   rewritten to gain a picture. Nothing is appended past `mdat`, ever.
7. **Comments say why, not what**, in full sentences, in the voice of the
   files around them. **A comment or user-visible string that asserts
   more than the code does is a defect.** In release 0.8.12 that class
   turned out to be sitting on a real bug six times, including both
   Criticals. Task 1 here is another instance of it.
8. **Tests must be able to fail.** Mutate the thing each test covers and
   confirm it goes red. Report every mutation. Confirm the target text
   occurs exactly once before applying, and undo from a `.bak` copy —
   **never `git checkout --`**.
9. **`src/shared/release-notes.ts` is not prettier-formatted.** Task 4
   edits it by hand and no other task touches it. The release step is the
   controller's.

There is no format script and no prettier gate. Do not run prettier.

## Review Focus

- **Does the app still do what the string says?** Every task here either
  changes behaviour to match a promise or changes a promise to match
  behaviour. A task that does neither has missed its point.
- **Dead exports.** Task 2 exists because a function was built, tested
  and never called. When a task adds an exported function, the reviewer
  checks that something calls it.
- **Bulk scale.** Every change is judged against a selection of 1,900,
  not one file.

---

## Task 1 — artwork stops copying films

**Read first:** `runner.ts:1795-1840` (`tryArtworkOnly`), `:2100-2130`
(where it is called and what happens on `false`), `library-artwork.ts`
(the bulk run), `App.tsx:1570` and `:1721` (the two promises).

**1a. The bulk run refuses rather than remuxes.** A file in a *Give
artwork* selection that cannot take the header edit is **skipped, not
rewritten**, and the reason is recorded on its row. The existing
`ArtworkRunRow` outcome vocabulary is where that reason goes; add one
only if none of them fits, and say why in the commit.

The four reasons a file cannot take it are already enumerated by
`tryArtworkOnly`'s own guards. Name them individually — "remote host",
"not an MP4", "output is not in place" are different answers to the user
and only one of them is something they can change.

**1b. A single-file repair the user started by hand is not changed.**
If somebody opens one file and pastes a picture, a remux is a cost they
chose and can see. **Only the bulk path refuses.** Say so in the code.

**1c. The two strings become true.** `App.tsx:1570` and `:1721`. The
hint should say what the run will skip, not only what it will do.

### Tests
1. A selection of four MP4s in place: all four take the header edit, none
   is remuxed.
2. A non-MP4 in the selection is skipped, with its own reason, and the
   other files still get their pictures.
3. A remote host skips the whole selection with the remote-host reason,
   and no job writes a byte.
4. `outputPlacement` not `in-place` skips, with that reason.
5. A single-file hand repair with a pasted picture still remuxes where it
   must — the bulk refusal did not leak into it.

**Mutations:** make the skip fall through to the repair path and confirm
1 and 2 go red; drop the reason from the row and confirm 2 goes red.

---

## Task 2 — a bulk run says which files it could not do

**Read first:** `library-artwork.ts:553` (`artworkRunProblems`), and
`tests/artwork-bulk.test.ts`, which already covers it six times.

`artworkRunProblems` is exported, tested, and **called from nowhere in
`src/`.** The only failure class a bulk run has surfaces as a bare count.
The data, the extractor and its tests all exist; this is a render.

**This is the second time in two releases that a function was built,
tested and reviewed clean while nothing called it.** The reviewer for
this task checks the caller exists, not only that the component renders.

**2a.** The bulk run's result surface lists the files that failed and
why, using `artworkRunProblems`. Task 1 is what makes that list
non-empty in ordinary use, so the two are read together.

**2b.** A run where nothing failed says nothing — no empty panel, no
"0 problems".

### Tests
1. A run with two failures of different kinds lists both, with their
   reasons.
2. A clean run renders no problem list at all.
3. The list survives a run that was stopped early, and `notReached` is
   not reported as a failure.

**Mutations:** return `[]` from the call site and confirm 1 goes red;
render the list unconditionally and confirm 2 goes red.

Component tests go in `tests/dom/`.

---

## Task 3 — the muxer-refusal adviser stops blaming a healthy track

**Read first:** `command.ts:365-370` (where `outputs` is built),
`ffmpeg-streams.ts:99-107` (`blamedTrack`), and `adviseOnMuxerRefusal`.

Triage finding **#22 [161]**, the only Important of the thirty. The
poster has no entry in `outputs`, and `blamedTrack` silently drops
references it cannot resolve. So a refused *poster* packet plus one
ordinary `[aost#…]` line in the twelve-line stderr tail leaves
`blamed.size === 1`, and the adviser tells the user that a **healthy
audio track** "is the one the muxer refused… nothing about the rest of
the file is wrong" — and advises deleting it.

**Advice to delete a good track is worse than no advice.**

**3a.** The poster gets its `outputs` entry so it can be blamed by name.

**3b.** `blamedTrack` stops dropping what it cannot resolve. An
unresolvable reference must make the adviser *less* sure, not silently
more sure. Decide what it does instead and say why in a comment — the
shape that follows from the bug is that an unresolved reference poisons
the verdict rather than vanishing from it.

### Tests
1. A refused poster packet is named as the poster, not as an audio track.
2. A poster refusal plus one unrelated `[aost#…]` line does not produce
   confident advice about the audio track.
3. A genuine single-audio-track refusal still produces its advice — the
   fix did not mute the useful case.

**Mutations:** restore the silent drop and confirm 2 goes red; remove the
poster's `outputs` entry and confirm 1 goes red.

---

## Task 4 — the release notes stop claiming things that are not so

**`src/shared/release-notes.ts`, by hand. No prettier.**

Three untruths in the 0.8.9 entry, all found by the audit:

**4a.** It says "Artwork is off by default." `src/shared/defaults.ts:122`
is `artwork: true`. It has been wrong since 0.8.9, and it is the sentence
that decides whether anybody ever looks for the feature.

**4b.** It claims the metadata screen shows what-would-be-written side by
side. It does so only *after* a paste — and §7.5 of the design
amendment rejected exactly the thing the note describes.

**4c.** It names "no room" as a bulk-run outcome. The run cannot produce
that outcome.

**Do not rewrite the entry.** Correct the three claims and leave the rest
alone; a shipped note is a record of what a release said, and the repair
is to the false parts only.

### Tests
The existing release-notes test asserts an entry exists per version.
Add one that pins **4a against `defaults.ts`** rather than against a
string — a note about a default should fail when the default moves.

**Mutations:** flip `defaults.ts:122` and confirm the new test goes red.

---

## Task 5 — Radarr and Sonarr can give a picture

**Read first:** `artwork-order.ts:18` (`ARTWORK_SOURCES`, which holds
only `neighbours`, `apple`, `tmdb`), the naming-side Radarr/Sonarr
providers, and `isSetUp`.

The one designed source never built. It is the only remaining answer for
a title with **no neighbour that Apple has never heard of** — and since
Radarr and Sonarr already hold the user's own library metadata, they are
the source most likely to have the right picture for a file this user
owns.

**Largest task here: genuinely new code.**

**5a.** `radarr` and `sonarr` join `ARTWORK_SOURCES` and the artwork
order list, off unless configured, draggable like the rest.

**5b.** `isSetUp` has a wrinkle to resolve first: these two need an
address *and* a key, where the existing sources need a key or nothing.
Resolve it before writing the provider, and say what you decided.

**5c.** Radarr answers about films, Sonarr about series. A film row must
not ask Sonarr. The naming side already knows this — follow it rather
than inventing a second mechanism.

### Tests
1. A film with no neighbour and no Apple answer gets a picture from
   Radarr.
2. A series does not ask Radarr; a film does not ask Sonarr.
3. A source with an address and no key is not offered, and says what is
   missing.
4. The order list honours where the user dragged them.
5. Turning both off changes nothing else.

**Mutations:** let a film ask Sonarr and confirm 2 goes red; report a
keyless source as set up and confirm 3 goes red.

---

## Task 6 — the feature is documented, and Apple is credited

**6a.** `grep -i artwork README.md` currently returns nothing. Artwork is
the largest undocumented user-facing feature in an app that documents
everything else at length. Write it: what the sources are, that the list
is the order *and* the switch, what a bulk run does and what it skips
(Task 1), and the never-remux and never-append rules, which are the two
things a user needs to trust it.

**6b.** Apple's `uts-api` has no attribution notice where TMDB and
TheTVDB both do. Match what the other two get.

This task lands **after** Tasks 1 and 5, because it documents them.

### Tests
None beyond the existing docs checks. This is prose.

---

## Task 7 — the small true things

The fourteen Minor findings still live, from the triage. **[141] and
[144] first** — they are the two that cost a *wrong-shaped picture*
rather than a wasted read.

- **[141]** `sameFilm`'s ` - ` suffix lets an extra donate its picture.
- **[144]** `S02`-style folders unrecognised as season folders.
- **[142]** the film rung does not skip the request's own stem.
- **[143]** `READ_CAP` counts attempts, not reads.
- **[145]** the show listing is unbounded and walked once per season key.
- **[171]** the poster guard accepts a directory.
- **[179]** `pendingArtwork` is never cleared for a held arrival.
- **[233]** `rename`/`lookup` are header-safe only because callers reject
  them — make the type say it.
- **[258]** above 50 rows nothing says why the thumbnails are gone.
- **R14** a staged poster survives shutdown.
- **[160]**, **[147]**, **[162]** — listed in the triage with no reachable
  failure scenario or as unreachable. **Read the triage's entry before
  touching one**, and if it is still unreachable, leave it and say so.
  Do not manufacture work.

Each is a few lines. Group them into commits that share a file.

### Tests
One per finding that changes behaviour, with its failure scenario as the
test name. A finding with no reachable failure scenario gets no test and
no change.

---

## Task 8 — settle the two open questions as documentation

The audit left two things genuinely unspecified, and the next audit will
rediscover them unless they are written down:

**8a.** What `artwork: false` means for a *paste* — the setting governs
the automatic search, but a user pasting a picture by hand has clearly
asked for it. Say which wins, in the design doc and in the setting's own
hint.

**8b.** Whether *removing* a picture is a thing the app does. Today it is
not. Decide, record it, and if the answer is no, say why in the design so
it reads as a decision rather than an omission.

Documentation only. No code.

---

## After all eight

The release is the controller's: version bump in `package.json`,
`package-lock.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` and
`src-tauri/tauri.conf.json`; a release-notes entry added by hand; a run
of the suite with ffmpeg off the PATH before tagging; tag, build,
publish, delete the previous release.

**The notes must lead with Task 1.** A user who has run *Give artwork*
over a large selection on a non-MP4 library has been copying films
without being told, and that is the thing they will want to know first —
not the new sources.
