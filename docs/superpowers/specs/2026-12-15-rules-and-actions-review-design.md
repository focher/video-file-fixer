# Video File Fixer — top-down and bottom-up review: Rules and Actions

**Date:** 2026-12-15
**Status:** design, awaiting approval

---

## 0. Primary directive

> **A file this application has fixed and approved as optimal must direct play
> on a remote Plex client.** That is the purpose of the application. Every rule,
> every action, every default in this document exists to serve it, and anything
> here that works against it is wrong and should be changed.

Three consequences that bind the rest of this design, because each one is a
place where a decision taken for a good local reason could quietly violate it:

**Approval is not conditional on what this machine can do.** A missing GPU, a
repair mode set to lossless-only, a rule switched off — each may stop the app
from *acting*. None of them may make a file read as approved when it would not
direct play. The app is always allowed to say "this file is not right and here
is why"; it is never allowed to say a file is fine because fixing it was
inconvenient.

**A partial repair is not an approval.** Writing a file with some of the work
done is an improvement, not a verdict. Its outcome names what remains and the
file keeps a status that reflects the remainder.

**Nothing is placed into the library on a lower standard.** Arrivals already
asks the strict question — *is there anything left to say about this file?* —
of the converted file rather than the one that arrived. That stays, and no
second, looser rule set is introduced for unattended work.

---

## 1. Intent, and why

The app does a great deal and makes you drive all of it. Two complaints, which
turn out to be the same complaint:

1. **Too much has to be selected and commanded by hand.** The example given:
   an arrival that cannot be filed until you perform a metadata lookup
   yourself and only then tell it to convert. What was wanted: *"just perform
   all tasks against the file and process it completely into the final
   optimized state."*
2. **Getting at the functionality is convoluted.** Nine distinct reasons exist
   to open the Library, and they are reached by five different mechanisms —
   row icons, a Bulk menu, detail-panel icons, a track list, and a modal
   dialog.

Investigation found that the first is mostly not an automation gap at all. The
Arrivals pipeline is already built to run end to end. It stops at three gates,
each of which refuses for a reason that is defensible in isolation and wrong in
aggregate. And several rules that would do the work are running blind on this
library because the metadata they read does not exist in the files.

The second turns out to rest on a vocabulary the app has never had: the
difference between a **rule** and an **action**.

> **Rules** say what makes a file correct. They are evaluated whenever the app
> looks at a file and applied when it repairs one. They have settings; they do
> not have a trigger, because the trigger is "there is a file".
>
> **Actions** are things you ask for on a particular file. They need you to
> choose, so they are invoked and queued, never implied. *Repair* is simply the
> action that applies every rule.

That distinction is the spine of this design. It resolves the UI question
(where things live), the Settings question (12 sections of sprawl), and the
automation question (what may happen unattended) with one idea.

---

## 2. Goals

- An arrival that Radarr or Sonarr fetched is identified, converted, named and
  filed **without being touched**, in every case where the information to do so
  exists.
- A repair never does *nothing*. If part of the work is disallowed, every other
  part still happens and what is left is reported.
- Every subtitle track in a file ends up with a name and the right flags,
  derived from the track's own content.
- Every one of the nine reasons to open the Library is either a rule visible
  and configurable in one list, or an action reachable in one step.
- Settings stops being a place where a rule's switch and its dial live under
  different headings.

## 3. Non-goals

- **The Library does not become automatic.** It is a workbench: a place to do
  deliberate, one-off work on files already in Plex, including authoring work
  (generate a subtitle, translate one, fix metadata) that Arrivals will never
  do. Arrivals is a conveyor; the Library is a bench. They share a rules engine
  and nothing else about their posture.
- No new transcoding capability, encoder support, or container support.
- No change to how the queue, the runner, or the remote host work.
- Arrivals does not gain subtitle authoring. Generating subtitles is an action.

## 4. Anti-goals

Things that would make this a failure even if it technically worked:

- **A file silently renamed to the wrong film.** Identification may consult more
  sources; it may not lower its standard of proof.
- **A surprise re-encode.** A re-encode must follow either from the file being
  unplayable or from a preference the user deliberately set, never from a
  default.
