/**
 * Carrying what lands in a watch folder all the way into the library.
 *
 * One round does the whole of it: read the download queues, list the watch
 * folders, and move every file it is holding one step further along. It is
 * written as a round rather than as a per-file pipeline because that is what
 * makes it restartable — nothing is half-done between rounds, every item's
 * stage is a fact about the disk, and a round that throws loses a round and
 * not a file.
 *
 * The one rule the rest of it serves: **the source file is never touched.**
 * It is read, and that is all. The download client still owns it, the torrent
 * still seeds, and what this writes is always a new file somewhere else. A
 * file that has been dealt with is remembered by path and size so that leaving
 * it in place does not mean doing it again every thirty seconds.
 *
 * Nothing is placed into the library until the converted file has been read
 * back and the rules have been asked about it. One that does not pass goes to
 * the hold folder with the reasons attached, which is the difference between
 * an intake and a funnel.
 */

import type { RepairHost } from '../host.js'
import type { AnalysisResult, AppSettings, Job, MetadataEdit, RepairMode } from '../types.js'
import { explainProblem, nameFor } from '../plex/naming.js'
import type { HttpReply, HttpRequest, MetadataMatch } from '../metadata/providers/types.js'
import { isProblem } from '../metadata/providers/types.js'
import { newId } from '../ids.js'
import { analyzeFile } from '../plex/analyze.js'
import { probeFile } from '../plex/probe.js'
import { resolveOutput } from '../plex/output.js'
import { tagsFor, isEpisodeMatch } from '../metadata/tags.js'
import { metadataSession, type MetadataNet } from '../metadata/service.js'
import { guessEpisode, guessTitle } from '../tmdb.js'
import { bareNumber } from '../plex/metadata.js'
import { claimFor, queueRequest, readQueue, type DownloadClaim, type DownloadService } from './downloads.js'
import { INTAKE_HOLD_FOLDER, INTAKE_WORKING_FOLDER, readiness, sight, type Sighting } from './watch.js'
import { placementFor, type Placement } from './place.js'
import { complianceOf } from './compliance.js'
import { isSettled, moveTo, noted, type IntakeItem } from './types.js'

export interface IntakeDeps {
  settings: AppSettings
  host: RepairHost
  ffprobePath: string
  /** The network, for the download queues and for a lookup. */
  fetch: (request: HttpRequest) => Promise<HttpReply>
  /**
   * Queue the conversion on the shared repair runner.
   *
   * Handed in rather than reached for: the runner belongs to the window and
   * knows about encoder capabilities and concurrency, none of which is this
   * module's business.
   */
  convert: (result: AnalysisResult, settings: AppSettings, mode: RepairMode) => Job | undefined
  /** Called after anything changes, with the whole list. */
  onItems: (items: readonly IntakeItem[]) => void
  /** A source file that has been dealt with and must not be taken again. */
  onHandled: (path: string, sizeBytes: number) => void
  now?: () => number
}

/** What the conversion is told to produce, whatever the library settings say. */
function conversionSettings(settings: AppSettings, into: string): AppSettings {
  return {
    ...settings,
    // Into the staging folder, flat: `scanRoot` is left unset on purpose, so
    // nothing of the download's own folder structure is mirrored.
    outputPlacement: 'output-dir',
    outputDirectory: into,
    // An arrival becomes an m4v. That is the whole first step of this feature
    // and is not subject to the library's own container preference.
    targetContainer: 'mp4',
    mp4Extension: 'm4v',
    remuxMkvToMp4: true,
    // The source is left exactly where it is, so there is nothing to back up.
    keepBackups: false,
    // Named by the intake's own patterns, which ship filled in.
    movieTemplate: settings.intakeMovieTemplate,
    episodeTemplate: settings.intakeEpisodeTemplate
  }
}

export class IntakeRun {
  private readonly byPath = new Map<string, IntakeItem>()
  private readonly sightings = new Map<string, Sighting>()
  /** Source files already dealt with: path to the size it had. */
  private readonly handled = new Map<string, number>()
  private readonly jobs = new Map<string, Job>()
  /** One round, or one job's follow-up, at a time. */
  private working = false
  private again = false

  constructor(private deps: IntakeDeps) {}

  settingsChanged(settings: AppSettings): void {
    this.deps = { ...this.deps, settings }
  }

