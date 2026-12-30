# Artwork

*Design, 21 December 2026.*

Supersedes Part 3 of
[the rules-and-actions review](2026-12-15-rules-and-actions-review-design.md),
which was written before anybody had looked at what the library actually
contains. The evidence below changes the shape of the answer.

---

## 1. Intent

A file this application has processed arrives in the library carrying no
poster. Every file that went through the iTunes and Subler years carries one.
So a season reads as a season until the newest episode lands in it, and then it
does not.

The fix is not to teach the app about artwork in the abstract. It is to make a
newly processed file **look like the files already sitting beside it**, because
those files are the standard the library is actually held to. Where there is
nothing beside it to copy — a film, the first episode of a new series — the
artwork is fetched instead.

### Why now

Artwork is the last visible difference between a file this app produced and a
file from the library's older, hand-tagged era. Everything else — naming,
tags, tracks, direct play — the app already gets right.

---

## 2. Goals

- A newly processed episode ends up with the same artwork as the rest of its
  season, taken from the files already there.
- A film, or an episode with no neighbours, gets artwork fetched from TMDB.
- A setting decides whether a **fetched** image should be rectangular or
  square.
- The app shows the artwork a file carries, and the artwork it is about to be
  given, wherever a file is looked at closely.

## 3. Non-goals

- Artwork for Matroska. MKV has no cover-art disposition; a poster muxed in
  reads as a second video track, which is worse than none. MKV attachments are
  a separate job and are not this one.
- Choosing between candidate images by hand. The earlier design offered a
  picker; this one does not. The source ladder below picks, and the Settings
  shape preference biases it. A picker can come later if the automatic choice
  turns out to be wrong often enough to be worth the screen.
- Episode-specific thumbnails. Every file in a season gets the same image,
  which is what "matches the season" means.
- Backfilling the existing library. Nothing goes looking for files to fix.

## 4. Anti-goals

Things that would make this a failure even if artwork appeared:

- **A file whose index ends up after the film.** Writing a poster must never
  leave `moov` past `mdat`. That is a direct-play regression and a violation of
  the Primary Directive, and it is the specific way this feature can go wrong —
  see §5.3.
- **Existing artwork replaced without being asked.** A file that already
  carries a poster keeps it.
- **A full re-encode to add a picture.** Artwork is never a reason to decode a
  video frame.
- **A repair that fails because the artwork step failed.** Every part of this
  is allowed to come back empty-handed and say so.

---

## 5. What is there now

Measured on the live library, 21 December 2026, mounted read-only.

### 5.1 The complaint is literal

Of 25 files written between 14 and 21 December, **20 carry no `covr` atom at
all**. Files from the older era nearly all do.

### 5.2 How the library writes artwork

A `covr` atom inside `moov/udta/meta/ilst`, holding one or more `data` boxes
of well-known type 13 (JPEG). 100–330 KB each. ffmpeg surfaces the same bytes
as an `attached_pic` MJPEG stream, which is why
[`buildArgs`](../../../src/shared/plex/command.ts) already carries it through a
repair into MP4 — see the `coverTracks` block, which maps it last with its own
`copy` codec so that no `:v` option lands on a JPEG.

Several films hold **two** images in one `covr`:

```
1917 (2019-12-25).m4v         covr 202627  →  JPEG 136398 B 800x450
                                             JPEG  66189 B 640x267
13 Hours ... (2016-01-14).m4v covr 167060  →  JPEG   5501 B 640x266
                                             JPEG 161519 B 800x450
```

Readers take the first entry. The second is junk from whatever wrote it.

### 5.3 The shapes are not consistent

```
Andor S1E1 …  680x1000   (2:3, a poster)
Andor S2E1 …  800x450    (16:9, a still)
most films    800x450
some films    1000x1500
```

A season is internally consistent; the library is not. **This is the argument
for copying from siblings** — a fetched poster would be right in the abstract
and wrong next to the eleven files already in that folder.

### 5.4 Half of these files have room for a poster already

