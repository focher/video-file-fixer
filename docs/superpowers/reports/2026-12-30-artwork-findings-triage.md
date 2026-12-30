# Triage of the thirty deferred artwork findings

*Read-only pass over `main` at `0071cca`, 2026-12-30. Nothing was changed but
this file; `git status` was empty at the start and at the end.*

## What was read, and in what order

1. `docs/superpowers/reviews/2026-12-21-artwork-final-review.md` — the source
   of the thirty. They are the **"Safe to defer (30)"** list at lines 360–399,
   which is the only list in the repo that is explicitly thirty items long and
   the one the backlog points at. The overlapping enumeration in Minor 8
   (line 300) uses open ranges and does not resolve to thirty; it is not used
   here.
2. `…-2026-12-21-artwork-final-rereview.md` — read before judging anything.
3. `…-2026-12-28-apple-artwork-final-review.md` and `-rereview.md`.
4. The code itself: `artwork-source.ts`, `library-artwork.ts`, `command.ts`,
   `ffmpeg-streams.ts`, `runner.ts`, `mp4-tags.ts`, `faststart.ts`,
   `inplace.ts`, `intake/run.ts`, `types.ts`, `tmdb-artwork.ts`,
   `artwork-providers.ts`, `BulkMetadataDialog.tsx`, `SettingsPanel.tsx`,
   `preview.ts`, `tauri.ts`, `host.ts`.

Done in one pass per group, in the order the review groups them.

---

## The thing that blocks a clean triage: the finding texts are gone

The thirty are referred to by number — `[80]`, `[99]`, `[124]` and so on —
and **the document that assigned those numbers no longer exists.** The commit
that preserved the reviews says so outright:

> `f46d2f5` — *"…they are real future work and the scratch workspace they
> lived in is about to go, so they are kept here where the next person to
> touch artwork will find them."*

Only the reviews were kept, not the per-task passes that numbered the
findings. Searched and came up empty: all of `docs/`, the full git history of
`docs/superpowers/**`, deleted paths across every ref, `.superpowers/`,
`.claude/`, and a repo-wide grep for the bracketed numbers.

**Consequence:** eleven of the thirty survive only as a group label —
*"Untested-but-correct paths … Each names a branch whose behaviour I read and
agree with; the gap is a pin, not a bug."* For nine of those eleven there is
no description at all, not even of which file is meant. They are graded
CANNOT TELL below, with what would settle each.

This is not a small bookkeeping loss, but it is a bounded one: the reviewer's
own words put the whole group in the "not a defect" class before it was
deferred, so the work they imply is *writing a test for code already judged
correct*, not fixing anything.

---

## Summary table