  /** Seed what a previous session dealt with, so nothing is redone. */
  remember(entries: readonly { path: string; sizeBytes: number }[]): void {
    for (const entry of entries) this.handled.set(entry.path, entry.sizeBytes)
  }

  items(): IntakeItem[] {
    return [...this.byPath.values()]
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private put(item: IntakeItem): void {
    this.byPath.set(item.sourcePath, item)
  }

  private publish(): void {
    this.deps.onItems(this.items())
  }

  /* ---------------------------------------------------------------- *
   * The round
   * ---------------------------------------------------------------- */

  /**
   * Read the queues, find what is new, and move everything one step.
   *
   * Guarded rather than queued: a round that arrives while one is running sets
   * a flag and the running one goes round once more. Two rounds at once would
   * each see the other's half-written state and could convert one file twice.
   */
  async round(): Promise<void> {
    if (this.working) {
      this.again = true
      return
    }
    this.working = true
    try {
      do {
        this.again = false
        await this.oneRound()
      } while (this.again)
    } finally {
      this.working = false
    }
  }

  private async oneRound(): Promise<void> {
    const { settings } = this.deps
    if (!settings.intakeEnabled) return

    const claims = await this.readQueues()
    await this.discover()
    await this.advance(claims)
    this.publish()
  }

  /** Both download queues, or an empty list when neither is set up. */
  private async readQueues(): Promise<DownloadClaim[]> {
    const services: DownloadService[] = []
    if (settingsHave(this.deps.settings, 'radarr')) services.push('radarr')
    if (settingsHave(this.deps.settings, 'sonarr')) services.push('sonarr')

    const claims: DownloadClaim[] = []
    for (const service of services) {
      const credential =
        service === 'radarr'
          ? { url: this.deps.settings.radarrUrl, apiKey: this.deps.settings.radarrApiKey }
          : { url: this.deps.settings.sonarrUrl, apiKey: this.deps.settings.sonarrApiKey }
      const request = queueRequest(service, credential)
      if (isProblem(request)) continue
      try {
        const answer = readQueue(await this.deps.fetch(request), service)
        if (!isProblem(answer)) claims.push(...answer)
      } catch {
        /*
         * A service that is down is not a reason to stop watching. Everything
         * it would have claimed falls to the quiet period instead, which is
         * the same answer somebody who runs neither already gets.
         */
      }
    }
    return claims
  }

  /** Every media file under the watch folders that is not already an item. */
  private async discover(): Promise<void> {
    const { settings, host } = this.deps
    const roots = settings.intakeWatchFolders.map((root) => root.trim()).filter((root) => root !== '')
    if (roots.length === 0) return

    for (const root of roots) {
      let found: string[] = []
      try {
        found = await host.findMedia([root], settings.mediaExtensions, true)
      } catch {
        // An unmounted share is a normal thing to find; the next round tries
        // again rather than this one reporting a folder-wide failure.
        continue
      }

      for (const path of found) {
        if (this.byPath.has(path)) continue
        const known = this.handled.get(path)
        const name = host.paths.basename(path)
        if (known !== undefined) {
          // Dealt with before. A file replaced at the same path — a proper
          // upgrade over a scene release — has a different size, and is taken.
          const stat = await host.stat(path).catch(() => undefined)
          if (!stat || stat.sizeBytes === known) continue
        }
        this.put({
          id: newId(),
          sourcePath: path,
          fileName: name,
          watchRoot: root,
          seenAt: this.now(),
          stage: 'waiting',
          since: this.now(),
          note: 'Just seen.',
          log: [{ at: this.now(), level: 'info', text: `Found in ${root}` }]
        })
      }
    }
  }

  private async advance(claims: readonly DownloadClaim[]): Promise<void> {
    for (const item of this.items()) {
      if (isSettled(item.stage)) continue
      try {
        await this.step(item, claims)
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error)
        this.put(noted(moveTo(this.byPath.get(item.sourcePath) ?? item, 'failed', why), 'error', why))
      }
    }
  }

  private async step(item: IntakeItem, claims: readonly DownloadClaim[]): Promise<void> {
    switch (item.stage) {
      case 'waiting':
        return this.whileWaiting(item, claims)
      case 'identifying':
        return this.identify(item)
      case 'converting':
        return this.whileConverting(item)
      case 'checking':
        return this.check(item)
      case 'placing':
        return this.place(item)
      default:
        return undefined
    }
  }

