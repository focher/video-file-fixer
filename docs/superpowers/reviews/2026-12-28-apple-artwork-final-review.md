# Final whole-branch review — 2026-12-28 Apple artwork

Branch `main` at `6ebf7d0`. 15 commits, 24 files, +4011/−101, base `de0dc80`.
Read-only review. Tree left clean.

## Verdict

**One Critical finding.** Everything else is Minor. The four tasks are
individually sound and the per-task reviews did their job; the defect below is
only visible from the cross-task view, because it is an interaction between the
staged-poster *naming* scheme (Task 3's and the ladder's shared convention) and
the *fan-out* Task 4 introduced. No task owns it alone.

## Verification observed

| Gate | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npx vitest run` | **2633 passed**, 177 files passed / **1 skipped** (178) |
| `npm run renderer:build` | exit 0 |
| `cd src-tauri && cargo check` | exit 0 |

## Hygiene confirmed

- **No attribution anywhere.** `git log de0dc80..HEAD` bodies and the whole diff
  grep clean for `co-authored`, `generated with`, `claude`, `anthropic`. The
  Anthropic translation provider is untouched by this diff.
- **Former name absent.** No `plexfixer` / `plex fixer` / `plex-fixer` in the diff.
- **`src/shared/release-notes.ts` not touched at all** by any of the 15 commits,
  so prettier cannot have reached it. Version is still `0.8.8`; the plan's
  release step has not been taken yet, which is correct at this point.

---

## Critical — two repairs can be staged to one hidden file, and the second reports `blocked`

### The mechanism

`stagedArtworkPathFor(filePath, kind, paths)` (`library-artwork.ts:108`) is a
pure function of the media file's **directory + stem + image kind**. Both
producers use it:

- `stagePastedArtwork` (`pasted-artwork.ts:166`) — Task 3
- `libraryArtwork().stage` (`library-artwork.ts:256`) — the ladder, driven in a
  loop by `artworkForSelection` — Task 4

The design assumes one staged picture per media file. `pasted-artwork.ts` states
it outright: *"a file can only ever be waiting on one picture at a time"* and
*"whoever cleans one up cleans up the other"*. Task 4 made that assumption false
without changing the naming scheme.

`PosterStore.remove` (`library-artwork.ts:76`) deletes the file **and clears
every job holding that path**:

```ts
function remove(path: string): void {
  const go = staged.get(path)
  staged.delete(path)
  for (const [id, owned] of held) if (owned === path) held.delete(id)   // ← all owners
  if (go) void go().catch(() => undefined)
}
```

So when two jobs hold one path, the first job to end sweeps the file out from
under the second.

Nothing guards against it: `App.tsx` `giveArtwork` has no check for a file that
already has a job queued, and `absorbProbes` stores the **pre-repair** probe, so
`coverArtStreams(file)` in `oneFileInTheRun` still reads "no picture" for a file
whose artwork repair is queued but not yet run.

### Reachable in one user action

Two editions of one film in one folder — `Dune (2021).m4v` and
`Dune (2021).mp4` — is a shape this app explicitly knows about; it ships
`findDuplicates`/`removeDuplicates` for exactly it. Select both, press
**Give artwork**. Reproduced against the real `artworkForSelection`:

```
ROWS: [
 { "f": "Dune (2021).m4v", "o": "given", "p": ".../library/.Dune (2021).artwork.jpg" },
 { "f": "Dune (2021).mp4", "o": "given", "p": ".../library/.Dune (2021).artwork.jpg" }
]
BOTH ROWS SHARE ONE STAGED PATH? true
HIDDEN FILES ON DISK: [ '.Dune (2021).artwork.jpg' ]
```

Two `given` rows, one file on disk. `App.tsx` then queues two repairs, both
holding that path. The first finishes and sweeps it; the second finds nothing
there. Reproduced through the real `RepairRunner`:

```
STATE: done  OUTCOME: blocked
MESSAGE: no artwork written; the file is unchanged
LOG: … | No artwork: the picture that was found is no longer there | …
     Nothing was written. It was staged at …/.Dune (2021).artwork.jpg and is now gone.
