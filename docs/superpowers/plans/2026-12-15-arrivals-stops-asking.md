# Arrivals Stops Asking — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An arrival that Radarr or Sonarr fetched is identified, converted and filed without a human touching it, and no file is ever approved that would not direct play.

**Architecture:** Five changes, mostly in `src/shared`. Identification stops filtering services by a filename guess and starts reporting what each service actually said. The re-encode decision splits into two branches — *unplayable* (overrides the repair mode) and *preference* (needs a target the user set **and** a working GPU encoder) — which requires encoder capabilities to reach the rules engine for the first time. And a repair that cannot do everything does everything else instead of nothing, without that counting as approval.

**Tech Stack:** TypeScript (ESM, `.js` import specifiers), vitest (`environment: 'node'`), React 18 renderer, Tauri 2 / Rust shell. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-15-rules-and-actions-review-design.md` (release 1 = Part 1; §0 governs everything)

## Global Constraints

- **Primary directive (§0):** a file this app fixes and approves as optimal must direct play on a remote Plex client. A missing GPU, a repair mode, or a disabled rule may stop the app *acting*; none may make a file read as **approved**.
- The source file in a watch folder is **never written to**. Every request to Radarr and Sonarr is a `GET`.
- `/Volumes/MEDIA` is read-only test material. Never write to it.
- Version stays on the 0.7.x line; patch bump only.
- Never credit Claude as a contributor or committer; no `Co-Authored-By` trailer, no "Generated with" line.
- Never reference the product's previous name anywhere.
- Renderer tests are **source assertions** (read the file, assert on its text), not DOM tests. Shared-module tests are real unit tests.
- Every task ends green on `npm run typecheck` and `npx vitest run`.
- Existing stored settings must keep working: no user re-configures anything.

## Review Focus

Five things the spec implies that no task's happy path exercises. Each has a test attached to the task that owns the code.

1. **Both services claim the same file** — Radarr and Sonarr each return a path match. Expected: the matched entity decides the kind, deterministically, so the file does not land in Movies one run and TV the next. *(Task 1)*
2. **Capabilities are absent, not false** — `environment.capabilities` is `undefined` during startup, on a remote host not yet probed, and in every existing test that calls `analyzeFile` with three arguments. Expected: a preference re-encode is **not** started, and the finding is still raised. Unknown must not read as "GPU present". *(Task 4)*
3. **A file is both unplayable and off-target** — e.g. interlaced MPEG-2 on a CPU-only machine with a HEVC target. Expected: it is re-encoded (the unplayable branch overrides the mode and does not need a GPU), and the target is satisfied on the way through rather than left as a second remainder. *(Task 6)*
4. **The partial repair has nothing permitted to do** — the only finding is the disallowed re-encode. Expected: no pointless rewrite of a multi-gigabyte file; the old `skipped` behaviour is still right for this one case, and the outcome says so. *(Task 7)*
5. **Every service is unreachable** — no Radarr address, Sonarr's key rejected, TMDB not configured. Expected: the hold note carries all three refusals verbatim, and nothing claims a service was consulted that was not. *(Task 2)*

---

## File Structure

| File | Responsibility |
|---|---|
| `src/shared/metadata/providers/index.ts` | **Modify.** Add `askOrder()` beside `preferred()`. |
| `src/shared/metadata/service.ts` | **Modify.** `lookUp` uses `askOrder`; `Answer` carries per-provider refusals. |
| `src/shared/intake/run.ts` | **Modify.** `strictMatch` returns refusals; hold note uses them; the conversion mode respects the unplayable branch. |
| `src/shared/metadata/providers/activity.ts` | **Modify.** History page size and event-type filter. |
| `src/shared/plex/modules/framework.ts` | **Modify.** `MediaContext.capabilities`; `ScanSignals.transcodeReason`. |
| `src/shared/plex/analyze.ts`, `modules/engine.ts` | **Modify.** Thread capabilities through; record which branch demanded a re-encode. |
| `src/shared/plex/modules/checks/video-codec.ts` | **Modify.** `limited` tier becomes advisory. |
| `src/shared/plex/modules/checks/video-target-encoding.ts` | **Create.** The new preference rule. |
| `src/shared/plex/modules/registry.ts` | **Modify.** Register it. |
| `src/shared/types.ts`, `src/shared/defaults.ts` | **Modify.** `preferredVideoEncoding`; migration from `allowHevc`. |
| `src/shared/plex/runner.ts` | **Modify.** Partial repair replaces the `skipped` path. |

---

## Task 1: Ask every service, whatever the filename says

**Files:**
- Modify: `src/shared/metadata/providers/index.ts`
- Modify: `src/shared/metadata/service.ts` (`lookUp`, ~line 224)
- Test: `tests/metadata-ask-order.test.ts` (create)

**Interfaces:**
- Consumes: `METADATA_PROVIDERS`, `MetadataProvider.kinds`, `MetadataProvider.matchesByPath`, `askable(settings)`.
- Produces: `export function askOrder(guess: MetadataKind, enabled: readonly string[]): MetadataProvider[]`

`askOrder` returns **every** enabled provider that matches by path (Radarr and Sonarr both, regardless of `guess`), the one whose `kinds` include `guess` first, followed by the remaining enabled providers filtered by `kinds.includes(guess)` as `preferred` does today. `preferred` stays, unchanged, for `anythingAskable`.

This is safe because Sonarr's and Radarr's queue and history lookups match on `query.filePath` via `matchesByName` and never read `season`/`episode`.

- [ ] **Step 1: Write the failing tests** in `tests/metadata-ask-order.test.ts`

```ts
it('asks Sonarr about a file the name reads as a film', () => {
  const ids = askOrder('movie', ['radarr', 'sonarr', 'tmdb']).map((p) => p.id)
  expect(ids).toEqual(['radarr', 'sonarr', 'tmdb'])
})

