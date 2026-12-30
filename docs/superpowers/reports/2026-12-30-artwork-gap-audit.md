# Artwork — the gap audit

*Written 2026-12-30, against `main` at `0071cca`, tree clean. Read-only: no
code was changed.*

Audits `docs/superpowers/specs/2026-12-21-artwork-design.md` (480 lines, the
primary authority), Part 3 of
`docs/superpowers/specs/2026-12-15-rules-and-actions-review-design.md:429`, and
the later `docs/superpowers/specs/2026-12-28-artwork-lookup-intent.md`, against
what is actually in the tree.

---

## 1. The state of Part 3

**Part 3 shipped, and then some.** Every goal in §2 of the artwork design is
present in working code, every anti-goal in §4 is defended by a named guard,
and several things the design left to the builder (§9) were decided and
written down. The ladder, the two settings, the `covr` encoder, the `free`-box
absorption, the never-append rule, the per-season cache, the Arrivals
side-by-side, the three display sites, the Rust allowlist — all there.

Two bodies of work landed *after* the design and changed what "complete"
means:

- **0.8.9** added the Apple `uts-api` provider, which §5.7 of the design had
  declared impossible ("Apple's catalogue is gone"). The design's conclusion
  that "the sibling source *is* the Apple source" is now only half true, and
  in the app's favour.
- **0.8.10** turned the fixed ladder into two user-ordered lists. Every
  sentence in the design that assumes a hardcoded rung order is superseded,
  not unimplemented.

What is left is small and lopsided: **one designed source that was never
built, one reporting path with no caller, two user-visible strings that assert
more than the code does, and a feature that is entirely absent from the
README.** That is the whole of the difference list.

I did not find a Primary Directive violation. The never-append rule is
enforced at the one place that could break it
(`itunes-atoms.ts:900-907`), it is reachable only through `writeArtwork`, and
it is pinned by real-file tests under `describe.skipIf(!hasFfmpeg)`
(`tests/itunes-atoms.test.ts:693`, `:804`).

All twelve artwork test files pass: `237 passed` in 5.0s.

---

## 2. Shipped

### The ladder and its sources

| Design asks for | Where it is |
|---|---|
| §7.1 rung 1 — a sibling, episode: show folder scanned recursively, filenames parsed by the episode parser, same season preferred | `artwork-source.ts:367-400` (`fromEpisodes`), depth 3 (`:265`), season-distance sort with a name tie-break (`:393-396`) |
| §7.1 rung 1 — a sibling, film: same folder only, stem must match | `artwork-source.ts:402-418` (`fromFilm`), `sameFilm` at `:271-276`, which also allows Plex's two edition forms |
| §7.1 — "scan the show folder and read the season off the filenames", because the library has no season folders | `artwork-source.ts:370-372` — roots at the folder itself unless it *is* a season folder, in which case it walks up |
| §7.1 — arrival rooted at its computed destination; Library file rooted at its own parent, never `intakeSeriesRoot` | `intake/run.ts:882-895` (`directory: home`); `library-artwork.ts:243` (`dirname(file.path)`), with the reason restated at `library-artwork.ts:9-13` |
| §7.1 — read only `moov/udta/meta/ilst/covr`, by range reads, never the whole file | `itunes-atoms.ts:963-986` (`readArtwork` → `readUdta`), which walks `moov`'s children sixteen bytes at a time |
| §7.1 — where a `covr` holds more than one entry, the first is taken | `itunes-atoms.ts:199-210` (`readArtworkBox` takes the first `data`) |
| §7.1 — the answer is cached per season for the length of a run | `artwork-source.ts:304` (`scans`), keyed on directory + show + season + exclude at `:427-428` |
| §9 — whether the sibling scan caps how many files it reads | Decided: `READ_CAP = 24` (`artwork-source.ts:190`) |
| §7.2 — `artworkShape`, `poster` (default) or `wide`, biasing **fetched** candidates only | `types.ts:978`, `defaults.ts:123`; `pickImage` ranks against `TARGET = {poster: 2/3, wide: 16/9}` (`metadata/artwork.ts:37-49`); the neighbour rung never consults it |
| §7.2 — ties go to the service's own first entry | `metadata/artwork.ts:47` — a stable sort, with the reason in the doc comment |
| §7.2 — an episode asking for `wide` falls back to the series' backdrops | `tmdb-artwork.ts:43-47` |
| §7.1 — the fetch rung is guarded like `withCredits`: no credential means rung 3 and a note | `artwork-source.ts:552` (`isSetUp`), which is *stronger* than the design asked — it skips before spending a lookup, not after |