```

`ARTWORK_ROW['not-written'].outcome` is `'blocked'` (`runner.ts`) — the red
"something is wrong with this file and this app cannot fix it" row — on a file
that is perfectly healthy and whose only problem is that a *sibling job took its
picture*. That is a repair mis-reported for the sake of a picture, which the
governing rule grades Critical.

Note the irony: Task 4 deliberately reclassified `no-room` from `blocked` to
`already-right` precisely so that a picture could never put a red row on a
healthy file. This path reintroduces that outcome through a different door.

### Second consequence: a hand-pasted picture is silently replaced

The same collision discards a deliberate user choice. `oneFileInTheRun` calls
`picker.stage({ file, targetContainer: 'mp4', mode: 'safe-remux' })` —
**with no `edits`** — so the "a picture already chosen" guard at
`library-artwork.ts:193` cannot fire in the bulk run. That guard exists for
exactly this case; its own comment says looking anyway would mean *"the caller
would write it over the answer already settled — the one outcome nobody could
want, and most likely in exactly the case the paste exists for: a file with no
picture, in a folder whose neighbours have one that is wrong."*

Reproduced: paste a green poster on `The Show - S01E02.m4v` (staged as
`.The Show - S01E02.artwork.jpg`), save — the repair queues behind whatever else
is in the queue. Then run **Give artwork** over a selection containing it:

```
BULK ROWS: [{ "o":"given", "from":"the other files in Season 1",
              "p":".../.The Show - S01E02.artwork.jpg" }]
