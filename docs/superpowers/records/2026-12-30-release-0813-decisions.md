# Release 0.8.13 — the decisions it was executed on

Eight tasks, 52 commits, executed by subagents against
`docs/superpowers/plans/2026-12-30-artwork-gaps.md`. The working ledger
is deleted with the workspace; these are the decisions that shaped the
code, kept because the next person to touch artwork will otherwise
rediscover the questions rather than the answers.

Twenty-six rulings were made. The ones below are the ones that changed
what shipped.

## Scope and plan

**[162] moved from Task 7 to Task 3.** The triage filed it at
`command.ts:366-369`, which is the same hunk Task 3 rewrites. One task
owns one hunk.

**Tasks 6 and 8 ship with no tests.** Both are prose. This is not a
Global Constraint violation; a documentation task with invented tests is
worse than one without. Task 6 later added the project's first
documentation test anyway, on the reviewer's suggestion.

**Task 7 runs last** and carries Task 5's `isSetUp` decision, because
four of its findings live in `artwork-source.ts`.

## The artwork fast path

**`tryArtworkOnly` learns to rename rather than refusing a rename.** The
review proposed refusing any file whose name would change. That would
have gutted the feature: a misnamed file is the normal state of this
library. `resolveOutput` never reads `plan.rename`, the shipped
templates are non-empty, and `mp4Extension` rewrites every MP4's
extension — so the refusal fired on nearly everything. It renames
through the existing `renameTo`, as `tryInPlace` already did.

**`ARTWORK_ROW.whenRenamed` is a required field**, so a new row cannot
be added without deciding what it says when the file was also renamed.
The alternative was a row that reads "the file is unchanged; renamed
to …".

**The refusal is asked last**, after `cannot-carry`, `already-there` and
`spoken-for`, so a refused run still reports its per-file answers one by
one. Nothing pinned that ordering until the whole-branch review found
that moving the refusal to the top passed every test.

## The muxer-refusal adviser

**The poster gets an `outputs` entry but is not added to `mapped`.**
Putting it in `mapped` would have made [162] reachable — on a file with
no real video a poster in `mapped` would be `primary`. `outputs` is
diagnostic-only and the emitted ffmpeg arguments are byte-identical.

**The compatibility audio track gets a third `OutputSource` variant**
rather than the source stream's entry. The source is also mapped in its
own right, so reusing it would put two output ordinals on one
`MediaStream` and collapse to confident advice about the lossless track
— the original defect in a second costume.

## Radarr and Sonarr as artwork sources

**`isSetUp` resolves through the provider arm first.** The two
registries share one function keyed by a bare string id. Adding
`radarr`/`sonarr` to `ARTWORK_SOURCES` would have rerouted
`isSetUp('radarr', …)` for the **naming** side, whose callers are in
files Task 5 never names. A test now pins that the two registries agree
on every shared id.

**`defaults.ts` was not touched.** A source in `ARTWORK_SOURCES` but
absent from a stored `artworkOrder` is unreachable by the walk and
addable in one click — which is what makes "off unless configured" true
for existing machines and not only fresh installs.

**The image route is `/api/v3/mediacover/`, not `/MediaCover/`.** With
Forms auth on — mandatory since Sonarr v4 and Radarr v5 — the latter
ignores `X-Api-Key` and redirects to `/login`.

**`FOREIGN` is an ordered list and Sonarr tries `tvdbId` then
`tmdbId`.** With `tvdbId` alone the rung was dead on the shipped naming
default, because the TMDB naming provider never sets one. A single
`foreignId()` feeds both the request and the record pick so they cannot
disagree.

**No cache on the series lookup.** The expensive case exists only if
Sonarr ignores a filter parameter there is no evidence it ignores, and a
cache that cannot tell "no such series" from "nobody picked up" costs a
season its artwork.

## Documentation

**Apple's notice claims nothing about Apple.** TheTVDB's credit exists
because its licence requires it; Apple's endpoints are reached with no
key and no registration, so the code knows nothing about Apple's terms
in either direction. Four drafts of that sentence each fixed the
previous claim by asserting its mirror image before the fifth said only
what this program does.