### Getting it into the file

| Design asks for | Where it is |
|---|---|
| §7.3 — `covr` in the tag encoder, binary `data` of well-known type 13/14, chosen by sniffing | `itunes-atoms.ts:65-74` (`sniffArtwork`), `:339-345` (`ATOMS`), `ARTWORK_TYPE` 13/14 |
| §7.3 — writing `covr` replaces the whole atom with a single entry, clearing §5.2's junk second image | `itunes-atoms.ts:419-477` (`moovWithTags`) — owned entries are replaced, everything else kept |
| §7.3 — absorption of a following top-level `free` box, leftover re-struck as `free`, undo restores `moov` **and** the `free` header | `itunes-atoms.ts:818-907`. Three disqualifiers are written out and justified: a size-zero last box, a 64-bit size header, a combined span past 4 GiB |
| §7.3 — the existing `spare === 0 \|\| spare >= 8` rule extends to it | `itunes-atoms.ts:869` |
| §7.3 — slow path: extra ffmpeg input, mapped last, `-c copy`, `-disposition:v:N attached_pic` | `command.ts:200`, `:261`, `:446-447` |
| §7.3 — a file being rewritten carries the image through ffmpeg; only a file with no repair tries the in-place write | `runner.ts:2176-2193` — the order is `tryTagsOnly` → `tryArtworkOnly` → `tryInPlace` → remux |
| §7.3 — a file with no repair and no room is left alone, with a note; nothing appended past `mdat`, ever | `itunes-atoms.ts:909-915` (`neverAppend`), reached only from `writeArtwork` (`:763-766`); the note names the fault by name |
| §7.3 — when the artwork will not fit, the tags are written anyway and the two outcomes are reported separately | `runner.ts:1707-1775` (`putArtworkInPlace` is a separate call with its own log lines, never failing its caller), called after the tag write at `:2056` and after the in-place patch at `:1620` |
| §4 — a file that already carries a poster keeps it | `library-artwork.ts:250`; `intake/run.ts:682-686` |
| §4 — no re-encode, ever | `command.ts:446` is `-c:v:N copy`; `:417` keeps `-vf` off artwork |
| §4 — nothing fails a repair | `artwork-source.ts:444-458`, `artwork-providers.ts:48-72`, `apple-artwork.ts:332-358`, `library-artwork.ts:457-470`. A provider is wrapped twice, deliberately |
| §3 — no artwork for Matroska | `command.ts:261` (`toMp4` gate), `library-artwork.ts:235`, `intake/run.ts:880` |

### When it runs, and showing it

| Design asks for | Where it is |
|---|---|
| §7.4 — Arrivals take the ladder's answer without being asked | `intake/run.ts:880-895`, `:961-962` |
| §7.4 — the Library offers it as part of a metadata write | `MetadataDialog.tsx:684-710` — two checkboxes, `replaceArtwork` on a file that has one and `setArtwork` on a file that has none |
| §7.4 — replacement is a control in the metadata dialog, beside the artwork it is showing | `MetadataDialog.tsx:649-710` |
| §7.4 — **there is no check module** | Confirmed: nothing under `plex/modules/checks/` reports artwork. `drop-cover-art.ts:19` states the rule explicitly |
| §7.5 — the Arrivals detail pane | `IntakePanel.tsx:564-577` |
| §7.5 — the file detail pane in the Library | `FileDetail.tsx:370-372`, fed by one `covr` read at `App.tsx:1361-1372` |
| §7.5 — the metadata dialogs, single and bulk | `MetadataDialog.tsx:649`; `BulkMetadataDialog.tsx:464`, `:526-527` |
| §7.5 — the side by side is the Arrivals pane, and only there; labelled "what will be written" / "what was written" | `IntakePanel.tsx:570-576` — the label flips on `item.stage === 'done'`, exactly as asked |
| §7.5 — opening a pane never runs the ladder | `tauri.ts:922-943` is a bare `readArtwork`; `tests/artwork-display.test.ts` asserts the bridge call mentions neither `tmdbImages` nor `artworkProviders` |
| §7.5 — not in list rows, except the bulk lookup dialog, capped | `ARTWORK_ROWS = 50` (`BulkMetadataDialog.tsx:68`), refusing wholesale rather than reading the first fifty (`:280`) |
| §7.5 — a file with no picture still gets the slot, labelled and empty | `Artwork.tsx:80-90` |
| §7.5 — bytes through `host_read_range`, an object URL for an `<img>`, revoked | `Artwork.tsx:52-67` |
| §7.6 — `image.tmdb.org` on the `net.rs` allowlist | `src-tauri/src/net.rs:57`; Apple's hosts were added beside it at `:61`, `:69-73`, with a test that `is6` and lookalike suffixes are refused (`:523-534`) |
| §8 — two settings, `artwork` (true) and `artworkShape` (`poster`) | `types.ts:964`, `:978`; `defaults.ts:122-123` |