- **Losing a subtitle track somebody wanted.** Dropping must be provably safe.
- **A second place to configure something.** If this design ends with a setting
  reachable from two screens that disagree, it has failed.

## 5. Constraints

- **The source file is never written to.** Arrivals reads; the download client
  still owns the file. Unchanged.
- `/Volumes/MEDIA` is read-only test material.
- Releases stay on the 0.7.x line, one published release at a time.
- The rules engine is shared: anything changed here changes both the Library's
  verdicts and Arrivals' compliance check, by design.
- Renderer tests are source assertions, not DOM tests.
- Classification cost is asymmetric and the design must respect it: a track's
  cue count is already available from the probe the app runs — `ffprobe
  -show_streams` reports `nb_frames` per subtitle stream, measured at **2.6 s**
  for a 4.3 GB film over SMB and exactly matching the container's own sample
  table — while cue *contents* require demuxing the whole file (**~2 min** for
  the same file).

---

## 6. What was found

Evidence gathered against the real library (1,868 films, read-only mount).

### 6.1 Identification never asks both services

`queryFor()` decides film-or-episode from the filename with three regexes
(`S01E05`, `1x05`, `Season 1 Episode 5`) before any service is called.
`preferred(kind, …)` then filters providers by `kinds`: Radarr is
`['movie']`, Sonarr is `['tv']`. **An episode whose release name does not match
one of those three patterns is looked up as a film, and Sonarr — which holds the
answer in its queue and history — is never called.** The reverse happens to a
film whose name contains something like `2x01`.

When the lookup fails, `strictMatch()` discards what the services actually said
and the item is held with a fixed sentence naming *both* services, whether or
not either was asked, and whether the real answer was "no such film", "API key
rejected", or "no address configured".

The queue also expires: a row leaves `/api/v3/queue` once the service imports
it. The history fallback is one page of 200 records of *every* event type,
newest first — a few hours on a busy instance.

### 6.2 One re-encode trigger cancels the entire repair

```ts
if (result.plan.requiresTranscode && mode !== 'force-transcode') {
  state: 'skipped'
  message: 'Needs a video re-encode, which safe remux will not do.'
```

Not the container, not faststart, not track flags, languages, ordering or
naming. The file is skipped whole and held. Meanwhile the **manual** path
(*Convert to hold*) runs `force-transcode`, so the by-hand route is strictly
more capable than the automatic one.

### 6.3 Subtitle rules are running blind

Sampled 145 films (every 12th), 897 subtitle tracks:

| Measure | Result |
|---|---|
| Tracks carrying a name | **0** |
| Films with ≥2 *full* tracks in one language, indistinguishable | **52 (36%)** |
| Films carrying ≥1 junk track (≤5 cues) | **31 (21%)** |
| Films with ≥1 track with no language tag | **20 (14%)** |

`looksForced()` and `looksSdh()` read the disposition flag or the title. On this
library both are absent, so **both functions return `false` for every track in
every file**. `track-order` therefore reorders nothing and
`track-default-subtitle` chooses arbitrarily — it had picked an SDH track as the
default on the film examined.

Content separates the kinds cleanly. Measured by extraction:

| Film | track | cues | bracketed | verdict |
|---|---|---|---|---|
| Walter Mitty | eng | 1,715 | 7% | SDH (default-flagged) |
| Walter Mitty | spa | 1,383 | 0% | full |
| Walter Mitty | spa | 31 | 0% | forced |
| Walter Mitty | eng ×2 | 2 | — | junk, byte-identical |
| Anaconda | eng | 1,458 | 0% | full |
| Anaconda | eng | 1,812 | **14%** | SDH (`[birds chirping]`) |
| Anaconda | eng | 33 | 0% | forced |

Forced separates from full by 40–50×; SDH separates from full by the bracketed
ratio; junk is ≤5 cues. No overlap.

*The Hateful Eight* carries **the entire subtitle set twice** — 30-odd pairs
with matching cue counts — plus a track with no language code.

### 6.4 Artwork has no fix

`drop-cover-art` only reports when a poster cannot survive into Matroska;
`attached_pic` is copied through on output. **Nothing in the app ever writes
artwork.** There is no `covr` atom writer.

