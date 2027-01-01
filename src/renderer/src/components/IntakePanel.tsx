/**
 * What has arrived, and how far it has got.
 *
 * The queue beside this shows work somebody asked for. This shows work nobody
 * asked for, which is a different thing to show and a harder one: when a file
 * is converted and filed away at four in the morning, the only way anybody can
 * trust it is if the list afterwards says exactly what happened to each one.
 *
 * So every row carries its stage, its reason, and — opened — where the file
 * ended up, because "held" with no reason is indistinguishable from broken.
 *
 * It is built as the library list is built, down to the same grid, the same
 * draggable column edges, the same select-all box, the same sortable headings
 * and the same Actions menu, because it is the same kind of thing: a list of
 * files with something to be done to each. Two lists that behave differently
 * for no reason are two lists to learn.
 */

import React, { useEffect, useMemo, useState } from 'react'
import type { IntakeItem } from '@shared/intake/types.js'
import type { Artwork as ArtworkBytes } from '@shared/plex/itunes-atoms.js'
import type { MetadataMatch } from '@shared/metadata/providers/types.js'
import { describeStage, isDismissed, isIdentified, isSettled } from '@shared/intake/types.js'
import { metadataProviderById } from '@shared/metadata/providers/index.js'
import type { IntakeSortKey, IntakeSortState } from '@shared/intake/sort.js'
import { folderOf } from '@shared/paths.js'
import { formatAge, formatDay, formatTimeOfDay } from '../format.js'
import { useColumns } from '../columns.js'
import Artwork, { ArtworkRow } from './Artwork.js'
import MenuButton from './MenuButton.js'
import SortHeader from './SortHeader.js'
import TvdbCredit from './TvdbCredit.js'
import { creditsTvdb } from '@shared/metadata/credit.js'
import { actionableSelection } from '@shared/selection.js'
import { shiftHeld } from '../shift.js'
import {
  CheckIcon,
  FolderIcon,
  PencilIcon,
  RefreshIcon,
  SearchIcon,
  TrashIcon,
  WrenchIcon
} from './icons.js'

/** The badge tones the rest of the app already uses, plus a neutral wait. */
const TONE: Record<IntakeItem['stage'], string> = {
  waiting: 'wait',
  identifying: 'info',
  converting: 'info',
  checking: 'info',
  placing: 'info',
  done: 'ok',
  held: 'warn',
  failed: 'fail'
}

/** Stages where the file is in hand, and nothing new should be started on it. */
const WORKING = new Set<IntakeItem['stage']>(['converting', 'checking', 'placing'])

/**
 * One match, in a line: the series and its numbers, or the film and its year.
 *
 * Short on purpose — this reads inside a dropdown beside half a dozen others
 * that differ by a year or a season, and the thing that tells them apart has
 * to be visible without widening the pane.
 */
function describeChoice(match: MetadataMatch): string {
  if (match.season != null && match.episode != null) {
    return `${match.title} — S${match.season}E${match.episode}`
  }
  return match.year ? `${match.title} (${match.year})` : match.title
}

/**
 * What to call the service that answered, on screen.
 *
 * The registry's own `name`, because the alternative is what this used to
 * print: the raw id, so a row identified by TheTVDB read "from tvdb" and one
 * from the database read "from tmdb". Both are internal strings, neither is
 * what the service calls itself, and for one of the two the name is owed
 * under a licence. The id is kept as the fallback so an answer carried over
 * from a build that knew a provider this one does not still says where it
 * came from.
 */
function providerName(id: string): string {
  return metadataProviderById(id)?.name ?? id
}

/** A converted file sitting somewhere other than where it came from. */
function hasConverted(item: IntakeItem): boolean {
  return item.writtenTo != null && item.writtenTo !== item.sourcePath
}

/**
 * An action's place in the row, whether or not it applies to this one.
 *
 * Every row has the same seven slots, and one that does not apply is left
 * empty rather than closed up. Icons that slide along as the rows change mean
 * the button under the pointer is not the button that was there a moment ago
 * — and the last of them deletes things.
 */