| # | Finding | One line | Verdict | New severity |
|---|---|---|---|---|
| 1 | [80] | Untested-but-correct path; text lost | CANNOT TELL | — |
| 2 | [81] | Untested-but-correct path; text lost | CANNOT TELL | — |
| 3 | [99] | Untested-but-correct path; text lost | CANNOT TELL | — |
| 4 | [100] | A test behind `skipIf(!hasFfmpeg)` | NEVER A DEFECT | — |
| 5 | [110] | Untested-but-correct path; text lost | CANNOT TELL | — |
| 6 | [111] | Untested-but-correct path; text lost | CANNOT TELL | — |
| 7 | [112] | Untested-but-correct path; text lost | CANNOT TELL | — |
| 8 | [124] | Untested-but-correct path; text lost | CANNOT TELL | — |
| 9 | [181] | Untested-but-correct path; text lost | CANNOT TELL | — |
| 10 | [219] | Untested-but-correct path; text lost | CANNOT TELL | — |
| 11 | [239] | A gap in `tests/header-only-plan.test.ts` | CANNOT TELL (leaning closed) | — |
| 12 | [240] | A gap in `tests/header-only-plan.test.ts` | CANNOT TELL (leaning closed) | — |
| 13 | [141] | `sameFilm`'s ` - ` suffix lets an extra donate its picture | STILL LIVE | Minor |
| 14 | [143] | `READ_CAP` counts attempts, not reads | STILL LIVE | Minor |
| 15 | [144] | `S02`-style folders unrecognised as season folders | STILL LIVE | Minor |
| 16 | [145] | The show listing is unbounded and walked once per season key | STILL LIVE | Minor |
| 17 | [147] | `names()` declares an inline entry type instead of `HostEntry` | STILL LIVE | Minor (no failure scenario) |
| 18 | [179] | `pendingArtwork` is never cleared for a held arrival | STILL LIVE | Minor |
| 19 | [183] | The preview harness's permanently-`running` job | NEVER A DEFECT | — |
| 20 | R14 | A staged poster survives shutdown | STILL LIVE | Minor |
| 21 | [160] | `args.filter('-i').length - 1` instead of a counter | STILL LIVE | Minor (no failure scenario) |
| 22 | [161] | The poster has no `outputs` entry | **STILL LIVE** | **Important** |
| 23 | [162] | With no real video track the poster lands on `v:0` | STILL LIVE | Minor (unreachable) |
| 24 | [171] | The poster guard accepts a directory | STILL LIVE | Minor |
| 25 | [233] | `rename`/`lookup` are header-safe only because callers reject them | STILL LIVE | Minor |
| 26 | [142] | The film rung does not skip the request's own stem | STILL LIVE | Minor |
| 27 | [218] | The `types.ts` header's justification for its type-only import is false | FIXED | — |
| 28 | [258] | Above 50 rows nothing says why the thumbnails are gone | STILL LIVE | Minor |
| 29 | [66] | Task 1 recorded that nothing was deferred | NEVER A DEFECT | — |
| 30 | — | The Task 1 header entry itself | NEVER A DEFECT | — |

**Counts:** FIXED 1 · OVERTAKEN 0 · STILL LIVE 15 · NEVER A DEFECT 4 ·
CANNOT TELL 10.