**Removing a picture stays out of scope**, with two exceptions recorded
beside it: the metadata screen's track table already offers Remove on an
embedded cover-art stream, and a repair into Matroska drops cover art
because the container cannot mark it.

**A pasted picture is written regardless of `artwork: false`.** This
records existing behaviour — every gate on the setting is on a search
path, and the paste returns above the gate.

## Shipped knowingly unfinished

- **Report only.** A bulk run stages for a Report-only file and counts
  it as given; the repair it queues writes nothing. §8.2 of the artwork
  design records the gap and the decision it needs. A test pins today's
  behaviour and is meant to fail when somebody fixes it.
  **Closed 2026-12-31:** answer 1, a `report-only` outcome, with the
  per-path modes made a required dependency of the run. §8.2 now records
  the decision rather than the gap.
- **R14.** A staged poster survives shutdown. A launch sweep cannot tell
  an orphan from a poster waiting on an unsaved paste, so a real fix
  needs the store persisted.
  **Closed 2026-12-31:** the store is persisted, which was the right
  half of that reasoning, and the other half turned out not to be a
  problem. A sweep of the *folder* cannot tell the two apart, but a list
  read at launch can: the paste a picture might be waiting on lives in
  window state, and the window is gone, so every path on the list is an
  orphan. `sweepStagedPosters` checks the name before removing anything,
  because the list is a file something else could corrupt.
- **Two facts only a live service settles:** that
  `/api/v3/mediacover/` accepts the header, and that Sonarr populates
  `SeriesResource.tmdbId`. Both fail safe.
  **Settled 2026-12-31, against the user's own Radarr 7.1.2.11103 and
  Sonarr 5.0.0.3250, both behind a reverse proxy with a `/radarr` and a
  `/sonarr` urlBase.** Both hold.

  | Checked | Result |
  | --- | --- |
  | `GET /api/v3/mediacover/{id}/poster.jpg` + `X-Api-Key` | `200 image/jpeg`, 1,249,500 bytes, sniffs as JPEG |
  | the same with no key | `401`, nothing |
  | `/MediaCover/{id}/poster.jpg` (the path the API advertises) + header | also `200 image/jpeg` on this install |
  | `SeriesResource.tmdbId` | present on 300 of 300; non-zero on 295; zero on 5 |
  | `managerImageUrl` against the real reported path | `…/radarr/api/v3/mediacover/251/poster.jpg?h=…` — urlBase said once, query kept, fetch returns a JPEG |
  | Sonarr poster through the same builder | `200 image/jpeg`, 133,060 bytes |

  The five series with `tmdbId: 0` degrade exactly as designed: no id,
  no request, next rung.

  Two things the check turned up that were not the question. The
  `/api/v3/movie` reply for this library is **8,987,331 bytes — 8.57
  MiB**, which is over the old 8 MiB `MAX_REPLY_BYTES` and under the 64
  MiB the `large` flag now allows, so that fix was needed and is
  sized right. And `baseUrl` earning its keep: a base with a trailing
  slash builds `//api/v3/…`, which this proxy answers with `200
  text/html` — the SPA shell, not a 404 — so without the trim the
  failure would be a parse error with a success code behind it.

  The checks ran from a throwaway test against the live servers and it
  was deleted afterwards: it needs the user's API keys and two machines
  that are not on this network.

## Postscript: the defect this release was really about

Thirteen user-visible strings claimed more than the code knew. Five were
in one release-note paragraph, three of those universal quantifiers
written by somebody describing the feature they meant to build. One
sentence needed four drafts because each repair asserted the mirror
image of the claim it fixed.

Two things worked. Reading the code **in order to describe it** found
the release's best unplanned finding — a false claim in the metadata
dialog that three reviews of the same code path had missed. And naming
the defect class out loud moved it upstream: by Task 3 the implementers
were catching instances in their own drafts before any reviewer saw
them.

One did not: the thirteenth instance was a wrong test count that the
controller passed into a brief without checking, and it landed in the
commit immediately after one titled "Drop two counts that the release
had already made wrong."
