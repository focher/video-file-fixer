# Groundwork for release 0.8.12 — what the code actually looks like today

Read on 2026-12-29, before the design for Part 2 was written. Facts, so the
design argues from the code rather than from memory.

## The two rules really are blind

`looksForced` and `looksSdh` are at `src/shared/plex/tracks.ts:89` and `:95`.
Both are the same two lines: a disposition flag, then a pattern match against
`stream.title`.

```ts
export function looksForced(stream: SubtitleStream): boolean {
  if (stream.disposition.forced) return true
  const title = stream.title ?? ''
  return FORCED_TITLE_PATTERNS.some((pattern) => pattern.test(title))
}
```

Nothing in this library carries a track title and the dispositions are
largely unset, so both return `false` almost everywhere. That is the whole
of the diagnosis in the design: `track-order`
(`modules/checks/track-order.ts:146`) and `track-default-subtitle`
(`:59-65`) both branch on these two functions, so with both answering
`false` they cannot do the thing they exist to do. `track-forced-subtitle`
(`:29`) is in the same position.

## `nb_frames` costs nothing, and this is checked

The probe already runs with `-show_streams`
(`src/shared/plex/probe.ts:397`), which returns `nb_frames` among the
per-stream fields wherever the container reports it. **No ffprobe argument
has to change.** The only reason the app does not have cue counts today is
that `parseStream` never reads the field: the subtitle branch at
`probe.ts:287-293` builds

```ts
const subtitle: SubtitleStream = { ...base, kind: 'subtitle', isImageBased: isImageSubtitle(base.codec) }
```

and stops there. So the design's "no new file parsing, no extra pass" is
accurate, and the work is a field on `SubtitleStream` plus one line in the
parser.

Matroska does not always report `nb_frames`, which is exactly why the design
splits the cost: count-based classification during a scan where the number
is there, and the text-based part folded into a repair's own ffmpeg
invocation.

## The existing `-show_entries` is not a restriction

```
'-show_streams', '-show_entries', 'stream_side_data_list'
```

The `-show_entries` here *adds* Dolby Vision side data; it does not narrow
`-show_streams` to a subset. Nothing has to be added to it for `nb_frames`.

## Chapter tracks

The design's warning stands: wherever the container is read directly,
chapters must be excluded by handler type rather than assumed absent.
`subtitleTracks()` at `tracks.ts:80` filters on `s.kind === 'subtitle'`,
which comes from ffprobe's `codec_type` and already excludes chapters — but
any new code that reads the container itself has to make the same exclusion
for itself.

## Writing a name and a flag: what is already there, and what is missing

`TrackPlanChange` (`src/shared/types.ts:253`) already carries `setTitle`,
`setForced`, `setDefault` and `drop`. So three of the four things Part 2
wants to write need no new field.

Two things do need attention.

**`setTitle` carries a comment that Part 2 makes false.** It reads:

> Only ever set by hand: nothing in the rules has an opinion about what a
> track should be called.

The Subtitle track names rule is exactly a rule with an opinion about what
a track should be called. The comment has to be rewritten rather than left
to mislead — and the rest of it, that a name is not a fixed-width field so
writing one means rewriting the file, stays true and is the reason the rule
ships switched off.

**There is no `setHearingImpaired`.** The design says the rule "sets the
`forced` and `hearing_impaired` dispositions to match", and only the first
of those can be expressed today. The writer at `plex/command.ts:563-578`
emits a whole disposition flag list whenever `setDefault` or `setForced` is
present, and takes `hearing_impaired` from the *source* unconditionally:

```ts
if (entry.source.disposition.hearingImpaired) flags.push('hearing_impaired')
```

So the work is three small edits in one place: a `setHearingImpaired?:
boolean` on `TrackPlanChange`, that field added to the condition that
decides whether to emit `-disposition` at all, and the line above changed to
`setHearingImpaired ?? entry.source.disposition.hearingImpaired`. The
pattern to copy is the two lines directly above it, which already do exactly
this for `default` and `forced`.

## The module shape a new rule has to fit

`src/shared/plex/modules/checks/track-forced-subtitle.ts` is the closest
existing example and the one to read: a `CheckModule` with `id`, `title`,
`summary`, `whatItDoes`, `howItWorks`, `ifDisabled`, `raises`, and a `run`
returning `{ signals: { trackChanges }, findings }`.

`startsOff: true` exists on the framework (`modules/framework.ts:96`) and
has one existing user, `checks/metadata-missing.ts:46`, which is the
precedent to follow for a rule that must not flag an entire library the
moment it is installed.