Of the fifteen still live, **one is Important and fourteen are Minor.** Two of
the fourteen (#17, #21) have no failure scenario at all and by the brief's own
standard cannot be prioritised; they are listed as such rather than dressed up.

### On "overtaken by 0.8.9 / 0.8.10"

Checked in both directions and the answer is **none of the thirty**.

- No finding among the thirty is premised on a fixed provider ladder or a
  hardcoded order. The TMDB-specific code the review worried about
  (`imageRequests`, `imageUrl`, `parseImages`, the literal
  `from: 'themoviedb.org'`) did move — into `metadata/tmdb-artwork.ts` and
  `artwork-providers.ts`, behind the `ArtworkProvider` seam — but every one of
  the thirty points at rung 1, the command builder, the predicates, or a
  lifetime, none of which the seam touched. The review's Minor 1
  (`imageRequests` returns at most one path) *is* about that code and *is*
  still live at `src/shared/plex/artwork-providers.ts:49` — but Minor 1 is not
  one of the thirty. See the addendum.
- The lookup-order setting did not *introduce* the problem any of the thirty
  predicted either. The one place it could have — `artworkForSelection` now
  shares one finder across the whole selection — makes #16 ([145]) worse at
  scale rather than new, which is noted in that entry.
- Two of the thirty had their severity changed by 0.8.9, not their liveness:
  #22 ([161]) and #16 ([145]) both got worse, because a staged poster is now a
  routine ffmpeg input across a whole library rather than a one-file-at-a-time
  curiosity.

---

## STILL LIVE, with evidence and failure scenarios

### 22. [161] — the poster has no `outputs` entry, and `blamedTrack` will name an innocent track instead — **Important**

**Evidence.** `src/shared/plex/command.ts:365-370`:

```ts
// Not in `mapped`: it has no stream of the input's to point back at, and the
// `-c:v:N copy` line below is all it needs.
if (poster) {
  args.push('-map', `${posterInput}:0`)
  coverOrdinals.push(counters.v++)
}
```

`outputs` is built from `mapped` alone (`command.ts:693-697`), so the poster's
output ordinal resolves to nothing in `src/shared/plex/ffmpeg-streams.ts`.

The review graded this *"only user-visible in a failure that cannot currently
happen"*. That is no longer the right reading, for two reasons.

First, the failure can happen now. 0.8.9 made a fetched picture ordinary: the
Apple provider serves bytes this app only sniffs for magic bytes
(`sniffArtwork`), and the Library's **Give artwork** button runs the whole
ladder over a whole selection. A truncated or odd JPEG that muxes badly is an
ordinary event at 1,900 files, not a curiosity.

Second — and this is the part the original finding understates — the
consequence is not a missing name. It is `blamedTrack`
(`ffmpeg-streams.ts:99-107`) returning the **wrong** track:

```ts
for (const match of message.matchAll(REFERENCE)) {
  const found = outputs.find(…)
  if (found) blamed.add(found.source)      // ← unresolvable references vanish
}
return blamed.size === 1 ? [...blamed][0] : undefined
```

An unresolvable reference is dropped silently rather than disqualifying the
answer. So a stderr tail that names the poster *and* one real track collapses
to exactly one blamed track — the innocent one.

**Failure scenario.** A film is repaired with a staged poster. ffmpeg refuses
the poster's packet and the last twelve lines of stderr
(`ffmpeg-run.ts:173`) hold both `[vost#0:1/mjpeg @ …] Error submitting a
packet to the muxer` and one ordinary `[aost#0:0/copy @ …]` line. The runner
calls `adviseOnMuxerRefusal` (`runner.ts:2965`), which logs at `warn`:

> **audio track #1 (eac3, English, 5.1) is the one the muxer refused.** Its
> data is what ffmpeg will not take — the same track copied on its own fails
> the same way — so nothing about the rest of the file is wrong.
>
> Open this file on the metadata screen and remove that track, and the repair
> goes through without it.

Every clause of that is false, it is stated with no hedge, and the action it
recommends is for the user to delete a healthy audio track from their film.
This is the class the brief flags: a user-visible string asserting more than
the code knows, sitting on a real bug.

**The fix is two lines and the smaller one is the better one.** Give the
poster an `outputs` entry *and* make `blamedTrack` return `undefined` when the
message holds a reference it could not resolve. The second guard closes the
misattribution for every future unmapped output, not just this one.

---

### 13. [141] — `sameFilm` accepts a ` - ` suffix, so an extra can donate its picture — Minor

**Evidence.** `src/shared/plex/artwork-source.ts:271-276`:

```ts
function sameFilm(fileStem: string, stem: string): boolean {
  if (fileStem === stem) return true
  if (!fileStem.startsWith(stem)) return false
  const rest = fileStem.slice(stem.length)
  return rest.startsWith(' {') || rest.startsWith(' - ')
}
```

**Failure scenario.** A folder holds `Dune (2021).m4v` (no `covr`) and
`Dune (2021) - Deleted Scenes.m4v` (carrying a frame grab from the deleted
scenes). The deleted-scenes file sorts first (`candidates.sort` by path,
`:415`), `firstPicture` reads it, and the frame grab is muxed into the film
and reported as *"Taking the artwork from another copy of this film"*. The
user sees a film tile in Plex showing a deleted scene.

**Why Minor and not Important.** The ` - ` form is also Plex's own edition
convention (`Film (1989) - Extended`), where donating the picture is correct
and wanted — so this cannot simply be removed, it has to learn the difference.
And the damage is a wrong *picture* of the right film, which is cosmetic and
reversible, not a file made less playable. It is nonetheless **the only one of
the thirty that can write a wrong image into somebody's film**, against §7.1's
stated rule, which is why it is near the top of the work order despite the
grade.

---

### 14. [143] — `READ_CAP` counts attempts, including ones that transfer no bytes — Minor

**Evidence.** `src/shared/plex/artwork-source.ts:336-352`. `read++` happens
before the read is attempted, and a candidate whose `readArtwork` throws —
vanished file, share dropped, timeout — consumes a unit of the 24-read budget
the same as one that was actually read.

Note the finding's original wording is among those lost; this is the reading
the code supports. The candidate list is already filtered to `READABLE`
extensions in both rungs (`:378`, `:409`), so the *other* plausible reading —
that unreadable containers consume budget — is not true of today's code.

**Failure scenario.** A season folder on an SMB share drops out mid-scan, or
holds two dozen files whose headers cannot be read. The budget is exhausted on
failures, `firstPicture` returns `undefined` at `:339`, and a season that does
have a poster on its twenty-fifth file gets none. The user sees
`nothing found` with no indication that the scan gave up rather than looked.

---

### 15. [144] — `S02`-style season folders are not recognised — Minor

**Evidence.** `src/shared/plex/artwork-source.ts:279-281`:

```ts
function isSeasonFolder(name: string): boolean {
  return /^(season[\s._-]*\d+|specials)$/i.test(name.trim())
}
```

`S02`, `s2`, `Series 2` and `Staffel 2` all fail it.

**Failure scenario.** A library laid out `TV Shows/Landman/S02/`. The scan
treats `S02` as the show folder rather than walking up to `Landman`
(`:370-372`), so only season 2's own files are candidates. Repairing the first
episode of a season where nothing yet carries a picture finds nothing, when
season 1 next door had one. The user sees `nothing found` on a show that
plainly has artwork.

Fails safe: the mistake narrows the search, so it can never reach another
show. Note that `place.ts` writes `Season NN/`, so this only bites libraries
built by other tools — which, per the backlog, is this one's history.

---

### 16. [145] — the show listing is unbounded and re-walked once per season key — Minor (Important if the library is flat)

**Evidence.** `filesUnder` (`artwork-source.ts:316-327`) recurses to
`DEPTH = 3` with no cap on entries, and the scan cache key
(`:427-428`) is `directory \0 show \0 season \0 exclude` — so each distinct
season of each distinct show triggers its own full walk of the same tree.
`artworkForSelection` shares one finder for the whole run
(`library-artwork.ts:450`), which is what makes the repetition visible at
scale rather than per-file.

**Failure scenario, this library's measured layout** (`TV Shows/Show/files`,
per §5.6): the walk is of one show folder, repeated once per season in it.
Eight seasons means eight listings of one folder. Wasteful, not painful.

