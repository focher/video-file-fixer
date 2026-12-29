# Plan — release 0.8.12, subtitle tracks get identities

**Spec:** `docs/superpowers/specs/2026-12-29-subtitle-identities-design.md`
**Its grounding in the code:** `docs/superpowers/backlog/2026-12-29-subtitle-identities-groundwork.md`
**What 0.8.11 handed over:** `docs/superpowers/backlog/2026-12-29-everything-remaining.md`

Six tasks. Task 1 is independent of the rest and clears 0.8.11's debts.
Tasks 2 → 3 → 4 are a chain. Task 5 depends on 3. Task 6 depends on 3, 4
and 5.

---

## Global Constraints

These bind every task. A reviewer checks them.

1. **Never write to `/Volumes/MEDIA`.** Read-only, always, including any
   test that wants a real file.
2. **Never credit Claude** as contributor, committer or co-author.
3. **Never name the previous product name.** The app is Video File Fixer.
4. **CI has no ffmpeg and CI is a different browser.** Gate every test that
   shells out to a real binary with `describe.runIf` or `it.skipIf`, as
   `tests/intake-run.test.ts:166` does. Document tests go in `tests/dom/`
   and may assume only what `tests/dom/setup.ts` guarantees.
5. **The Primary Directive.** A file this app has fixed and approved must
   direct play on a remote Plex client. Nothing here may make a file less
   playable, and a classification is never a reason to drop a track the
   user might need.
6. **Comments say why, not what**, in full sentences, in the voice of the
   files around them.
7. **Tests must be able to fail.** Mutate the thing each test covers and
   confirm it goes red. Report every mutation.
8. **`src/shared/release-notes.ts` is not prettier-formatted** and no task
   touches it. The release step is the controller's.
9. **No subagents.** The implementer does the work itself.

## Review Focus

- **Does a count-only classification ever claim to be more than it is?**
  The whole design rests on telling a cheap answer from a confirmed one.
- **Could any change here drop or mangle a track a viewer wanted?** A
  dropped subtitle is worse than a badly named one.
- **Is a threshold a magic number?** Every one belongs in a single named
  place with the evidence in a comment.
- **Does anything read the container directly without excluding chapters
  by handler type?**

---

## Task 1 — pay 0.8.11's debts

**Independent of everything else here.** Four findings carried out of the
0.8.11 whole-branch review and its re-review, all deliberately deferred.

**1a. `withCredits` clobbers the synopsis.** It preserves TheTVDB's title,
episode title, date and certification when merging TMDB credits, but
`overview` and `seriesOverview` are **not** in that preserved list — so
TMDB's prose silently replaces TheTVDB's on a match still labelled
`provider: 'tvdb'`, and lands in `synopsis`/`description`/`sdes`. Worse:
TMDB is addressed by TheTVDB's season and episode numbers, so a series
whose two orderings disagree — anime, aired versus DVD — gets a genuinely
wrong episode's synopsis. Add both fields to the preserved list. Test that
a TheTVDB match merged with TMDB credits keeps TheTVDB's overview.

**1b. Arrivals' converted repairs show an uncredited answer.**
`tauri.ts:501` → `intake/run.ts:570` pass `edits` and no `lookup`, so no
credit flag is set, yet the job's first log entry prints the naming
template applied to TheTVDB-derived tags. Pass the match through
`convert` so the flag is set, exactly as the repair path does.

**1c. The credit sits on a truncation boundary.**
`buildDiagnosticsReport` (`report.ts:552`) truncates a log entry's detail
to six lines and the credit is at index 5 — inside, but only just. Make
that not a coincidence: either keep the credit line whatever the
truncation, or raise the bound and say why in a comment.

**1d. `LookupNote.match` is optional.** Making it required turns a future
omission into a compile error rather than a silently missing credit. Do it
if it is a small change; if it cascades, say how far and stop.

### Verify
`npm run typecheck && npx vitest run`

---

## Task 2 — the app learns how many cues a track has

**Read first:** `src/shared/plex/probe.ts:275-300` and `:390-405`.

`-show_streams` already returns `nb_frames` wherever the container reports
it; the parser simply drops it. **No ffprobe argument changes.**

- `SubtitleStream` (`src/shared/types.ts:109`) gains
  `cueCount?: number` — optional, because Matroska does not always report
  it and "not known" is a real state that must not read as zero.
- `parseStream`'s subtitle branch reads `raw.nb_frames` through the
  existing number helper.
- A comment saying why it is optional and which containers withhold it.

### Tests
1. A stream whose `nb_frames` is `"1812"` yields `cueCount: 1812`.
2. A stream with no `nb_frames` yields `undefined`, **not** `0`.
3. A stream whose `nb_frames` is `"N/A"` or rubbish yields `undefined`.

