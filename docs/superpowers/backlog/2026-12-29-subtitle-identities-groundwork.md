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
