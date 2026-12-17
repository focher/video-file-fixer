# Video File Fixer — subtitles you can read: splitting long cues

**Date:** 2026-12-16
**Status:** design, awaiting approval

---

## 0. Primary directive

> **A file this application has fixed and approved as optimal must direct play
> on a remote Plex client.**

A subtitle track is part of that file, and a wall of text on screen is a defect
in it the same way a trailing moov atom is. This change does not touch
containers, codecs or streams; it changes what the words look like when the
remote client paints them.

---

## 1. Intent, and why

The complaint, verbatim:

> *"The Whisper based generation of the subtitle track is accurate, but it
> should break up the subtitles into smaller segments based on the character
> speaking. Right now, it puts a lot of text on the screen at the same time."*

Asked whether the goal was knowing who is talking or simply being able to read
it, the answer was:

> *"two lines at a time that I can read"*

So this is a readability problem, not a diarization problem. The wording is a
diagnosis of the symptom — long cues *feel* like several speakers crammed
together — but the fix asked for is smaller, more frequent cues.

**Why it happens.** Whisper decodes in windows of up to thirty seconds and
emits one segment per decoded span. `asr.ts:193` builds the local command as

```
-m <model> -f <audio> -osrt -of <stem> -pp -l <lang>
```

with no length constraint, so a segment is whatever the model decided to end.
A continuous passage of dialogue can come back as a single cue holding four or
five sentences. The hosted path has the same shape: `asr.ts:508` reads whatever
`segments[]` the endpoint returns, and endpoints segment the same way.

**Why nothing corrects it afterwards.** `cues.ts` is the module that owns cue
arithmetic — it exports `shiftCues`, `scaleCues`, `sortCues`, `cleanCueText` —
and there is no splitter anywhere in the codebase. Cues are written out exactly
as the engine produced them.

---

## 2. Goals

1. No cue carries more than two lines of text.
2. No line is longer than a remote client can comfortably paint and a viewer
   can comfortably read.
3. Cuts land where a reader expects a pause — at sentence ends first, clause
   boundaries second — and never inside a word.
4. The pieces of a split cue keep plausible timings, and keep the start and end
   the engine gave the whole.
5. A cue that is already fine comes back **untouched**, bit for bit.
6. Works on every path that produces cues, not just local Whisper.

## 3. Non-goals

- **Speaker detection.** Whisper returns no speaker information on either path.
  whisper.cpp's only speaker feature is tinydiarize (`-tdrz`), which requires an
  English-only `small.en-tdrz` model that is not among the five in
  `WHISPER_MODELS`. Out of scope, and not what was asked for.
- **Word-level timestamps.** Deliberately deferred — see Approaches.
- **Changing the Whisper command line.** No new flags on either engine.
- **A new setting.** See Decisions.
- **Re-cutting subtitles already inside or beside the film.** Reading an
  embedded or sidecar track for inspection shows what is really there.

---

## 4. Approaches considered

### A. Split the cues after the fact, in `cues.ts` — **chosen**

A pure function over cues: break at sentence ends first, then clause
boundaries, never mid-word; cap lines and line count; interpolate the timings
of the pieces across the span the engine gave the whole.

- One pure, testable function in the module that already owns this kind of
  arithmetic.
- Works on local Whisper, hosted Whisper, downloaded subtitles and translated
  ones — every path, identically.
- No new flags, no endpoint feature dependencies, no engine divergence.
- **Cost:** timings inside a split are interpolated, not measured.

### B. Ask whisper.cpp to do it (`-ml 42 -sow`)

Real token timings rather than interpolated ones.

- Rejected: local path only; hosted transcriptions would still need A, so the
  two engines would visibly disagree; it splits purely on length rather than at
  punctuation, so cuts land mid-clause; and it cannot improve a subtitle that
  was downloaded or translated.

### C. Word-level timestamps, then regroup (`-ml 1 -sow`; `timestamp_granularities`)

Best possible cut points *and* exact timings.

- Rejected for now: not every OpenAI-compatible endpoint supports word
  timestamps, so A is required as a fallback regardless — C is A plus a second
  mechanism. It remains a clean later refinement: it would feed better-timed
  input to the same grouping function rather than replace it.

**Why A.** The complaint is readability, not timing precision. Whisper already
anchors the start and end of each segment correctly, so interpolation only
moves boundaries *inside* a span that is right at both ends — the error is
bounded and small, and it shrinks as cues get shorter. A is also the only
option that improves subtitles the user did not transcribe.