### 6.5 Settings sprawl is measurable

Seventeen rules read values filed under five other sections:

```
video-codec            → allowHevc                 (Compatibility)
video-resolution       → maxHeight                 (Compatibility)
video-h264-level       → maxH264Level              (Compatibility)
video-dolby-vision     → dolbyVision5/7            (Compatibility)
container-target       → targetContainer, remuxMkvToMp4   (Compatibility)
subtitle-image         → dropImageSubtitlesOnMp4   (Compatibility)
audio-compatible-track → compatibilityAudio        (Compatibility)
track-order            → preferredSubtitleLanguage (Languages)
track-default-audio    → fallbackAudioLanguages,
                         avoidCommentaryAsDefault  (Languages)
track-default-subtitle → preferredSubtitleLanguage,
                         preferForcedSubtitles,
                         defaultSubtitleWhenForeignAudio  (Languages)
track-language-missing → assumeUndefinedIs         (Languages)
naming-mismatch        → movieTemplate, episodeTemplate   (Output)
transcode-video        → transcodeVideoCodec, videoQuality (Transcoding)
add-compatibility-audio,
replace-incompatible-audio → aacBitratePerChannel  (Transcoding)
resync-subtitles       → resyncSubtitlesOnRepair   (Subtitles)
```

Settings is 2,330 lines across 12 sections; four of those sections are the
knobs belonging to rules listed elsewhere.

### 6.6 Smaller findings

- `FileDetail`'s per-track **Translate** and **Resync** still run inline in the
  component (`onTrack` → `api.translate` directly), outside the queue. Closing
  the panel or opening another file orphans the work — the defect fixed for the
  dialog in 0.7.11 and still present here. Translation exists twice, two ways.
- ~~The **Queue** list has row selection and shift-range but **no header
  select-all box**; the Library and Arrivals lists both have one.~~ *Stale,
  found while building 0.8.14: the Queue has a header select-all box, and
  shift-click works there. What differed was what the three boxes did with a
  selection a filter was covering, which 0.8.14 made the same.*
- M4V stores chapters as a `text` track. ffprobe does not list it as a subtitle
  stream, so the existing probe is safe — but anything reading the container
  directly must not rename or drop it.

---

## 7. Approaches considered

### 7.1 Where actions live (the Library)

| | Approach | Trade-off |
|---|---|---|
| A | **One Actions menu, used everywhere** — same list on a row, on a selection, in the panel. | Everything one click from the row; one list to learn. But ~10 items, several rarely used, and the subtitle modal survives. |
| **B** | **The panel is the workbench** — opening a file gives an action bar, each action opens *inside* the panel. | **Chosen.** Matches the stated mental model; the only option that deletes the modal and gives subtitle work room. Costs a click to open a file first. |
| C | **Command bar** (`Do…` / ⌘K, searchable). | Cheapest to extend, fastest once learned, worst for discovering what the app can do — which is the complaint we started from. |

**Chosen: B**, with the row keeping a direct *Repair* button and the toolbar
menu renamed **Actions** (never "Bulk") so one word covers both scopes.

Within B, a second choice: an action that needs options (language, model,
destination) can **expand under the action bar** with the track list still
visible, or **take over the panel** with a back arrow. **Chosen: expand
inline** — every one of these actions is a judgement about what the file
already has, and the list above answers it.

### 7.2 Settings

| | Approach | Trade-off |
|---|---|---|
| A | Rules carry their own dials; Compatibility, Languages and the rule halves of Transcoding/Output stop existing. 12 → 6. | Fixes the split, but actions' defaults still have no home. |
| **B** | A, **plus** an Actions list with the defaults for invoked work. 12 → 7. | **Chosen.** Settings uses the same two words the Library does, so the vocabulary exists everywhere or not at all. |
| C | Keep the sections, add cross-links between rule and dial. | Cheap and non-destructive; reduces nothing. Rejected. |

**Shared dials.** ~~Exactly two settings are read by more than one rule —
`preferredSubtitleLanguage` and `aacBitratePerChannel`.~~ *The count was stale;
building 0.8.14 found three: `preferredVideoEncoding` (3 rules),
`preferredSubtitleLanguage` (2) and `aacBitratePerChannel` (2).* The rule below
held and was applied to all three: they appear in every card that reads them,
editing the same value, each noting the other rules that use it. No "shared
settings" page: that would rebuild the problem being removed.