it('asks Radarr about a file the name reads as an episode', () => {
  const ids = askOrder('tv', ['radarr', 'sonarr', 'tmdb']).map((p) => p.id)
  expect(ids).toEqual(['sonarr', 'radarr', 'tmdb'])
})

it('leaves out a service that is switched off', () => {
  expect(askOrder('movie', ['radarr', 'tmdb']).map((p) => p.id)).toEqual(['radarr', 'tmdb'])
})

it('asks the database once, for the kind that was guessed', () => {
  expect(askOrder('tv', ['tmdb']).filter((p) => p.id === 'tmdb')).toHaveLength(1)
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/metadata-ask-order.test.ts`
Expected: FAIL — `askOrder` is not exported.

- [ ] **Step 3: Implement `askOrder` in `providers/index.ts` and use it in `lookUp`**

In `service.ts`, `lookUp` replaces `preferred(query.kind, askable(settings))` with `askOrder(query.kind, askable(settings))`. Nothing else in `lookUp` changes.

- [ ] **Step 4: Add the Review Focus test for a contested file**

```ts
// tests/metadata-ask-order.test.ts
it('lets the matched entity decide the kind when both services claim the file', async () => {
  // Radarr's queue and Sonarr's queue both cover the path; Radarr is asked
  // first for a 'movie' guess, so its path match is the answer and the result
  // is a movie — the same on every run.
  const answer = await session.lookUp({ kind: 'movie', filePath: CONTESTED })
  expect(isProblem(answer)).toBe(false)
  expect((answer as Answer).matches[0].kind).toBe('movie')
  expect((answer as Answer).matches[0].pathMatch).toBe(true)
})
```

- [ ] **Step 5: Run the whole suite**

Run: `npm run typecheck && npx vitest run`
Expected: PASS, with the existing `metadata-service.test.ts` and `service-activity.test.ts` still green.

- [ ] **Step 6: Commit**

```bash
git add src/shared/metadata/providers/index.ts src/shared/metadata/service.ts tests/metadata-ask-order.test.ts
git commit -m "Ask both Radarr and Sonarr, whatever the file name looks like"
```

---

## Task 2: Say what each service actually answered

**Files:**
- Modify: `src/shared/metadata/service.ts` (`Answer`, `lookUp`)
- Modify: `src/shared/intake/run.ts` (`strictMatch` ~line 480, `identify` ~line 437)
- Test: `tests/intake-refusals.test.ts` (create)

**Interfaces:**
- Produces: `strictMatch(item): Promise<{ match: MetadataMatch } | { refusals: string[] }>` — replacing the current `Promise<MetadataMatch | undefined>`.
- `lookUp`'s `ProviderProblem.problem` already joins every refusal; this task stops `strictMatch` discarding it.

The hardcoded hold sentence — *"Nothing could say what this file is. Radarr and Sonarr have no download at this path…"* — is **deleted**. The hold note becomes the refusals, one per line, preceded by `Nothing could say what this file is.`

- [ ] **Step 1: Write the failing tests** in `tests/intake-refusals.test.ts`, using the `IntakeRun` + fake-`fetch` pattern from `tests/intake-ask.test.ts`

```ts
it('names only the services it could not get an answer from', async () => {
  // Sonarr answers 401; Radarr has no address; TMDB is not configured.
  const item = await runToHold(/* … */)
  expect(item.heldFor.join(' ')).toContain('Sonarr rejected the API key')
  expect(item.heldFor.join(' ')).toContain('No Radarr address')
})

it('never claims a service was consulted when it was not', async () => {
  // Only Radarr is switched on, and it answered "no film of that name".
  const item = await runToHold(/* … */)
  expect(item.heldFor.join(' ')).not.toContain('Sonarr')
})

it('says so plainly when every service is simply unaware of the file', async () => {
  const item = await runToHold(/* … */)
  expect(item.note).toContain('Nothing could say what this file is')
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/intake-refusals.test.ts`
Expected: FAIL — the note is the hardcoded sentence naming both services.

- [ ] **Step 3: Change `strictMatch`'s return type and `identify`'s hold**

`strictMatch` keeps its "only a `pathMatch` is accepted" rule exactly as it is. When it declines, it returns the refusals: `ProviderProblem.problem` split on sentence boundaries when `lookUp` failed, or `['<Provider> found nothing.']` when it answered with no path match.

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/intake-refusals.test.ts tests/intake-ask.test.ts tests/intake-run.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/shared/metadata/service.ts src/shared/intake/run.ts tests/intake-refusals.test.ts
git commit -m "Hold an arrival with what the services actually said"
```

---

## Task 3: Widen the history window

**Files:**
- Modify: `src/shared/metadata/providers/activity.ts` (`historyRequest` ~line 109, `readHistory` ~line 160)
- Test: `tests/service-activity.test.ts` (modify)

**Interfaces:**
- Produces: `const DOWNLOAD_EVENTS = new Set(['grabbed', 'downloadFolderImported'])` in `activity.ts`.

`pageSize` goes from `200` to `500` in both query strings. `readHistory` skips any record whose `eventType` is present and not in `DOWNLOAD_EVENTS`. A record with no `eventType` is still read — an older or proxied install may not send one, and dropping it would lose a real answer.

Server-side `eventType` filtering is **not** attempted: the parameter's enum values are not recorded anywhere in this repository and guessing them would silently return nothing.

- [ ] **Step 1: Write the failing test** in `tests/service-activity.test.ts`

```ts
it('ignores history records that are not a download', () => {
  const matches = readHistory(
    ok({ records: [{ ...GRABBED, eventType: 'movieFileRenamed' }] }),
    'radarr',
    { kind: 'movie', filePath: FILE }
  )
  expect(matches).toEqual([])
})

it('still reads a record that does not say what kind of event it was', () => {
  const { eventType, ...noType } = GRABBED
  expect(readHistory(ok({ records: [noType] }), 'radarr', QUERY)).toHaveLength(1)
})

it('asks for five hundred records', () => {
  const request = historyRequest('sonarr', CREDENTIAL)
  expect((request as HttpRequest).url).toContain('pageSize=500')
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/service-activity.test.ts`
Expected: FAIL on all three.

- [ ] **Step 3: Implement the filter and the page size**

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/service-activity.test.ts tests/metadata-service.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/shared/metadata/providers/activity.ts tests/service-activity.test.ts
git commit -m "Read more history, and only the records that name a download"
```

---

## Task 4: Let the rules see what the machine can encode

**Files:**
- Modify: `src/shared/plex/modules/framework.ts` (`MediaContext`, ~line 255)
- Modify: `src/shared/plex/analyze.ts` (~line 24), `src/shared/plex/modules/engine.ts`
- Modify: all nine `analyzeFile` call sites — `src/renderer/src/App.tsx:100`, `src/renderer/src/bridge/preview.ts:197`, `src/renderer/src/bridge/tauri.ts:1425,1540,1577`, `src/shared/intake/run.ts:568,707`, `src/shared/plex/scan.ts:178`, `src/renderer/src/components/MetadataDialog.tsx:141`
- Test: `tests/analyze-capabilities.test.ts` (create)

**Interfaces:**
- Produces: `analyzeFile(file: MediaFile, settings: AppSettings, edits?: MetadataEdit, capabilities?: EncoderCapabilities): AnalysisResult`
- Produces: `MediaContext.capabilities?: EncoderCapabilities` (readonly, optional)
- Produces: `export function hasHardwareEncoder(capabilities: EncoderCapabilities | undefined): boolean` in `src/shared/plex/encoders.ts` — `true` only when `capabilities` is present and at least one of `nvenc`, `videotoolbox`, `qsv`, `amf` is `true`.

The parameter is optional and last, so no existing call site breaks; the ones listed are updated to pass what they have. On a remote host the capabilities are the **remote** machine's — pass whatever `environment.capabilities` holds for the host the work will run on, never this machine's.

- [ ] **Step 1: Write the failing tests** in `tests/analyze-capabilities.test.ts`

```ts
it('reaches a rule through the context', () => { /* a stub module reads ctx.capabilities */ })

it('reads absent capabilities as no hardware encoder', () => {
  expect(hasHardwareEncoder(undefined)).toBe(false)
  expect(hasHardwareEncoder({ ...NONE, nvenc: false, videotoolbox: false, qsv: false, amf: false })).toBe(false)
})

it('reads one working encoder as hardware available', () => {
  expect(hasHardwareEncoder({ ...NONE, videotoolbox: true })).toBe(true)
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/analyze-capabilities.test.ts`
Expected: FAIL — `hasHardwareEncoder` is not exported.

- [ ] **Step 3: Add the field, the parameter and the helper; update the nine call sites**

- [ ] **Step 4: Run typecheck and the whole suite**

Run: `npm run typecheck && npx vitest run`
Expected: PASS — the optional parameter means every existing three-argument call still compiles.

- [ ] **Step 5: Commit**

```bash
git commit -am "Let a rule see which encoders the machine actually has"
```

---

## Task 5: A preferred final encoding, set deliberately

**Files:**
- Modify: `src/shared/types.ts` (`AppSettings`), `src/shared/defaults.ts`
- Create: `src/shared/plex/modules/checks/video-target-encoding.ts`
- Modify: `src/shared/plex/modules/registry.ts`, `src/shared/plex/modules/checks/video-codec.ts`
- Test: `tests/video-target-encoding.test.ts` (create)

**Interfaces:**
- Produces: `AppSettings.preferredVideoEncoding: 'as-is' | 'h264' | 'hevc'`, default `'as-is'`.
- Produces: `export const videoTargetEncoding: CheckModule` with `id: 'check.video-target-encoding'`, `raises: ['video-encoding-off-target']`.

**Migration:** inside `withDefaults(partial)` in `defaults.ts` (beside the existing `compatibilityAudio` migration at ~line 201), a stored `allowHevc === false` with no `preferredVideoEncoding` becomes `preferredVideoEncoding: 'h264'`, so anyone who turned HEVC off on purpose keeps converting. `FileVerdict` is `'ok' | 'warn' | 'fail'` — there is no `'pass'`.

**The rule:** when `preferredVideoEncoding` is not `'as-is'` and the video stream's codec does not match it, raise `video-encoding-off-target` (severity `warning`, remedy `transcode`). It signals `{ needsTranscode: true, transcodeReason: 'preference' }` **only when `hasHardwareEncoder(capabilities)`** — otherwise the finding is raised with no signal.

`video-codec`'s `limited` tier (HEVC with `allowHevc` off, VP9, AV1) stops signalling `needsTranscode`. It keeps its finding, severity `warning`.

- [ ] **Step 1: Write the failing tests** in `tests/video-target-encoding.test.ts`

```ts
it('says nothing when the file already matches the target', () => { /* hevc source, hevc target → no findings */ })
it('says nothing when no target is set', () => { /* h264 source, 'as-is' → no findings */ })

it('reports an off-target file on a machine with no GPU, and asks for no re-encode', () => {
  const result = analyzeFile(H264_FILE, settings({ preferredVideoEncoding: 'hevc' }), undefined, CPU_ONLY)
  expect(codes(result)).toContain('video-encoding-off-target')
  expect(result.plan.requiresTranscode).toBe(false)
})

it('asks for the re-encode when a GPU encoder is there', () => {
  const result = analyzeFile(H264_FILE, settings({ preferredVideoEncoding: 'hevc' }), undefined, NVENC)
  expect(result.plan.requiresTranscode).toBe(true)
})

it('still reports off-target when capabilities are unknown', () => {
  const result = analyzeFile(H264_FILE, settings({ preferredVideoEncoding: 'hevc' }), undefined, undefined)
  expect(codes(result)).toContain('video-encoding-off-target')
  expect(result.plan.requiresTranscode).toBe(false)
})

it('does not let the file pass merely because this machine cannot fix it', () => {
  const result = analyzeFile(H264_FILE, settings({ preferredVideoEncoding: 'hevc' }), undefined, CPU_ONLY)
  expect(result.verdict).not.toBe('ok')
})

it('turns a stored allowHevc:false into an H.264 target', () => {
  expect(withDefaults({ allowHevc: false }).preferredVideoEncoding).toBe('h264')
})

it('leaves an explicit target alone when allowHevc is also false', () => {
  expect(withDefaults({ allowHevc: false, preferredVideoEncoding: 'hevc' }).preferredVideoEncoding).toBe('hevc')
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/video-target-encoding.test.ts`
Expected: FAIL — the setting and the module do not exist.

- [ ] **Step 3: Add the setting, the migration, the module; register it; demote `video-codec`'s limited tier**

Register `videoTargetEncoding` in `registry.ts` immediately after `videoCodec`, so the plan reads codec-then-target.

- [ ] **Step 4: Run tests**

Run: `npm run typecheck && npx vitest run`
Expected: PASS. Expect `tests/analyze.test.ts` and any settings-shape test to need updating for the new field; update them rather than loosening assertions.

- [ ] **Step 5: Commit**

```bash
git commit -am "Add a preferred final encoding, and only act on it with a GPU"
```

---

## Task 6: Unplayable overrides the repair mode

**Files:**
- Modify: `src/shared/plex/modules/framework.ts` (`ScanSignals`)
- Modify: `src/shared/plex/modules/engine.ts` (~line 235), every check that signals `needsTranscode`
- Test: `tests/transcode-reason.test.ts` (create)

**Interfaces:**
- Produces: `ScanSignals.transcodeReason?: 'unplayable' | 'preference'`
- Produces: `AnalysisResult['plan'].transcodeReason?: 'unplayable' | 'preference'` — `'unplayable'` wins when both are signalled.

Every existing check that signals `needsTranscode` — `video-codec` (the `none` tier), `video-chroma`, `video-interlaced`, `video-profile`, `video-h264-level`, `video-dolby-vision` — adds `transcodeReason: 'unplayable'`. `video-target-encoding` is the only `'preference'`.

- [ ] **Step 1: Write the failing tests** in `tests/transcode-reason.test.ts`

```ts
it('calls an MPEG-2 file unplayable', () => { expect(plan(MPEG2).transcodeReason).toBe('unplayable') })
it('calls an off-target H.264 file a preference', () => { /* with NVENC */ expect(plan(H264_TO_HEVC).transcodeReason).toBe('preference') })

it('calls a file that is both, unplayable', () => {
  // interlaced MPEG-2, HEVC target, CPU-only machine
  const result = analyzeFile(INTERLACED_MPEG2, settings({ preferredVideoEncoding: 'hevc' }), undefined, CPU_ONLY)
  expect(result.plan.transcodeReason).toBe('unplayable')
  expect(result.plan.requiresTranscode).toBe(true)
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/transcode-reason.test.ts`
Expected: FAIL — `transcodeReason` is not on the plan.

- [ ] **Step 3: Add the signal, aggregate it in `engine.ts`, set it in each check**

- [ ] **Step 4: Run tests**

Run: `npm run typecheck && npx vitest run`

- [ ] **Step 5: Commit**

```bash
git commit -am "Record whether a re-encode is needed or merely preferred"
```

---

## Task 7: A repair never does nothing

**Files:**
- Modify: `src/shared/plex/runner.ts` (~line 981, the `requiresTranscode && mode !== 'force-transcode'` block)
- Modify: `src/shared/types.ts` (`JobOutcome`)
- Test: `tests/runner-partial-repair.test.ts` (create)

**Interfaces:**
- Produces: `JobOutcome` gains `'partly-repaired'` — some of the work was done and some was not.

**Behaviour:** when `plan.requiresTranscode` and the mode will not run it:

- If `transcodeReason === 'unplayable'`, the mode does **not** block it and the re-encode runs — in the Library as well as in Arrivals, because an unplayable file is a defect and not a preference (spec §8 Part 1d). `mode === 'report'` is the one exception and is untouched: it still analyses and never writes.
- Otherwise, build the plan without the video re-encode. If anything is left to do, run it, write the file, finish `state: 'done'`, `outcome: 'partly-repaired'`, with a message naming what remains.
- If nothing is left to do, keep today's behaviour exactly: `state: 'skipped'`, `outcome: 'needs-transcode'`. Rewriting a 40 GB film to change nothing is not an improvement.

In no case does the written file become `passed`: the remaining finding is still a finding and the next scan says the same thing.

- [ ] **Step 1: Write the failing tests** in `tests/runner-partial-repair.test.ts`, following the real-`RepairRunner` pattern in `tests/runner-task-jobs.test.ts`

```ts
it('does the lossless work on a file it may not re-encode', async () => {
  const job = await run(OFF_TARGET_BUT_ALSO_WRONG_CONTAINER, 'safe-remux')
  expect(job.state).toBe('done')
  expect(job.outcome).toBe('partly-repaired')
  expect(job.message).toContain('still needs')
})

it('skips rather than rewrite a file with nothing else to do', async () => {
  const job = await run(ONLY_NEEDS_A_REENCODE, 'safe-remux')
  expect(job.state).toBe('skipped')
  expect(job.outcome).toBe('needs-transcode')
})

it('does not let a partly repaired file read as approved', () => {
  // Runner tests run with `ffmpegPath: '/bin/false'` and never produce a real
  // file, so the written result is modelled rather than probed: take the
  // source MediaFile, apply what the partial repair was allowed to change,
  // and analyse that.
  const after = analyzeFile(AS_WRITTEN, SETTINGS, undefined, CPU_ONLY)
  expect(after.verdict).not.toBe('ok')
  expect(codes(after)).toContain('video-encoding-off-target')
})

it('re-encodes an unplayable file even in a lossless-only mode', async () => {
  const job = await run(MPEG2, 'safe-remux')
  expect(job.state).toBe('done')
  expect(job.strategy).toBe('transcode-video')
})

it('still writes nothing at all in report mode', async () => {
  const job = await run(MPEG2, 'report')
  expect(job.outcome).toBe('report-only')
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/runner-partial-repair.test.ts`
Expected: FAIL — every one of these is `skipped` today.

- [ ] **Step 3: Replace the skip block**

- [ ] **Step 4: Run tests**

Run: `npm run typecheck && npx vitest run`
Expected: PASS. `tests/runner-*.test.ts` and `tests/intake-run.test.ts` assert on the old skip message in places; update them to the new behaviour rather than restoring it.

- [ ] **Step 5: Commit**

```bash
git commit -am "Do every fix a repair is allowed to do, and say what is left"
```

---

## Task 8: Arrivals stops holding what it can finish

**Files:**
- Modify: `src/shared/intake/run.ts` (`convert` ~line 625, `whileConverting` ~line 645)
- Test: `tests/intake-partial.test.ts` (create)

**Interfaces:**
- Consumes: `JobOutcome.'partly-repaired'` (Task 7), `plan.transcodeReason` (Task 6).

`whileConverting` treats `outcome: 'partly-repaired'` as a conversion that happened — the item moves to `checking`, and compliance then holds it on the genuine remainder with the real reason, instead of on *"The conversion was skipped."* The `intakeMode === 'safe-remux'` hint in the skip branch is reworded: it is now only reached when a file needs a **preference** re-encode, so it should say so.

- [ ] **Step 1: Write the failing tests** in `tests/intake-partial.test.ts`

```ts
it('files an arrival whose only problem was an unplayable codec', async () => {
  const item = await runToSettled(MPEG2_ARRIVAL, { intakeMode: 'safe-remux' })
  expect(item.stage).toBe('done')
})

it('holds an off-target arrival on the target, not on "skipped"', async () => {
  const item = await runToSettled(OFF_TARGET_ARRIVAL, { intakeMode: 'safe-remux', preferredVideoEncoding: 'hevc' })
  expect(item.stage).toBe('held')
  expect(item.heldFor.join(' ')).toContain('encoding')
  expect(item.heldFor.join(' ')).not.toContain('was skipped')
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/intake-partial.test.ts`

- [ ] **Step 3: Handle `partly-repaired` in `whileConverting`; reword the skip hint**

- [ ] **Step 4: Run the whole suite, typecheck, renderer build and cargo check**

```bash
npm run typecheck && npx vitest run && npm run renderer:build && (cd src-tauri && cargo check)
```

- [ ] **Step 5: Commit**

```bash
git commit -am "Let an arrival finish when the only block was one this app can lift"
```

---

## Task 9: Settings surface for the new preference

**Files:**
- Modify: `src/renderer/src/components/SettingsPanel.tsx` (Compatibility section, ~line 1231)
- Test: `tests/settings-preferred-encoding.test.ts` (create, source assertion)

The control is a three-way picker labelled **Preferred final encoding** with options *Leave as it is* (default), *H.264*, *HEVC*, under Compatibility — where `allowHevc` already lives. Its hint says that a mismatch is always reported but only re-encoded on a machine with a hardware encoder. (Settings is restructured in release 4; this release only adds the control where it belongs today.)

- [ ] **Step 1: Write the failing source assertion**

```ts
it('offers the preferred final encoding under Compatibility', async () => {
  const source = await readFile(new URL('../src/renderer/src/components/SettingsPanel.tsx', import.meta.url), 'utf8')
  expect(source).toContain('preferredVideoEncoding')
  expect(source).toContain('Preferred final encoding')
})

it('says a mismatch is reported even when it will not be fixed', async () => {
  const source = await readFile(/* … */)
  expect(source).toMatch(/reported.*hardware encoder|hardware encoder.*reported/s)
})
```

- [ ] **Step 2: Run to verify it fails** — `npx vitest run tests/settings-preferred-encoding.test.ts`

- [ ] **Step 3: Add the picker and its hint**

- [ ] **Step 4: Run typecheck, tests and the renderer build**

- [ ] **Step 5: Commit**

```bash
git commit -am "Add the preferred final encoding picker to Settings"
```

---

## Release

- [ ] **Bump** `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` (+ lockfiles) to the next 0.7.x patch.
- [ ] **Add release notes** covering: both services asked, real refusals reported, more history read, preferred final encoding with the GPU condition, and repairs that no longer do nothing. Keep `tests/release-notes.test.ts` green.
- [ ] **Tag, build, publish**, then delete every older GitHub release so exactly one remains.