**Failure scenario, a flat `TV Shows/`:** press **Give artwork** over a
selection of 400 episodes spanning 60 show-and-season pairs. Each pair walks
the entire `TV Shows` tree — ~1,500 entries over SMB — so the run makes sixty
full recursive listings of the library before it has staged anything. The
progress banner advances a file at a time while the window is unresponsive,
which is the exact symptom this user has reported before.

Graded Minor because the measured layout is the first scenario. If the audit
in the 0.8.13 gap check finds flat folders anywhere in the library, this
becomes Important.

---

### 17. [147] — `names()` declares an inline entry type — Minor, **no failure scenario**

**Evidence.** `artwork-source.ts:308` declares
`Promise<{ name: string; isDirectory: boolean }[]>` where `host.list` returns
`HostEntry[]` (`src/shared/host.ts:18-22`).

**Failure scenario: none.** The inline type is structurally a supertype of
`HostEntry`, so adding a field to `HostEntry` still compiles and nothing
observable changes. This is a tidiness note. By the brief's standard it cannot
be prioritised, and it should be done only if the file is open for #13–#16
anyway.

---

### 18. [179] — `pendingArtwork` is never cleared for a held arrival — Minor

**Evidence.** `src/shared/intake/run.ts:653` declares
`Map<string, ArtworkAnswer>` — full picture bytes. It is set at `:939` for a
file with nothing to convert, and cleared in exactly three places: `place`
(`:1162-1163`), `retry` (`:1556`) and `discard` (`:1593`). `hold()`
(`:1253-1283`) clears nothing.

There is a second, sharper half. `release()` (`:1537`) returns early unless
`item.writtenTo !== item.sourcePath` — and the branch that populates
`pendingArtwork` is exactly the one that sets `writtenTo: item.sourcePath`
(`:929`). So a held arrival of that shape cannot be released at all; its only
exits are Retry and Discard.