  /* ---------------------------------------------------------------- *
   * Waiting
   * ---------------------------------------------------------------- */

  private async whileWaiting(item: IntakeItem, claims: readonly DownloadClaim[]): Promise<void> {
    const { host, settings } = this.deps
    const stat = await host.stat(item.sourcePath).catch(() => undefined)
    if (!stat) {
      // Gone from under us: the client moved or removed it, which is its
      // right. Dropped rather than failed — nothing went wrong.
      this.byPath.delete(item.sourcePath)
      return
    }

    const at = this.now()
    const seen = sight(this.sightings.get(item.sourcePath), stat, at)
    this.sightings.set(item.sourcePath, seen)

    const verdict = readiness({ path: item.sourcePath, fileName: item.fileName }, claimFor(claims, item.sourcePath), seen, at, {
      extensions: settings.mediaExtensions,
      quietMs: Math.max(0, settings.intakeQuietSeconds) * 1000,
      anyServiceAsked: settingsHave(settings, 'radarr') || settingsHave(settings, 'sonarr'),
      takeUnclaimed: settings.intakeTakeUnclaimed
    })

    switch (verdict.kind) {
      case 'ignore':
        this.byPath.delete(item.sourcePath)
        return
      case 'wait':
        this.put({ ...item, note: verdict.why })
        return
      case 'give-up':
        this.put(moveTo(item, 'failed', verdict.why))
        return
      case 'take':
        this.put(moveTo({ ...item, match: verdict.claim?.match }, 'identifying', verdict.why))
        return
    }
  }

  /* ---------------------------------------------------------------- *
   * Identifying
   * ---------------------------------------------------------------- */

  private async identify(item: IntakeItem): Promise<void> {
    const { settings } = this.deps

    // A download queue that already said what this is has said it with the
    // authority of the thing that fetched it. Nothing is asked twice.
    let match = item.match
    if (!match) {
      const found = await this.lookUp(item)
      if (!found) {
        this.put(
          this.hold(item, [
            'Nothing could say what this file is. Radarr and Sonarr have no download at this path, and ' +
              'no lookup matched the name it arrived under.'
          ])
        )
        return
      }
      match = found
    }

    const tags = tagsFor(match)
    const placement = this.placementFor(match, tags, item)
    if (placement.kind === 'problem') {
      this.put(this.hold({ ...item, match }, [placement.why]))
      return
    }

    const next = moveTo(
      { ...item, match, destination: this.deps.host.paths.join(placement.directory, placement.stem) },
      'converting',
      `Identified as ${describeMatch(match)}.`
    )
    this.put(next)
    await this.convert(next, { tags }, isEpisodeMatch(match), placement, settings)
  }

  private async lookUp(item: IntakeItem): Promise<MetadataMatch | undefined> {
    const net: MetadataNet = { fetch: (request) => this.deps.fetch(request) }
    const session = metadataSession(net, this.deps.settings)

    const episode = guessEpisode(item.fileName)
    const guessed = guessTitle(item.fileName)
    const answer = await session.lookUp({
      kind: episode ? 'tv' : 'movie',
      filePath: item.sourcePath,
      title: episode ? episode.show : guessed.title,
      year: (episode?.year ?? guessed.year) || undefined,
      season: episode?.season,
      episode: episode?.episode
    })
    if (isProblem(answer) || answer.matches.length === 0) return undefined

    /*
     * A path match is the service saying "this file is that film". Without
     * one, the first result is a database's best guess at a name read out of a
     * release string — good enough to offer a person, and not good enough to
     * rename a file by unasked. So only a path match is accepted here, and
     * anything else is held for somebody to look at.
     */
    const exact = answer.matches.find((one) => one.pathMatch)
    if (!exact) return undefined

    const full = await session.fillIn({ ...exact, filePath: item.sourcePath })
    return isProblem(full) ? exact : full
  }

  private placementFor(match: MetadataMatch, tags: Record<string, string>, item: IntakeItem): Placement {
    const { host, settings } = this.deps
    return placementFor({
      tags,
      sourceStem: host.paths.basename(item.fileName, host.paths.extname(item.fileName)),
      roots: { movies: settings.intakeMoviesRoot, series: settings.intakeSeriesRoot },
      templates: { movie: settings.intakeMovieTemplate, episode: settings.intakeEpisodeTemplate },
      isEpisode: isEpisodeMatch(match),
      seriesYear: match.year,
      join: host.paths.join,
      isAbsolute: host.paths.isAbsolute
    })
  }

