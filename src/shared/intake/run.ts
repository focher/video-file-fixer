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
import type {
  AnalysisResult,
  AppSettings,
  EncoderCapabilities,
  Job,
  MetadataEdit,
  RepairMode
} from '../types.js'
import { adviseProblem, explainProblem, isSeasonFolder, nameFor } from '../plex/naming.js'
import type { HttpReply, HttpRequest, MetadataMatch, MetadataQuery } from '../metadata/providers/types.js'
import { isProblem } from '../metadata/providers/types.js'
import { newId } from '../ids.js'
import { analyzeFile } from '../plex/analyze.js'
import { probeFile } from '../plex/probe.js'
import { resolveOutput, workingFolder } from '../plex/output.js'
import { tagsFor, isEpisodeMatch, MEDIA_KIND } from '../metadata/tags.js'
import { metadataSession, type MetadataNet } from '../metadata/service.js'
import { guessEpisode, guessTitle } from '../tmdb.js'
import { bareNumber, hdVideoFor } from '../plex/metadata.js'
import { artworkProviders } from '../plex/artwork-providers.js'
import { artworkFinder, type ArtworkAnswer, type ArtworkRequest } from '../plex/artwork-source.js'
import { readArtwork, writeArtwork } from '../plex/itunes-atoms.js'
import {
  SERVICE_NAME,
  claimFor,
  queueRequest,
  readQueue,
  type DownloadClaim,
  type DownloadService
} from '../metadata/providers/queue.js'
import { judge } from '../plex/bulk-metadata.js'
import { INTAKE_HOLD_FOLDER, INTAKE_WORKING_FOLDER, isMedia, readiness, sight, type Sighting } from './watch.js'
import { placementFor, seriesFolder, type Placement, type SeriesLayout } from './place.js'
import { complianceOf } from './compliance.js'
import {
  canBeDismissedByRule,
  isDismissed,
  isSettled,
  moveTo,
  noted,
  type IntakeItem,
  type IntakeNote
} from './types.js'
import { dismissRuleFor } from './dismiss-rules.js'

/**
 * A file somebody has told this app to stop offering, and when.
 *
 * Remembered outside the window, because the file is still sitting in the
 * watch folder: a dismissal the app forgets on restart is not a dismissal at
 * all, it is a thirty-second reprieve. Remembered by path and nothing else,
 * and let go of the moment the file stops being in a watched folder — at that
 * point there is nothing left to decline, and keeping the record would only
 * mean that a file restored to the same path years later arrived pre-refused.
 */
export interface Dismissal {
  path: string
  fileName: string
  /** The folder it was found under, so a folder no longer watched can be let go. */
  watchRoot: string
  at: number
}

export interface IntakeDeps {
  settings: AppSettings
  host: RepairHost
  ffprobePath: string
  /**
   * What the machine doing the work can encode, as of now.
   *
   * A getter rather than a value: this run is built once and kept, while the
   * host it works on can change, so it is asked afresh each time a file is
   * analysed. Absent, or answering nothing, means unknown.
   */
  capabilities?: () => EncoderCapabilities | undefined
  /** The network, for the download queues and for a lookup. */
  fetch: (request: HttpRequest) => Promise<HttpReply>
  /**
   * Queue the conversion on the shared repair runner.
   *
   * Handed in rather than reached for: the runner belongs to the window and
   * knows about encoder capabilities and concurrency, none of which is this
   * module's business.
   */
  convert: (
    result: AnalysisResult,
    settings: AppSettings,
    mode: RepairMode,
    /**
     * What the plan was built with: the matched tags and the `hd_video` read
     * off the film. A repair that has to plan again (see the runner's partial
     * path) needs them, or the lookup this run just did is thrown away.
     */
    edits?: MetadataEdit
  ) => Job | undefined
  /** Called after anything changes, with the whole list. */
  onItems: (items: readonly IntakeItem[]) => void
  /** A source file that has been dealt with and must not be taken again. */
  onHandled: (path: string, sizeBytes: number) => void
  /**
   * Write down every dismissal there now is.
   *
   * The whole list rather than one change, because the list is a handful of
   * entries and because a round can both add one and let several go.
   */
  onDismissals?: (entries: readonly Dismissal[]) => void
  now?: () => number
}

/** What writing a picture into a file came to, in a line of the log. */
interface ArtworkSaid {
  level: IntakeNote['level']
  text: string
}

/**
 * How many of a search's answers are kept for somebody to choose between.
 *
 * The same six the bulk metadata screen offers. A list of matches is read to
 * spot the right one at a glance; past half a dozen it is a search result,
 * and the Identify screen is the place for that.
 */
const CHOICES = 6

/**
 * What the conversion is told to produce, whatever the library settings say.
 *
 * `template` is the one pattern that names this file, settled by the caller
 * from what the file turned out to be. Both template fields are set to it on
 * purpose: `resolveOutput` picks between them by reading the name the
 * download arrived under, and that is a second opinion this far down the
 * line — the match already said whether this is a film or an episode.
 */
function conversionSettings(settings: AppSettings, into: string, template: string): AppSettings {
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
    movieTemplate: template,
    episodeTemplate: template
  }
}

export class IntakeRun {
  private readonly byPath = new Map<string, IntakeItem>()
  private readonly sightings = new Map<string, Sighting>()
  /** Source files already dealt with: path to the size it had. */
  private readonly handled = new Map<string, number>()
  /** Source files somebody has dismissed, by path. */
  private readonly dismissed = new Map<string, Dismissal>()
  /**
   * Files a person has taken back out of the dismissed pile by hand.
   *
   * A rule is a standing instruction and runs every round, so without this a
   * restore lasted exactly one tick: the rule dismissed the file again before
   * anybody could see it move, which reads as a button that does not work.
   * Asking for one file is the more specific instruction and wins.
   *
   * Held in memory rather than written down, because it is an exception to a
   * rule rather than a change to it: by the time the app is restarted the
   * file has normally been through and been recorded as handled, and anything
   * still sitting there is a file the rule was right about.
   */
  private readonly exempt = new Set<string>()
  private readonly jobs = new Map<string, Job>()
  /** One round, or one job's follow-up, at a time. */
  private working = false
  private again = false

  constructor(private deps: IntakeDeps) {}

  settingsChanged(settings: AppSettings): void {
    this.deps = { ...this.deps, settings }
    // The finder holds the settings it was built with — the switch, the shape
    // — so it is let go of here and built again on the next file. What it
    // loses is a folder scan, which is what changing a setting costs.
    this.artwork = undefined
  }

  /** Seed what a previous session dealt with, so nothing is redone. */
  remember(entries: readonly { path: string; sizeBytes: number }[]): void {
    for (const entry of entries) this.handled.set(entry.path, entry.sizeBytes)
  }

  /** Seed what a previous session was told to stop offering. */
  rememberDismissed(entries: readonly Dismissal[]): void {
    for (const entry of entries) this.dismissed.set(entry.path, entry)
  }

