# Final re-review — the fix wave at `9b828e7`

Read-only re-review of the last fix wave before release. Branch `main`,
`9b828e7`, tree clean at start and at finish.

## Verdict

**Critical ADDRESSED.** Both halves. The naming change makes two media files
sharing a stem wait on two distinct hidden files, so one repair's cleanup can
no longer reach another's picture; and `PosterStore.spokenFor` stops the bulk
run writing over a picture somebody chose, and says so in a word of its own
rather than reporting a success that did not happen.

No new Critical. One Minor (below), plus one test-coverage gap.

## Gate, observed

| Command | Observed |
| --- | --- |
| `npm run typecheck` | exit 0, clean |
| `npx vitest run` | **177 files passed, 1 skipped; 2636 tests passed, 0 failed**, 41s |
| `npm run renderer:build` | exit 0; only the pre-existing chunk-size warning |
| `cd src-tauri && cargo check` | exit 0, clean |

Matches the implementer's claim of 2636 exactly. `tests/artwork-bulk.test.ts`
runs 18 of 18 — its `it.skipIf(!enabled)` gate (`FFMPEG && FFPROBE`) is
satisfied here, so the two new reproduction tests really execute.

## Mutations

Every mutation grep-confirmed as landed before its result was read. Restored
by `cp` from `…/scratchpad/rr3/`, never `git checkout --`.

| # | Mutation | Grep confirmation | Result |
| --- | --- | --- | --- |
| M24 | `stagedArtworkPathFor` back to the stem (`spokenFor` left in) | `paths.basename(filePath)}.artwork` → **0 hits**; `spokenFor: (path) => staged.has(path)` → 1 hit | **8 failed / 10 passed** in `artwork-bulk` |
| M25 | the run no longer asks whether a picture is waiting | `outcome: 'spoken-for' }` → **0 hits**; naming intact (1 hit) | **1 failed / 17 passed** — "leaves a file alone when a picture is already waiting for it" |
| M26 | `spokenFor` asks `held` instead of `staged` | `spokenFor: (path) => staged.has(path)` → **0 hits**; `held.values()].includes(path)` → 1 hit | **1 failed / 17 passed** — the same paste test |
| M27 | the poster label promises 2:3 again | `Poster (2:3)` → 1 hit, `Poster (tall)` → **0 hits** | **1 failed / 14 passed** in `artwork-display` |
| M28 (mine) | the guard checks only the `jpeg` candidate name, not `png` | `['jpeg', 'png'] as const` → **0 hits** | **survived** — 77 passed across the three artwork test files |

Their table reproduces exactly on M24–M27.

### Defence in depth — verified, not taken on trust

Under M24 (naming reverted, `spokenFor` intact) the collision test fails on
semantics rather than on a string:

```
AssertionError: expected [ 'given', 'spoken-for' ] to deeply equal [ 'given', 'given' ]
```

So with only the naming broken, the second file is **not** clobbered, **not**
falsely reported as given, and **not** a red row — it is refused honestly. The
claim holds: both fixes must break to get the original defect back. The
degraded state is "a file that should have got a picture didn't", which is the
right way round to fail.

## The `staged`-versus-`held` decision — independent judgement

**They are right, and `held` would be a non-fix.** `PosterStore.hold` is called
only from the two places that have a job id — `tauri.ts:1913` after a successful
`enqueue`, and the bulk caller in `App.tsx`. The paste path
(`tauri.ts:962`, `stageArtwork`) calls `keep` and nothing else, so a pasted
picture that has not yet been saved is in `staged` and will never be in `held`.
That is precisely the hazard window the Critical described: paste, don't save,
run the bulk action. `held` cannot see it. M26 demonstrates this directly.

**`staged` is also the right set, not merely a larger one.** Its two entry
points are the only two writers of a staged poster, and every exit —
`dropArtwork` on dialog unmount without save (`MetadataDialog.tsx:217`), the
re-paste-over case (`:353`), the row-vanished case (`App.tsx:1045`), the
unqueued bulk row (`App.tsx:1183`), the enqueue-threw case (`tauri.ts:1907`),
and `noteJob` on `done | failed | cancelled | skipped` — goes through `remove`,
which deletes the map entry synchronously before the unlink is even attempted.
So the set is tightly scoped to "a picture somebody chose that nothing has
consumed yet", which is exactly the question the run needs answered.

**`spoken-for` is honest.** It is reachable only when a picture is genuinely
waiting at the name the run would write; the run cannot stage and then report
`spoken-for` for the same file (the guard runs before `stage`, once per file,
and the selection is deduplicated by `actionableSelection`). Conversely a file
cannot read `given` while a chosen picture waits, since the only way out of
`staged` also removes the file. The word — "already waiting on one" — is
counted outside `artworkRunProblems`, so it never shows as a fault.

## Every consumer of the naming change

`git grep` over `src/`, `src-tauri/src/`, `tests/` for `.artwork.` finds exactly
**two** places that build such a name:

- `src/shared/plex/library-artwork.ts:135` — `stagedArtworkPathFor`, shared by
  the ladder (`:280`), the paste (`pasted-artwork.ts:175`) and now the guard
  (`:493`). Paste and ladder therefore still agree, which is the property that
  has to hold.
- `src/shared/intake/run.ts:706` — Arrivals, which joins its own destination
  folder and stem and records the result **by value** in `artworkFiles`;
  `dropArtworkFile` (`:717`) deletes by reading that map. Untouched, as ruled.

Confirmed point by point:

- `isTemporaryName` (`src/shared/temporary.ts:31`) matches
  `^\.videofilefixer-(?:[0-9a-f]{12}|\d+)-.` only. It matched neither the old
  shape nor the new; the sweep in `scan.ts:135` is unchanged either way.
- `is_media` (`src-tauri/src/host.rs:408`) lowercases `Path::extension` and
  compares whole. A `.m4v` sitting mid-name is invisible to it. The Rust side
  has no other mention of artwork at all.
- `artworkFinder`'s `READABLE` (`artwork-source.ts:211`) is
  `{.m4v,.mp4,.mov}` and is applied via `paths.extname`, so a staged `.jpg`
  is never mistaken for a neighbour to read a poster out of.
- No test anywhere still pins the old shape (`git grep` for
  `artwork.jpg|artwork.png` in `tests/`, excluding the new
  `.<ext>.artwork.` form, returns nothing).

**Nothing reconstructs a staged name in order to delete it.** Both stores hold
paths by value (`posterStore`'s `staged`/`held` maps, and `IntakeRun.artworkFiles`),
and there is no sweeper, regex or glob anywhere that would go looking for the
old shape. Checked directly rather than accepted: the claim is correct, and it
is the claim that would have stranded files had it been wrong.

Worth recording: the new name is injective per directory — two distinct media
basenames in one folder cannot produce one staged name — so the class of defect
is closed rather than narrowed.

## Nothing in the artwork path throws

The new code is a `Map.has` and three pure `HostPaths` calls
(`dirname`/`basename`/`join`), and it sits inside `oneFileInTheRun`'s existing
`try`, whose `catch` degrades to `could-not-look` for one row. `spokenFor` has
no I/O. `remove`'s unlink stays `void …catch(() => undefined)`. The governing
rule — a picture is never worth failing a repair over — still holds.

## The Minors

**tv.apple.com as the only online source.** All three user-facing spots are
fixed (menu hint, summary banner, and the comment above it). `git grep` for
`tv.apple.com` in shipped TS now returns three hits, all in
`src/shared/metadata/apple-artwork.ts` — two are that provider's own header
comments, and `:329` is `name: 'tv.apple.com'`, which is the *attribution* a
`given` row shows after the fact ("Taking the artwork from tv.apple.com"). That
one is accurate and should stay: it names the source that actually answered,
which is the opposite of the falsehood Task 2 removed.

**`Poster (tall)`.** Accurate, and the right half to change. `TARGET` in
`metadata/artwork.ts:37` is `{ poster: 2/3, wide: 16/9 }` with a comment that
already says it is source-neutral; `pickImage` sorts by distance from it and
takes the nearest. Its own comment records TMDB posters at 0.667 and Apple's
`contentImageTall` at ~0.46 — so "2:3" was a promise one source keeps and the
other misses by a wide margin, while "tall" is true of both. Leaving
`Wide (16:9)` is right for the same reason read the other way: that comment
records TMDB backdrops at 1.778 and Apple's `posterArt` as 16:9, so every
service asked actually serves it and the label is not a promise anyone breaks.
The new hint sentence carries the caveat without naming a service, which keeps
it consistent with the fix above.

## New findings

**Minor — a staged path can outlive its usefulness and refuse a later run.**
`App.tsx:1055` (`applyMetadata`) drops the pasted `edits.artworkPath` when the
library row has vanished, but not when `jobs.enqueue` returns fewer jobs than
it was given. It can: `tauri.ts:1928` catches a per-file failure, pushes it to
`refused`, and returns the shorter list. If analysis throws *before* the ladder
hands the pasted path back as `picture` (so `tauri.ts:1907`'s drop never runs),
the path stays in `staged` for the life of the process. Pre-release this was
litter only — a hidden file nobody reads. With `spokenFor` it also means that
file reports `spoken-for` in every subsequent bulk run of the session and is
never given a picture. Narrow: it needs a metadata save carrying a paste on a
file that became unreadable between the dialog opening and Save, the user sees
the enqueue refusal, and a restart clears it. The bulk path already guards for
exactly this shape at `App.tsx:1181-1184`; the single-file path does not.
Noting it rather than recommending a change at a release gate.

**Gap — the `png` candidate name is unexercised (M28).** The guard checks both
`jpeg` and `png` candidate names, which is correct: a clipboard paste is
commonly a PNG and `stagePastedArtwork` honours `artwork.kind`. But no test
covers paste-a-PNG-then-run-bulk — dropping `'png'` from the array leaves all
77 artwork tests green. The code is right; the branch is unpinned.

## Hygiene

- **No attribution of any kind.** `git log -1 --format=%B` is a single subject
  line. Author and committer are `Timothy Weaver
  <timothyweaver+github@gmail.com>`. A case-insensitive sweep of `src/`,
  `src-tauri/src/`, `package.json` and `README.md` for
  `co-authored-by|generated with|claude|anthropic` returns only the subtitle
  **translation provider** (`shared/subtitles/llm.ts`, `types.ts:929`,
  `src-tauri/src/net.rs` allowlist, two README lines) — a shipped feature, not
  a violation.
- **The former product name appears nowhere** in tracked source; the single
  `git grep -i plexfixer` hit is inside an earlier review document, quoting the
  check itself.
- **`src/shared/release-notes.ts` not reformatted** — not in the fix diff, and
  last touched by `54fe09d` ("Release 0.8.8").

## Tree

Clean. `git status --porcelain` empty, `HEAD` still `9b828e7`. All mutations
restored by `cp` from the scratchpad; no reproduction test was written, so
none needed deleting.