Top-level boxes of 18 films written since 13 December:

```
Ray Gunn (2026-12-02).m4v      ftyp:28  moov:9586536  free:9582281  mdat:…
Heathers (1989-03-31).m4v      ftyp:28  moov:6280436  free:6280438  mdat:…
The Italian Job (1969-06-02)   ftyp:32  moov:8301891  free:8298937  mdat:…
…
Say Anything... (1989-04-14)   ftyp:32  moov:5291804  free:8        mdat:…
Working Girl (1988-12-20)      ftyp:32  moov:23837315               mdat:…
```

Ten of the eighteen carry a multi-megabyte `free` box immediately after `moov`
— ffmpeg's `+faststart` leaves one behind when it relocates the header. A
300 KB poster drops into that hole in seconds. The other eight have eight bytes
or nothing.

**But `writeHeader` cannot use that hole today.** It computes
`spare = moovBox.size - rebuilt.length` and considers nothing else, so a header
that grows by one byte appends, even with 9 MB of `free` sitting directly
behind it. Fixing that is most of what makes the fast path worth having.

### 5.5 The failure mode is already in the library

```
The Star Wars Holiday Special (1978-11-17).m4v
  ftyp:32 free:6322960 free:6320186 free:8 mdat:894915819 mdat:8 moov:8260882
```

`moov` after `mdat`, with artwork. Something appended a header carrying a
poster past the end of the film. That is exactly what `mp4-faststart` flags and
exactly what §4 forbids.

### 5.6 There are no season folders — but the films are foldered

Every show in the library is flat:

```
TV Shows/Landman/Landman S2E2 - Sins of the Father.m4v
```