function Slot({ children }: { children: React.ReactNode }): React.JSX.Element {
  return children ? <>{children}</> : <span className="icon-slot" aria-hidden="true" />
}

export default function IntakePanel({
  items,
  enabled,
  watching,
  selected,
  known,
  dismissedCount,
  hideDismissed,
  sort,
  canLookUp,
  lookUpHint,
  identifying,
  onHideDismissed,
  onSort,
  onToggleSelect,
  onToggleAll,
  onClearSelection,
  onPoll,
  onRelease,
  onRetry,
  onDiscard,
  onRestore,
  onClearSettled,
  onReveal,
  onIdentify,
  onLookUp,
  onChooseMatch,
  onProcess,
  onOpenSettings
}: {
  /** The rows to show: already filtered and already in order. */
  items: readonly IntakeItem[]
  /** Whether watch folders are switched on at all. */
  enabled: boolean
  /** The folders being watched, for the line at the top. */
  watching: readonly string[]
  /** The ids ticked, which the Actions menu acts on. */
  selected: ReadonlySet<string>
  /**
   * Whether an arrival is still in the list at all, shown or not. A tick on
   * one a filter is covering is hidden; a tick on one that is gone is neither.
   */
  known: (id: string) => boolean
  /** How many arrivals have been dismissed, shown on the filter. */
  dismissedCount: number
  /** Whether the dismissed ones are being left out. */
  hideDismissed: boolean
  /** Which column the list is ordered by. */
  sort: IntakeSortState
  /** Whether anything is set up that could identify a file. */
  canLookUp: boolean
  /** What to say about the lookup when it cannot be used. */
  lookUpHint: string
  /** The item whose file is being read before its metadata screen opens. */
  identifying?: string
  onHideDismissed: (hide: boolean) => void
  onSort: (key: IntakeSortKey) => void
  /** `extend` is shift held: take every row between the last one clicked and this. */
  onToggleSelect: (id: string, extend: boolean) => void
  onToggleAll: () => void
  onClearSelection: () => void
  onPoll: () => void
  onRelease: (id: string) => void
  onRetry: (id: string) => void
  onDiscard: (id: string) => void
  /** Take it back out of the dismissed pile. */
  onRestore: (id: string) => void
  onClearSettled: () => void
  onReveal: (path: string) => void
  /** Open the metadata screen against what arrived, to say what it is. */
  onIdentify: (id: string) => void
  /** Find out what it is, and write the answer onto the row. */
  onLookUp: (id: string) => void
  /** Say which of the matches the lookup offered is the right one. */
  onChooseMatch: (id: string, matchId: string) => void
  /** Convert it into the hold folder, under the name those details give it. */
  onProcess: (id: string) => void
  onOpenSettings: () => void
}): React.JSX.Element {
  const [open, setOpen] = useState<string>()
  const { style, Grip } = useColumns('videofilefixer.columns.arrivals', 8)

  /*
   * The pictures for the one row that is open.
   *
   * Two `covr` reads and only when a row is clicked: the arrival as it landed,
   * and — once there is one — the converted copy, which is the file that will
   * go into the library. No row in the list above asks for anything, which is
   * the whole reason this is affordable: sixty arrivals cost nothing until one
   * of them is opened.
   */
  const openItem = items.find((item) => item.id === open)
  const source = openItem?.sourcePath
  const written = openItem && hasConverted(openItem) ? openItem.writtenTo : undefined
  const [art, setArt] = useState<{ carries?: ArtworkBytes; written?: ArtworkBytes }>({})
  useEffect(() => {
    setArt({})
    if (!source) return
    let live = true
    // A picture is never worth an error in a pane opened to read the log.
    const read = (path?: string): Promise<ArtworkBytes | undefined> =>
      path ? window.videofilefixer.metadata.artwork(path).catch(() => undefined) : Promise.resolve(undefined)
    void Promise.all([read(source), read(written)]).then(([carries, made]) => {
      if (live) setArt({ carries, written: made })
    })
    return () => {
      live = false
    }
  }, [source, written])
  const settled = items.filter((item) => isSettled(item.stage) && !isDismissed(item)).length
  const allSelected = items.length > 0 && items.every((item) => selected.has(item.id))

  /*
   * What the Actions menu can do to a selection, worked out once.
   *
   * Every item in the menu counts its own, because a menu line that is there
   * but does nothing to half of what is ticked is worse than one that says
   * how many it applies to.
   */
  const { chosen, hiddenTicks } = useMemo(() => {
    const byId = new Map(items.map((item) => [item.id, item]))
    const { paths, hidden } = actionableSelection(
      selected,
      items.map((item) => item.id),
      known
    )
    return { chosen: paths.map((id) => byId.get(id)!), hiddenTicks: hidden }
  }, [items, selected, known])
  const convertible = chosen.filter((item) => !WORKING.has(item.stage) && isIdentified(item))
  const retryable = chosen.filter((item) => isSettled(item.stage) || isDismissed(item))
  const askable = chosen.filter((item) => !WORKING.has(item.stage))
  const dismissable = chosen.filter((item) => !isDismissed(item))
  const restorable = chosen.filter((item) => isDismissed(item))

  if (!enabled) {
    return (
      <div className="empty">
        <h3>Watch folders are off</h3>
        <p>
          Switch them on under Settings → Watch folders and name a folder your download client writes into.
          What lands there is converted to an m4v, tagged, named and filed into your library — and held, with
          the reason, if it does not pass the rules.
        </p>
        <p className="muted">Nothing in a watched folder is moved, renamed or deleted. It is only read.</p>
        <button className="primary" onClick={onOpenSettings}>
          Open Watch folders
        </button>
      </div>
    )
  }

  return (
    <>
      <div className="toolbar">
        <span className="muted nowrap">
          {watching.length === 0
            ? 'No folders are being watched'
            : `Watching ${watching.length} folder${watching.length === 1 ? '' : 's'}`}
          {items.length > 0 ? ` · ${items.length} file${items.length === 1 ? '' : 's'}` : ''}
          {chosen.length > 0 || hiddenTicks > 0 ? (
            <span
              title={
                hiddenTicks > 0
                  ? `${chosen.length} ticked in the list below, which is what the Actions menu acts on. ` +
                    `${hiddenTicks} more ${hiddenTicks === 1 ? 'is' : 'are'} still ticked but covered by ` +
                    '\u201CHide dismissed\u201D.'
                  : 'What the Actions menu acts on'
              }
            >
              {' · '}
              {chosen.length} selected
              {hiddenTicks > 0 ? ` · ${hiddenTicks} hidden` : ''}
            </span>
          ) : null}
        </span>
        <span className="spacer" />

        {/*
          Kept out of a filter menu, for the reason "Hide passed" is kept out
          of the library's: the others would answer "show me this kind of
          problem", while this one is the switch between the list of work and
          the list of everything, and it is flicked rather than visited.
        */}
        {dismissedCount > 0 ? (
          <label
            className={`toggle${hideDismissed ? ' on' : ''}`}
            title="Leave out the arrivals somebody has told the app to stop offering"
          >
            <input
              type="checkbox"
              checked={hideDismissed}
              onChange={(event) => onHideDismissed(event.target.checked)}
            />
            <span className="switch" aria-hidden="true" />
            Hide dismissed
            <span className="count">{dismissedCount}</span>
          </label>
        ) : null}

        {selected.size > 0 ? (
          <button onClick={onClearSelection} title="Untick every row">
            Clear selection
          </button>
        ) : null}

        <MenuButton
          label="Actions"
          title="Actions for the ticked arrivals"
          disabledTitle="Tick some arrivals to act on them"
          disabled={chosen.length === 0}
          items={[
            {
              key: 'rescan',
              label: `Rescan (${retryable.length})`,
              hint: 'Take each of them from the top again',
              disabled: retryable.length === 0,
              disabledHint: 'Only an arrival that has finished, or been dismissed, can be taken again',
              onSelect: () => retryable.forEach((item) => onRetry(item.id))
            },
            {
              key: 'lookup',
              label: `Look up metadata (${askable.length})`,
              hint: 'Find the best match in Radarr, Sonarr or themoviedb.org and fill each one in',
              disabled: askable.length === 0 || !canLookUp,
              disabledHint: canLookUp ? 'These are already being worked on' : lookUpHint,
              onSelect: () => askable.forEach((item) => onLookUp(item.id))
            },
            {
              key: 'convert',
              label: `Convert to hold (${convertible.length})`,
              hint: 'Convert each to an m4v the rules pass, into the hold folder',
              disabled: convertible.length === 0,
              disabledHint: 'Nothing has said what these are yet',
              onSelect: () => convertible.forEach((item) => onProcess(item.id))
            },
            {
              key: 'dismiss',
              label: `Dismiss (${dismissable.length})`,
              hint: 'Stop offering these. What arrived is left exactly where it is.',
              disabled: dismissable.length === 0,
              disabledHint: 'These are already dismissed',
              onSelect: () => dismissable.forEach((item) => onDiscard(item.id))
            },
            {
              key: 'restore',
              label: `Restore (${restorable.length})`,
              hint: 'Take these back out of the dismissed pile',
              disabled: restorable.length === 0,
              disabledHint: 'None of these is dismissed',
              onSelect: () => restorable.forEach((item) => onRestore(item.id))
            }
          ]}
        />

        <button onClick={onPoll} title="Read the folders and the download queues now">
          Check now
        </button>
        <button onClick={onClearSettled} disabled={settled === 0} title="Remove the finished rows from this list">
          Clear finished
        </button>
        {/*
          No "Settings…" button here. There was one, and it went to the same
          place as the Settings tab three centimetres above it — a second door
          onto the same room, taking space on a toolbar whose other buttons all
          do something to this list.

          The one on the empty state below stays, and is not the same thing: it
          is the only instruction on a panel that cannot show anything yet, and
          it names the section it opens rather than the screen.
        */}
      </div>

      {items.length === 0 ? (
        <div className="empty">
          <h3>{hideDismissed && dismissedCount > 0 ? 'Nothing but dismissed arrivals' : 'Nothing has arrived'}</h3>
          <p>
            {hideDismissed && dismissedCount > 0
              ? `${dismissedCount} arrival${dismissedCount === 1 ? ' is' : 's are'} dismissed and being left out. Turn off “Hide dismissed” to see them.`
              : watching.length === 0
                ? 'No folder is being watched yet. Add one under Settings → Watch folders.'
                : 'The folders are being read on a timer. Anything new will appear here as it arrives.'}
          </p>
        </div>
      ) : (
        <div className="results arrivals" style={style}>
          <div className="row header">
            <span className="head">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={onToggleAll}
                aria-label={allSelected ? 'Unselect all arrivals' : 'Select all arrivals'}
                title={allSelected ? 'Unselect all' : 'Select all'}
              />
              <Grip index={0} label="first" />
            </span>
            <span className="head">
              <SortHeader label="Stage" column="stage" sort={sort} onSort={onSort} title="Sort by how far each one has got" />
              <Grip index={1} label="Stage" />
            </span>
            <span className="head">
              <SortHeader label="File" column="name" sort={sort} onSort={onSort} />
              <Grip index={2} label="File" />
            </span>
            <span className="head">
              <SortHeader label="What happened" column="note" sort={sort} onSort={onSort} />
              <Grip index={3} label="What happened" />
            </span>
            <span className="head">
              <SortHeader label="Date" column="date" sort={sort} onSort={onSort} title="Sort by when each one turned up" />
              <Grip index={4} label="Date" />
            </span>
            <span className="head">
              {/*
                Not the same sort as Date. This one orders by the time of day
                across every day in the list, which is the question a column of
                clock times is read for: what arrives overnight.
              */}
              <SortHeader label="Time" column="time" sort={sort} onSort={onSort} title="Sort by time of day, across every day in the list" />
              <Grip index={5} label="Time" />
            </span>
            <span className="head destination">
              {/*
                Where it is going, named before it goes. There is no sort on
                it: the column exists to be glanced at, and a list ordered by
                destination answers a question nobody watching a conveyor is
                asking.
              */}
              Destination
              <Grip index={6} label="Destination" />
            </span>
            <span className="head">Action</span>
          </div>

          {items.map((item) => {
            const showing = open === item.id
            const working = WORKING.has(item.stage)
            const known = isIdentified(item)
            const dismissed = isDismissed(item)
            return (
              <div key={item.id}>
                <div
                  className={`row${showing ? ' open' : ''}${dismissed ? ' dismissed' : ''}`}
                  aria-current={showing ? 'true' : undefined}
                  onClick={(event) => {
                    // The controls in the row do their own thing, and dragging
                    // to select a filename should not open the detail.
                    if ((event.target as HTMLElement).closest('button, input, select, a, label')) return
                    if (window.getSelection()?.toString()) return
                    setOpen((current) => (current === item.id ? undefined : item.id))
                  }}
                >
                  <input
                    type="checkbox"
                    checked={selected.has(item.id)}
                    onChange={(event) => onToggleSelect(item.id, shiftHeld(event))}
                    aria-label={`Select ${item.fileName}`}
                    title="Shift-click to select every row between this one and the last one you clicked"
                  />
                  <span>
                    <span
                      className={`badge ${dismissed ? 'wait' : TONE[item.stage]}`}
                      title={dismissed ? `Dismissed while ${describeStage({ ...item, dismissedAt: undefined }).toLowerCase()}` : undefined}
                    >
                      {describeStage(item)}
                    </span>
                  </span>
                  <span className="intake-name" title={item.sourcePath}>
                    {item.fileName}
                  </span>
                  <span className="intake-note" title={item.note}>
                    {item.note}
                  </span>
                  {/*
                    When it turned up, not when the stage last changed: a list
                    is sorted and scanned by when things arrived. How long it
                    has been in this stage is on the row as a title, where it
                    answers "is this stuck" without taking a column.
                  */}
                  <span className="intake-when" title={`In this stage for ${formatAge(item.since)}`}>
                    {formatDay(item.seenAt)}
                  </span>
                  <span className="intake-when">{formatTimeOfDay(item.seenAt)}</span>

                  {/*
                    The folder, not the path. The name the file will take is
                    worked out from templates and is shown in full when the
                    row is opened; what a glance down this column is for is
                    the root — that a film has not been aimed at the series
                    folder, and that neither has been aimed at the wrong
                    volume. An arrival whose match is not settled yet has no
                    destination, and an empty cell says so honestly.
                  */}
                  <span
                    className="intake-going"
                    title={item.destination ? `Going to ${item.destination}` : undefined}
                  >
                    {item.destination ? (folderOf(item.destination) ?? item.destination) : ''}
                  </span>

                  <span className="intake-row-actions">
                    <Slot>
                      {working || dismissed ? null : (
                        <button
                          className="icon-button"
                          onClick={() => onIdentify(item.id)}
                          disabled={identifying === item.id}
                          aria-label={`Say what ${item.fileName} is`}
                          data-label={identifying === item.id ? 'Reading…' : 'Identify'}
                        >
                          <PencilIcon />
                        </button>
                      )}
                    </Slot>
                    <Slot>
                      {working || dismissed ? null : (
                        <button
                          className="icon-button"
                          onClick={() => onLookUp(item.id)}
                          disabled={!canLookUp}
                          aria-label={`Look up what ${item.fileName} is`}
                          data-label={canLookUp ? 'Look up metadata' : lookUpHint}
                        >
                          <SearchIcon />
                        </button>
                      )}
                    </Slot>
                    <Slot>
                      {working || dismissed ? null : (
                        <button
                          className="icon-button"
                          onClick={() => onProcess(item.id)}
                          disabled={!known}
                          aria-label={`Convert ${item.fileName} into the hold folder`}
                          data-label={known ? 'Convert to hold' : 'Say what it is first'}
                        >
                          <WrenchIcon />
                        </button>
                      )}
                    </Slot>
                    <Slot>
                      {/*
                        Offered on a dismissed row too, which the others are
                        not. A dismissal is an instruction about the file that
                        arrived — leave it where it is — and a conversion
                        somebody asked for writes one as soon as it lands in
                        the hold folder. Placing the *converted* file is a
                        different act on a different file, and it is the step
                        this list exists to make easy.
                      */}
                      {item.stage === 'held' && hasConverted(item) ? (
                        <button
                          className="icon-button"
                          onClick={() => onRelease(item.id)}
                          aria-label={`Put ${item.fileName} into the library anyway`}
                          data-label="Place it anyway"
                        >
                          <CheckIcon />
                        </button>
                      ) : null}
                    </Slot>
                    <Slot>
                      {isSettled(item.stage) || dismissed ? (
                        <button
                          className="icon-button"
                          onClick={() => onRetry(item.id)}
                          aria-label={`Take ${item.fileName} from the top again`}
                          data-label="Rescan"
                        >
                          <RefreshIcon />
                        </button>
                      ) : null}
                    </Slot>
                    <button
                      className="icon-button"
                      onClick={() => onReveal(item.writtenTo ?? item.sourcePath)}
                      aria-label={item.writtenTo ? 'Show the file' : 'Show what arrived'}
                      data-label={item.writtenTo ? 'Show the file' : 'Show what arrived'}
                    >
                      <FolderIcon />
                    </button>
                    {dismissed ? (
                      <button
                        className="icon-button"
                        onClick={() => onRestore(item.id)}
                        aria-label={`Offer ${item.fileName} again`}
                        data-label="Restore"
                      >
                        <CheckIcon />
                      </button>
                    ) : (
                      <button
                        className="icon-button danger"
                        onClick={() => onDiscard(item.id)}
                        aria-label={`Stop offering ${item.fileName}`}
                        data-label="Dismiss"
                      >
                        <TrashIcon />
                      </button>
                    )}
                  </span>
                </div>

                {showing ? (
                  <div className="intake-detail">
                    {item.heldFor && item.heldFor.length > 0 ? (
                      <>
                        <h5 className="block-subheading">Why it is held</h5>
                        <ul className="intake-reasons">
                          {item.heldFor.map((reason) => (
                            <li key={reason}>{reason}</li>
                          ))}
                        </ul>
                      </>
                    ) : null}

                    {/*
                      What arrived, and what the converted copy carries, side
                      by side — the one screen where the second picture is a
                      fact rather than a guess, because the converted file is
                      on disk and its header can be read like any other.
                    */}
                    <ArtworkRow>
                      <Artwork artwork={art.carries} label="What it carries now" />
                      {/*
                        Only once there is a converted copy to read: before
                        that there is no second file, so a second slot would
                        be a promise about a picture nothing has chosen yet.
                      */}
                      {hasConverted(item) ? (
                        <Artwork
                          artwork={art.written}
                          label={item.stage === 'done' ? 'What was written' : 'What will be written'}
                        />
                      ) : null}
                    </ArtworkRow>

                    <dl className="intake-facts">
                      <dt>Came from</dt>
                      <dd className="mono">{item.sourcePath}</dd>
                      <dt>First seen</dt>
                      <dd>
                        {formatDay(item.seenAt)} at {formatTimeOfDay(item.seenAt)}
                        <span className="muted"> · {describeStage({ ...item, dismissedAt: undefined }).toLowerCase()} for {formatAge(item.since)}</span>
                      </dd>
                      {item.dismissedAt ? (
                        <>
                          <dt>Dismissed</dt>
                          <dd>
                            {formatDay(item.dismissedAt)} at {formatTimeOfDay(item.dismissedAt)}
                            <span className="muted"> · forgotten once it leaves the watched folders</span>
                          </dd>
                        </>
                      ) : null}
                      {item.match ? (
                        <>
                          <dt>Identified as</dt>
                          <dd>
                            {/*
                              A guess the person can overrule, in place.

                              The lookup keeps the runners-up whenever it was
                              not certain, and this is the whole use of them:
                              a note saying "worth checking" that offers
                              nothing to check against is just an apology.
                              Picking here is a decision and is logged as one.
                              With nothing to choose between — a service that
                              fetched this exact file — the line reads as it
                              always has.
                            */}
                            {item.choices && item.choices.length > 1 ? (
                              <select
                                className="intake-choice"
                                aria-label={`Which one ${item.fileName} is`}
                                value={String(item.match.id)}
                                onChange={(event) => onChooseMatch(item.id, event.target.value)}
                              >
                                {item.choices.map((option) => (
                                  <option key={String(option.id)} value={String(option.id)}>
                                    {describeChoice(option)}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              describeChoice(item.match)
                            )}
                            {item.match.episodeTitle ? ` — ${item.match.episodeTitle}` : ''}
                            <span className="muted"> · from {providerName(item.match.provider)}</span>
                          </dd>
                        </>
                      ) : null}
                      {item.edit?.tags?.title || item.edit?.tags?.show ? (
                        <>
                          <dt>Set by hand</dt>
                          <dd>
                            {item.edit.tags.show
                              ? `${item.edit.tags.show}${item.edit.tags.season_number ? ` S${item.edit.tags.season_number}E${item.edit.tags.episode_id ?? ''}` : ''}`
                              : item.edit.tags.title}
                            {item.edit.tags.show && item.edit.tags.title ? ` — ${item.edit.tags.title}` : ''}
                          </dd>
                        </>
                      ) : null}
                      {/*
                        Said while it is still true. Once the file is in the
                        library "Placed at" below names the same folder and
                        the real name with it, so repeating the plan there
                        would be two lines saying one thing.
                      */}
                      {item.destination && item.stage !== 'done' ? (
                        <>
                          <dt>Going to</dt>
                          <dd className="mono">{folderOf(item.destination) ?? item.destination}</dd>
                        </>
                      ) : null}
                      {item.writtenTo && item.writtenTo !== item.sourcePath ? (
                        <>
                          <dt>{item.stage === 'done' ? 'Placed at' : 'Written to'}</dt>
                          <dd className="mono">{item.writtenTo}</dd>
                        </>
                      ) : null}
                    </dl>

                    {item.findings && item.findings.length > 0 ? (
                      <>
                        <h5 className="block-subheading">What the rules said about the converted file</h5>
                        <ul className="intake-reasons">
                          {item.findings.map((finding) => (
                            <li key={`${finding.code}-${finding.title}`}>
                              <strong>{finding.title}</strong> — {finding.detail}
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : null}

                    <h5 className="block-subheading">What happened</h5>
                    <ul className="intake-log">
                      {item.log.map((note, index) => (
                        <li key={`${note.at}-${index}`} className={note.level}>
                          <span className="muted">{formatTimeOfDay(note.at)}</span> {note.text}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            )
          })}
          {/*
            The pane that shows TheTVDB's answers without anybody opening a
            dialog: a row carries the series, the year or SxxEyy and the
            episode's own title, all of it from their API. Once per pane
            rather than once per row, because the same line under forty rows
            is a banner and the first thing somebody asks to have removed.
          */}
          {creditsTvdb(items.map((item) => item.match)) ? <TvdbCredit className="muted" /> : null}
        </div>
      )}
    </>
  )
}