**Failure scenario.** Arrivals processes a batch overnight. Files that arrive
already in the right shape get a picture found and parked in
`pendingArtwork`; any of those that `check` then holds keeps several hundred
kilobytes of JPEG alive for the life of the process, with no path out but the
user pressing Retry or Discard on each row. Thirty held arrivals is on the
order of ten megabytes that never comes back. Nothing is written wrong and no
file is touched.

---

### 20. R14 — a staged poster survives shutdown — Minor

**Evidence.** `posterStore` is a module-level singleton
(`src/renderer/src/bridge/tauri.ts:214`) whose only removal triggers are a job
ending (`:287`, `:1934`), an `enqueue` that threw (`:1916`), and explicit
`drop` calls. There is no `beforeunload`, no close handler and no sweep —
grepped for all three. The scratch sweeper cannot help either: `isTemporaryName`
(`src/shared/temporary.ts:31`) matches only `^\.videofilefixer-…`, and a
staged poster is named `.<basename>.artwork.jpg`
(`library-artwork.ts:132-135`).

**Failure scenario.** A repair is queued carrying a staged poster. The user
quits the app, or it crashes, before the job ends. A hidden
`.Dune (2021).m4v.artwork.jpg` stays beside the film permanently; nothing in
the app or on the next launch will ever remove it. Over months of bulk runs
that is one orphan per interrupted repair, invisible in Finder, visible to
anything that lists the folder.

Note for whoever takes this: if the library mount is read-only the staging
write fails and returns `undefined` (`library-artwork.ts:290-294`), so there
is nothing to leak — the leak is real only on the writable parts.

---

### 21. [160] — `args.filter('-i').length - 1` instead of a counter — Minor, **no failure scenario**

**Evidence.** `src/shared/plex/command.ts:265`:

```ts
posterInput = args.filter((arg) => arg === '-i').length - 1
```

It counts occurrences of the literal string `-i` among the arguments built so
far, where a counter of inputs is already being maintained next door
(`inputOrdinal`, `:235`).

**Failure scenario: none reachable.** Everything in `args` at that point is a
Vulkan device option, the literal `-i`, a frame rate, or a filesystem path, so
the only way to miscount is a media path that is exactly the two characters
`-i`. The code is correct and brittle, not wrong. Take it only as part of a
fix to #22, which is in the same five lines.

---

### 23. [162] — with no real video track the poster lands on `v:0` — Minor, unreachable

**Evidence.** `command.ts:366-369` assigns the poster `counters.v++`, which is
`0` when `videoTracks` (`:293-295`) is empty. `command.ts:419` then falls back
to a bare `-vf` when there is no primary video stream:

```ts
args.push(primary ? `-filter:v:${primary.ordinal}` : '-vf', filters.join(','))
```

which would apply the filter to the poster.

**Failure scenario.** Requires a repair plan carrying a video filter for a
file that has no real video track. No analysis path produces one: filters come
from the video-transcode work, which is keyed to a video stream. Verified that
`-tag:v`, `-bsf:v` and `-profile:v` are all guarded by `if (primary)`
(`:623-634`) and only the `-vf` fallback is not. Real, latent, and worth two
lines if the file is open for #22 anyway.

---

### 24. [171] — the poster guard accepts a directory — Minor

**Evidence.** `HostStat` carries `isDirectory` (`src/shared/host.ts:24-28`)
and neither guard reads it. `runner.ts:2253-2255`:

```ts
const stated = artworkPath ? await this.host.stat(artworkPath).catch(…) : undefined
const artworkThere = stated && stated.sizeBytes > 0
```

and `putArtworkInPlace` (`runner.ts:1718-1731`) asks only
`!stat || stat.sizeBytes === 0`. The zero-byte half the review noted as closed
is indeed closed, both times.