**Mutation:** default the field to `0` and confirm test 2 goes red.

### Verify
`npm run typecheck && npx vitest run`

---

## Task 3 — the classifier, on counts alone

**Depends on Task 2.**

A new `src/shared/plex/subtitle-kind.ts`. It must not import the probe, the
runner or any module that performs work.

```ts
export type SubtitleTrackKind = 'junk' | 'duplicate' | 'forced' | 'sdh' | 'full'
```

Plus a `confidence` of `'counted'` or `'read'`, because a count-only answer
and a text-confirmed one are different claims and the rule in Task 6 must
be able to tell them apart before it drops anything.

**Thresholds live in one named, exported place with the evidence in a
comment**, as the spec requires: `JUNK_AT_MOST = 5`, `FORCED_FLOOR = 150`,
`FORCED_SHARE = 0.15`, `SDH_BRACKET_SHARE = 0.03`. The comment records that
7% and 14% were measured on two SDH tracks and 0% on the full tracks of the
same files, and that these are starting points rather than constants handed
down.

**The count-only pass**, in this order:
1. `junk` — `cueCount <= JUNK_AT_MOST`.
2. `forced` — `cueCount < max(FORCED_FLOOR, FORCED_SHARE × the largest
   subtitle cueCount in the file)`.
3. otherwise **undecided** — *not* `full`. With counts alone, `full` and
   `sdh` cannot be told apart, and answering `full` would be the count-only
   pass claiming something it cannot know.

A track with no `cueCount` is undecided. An image-based track is classified
by count only, for ever: there is no cue text to read.

`duplicate` is **not** reachable from counts. The design says a count alone
never drops a track, and this is where that is enforced.

**Where the answer lives.** `SubtitleStream` gains `kind?:
SubtitleTrackKind` and `kindConfidence?: 'counted' | 'read'`, both optional
because "not classified" is a real state — an image track, a Matroska file
with no `nb_frames`, a container the probe could not read. The panel and
every rule read those two fields and nobody runs a second classifier.

### Tests
1. 5 cues is `junk`; 6 is not.
2. A 120-cue track beside a 3,000-cue track is `forced`; a 2,900-cue track
   beside it is not.
3. The floor bites: a 140-cue track beside a 200-cue track is `forced`
   even though 15% of 200 is 30.
4. A track with no `cueCount` is undecided, and so is a large text track.
5. An image-based track is never given a text-only kind.
6. Nothing is ever `duplicate` from counts.

**Mutations:** make the undecided case return `full` and confirm 4 goes
red; drop the floor from the `max` and confirm 3 goes red.

### Verify
`npm run typecheck && npx vitest run`

---

## Task 4 — the three blind rules can see

**Depends on Task 3.**

**Read first:** `src/shared/plex/tracks.ts:89-99`, and the three callers
`modules/checks/track-order.ts:146`, `track-default-subtitle.ts:59-65`,
`track-forced-subtitle.ts:29`.

- `looksForced` and `looksSdh` take the classification **first**, then fall
  back to the disposition flag and then the title, which is what they do
  today. Order matters and the comment must say so.
- An **undecided** classification must fall through to today's behaviour,
  not be read as "no".
- `TrackPlanChange` (`src/shared/types.ts:253`) gains
  `setHearingImpaired?: boolean`. `plex/command.ts:563-578` currently emits
  the whole disposition list whenever `setDefault` or `setForced` is
  present and takes `hearing_impaired` from the source unconditionally: add
  the new field to the condition and to the line, copying the two lines
  above it.
- **`setTitle`'s doc comment is now false.** It says *"Only ever set by
  hand: nothing in the rules has an opinion about what a track should be
  called."* Rewrite it. The rest — that a name is not a fixed-width field
  so writing one rewrites the file — stays true and is why Task 6's rule
  ships off.

### Tests
1. A track classified `forced` is `looksForced`, with no flag and no title.
2. A track classified `sdh` is `looksSdh`, with no flag and no title.
3. An **undecided** track still answers from its title exactly as before.
4. A classification of `full` beats a *title* that says SDH — and say in
   the test's name which way round that is, because it is a judgement.
5. `setHearingImpaired: true` emits `hearing_impaired` in `-disposition`;
   `false` removes it from a source that had it.
6. `setHearingImpaired` alone, with no `setDefault` or `setForced`, still
   emits the `-disposition` argument.

**Mutations:** put the classification *after* the title check and confirm
1 goes red; leave `setHearingImpaired` out of the emit condition and
confirm 6 goes red.