### 7.3 Identification

Considered: accept the best name-based guess when no service claims the file.
**Rejected** — it violates the anti-goal, and it turned out to be solving the
wrong problem. The services usually *do* know; they were not being asked.

### 7.4 Subtitle classification

Considered: a language model reading the cues. **Rejected as unnecessary** —
cue count and bracketed ratio separate the classes with no overlap across every
file measured, at a fraction of the cost and with an explainable answer.

---

## 8. The design

### Part 1 — Arrivals stops asking

**1a. Ask both services, always.** Identification consults Radarr *and* Sonarr
regardless of what the filename looks like, each across library → queue →
history. The filename guess becomes a hint for ordering the attempts, never a
filter that excludes a service. Only a path match or a service's own statement
about a download it placed is accepted, exactly as now.

This widens `lookUp()` itself rather than only Arrivals' `strictMatch()`, so the
Library's manual lookup gets the same benefit. Where both a film and an episode
provider return a path match, **the matched entity decides the kind** — not the
filename — because `placementFor` sends films and episodes to different roots
and the service that placed the file is the better authority on which it is.

**1b. Report what was actually said.** `strictMatch()` returns the refusals
alongside the failure, and the hold note carries them: *"Sonarr: no download at
that path. Radarr: API key rejected."* The hardcoded sentence is deleted.

**1c. Widen the history window.** The history request asks for 500 records
rather than 200, and `readHistory` ignores records whose `eventType` does not
name a download — so a flood of `renamed` and `deleted` events cannot crowd out
the grab that identifies the file. Server-side `eventType` filtering would widen
it further; it is deferred because the parameter's enum values are not recorded
anywhere in this repository and must be checked against a live instance first.

**1d. Re-encode policy.** Anyone who deliberately set `allowHevc` to `false`
did so to convert HEVC to H.264; that setting migrates into a preferred final
encoding of H.264 so nobody loses behaviour they chose. A re-encode then happens
when **either**:

- the file will not play as it is — unsupported codec (MPEG-2, VC-1, DivX),
  interlaced, High 10 profile, 4:2:2/4:4:4 chroma, H.264 level too high to
  relabel, Dolby Vision profile 5 where conversion is enabled; **or**
- a **deliberately set** target preference is not met. This introduces an
  explicit *preferred final encoding* setting whose default is **leave as it
  is**. A file already matching the target is never re-encoded — H.264 source
  with an H.264 target, HEVC source with an HEVC target — with Dolby Vision
  profile 5 the one exception, and profile 7 handled losslessly by `dovi_tool`
  as it already is.

**Two conditions govern the second branch.**

*The mode does not block an unplayable file.* The first branch overrides the
path's repair mode, including Watch-folders' lossless-only default. A file that
cannot be played is not a preference, and holding it to be re-encoded later by
hand is the gate this design exists to remove. The mode setting now governs only
the second branch.

*A preference re-encode requires hardware encoding.* A new check asks whether a
GPU encoder is actually available, and a target-codec mismatch may only drive a
re-encode when one is. On a CPU-only machine the mismatch is reported and left
alone — re-encoding a library in software is not something to start unattended.
An unplayable file is still re-encoded on CPU, because there is no other way to
make it play.

Per the primary directive, this governs **what the app does, never what it
approves**. A file whose encoding does not meet the target is reported as not
meeting it on every machine; a CPU-only machine simply declines to fix it, and
says so. It does not pass.

`detectEncoders()` already answers this: it probes `nvenc`, `videotoolbox`,
`qsv` and `amf` and *verifies* each actually runs rather than trusting
`-encoders` output. The check reads that result; it does not re-detect.

What stops forcing a re-encode: `allowHevc` being off becomes a compatibility
*warning* only. What may now force one: a target the user set, on a machine with
a working GPU encoder.