No `Season NN` directory exists anywhere under `TV Shows`. But
[`place.ts:136`](../../../src/shared/intake/place.ts) writes
`join(root, folder, seasonFolder(season))`. The sibling search must therefore
**scan the show folder and read the season off the filenames**, not look for a
season directory. (The placement mismatch itself is a real problem and is
*not* in this design's scope; it is recorded here because it was found here.)

The films half **does** match what `place.ts` expects: 1,880 directories under
`Movies`, zero loose files, one film to a folder.

```
Movies/1917 (2019)/1917 (2019-12-25).m4v
Movies/Heathers (1989)/Heathers (1989-03-31).m4v
```

So "the film's own folder" in §7.1 means one film, and a neighbouring title
cannot donate its poster by accident. The rule in §7.1 still requires the stem
to match, because a layout can change and a wrong poster written into a file is
worse than no poster at all.

### 5.7 Apple's catalogue is gone

The iTunes Search API no longer returns video:

```
entity=movie&term=the+matrix       → resultCount 0
entity=tvSeason&term=severance     → resultCount 0   (US and GB)
lookup?id=1611668688               → resultCount 0
```

The route Subler used does not exist any more. `tv.apple.com` still serves
`mzstatic` URLs in its page source, and scraping it was considered and
**rejected**: it works today and breaks without warning, in an app that ships
to a user who cannot fix it.

**What "Apple artwork" means in this design:** the genuine Apple artwork
already embedded in the user's own files. The library is full of it, and §5.3
says it is what new files should match anyway. The sibling source *is* the
Apple source.

---

## 6. Approaches

The question was how a poster gets into a file that has none.

**A — Ride the rewrite.** The image goes in as an extra ffmpeg input with
`attached_pic` disposition during a repair that is already rewriting the file.
`buildArgs` already takes extra inputs with absolute `-map` indexes, for
converted audio and sideloaded subtitles, so this is one more of the same, and
the index stays at the front for free. Cost: a file needing no other repair
must be remuxed to gain a picture — no re-encode, but a full read and write
across the share.

**B — Header surgery.** Extend the atom writer to carry a binary `covr` entry
and patch it in with `writeHeader`. Seconds, no ffmpeg. Rejected on its own:
when the image does not fit, `writeHeader` appends past the end of the film and
produces §5.5.

**C — Both.** A file that is being rewritten anyway carries the image through
ffmpeg; a file with no repair to ride tries the in-place write instead. §7.3
gives the order exactly.

**Chosen: C.** §5.4 is the reason. Before the measurement C looked like paying
for two mechanisms to get one; after it, roughly half the files that need
artwork can take it in seconds, and the fast path is a `free`-box fix plus a
binary tag encoder rather than a new subsystem.

---

## 7. The design

### 7.1 Where the image comes from

A ladder. The first rung that answers wins.

1. **A sibling.** For an episode: the show's folder, scanned recursively,
   filenames parsed by the existing episode parser. Files from the **same
   season** are preferred; where the season has none, the rest of the show
   answers. For a film: other files in the film's own folder — a second
   edition — and only where the stem matches, so that a layout which turns out
   to be flat cannot hand a file the poster of the film next to it.
2. **TMDB.** Fetched against the id the match already carries. For an episode,
   the season's images; for a film, the film's. Shape preference applies here
   and only here — see §7.2.
3. **Nothing.** The file is written without artwork and the note says why. This
   is not a failure and does not hold the file.

**Where the scan is rooted** depends on which half of the app is asking, and
this is *my call*, not something that was discussed:

- An **arrival** is rooted at its own computed destination folder — the place
  it is about to be written to, whether or not that folder exists yet, walking
  up to the show folder above it.
- A **Library file** is rooted at its own parent folder, walking up one level
  for an episode. Rooting it at `intakeSeriesRoot` instead would be wrong:
  that setting defaults to empty and Arrivals defaults to off, so a user who
  only ever opens the Library would find rung 1 permanently dead and every
  file falling through to a fetch — the opposite of what §5.3 argues for.

**The TMDB rung is guarded the way `withCredits` already guards credits** in
[`service.ts`](../../../src/shared/metadata/service.ts): no TMDB credential, or
a match carrying no `tmdbId`, means rung 3 and a note saying so. A consequence
worth stating rather than discovering: somebody running Radarr and Sonarr with
no TMDB credential gets artwork **from siblings only**, which for an
established library is most of the time, and never for a new title.

Reading a sibling's artwork reads **only `moov/udta/meta/ilst/covr`**, by the
same range-reading box walk `readFreeformTags` already uses, and never the
whole file. A two-hour film's header is mostly sample tables; this must not
pull a hundred megabytes over SMB to find a JPEG. Where a sibling's `covr`
holds more than one entry, the **first** is taken, which is the one readers
use.

The answer is **cached per season for the length of a run**, so placing eight
episodes of one season reads one sibling, not eight.

### 7.2 The shape preference

A setting, `artworkShape`, one of `poster` (default) or `wide`.

It biases **fetched** candidates only. A sibling's artwork is whatever shape it
already is, and overriding that would defeat the point of copying it.

The names were originally *rectangular* and *square*. They were changed on the
evidence, measured against TMDB on 21 December 2026:

```
movie/530915/images    posters   140  aspect 0.667  (2:3)
                       backdrops  67  aspect 1.778  (16:9)
tv/83867/images        posters   181  aspect 0.667
                       backdrops 120  aspect 1.778
tv/83867/season/1      posters    52  aspect 0.667   ← posters only
```

**Nothing TMDB serves is square**, and 0.667 is nearer to 1.0 than 1.778 is, so
a preference ranked by closeness to 1.0 would have picked the poster every time
and the setting would have done nothing. Square artwork was Apple's convention
for season art, and §5.7 is that Apple's catalogue no longer exists. The shape
with no remaining source was exactly the one the setting was going to be named
after.

So:

- `poster` ranks by closeness to **0.667** and takes from `posters`.
- `wide` ranks by closeness to **1.778** and takes from `backdrops`.

Where candidates tie, the one TMDB lists first wins, which is its own primary.

**The default is `poster`** because that is the slot Plex puts the image in,
and a 16:9 image letterboxes badly there. Note that this is *not* what most of
the existing library carries — §5.3 measured mostly 800×450 — and that was
raised and decided: new fetches follow Plex, and matching what is already there
is the sibling rung's job, which runs first anyway.

**An episode asking for `wide` falls back to the series' backdrops.** TMDB's
season endpoint carries posters only, so there is no per-season wide image to
have; every season of a show would get the same one. This is a known and
accepted consequence of choosing `wide`, not a defect.

### 7.3 Getting it into the file

**The rule that governs everything here: a poster must never move `moov` behind
`mdat`.** Where the choice is between a file with artwork and a file that
direct plays, the file direct plays.

**Fast path — write it in place.**

`writeHeader` gains two things:

- `covr` support in the tag encoder: a binary `data` box of well-known type 13
  or 14, chosen by sniffing the bytes, rather than the UTF-8 type 1 every
  existing tag uses. `moovWithTags` already preserves ilst entries it does not
  own, so a file's sort names and the rest survive untouched; writing `covr`
  **replaces the whole atom with a single entry**, which also clears the junk
  second images of §5.2.
- **Absorption of a following top-level `free` box.** Where the box
  immediately after `moov` is `free`, its size counts toward the space
  available, and the leftover is re-struck as `free` at the new boundary. This
  is the change that makes §5.4's ten-of-eighteen actually take the fast path.
  The existing `spare === 0 || spare >= 8` rule and the existing undo both
  extend to it: the undo restores the original `moov` bytes *and* the original
  `free` header, in that order.

**Slow path — ride a rewrite.** The image is handed to the repair instead, as
an extra ffmpeg input mapped last with `-c copy` and
`-disposition:v:N attached_pic`, exactly as `coverTracks` already maps artwork
a file arrived with. The index stays at the front because ffmpeg is writing the
whole container.

**Which path, in what order.** Trying the header first would be a write to a
file that is about to be replaced, so the order is by what is already
happening:

- **A file that is being rewritten anyway carries the image through ffmpeg.**
  This covers every arrival, which is the case that matters most.
- **Only a file with no repair to ride tries the in-place write.**
- **A file with no repair and no room is left alone**, with a note. It is not
  remuxed for a picture. Nothing is appended past `mdat`, ever. A remux is an
  action the user can ask for; asking for it is their call, not the app's.

**What happens to the tags when the artwork will not fit.** The artwork drops
out; the tags are written exactly as they are today, appending if they must.
§4's never-append rule is scoped to artwork alone. `writeHeader`'s existing
append path is live on every tag edit and has nothing to do with this feature,
and changing it here would be a behaviour change to a shipped path nobody
asked about. The two outcomes are reported separately: the tags went in, the
picture is waiting for a rewrite.

### 7.4 When it runs

- **Arrivals** take the ladder's answer without being asked. There is nobody to
  ask; that is what a conveyor is.
- **The Library** offers it as part of a metadata write, and shows the picture
  the file carries now — not the one it is about to be given, which §7.5's
  amendment explains cannot be shown honestly without running the ladder on
  pane open.
- **A file that already has artwork keeps it**, in both places, unless the user
  explicitly asks for it to be replaced. That request is a control in the
  metadata dialog, beside the artwork it is showing — *my call*.

**There is no check module.** Artwork is not a finding, nothing scans the
library looking for files that lack it, and no card appears under Checks &
repairs. It is a step inside the metadata write and inside a repair that is
already happening, and nothing else. This is *my call*, and it follows from §3:
a check would mean backfilling, and backfilling is a non-goal.

### 7.5 Showing it

Three places, all loading the image on demand:

- The **Arrivals detail pane**.
- The **file detail pane** in the Library.
- The **metadata dialogs**, single and bulk.

Each shows the artwork the file carries now — one `covr` read, local and
cheap.

**The side by side is the Arrivals pane, and only there.** An arrival that has
been converted is two files on disk: what landed in the watch folder, and the
converted copy waiting in staging or in the hold folder. Both headers can be
read the same cheap way, so both pictures are facts, and they are labelled as
what it carries now and what will be written — "was written", once it is
placed.

*Amended during Task 10, having tried to write the other half.* This section
first asked for the same pairing in **the metadata dialogs**, on the grounds
that a dialog which had done a lookup had a candidate in hand. It does not.
A `MetadataMatch` carries titles, dates, credits and ids and **no image at
all**, so the only way to put a picture beside the current one there is a TMDB
images call and a fetch — which is the ladder's second rung, and this same
section forbids running the ladder when a pane opens. Worse, it would be
wrong: the ladder is `sibling() ?? fetched()`, so for any file with a
neighbour carrying a picture — most of this library — a fetched poster
labelled "what would be written" would name a picture that is not going to be
written. A label that lies about what will be written is worse than no label.
So the dialogs, single and bulk, show what the file carries and nothing else.

**Opening a pane never runs the ladder.** Clicking a row must not set off a
recursive folder scan over SMB and a TMDB round trip, and `FileDetail` stays
presentation with no host access of its own. *My call.*

**Not in list rows.** Pulling a poster out of two thousand files over SMB to
paint a table is not worth it, and the detail pane is where somebody is
actually looking at one file. The bulk lookup dialog is the one list that
shows pictures, because its rows are a selection somebody is reading one by
one and each has already cost a network lookup — and it is capped: past a
few dozen rows nothing is read at all, because select-all has no ceiling of
its own.

**A file with no picture still gets the slot**, labelled and empty, rather
than nothing on screen. A file with no artwork is the one somebody most wants
to give one to.

The bytes come back through the existing `host_read_range` path and become an
object URL for an `<img>`; nothing new is needed on the Rust side for this.

### 7.6 The one Rust change

`image.tmdb.org` is added to the `net.rs` allowlist. `net_fetch` already
returns `bytes`, and its 8 MB ceiling is far above any poster. `tmdb_get` is
not used for images — it is text-only and scoped to `api.themoviedb.org/3/`.

---

## 8. Settings added

| Key | Type | Default | Where |
|---|---|---|---|
| `artwork` | `boolean` | `true` | Metadata |
| `artworkShape` | `'poster' \| 'wide'` | `'poster'` | Metadata |

`withDefaults` iterates `DEFAULT_SETTINGS`, so no migration is needed.

Two settings and no more is **my call**: the source ladder, the per-season
cache, the rule that a file's existing picture is replaced only when asked for
by hand, and the rule that a run over a selection does not copy a film for a
picture (a single file somebody is looking at may be; `runner.ts:1880-1911`)
are all behaviour this design fixes rather than things to configure. Each is a line in
the code with a comment, not a checkbox.

### 8.1 What `artwork` governs: the search, not a paste

**Decision: a picture pasted in by hand is not held back by `artwork`.**
Switching the setting off stops the app *looking* for pictures. It does not
stop it writing one the user has handed it.

The reason is what the setting asks. It answers one question — "may this app
go and find a picture for a file?" — and a user who pastes a picture on a
file's metadata screen has already answered a different one, by doing it. A
paste that did nothing because a box elsewhere was unticked would be the worst
behaviour on offer: an explicit act, no result, and no sentence saying why.

This records what the code already does; nothing was changed to make it so.
It was checked by reading, and no test pins it (see the last paragraph).

- **Every place that reads the setting is a search.** The finder
  (`artwork-source.ts:620`), the run over a selection's staging step
  (`library-artwork.ts:234`) and its start (`library-artwork.ts:541`), the
  conveyor's lookup (`intake/run.ts:683`), and the greyed *Give artwork*
  menu item (`App.tsx:1625`). Those are the only reads of `settings.artwork`
  outside the Settings screen itself.
- **The paste does not pass through any of them.** The metadata screen puts
  the staged picture on the edit as `artworkPath` (`MetadataDialog.tsx:291`)
  and ticks the box that asks for it (`MetadataDialog.tsx:369-370`). Staging
  the file reads the settings only to find out which machine the file is on
  (`bridge/tauri.ts:962-964`). The staging step hands a chosen picture straight back
  at `library-artwork.ts:233`, which is *above* the gate at `:234`; that
  ordering is what makes this true, and is commented there for the sake of
  cleanup, so it should be kept for this reason as well. The write itself,
  `putArtworkInPlace` (`runner.ts:1786-1792`), and the remux that carries the
  picture in (`runner.ts:2415-2426`) read `edits.artworkPath` and no setting.
- **The paste does not stop at a picture the file already has.** The staging
  step returns before it asks whether the file has one (`library-artwork.ts:233`
  against `:256`), whatever the setting says. Where the picture goes in by a
  full repair, that repair leaves out the one the file arrived with rather than
  carrying both (`command.ts:299-301`). How the in-header write treats an
  existing picture was not traced for this note.

What this does *not* say. "Not held back" is about the setting, not a promise
that the picture lands: the write can still be refused for the reasons it
always could — no room beside the header, a file that is not an MP4, a picture
that is gone by the time the job runs. The in-header write logs its own
refusals (`runner.ts:1812-1855`), but not every refusal reaches it: a file
that is not an MP4 is declined silently before it (`runner.ts:1921`), and on
the remux path a staged picture that has vanished is left out without a line
(`runner.ts:2415-2426`). The paste control is also only offered where the
answer is a write to the file in front of the user and the container can hold
a picture (`pasted-artwork.ts:128`, `:142`); on the arrivals screen it is
absent, because nothing in the conveyor would read it. The setting's hint says
the first of these in its own words.

No test pins a paste with the setting off, so nothing would fail if a read of
`settings.artwork` were added to the write path. Anyone adding one should check
which side of `library-artwork.ts:233` it is on.

### 8.2 Known limitation: *Give artwork* overrides Report only for staging but not for writing

**This is a gap, not a decision. It is recorded here so the next audit finds a
decision to make rather than a bug to rediscover. The behaviour was left alone
in 0.8.13 deliberately — refusing a Report-only file would be a new outcome in
a release that was shipping — and the strings that asserted the write were
corrected instead.**

A run over a selection has two halves, and they disagree about what pressing
the button means for a file whose mode is Report only.

- **The staging half ignores Report only.** `oneFileInTheRun` hands
  `mode: 'safe-remux'` to `stage` as a literal (`library-artwork.ts:688`),
  whatever the file's own mode is, with a comment above it saying pressing the
  button is the instruction. So the guard at `library-artwork.ts:247` — the
  one that exists to stop a hidden poster being written beside a Report-only
  film — can never fire on this path. A picture is found, staged on disk, and
  the row comes out `given`.
- **The queue half does not ignore it.** `App.tsx` enqueues each `given` row
  with an explicit `'safe-remux'`, and the bridge puts that through
  `repairModeFor` (`bridge/tauri.ts:1881`), whose first line is
  `if (own === 'report') return 'report'` (`shared/mode.ts:92`) — report-only
  wins over an explicit mode on purpose. The job then takes the early return
  in `RepairRunner.enqueue` (`runner.ts:1230`) and finishes
  `skipped / Report-only mode — nothing was written`.

So: set a folder to Report only, select forty files in it, press **Give
artwork**. The banner says forty were given a picture. Nothing is written into
any of them. The staged posters are not left behind — a skipped job has ended,
so `posterStore.noteJob` removes the picture it held (`library-artwork.ts:103-107`)
— so there is no litter and nothing is damaged. The report is simply false.

**What closing it properly requires a decision about:** whether a Report-only
file should be refused by the run outright. The two coherent answers are:

1. **Refuse it.** Give `ArtworkRunOutcome` a ninth member for "this file is
   Report only", decided in `oneFileInTheRun` beside the other per-file
   answers, so the picture is never fetched and the row says why. This is the
   honest report and costs a new outcome, new words in `ARTWORK_RUN_WORDS`,
   and a sentence in the banner. It also needs the run to *know* the modes:
   `LibraryArtworkDeps` carries `AppSettings` but not `ModeOverrides`, which
   live in renderer state and are passed to the bridge separately — so the
   overrides have to reach `artworkForSelection`, and that is the real cost.
2. **Honour the button in both halves.** Make the queued repair run as
   `safe-remux` for a file this run staged a picture for, on the argument
   already written at `library-artwork.ts:657-662`: pressing the button is the
   instruction, exactly as pressing Save on the metadata screen is. This
   contradicts the promise `repairModeFor` was written to keep ("otherwise the
   setting would only be a suggestion") and should not be taken lightly.

Neither is right by default, and nobody has asked for either. Until one is
chosen, the behaviour above is what the app does, and
`tests/artwork-bulk.test.ts` pins it — *'counts a Report-only file as given a
picture, and then writes nothing into it'* — so whichever answer is taken, that
test is the one that goes red and has to be rewritten rather than deleted.

---

## 9. Left to the builder

- Whether the sibling scan caps how many files it will read before giving up.
  One answer per season is the common case; a show folder with 200 files and no
  artwork in any of them is the case worth a ceiling.
- How the two images are laid out side by side in the detail pane, and what
  happens at the narrow widths the panel already supports.
- Whether a fetched image is downscaled before being written. TMDB's
  `original` can run to several megabytes, which is far larger than anything in
  §5.2 and larger than any `free` hole will reliably hold. A width cap is
  probably right; the number is the builder's.
- The exact wording of the note when the ladder comes back empty, and when the
  slow path defers to a rewrite that has not happened yet.
- Whether `readArtwork` lives in `itunes-atoms.ts` beside the other ilst
  readers or in a module of its own.

---

## 10. Out of scope, recorded here

§5.6: the app writes episodes into `Show/Season NN/` while the entire existing
library is flat `Show/`. This splits a show across two layouts. It was found
while measuring artwork and is not fixed by this design.

### 10.1 Removing a picture is not an action the app offers

**Decision: the app has no control whose purpose is to remove artwork, and
none is to be added.**

This app exists to put a picture on a file that has none, because a blank
tile is the fault it is here to fix (§1). A control whose only effect is a
blank tile is a way of making that fault on purpose. Nobody has asked for one.
Declining costs a user who wants an empty header a trip to another tool, which
is a small cost and a fair one; building it costs a destructive action with no
repair purpose, in an app whose job is repair.

A user who wants a file's picture gone should use a tag editor such as Subler.
Afterwards the file is a file with none, which is what this app looks for: with
*Give files artwork* on, a later repair or *Give artwork* run over it would
look for a picture for it. Switch the setting off, or leave the file out of the
selection, if that is not wanted.

Three things this is **not**, because each could be read into it:

- It is not "the app never takes a picture out of a file". A repair into
  Matroska leaves embedded artwork behind, because Matroska has no way to mark
  a still image as cover art (`command.ts:296-301`), and the plan says so,
  when that rule is on and the repair does something (`drop-cover-art.ts:21-23`, `:29-35`). That is a consequence of the container, not a
  removal feature, and it is why §3 rules Matroska out.
- It is not "the metadata screen cannot remove one". Its track table lists an
  embedded picture as a video track and offers *Remove* on it
  (`MetadataDialog.tsx:878-944`, `metadata.ts:419`), which `whyKeepTrack`
  allows on purpose (`metadata.ts:402-404`). That is a track removal and is
  planned as a rewrite of the file (`manual-metadata.ts:98`); it is the same
  button as for a spare subtitle track. It is recorded rather than blessed:
  no control says "artwork" on it, and nothing here decides whether it should.
- It is not "replacing is removing". A new picture over an old one is a
  replacement the user asks for by hand (`library-artwork.ts:255-256`), and
  where a full repair carries it in, it takes the old one's place rather than
  joining it (`command.ts:299-301`).