### Verify
`npm run typecheck && npx vitest run`

---

## Task 5 — reading the words, on a pass that is already happening

**Depends on Task 3.** The most delicate task here; read the spec's §5
before starting.

**Do not touch `buildRepairCommand` or `redirectOutput`.**
`buildSubtitleReadCommand` (`plex/command.ts:698`) already writes every
requested track out as SRT in one pass over the film, and `runner.ts:3378`
already calls it with a per-track fallback. That is the read this rides on.

Add the text half of the classifier, in `subtitle-kind.ts`:
- **`sdh`** — bracketed, parenthesised or `SPEAKER:`-prefixed cues above
  `SDH_BRACKET_SHARE` of the track; otherwise `full`. This is what turns an
  undecided track into a decided one, at `confidence: 'read'`.
- **`duplicate`** — a hash over the cue text matching an earlier track *of
  the same language*. Exact match only. Say in a comment why same-language
  is part of it.

**`duplicate` outranks `forced`,** as the design's table has it: a
duplicate of a forced track is still a duplicate, and dropping it is the
useful answer. So a track the count pass called `forced` becomes
`duplicate` when the text confirms one. `junk` still outranks both — five
cues is five cues.

The cue parser in `@shared/subtitles` already speaks SRT — use it; do not
write a second parser.

**Chapters are not subtitle tracks.** Anywhere this reads the container
directly rather than going through `subtitleTracks()`, exclude them by
handler type.

Nothing here may fail a repair. A track that will not decode, an empty
SRT, a parse that throws: all of them are "still undecided", never an
error.

### Tests
1. A track whose cues are 14% bracketed is `sdh` at `confidence: 'read'`.
2. A track at 0% is `full`.
3. A track at 2.9% is `full` and at 3.1% is `sdh` — the threshold bites.
4. `SPEAKER:` prefixes count, and a cue that merely contains a colon does
   not.
5. Two tracks of the same language with identical cue text: the second is
   `duplicate`. Different languages: neither is.
6. An unparseable or empty SRT leaves the track undecided and raises
   nothing.

**Mutations:** compare hashes across languages and confirm 5 goes red;
make a throw propagate and confirm 6 goes red.

### Verify
`npm run typecheck && npx vitest run`

---

## Task 6 — the rule, and saying what a track is

**Depends on Tasks 3, 4 and 5.**

**Read first:** `modules/checks/track-forced-subtitle.ts` for the module
shape, and `modules/checks/metadata-missing.ts:46` for the `startsOff`
precedent.

**6a. `check.subtitle-track-names`**, `startsOff: true`. It writes:
- a **title** — `English`, `English (SDH)`, `English (Forced)` — plain,
  matching what Plex and Infuse display, and readable back by `looksSdh`'s
  existing patterns so the app can read its own output;
- the **`forced` and `hearing_impaired` dispositions**, to match;
- **drops `junk`**, and drops a `duplicate` **only** at
  `confidence: 'read'`.

**It ships switched off and this is not negotiable.** Nothing in this
library carries a track name, so an enabled rule would flag all 1,868 films
at once, and writing a name forces a full rewrite. The module's
`whatItDoes` / `ifDisabled` text must say that plainly.

Leave `und`-tagged tracks to the existing language rules.

**6b. The panel says what a track is** — `English (SDH) · 1,812` — whether
or not anything is ever written, because knowing costs nothing. An
undecided track must read as undecided and must not be dressed up.

### Tests
1. The rule is `startsOff` and raises nothing when switched off.
2. A `forced` track gets `English (Forced)` and `setForced: true`.
3. An `sdh` track gets `English (SDH)` and `setHearingImpaired: true`.
4. A `junk` track is dropped.
5. A `duplicate` at `confidence: 'counted'` is **not** dropped; at
   `'read'` it is.
6. The names it writes are read back correctly by `looksSdh` and
   `looksForced` — assert the round trip, not just the string.
7. The panel shows the kind and the count, and shows an undecided track
   honestly.

**Mutations:** remove `startsOff` and confirm 1 goes red; drop a
`duplicate` at `'counted'` and confirm 5 goes red.

### Verify
`npm run typecheck && npx vitest run && npm run renderer:build`

---

## After all six

The release is the controller's: version bump in `package.json`,
`src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `Cargo.lock` **and
`package-lock.json`**; a release-notes entry added by hand; tag, build,
publish, delete the previous release.

**The release notes must be honest about one thing.** `track-order` and
`track-default-subtitle` are not switched off — they are switched on and
blind, and the moment they can see they will have opinions about every
file in the library at once. That is the rules finally working, not
something breaking, and the notes have to say so before somebody rescans
and panics.