**Failure scenario.** A directory exists at the staged poster's path — which
on macOS stats with a non-zero size. On the ffmpeg path it is passed as `-i`
and the whole repair fails rather than losing a picture; on the in-place path
`readRange` throws and is caught, so the user gets *"The artwork could not be
written; the rest of the edit stands"*. Reaching it requires somebody to
create a directory called `.Dune (2021).m4v.artwork.jpg` by hand. Real, close
to unreachable, one `&& !stated.isDirectory`.

---

### 25. [233] — `rename` and `lookup` are header-safe only because their callers reject them — Minor

**Evidence.** `src/shared/plex/mp4-tags.ts:180-181` classifies both
`header-safe` under the comment *"Said rather than done: descriptions, costs,
verdicts, and the name."* The safety actually lives in the callers:
`tryTagsOnly` (`runner.ts:1996`) and `tryArtworkOnly` (`runner.ts:1805`) each
refuse when `outputPath !== result.file.path`, which is how a rename shows up;
`tryInPlace` performs the rename itself (`runner.ts:1628-1644`).

**Failure scenario.** None today — all three paths are covered, checked one by
one. The defect is structural: `PLAN_FIELDS` is the table three predicates now
share precisely so that a field's meaning is decided in one place, and these
two entries are the only ones whose correctness is an argument living in three
other files. The failure arrives the day somebody adds a fourth consumer of
`rewriteFields` that does not happen to compare `outputPath`, which is exactly
how the fourth predicate (`inPlaceVerdict`) came to be found. A sentence in the
table naming the guard would retire it.

---

### 26. [142] — the film rung does not skip the request's own stem — Minor

**Evidence.** `fromEpisodes` skips the file being made by name
(`artwork-source.ts:380`); `fromFilm` (`:402-418`) does not — it relies on
`request.exclude`, which `library-artwork.ts:277` sets **only when replacing**.

**Failure scenario.** Repairing `Dune (2021).m4v`, which carries no picture,
with no replace box ticked. The file itself passes `sameFilm` and becomes
candidate zero; `firstPicture` reads its own header, finds nothing, and moves
on. Cost: one wasted header read per film repair and one unit of the 24-read
budget, which composes with #14. Nothing wrong is ever written — the only
file it could copy from is itself, and it has nothing to copy.

---

### 28. [258] — above fifty rows nothing says why the thumbnails are gone — Minor

**Evidence.** `src/renderer/src/components/BulkMetadataDialog.tsx:72` sets
`ARTWORK_ROWS = 50`; `:280` is the whole of the enforcement —
`if (rows.length > ARTWORK_ROWS) return` — and `:519-528` renders the slot
only `{artwork ? … : null}`, with a comment that reasons about why an empty
slot would mislead and then leaves nothing in its place.

**Failure scenario.** The user selects their whole library — 1,900 files — and
opens the bulk metadata screen. Not one row shows a picture, and nothing on
the screen says that nothing was looked at. The honest reading of what is on
screen is *"none of these files has artwork"*, which for this library is the
opposite of the truth. One sentence above the list.

This is the same class as #22 read inside out: not a string that asserts too
much, but the absence of one where the layout asserts something by itself.

---

## FIXED