SAME BYTES AS PASTED? false
pasted len 3472  now len 3473
```

The neighbour's red poster is now sitting at the pasted picture's path, and the
queued repair will mux *that* into the film. The banner says "given a picture …
from the other files in Season 1"; the user is never told their paste was
discarded. The window is as long as the queue is deep — an artwork repair queued
behind a two-hour transcode waits two hours.

### Suggested direction (not applied)

Make the staged name unique per staging rather than per media file — e.g. fold
a short random suffix or the job/run id into `stagedArtworkPathFor`. That keeps
the "obviously this app's, obviously about that film" property of the name,
keeps one owner per file, and makes `remove`'s hold-clearing loop correct again.
A cheaper patch — having `oneFileInTheRun` skip a file that already has a staged
poster, and `giveArtwork` skip a file with a job in flight — closes the two
reproductions above but leaves the shared-name hazard in place.

---

## Minor

1. **`Poster (2:3)` no longer describes what the setting produces.**
   `SettingsPanel.tsx:686` offers `Poster (2:3)` (0.667). Task 1 put Apple ahead
   of TMDB, and Apple's `contentImageTall` is 1680×3636 ≈ 0.462 — about 1:2.16 —
   as `apple-artwork.ts:19` itself records. The label was true when TMDB was the
   only fetcher; nobody revisited it when the rung above it changed shape.
2. **Task 4's new copy names one database as though it were the only one** —
   the pattern Task 2 was dispatched to remove. The Give-artwork menu hint reads
   "from the files beside it, and **from tv.apple.com** for the ones with nobody
   beside them", omitting TMDB, which is still in the ladder behind Apple. Not
   false, but the same shape of claim Task 2 corrected in three other places.
3. **`library-artwork.ts:18` says pictures are staged "as one hidden file per
   repair".** They are one hidden file per *media file* — which is the root of
   the Critical above. Same for `pasted-artwork.ts`'s "a file can only ever be
   waiting on one picture at a time".
4. **`IntakeRun.pendingArtwork`** (`intake/run.ts:653`) is an unbounded
   `Map<string, ArtworkAnswer>` holding full picture bytes. Out of this diff's
   scope (`intake/run.ts` is untouched), but it means commit `6ebf7d0`'s
   "Hold a few pictures at a time, not one for every show" is true of the
   finder's cache and not of Arrivals as a whole.

---

## The six areas, answered

1. **Cross-task interactions.** One real defect, Critical, above: Tasks 3 and 4
   share `stagedArtworkPathFor` and `PosterStore`, and Task 4's fan-out breaks
   the one-picture-per-file assumption both rely on. Paste→bulk, bulk→bulk, and
   a single bulk run over two same-stem files all reach it. Bulk→paste is safe
   (the dialog is modal and drops its staging on unmount unless handed over).

2. **Staged-poster lifecycle.** No poster is ever *orphaned* by the paths this
   plan added — I traced all of them and the ownership wiring is genuinely good:
   `enqueue`'s synchronous-`skipped` case is covered by the immediate
   `noteJob(job)` at `tauri.ts:1925`; a failed `enqueue` drops at `:1907`; a
   vanished library row drops in `applyMetadata`; `giveArtwork`'s `finally`
   drops every `given` row the queue did not take; the dialog's unmount drops an
   unsaved paste; a JPEG-over-PNG re-paste drops the differently-named first
   file. The defect is the opposite failure — *premature* removal plus
   clobbering, not a leak.

3. **Shared code and other callers.** Verified: Arrivals is sequential.
   `IntakeRun.advance` is a `for (…) await this.step(…)` loop
   (`intake/run.ts:464`), reaching the finder through the single
   `artworkFor` → `finder().find` call site at `:852`, inside `convert`, inside
   `identify`, inside that loop. The only other `artworkFinder` caller is
   `library-artwork.ts:159`, driven by the equally sequential
   `artworkForSelection` loop. Nothing in this diff makes concurrent use
   reachable — and if it became reachable, `heldPictures` eviction degrades to a
   re-read via `bytesOf`, not to a wrong answer. Safe.

4. **Truthfulness of user-facing claims.** The two known falsehoods are properly
   fixed: the settings hint now says artwork "works without a key — the one
   above just gives it more places to look" (true: Apple needs none), and the
   bulk log says "a picture already chosen for this file" rather than "pasted in
   by hand" (true of both producers). Sweeping the rest turned up Minors 1 and 2
   only. The banner claims check out: "Each file is finished before the next is
   started" matches the sequential loop with `stopped` polled before each file;
   the "nothing is set up to work out which film this is" advisory is correctly
   gated on `!anythingAskable` for both kinds.

5. **Shipped behaviour vs the spec's ladder.** Shipped is **neighbour → Apple →
   TMDB**, which is exactly what the plan scoped. The shape setting is honoured
   by Apple as the spec requires — `WANTED = { wide: ['posterArt',
   'contentImageTall'], poster: ['contentImageTall', 'posterArt'] }`, each
   falling back to the other — and rung 1 deliberately ignores it, also per
   spec. Spec rungs 3 (Apple art + TheTVDB metadata) and 4 (Radarr/Sonarr as an
   artwork rung) are **not built**; the spec already marks both ❌, and no task
   in this plan claimed them. So: matches the plan in full, matches the spec as
   far as the spec says it is built — with the one caveat that the Settings
   label still describes TMDB's aspect ratio (Minor 1).

6. **Test suite integrity.** Not weakened. 2593 → 2633. `git diff --numstat
   de0dc80..HEAD -- tests/` shows deletions in exactly two files, six lines
   total, all accounted for:
   - `artwork-providers.test.ts` (−4): the test pinning the provider list as
     `['themoviedb.org']` and a two-line fixture, rewritten because Apple was
     deliberately added ahead of it.
   - `artwork-library.test.ts` (−2): one `asked()` assertion **strengthened**
     from one URL to two (Apple's handshake plus TMDB's refusal), and the
     `blocked` → `already-right` outcome pin, which is the deliberate
     reclassification of "no room" with a commented rationale.
   Every other test change is an addition. The new files add 1813 lines of tests
   across five files.