---

## 5. Constraints and shape

**Where it lives.** A new exported function in `src/shared/subtitles/cues.ts`,
pure, taking `readonly Cue[]` and returning `Cue[]`, in the same style as
`shiftCues` and `scaleCues`. No host, no settings, no I/O.

**Where it is applied — the producers, not the readers.**

| Call site | Applied | Why |
|---|---|---|
| `transcribe()` (`service.ts:840`) | yes | Covers both engines in one place: `transcribeLocally` and `transcribeRemotely` both return through it. The complaint. |
| `translate()` (`service.ts:1118`) | yes | An LLM translation of a long cue stays a long cue. |
| `fetchSubtitle()` (`service.ts:264`) | yes | A downloaded four-line wall is the same defect. Safe because of goal 5. |
| `readEmbedded()`, `readSubtitleFile()` | no | Inspection must show what is actually in the file. |

Applying it in the producers rather than at the write sites keeps the dialog's
preview and the written track identical — what you see is what gets muxed.

**Readability targets** (broadcast convention, Netflix/BBC English):

- At most **2 lines** per cue.
- At most **42 characters** per line for space-delimited scripts; **16** for
  CJK and other scripts whose glyphs are full-width, since 42 of those will not
  fit a 16:9 frame.
- A **minimum on-screen time** of about one second per piece, best-effort —
  borrowed from siblings inside the same split, never stolen from a neighbouring
  cue and never extending past the original span.
- A small gap between consecutive pieces so a swap is visible rather than a
  flicker, carved from the end of the earlier piece only when it can afford it.

**Cut-point priority**, highest first:

1. Sentence end — `.`, `!`, `?`, `…` followed by whitespace, excluding
   abbreviations and decimals.
2. Clause end — `,`, `;`, `:`, `—` followed by whitespace.
3. After a closing bracket or quotation mark.
4. The last whitespace that fits.
5. Never inside a word. A single word longer than the limit overflows rather
   than being hyphenated.

For scripts without spaces, rules 1–3 still apply and rule 4 degrades to a
character boundary, which is how those scripts are subtitled anyway.

**Timings.** The span of the original cue is divided across its pieces in
proportion to the rendered character count of each. The first piece keeps the
original `startMs`; the last keeps the original `endMs`.

**Inline styling must survive the cut.** SRT styling that Plex renders — `<i>`,
`<b>`, `<u>` — is kept by `cleanCueText` on purpose. A cut landing inside an
open tag must close it at the end of the earlier piece and reopen it at the
start of the later one, or the rest of the film is italic.

**Ordering.** Split before anything that correlates cues by index or timing. In
practice the producers hand their cues straight on, so this means splitting at
the end of each producer, after `cleanCueText` has run.

---

## 6. Decisions

**No new setting.** Sensible broadcast defaults, applied always, like the rest
of the rules. A knob here would be a knob nobody can calibrate without watching
a film twice, and the app's direction is away from asking.

**Untouched when it fits is a hard guarantee, not an optimisation.** A cue
within the line and line-count limits is returned as the same object, with its
existing hard line breaks intact. This is what makes it safe to run over
downloaded subtitles: a well-authored two-line cue — including the `- …` /
`- …` two-speaker convention — is never rewritten, and the minimum-duration
and gap rules apply only to cues that were actually split.

**Interpolated timings are accepted.** Measured word timings are approach C,
deferred. If a real film shows the interpolation reading loose, C feeds the
same function better input rather than replacing it.

**No change to either engine's invocation.** The hosted and local paths keep
producing exactly what they produce today; the correction is downstream of
both, so they cannot drift apart.

---

## 7. Left to the builder

- The exact function name and signature, following `cues.ts` conventions.
- The balancing rule that stops the final piece being a two-word runt, and the
  tie-break when two cut points score equally.
- Whether line wrapping within a cue is a second pass over the split result or
  falls out of the same scan.
- The exact gap and minimum-duration values within the ranges above.
- Which script-detection test decides the CJK line limit.
- Tests: real-world long cues from a transcription, a cue that already fits
  (must come back identical), a styled cue cut mid-`<i>`, a cue that is one
  enormous word, a CJK cue, and a cue too short to give its pieces a full
  second.

---

## 8. Scope

Small. One pure function plus its tests, and three one-line call sites.