### Beyond the design

Shipped, asked for by the intent document rather than the design, and worth
recording so nobody files them as gaps:

- **Apple as a provider** — `metadata/apple-artwork.ts`. The configuration
  handshake, the storefront, the `{w}x{h}.{f}` template, a title match that
  refuses to settle for the first result (`:144-160`), a provider-wide 429
  stop (`:241`), and a per-title lookup cache that keeps "no such title" but
  not "nobody picked up" (`:243-259`).
- **Copy out and paste in** — `plex/pasted-artwork.ts`, with an 8 MiB ceiling,
  a TIFF-aware refusal, and both the button and ⌘V routes
  (`MetadataDialog.tsx:374-420`).
- **Give artwork over a selection** — `library-artwork.ts:383-480`, one finder
  for the run, one file at a time, interruptible, with six named outcomes in a
  `Record` so a seventh fails to compile.
- **The lookup lives inside the ladder** — `ArtworkRequest.identify`
  (`artwork-source.ts:85-108`). This closes the "bulk runs replicate ladders"
  trap by construction: the caller hands over the *means* to identify, not the
  answer, so `artworkOrder` decides whether a lookup is worth paying for.
- **Bounded memory** — `heldPictures` (`artwork-source.ts:214-249`) caches the
  *decision* for the run and only four sets of bytes.

---

## 3. Shipped differently

