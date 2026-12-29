# Release 0.8.12 — subtitle tracks get identities

This is **Part 2** of the rules-and-actions review
(`docs/superpowers/specs/2026-12-15-rules-and-actions-review-design.md:375`),
worked out against the code as it stands. The groundwork it argues from is
`docs/superpowers/backlog/2026-12-29-subtitle-identities-groundwork.md`.

## 1. Intent

Three subtitle rules in this app have never worked on this library, and they
have never worked for one reason: they ask the file what its tracks are, and
the file does not say.

`looksForced` and `looksSdh` (`plex/tracks.ts:89`, `:95`) each read a
disposition flag and then pattern-match a track **title**. Nothing in this
library carries a track title and the dispositions are largely unset, so
both answer `false` almost everywhere. `track-order`,
`track-default-subtitle` and `track-forced-subtitle` all branch on those two
answers. Three rules, one blind spot.

The fix is to stop asking the file what a track is and work it out.

## 2. Goals

1. **Classify every text subtitle track** as one of `junk`, `duplicate`,
   `forced`, `sdh` or `full`, on every ordinary scan, at no extra cost.
2. **Show it.** `English (SDH) · 1,812` in the panel, whether or not
   anything is ever written.
3. **Make the three blind rules see.** `looksForced` and `looksSdh` take the
   classification as their first source of truth.
4. **A new rule that writes the identity down** — track names and
   dispositions — which **ships switched off** and is reachable as an option
   on the Repair action.

## 3. Non-goals

- **Image-based tracks.** PGS and VobSub have no cue text to read. They get
  a count-based classification and nothing else; the bracketed-ratio test is
  not attempted and must not be faked.
- **Reading the film twice.** No new pass over a file, ever. See §5.
- **Translating or re-timing anything.** Those are existing actions and this
  release does not touch them.
- **Turning the new rule on.** Not in this release and not by migration.

## 4. Anti-goals

- **A library where every file suddenly needs a gigabyte-scale remux.**
  Writing a track name forces a full rewrite — `inplace.ts` refuses it,
  because a name is not a fixed-width field. A rule that flagged all 1,868
  films at once would be a disaster handed over as a fix. This is the single
  reason `startsOff` is not negotiable here.
- **Dropping a track on a guess.** A count alone never drops anything. A
  `duplicate` is dropped only on an exact cue-text hash match.
- **Classifying a chapter track as a subtitle.** Chapters are not subtitle
  tracks and must be excluded by handler type wherever the container is read
  directly.
- **A classification that silently disagrees with what the panel showed.**
  One classifier, one answer, read by the panel and by every rule.

## 5. The cost split, which is the whole design

Classification wants two different things, and they cost wildly different
amounts.

**Cue counts are free.** The probe already runs `-show_streams`
(`probe.ts:397`), and `nb_frames` is in that JSON wherever the container
reports it. The app does not have counts today only because `parseStream`
never reads the field. So `junk`, `forced` and *duplicate-suspect* are
available during an ordinary scan for the price of one line in the parser.

**Cue text is not free.** The bracketed-ratio test that separates `sdh` from
`full`, and the hash that confirms a `duplicate`, both need the words. A
second full read of a film to get them would be indefensible.

So the text-based half rides on a read that is already happening.

**Corrected after reading the code, and this changes the plan.** The
original design said the extraction would be *folded into the repair's own
ffmpeg invocation*. It does not need to be: `buildSubtitleReadCommand`
(`plex/command.ts:698`) already exists, already writes every requested
track out as SRT in **one** pass over the film — its own comment says
running it per track "meant reading a 4.6 GB film three times to recover a
few hundred kilobytes of text" — and `runner.ts:3378` already calls it,
with a per-track fallback for the one track ffmpeg will not decode.

So the text half uses that reader rather than complicating
`buildRepairCommand` with extra mapped outputs and teaching
`redirectOutput` about them. It is the same number of reads for strictly
less risk.

**When that read happens, stated honestly:** whenever something already
needs the cue text — a translate, a resync, a format conversion — and
whenever the **Subtitle track names** action is chosen. The second is a
deliberate choice on named files, and writing a track name forces a full
rewrite anyway, so one subtitle read alongside it is proportionate rather
than a surprise. A plain repair that touches no subtitles pays nothing and
keeps its count-only classification.

**The consequence, stated plainly:** a track classified only by count is
named conservatively, and refined the next time the file is repaired. A
scan says `English` where a repair would later say `English (SDH)`. That is
not a bug to be designed away; it is the price of never reading a film
twice, and the panel should not pretend otherwise.

