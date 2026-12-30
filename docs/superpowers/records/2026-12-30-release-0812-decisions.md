# Release 0.8.12 — the decisions taken during execution

The plan for this release was executed with a fresh subagent per task, a
review after each, and a whole-branch review at the end. A running plan
does not stop to ask: every conflict, ambiguity and plan defect was
decided as it came up and recorded with what it costs if the decision
was wrong. The working ledger is gone; this is what it held.

Read this if you disagree with something the release does. Each entry is
a place where the plan or the design did not answer, and somebody had to
choose.

**39 decisions.**

---

### 1. Task 5 is pure functions; the wiring becomes Task 6 — because

the text half must be fully testable where there is no ffmpeg, and CI has
none — if wrong, two tasks were split that could have been one, which
costs a review seat and nothing else.**

### 2. nothing rebuilds the plan mid-repair — because

`buildRepairCommand` (`runner.ts:2028`) runs after the subtitle read
(`:1994`) but reads a `result.plan` built before both, and re-planning
there would let a repair change strategy after the user approved one,
which is a Primary Directive risk — if wrong, the full set of SDH names
takes two repairs instead of one, which the design's §5 already concedes
and the release notes will state.**

### 3. the rule writes no name for an undecided track — because a

count cannot separate `full` from `sdh`, and a wrong `English` on an SDH
track survives into Plex and is read back as truth by the next scan,
where a missing name is merely missing — if wrong, a user who never
repairs twice never gets subtitle names, which is where they are today.**

### 4. Task 1b is a three-layer signature change, not a missed

argument, and its brief says so — because `IntakeDeps.convert` has no
`lookup` parameter at all — if wrong, the implementer over-builds a
change that a single argument would have made.**

### 5. Task 1b's requirement is stated as the outcome, not the