  /* ---------------------------------------------------------------- *
   * Converting
   * ---------------------------------------------------------------- */

  private async convert(
    item: IntakeItem,
    edits: MetadataEdit,
    isEpisode: boolean,
    placement: Extract<Placement, { kind: 'ok' }> | undefined,
    settings: AppSettings,
    /**
     * Where the conversion writes, when that is not the staging folder.
     *
     * A conversion somebody asked for writes straight into the hold folder:
     * it is never going into the library of its own accord, so staging it
     * next to the library and moving it afterwards would be a second trip
     * across the disk for a film, to end up where it could have been written.
     */
    into?: string
  ): Promise<void> {
    const { host } = this.deps
    const root = isEpisode ? settings.intakeSeriesRoot : settings.intakeMoviesRoot
    // Staged on the destination's own volume, so putting it in place at the
    // end is a rename rather than a second copy of the film.
    const staging = into ?? host.paths.join(root, INTAKE_WORKING_FOLDER)
    await host.mkdirp(staging)

    const tags = edits.tags ?? {}
    const probed = await probeFile(item.sourcePath, { ffprobePath: this.deps.ffprobePath, host })
    const convertWith = conversionSettings(settings, staging)
    const result = analyzeFile(probed, convertWith, edits)

    /*
     * A file that arrives already right needs no conversion, only a name and a
     * home. It cannot be renamed into place — the source is not ours to move —
     * so it is copied, which is the one copy this feature ever makes on
     * purpose.
     */
    if (result.plan.strategy === 'none') {
      /*
       * Nothing to convert — but a conversion asked for by hand still has to
       * produce a file, because what was asked for is a copy in the hold
       * folder and the source is not ours to move. So it is copied, under the
       * name the templates give it.
       */
      if (item.byHand) {
        const target = await uniqueTarget(
          resolveOutput(item.sourcePath, result.plan.targetContainer, convertWith, host, undefined, {
            ...tags
          }).path,
          host
        )
        await host.copyFile(item.sourcePath, target)
        this.put(
          moveTo(
            { ...item, writtenTo: target, converted: probed, findings: result.findings },
            'checking',
            'Already in the right shape — copied into the hold folder.'
          )
        )
        return
      }

      const target = resolveOutput(
        item.sourcePath,
        result.plan.targetContainer,
        { ...convertWith, outputDirectory: placement?.directory ?? staging },
        host,
        undefined,
        { ...tags }
      )
      this.put(
        moveTo(
          { ...item, writtenTo: item.sourcePath, converted: probed, findings: result.findings },
          'checking',
          'Already in the right shape — nothing to convert.'
        )
      )
      // Recorded so `check` knows there is no staged file and that placing
      // means copying the source rather than moving a conversion.
      this.pendingCopies.set(item.sourcePath, target.path)
      return
    }

    /*
     * A conversion asked for by hand is asked to make the file pass, so it is
     * allowed to re-encode what a remux cannot fix. The automatic pass still
     * obeys the mode set under Watch folders, where a surprise eight-hour
     * encode at four in the morning is nobody's idea of unattended.
     */
    const mode: RepairMode = item.byHand ? 'force-transcode' : settings.intakeMode
    const job = this.deps.convert(result, convertWith, mode)
    if (!job) {
      this.put(moveTo(item, 'failed', 'The conversion could not be queued.'))
      return
    }
    this.put({ ...item, jobId: job.id, note: `Queued: ${describePlanShort(result)}` })
  }

  /** Items that need a copy rather than a move, by source path. */
  private readonly pendingCopies = new Map<string, string>()

  private async whileConverting(item: IntakeItem): Promise<void> {
    if (!item.jobId) return
    const job = this.jobs.get(item.jobId)
    if (!job) return
    if (job.state === 'queued' || job.state === 'running') {
      this.put({ ...item, note: job.message ?? 'Converting…' })
      return
    }
    if (job.state === 'done') {
      this.put(moveTo({ ...item, writtenTo: job.outputPath }, 'checking', 'Converted; reading it back.'))
      return
    }
    if (job.state === 'skipped') {
      this.put(
        this.hold(item, [
          `The conversion was skipped: ${job.message ?? 'no reason given'}`,
          this.deps.settings.intakeMode === 'safe-remux'
            ? 'Watch folders are set to lossless conversions only. Change that under Watch folders if you want arrivals re-encoded.'
            : 'Open the queue for what the job said.'
        ])
      )
      return
    }
    this.put(moveTo(item, 'failed', job.message ?? 'The conversion failed.'))
  }