1. **Apple has no per-season artwork; it asks `/shows/{id}` and takes the
   series' images.** The design's rung 2 says "for an episode, the season's
   images" (§7.1), and TMDB honours that (`tmdb-artwork.ts:43-46`). Apple does
   not — `apple-artwork.ts:323` picks `movies` or `shows` and nothing finer.
   **Neither an improvement nor a regression, and consistent with what ships
   around it:** the neighbour rung already prefers the nearest season when the
   wanted one is empty, so a new season's first episode gets the previous
   season's picture whichever rung answers. §3's non-goal ("every file in a
   season gets the same image") covers it.

2. **The bulk lookup dialog gives no empty slot.** §7.5 says "a file with no
   picture still gets the slot, labelled and empty". `BulkMetadataDialog.tsx:526`
   renders nothing at all when a row has no picture, with a stated reason at
   `:270-273` — a row with no thumbnail looks as it did before there were
   thumbnails. **Defensible, and I would leave it:** the empty-slot argument is
   about a detail pane where somebody is looking at one file, not a fifty-row
   review list. The detail panes and both single-file dialogs do give the slot.

3. **`writeHeader` and `writeArtwork` are one implementation with a flag.**
   §7.3 described extending `writeHeader`. The tree has `putHeader(…, {neverAppend})`
   with two public faces (`itunes-atoms.ts:740-790`). An improvement: the one
   difference that matters is a single named option rather than a second code
   path that could drift.

4. **The design's "my call" that `MetadataMatch` cannot support a
   "what would be written" picture in the dialogs** (§7.5's Task 10 amendment)
   is honoured for a *found* picture — but a *pasted* one does get a second
   slot labelled "What would be written" (`MetadataDialog.tsx:672`). That is
   honest: a pasted picture genuinely is what will be written. The amendment's
   objection was to labelling a fetched candidate that the ladder would never
   reach.

5. **The sibling rung now checks the show's name, not just the season number.**
   `artwork-source.ts:389` (`sameTitle(guessed.show, request.show)`). The design
   did not ask for this; the flat `TV Shows/` layout made it necessary. A clear
   improvement, and the only change in this area that could otherwise have
   written a wrong picture into a file.

---

## 4. Superseded

1. **The whole of Part 3 of the rules-and-actions review** (`…2026-12-15-…:429`)
   — superseded by the 21 December design, which says so in its own first
   paragraph. Specifically: *candidate posters offered for selection* became a
   stated non-goal (§3), and *rectangular or square* became `poster`/`wide` on
   the evidence that nothing TMDB serves is square (§7.2).

2. **Every sentence that fixes the rung order.** §7.1's numbered ladder,
   §7.2's "which runs first anyway", the intent document's five rungs — all
   superseded by **0.8.10's two drag-ordered lists**
   (`2026-12-28-lookup-order-setting-design.md`). The order ships as
   `['neighbours', 'apple', 'tmdb']` (`defaults.ts:131`) with the design's own
   argument preserved as the comment above it, and the list is also the on/off
   switch (`artwork-order.ts`, `SettingsPanel.tsx:794-803`). Membership and
   position are the user's. Do not file "the ladder is wrong" as a gap.

3. **§5.7, "Apple's catalogue is gone", and the conclusion that the sibling
   rung *is* the Apple source** — superseded by 0.8.9's `uts-api` provider,
   which needs no key and was verified against a real file (`1917`'s
   `posterArt` at 800×450 is 136,461 bytes against the 136,398 already in the
   file).

4. **The intent document's rung 3, "Apple artwork with TheTVDB metadata"** —
   dissolved by 0.8.10 and delivered by 0.8.11. Artwork and naming are two
   independent ordered lists, so "Apple's picture with TheTVDB's words" is
   `artworkOrder: ['apple', …]` plus `namingOrder: ['tvdb', …]` and needs no
   combined rung. TheTVDB shipped as a naming source in 0.8.11 and was
   deliberately not added to `artworkOrder`.

5. **§7.1's "somebody running Radarr and Sonarr with no TMDB credential gets
   artwork from siblings only, and never for a new title"** — superseded by
   Apple, which needs no credential and answers for new titles. The consequence
   the design warned about no longer holds.

6. **Intent document §5, the structural problem** — closed by the seam work
   (`reports/2026-12-28-artwork-seam.md`); `metadata/artwork.ts` is
   source-neutral and `tmdb-artwork.ts` holds the TMDB vocabulary.

---

## 5. Missing

Three items. Each is specific enough to write a task from.

### M1 — Radarr and Sonarr are not an artwork source

`ARTWORK_SOURCES` holds exactly three ids: `neighbours`, `apple`, `tmdb`
(`artwork-order.ts:16-44`). The intent document's rung 4 says "❌ NOT BUILT as
an artwork rung", and the recorded ladder decision ends with Radarr/Sonarr.
They were never added.

This matters for the one case the fetch rungs exist for: a title with no
neighbour, which Apple's catalogue does not carry, for somebody with no TMDB
key. Radarr and Sonarr hold a `poster` and a `fanart` URL for every title in
*this* library, already identified, behind credentials the app already has —
and §1 of the intent document is that they identify a file more reliably than
anything guessing from a filename.

**What a task would do:** add `radarr` and `sonarr` to `ArtworkSourceId` and
`ARTWORK_SOURCES` (`needs` must grow a `radarr-credential`/`sonarr-credential`
arm); write providers in `artwork-providers.ts` that read `images[]` from the
movie/series record the naming provider already fetches, selecting by
`coverType` (`poster` for shape `poster`, `fanart` for `wide`) and mapping to
`ImageCandidate{url, aspectRatio}`; extend `ARTWORK_SOURCE_ORDER` so
`placeInOrder` puts them last. **Watch two things:** `isSetUp` short-circuits
on `Object.hasOwn(ARTWORK_SOURCES, id)` *before* consulting the metadata
provider registry (`credentials.ts:50-56`), so ids shared with naming
providers must give the same answer through both arms or the check must be
restructured; and the image host is the user's own server, which `net.rs`
reaches only because Settings names it.

### M2 — the only failure a bulk artwork run can report is never shown

`artworkForSelection` classifies one outcome as a real failure,
`could-not-look`, and records *why* on each row (`library-artwork.ts:364`,
`:530`). `artworkRunProblems` exists to extract exactly those rows
(`library-artwork.ts:548-550`). **It is exported, it is asserted by five tests
in `tests/artwork-bulk.test.ts`, and nothing in `src/` calls it.** The banner
at `App.tsx:1713-1745` shows only the count folded into
`describeArtworkRun`'s sentence — "3 could not be looked at" — with no way to
learn which three or what went wrong.

This is the "a unit can pass review while nothing calls it" pattern exactly.
Over 1,900 files a bare count is useless: the files are the thing.

**What a task would do:** render `artworkRunProblems(artworkReport)` in the
report banner as a short expandable list of `fileName` + `problem`, bounded
(the first ten, then "and N more"), in the same place the banner already
distinguishes faults from non-faults. The data is already on the report; no
engine change is needed.

### M3 — the README says nothing about artwork

`grep -i artwork README.md` returns nothing, across 1,107 lines that document
checks, repairs, metadata lookup, subtitles, Radarr/Sonarr/Bazarr, repair
modes, output placement and transcoding in detail. Artwork is a shipped
user-facing feature with two settings, a drag-ordered source list, a bulk
action, clipboard copy and paste, and a rule about when a picture is refused
that somebody *will* ask about ("why does it say there is no room?").

Two parts:

- **A section under "What it does about it"**, beside *Changing what a file
  says about itself*: where a picture comes from and that the order is yours;
  that a file with one keeps it unless you tick the box; that it is written
  into the header without copying the film, and that where it will not fit it
  is not written at all, because appending the header past the film is the
  fault this app exists to fix; the `Bulk → Give artwork` run and its six
  outcomes; copy and paste and the 8 MiB ceiling; and that Matroska gets none.
- **An Apple paragraph.** README and `NOTICE.md` carry explicit attribution and
  non-affiliation notices for TMDB (`README.md:263`) and TheTVDB
  (`NOTICE.md:147-166`). Apple's `uts-api` is reached with no key and no
  notice anywhere. One paragraph in `NOTICE.md`, in the voice of the TheTVDB
  section, saying what is called, that no Apple code is bundled, that no
  account or key is used, and that the app is not endorsed by or affiliated
  with Apple.

---

## 6. Unclear

1. **What `artwork: false` is supposed to mean for a paste.** The setting's own
   doc says "when it is off the feature does nothing: no folder is scanned …
   and nothing is fetched" (`types.ts:956-963`), and the Apple plan's global
   constraint was stricter — "no scan, no request, **no temp file**". A paste
   with the setting off still writes a hidden file beside the media and sets
   `artworkPath`: `artworkControls` never consults the setting
   (`pasted-artwork.ts:106`), and `libraryArtwork.stage` returns a
   pre-chosen `artworkPath` *before* the `settings.artwork` check, deliberately,
   so the picture has an owner to clean it up (`library-artwork.ts:230-247`).
   Reading a deliberate act as exempt from a switch about automatic behaviour
   is defensible, but the design never says. **It would need to say** whether
   the switch governs "the app looking for pictures" or "pictures at all" —
   and if the latter, whether Copy is governed too.

2. **Removing a picture.** The intent document lists it "not built, not
   confirmed"; the design never mentions it. A file whose poster is wrong can
   be given a different one but not emptied. **It would need to say** whether
   an empty `covr` is a thing a user may ask for, and what happens to the
   header space it leaves.

3. **Choosing between candidates by hand.** §3 makes the picker an explicit
   non-goal, with the condition attached: "a picker can come later if the
   automatic choice turns out to be wrong often enough to be worth the screen."
   Nothing measures how often it is wrong, so the condition can never be met.
   **It would need to say** what evidence would reopen it.

4. **Whether a filter for "files with no picture" is wanted.** §7.4 forbids a
   check module and §3 forbids backfilling, and a facet is neither — but it is
   adjacent enough that it should be decided rather than drifted into. I do
   **not** file it as a gap: `Give artwork` over a select-all is bounded,
   interruptible and short-circuits on files that already have one with no I/O,
   so the filter buys convenience rather than capability.

---

## 7. Bugs found

### B1 — "Give artwork" promises an in-place write it cannot always deliver (user-visible string over real behaviour)

Two strings assert unconditionally that no film is copied:

- `App.tsx:1570` (menu hint): "…and write it into the header **without copying
  the film**".
- `App.tsx:1720` (report banner): "Each file given one has a repair on the Jobs
  tab, **which writes the picture into the header without copying the film**."

`tryArtworkOnly` refuses the in-place route in two cases
(`runner.ts:1800-1802`):

```ts
if (this.host.kind === 'remote') return false
if (settings.outputPlacement !== 'in-place' || outputPath !== result.file.path) return false
```

When it refuses, the job falls through `tryInPlace` to the ordinary remux and
**copies the whole film** to add a poster. Nothing gates the menu item on
either condition (`App.tsx:1577` checks only `settings.artwork`). So a user on
a remote host, or with output placement set to anything but in-place, who
selects 400 films and presses *Give artwork*, gets 400 full film copies after
being told in two places that none would happen. That is the plan's own global
constraint — "artwork is never a reason to remux a file that needs no repair" —
broken, not merely misdescribed.

`writeCost` already asks these exact questions honestly for the single-file
screen (`edit-only.ts:243-249`), which is where the correct predicate lives.

**Fix either way, but decide:** gate the action (disabled, with a
`disabledHint` naming the setting), or make both strings conditional on the
same predicate `writeCost` uses. I would gate it — a film copy per file is not
something to warn about, it is something not to do.

### B2 — the 0.8.9 release note says artwork is off by default; it is on

`release-notes.ts:235`: "Artwork is off by default and lives under Settings →
Metadata…". `defaults.ts:122` is `artwork: true`, with a comment explaining
why on is right. The notes are shown in-app under *What's new*, and this is
the one sentence that tells somebody whether they need to go and switch
anything on. Shipped wrong since 0.8.9.

### B3 — two more claims in the same release note that the code does not make

Same entry, same file:

- `:215` — "The metadata screen shows what the file carries **and what it is
  about to be given, side by side**." The metadata dialog shows a second
  picture only after a paste (`MetadataDialog.tsx:672`). §7.5's own Task 10
  amendment is explicit that a dialog *cannot* honestly show what would be
  written, and that the side-by-side is the Arrivals pane alone. The note
  describes the behaviour the design rejected.
- `:226-227` — "Every file is accounted for afterwards: given one, already had
  one, nothing found, or **no room**." `no room` is not an outcome
  `artworkForSelection` can produce; it is discovered later by the writer and
  reported on the job (`library-artwork.ts:318-322` says so in as many words).
  The three outcomes the run *does* report and the note omits are
  `spoken-for`, `cannot-carry` and `could-not-look`.

`release-notes.ts` is not prettier-formatted and must be edited by hand.

### Deferred findings this audit independently confirms are still live

Not a re-triage — 0.8.13 covers the thirty separately — but these were checked
against the tree and are still present, and the six "fix before shipping" items
plus both borderline ones ([220], [216], [217], [182], [146], [259], [221],
[180]) are all **closed**.

- **[141]** `sameFilm` accepts any ` - ` suffix, so `Film (1989) - Behind the
  Scenes` can donate (`artwork-source.ts:275`).
- **[142]** the film rung does not skip the request's own stem; a Library file
  reads its own header first unless `replace` set `exclude`
  (`artwork-source.ts:402-414`).
- **[144]** `isSeasonFolder` matches `Season 2`/`Specials` but not `S02`
  (`artwork-source.ts:280`), so under that layout the walk-up to the show
  folder is lost.
- **[258]** above `ARTWORK_ROWS = 50` the bulk dialog's thumbnails simply vanish
  with nothing said (`BulkMetadataDialog.tsx:280`).
- **[218]** stale justification in the `types.ts` header comment.

One more, not in the deferred list: `types.ts:969-970` still describes
`artworkShape` as "which shape of picture to fetch **from TMDB**", which
predates Apple. The Settings hint beside it (`SettingsPanel.tsx:781`) is
current and well-written; only the doc comment is stale.

---

## 8. What 0.8.13 should do, most valuable first

1. **B1 — stop "Give artwork" copying films, or stop saying it does not.**
   The only finding where the app does something materially expensive that two
   user-visible strings deny; over a selection it multiplies by the selection.

2. **B2 — correct "Artwork is off by default".** One word, shipped wrong since
   0.8.9, and it is the sentence that decides whether somebody ever finds the
   feature.

3. **M2 — show which files a bulk run could not look at.** The data, the
   extractor and its tests already exist and nothing calls them; it is a
   render, and without it the one real failure class is invisible over 1,900
   files.

4. **M3 — document artwork in the README, and give Apple its notice.** The
   largest undocumented user-facing feature in the app, in a project that
   documents everything else at length and is careful about attribution
   everywhere else.

5. **B3 — correct the two remaining overclaims in the 0.8.9 notes.** Same file
   as B2, so the same visit; both describe behaviour the design deliberately
   chose against.

6. **M1 — Radarr and Sonarr as artwork sources.** The one designed source never
   built, and the only remaining answer for a title with no neighbour that
   Apple has never heard of. Largest of the six; genuinely new code and a
   wrinkle in `isSetUp` to resolve first.

7. **The deferred findings**, per the backlog, with [141] and [144] taken first:
   they are the two that cost a *wrong-shaped* picture rather than merely a
   wasted read, and both are a few lines in a file the above work already opens.

8. **Settle the two live questions in §6** — what `artwork: false` means for a
   paste, and whether removing a picture is a thing — as doc edits, so the next
   audit does not rediscover them.