  private saveDismissals(): void {
    this.deps.onDismissals?.([...this.dismissed.values()])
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
    const started = Date.now()
    try {
      do {
        this.again = false
        await this.oneRound()
      } while (this.again)
    } finally {
      this.working = false
      this.lastRoundMs = Date.now() - started
    }
  }

  /** How long the last round took, for pacing the next one. */
  lastRoundMs = 0

  private async oneRound(): Promise<void> {
    const { settings } = this.deps
    if (!settings.intakeEnabled) return

    const claims = await this.readQueues()
    await this.discover()
    // Before anything is acted on: a file somebody else's script deals with
    // should not be asked about, let alone converted, in the round that finds
    // it. Running here also means a rule added this afternoon takes effect on
    // the files already sitting in the list.
    this.applyDismissRules()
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

    /*
     * What is still there, for letting dismissals go afterwards.
     *
     * Kept per root rather than as one set, because a root that is not there
     * says nothing about the files under it. This is the whole difficulty:
     * walking a disconnected share does not fail, it comes back empty, which
     * is byte for byte what a folder somebody emptied looks like. Without the
     * check below, unplugging a drive would forget every dismissal on it and
     * offer the lot again the moment it came back.
     */
    const listed = new Set<string>()
    const stillThere = new Set<string>()

    for (const root of roots) {
      let found: string[] = []
      try {
        found = await host.findMedia([root], settings.mediaExtensions, true)
      } catch {
        // An unmounted share is a normal thing to find; the next round tries
        // again rather than this one reporting a folder-wide failure.
        continue
      }
      // The folder itself, not what the walk found in it: an empty answer is
      // only evidence about the files when there is a folder to be empty.
      if (await host.exists(root).catch(() => false)) listed.add(root)
      for (const path of found) stillThere.add(path)

      for (const path of found) {
        if (this.byPath.has(path)) continue
        const name = host.paths.basename(path)

        /*
         * Dismissed, and still on disk. The row is put back rather than the
         * file being taken again: somebody said to stop offering this, and a
         * restart is not them changing their mind. It is a row so that the
         * list can show it when the filter is turned off — a dismissal that
         * leaves no trace is indistinguishable from a file nothing noticed.
         */
        const refused = this.dismissed.get(path)
        if (refused) {
          this.put({
            id: newId(),
            sourcePath: path,
            fileName: name,
            watchRoot: root,
            seenAt: refused.at,
            stage: 'waiting',
            since: refused.at,
            note: 'Dismissed. It is left exactly where it is.',
            dismissedAt: refused.at,
            log: [{ at: refused.at, level: 'info', text: `Dismissed, and still in ${root}` }]
          })
          continue
        }

        const known = this.handled.get(path)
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

    this.forgetGoneDismissals(roots, listed, stillThere)
  }

  /**
   * Let go of a dismissal whose file is no longer in a watched folder.
   *
   * A dismissal is a standing instruction about one file. Once that file is
   * gone — deleted, moved on by the download client, or in a folder nobody
   * watches any more — there is nothing left for the instruction to apply to,
   * and holding it would mean that a file arriving at the same path next year
   * was refused by a decision nobody remembers making.
   *
   * Only folders that were listed this round are judged. A share that did not
   * answer is not a share that is empty.
   */
  private forgetGoneDismissals(
    roots: readonly string[],
    listed: ReadonlySet<string>,
    stillThere: ReadonlySet<string>
  ): void {
    if (listed.size === 0) return
    let changed = false
    for (const [path, entry] of this.dismissed) {
      const watched = roots.includes(entry.watchRoot)
      // Still under a folder that is watched but could not be read: leave it
      // alone and ask again next round.
      if (watched && !listed.has(entry.watchRoot)) continue
      if (watched && stillThere.has(path)) continue
      this.dismissed.delete(path)
      this.byPath.delete(path)
      changed = true
    }
    if (changed) this.saveDismissals()
  }

  /**
   * Dismiss what the rules say is somebody else's, and say which rule did it.
   *
   * Nothing with work in flight. A rule typed while a conversion is running
   * is about the next one, not about the one half-written to the staging
   * folder — stopping that in the middle would leave a part file nobody
   * asked for and a row that cannot explain itself. A file already in the
   * library is past dismissing for the opposite reason: it is somewhere, and
   * a dismissal only ever says to leave what arrived where it is.
   *
   * Everything else is fair game, and `waiting` alone was not.
   *
   * That was the whole of the rule for one release, and it made the feature
   * look broken from the only angle anybody uses it from. Nobody writes a
   * rule for a programme they have not seen arrive; they write it after four
   * nights of the thing turning up, by which time all four rows are sitting
   * at **held** — and nothing happened, with no way to tell whether the
   * pattern was wrong. Which is the reading somebody naturally takes, and
   * then they go and rewrite a rule that was right all along.
   *
   * `held` and `failed` are the two that matter here, and both are safe for
   * the same reason: the source has not been touched and is not about to be.
   * What a dismissal means for them is what it means everywhere — the row
   * stops being offered, and what arrived stays exactly where it is.
   */
  private applyDismissRules(): void {
    const patterns = this.deps.settings.intakeDismissPatterns
    if (!patterns || patterns.length === 0) return

    let changed = false
    for (const item of this.items()) {
      if (isDismissed(item) || !canBeDismissedByRule(item.stage)) continue
      // Asked for by hand, which is the more specific instruction.
      if (this.exempt.has(item.sourcePath)) continue
      const rule = dismissRuleFor(item.sourcePath, patterns)
      if (!rule) continue

      const at = this.now()
      this.dismissed.set(item.sourcePath, {
        path: item.sourcePath,
        fileName: item.fileName,
        watchRoot: item.watchRoot,
        at
      })
      this.put(
        noted(
          { ...item, dismissedAt: at, note: `Dismissed by the rule “${rule}”.` },
          'info',
          `Dismissed by the rule “${rule}”. Something else deals with this, and what arrived is left exactly where it is.`
        )
      )
      changed = true
    }
    if (changed) {
      this.saveDismissals()
      this.publish()
    }
  }

  private async advance(claims: readonly DownloadClaim[]): Promise<void> {
    for (const item of this.items()) {
      // A dismissal is an instruction to leave the file alone, which includes
      // leaving it alone at whatever stage it had reached.
      if (isDismissed(item) || isSettled(item.stage)) continue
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
      const found = await this.strictMatch(item)
      if ('refusals' in found) {
        // What each service that was asked actually said, and nothing about
        // any that was not.
        this.put(this.hold(item, ['Nothing could say what this file is.', ...found.refusals]))
        return
      }
      match = found.match
    }

    const tags = tagsFor(match)
    const placement = await this.placementFor(match, tags, item)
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

  /** What to ask the databases, read out of the name the file arrived under. */
  private queryFor(item: IntakeItem): MetadataQuery {
    const episode = guessEpisode(item.fileName)
    const guessed = guessTitle(item.fileName)
    return {
      kind: episode ? 'tv' : 'movie',
      filePath: item.sourcePath,
      title: episode ? episode.show : guessed.title,
      year: (episode?.year ?? guessed.year) || undefined,
      season: episode?.season,
      episode: episode?.episode
    }
  }

  private async strictMatch(item: IntakeItem): Promise<{ match: MetadataMatch } | { refusals: string[] }> {
    const net: MetadataNet = { fetch: (request) => this.deps.fetch(request) }
    const session = metadataSession(net, this.deps.settings)
    const answer = await session.lookUp(this.queryFor(item))
    if (isProblem(answer)) {
      const said = 'refusals' in answer ? answer.refusals : [answer.problem]
      return { refusals: said }
    }
    // Refusals from services asked before this one answered are kept: a
    // rejected key is the one thing a person can act on.
    const earlier = answer.refusals ?? []
    if (answer.matches.length === 0) return { refusals: [...earlier, `${answer.provider.name} found nothing.`] }

    /*
     * A path match is the service saying "this file is that film". Without
     * one, the first result is a database's best guess at a name read out of a
     * release string — good enough to offer a person, and not good enough to
     * rename a file by unasked. So only a path match is accepted here, and
     * anything else is held for somebody to look at.
     */
    const exact = answer.matches.find((one) => one.pathMatch)
    if (!exact) {
      return { refusals: [...earlier, `${answer.provider.name} found no match for this path.`] }
    }

    const full = await session.fillIn({ ...exact, filePath: item.sourcePath })
    return { match: isProblem(full) ? exact : full }
  }

  private async placementFor(
    match: MetadataMatch,
    tags: Record<string, string>,
    item: IntakeItem
  ): Promise<Placement> {
    const { host, settings } = this.deps
    const isEpisode = isEpisodeMatch(match)
    return placementFor({
      tags,
      sourceStem: host.paths.basename(item.fileName, host.paths.extname(item.fileName)),
      roots: { movies: settings.intakeMoviesRoot, series: settings.intakeSeriesRoot },
      templates: { movie: settings.movieTemplate, episode: settings.episodeTemplate },
      isEpisode,
      seriesYear: match.year,
      seriesLayout: isEpisode ? await this.seriesLayoutOf(tags.show, match.year) : undefined,
      join: host.paths.join,
      isAbsolute: host.paths.isAbsolute
    })
  }

  /** One answer per series folder for the life of the run; see `seriesLayoutOf`. */
  private readonly layouts = new Map<string, SeriesLayout>()

  /**
   * Whether the series folder already there keeps its episodes loose.
   *
   * The placer writes `Show/Season 01/`, which is what Plex asks for. Into a
   * folder that already holds every episode loose, that writes a second
   * layout beside the first and splits the show across both. Plex reads
   * either one, so nothing stops working; the library is simply half each,
   * and putting it back is a job by hand. So an existing folder wins.
   *
   * Narrow on purpose. Three things all have to hold: the folder is there,
   * it holds media directly, and it holds no season folder. A show nothing
   * has filed yet gets the layout Plex asks for, which is the whole of what
   * this did before. A folder that has both gets `nested`, because the
   * season folders are the part that says what was intended.
   *
   * `isSeasonFolder` rather than a match on what the placer writes: a
   * library built by another tool writes `S02`, and a folder this failed to
   * recognise would be read as loose and have an episode dropped beside the
   * season folders.
   *
   * Cached because a season of eight episodes asks eight times, and a
   * listing of a show folder on a share is a round trip. It is an economy
   * and not a correctness device — the answer happens to be stable under
   * the run's own writes either way, since the first episode filed leaves
   * behind exactly the evidence the next one reads the same way — but it
   * does mean nothing has to reason about that.
   */
  private async seriesLayoutOf(show: string | undefined, year: string | undefined): Promise<SeriesLayout> {
    const { host, settings } = this.deps
    const root = settings.intakeSeriesRoot.trim()
    const folder = seriesFolder((show ?? '').trim(), year)
    if (root === '' || folder === '') return 'nested'

    const directory = host.paths.join(root, folder)
    const known = this.layouts.get(directory)
    if (known) return known

    const entries = await host.list(directory).catch(() => undefined)
    const answer: SeriesLayout =
      entries === undefined ||
      entries.some((entry) => entry.isDirectory && isSeasonFolder(entry.name)) ||
      !entries.some((entry) => !entry.isDirectory && isMedia(entry.name, settings.mediaExtensions))
        ? 'nested'
        : 'flat'
    this.layouts.set(directory, answer)
    return answer
  }

  /**
   * The folder under "Films go in" or "Series go in" that these tags name.
   *
   * The same arithmetic `placementFor` does, asked of a file that is not
   * necessarily being placed. A conversion somebody asked for stops in the
   * hold folder and a held file never gets that far, but both are still a
   * particular film or a particular episode of a particular series, and the
   * folder the library keeps that in is a fact about the file rather than
   * about this run's ending.
   *
   * It is the neighbourhood the picture is chosen from, and nothing else: no
   * file is written here and nothing is created. The folder very often does
   * not exist yet, which costs one listing that comes back empty and is the
   * same answer the ladder would have got from a folder with no pictures in
   * it.
   *
   * Nothing with roots left blank, and nothing whose name will not fill in —
   * `placementFor` refuses both, and the caller falls back to where the file
   * is actually being written. That is the pre-existing behaviour and it is
   * only ever reached by somebody who has not set a library up.
   */
  private async libraryFolderFor(
    tags: Record<string, string>,
    isEpisode: boolean,
    item: IntakeItem
  ): Promise<string | undefined> {
    const { host, settings } = this.deps
    const placed = placementFor({
      tags,
      sourceStem: host.paths.basename(item.fileName, host.paths.extname(item.fileName)),
      roots: { movies: settings.intakeMoviesRoot, series: settings.intakeSeriesRoot },
      templates: { movie: settings.movieTemplate, episode: settings.episodeTemplate },
      isEpisode,
      seriesYear: item.match?.year,
      // The same question the placement asked, and it has to be the same
      // answer: the neighbours worth asking are the ones in the folder the
      // file is going into, and in a loose library that is the series
      // folder rather than a season folder that does not exist.
      seriesLayout: isEpisode ? await this.seriesLayoutOf(tags.show, item.match?.year) : undefined,
      join: host.paths.join,
      isAbsolute: host.paths.isAbsolute
    })
    return placed.kind === 'ok' ? placed.directory : undefined
  }

  /* ---------------------------------------------------------------- *
   * The picture a finished file carries
   * ---------------------------------------------------------------- */

  /**
   * Where a picture comes from, kept for the life of the run.
   *
   * Built once rather than per file, because its whole economy is the cache
   * inside it: eight episodes of one season read one sibling between them,
   * and a season with nothing in it is scanned once and not eight times.
   */
  private artwork?: ReturnType<typeof artworkFinder>

  /** Temp poster files written for a queued conversion, by source path. */
  private readonly artworkFiles = new Map<string, string>()

  /**
   * A picture a file with nothing to convert is waiting for, by source path.
   *
   * There is no rewrite to ride, and the finished file does not exist yet —
   * it is the copy `place` is about to make — so what was found is held here
   * until there is a file to write it into.
   */
  private readonly pendingArtwork = new Map<string, ArtworkAnswer>()

  /**
   * The finder, with the database half taken from `artworkProviders`.
   *
   * Which services exist to be asked, and the rule that every refusal is
   * "no picture" rather than an error, is one policy — and the Library asks
   * in exactly the same way. It is written once, in `artwork-providers.ts`,
   * so the two cannot drift. The order they are asked in is
   * `settings.artworkOrder`, walked by the finder.
   */
  private finder(): ReturnType<typeof artworkFinder> {
    this.artwork ??= artworkFinder({
      host: this.deps.host,
      settings: this.deps.settings,
      providers: artworkProviders(this.deps.settings, this.deps.fetch)
    })
    return this.artwork
  }

  /**
   * What this arrival should come out carrying, or nothing at all.
   *
   * A file that already has a picture keeps it: whoever put it there knew
   * something this does not, and a new one would replace it rather than join
   * it. With the setting off nothing is read and nothing is asked, which is
   * what "off" has to mean for a feature whose cheapest rung still walks a
   * season folder over a share.
   */
  private async artworkFor(item: IntakeItem, request: ArtworkRequest): Promise<ArtworkAnswer | undefined> {
    if (!this.deps.settings.artwork) return undefined
    const already = await readArtwork(item.sourcePath, this.deps.host).catch(() => undefined)
    if (already) return undefined
    return this.finder()
      .find(request)
      .catch(() => undefined)
  }

  /**
   * The picture on disk, where ffmpeg can be pointed at it.
   *
   * The path is handed back only once the bytes are actually in it. A repair
   * that is given a path to a file that is not there degrades to no picture —
   * which is correct — but a path handed over before the write would make
   * that the normal case rather than the unlucky one.
   */
  private async stageArtwork(
    item: IntakeItem,
    folder: string,
    stem: string,
    found: ArtworkAnswer
  ): Promise<string | undefined> {
    const { host } = this.deps
    if (found.artwork.bytes.length === 0) return undefined
    const path = host.paths.join(folder, `.${stem}.artwork.${found.artwork.kind === 'png' ? 'png' : 'jpg'}`)
    try {
      await host.writeFile(path, found.artwork.bytes)
    } catch {
      return undefined
    }
    this.artworkFiles.set(item.sourcePath, path)
    return path
  }

  /** The staged picture is the conversion's for as long as it runs, and nobody's after. */
  private dropArtworkFile(sourcePath: string): void {
    const path = this.artworkFiles.get(sourcePath)
    if (!path) return
    this.artworkFiles.delete(sourcePath)
    void this.deps.host.remove(path).catch(() => undefined)
  }

  /**
   * Put the picture into a finished file, and say what came of it.
   *
   * For the files there is no conversion for: the picture goes into the
   * header where the file lies, and only where there is already room beside
   * it. `writeArtwork` refuses rather than appending, because an appended
   * header is a header behind the film — so the answer here is sometimes "no
   * picture", and when it is, the row says so.
   */
  private async putArtwork(path: string, found: ArtworkAnswer): Promise<ArtworkSaid> {
    // The guard `stageArtwork` has and this did not. An empty picture is not
    // a picture, and offering one to the header writer is how a `covr` of no
    // bytes gets written into somebody's film.
    if (found.artwork.bytes.length === 0) {
      return { level: 'info', text: 'No artwork: the picture that was found had no bytes in it.' }
    }
    try {
      const written = await writeArtwork(path, found.artwork, this.deps.host)
      if (written.changed) return { level: 'info', text: `Took the artwork from ${found.from}.` }
      /*
       * The file already carries that exact image, which is not a failure of
       * any kind — it is what was asked for, already true. It used to be
       * reported under "no room beside the header", the one answer that
       * means nothing can ever be done about it.
       */
      if (written.why === 'already-said') {
        return { level: 'info', text: `The artwork was already the one ${found.from} uses.` }
      }
      if (written.why === 'no-room') {
        return {
          level: 'info',
          text:
            `No artwork: ${written.note} ` +
            'It is waiting for a rewrite to carry one in — anything that converts this file will.'
        }
      }
      // The file is gone, it has no MP4 header, or the header would not
      // read. The note says which; none of them is about room.
      return { level: 'info', text: `No artwork: ${written.note}` }
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      return { level: 'warn', text: `The artwork could not be written: ${why}` }
    }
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

    /*
     * The temp folder, when there is one, and the destination's own volume
     * otherwise.
     *
     * An arrival used to be converted straight onto the library volume and
     * checked there, on the reasoning that putting it in place afterwards is
     * then a rename rather than a copy. That reasoning counted the wrong
     * thing. The library volume is routinely a network share, and the
     * conversion is not one write but thousands — every mux, every seek,
     * every retimed subtitle — while the move at the end is a single
     * sequential pass either way. So the old shape did all the slow work
     * across the wire to save a copy it was not saving, and read the whole
     * file back over the wire again to check it.
     *
     * The temp folder exists to say where the work should happen. It now
     * says it for arrivals as well as for library repairs, which is the same
     * rule in both places: work on the fast storage, verify there, and move
     * once, at the end, when the file has passed.
     *
     * Its own subfolder rather than the temp folder's root, so a finished
     * film left behind by a run that died is recognisably ours and is not
     * mistaken for something the person put there.
     */
    const fast = await workingFolder(settings, host)
    const staging = into ?? host.paths.join(fast ?? root, INTAKE_WORKING_FOLDER)
    await host.mkdirp(staging)

    const probed = await probeFile(item.sourcePath, { ffprobePath: this.deps.ffprobePath, host })

    /*
     * `hdvd`, which is the one tag no lookup can answer.
     *
     * A database describes the film; it has never seen the copy on this disk
     * and cannot say whether it is 4K or a DVD rip. The film itself can, and
     * now is the moment it is in hand — so it is read off the video track
     * here, and only where nobody has already said otherwise.
     */
    const hd = hdVideoFor(probed)
    const hdEdit: MetadataEdit =
      hd !== undefined && (edits.tags?.hd_video ?? '') === ''
        ? { ...edits, tags: { ...(edits.tags ?? {}), hd_video: hd } }
        : edits

    /*
     * And the answer those tags were made from, carried down with them.
     *
     * An arrival's tags are `tagsFor(item.match)` and nothing else, so the
     * match is what the name on the row, the name of the file being written
     * and every tag in it all come from. It was being dropped here, which
     * went unnoticed until TheTVDB became one of the services that can give
     * that answer: `MetadataEdit.match` is how the runner is told whose
     * answer a job is showing, and without it an arrival identified by
     * TheTVDB reached the Jobs panel, the clipboard and a diagnostics report
     * with its series and episode names uncredited. Arrivals' own pane
     * credits it from `item.match`; this is the same fact, sent where the
     * item does not go.
     *
     * An edit made by hand keeps its own `match` where it has one: that is
     * the answer the person was looking at when they typed, and this must
     * not overwrite it with whatever the automatic pass had settled on.
     *
     * Where it has none — somebody typed the tags without searching, on a
     * row an earlier round had already matched — the row's match is taken
     * anyway, and that is on purpose rather than by oversight. The credit it
     * earns is then for words the person typed, which is one credit too
     * many; the alternative is no credit for a row that is still showing
     * TheTVDB's series name in Arrivals and may still be named from their
     * tags, which is one too few. Of the two mistakes only the second is a
     * licence term broken, and the Arrivals pane credits that row regardless.
     */
    const withHd: MetadataEdit = { ...hdEdit, match: hdEdit.match ?? item.match }

    const tags = withHd.tags ?? {}

    /*
     * Which of the two patterns names this file was settled before anything
     * was written — by the placement for an automatic arrival, by `process`
     * for one somebody asked for — and it is handed down rather than worked
     * out again here. Both callers refuse a file whose pattern will not fill
     * in, so by this point there is a name.
     */
    const template = isEpisode ? settings.episodeTemplate : settings.movieTemplate
    const convertWith = conversionSettings(settings, staging, template)
    const result = analyzeFile(probed, convertWith, withHd, this.deps.capabilities?.())

    /*
     * Where this file is going to be written, and under what name.
     *
     * For an automatic arrival that is the library folder it is bound for,
     * even though the conversion writes to staging first; for one somebody
     * asked for it is the hold folder, which is where it stops.
     */
    const home = placement?.directory ?? staging
    const output = resolveOutput(
      item.sourcePath,
      result.plan.targetContainer,
      { ...convertWith, outputDirectory: home },
      host,
      undefined,
      { ...tags }
    )
    const stem = host.paths.basename(output.path, host.paths.extname(output.path))
    const season = bareNumber(tags.season_number ?? '')
    /*
     * And, separately, the folder whose neighbours are worth asking.
     *
     * Not `home`. These were one value, and for a file that is going into
     * the library they still agree — but a file bound for the hold folder
     * had the hold folder read as its neighbourhood, which is the one place
     * in the library tree guaranteed to hold nothing of the kind. It is this
     * app's own scratch space: for a film the stem match never fires, and
     * for an episode it offers whatever else happens to be parked there.
     *
     * So the picture is chosen by where the file *belongs* rather than by
     * where it is being put — the folder under "Films go in" or "Series go
     * in" that the templates name for these tags, whether or not this
     * particular run is going to file it there. A file somebody converts on
     * request and places by hand a minute later is the same film either way,
     * and its neighbours are the same neighbours.
     */
    const lookIn = (await this.libraryFolderFor(tags, isEpisode, item)) ?? home
    /*
     * Matroska has no attached-picture disposition and no `covr` to write
     * into, so a file on its way to one is not given a picture at all —
     * neither branch below could put it anywhere, and fetching one to throw
     * away is a round trip for nothing.
     */
    const picture =
      result.plan.targetContainer === 'mp4'
        ? await this.artworkFor(item, {
            directory: lookIn,
            stem,
            isEpisode,
            season: /^\d+$/.test(season) ? Number(season) : undefined,
            /*
             * Whose episode this is. The folder above is the series' own
             * under the templates, but a flat library is one folder holding
             * every episode of everything, and there the season number alone
             * would let another show's poster answer.
             */
            show: tags.show || guessEpisode(item.fileName)?.show,
            match: item.match,
            /*
             * And, where no service ever answered, what somebody typed.
             *
             * Reached only when `match` is absent and only if the walk gets
             * to a rung that needs a title, so a file the neighbours could
             * answer for still costs nothing. See `askableFromTags`.
             */
            identify: item.match ? undefined : async () => askableFromTags(tags)
          })
        : undefined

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
        const target = await uniqueTarget(output.path, host)
        await host.copyFile(item.sourcePath, target)
        // The copy is the finished file, and it exists now, so the picture
        // goes into it here rather than being held for a step there is not.
        const said = picture ? await this.putArtwork(target, picture) : undefined
        let next = moveTo(
          { ...item, writtenTo: target, converted: probed, findings: result.findings },
          'checking',
          'Already in the right shape — copied into the hold folder.'
        )
        if (said) next = noted(next, said.level, said.text)
        this.put(next)
        return
      }

      this.put(
        moveTo(
          { ...item, writtenTo: item.sourcePath, converted: probed, findings: result.findings },
          'checking',
          'Already in the right shape — nothing to convert.'
        )
      )
      // Recorded so `check` knows there is no staged file and that placing
      // means copying the source rather than moving a conversion.
      this.pendingCopies.set(item.sourcePath, output.path)
      // The finished file is the copy `place` is about to make. The source is
      // never written to, so the picture waits for it.
      if (picture) this.pendingArtwork.set(item.sourcePath, picture)
      return
    }

    /*
     * A conversion asked for by hand is asked to make the file pass, so it is
     * allowed to re-encode what a remux cannot fix. The automatic pass obeys
     * the mode set under Watch folders for a re-encode that is only a
     * preference or a rule: a surprise eight-hour encode at four in the
     * morning is nobody's idea of unattended, so under Safe remux it does the
     * lossless work and holds the file. A file that cannot be direct played
     * is the exception, because holding it forever helps nobody: the repair
     * runner re-encodes it whatever the mode says.
     */
    const mode: RepairMode = item.byHand ? 'force-transcode' : settings.intakeMode

    /*
     * There is a rewrite, so the picture rides in on it: written beside the
     * staging folder and handed over as an input of its own, the same way a
     * retimed subtitle is. Where it could not be written down the repair is
     * queued without it, because a picture is never a reason not to convert.
     */
    const staged = picture ? await this.stageArtwork(item, staging, stem, picture) : undefined
    const handedOver = staged ? { ...withHd, artworkPath: staged } : withHd

    /*
     * The picture belongs to the conversion from the moment it is queued,
     * and to nobody at all if it never is. `convert` returning nothing was
     * handled; `convert` *throwing* was not, and a poster staged for a
     * conversion that never happened sat beside the library for good. One
     * `finally` covers both exits, because they are the same exit.
     */
    let job: Job | undefined
    try {
      job = this.deps.convert(result, convertWith, mode, handedOver)
    } finally {
      if (!job) this.dropArtworkFile(item.sourcePath)
    }
    if (!job) {
      this.put(moveTo(item, 'failed', 'The conversion could not be queued.'))
      return
    }
    let queued: IntakeItem = { ...item, jobId: job.id, note: `Queued: ${describePlanShort(result)}` }
    if (staged && picture) {
      queued = noted(queued, 'info', `Taking the artwork from ${picture.from}.`)
    }
    this.put(queued)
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
    // The job has ended, whichever way it ended: the picture that was written
    // out for it has no further reader, and leaving it would leave a poster
    // beside the library for every file that ever arrived.
    this.dropArtworkFile(item.sourcePath)
    if (job.state === 'done') {
      /*
       * A partly repaired file was written, and that is a conversion that
       * happened. It goes to be read back like any other, and compliance judges
       * what is on disk: the finding the repair was not allowed to answer is
       * still there, so it holds the file on that, with the real reason. It is
       * never filed on the strength of the job having finished.
       */
      const note =
        job.outcome === 'partly-repaired'
          ? `Converted, with work left over (${job.message ?? 'see the queue'}); reading it back.`
          : 'Converted; reading it back.'
      this.put(moveTo({ ...item, writtenTo: job.outputPath }, 'checking', note))
      return
    }
    if (job.state === 'skipped') {
      this.put(
        this.hold(item, [
          `The conversion was skipped: ${job.message ?? 'no reason given'}`,
          // The specific hint is only true of the skip it describes. The runner
          // also skips a file in a backup folder, report-only mode and a lookup
          // that came back unsure, and none of those is "only a re-encode left".
          job.outcome === 'needs-transcode' && this.deps.settings.intakeMode === 'safe-remux'
            ? 'Watch folders are set to lossless conversions only, and nothing else about this file needs doing. ' +
              'The only thing left to do is a video re-encode — a preference or a rule of yours, never a repair for a ' +
              'file that cannot be played — and this mode does not run one. ' +
              'Change that under Watch folders if you want arrivals re-encoded.'
            : 'Open the queue for what the job said.'
        ])
      )
      return
    }
    /*
     * Cancelled is not failed.
     *
     * Stopping a repair, or clearing the queue before it started, is
     * somebody saying "not that one, not now" — about the queue, not about
     * the file. Calling it a failure puts a red row against an arrival that
     * nothing is wrong with, and leaves them reading the note for a fault
     * that was never there. Held says what is true: nothing was converted,
     * nothing was written, and it is waiting for them.
     */
    if (job.state === 'cancelled') {
      this.put(
        this.hold(item, [
          'The conversion was cancelled before it finished.',
          'Nothing was converted and nothing was written; the file is as it arrived. ' +
            'Convert to hold, or Rescan, to send it to the queue again.'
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

    /*
     * A running job is a note, not a round.
     *
     * A repair reports itself about twice a second for as long as ffmpeg
     * runs, and every one of those used to start a round here: both download
     * queues fetched, and every watch folder scanned to the bottom. All a
     * round can do for a job that is still going is repeat its message —
     * `whileConverting` has no other branch for `queued` or `running` — so
     * the scan was bought and thrown away, over and over.
     *
     * It was not a small waste. Eight conversions at once, each reporting
     * twice a second, against a watch folder on a network drive that takes a
     * third of a second to list: a hundred and seventy rounds and eighty
     * seconds of directory scanning across four repairs, with the window
     * unusable throughout. The message is written straight into the item
     * instead, which is the whole of what the round would have achieved.
     */
    if (job.state === 'queued' || job.state === 'running') {
      const note = job.message ?? 'Converting…'
      if (waiting.note === note) return
      this.put({ ...waiting, note })
      this.publish()
      return
    }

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
    const result = analyzeFile(probed, settings, undefined, this.deps.capabilities?.())
    const verdict = complianceOf(result)

    const seen = { ...item, converted: probed, findings: result.findings }
    if (!verdict.ok) {
      this.put(this.dealtWith(this.hold(seen, verdict.reasons)))
      return
    }
    /*
     * A conversion somebody asked for is not filed away on their behalf. They
     * asked for a file in the hold folder; what happens to it next is theirs
     * to decide, and "Place it anyway" is already the button for it.
     */
    if (item.byHand) {
      this.put(
        this.dealtWith(
          this.hold(seen, [
            'Converted on request, and it passes the rules. It is in the hold folder, ready to be placed.'
          ])
        )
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

    /*
     * The picture a file with nothing to convert was waiting for. Now, and
     * not before: until this moment the only copy of it was the source, which
     * is never written to. A conversion carried its own in on the command
     * line and has nothing waiting here.
     */
    const waiting = this.pendingArtwork.get(item.sourcePath)
    this.pendingArtwork.delete(item.sourcePath)
    const said = waiting ? await this.putArtwork(target, waiting) : undefined

    let placed = moveTo(
      { ...item, writtenTo: target, destination: target },
      'done',
      `Placed as ${host.paths.basename(target)}.`
    )
    if (said) placed = noted(placed, said.level, said.text)
    this.put(placed)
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
    const given = item.edit?.tags ?? (item.match ? tagsFor(item.match) : undefined)
    // The same reading the name gets, so a file named as an episode is not
    // parked under the films root and then named as one.
    const episode = given ? episodeTagsFor(given, item.fileName).isEpisode : false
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
  /**
   * A conversion has ended in the hold folder: write the source down.
   *
   * The source is never moved — it is not ours — so nothing on disk says this
   * file has been dealt with. Placing one records it as handled; this is the
   * other ending, and it used to record nothing, so the next restart found an
   * untouched file with no history and offered it again. Somebody who
   * converted a file last night got to convert it again this morning.
   *
   * A dismissal rather than the handled list, because that is what this is: a
   * standing instruction to stop offering this file, lifted by hand the same
   * way any other is, and let go of by itself once the file leaves the watch
   * folder. The row keeps its stage, its reasons and its converted file —
   * "Place it anyway" still works, and still lifts the dismissal.
   *
   * **A converted file in the hold folder is the whole of the condition**,
   * and it used to also require that somebody had asked for the conversion.
   * The argument for that was that a file the automatic pass held is one
   * nobody has dealt with yet, and hiding it would empty the hold list of
   * the thing it is for. True of the *row*, and the row does not go
   * anywhere: a dismissal is about the file that arrived, not about the
   * conversion made from it. The row keeps its stage, its reasons and its
   * buttons, and "Hide dismissed" is a switch sitting above it.
   *
   * What it was costing was the other half. The watch folder still held the
   * original, so every restart met an untouched file with nothing recorded
   * against it, offered it again, and converted it again — the exact loop
   * the by-hand branch was written to close, left open for the files the
   * automatic pass produces, which is most of them.
   *
   * A file held *before* anything was converted is not this: there is
   * nothing in the hold folder, nothing has been done with it, and it is
   * waiting for somebody to say what it is. Those keep being offered,
   * which is what `writtenTo` tells the two apart by.
   */
  private dealtWith(item: IntakeItem): IntakeItem {
    if (isDismissed(item)) return item
    if (!item.writtenTo || item.writtenTo === item.sourcePath) return item
    const at = this.now()
    this.dismissed.set(item.sourcePath, {
      path: item.sourcePath,
      fileName: item.fileName,
      watchRoot: item.watchRoot,
      at
    })
    this.saveDismissals()
    return noted(
      { ...item, dismissedAt: at },
      'info',
      'What arrived is left exactly where it is, and will not be offered again.'
    )
  }

  private hold(item: IntakeItem, reasons: string[]): IntakeItem {
    const held = { ...item, heldFor: reasons }
    const written = item.writtenTo
    /*
     * Whatever picture was waiting for this one goes now.
     *
     * `pendingArtwork` holds the bytes themselves — a few hundred kilobytes
     * of JPEG each — for a file that had nothing to convert, because the
     * finished file is the copy `place` has yet to make. Being held is
     * `place` not happening. It was cleared by `place`, `retry` and
     * `discard` and by nothing else, so an overnight batch that held thirty
     * arrivals kept thirty pictures alive for the life of the process.
     *
     * It is the right moment and not merely a convenient one: the entry can
     * only have been made on the branch that sets `writtenTo` to the source
     * path, and `release` refuses exactly that shape — as does the button,
     * which is drawn only for an item with a converted file. So there is no
     * path from here back to a step that would have wanted the bytes.
     */
    this.pendingArtwork.delete(item.sourcePath)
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
   * Find out what this file is, now, and write the answer onto the row.
   *
   * The automatic pass asks once, at the moment the file settles, and holds
   * anything it cannot be certain about. That is the right rule for something
   * running at four in the morning and the wrong one for somebody sitting in
   * front of the list: they can see the answer, they can correct it, and what
   * they want from a button marked "Look up metadata" is the best answer
   * there is rather than a list of three to go and choose between.
   *
   * So this applies the best match it can find, and says how it was found.
   * The distinction is kept in the saying, not in the doing: a service that
   * fetched this exact release is reported as fact, a name that matched a
   * database is reported as a name that matched, and anything doubtful is
   * logged as a warning with the reason. Nothing is converted or written by
   * this — it fills in the row, and the row is still somebody's to act on.
   */
  async lookUp(id: string): Promise<void> {
    const item = this.items().find((one) => one.id === id)
    if (!item) return
    const { settings } = this.deps

    /*
     * The download queues first, and directly.
     *
     * The providers ask these too, but only when the service is switched on
     * under Metadata. Radarr set up to watch a folder and not to look things
     * up is an ordinary arrangement, and in it the queue is still the thing
     * that fetched this file and still knows what it is.
     */
    let claims: DownloadClaim[] = []
    try {
      claims = await this.readQueues()
    } catch {
      /* A service that is down is reported by what follows, not by throwing. */
    }
    const claim = claimFor(claims, item.sourcePath)
    if (claim?.match) {
      const who = SERVICE_NAME[claim.service]
      await this.applyMatch(item, claim.match, 'info', `${who} fetched this: ${describeMatch(claim.match)}.`)
      return
    }

    const anyService = settingsHave(settings, 'radarr') || settingsHave(settings, 'sonarr')
    const net: MetadataNet = { fetch: (request) => this.deps.fetch(request) }
    const session = metadataSession(net, settings)
    const query = this.queryFor(item)
    const answer = await session.lookUp(query)

    /*
     * A lookup comes back short in three ways that read the same from here:
     * nothing is switched on to look things up, a service refused, or every
     * service searched and had never heard of it. The session's own words say
     * which — "Radarr's library has no film of that name. themoviedb.org
     * found nothing" — and that is worth repeating rather than flattening,
     * because the first is a setting under Metadata and the last is a file
     * nobody can name.
     */
    if (isProblem(answer) || answer.matches.length === 0) {
      const why = isProblem(answer) ? ` ${answer.problem}` : ''
      this.put(
        noted(
          {
            ...item,
            note: anyService ? 'Nothing claims this file, and no search found it.' : 'No search found it.'
          },
          'warn',
          `Nothing could say what this file is.${why} Open Identify to say what it is.`
        )
      )
      this.publish()
      return
    }

    /*
     * A service that fetched this exact release is not guessing, and nothing
     * a search says can outrank it. Everything else is judged the same way
     * the bulk screen judges it, so one idea of "is this a good match" covers
     * the whole app rather than two that can disagree.
     */
    const exact = answer.matches.find((one) => one.pathMatch)
    const best = exact ?? answer.matches[0]!
    const confidence = exact
      ? ({ level: 'certain', why: 'matched by where the file is, not by its name' } as const)
      : judge(query.year ?? '', query.title ?? item.fileName, answer.matches)

    const who = answer.provider.name
    const how = exact
      ? `${who} fetched this`
      : confidence.level === 'check'
        ? `${who} matched the name — worth checking (${confidence.why ?? 'no reason given'})`
        : `${who} matched the name`

    /*
     * What else was on offer, kept on the row.
     *
     * Only when there was something to choose between. A service that
     * fetched this exact file answers with that one film and no runners-up,
     * and the queue above never reaches here at all, so a list only appears
     * where a search matched a name — which is the case the person reading
     * "worth checking" has to be able to act on. Six, as the bulk screen
     * offers: past that a list stops being a choice and becomes a search.
     */
    const choices = answer.matches.length < 2 ? undefined : answer.matches.slice(0, CHOICES)

    await this.applyMatch(
      item,
      best,
      confidence.level === 'check' ? 'warn' : 'info',
      `${how}: ${describeMatch(best)}.`,
      choices
    )
  }

  /**
   * Take one of the other matches the lookup found, because somebody picked.
   *
   * A person who looked at the list and chose is the best authority this app
   * has short of a path match, so this is logged as fact rather than as a
   * guess worth checking. The list is kept: the point of showing it is that
   * the first pick might be wrong too.
   */
  async chooseMatch(id: string, matchId: string): Promise<void> {
    const item = this.items().find((one) => one.id === id)
    if (!item) return
    const picked = item.choices?.find((one) => String(one.id) === String(matchId))
    // Nothing offered that: leave the row exactly as it was rather than
    // clearing a match on the strength of a stale id from a screen.
    if (!picked) return
    await this.applyMatch(item, picked, 'info', `Chosen by hand: ${describeMatch(picked)}.`, item.choices)
  }

  /** Fill a match in as far as the service will go, and put it on the row. */
  private async applyMatch(
    item: IntakeItem,
    match: MetadataMatch,
    level: IntakeNote['level'],
    said: string,
    choices?: MetadataMatch[]
  ): Promise<void> {
    const session = metadataSession({ fetch: (request) => this.deps.fetch(request) }, this.deps.settings)
    const full = await session.fillIn({ ...match, filePath: item.sourcePath })
    const filled = isProblem(full) ? match : full
    const current = this.byPath.get(item.sourcePath) ?? item
    const note = filled.note ? `${said} ${filled.note}` : said
    this.put(noted({ ...current, match: filled, choices, note }, level, note))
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

    // The name is read where the tags do not say — see `episodeTagsFor`.
    const shape = episodeTagsFor(tags, item.fileName)
    const template = shape.isEpisode ? settings.episodeTemplate : settings.movieTemplate
    const sourceStem = host.paths.basename(item.fileName, host.paths.extname(item.fileName))
    const named = nameFor(template, shape.tags, sourceStem)
    if (named.problem) {
      this.put(
        noted(item, 'warn', `It cannot be named yet: ${explainProblem(named.problem)} ${adviseProblem(named.problem)}`)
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
      // `shape.tags` and not `tags`: what the name was built from is what the
      // file should say, so an episode named from its own name carries the
      // show, season and number as tags too.
      await this.convert(
        started,
        { ...(item.edit ?? {}), tags: shape.tags },
        shape.isEpisode,
        undefined,
        settings,
        folder
      )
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
    /*
     * Filing it is the opposite of leaving it alone, so the dismissal a
     * by-hand conversion wrote goes with it. Left in place it would outrank
     * the record of a file that is now in the library, and the row would come
     * back after a restart claiming to have been dismissed.
     */
    if (this.dismissed.delete(item.sourcePath)) this.saveDismissals()
    this.put(moveTo({ ...item, dismissedAt: undefined, heldFor: undefined }, 'placing', 'Released by hand.'))
    await this.round()
  }

  /** Take it from the top: the source is still there, so it can be redone. */
  async retry(id: string): Promise<void> {
    const item = this.items().find((one) => one.id === id)
    if (!item) return
    this.handled.delete(item.sourcePath)
    this.sightings.delete(item.sourcePath)
    this.pendingCopies.delete(item.sourcePath)
    this.pendingArtwork.delete(item.sourcePath)
    this.dropArtworkFile(item.sourcePath)
    this.exempt.add(item.sourcePath)
    // Asking for it to be done again is asking for it to be done, so a
    // dismissal is lifted rather than quietly outranking the request.
    if (this.dismissed.delete(item.sourcePath)) this.saveDismissals()
    this.put(
      moveTo(
        {
          ...item,
          dismissedAt: undefined,
          heldFor: undefined,
          jobId: undefined,
          writtenTo: undefined,
          converted: undefined,
          findings: undefined
        },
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
    this.pendingArtwork.delete(item.sourcePath)
    this.dropArtworkFile(item.sourcePath)

    /*
     * Written down rather than merely dropped from the list.
     *
     * This used to be recorded the same way a finished file is — by path and
     * the size it had — which meant that a file dismissed while it was still
     * downloading came straight back as soon as it grew. A dismissal is not a
     * statement about a file's size; it is a statement about the file.
     */
    const at = this.now()
    this.dismissed.set(item.sourcePath, {
      path: item.sourcePath,
      fileName: item.fileName,
      watchRoot: item.watchRoot,
      at
    })
    this.saveDismissals()
    this.put(
      noted(
        { ...item, dismissedAt: at, note: 'Dismissed. It is left exactly where it is.' },
        'info',
        'Dismissed. Nothing will be done with it, and what arrived is left exactly where it is.'
      )
    )
    this.publish()
  }

  /**
   * Take it back out of the dismissed pile.
   *
   * The row resumes from wherever it had got to, which is why the stage was
   * never overwritten: a file dismissed while it was being identified goes
   * back to being identified, not back to the start.
   */
  async restore(id: string): Promise<void> {
    const item = this.items().find((one) => one.id === id)
    if (!item || !isDismissed(item)) return
    this.dismissed.delete(item.sourcePath)
    this.exempt.add(item.sourcePath)
    this.saveDismissals()
    this.put(noted({ ...item, dismissedAt: undefined }, 'info', 'Taken back out of the dismissed pile.'))
    await this.round()
  }

  /**
   * Drop the finished rows from the list, leaving what is still moving.
   *
   * Dismissed rows are not finished rows: they are remembered on purpose, and
   * clearing one here would only put it back on the next round.
   */
  clearSettled(): void {
    for (const item of this.items()) {
      if (isSettled(item.stage) && !isDismissed(item)) this.byPath.delete(item.sourcePath)
    }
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

/**
 * Whether this arrival is an episode, with the numbers to name it by.
 *
 * The tags come first: a `show` with a season beside it is a statement. Where
 * they do not say, the *name* is read — which is what the library screen has
 * always done and what this path did not. A file plainly called
 * `Tulsa.King.S04E10`, whose lookup had answered "TV" but could not say which
 * episode, was named with the films pattern and filed under the films root,
 * as `Tulsa King (2022-11-13).m4v`: the series title and the series' premiere.
 *
 * A lookup that answered "TV" is believed on that point even when the name
 * says nothing — `media_type` 10 is an answer, not a guess — so such a file
 * is never filed as a film. It will usually fail to be named, and being told
 * what is missing is the right outcome there.
 *
 * What the name supplies is only ever what the tags lack. Where Sonarr said
 * the file is episode 7 and the release called it S02E06, Sonarr is right and
 * nothing here touches it.
 */
export function episodeTagsFor(
  tags: Record<string, string>,
  fileName: string
): { isEpisode: boolean; tags: Record<string, string> } {
  if (looksLikeEpisodeTags(tags)) return { isEpisode: true, tags }

  const guessed = guessEpisode(fileName)
  const saysTv = (tags.media_type ?? '').trim() === MEDIA_KIND.tv
  if (!guessed) return { isEpisode: saysTv, tags }

  const blank = (key: string): boolean => (tags[key] ?? '').trim() === ''
  const filled = { ...tags }
  // The series' own name, which a lookup that found the series put in `title`
  // because it had no episode to put there. Failing that, the one in the file
  // name.
  if (blank('show')) filled.show = (tags.title ?? '').trim() || guessed.show
  // Moved, not copied: `{title}` in an episode pattern means the episode's
  // name, and the series' name in that position would read as
  // "Tulsa King S4E10 - Tulsa King".
  if (filled.show === (tags.title ?? '').trim()) delete filled.title
  if (blank('season_number')) filled.season_number = String(guessed.season)
  if (blank('episode_sort')) filled.episode_sort = String(guessed.episode)
  if (blank('episode_id')) {
    filled.episode_id = `${guessed.season}${String(guessed.episode).padStart(2, '0')}`
  }
  filled.media_type = MEDIA_KIND.tv
  return { isEpisode: true, tags: filled }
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

/**
 * Who a file is, said in the one form the artwork ladder understands.
 *
 * Every rung but the neighbours asks a service *about a particular title*,
 * and the only title the conveyor ever handed over was `item.match` — the
 * answer a service gave. A file somebody named by hand has no such answer:
 * `identifyBy` records what they typed on `item.edit` and deliberately does
 * not invent a match, because a typed title is not a provider's finding and
 * must never be credited as one.
 *
 * Which is right about crediting and was wrong about asking. The ladder was
 * reaching no service at all for exactly the files somebody had just taken
 * the trouble to name, so Apple was never asked about a film whose title was
 * sitting in the tags. This turns those tags into the question, and nothing
 * more than the question: it is handed to `ArtworkRequest.identify`, never
 * written to a file and never shown as a credit.
 *
 * A person who typed the title is `identify`'s standard of confidence —
 * higher than a search result, which is the thing that standard exists to
 * exclude. The services that key off an id rather than a name (both library
 * managers, and themoviedb.org) find nothing in here to ask with and answer
 * nothing, which is the degradation they are already written for.
 *
 * For an episode the title is the *series*, because that is what a catalogue
 * holds a page and a poster for; `tagsFor` puts it in `show`.
 */
export function askableFromTags(tags: Record<string, string>): MetadataMatch | undefined {
  const episode = looksLikeEpisodeTags(tags)
  const title = (episode ? tags.show : tags.title)?.trim()
  if (!title) return undefined
  const season = Number(bareNumber(tags.season_number ?? ''))
  const year = (tags.date ?? '').trim().slice(0, 4)
  return {
    // Not a service, and named so that anything that ever prints it says so.
    provider: 'by-hand',
    id: '',
    kind: episode ? 'tv' : 'movie',
    title,
    // A series' tagged date is the episode's air date, which is not the
    // year the series began — the one thing a year is used to tell apart.
    year: !episode && /^\d{4}$/.test(year) ? year : undefined,
    season: episode && Number.isFinite(season) ? season : undefined,
    pathMatch: false
  }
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