**27. [218] — the `types.ts` header's justification for its type-only import
was false.** Closed by `c0a1b12` (*"Let the arrows between the types and the
classifier run one way"*, 2026-12-29, in the 0.8.12 work). The header now
states the correction explicitly at `src/shared/types.ts:10-16`:

> *"It is worth being exact about which half of that sentence is doing the
> work, because the obvious shorter version is false. The module imported from
> is not itself nothing but types — `metadata/providers/types.ts` also carries
> a `baseUrl` helper and re-exports the HTTP module — so what keeps this file
> free of dependencies is the `import type`, not the name of the file it
> points at."*

Verified against the only import in the file (`types.ts:25`) and against
`metadata/providers/types.ts`, which does export values.

## OVERTAKEN

None. See *On "overtaken by 0.8.9 / 0.8.10"* above for what was checked.

## NEVER A DEFECT

**4. [100] — a test behind `skipIf(!hasFfmpeg)`.** The review itself called
this *"the repo's established pattern"*, and it has since been promoted to a
standing project constraint: `docs/superpowers/backlog/2026-12-29-everything-remaining.md`
reads *"CI has no ffmpeg: a green local suite can still fail the release build.
**Gate every ffmpeg-dependent test.**"* Removing the gate is now forbidden.
The 2026-12-28 re-review confirms the gate is satisfied locally and the tests
really run here (`tests/artwork-bulk.test.ts`, 18 of 18). Nothing to do.

**19. [183] — the preview harness's permanently-`running` job.** The job is
`id: 'preview-running'` at `src/renderer/src/bridge/preview.ts:437`, in the
browser preview bridge. Grouped with the poster-lifetime findings, the implied
hazard is a job that never ends holding a staged picture forever via
`posterStore.noteJob`. It cannot: the preview bridge stages nothing. Its
`stageArtwork` returns `{ problem: ARTWORK_REFUSED.notStaged }` (`:934`), its
`artwork` reader returns `undefined` (`:929`), and its `giveArtwork` returns
`{ rows: [] }` (`:946`). There is no `posterStore` in the preview bridge at
all — the real one is wired only in `tauri.ts:214`. A dev harness with a frozen
row in it is the harness working as designed.

**29. [66] and 30. the Task 1 header.** Bookkeeping. The review's own words:
*"Already closed (2) — Task 1's [66] records that nothing was deferred. The
remaining entry is the Task 1 header itself."* They pad the list to thirty and
carry no work. They should be struck from any plan rather than scheduled.

## CANNOT TELL

**1–3, 5–10 ([80], [81], [99], [110], [111], [112], [124], [181], [219]).**
Nine findings whose text is lost, with no file named and nothing to search
for. The group label is all that survives: *"Each names a branch whose
behaviour I read and agree with; the gap is a pin, not a bug."*

*What would settle them:* the per-task review documents from the artwork
branch's scratch workspace, which `f46d2f5` records as discarded. If no copy
exists in a session transcript or an external note, nothing in this repository
will recover them and they should be closed as unrecoverable rather than
carried into another release. A cheaper substitute that gets the same value:
run coverage over the artwork modules and write pins for whatever branches
come back uncovered — which is what these nine were asking for anyway.

**11–12 ([239], [240]).** Both about `tests/header-only-plan.test.ts`. The
text is lost, but unlike the nine above there is strong positive evidence the
area was worked over afterwards: the file has grown to 883 lines across three
later commits (`1b39a45` *"Give a rule-requested rewrite a field, and the
index move the table"*, `fd669b1` *"Point the fourth predicate at the table
too"*, `314efe8` *"Read the words on the pass the film is already making"*),
and the 2026-12-21 re-review ran an independent mutation table over every
`PLAN_FIELDS` entry and found **all nine** classifications falsifiable in both
predicate families. Leaning closed. *What would settle it:* the finding texts,
or — equivalently and more cheaply — one fresh mutation pass over the current
file, since the standard it was being held to is now documented.

---

## Recommended order of work

Most valuable first. Everything below the line is optional polish and should
be taken only if the file is already open.

1. **#22 [161] — the poster's `outputs` entry, and `blamedTrack`'s silent
   drop.** The only Important, the only one that can put a confident falsehood
   in front of the user, and the only one whose recommended action loses the
   user a track. Two small changes, and the `blamedTrack` guard protects every
   future unmapped output rather than just this one. Taking it opens
   `command.ts` around line 265, so **#21 [160]** and **#23 [162]** come free
   in the same visit — fold them in rather than scheduling them.

2. **#13 [141] — `sameFilm`'s ` - ` suffix.** The only one of the thirty that
   can write a wrong image into somebody's film, which is the rule §7.1 states
   and the reason the episode rung was fixed in the previous round. Needs
   thought rather than a line: the same suffix is Plex's edition form, where
   donating is correct, so the test has to learn the difference rather than
   drop the clause.

3. **#16 [145] + #15 [144] + #14 [143] + #26 [142] — the rung-1 scan, in one
   visit.** All four are in `artwork-source.ts` within sixty lines of each
   other and all four are about the same thing: how much the scan reads and
   which files it counts. Do them together or the file gets opened four times.
   Settle #16's grade first — if the 0.8.13 gap-check audit finds any flat
   folder in the library, it becomes the most valuable item on this list and
   moves above #13. **#17 [147]** is in the same function and costs nothing
   once you are there.

4. **#20 R14 + #18 [179] — the two lifetimes.** Both are "a thing outlives its
   use", neither touches a media file, and the user-visible half is the hidden
   orphan beside the film. #18 carries a second, unlisted bug worth fixing in
   the same change: a held arrival of that shape cannot be released at all
   (`intake/run.ts:1537`).

5. **#28 [258] — one sentence above the bulk list.** Cheap, and it removes a
   false impression at exactly the scale this user works at.

6. **#24 [171] — `&& !stated.isDirectory`, twice.** One line each at
   `runner.ts:2255` and `runner.ts:1721`.

7. **#25 [233] — a sentence in `PLAN_FIELDS`** naming the guard that makes
   `rename` and `lookup` safe. Not a code change; it is the documentation that
   stops the fifth predicate being written the way the first four were.

8. **#11–12 [239], [240] — one mutation pass** over
   `tests/header-only-plan.test.ts` to confirm what the evidence already
   suggests, then close both.

**Strike from the plan rather than schedule:** #4 [100], #19 [183], #29 [66],
#30 (four never-defects) and #27 [218] (fixed). That is five of the thirty
that need no task at all.

**Decide, do not schedule:** #1–3 and #5–10, the nine unrecoverable findings.
Either someone produces the lost per-task reviews, or they are closed as
unrecoverable and replaced with a single coverage-driven task over the artwork
modules. Carrying nine numbers nobody can read into a release plan is the
phantom the brief warns about, nine times over.

---

## Addendum — live findings in this area that are *not* among the thirty

Found while reading, listed so the 0.8.13 gap check does not have to find them
again. None is part of the thirty and none is graded here as such.

1. **Review Minor 1 — `imageRequests` returns at most one path** and its
   caller takes `const [path] = imageRequests(match, shape)`
   (`src/shared/plex/artwork-providers.ts:49`), while the function's own doc
   says *"in the order to try them"*
   (`src/shared/metadata/tmdb-artwork.ts:37`). Still live, and 0.8.9 narrowed
   its consequence rather than removing it: with Apple ahead of TMDB in the
   shipped order, the fall-through only bites when Apple has also come back
   empty.

2. **`ArtworkShape`'s doc comment is stale as of 0.8.9.**
   `src/shared/types.ts:33-37` still reads *"A third 'square' option had no
   source left **once Apple's catalogue stopped answering**"*. Apple's
   catalogue is the first fetching rung now. Code comment only — the
   user-visible Settings strings were checked and are accurate
   (`SettingsPanel.tsx:781-789`, `Poster (tall)` / `Wide (16:9)`).

3. **The 2026-12-28 re-review's own new Minor is still open** —
   `App.tsx` drops a pasted `artworkPath` when the library row has vanished
   but not when `jobs.enqueue` returns a shorter list than it was given. With
   `spokenFor` in place that file now reports `spoken-for` in every later bulk
   run of the session and is never given a picture. Narrow; a restart clears
   it.

4. **The `png` branch of the `spokenFor` guard is unpinned** (M28 in the
   2026-12-28 re-review): dropping `'png'` from the candidate array at
   `library-artwork.ts:493` leaves all 77 artwork tests green.

5. **For context, and deliberately not a finding:** the fourth predicate —
   `inPlaceVerdict`, which the 2026-12-21 re-review raised as a Critical,
   pre-existing Primary-Directive failure — **was fixed.** It now reads
   `rewriteFields(plan)` through the shared table
   (`src/shared/plex/inplace.ts:105-116, 123+`), with `dolbyVision7To81`,
   `replaceAudio` and `userRewrites` all classified and given words. Checked
   because that Critical was the largest open item in this area; it is closed,
   and no Primary-Directive failure was found anywhere in the thirty.