  /** Record a job the runner reported, and push its item along. */
  noteJob(job: Job): void {
    this.jobs.set(job.id, job)
    const waiting = this.items().find((item) => item.jobId === job.id && item.stage === 'converting')
    if (!waiting) return
    void this.round()
  }

  /* ---------------------------------------------------------------- *
   * Checking, and then placing or holding
   * ---------------------------------------------------------------- */

  private async check(item: IntakeItem): Promise<void> {
    const { host, settings } = this.deps
    const written = item.writtenTo
    if (!written) {
      this.put(moveTo(item, 'failed', 'The converted file was not recorded.'))
      return
    }

    const probed = await probeFile(written, { ffprobePath: this.deps.ffprobePath, host })
    const result = analyzeFile(probed, settings)
    const verdict = complianceOf(result)

    const seen = { ...item, converted: probed, findings: result.findings }
    if (!verdict.ok) {
      this.put(this.hold(seen, verdict.reasons))
      return
    }
    /*
     * A conversion somebody asked for is not filed away on their behalf. They
     * asked for a file in the hold folder; what happens to it next is theirs
     * to decide, and "Place it anyway" is already the button for it.
     */
    if (item.byHand) {
      this.put(
        this.hold(seen, [
          'Converted on request, and it passes the rules. It is in the hold folder, ready to be placed.'
        ])
      )
      return
    }
    this.put(moveTo(seen, 'placing', 'It passes; putting it in the library.'))
  }

  private async place(item: IntakeItem): Promise<void> {
    const { host } = this.deps
    const written = item.writtenTo
    const destination = this.destinationFor(item)
    if (!written || !destination) {
      this.put(moveTo(item, 'failed', 'Nowhere to put it.'))
      return
    }

    await host.mkdirp(host.paths.dirname(destination))
    const target = await uniqueTarget(destination, host)
    const copying = this.pendingCopies.get(item.sourcePath) !== undefined

    if (copying) {
      // The source stays where it is, so this is a real copy.
      await host.copyFile(written, target)
    } else {
      await moveAcross(written, target, host)
    }

    this.pendingCopies.delete(item.sourcePath)
    const stat = await host.stat(item.sourcePath).catch(() => undefined)
    this.deps.onHandled(item.sourcePath, stat?.sizeBytes ?? 0)
    this.handled.set(item.sourcePath, stat?.sizeBytes ?? 0)

    this.put(
      moveTo(
        { ...item, writtenTo: target, destination: target },
        'done',
        `Placed as ${host.paths.basename(target)}.`
      )
    )
  }

  private destinationFor(item: IntakeItem): string | undefined {
    const copy = this.pendingCopies.get(item.sourcePath)
    if (copy) return copy
    const written = item.writtenTo
    const planned = item.destination
    if (!written || !planned) return undefined
    // The conversion named the file; this only decides which folder it goes
    // in, so the extension the job actually produced is the one kept.
    return this.deps.host.paths.join(
      this.deps.host.paths.dirname(planned),
      this.deps.host.paths.basename(written)
    )
  }

  /* ---------------------------------------------------------------- *
   * Hold
   * ---------------------------------------------------------------- */

  private holdRoot(item: IntakeItem): string {
    const { settings, host } = this.deps
    const set = settings.intakeHoldFolder.trim()
    if (set !== '') return set
    // What somebody set by hand comes first, as it does everywhere else: an
    // episode identified by hand has no match to read, and parking it under
    // the films root would put it where nobody would look for it.
    const episode = item.edit?.tags
      ? looksLikeEpisodeTags(item.edit.tags)
      : item.match
        ? isEpisodeMatch(item.match)
        : false
    const root = episode ? settings.intakeSeriesRoot : settings.intakeMoviesRoot
    // Beside the library it would have joined, so parking it is a rename.
    return root.trim() === '' ? host.paths.join(item.watchRoot, INTAKE_HOLD_FOLDER) : host.paths.join(root, INTAKE_HOLD_FOLDER)
  }