Matroska does not always report `nb_frames`. Those tracks are unclassified
until a repair, and "unclassified" is a state the panel shows honestly
rather than guessing at.

## 6. The classifier

Per text track, in this order — the order matters, because a track can
satisfy more than one test:

| | Test | Needs |
|---|---|---|
| `junk` | 5 cues or fewer | count |
| `duplicate` | cue-text hash identical to an earlier track of the same language | **text** |
| `forced` | cue count below `max(150, 15% of the file's largest subtitle track)` | count |
| `sdh` | bracketed, parenthesised or `SPEAKER:`-prefixed cues above 3% of the track | **text** |
| `full` | everything else | — |

The thresholds are **measured starting points, not constants handed down**,
and the design they come from says so. They belong in one named place with
the evidence in a comment: 7% and 14% bracketed on two measured SDH tracks,
0% on the full tracks of the same files.

`duplicate` sits above `forced` on purpose: a duplicate of a forced track is
still a duplicate, and dropping it is the useful answer.

## 7. Where the answer lives

A `kind?: SubtitleTrackKind` field on `SubtitleStream`, plus enough to say
*how sure* it is — because a count-only classification and a text-confirmed
one are different claims and the rules need to tell them apart before
dropping anything.

The field is optional because "not classified" is a real state: an image
track, a Matroska file with no `nb_frames`, a container the probe could not
read.

## 8. The rule

`check.subtitle-track-names`, `startsOff: true`, modelled on
`checks/track-forced-subtitle.ts` and taking its `startsOff` precedent from
`checks/metadata-missing.ts:46`.

What it writes:

- A **title**: `English`, `English (SDH)`, `English (Forced)`,
  `Spanish (Forced)` — plain, matching what Plex and Infuse display, and
  readable back by `looksSdh`'s existing patterns, so the app can read its
  own output.
- The **`forced` and `hearing_impaired` dispositions**, to match.
- **Drops `junk` tracks**, and drops a `duplicate` **only** on an exact
  cue-text hash match.
- Leaves `und`-tagged tracks to the existing language rules, which can now
  see what kind of track they are.

Two small pieces of plumbing it needs, both identified in the groundwork:
`TrackPlanChange` gains `setHearingImpaired`, and `setTitle`'s comment —
which currently says no rule ever has an opinion about a track's name —
stops being false.

## 9. What this unblocks

**Corrected during implementation — this section said the wrong thing.** It
said `looksForced` and `looksSdh` take the classification *first*. They do
not. The order is **disposition flag → classification → title**, and the
reversal was ruled during Task 4.

A set disposition flag is the file's own deliberate statement about itself.
The classification is a measurement, and its thresholds are two numbers
taken off two files and written down here as starting points. A measurement
that uncertain answers where no statement was made; it does not get to
contradict one. A *title* is different again — a convention written by
whichever tool last touched the file, not a field the container reserves
for a claim about the track — so the classification does still beat a
title, and that is why the three are ordered rather than merely ranked in
pairs.

The property this buys is worth more than the one it gives up: **the blast
radius of this release is exactly the set of files that said nothing.** It
is also the reversible direction. A file carrying a wrong flag is a problem
the user already had and already knows; a newly wrong answer would be one
this release created, on 1,868 files at once, announcing itself only as
subtitles behaving oddly.

The cost, stated plainly: a track with a stale `forced` flag that the
classifier would have called `full` still answers forced. So this release
cannot be described as fixing every mis-selected subtitle. It fixes every
file that said nothing, which is nearly all of them.

With that correction, `looksForced` and `looksSdh` fall back to the
classification where the flag is silent, and to the title where the
classification is too. That is what makes `track-order` and
`track-default-subtitle` start working, and it is the real payoff of the
release: **default subtitle moves off an SDH track onto the full track of
the same language** where one exists, which is the thing that has been
quietly wrong on every file in the library.

## 10. The risk worth naming

Turning three previously-inert rules on for a whole library is a behaviour
change for every file, delivered by a release that looks like it is about
subtitles. `track-order` and `track-default-subtitle` are **not**
`startsOff`; they are on now and doing nothing. The moment they can see,
they will have opinions about 1,868 files.

Those opinions are *correct* — that is the point — but they arrive all at
once. The release has to be honest in its notes that a library scanned
after upgrading will show findings it did not show before, and that this is
the rules finally working rather than something breaking.