**1e. A repair never does nothing.** When a file needs work the current mode
disallows, every permitted fix is still applied, the file is written, and the
outcome names what remains. The written file is **not** thereby approved: the
remainder is still a finding, the status still reflects it, and the next scan
says the same thing. The `skipped` path for `requiresTranscode` is
replaced by a partial success carrying the outstanding work. Arrivals'
compliance check then holds on the genuine remainder rather than on a file
nothing was done to.

### Part 2 — Subtitle tracks get identities

A new rule, **Subtitle track names**, plus the classifier behind it.

**It ships switched off** (`startsOff`). Nothing in this library carries a track
name, so an enabled rule would flag all 1,868 films at once — and renaming a
track forces a full rewrite, because `inplace.ts` refuses it: *"a name is not a
fixed-width field — the file has to be rewritten."* Handing someone a library
where every file needs a gigabyte-scale remux is not a fix.

Instead it is reachable **as an option on the Repair action**, chosen from the
Actions menu for one file or a selection, so naming happens when you decide it
should. The *classification itself still runs on every scan* and is shown in the
panel — `English (SDH) · 1,812` — because knowing what a track is costs nothing
and is useful whether or not anything is written.

**Classification**, per text track:

- `junk` — ≤5 cues.
- `duplicate` — cue text hashes identical to an earlier track of the same
  language. Counts alone are never enough to drop a track.
- `forced` — cue count below `max(150, 15% of the file's largest track)`.
- `sdh` — bracketed/parenthesised or `SPEAKER:`-prefixed cues above ~3% of the
  track (measured: 7% and 14% on SDH tracks, 0% on full tracks).
- `full` — everything else.

**Cost split.** Cue counts come from `nb_frames` on the existing
`ffprobe -show_streams` call — no new file parsing, no extra pass — giving
`forced` / `junk` / `duplicate-suspect` during an ordinary scan. (Matroska does
not always report it; those files are classified during a repair instead.) The
bracketed ratio needs the cue text, and the extraction is **folded into the
repair's own ffmpeg invocation** rather than costing a second full read of the
film. A track classified only by count is named conservatively and refined when
the file is next repaired.

**What the rule does:**

- Writes a title: `English`, `English (SDH)`, `English (Forced)`,
  `Spanish (Forced)` — plain, matching what Plex and Infuse display, and
  readable back by `looksSdh`'s existing patterns.
- Sets the `forced` and `hearing_impaired` dispositions to match.
- Drops `junk` tracks, and drops a `duplicate` only when the cue text hash
  matches exactly.
- Leaves `und`-tagged tracks to the existing language rules, which can now see
  what kind of track they are.

`looksForced()` and `looksSdh()` gain the classification as their first source
of truth, which is what makes `track-order` and `track-default-subtitle` start
working. Default subtitle moves off an SDH track onto the full track of the same
language where one exists.

**Chapter tracks are not subtitle tracks** and must be excluded by handler type
wherever the container is read directly.

### Part 3 — Artwork

Artwork joins metadata. When the user runs a metadata lookup, or when a file has
no artwork at all, candidate posters are fetched (TMDB, via the id Radarr or
Sonarr already carries) and **offered for selection**. An **Arrivals** item has
nobody to ask, so it takes the recommended poster — the provider's primary image
— and is never held waiting for a choice.

A setting biases which candidates are preferred, **rectangular or square**, for
both the offered list and the automatic pick. The chosen image replaces
all existing artwork in the file, written to the `covr` atom for MP4/M4V.
Artwork is never replaced silently when the file already has some and the user
did not ask.

**When it is written.** A poster will almost never fit the space the existing
header occupies, and `writeHeader` responds to an overflow by appending the new
header past the end of the film — which is exactly the state `mp4-faststart`
flags, so the next scan would propose rewriting the whole file to move the index
back. Artwork is therefore written **as part of a repair that is already
rewriting the file**, except where the new header genuinely fits in place.
Writing a poster must never leave a file's index at the end.

### Part 4 — The restructure

> **Split across two releases.** The restructure half — **One word: Actions**,
> **Selection, consistently** and **Settings: 12 sections → 7** — shipped in
> **0.8.14**. The workbench half — the fixed action bar, deleting
> `SubtitleDialog`, and per-track Translate and Resync becoming queued actions —
> is **release 0.8.15**, not shipped in 0.8.14. Its audit is at
> `docs/superpowers/reviews/2026-12-30-part4-audit-a-workbench.md`.