  /**
   * Park a file, with the reasons.
   *
   * A converted file is moved into the hold folder; a file held before
   * anything was converted has nothing to move, and only the reasons are
   * recorded — the source stays in the watch folder, untouched, as it would
   * have anyway.
   */
  private hold(item: IntakeItem, reasons: string[]): IntakeItem {
    const held = { ...item, heldFor: reasons }
    const written = item.writtenTo
    if (!written || written === item.sourcePath) {
      return moveTo(held, 'held', reasons[0] ?? 'Held.')
    }

    const { host } = this.deps
    const folder = this.holdRoot(item)
    // A conversion asked for by hand wrote itself into the hold folder to
    // begin with. Moving it would be a rename onto its own path at best, and
    // across a volume it would be a copy of the whole film to no end.
    if (host.paths.dirname(written) === folder) {
      return moveTo(held, 'held', reasons[0] ?? 'Held.')
    }
    void (async () => {
      try {
        await host.mkdirp(folder)
        const target = await uniqueTarget(host.paths.join(folder, host.paths.basename(written)), host)
        await moveAcross(written, target, host)
        this.put({ ...(this.byPath.get(item.sourcePath) ?? held), writtenTo: target })
        this.publish()
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error)
        this.put(noted(this.byPath.get(item.sourcePath) ?? held, 'warn', `Could not move it into the hold folder: ${why}`))
        this.publish()
      }
    })()