mechanism — "wherever a TheTVDB-derived answer is shown, `creditsTvdb`
decides whether a credit appears" — because the plan misidentified the
surface (Arrivals' item note, not the job log) and the implementer should
fix what is actually there — if wrong, the credit lands in one surface
and not the other, which the task review is positioned to catch.**

### 6. the plan's Task 2 brief must name `RawStream` explicitly —

because the plan said the field "already arrives" and the type says
otherwise, and an implementer trusting the plan would write a line that
does not compile — if wrong, nothing: the fact is verified.**

### 7. the new field on `SubtitleStream` cannot be called `kind` —

because `kind: 'subtitle'` is already there as the union's discriminant,
and the design (§7) proposed `kind?:` without noticing — the implementer
picks the name and states its reasoning — if wrong, a rename later,
caught by the compiler everywhere it is used.**

### 8. `overview` does not fall back to TMDB on an episode match —

because `withCredits` addresses TMDB with *this* match's season and
episode numbers, so on a series whose orderings disagree the fallback
supplies a real episode's synopsis for the wrong instalment, labelled
`provider: 'tvdb'`, which is the defect 1a exists to fix arriving by the
empty door; `seriesOverview` describes the show and not an instalment, and
a movie has no numbering, so both keep the fallback — if wrong, an
episode TheTVDB has no synopsis for shows none, where before it showed a
possibly-correct one.** `isEpisodeMatch` is at
`src/shared/metadata/tags.ts:38` and is the existing predicate for this.

### 9. I1 is fixed in this task, not deferred — because the

diagnostics report prints `job.message` for every job (`report.ts:564`)
and on a renamed job that message is TheTVDB's series name and episode
title (`runner.ts:1277`), while the credit only reaches the report
through log details that print on failure alone; it is the same function
and the same licence surface as debt 1c, so deferring it would leave the
debt half-paid — if wrong, one more line in a report nobody reads.**

### 10. the episode ruling extends to `episodeTitle` and `date` —

because both are episode-addressed (`providers/types.ts:62`,
`tmdb.ts:208` sets `date` to `episode.date ?? match.date`) and
`episodeTitle` is the worse of the two: it becomes `tags.title` and
`{title}` in the naming template, so a mis-ordered series takes the wrong
instalment's name into the filename itself — if wrong, an episode
TheTVDB could not name keeps the name it arrived with.** I should have
seen this when I ruled on `overview`; the reviewer found the other two
doors in the same wall.

### 11. the people stay unguarded and the comment says so — because

the early return `if (match.cast !== undefined) return undefined` means
this function only runs when the identifying service gave no cast at
all, so guarding them would leave no cast rather than an imperfect one,
and fetching them is the entire purpose of `withCredits`; a regular cast
is the same in every episode and only the guest list can be wrong — if
wrong, a mis-ordered series carries the wrong instalment's guest stars,
which is the mildest member of this defect's family.** Fixed myself as
`3d33953`, comment only, no behaviour change — a one-sentence
correction did not warrant another implementer round.

### 12. a zero cue count is *undecided*, not *junk* — because a count

alone must never drop a track and a lying zero (`toNumber('')`) is
indistinguishable from a true one, so the empty track survives the count
pass and waits to be dropped on evidence — if wrong, a genuinely empty
track rides along until the text pass sees it, which costs nothing.**
The implementer chose this over the brief's other reading and was right
to.

### 13. the two type aliases move into `types.ts` beside

`SubtitleStream` — because the implementer's placement made a real
circular import (`types.ts:19` → `plex/subtitle-kind.js`,
`subtitle-kind.ts:30` → `../types.js`), two arrows where one will do,
and a later task adding a value import on either side turns a clean
compile into a runtime cycle; the brief placed the *classifier* in a new
file and said nothing about its aliases, and a type that is a field's
type belongs with the field — if wrong, two aliases sit in a different
file than their function, which costs a reader one hop.**

### 14. the disposition flag outranks the classification; the order is

flag → classification → title. This reverses my own brief and the
design's §9.** Because a set disposition flag is the file's own
deliberate statement about itself, while the classification is a
measurement whose thresholds are two numbers taken off two files; a
measurement that uncertain answers where no statement was made rather
than contradicting one. It also bounds the release: **the blast radius
is exactly the set of files that said nothing**, which is honest,
reviewable, and a sentence the release notes can stand behind. And it is
the reversible direction — a wrong flag is a problem the user already
had, where a newly wrong answer is one this release would have created
on 1,868 files at once. **If wrong, a file carrying a mistaken flag
keeps behaving as it does today**, which is no worse than before.

### 15. the junk exclusion goes in `tracks.ts` beside the predicates,

not in each caller's filter chain — because two callers already share
the same `!looksForced && !looksSdh` idiom and a third will want it, and
a rule spread across call sites is one somebody forgets at the fourth —
and an *undecided* track is still included, the same fall-through that
governs everything else here: exclude what is known junk, never what is
merely unclassified — if wrong, a five-cue track stays eligible to
become somebody's default subtitle.**

### 16. the `inPreferred[0]` last resort stays — because when every

track in the viewer's language is classified junk, a misclassification
must not be the reason a foreign-language film comes up with no
subtitles at all; if the classification is right the cost is a useless
default on a film whose tracks really are junk, and if it is wrong the
cost is a foreign film with nothing, which is the worse failure by a
wide margin — if wrong, a five-cue track is occasionally somebody's
default subtitle on a film that had no better option anyway.** The
implementer raised this rather than deciding silently; the re-reviewer
said it would have argued for the same independently.

### 17. `duplicate` is skipped in `isWorthOffering` — a preference,

not a repair, so nothing is dropped and `track-order` degrades to no
reorder; pinned alone and one line to undo.** Accepted as built.

### 18. the fix goes in `isWorthOffering`, not in the caller — a

track the file explicitly flags `forced` or `hearingImpaired` is worth
offering whatever its cue count, because a short signs track is not an
accident of the format but what a signs track is, and a file that
flagged one has said so. A last resort would fix one branch and leave
the next caller — Tasks 6 and 7 both — to inherit the bug fresh; a
coherent predicate fixes it everywhere and leaves this release with one
rule instead of a rule and an exception — if wrong, a genuinely junk
track carrying a stale forced flag stays offerable, which is the same
cost already accepted and written into the design.** This reverses the
re-reviewer's suggested shape, which was a flag-free predicate plus a
last resort.

### 19. `duplicate` is stricter than the design says — the signature

includes every cue's start and end milliseconds and the parser's
skipped-block count, not just the text — because same words with
different timings is not a copy and its original, it is a subtitle and
a *re-synced* version of it, and dropping the later one is as likely as
not to drop the one somebody fixed; genuine duplicates muxed from one
source agree to the millisecond, so the strictness costs nothing real —
if wrong, two true duplicates survive as two tracks, which is what
happens today.**

### 20. the whole ladder is one pure function rather than the text

half alone — because `duplicate` outranking `forced` has to be
implemented somewhere, and leaving it to Task 6's control flow is
exactly the "bulk runs replicate ladders" failure already on this
project's record, where a caller that stages a ladder in its own
control flow silently overrides it — if wrong, Task 6 is thinner than
planned, which is not a cost.**

### 21. two untagged (`und` or missing) tracks can be duplicates of

each other — because the comparison is on exact text, and two tracks
whose cue text is identical are the same content whatever their tags
say, so the unknown language cannot make the match wrong.**

### 22. the speaker-label test finding nothing in caseless scripts

(Japanese, Chinese, Arabic, Hebrew) is documented and left — because
the bracket test still covers those tracks and SDH conventions in them
differ from the Latin-script ones the marker was measured on; inventing
a rule for a script nobody measured would be the overclaiming this
release exists to avoid.**

### 23. fix I2 in the comment, not the detector — because nobody has

measured a Japanese SDH track, `（）` in Japanese is used for things
that are not sound annotations, and a false `sdh` costs a viewer their
default subtitle; this release's discipline is that an unmeasured rule
does not get written down as a finding — if wrong, Japanese and Chinese
SDH tracks stay undecided, which is where they are today.** The
reviewer measured that `【ドアが軋む】`, `（ため息）`, `（笑声）` and
`ナレーター：` are none of them counted, while Arabic and Hebrew with
ASCII brackets are, so the comment's mitigation claim is true for two
of the four scripts it names and false for the other two. An honest gap
is fine; a false mitigation is not.

### 24. a parsed cue count may stand in for the forced test and the

yardstick but never for `junk` — because `junk` is the one verdict that
removes a track, and a parsed count is a statement about our read of
the track rather than about the track; the two come apart exactly at
the failure cases, where extraction died early or ffmpeg wrote two cues
and gave up, and every one of those is a full track — if wrong, a
genuinely three-cue track in a Matroska file with no statistics tags
survives, which is a small price for never losing a real track to a bad
extraction.** The implementer narrowed my instruction to get here and
was right; the re-reviewer endorsed it and called my instruction too
broad.

### 25. parsed counts are allowed into the yardstick — because in an

all-Matroska file there is otherwise no yardstick at all, every track
is measured against the bare floor of 150, and a 400-cue forced track
beside a 4,000-cue full one comes out `full`, which is I1 again with
extra steps.** Provenance is tracked, not laundered: `fromText` rides
`TrackSize` through `largestTrackSize` into the confidence, and the
re-reviewer verified the yardstick-only case reports `read`.

### 26. the confidence semantics stay as built and the union gains no

third value — because for the rule's two stated uses the check is an
invariant tripwire (`duplicate` and `sdh` are always `read`), which is
what the design asked for, and a third value would be YAGNI — if
wrong, one doc sentence misleads the consumer that writes `(Forced)`,
which is why that sentence is being fixed in the same round.**

### 27. the stronger rule ships — a parse is refused a signature when

it recovered five cues or fewer *or* less than `DUPLICATE_READ_SHARE`
(0.25) of what the container promised — because the dangerous case is
not the obvious collapse but a read that died a fifth in and came back
with four hundred *good* cues, and two copies extracted by the same
ffmpeg fail at the same place and so return the same four hundred,
which a five-cue floor is blind to; the floor still earns its place
because where the container promises eight cues a quarter of them is
two, which mutation P3 proved by surviving until a test was written for
it.**

### 28. the same test gates `sdh`/`full`, not only the signature —

because a bracketed share measured over a fifth of a track is not a
measurement of that track, and `full` outranks a title.** Past my
instruction; the re-reviewer said it would have asked for it.

### 29. the pre-existing `duration * 1000` unit bug stays in this

commit rather than being split out.** — The implementer found it because
the mixed-case test I asked for timed out; `analyseSync`
(`sync.ts:428-436`) takes seconds and multiplies internally, and
`service.ts:583` has always passed seconds, so only the repair path was
wrong. I verified that myself before accepting it. Every timing check a
repair has ever run was made against a timeline a thousand times too
long: the "under two minutes there is not enough dialogue" floor could
never bite, the correlation painted buckets sized from the inflated
number (a two-hour film allocating hundreds of megabytes a pass), and the
speech share shown to the user came out a thousandth of its real value.
The commit message documents it in full and the re-reviewer confirmed the
fix is complete — no other use of `duration` in the method depended on
the inflated value. — **Cost if wrong:** a release-notes reader looking
for this in its own commit will not find it; the whole-branch review and
the notes both carry it instead.

### 30. the implementer's extension of item B's guard to

`check.track-forced-subtitle` stands.** — That rule ships switched *on*
and writes the `forced` disposition from the same classification, so a
guard only in the new rule would have withheld the name while the
neighbour hid the track anyway — precisely the harm item B exists to
prevent. The reviewer confirmed the claim rather than accepting it: the
new candidate set is the old set minus one `continue`, `looksForced` is
bit-for-bit unchanged after the refactor, so no other caller moved, and
it can only ever *withhold* a forced flag, never add one. — **Cost if
wrong:** a genuinely forced track on a file whose container reports no
cue counts keeps its flag unwritten, which is that rule's documented
`ifDisabled` state. Had the guard been absent there, it would itself
have been a finding.

### 31. `und`-tagged tracks keep the name the language rules are about

to write, and the brief's "leave them to the existing language rules" is
read as "do not invent a language for them".** — The rule does not
invent one; it reads `state.trackChanges` for what
`track-language-missing` will write in the same repair, so the title and
the tag agree and the file is internally consistent after one pass.
Skipping them instead would tag a track in repair #1 and name it in
repair #2 for no reason. — **Cost if wrong:** `assumeUndefinedIs` is a
blanket user default rather than evidence about this track, so a
non-English track can be named `English`. Bounded: the language tag is
already wrong in the same way, and the name only agrees with it. **The
`howItWorks` must therefore say what the code does** — that is Important
#4 and it is going back in the fix round.

### 32. C1 is fixed in `probeFile`, not in `analyzeWithModules`.** —

The count pass is free and every consumer must agree: scan, repair,
Arrivals and preview all probe, but not all of them analyse. Classifying
in `analyzeWithModules` would leave the panel's `MediaFile` unclassified
on any path that probes without analysing. — **Cost if wrong:** a probe
does marginally more work on files nobody will ever repair; it is
arithmetic over numbers already in hand.

### 33. C2 is fixed with a per-track fingerprint cache, NOT a

per-file mtime cache.** — The reviewer proposed keying on path + mtime +
stream index. **That cannot work, and the reason matters: the repair
that reads the words also rewrites the file, so the very act that
populates the cache invalidates it.** Repair #1 reads and classifies,
the mux writes a new file, mtime changes, repair #2 misses, and the name
is never written — the exact failure C2 describes, reintroduced by its
own fix. Key instead on what identifies the *track*: path + stream index
+ `cueCount` + language + codec. A track whose cue count and language
are unchanged is the same subtitle, whatever the container around it
did. — **Cost if wrong:** a track that genuinely changed while keeping
its cue count, language and codec keeps a stale verdict; the repair that
could do that is one that rewrote the subtitle's words without changing
how many there are, which the app has no operation for.

### 34. C1 and I1 land together or neither ships.** — C1 without I1

pushes the lone-track `forced` harm across the whole library on the
first scan after upgrade: `track-default-subtitle` reads `looksForced`
directly, ships switched **on**, and with the default settings will set
a 140-cue *only* English track as the default subtitle — full subtitles
burned over English dialogue, by a cheap header edit, in bulk. That is
the Primary Directive harm this release exists to avoid, delivered by
the release. — **Cost if wrong:** none; they are one change.

### 35. the guard belongs inside the classification, not in each

caller.** — The reviewer found the band between the two thresholds where
the rules now disagree: `classifyByCueCount` says forced below
`max(150, 0.15 × largest)` while `forcedAgainstALargerTrack` says yes
only below `0.15 × largest`, so on a 45-minute episode with a 600-cue
full track, a 90–150 cue track is forced for choosing a default and not
forced for writing a flag. **Two predicates disagreeing about one track
is the exact shape of Task 4's N1 bug, which this project has already
paid for once.** `looksForced` must not honour a floor-only verdict. —
**Cost if wrong:** a genuine forced track that is the file's only
subtitle track is not auto-selected; the user picks it by hand, which
is what happens today.

### 36. I2 takes option (a) — a `junk` drop requires a larger

sibling.** — The design contradicts itself (anti-goal §4 "a count alone
never drops anything" against §8 "drops `junk` tracks") and the
implementation followed the wrong half. The guard that exists —
`disposition.forced || disposition.hearingImpaired` — is the one signal
this release exists *because it is absent*. A film with one or two
foreign-language signs has a legitimate 1–5 cue forced track carrying no
flag, and it is dropped silently in bulk from a file the app then
reports as fixed. A 3-cue track beside a 2,000-cue track is junk; a
3-cue track that is the file's only subtitle is a signs track. —
**Cost if wrong:** a genuinely empty track survives in a file that has
no other subtitle. It is five cues.

### 37. the in-place path must run the subtitle read when

`readSubtitleText` is non-empty.** — The reviewer declined to judge this
but widened the already-ruled `strategy: 'none'` case considerably:
`readSubtitleText` is `header-safe`, and `tryInPlace` returns before
`retimeSubtitles`, so a language-tag-and-default-flag plan — **the
common shape on this library** — also never reads. Between that and the
`strategy: 'none'` skip, the words would almost never be read at all. A
read does not rewrite the film, so it stays header-safe; the bug is only
that the in-place path returns too early. The cost is real — an instant
header edit becomes a pass over the film — but a user only reaches it by
switching on a rule that ships off, and having switched it on they want
the names. — **Cost if wrong:** a repair the user expected to be instant
takes minutes. Mitigated by its being opt-in, and it must be said in the
rule's `whatItDoes`.

### 38. deferred minor #3 is promoted and folded into I3.** — The

narrow case needs a throw mid-loop, but the reviewer found the general
case is worse: **every successful retime leaks**, because nothing sweeps
`retimedSubtitles` after the mux consumes it at `runner.ts:2071`. And
the folder is created beside the **source film** while the comment two
lines above says working files must not go there because that folder
"may be read-only or somebody else's" — which on this library, where
`/Volumes/MEDIA` is read-only by standing instruction, is the difference
between a repair working and failing. — **Cost if wrong:** none; it is
cleanup that currently never happens.

### 39. one more targeted fix rather than shipping two known

Importants.** The protocol allows no second fix wave, and I am not
running one — this is two edits in two named locations, each the
smallest change that closes a finding the release's own feature depends
on. — (1) `runner.ts:3634-3639`: the retimed-file registration sits
outside the `try/finally`, so the `catch`'s `return []` skips it and a
throw after one track was retimed orphans that file **inside the scratch
folder**, where `sweepScratch` skips directories and nothing ever looks
again — worse-placed than before the wave. Move it into the `finally`.
(2) `mp4-tags.ts:188-194`: the new comment says "the header path runs
the subtitle pass itself before it finishes", but it governs three
header paths and only `tryInPlace` got the read. `isHeaderOnlyPlan` does
not bar `readSubtitleText`, so `metadataTags` + `readSubtitleText`
satisfies `isTagEditOnly` and `tryTagsOnly` returns first — **and that
is the common shape on this library**, because `subtitle-track-names`
returns `readSubtitleText` with empty `trackChanges` for every file
until something reads it. The feature would silently not happen on any
MP4 whose repair also writes tags. — **Cost if wrong:** a tag-only
repair gains a pass over the film; it is opt-in behind a rule that
ships off.

---

## Postscript: what seven clean task reviews could not see

Every one of the seven tasks was reviewed and driven to a clean verdict.
The whole-branch review then found two Criticals, and **neither was
visible inside the diff** — both turned on call sites no task touched.

**The count classifier had no caller.** `classifyByCueCount` was built,
tested and reviewed in Task 3, and nothing in `src/` ever called it. The
sole writer of `stream.identity` was inside `retimeSubtitles`, which runs
only during a repair that is already reading subtitles for another
reason. So nothing classified on an ordinary scan: the panel would have
said "not read yet" for every track in the library for ever, the three
blind rules would have stayed blind, and the new rule's count-confident
branches were unreachable.

That was a hole in the plan before it was a hole in the code. Task 3's
text read *"The panel and every rule read those two fields and nobody
runs a second classifier"* — passive voice, and **no task was ever told
to be the one that writes them.** Task 6 wired the expensive half in
because Task 6 was told to. Nobody was told to wire the free half.

**No verdict survived the re-probe that precedes every plan.** Every
route that builds a plan calls `probeFile` fresh and analyses the result.
Nothing persisted the answer, so the three verdicts that need the words
could never be written into a file on any number of repairs.

The proposed fix — cache keyed on path and modification time — would not
have worked, and the reason is worth keeping: **the repair that reads the
words also rewrites the file, so the act that populates the cache
invalidates it.** The key had to identify the *track* (cue count,
language, codec), not the file.

**Why no review caught either sooner.** At the last task's head, exactly
one test file reached `probeFile` with cue counts, it built a *single*
subtitle stream, and it asserted only the `cueCount` field. A yardstick
needs two tracks. So no test in the suite could ever have run a
cue-count classification on a probe result — a structural blind spot
sitting precisely where both Criticals lived.

**The lesson for the next release:** a task review verifies that a unit
does what its brief says. It cannot verify that anything calls it. When
a plan introduces a pure function in one task and its caller in another,
name the caller as a deliverable of a specific task, and write at least
one test that exercises the seam end to end rather than the unit alone.