**The Library panel is the workbench.** *(Release 0.8.15.)* Opening a file gives a fixed action bar
— *Repair · Subtitles · Audio · Metadata · Name* — and each action opens inline
beneath it with the track list still visible. `SubtitleDialog` is deleted; its
contents become inline steps. The per-track **Translate** and **Resync** become
queued actions like every other, removing the second implementation and the
orphaning defect.

**One word: Actions.** The toolbar menu is renamed from *Bulk* to **Actions**
and ~~carries the same list as the per-file menu, applied to the selection~~.
*There was no per-file menu; 0.8.14 created the one list (`LIBRARY_ACTIONS`)
and the two menus that render it. Only the Library's rows have a row menu, and
the toolbar's offers those of the same actions that make sense over a selection
— `actionsFor('file')` is eight, `actionsFor('selection')` five.*
*Repair* is one item in it. The row keeps a direct *Repair* button.

*Force lossless remux* and *Force transcode* stop being separate menu items and
become options under *Repair* — they are a choice about how this repair runs,
not different errands. *Rescan* is not an action at all: it re-reads the list
and stays with the list controls. An action applied to a selection has no single
track list to expand beneath, so bulk Subtitles and bulk Name keep a review step
in the manner of the existing bulk dialogs; the only dialog this design deletes
is `SubtitleDialog`.

**Selection, consistently.** The header select-all box and shift-click range
selection work the same in all three lists; the Queue gains the header box it
lacks. *(It already had one; 0.8.14 made the three lists agree on what the
boxes and shift-click do with ticks a filter covers.)*

**Settings: 12 sections → 7.**

| New section | Absorbs |
|---|---|
| **Rules** | Checks & repairs, Compatibility, Languages, naming templates from Output, encoder/quality from Transcoding |
| **Actions** | Subtitles (engines, models), metadata provider preferences |
| **Repair modes** | unchanged |
| **Places** | Output, backups |
| **Connections** | Services, Metadata keys, Remote host |
| **Watch folders** | unchanged |
| **Advanced** | FFmpeg binaries, extensions |

Each rule card carries its own dials. Each action card carries its defaults.

---

## 9. Order of work

Four releases, in this order. The restructure goes last so that Settings is
reorganised around the final rule list rather than being done twice.

1. **Arrivals stops asking** — Part 1. Engine only; no UI. Addresses the active
   daily cost.
2. **Subtitle tracks get identities** — Part 2. Engine; repairs two rules that
   have never worked on this library. The naming rule ships off, so this release
   changes what the app *knows* about every file and what it *writes* only when
   asked.
3. **Artwork** — Part 3. Smallest.
4. **The restructure** — Part 4. Largest; depends on 2 and 3 for the final rule
   and action lists.

---

## 10. Left to the builder

- Exact thresholds for the classifier are stated as measured starting points,
  not constants handed down; they belong in one named place with the evidence in
  a comment, and the two films measured here make a reasonable first test case.
- Whether the *preferred final encoding* setting is one control or a small group
  (codec, and whether the height ceiling participates) is a presentation choice,
  provided the default is "leave as it is".
- How a partial repair's outcome is worded in the queue and in the Arrivals
  note, so that "we did eight of nine things" does not read as either success or
  failure.
- Migration of existing settings into the new sections must preserve every
  stored value; no user re-configures anything.
- Encoder capabilities are not currently visible to a rule: `MediaContext`
  carries the file, the settings and the streams, and nothing about the machine.
  The GPU check needs them plumbed into the analysis, which touches
  `analyzeFile` and every caller — scan, Arrivals' compliance check, the preview
  bridge and the tests. Note that on a remote host the question is about the
  *remote* machine's encoders, not this one's.
- Whether a Matroska file without a usable `nb_frames` is classified eagerly
  (one extra read) or lazily (at its next repair) is the builder's call,
  provided a file is never named on a guess.
- How far the folded-in cue extraction can share the repair's ffmpeg pass
  without complicating the command builder; a separate pass is acceptable if
  sharing proves fragile, but never a second full read purely to classify.