    return moveTo(held, 'held', reasons[0] ?? 'Held.')
  }

  /* ---------------------------------------------------------------- *
   * What the list's buttons do
   * ---------------------------------------------------------------- */

  /**
   * Record what somebody said this file is.
   *
   * Nothing is written. The source belongs to whatever put it there, and this
   * app does not edit it — so an identification made by hand lives on the item
   * until a conversion is asked for and uses it. It outranks anything a
   * provider said, because somebody looked.
   */
  async identifyBy(id: string, edit: MetadataEdit): Promise<void> {
    const item = this.items().find((one) => one.id === id)
    if (!item) return
    const named = describeTags(edit.tags ?? {})
    this.put(
      noted(
        { ...item, edit },
        'info',
        named ? `Identified by hand as ${named}.` : 'Metadata set by hand.'
      )
    )
    this.publish()
  }

  /**
   * Ask Radarr and Sonarr about this file, now, because somebody asked.
   *
   * The automatic pass asks once and moves on. A file usually arrives before
   * the service that fetched it has finished importing, so the answer a
   * minute later is often different from the answer at the time — and asking
   * again is both the cheapest thing to try and the one nobody could do.
   *
   * What a queue says about a path is taken as fact: the service fetched that
   * file and knows what it asked for. A search that only matches on the name
   * is not, however good it looks — that is a database's guess at a release
   * string, and acting on it is how a library ends up with the wrong film
   * under the right name. Those are reported for somebody to confirm.
   */
  async askServices(id: string): Promise<void> {
    const item = this.items().find((one) => one.id === id)
    if (!item) return
    const { settings } = this.deps
    const radarr = settingsHave(settings, 'radarr')
    const sonarr = settingsHave(settings, 'sonarr')
    if (!radarr && !sonarr) {
      this.put(
        noted(
          item,
          'warn',
          'Neither Radarr nor Sonarr is set up. Add one under Settings → Watch folders, and they will be asked first from then on.'
        )
      )
      this.publish()
      return
    }

    // The queue first. A service that downloaded this file to this path is
    // not guessing, and nothing a search says can outrank it.
    let claims: DownloadClaim[] = []
    try {
      claims = await this.readQueues()
    } catch {
      /* A service that is down is reported by what follows, not by throwing. */
    }
    const claim = claimFor(claims, item.sourcePath)
    if (claim?.match) {
      const who = claim.service === 'sonarr' ? 'Sonarr' : 'Radarr'
      this.put(
        noted({ ...item, match: claim.match }, 'info', `${who} says this is ${describeMatch(claim.match)}.`)
      )
      this.publish()
      return
    }

    const net: MetadataNet = { fetch: (request) => this.deps.fetch(request) }
    const session = metadataSession(net, settings)
    const episode = guessEpisode(item.fileName)
    const guessed = guessTitle(item.fileName)
    const answer = await session.lookUp({
      kind: episode ? 'tv' : 'movie',
      filePath: item.sourcePath,
      title: episode ? episode.show : guessed.title,
      year: (episode?.year ?? guessed.year) || undefined,
      season: episode?.season,
      episode: episode?.episode
    })

    /*
     * A lookup comes back short in three ways that read the same from here:
     * nothing is switched on to look things up, a service refused, or every
     * service searched and had never heard of it. The session's own words say
     * which — "Radarr has no film at that path. themoviedb.org found nothing"
     * — and that is worth repeating rather than flattening, because the first
     * is a setting under Metadata and the last is a file nobody can name.
     */
    if (isProblem(answer)) {
      this.put(
        noted(
          item,
          'warn',
          `Nothing claims this file, and no search found it: ${answer.problem} ` +
            'Open Identify to say what it is.'
        )
      )
      this.publish()
      return
    }

    const exact = answer.matches.find((one) => one.pathMatch)
    if (exact) {
      const full = await session.fillIn({ ...exact, filePath: item.sourcePath })
      const match = isProblem(full) ? exact : full
      this.put(noted({ ...item, match }, 'info', `${exact.provider} says this is ${describeMatch(match)}.`))
      this.publish()
      return
    }

    const names = answer.matches.slice(0, 3).map(describeMatch).join(', ')
    this.put(
      noted(
        item,
        'warn',
        `Nothing claims this file. The closest by name ${answer.matches.length === 1 ? 'is' : 'are'} ${names} — ` +
          'open Identify to confirm which, if any, it is.'
      )
    )
    this.publish()
  }

  /**
   * Convert this arrival into the hold folder, on request.
   *
   * The automatic pass identifies, converts, checks and files. This is the
   * same machinery with the last step taken off: it produces an m4v named and
   * tagged the way the rules want, parks it in the hold folder, and stops. It
   * is for the files the automatic pass could not identify — which is most of
   * the ones sitting held — where somebody has now said what they are.
   */
  async process(id: string): Promise<void> {
    const item = this.items().find((one) => one.id === id)
    if (!item) return
    if (item.stage === 'converting' || item.stage === 'checking' || item.stage === 'placing') return

    const { host, settings } = this.deps
    const tags = item.edit?.tags ?? (item.match ? tagsFor(item.match) : undefined)
    if (!tags) {
      this.put(
        noted(item, 'warn', 'Nothing says what this file is yet. Open Identify and set a title first.')
      )
      this.publish()
      return
    }

    const isEpisode = looksLikeEpisodeTags(tags)
    const template = isEpisode ? settings.intakeEpisodeTemplate : settings.intakeMovieTemplate
    const sourceStem = host.paths.basename(item.fileName, host.paths.extname(item.fileName))
    const named = nameFor(template, tags, sourceStem)
    if (named.problem) {
      this.put(
        noted(
          item,
          'warn',
          `It cannot be named yet: ${explainProblem(named.problem)} Open Identify and fill in what is missing.`
        )
      )
      this.publish()
      return
    }

    const folder = this.holdRoot(item)
    const started = moveTo(
      {
        ...item,
        byHand: true,
        heldFor: undefined,
        jobId: undefined,
        writtenTo: undefined,
        converted: undefined,
        findings: undefined,
        destination: host.paths.join(folder, named.stem)
      },
      'converting',
      `Converting ${named.stem} into the hold folder.`
    )
    this.put(started)
    this.publish()

    try {
      await this.convert(started, item.edit ?? { tags }, isEpisode, undefined, settings, folder)
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      this.put(moveTo(this.byPath.get(item.sourcePath) ?? started, 'failed', `Could not convert it: ${why}`))
    }
    this.publish()
  }

  /** Put a held file into the library anyway. */
  async release(id: string): Promise<void> {
    const item = this.items().find((one) => one.id === id)
    if (!item || item.stage !== 'held' || !item.writtenTo || item.writtenTo === item.sourcePath) return
    this.put(moveTo({ ...item, heldFor: undefined }, 'placing', 'Released by hand.'))
    await this.round()
  }

  /** Take it from the top: the source is still there, so it can be redone. */
  async retry(id: string): Promise<void> {
    const item = this.items().find((one) => one.id === id)
    if (!item) return
    this.handled.delete(item.sourcePath)
    this.sightings.delete(item.sourcePath)
    this.pendingCopies.delete(item.sourcePath)
    this.put(
      moveTo(
        { ...item, heldFor: undefined, jobId: undefined, writtenTo: undefined, converted: undefined, findings: undefined },
        'waiting',
        'Starting again.'
      )
    )
    await this.round()
  }

  /**
   * Forget it, and remove whatever was written for it.
   *
   * The source is never removed — it is not ours — so this is "stop offering
   * me this file", not "delete it".
   */
  async discard(id: string): Promise<void> {
    const item = this.items().find((one) => one.id === id)
    if (!item) return
    const written = item.writtenTo
    if (written && written !== item.sourcePath && item.stage !== 'done') {
      await this.deps.host.remove(written).catch(() => undefined)
    }
    const stat = await this.deps.host.stat(item.sourcePath).catch(() => undefined)
    this.deps.onHandled(item.sourcePath, stat?.sizeBytes ?? 0)
    this.handled.set(item.sourcePath, stat?.sizeBytes ?? 0)
    this.byPath.delete(item.sourcePath)
    this.publish()
  }

  /** Drop the finished rows from the list, leaving what is still moving. */
  clearSettled(): void {
    for (const item of this.items()) if (isSettled(item.stage)) this.byPath.delete(item.sourcePath)
    this.publish()
  }
}

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

function settingsHave(settings: AppSettings, service: DownloadService): boolean {
  const url = service === 'radarr' ? settings.radarrUrl : settings.sonarrUrl
  const key = service === 'radarr' ? settings.radarrApiKey : settings.sonarrApiKey
  return url.trim() !== '' && key.trim() !== ''
}

function describeMatch(match: MetadataMatch): string {
  if (isEpisodeMatch(match)) {
    const numbers = `S${match.season}E${match.episode}`
    return match.episodeTitle ? `${match.title} ${numbers} — ${match.episodeTitle}` : `${match.title} ${numbers}`
  }
  return match.year ? `${match.title} (${match.year})` : match.title
}

/**
 * Whether a set of tags describes an episode.
 *
 * A match says so itself. Tags set by hand have to be read: a series name and
 * a season number is what an episode is, and it is also exactly what the
 * episode template needs, so a file with one and not the other is a film as
 * far as naming is concerned and will be refused before it is written.
 */
export function looksLikeEpisodeTags(tags: Record<string, string>): boolean {
  return (tags.show ?? '').trim() !== '' && (tags.season_number ?? '').trim() !== ''
}

/** What to call tags set by hand, in a line of the log. */
export function describeTags(tags: Record<string, string>): string {
  const title = (tags.title ?? '').trim()
  if (looksLikeEpisodeTags(tags)) {
    const show = (tags.show ?? '').trim()
    const numbers = `S${bareNumber(tags.season_number ?? '')}E${bareNumber(tags.episode_id ?? tags.episode_sort ?? '')}`
    return title ? `${show} ${numbers} — ${title}` : `${show} ${numbers}`
  }
  const year = (tags.date ?? '').trim().slice(0, 4)
  if (title === '') return ''
  return year ? `${title} (${year})` : title
}

function describePlanShort(result: AnalysisResult): string {
  switch (result.plan.strategy) {
    case 'remux':
      return 'stream copy into an m4v'
    case 'transcode-audio':
      return 'stream copy plus an AAC track'
    case 'transcode-video':
      return 'video re-encode'
    default:
      return 'nothing to do'
  }
}

/** A path nothing is already using, so an arrival never overwrites a film. */
export async function uniqueTarget(path: string, host: RepairHost): Promise<string> {
  if (!(await host.exists(path))) return path
  const extension = host.paths.extname(path)
  const stem = host.paths.basename(path, extension)
  const directory = host.paths.dirname(path)
  for (let n = 2; n < 1000; n++) {
    const candidate = host.paths.join(directory, `${stem} (${n})${extension}`)
    if (!(await host.exists(candidate))) return candidate
  }
  throw new Error(`a thousand files are already called ${stem}`)
}

/**
 * Move a file this app wrote, wherever it has to go.
 *
 * A rename within one filesystem, which is what staging on the destination's
 * own volume is arranged to make possible. A hold folder somebody set
 * somewhere else is a different volume, and there a copy followed by a removal
 * is the only move there is.
 */
export async function moveAcross(from: string, to: string, host: RepairHost): Promise<void> {
  try {
    await host.rename(from, to)
    return
  } catch {
    /* A different filesystem; fall through to the copy. */
  }
  await host.copyFile(from, to)
  await host.remove(from).catch(() => undefined)
}
