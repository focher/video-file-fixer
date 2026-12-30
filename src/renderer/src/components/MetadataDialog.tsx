/**
 * Changing what a file says about itself.
 *
 * The one screen in this app that takes an instruction instead of giving an
 * opinion. A viewer knows things the file does not say and the rules cannot
 * work out — which audio track they actually want, that a title is wrong, that
 * a track labelled English is really the director talking — and this is where
 * they say so.
 *
 * It behaves like every other repair: what you change is shown as a plan
 * before anything is written, costed, and queued. Nothing is saved while you
 * are typing, so there is no pending edit to go stale against a file that
 * changed underneath it.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { AnalysisResult, AppSettings, EncoderCapabilities, MetadataEdit, TrackEdit } from '@shared/types.js'
import {
  EDITABLE_TAGS,
  changesAnything,
  episodeFieldsFor,
  isEmptyEdit,
  tagsOf,
  whyKeepTrack
} from '@shared/plex/metadata.js'
import { analyzeFile } from '@shared/plex/analyze.js'
import { coverArtStreams } from '@shared/plex/tracks.js'
import { isMp4Container } from '@shared/plex/mp4-tags.js'
import { analyzeEditOnly, writeCost } from '@shared/plex/edit-only.js'
import LanguagePicker from './LanguagePicker.js'
import { guessEpisode, guessTitle, type TmdbKind } from '@shared/tmdb.js'
import { anythingAskable, metadataSession, nothingCanLookUp } from '@shared/metadata/service.js'
import { tagsFor } from '@shared/metadata/tags.js'
import { isProblem, type MetadataMatch, type MetadataProvider } from '@shared/metadata/providers/types.js'
import { TrashIcon, UndoIcon } from './icons.js'
import Artwork, { ArtworkRow } from './Artwork.js'
import TvdbCredit from './TvdbCredit.js'
import { creditsTvdb } from '@shared/metadata/credit.js'
import type { Artwork as ArtworkBytes } from '@shared/plex/itunes-atoms.js'
import {
  ARTWORK_REFUSED,
  acceptPastedArtwork,
  artworkControls
} from '@shared/plex/pasted-artwork.js'

/**
 * A picture as PNG bytes, for the clipboard.
 *
 * WebKit takes a short list of types on the clipboard and `image/jpeg` is
 * not among them, while most of what a file carries is a JPEG — so writing
 * the bytes as they are fails on exactly the platform this app ships for. A
 * JPEG is drawn once into a canvas and read back out instead. A poster is a
 * few hundred kilobytes and this happens on a click, so the round trip costs
 * nothing anybody can see.
 */
async function asPngBlob(artwork: ArtworkBytes): Promise<Blob> {
  // Copied into a buffer of its own for the reason `Artwork` copies: as far
  // as the types know a `Uint8Array` may be backed by a `SharedArrayBuffer`,
  // and `Blob` will not take one.
  const copy = new Uint8Array(artwork.bytes)
  if (artwork.kind === 'png') return new Blob([copy], { type: 'image/png' })
  const bitmap = await createImageBitmap(new Blob([copy], { type: 'image/jpeg' }))
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
  const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  bitmap.close()
  if (!png) throw new Error('the picture could not be converted')
  return png
}

type Lookup =
  | { state: 'idle' }
  | { state: 'looking' }
  | { state: 'failed'; message: string }
  | { state: 'found'; provider: MetadataProvider; matches: MetadataMatch[] }

const KIND_LABEL: Record<TmdbKind, string> = { movie: 'Film', tv: 'Series' }

/**
 * What this screen is being used for, when it is not editing a library file.
 *
 * An arrival in a watch folder is not ours to write to — the download client
 * still owns it and the torrent may still be seeding — so for those the two
 * Save buttons would both be lies. Given this, the screen keeps everything
 * that matters, which is the lookup and the fields, and the two buttons
 * become the one thing that really happens next.
 */
export interface MetadataIntent {
  /** What the single button says. */
  label: string
  /** One line in place of the repair preview, saying where this goes. */
  note: string
}

export default function MetadataDialog({
  result,
  settings,
  capabilities,
  intent,
  onApply,
  onClose
}: {
  result: AnalysisResult
  settings: AppSettings
  /** What the machine doing the work can encode, so the preview plans as the repair will. */
  capabilities?: EncoderCapabilities
  intent?: MetadataIntent
  /**
   * `onlyThis` writes the edit and leaves the rest of the file alone — which
   * is usually a few bytes written where the file lies rather than a copy of
   * the whole film.
   *
   * With an `intent`, there is only one thing to do and `onlyThis` is false.
   */
  onApply: (edit: MetadataEdit, onlyThis: boolean) => void
  onClose: () => void
}): React.JSX.Element {
  const { file } = result
  const existing = useMemo(() => tagsOf(file), [file])
  const guess = useMemo(() => guessTitle(file.fileName), [file.fileName])
  const guessedEpisode = useMemo(() => guessEpisode(file.fileName), [file.fileName])

  const [tags, setTags] = useState<Record<string, string>>(() => ({ ...existing }))
  const [tracks, setTracks] = useState<Record<number, TrackEdit>>({})
  /*
   * Off, and offered only when there is something to replace.
   *
   * A file that carries a picture keeps it: whoever put it there knew
   * something this app does not. This is the one way past that, and it is a
   * tick somebody makes about the one file in front of them — nothing sets
   * it in bulk and nothing sets it on its own.
   */
  const hasArtwork = useMemo(() => coverArtStreams(file).length > 0, [file])
  const [replaceArtwork, setReplaceArtwork] = useState(false)
  /*
   * And the other half, for the file that has none.
   *
   * A separate box, and a separate field on the edit, because they are
   * different questions: one asks permission to overwrite what somebody
   * else chose, and the other only asks for an empty slot to be filled.
   * Exactly one of them is on screen for any given file.
   *
   * Without it a file with no picture could never be given one. There was
   * no control (correctly — there is nothing to replace), so the edit was
   * empty, so both Save buttons were disabled, and pressing Repair planned
   * nothing to do and threw away the poster that had just been staged for
   * it. That is the file somebody most wants to give a picture to.
   */
  const [setArtwork, setSetArtwork] = useState(false)
  /*
   * And only where there is somewhere to put one.
   *
   * Matroska has no `covr` and nothing that writes one: the ladder declines
   * a file on its way to one, so no poster is ever staged, and an edit
   * asking for a picture is a plan the runner takes down the ordinary remux
   * — the whole film copied, nothing written into it, reported as repaired.
   * The cost line even says so out loud: "Copies the file once — there is
   * nothing to change."
   *
   * It governs both boxes. A Matroska file can carry an `attached_pic`
   * track, so `hasArtwork` is true for one and the replace box was offered
   * there too — the same untruth, from the same cause, one line up.
   */
  const canCarryArtwork = isMp4Container(file.extension)
  /*
   * The picture itself, beside the tick that offers to replace it.
   *
   * The probe already says whether there is one; this is what it looks like,
   * which is the only way to answer "is the picture wrong" without opening
   * the file somewhere else. One `covr` read, on the file this screen is
   * already about — no folder scan, no network.
   */
  const [carried, setCarried] = useState<ArtworkBytes>()
  useEffect(() => {
    let live = true
    void (async () => {
      // No picture, an unreadable one and a share that went away are the same
      // answer here, and none of them is worth a message on this screen.
      const found = await window.videofilefixer.metadata.artwork(file.path).catch(() => undefined)
      if (live) setCarried(found)
    })()
    return () => {
      live = false
    }
  }, [file.path])
  /*
   * A picture handed in rather than found.
   *
   * Three pieces of state, because they answer three questions and go stale
   * at different moments: the bytes, which are the preview on screen; the
   * path they were written to, which is what reaches the writer; and why the
   * last paste was refused, which is the only thing this screen says about a
   * clipboard it cannot otherwise comment on.
   *
   * The bytes are held rather than rebuilt so that `Artwork` is handed the
   * same object on every render — a fresh one each time would rebuild the
   * object URL each time, which is the one thing that component exists to
   * prevent.
   */
  const [pasted, setPasted] = useState<ArtworkBytes>()
  const [pastedPath, setPastedPath] = useState<string>()
  const [pasteProblem, setPasteProblem] = useState<string>()
  const controls = artworkControls(canCarryArtwork, carried !== undefined, intent === undefined)
  /*
   * Where the staged picture is, and whether anybody still owns it.
   *
   * A paste writes the file the moment it happens, so that what is on screen
   * is the bytes that would actually be written rather than a promise about
   * them. Close without saving and nobody will ever read it, so the unmount
   * below throws it away — unless the edit went out, from which point the
   * repair owns the picture and removes it when it ends.
   */
  const staged = useRef<string>(undefined)
  const handedOver = useRef(false)
  useEffect(
    () => () => {
      if (!handedOver.current && staged.current) window.videofilefixer.metadata.dropArtwork(staged.current)
    },
    []
  )
  /** The match a lookup on this screen settled on, where one did. */
  const [identified, setIdentified] = useState<MetadataMatch | undefined>(undefined)
  /*
   * What the file says comes before what its name suggests.
   *
   * These fields used to be seeded from the name alone. A file carrying
   * `episode_id=6` in its tags, whose name a pattern read differently, showed
   * the name's number — and since the lookup writes back whatever is in the
   * field, picking a series then overwrote the file's own correct tag with the
   * guess. The file stating something is evidence; its name is an inference,
   * and an inference must not quietly replace a statement.
   */
  const seed = useMemo(
    () => episodeFieldsFor(existing, guessedEpisode, guess.title, guess.year),
    [existing, guessedEpisode, guess]
  )
  const [kind, setKind] = useState<TmdbKind>(seed.isEpisode ? 'tv' : 'movie')
  const [query, setQuery] = useState(seed.show)
  const [year, setYear] = useState(seed.year)
  const [season, setSeason] = useState(seed.season)
  const [episodeNumber, setEpisodeNumber] = useState(seed.episode)
  const [lookup, setLookup] = useState<Lookup>({ state: 'idle' })
  // Folded away for a film, which is most files, and open from the start for
  // anything that already looks like an episode.
  const [showEpisodeFields, setShowEpisodeFields] = useState(() =>
    EDITABLE_TAGS.some((tag) => tag.forEpisodes && (existing[tag.key] ?? '') !== '')
  )
  const closeButton = useRef<HTMLButtonElement>(null)

  /*
   * Focus once, when this opens — and never again.
   *
   * This used to be one effect with the key listener, keyed on the callback
   * prop. Parents pass that as an inline arrow, so it is a new function on
   * every render of the parent, so the effect re-ran on every render of the
   * parent — and each run moved focus back here. Click into a field, the
   * parent renders for any reason at all, and the caret is gone: exactly the
   * "it switches to edit mode and immediately switches out" this caused.
   *
   * The listener still needs the current callback. The focus does not, so the
   * two are separate effects now and the focus runs on mount alone.
   */
  useEffect(() => {
    closeButton.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const edit: MetadataEdit = useMemo(
    () => ({
      tags,
      tracks,
      ...(hasArtwork && canCarryArtwork && replaceArtwork ? { replaceArtwork: true } : {}),
      ...(!hasArtwork && canCarryArtwork && setArtwork ? { setArtwork: true } : {}),
      /*
       * A pasted picture, as a path — the same field the ladder's own answer
       * lands on. It is deliberately not a new route through the writer: a
       * picture handed in and a picture found are the same thing from here
       * on, so the guards already built for one apply to both. The ladder is
       * not asked at all for a file whose edit already names a picture, so
       * this cannot be overwritten by a neighbour's poster on the way out.
       */
      ...(pastedPath ? { artworkPath: pastedPath } : {}),
      ...(identified ? { match: identified } : {})
    }),
    [tags, tracks, hasArtwork, canCarryArtwork, replaceArtwork, setArtwork, pastedPath, identified]
  )
  // The same analysis every other repair gets, so the cost and the actions on
  // screen are the ones that will actually happen.
  const preview = useMemo(() => analyzeFile(file, settings, edit, capabilities), [file, settings, edit, capabilities])
  // The same edit on its own, which is the other thing this screen can do.
  const alone = useMemo(() => analyzeEditOnly(file, settings, edit), [file, settings, edit])
  const aloneCost = useMemo(() => writeCost(alone, settings), [alone, settings])
  // The same question of the whole repair, so the two panes are comparable:
  // a plan that is also only a header edit must not be billed as a copy.
  const wholeCost = useMemo(() => writeCost(preview, settings), [preview, settings])
  const worthDoing = !isEmptyEdit(edit) && changesAnything(edit, file)

  /**
   * A tag typed by hand, and the match it makes stale.
   *
   * `identified` is the whole answer a lookup came back with, kept so the
   * artwork ladder can ask for that film's poster by name. The
   * moment somebody edits a field by hand it may no longer describe the
   * film on screen — change the title from one film to another and the
   * match still names the first — and the fetch rung would then write the
   * wrong film's poster into the file. Rung 1 usually saves it; a film with
   * no neighbours is exactly the case rung 2 exists for.
   *
   * So a hand edit drops it. Looking it up again is one click, and a wrong
   * poster written into a file is worse than no poster at all.
   */
  const editTag = (key: string, value: string): void => {
    setTags((previous) => ({ ...previous, [key]: value }))
    setIdentified(undefined)
  }

  /**
   * One picture in, however it arrived.
   *
   * The button and ⌘V are two routes to the same place and neither is
   * reliable on its own: `navigator.clipboard.read()` needs a permission
   * WKWebView grants unevenly and a gesture it does not always recognise,
   * and a `paste` event only fires when something inside the dialog has
   * focus. Both hand their bytes here, so the refusals, the staging and the
   * preview are written once and behave the same whichever way the picture
   * came in.
   *
   * Nothing below throws. Every way this can go wrong is a sentence on the
   * screen and a file that is exactly as it was.
   */
  const takePicture = async (bytes: Uint8Array | undefined): Promise<void> => {
    const taken = acceptPastedArtwork(bytes)
    if ('problem' in taken) {
      setPasteProblem(taken.problem)
      return
    }
    const written = await window.videofilefixer.metadata.stageArtwork(file.path, taken.artwork)
    if ('problem' in written) {
      setPasteProblem(written.problem)
      return
    }
    // The one before it, where the name differs: a JPEG pasted over a PNG
    // stages beside the first rather than on top of it, and the first is
    // then a hidden file nothing will ever read.
    const before = staged.current
    if (before && before !== written.path) window.videofilefixer.metadata.dropArtwork(before)
    staged.current = written.path
    setPasted(taken.artwork)
    setPastedPath(written.path)
    setPasteProblem(undefined)
    /*
     * And the box that asks for a picture is ticked, rather than left for
     * somebody to find.
     *
     * Pasting one *is* asking for one. Without this the edit holds a path
     * and nothing that says to use it, so it counts as empty, both Save
     * buttons stay disabled and the paste reads as having done nothing at
     * all — which is the same trap the empty-slot checkbox was added for.
     */
    if (hasArtwork) setReplaceArtwork(true)
    else setSetArtwork(true)
  }

  /** The button: ask the clipboard what it is holding. */
  const pasteFromClipboard = async (): Promise<void> => {
    let bytes: Uint8Array | undefined
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((one) => one.startsWith('image/'))
        if (!type) continue
        bytes = new Uint8Array(await (await item.getType(type)).arrayBuffer())
        break
      }
    } catch {
      /*
       * Could not look, which is a different thing from having looked and
       * found nothing — and it is the commoner of the two here, because the
       * permission this needs is one WKWebView grants unevenly. Reported as
       * an empty clipboard it would send somebody off to copy the picture
       * again, which cannot help; reported as what it is, it points at ⌘V,
       * which needs no permission and does work.
       */
      setPasteProblem(ARTWORK_REFUSED.notRead)
      return
    }
    await takePicture(bytes)
  }

  /**
   * ⌘V, which is the route that actually works.
   *
   * A text paste is left alone — somebody pasting a title into a field means
   * the field — so only an image item is taken, and only where there is
   * somewhere to put one.
   */
  const pasteFromEvent = (event: React.ClipboardEvent): void => {
    if (!controls.paste) return
    const item = Array.from(event.clipboardData.items).find(
      (one) => one.kind === 'file' && one.type.startsWith('image/')
    )
    if (!item) return
    event.preventDefault()
    // Read out while the event is still live; everything after is async.
    const blob = item.getAsFile()
    void (async () => {
      await takePicture(blob ? new Uint8Array(await blob.arrayBuffer()) : undefined)
      // The item was on the clipboard and would not come out of it as bytes.
      // Saying the clipboard was empty would be untrue twice over, since
      // something was plainly there to be pasted.
    })().catch(() => setPasteProblem(ARTWORK_REFUSED.notTaken))
  }

  /** The other direction: the file's own picture, onto the clipboard. */
  const copyPictureOut = async (): Promise<void> => {
    if (!carried) return
    try {
      // The blob is handed over as a promise rather than awaited first:
      // Safari requires the `ClipboardItem` to be built in the same turn as
      // the click that asked for it, and awaiting loses the gesture.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': asPngBlob(carried) })])
      setPasteProblem(undefined)
    } catch {
      setPasteProblem(ARTWORK_REFUSED.notCopied)
    }
  }

  /** Hand the edit over, and with it whatever picture was staged for it. */
  const apply = (onlyThis: boolean): void => {
    handedOver.current = true
    onApply(edit, onlyThis)
  }

  const setTrack = (index: number, patch: TrackEdit): void => {
    setTracks((previous) => ({ ...previous, [index]: { ...previous[index], ...patch } }))
  }

  /**
   * Strike a track out, or put it back.
   *
   * Nothing is written here either: a removed track is struck out in the list
   * and counted into the plan below, like every other change on this screen,
   * and is only gone once the file is written again without it.
   */
  const toggleRemoval = (index: number): void => {
    setTracks((previous) => {
      const already = previous[index]?.remove === true
      return { ...previous, [index]: { ...previous[index], remove: already ? undefined : true } }
    })
  }

  /** What a track will be, once the edit and the file are put together. */
  const valueFor = <K extends keyof TrackEdit>(index: number, key: K, fallback: TrackEdit[K]): TrackEdit[K] => {
    const set = tracks[index]?.[key]
    return set === undefined ? fallback : set
  }

  /*
   * One session for as long as this dialog is open.
   *
   * It holds what it has already fetched, which matters here for the same
   * reason it matters in bulk: Radarr's only way to match a path is to hand
   * back the whole library, and searching twice in a row should not ask for it
   * twice.
   */
  const session = useMemo(
    () => metadataSession({ fetch: (request) => window.videofilefixer.metadata.fetch(request) }, settings),
    [settings]
  )
  const canAsk = anythingAskable(settings, kind)
  /*
   * Why Search is grey, when it is — and the way out.
   *
   * The gate is per kind and always was, but nothing before TheTVDB could
   * make it answer differently for the two: a person with its key and no
   * themoviedb.org key opens this on a film and finds a Search button that
   * will never do anything. So the reason goes on the button itself, where
   * the pointer already is, as well as in the note at the foot of the
   * section — and where the *other* kind can be looked up, it says so,
   * because the select above is the one control that would fix it and
   * nothing on the screen said to try it.
   */
  const otherKind: TmdbKind = kind === 'tv' ? 'movie' : 'tv'
  const whyNoSearch = canAsk
    ? undefined
    : anythingAskable(settings, otherKind)
      ? `${nothingCanLookUp(settings, kind)} What is set up answers about ` +
        `${otherKind === 'tv' ? 'episodes' : 'films'} — switching the selector beside the search box to ` +
        `${KIND_LABEL[otherKind]} lets you search.`
      : nothingCanLookUp(settings, kind)

  const wantsEpisode = kind === 'tv' && /^\d+$/.test(season.trim()) && /^\d+$/.test(episodeNumber.trim())

  async function lookItUp(): Promise<void> {
    setLookup({ state: 'looking' })
    /*
     * The path goes with the question, and is the whole reason Radarr and
     * Sonarr can answer at all: they know this film because they put the file
     * there. A database is handed the title instead, which is a guess, and is
     * asked second for exactly that reason.
     */
    const answer = await session.lookUp({
      kind,
      filePath: file.path,
      title: query.trim() || undefined,
      year: year.trim() || undefined,
      season: wantsEpisode ? Number(season) : undefined,
      episode: wantsEpisode ? Number(episodeNumber) : undefined
    })

    if (isProblem(answer)) {
      setLookup({ state: 'failed', message: answer.hint ? `${answer.problem} ${answer.hint}` : answer.problem })
      return
    }
    setLookup({ state: 'found', provider: answer.provider, matches: answer.matches })
  }

  /**
   * Take a match, and fill in what the search did not say.
   *
   * With a season and an episode filled in, the series picked here is only
   * the way to the episode: what gets written is the episode's own name and
   * air date, with the series in its own field. Writing the series name as
   * the file's title would leave a season of files all called the same thing.
   */
  async function take(match: MetadataMatch): Promise<void> {
    const asked: MetadataMatch = {
      ...match,
      filePath: file.path,
      season: wantsEpisode ? Number(season) : match.season,
      episode: wantsEpisode ? Number(episodeNumber) : match.episode
    }

    const full = await session.fillIn(asked)
    if (isProblem(full)) {
      setLookup({
        state: 'failed',
        message: wantsEpisode
          ? `${full.problem} Check the numbers, or clear them to write the series itself.`
          : full.problem
      })
      return
    }

    setTags((previous) => ({ ...previous, ...tagsFor(full) }))
    /*
     * Kept whole alongside the tags it produced.
     *
     * Nothing writes it. It is what lets anything downstream ask a second
     * question about the same film — the artwork ladder asks for this film's
     * poster by what it was identified as — which it cannot do from tags
     * alone, and cannot do by searching again, because an edit made by hand
     * is the answer to that search.
     */
    setIdentified(full)
    setLookup({ state: 'idle' })
  }

  /*
   * Whether this dialog is showing anything TheTVDB answered.
   *
   * Two surfaces, one flag: the list of matches, and the tag fields that a
   * taken match filled in — `identified` is the match `take` kept whole, and
   * the title, summary, air date, genres and cast in the fields beside it
   * came out of that service's own records. The licence is owed for both.
   *
   * Read off the matches and not off the naming list, because the two move
   * independently: unticking TheTVDB stops the next lookup and changes
   * nothing about the answer already on the screen.
   */
  const creditTvdb = creditsTvdb([identified, ...(lookup.state === 'found' ? lookup.matches : [])])

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="dialog metadata-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Edit metadata"
        onMouseDown={(event) => event.stopPropagation()}
        onPaste={pasteFromEvent}
      >
        <h2>Metadata</h2>
        <div className="about-version mono">{file.fileName}</div>

        <div className="metadata-body">
          <section className="metadata-tags">
            <h4 className="block-heading">What the file says about itself</h4>
            {EDITABLE_TAGS.filter((tag) => !tag.forEpisodes || showEpisodeFields).map((tag) => (
              <label className="block-field" key={tag.key}>
                <span>
                  {tag.label} <span className="block-note">{tag.hint}</span>
                </span>
                {tag.input === 'paragraph' ? (
                  <textarea
                    value={tags[tag.key] ?? ''}
                    placeholder={existing[tag.key] ?? ''}
                    onChange={(event) => editTag(tag.key, event.target.value)}
                  />
                ) : tag.input === 'choice' ? (
                  <select
                    value={tags[tag.key] ?? existing[tag.key] ?? ''}
                    onChange={(event) => editTag(tag.key, event.target.value)}
                  >
                    {(tag.choices ?? []).map((choice) => (
                      <option key={choice.value} value={choice.value}>
                        {choice.label}
                      </option>
                    ))}
                    {/*
                      * Whatever the file already says, when it is not one of
                      * the values offered. A file tagged with a media kind
                      * this app has no name for must not have it quietly
                      * replaced by the first one on the list.
                      */}
                    {existing[tag.key] && !(tag.choices ?? []).some((choice) => choice.value === existing[tag.key]) ? (
                      <option value={existing[tag.key]}>{existing[tag.key]} (as the file has it)</option>
                    ) : null}
                  </select>
                ) : (
                  <input
                    type={tag.input === 'number' ? 'number' : 'text'}
                    inputMode={tag.input === 'number' ? 'numeric' : undefined}
                    value={tags[tag.key] ?? ''}
                    placeholder={existing[tag.key] ?? ''}
                    onChange={(event) => editTag(tag.key, event.target.value)}
                  />
                )}
              </label>
            ))}
            {showEpisodeFields ? null : (
              <button className="ghost block-add" onClick={() => setShowEpisodeFields(true)}>
                This is an episode — show series, season and episode
              </button>
            )}
            {/*
              The picture, above the tick that offers to replace it: "replace
              the artwork this file already has" is a much easier question to
              answer with the artwork in front of you.
            */}
            <ArtworkRow>
              <Artwork artwork={carried} label="What this file carries">
                {controls.copy || controls.paste ? (
                  <div className="artwork-controls">
                    {controls.copy ? (
                      <button className="ghost" onClick={() => void copyPictureOut()}>
                        Copy
                      </button>
                    ) : null}
                    {controls.paste ? (
                      <button className="ghost" onClick={() => void pasteFromClipboard()}>
                        Paste
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </Artwork>
              {/*
                * The second slot, which is what every other pane showing two
                * pictures means by it: what is there, and what would be
                * written. The object URL for it is `Artwork`'s to make and
                * revoke, as it is for the first — nothing here touches one.
                */}
              {pasted ? <Artwork artwork={pasted} label="What would be written" /> : null}
            </ArtworkRow>
            {pasteProblem ? <p className="metadata-problem">{pasteProblem}</p> : null}
            {/*
              * One box or the other, never both, and neither where the
              * container has nowhere to put a picture. "Replace the artwork
              * this file already has" is a sentence that means nothing
              * about a file with none, and "give this file artwork" is a
              * question already answered for a file that has some — and
              * both of them, on a Matroska file, offer to copy the whole
              * film and write nothing into it.
              */}
            {/*
              * What both notes below say about where a picture comes from,
              * and what neither of them says about what it costs.
              *
              * They used to describe the shipped ladder — the neighbours,
              * then online — which stopped being a fact about this app in
              * 0.8.10. The order is a list somebody sets, it can put Apple
              * first or leave the folder out of it altogether, and a note
              * naming an order is a sentence about somebody else's
              * configuration. So they name the list instead, which is the
              * thing that is true whatever is in it.
              *
              * And the second of them used to end "written into the header
              * where the file lies, without copying the film", which is
              * false for a film on another machine and for repairs written
              * anywhere but over the original: `tryArtworkOnly` refuses
              * both, and the ordinary remux takes it and copies the film.
              * That claim is not this box's to make in any case — the line
              * beside Save is `writeCost`, which asks the runner's own
              * question of these exact settings and answers it in the
              * runner's own words. One place saying what a write costs is
              * the arrangement; two, one of them guessing, is how they came
              * to disagree.
              */}
            {!canCarryArtwork ? null : hasArtwork ? (
              <>
                <label className="block-field block-inline">
                  <input
                    type="checkbox"
                    checked={replaceArtwork}
                    onChange={(event) => setReplaceArtwork(event.target.checked)}
                  />
                  <span>Replace the artwork this file already has</span>
                </label>
                <p className="block-note">
                  Left unticked, the picture this file carries is kept as it is. Ticked, it is given one
                  from the sources you ticked under Settings → Metadata, in the order you put them in.
                </p>
              </>
            ) : (
              <>
                <label className="block-field block-inline">
                  <input
                    type="checkbox"
                    checked={setArtwork}
                    onChange={(event) => setSetArtwork(event.target.checked)}
                  />
                  <span>Give this file artwork</span>
                </label>
                <p className="block-note">
                  This file carries no picture. Ticked, it is given one from the sources you ticked under
                  Settings → Metadata, in the order you put them in.
                </p>
              </>
            )}
            {/*
              * And the one correction both of those notes need once a
              * picture has been pasted in. Each of them describes the
              * ladder — the neighbours, then online — and neither is true
              * any more: the ladder is not asked at all for a file whose
              * edit already names a picture.
              */}
            {pasted ? (
              <p className="block-note">
                The picture pasted in above is the one that will be written. Nothing is looked for in the
                folder or online while it is there.
              </p>
            ) : null}
          </section>

          <section className="metadata-lookup">
            <h4 className="block-heading">Look it up</h4>
            <div className="metadata-search">
              <select
                value={kind}
                aria-label="Film or series"
                onChange={(event) => {
                  const next = event.target.value as TmdbKind
                  setKind(next)
                  if (next === 'tv') setShowEpisodeFields(true)
                }}
              >
                {(['movie', 'tv'] as TmdbKind[]).map((option) => (
                  <option key={option} value={option}>
                    {KIND_LABEL[option]}
                  </option>
                ))}
              </select>
              <input
                type="text"
                className="block-grow"
                aria-label="What to search for"
                value={query}
                placeholder={kind === 'tv' ? 'Breaking Bad' : 'Casino Royale'}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void lookItUp()
                }}
              />
              {kind === 'tv' ? (
                <>
                  <input
                    type="text"
                    className="metadata-number"
                    aria-label="Season"
                    value={season}
                    placeholder="S"
                    onChange={(event) => setSeason(event.target.value)}
                  />
                  <input
                    type="text"
                    className="metadata-number"
                    aria-label="Episode"
                    value={episodeNumber}
                    placeholder="E"
                    onChange={(event) => setEpisodeNumber(event.target.value)}
                  />
                </>
              ) : null}
              <input
                type="text"
                className="metadata-year"
                aria-label="Year"
                value={year}
                placeholder="Year"
                onChange={(event) => setYear(event.target.value)}
              />
              <button
                onClick={() => void lookItUp()}
                disabled={!canAsk || lookup.state === 'looking'}
                title={whyNoSearch}
              >
                {lookup.state === 'looking' ? 'Looking…' : 'Search'}
              </button>
            </div>

            {lookup.state === 'failed' ? <p className="metadata-problem">{lookup.message}</p> : null}
            {lookup.state === 'found' ? (
              <>
                <p className="block-note">
                  {lookup.matches.some((match) => match.pathMatch) ? (
                    <>
                      <strong>{lookup.provider.name}</strong> identified this file by where it is, so this is
                      not a guess at the name.
                    </>
                  ) : (
                    <>Answered by {lookup.provider.name}, matching on the title rather than on the file.</>
                  )}
                </p>
                <ul className="metadata-matches">
                  {lookup.matches.slice(0, 8).map((match) => (
                    <li key={`${match.provider}-${match.kind}-${match.id}`}>
                      <button onClick={() => void take(match)}>
                        <span className="metadata-match-title">
                          {match.title} {match.year ? <span className="muted">({match.year})</span> : null}
                        </span>
                        <span className="metadata-match-overview">{match.overview || 'No summary.'}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            <p className="block-note">
              {kind === 'tv'
                ? wantsEpisode
                  ? `Pick the series and this writes season ${season} episode ${episodeNumber} — its own name and air date, with the series in its own field.`
                  : 'Fill in a season and an episode to write that episode. Left empty, picking a series writes the series itself.'
                : null}
            </p>
            <p className="block-note">
              {whyNoSearch ??
                'Radarr and Sonarr, where they are ticked in the naming list under Settings → Metadata, are told the file’s path — that is how they know which film it is. themoviedb.org and TheTVDB, where they are ticked, are sent the title you searched for and nothing else about the file.'}
            </p>
            {creditTvdb ? <TvdbCredit /> : null}
          </section>

          <section className="metadata-tracks">
            <h4 className="block-heading">Tracks</h4>
            <p className="block-note">
              Exactly one audio track, and at most one subtitle track, should play without being chosen.
            </p>
            <table className="metadata-track-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Track</th>
                  <th>Name</th>
                  <th>Language</th>
                  <th>Plays by default</th>
                  <th>Forced</th>
                  <th aria-label="Remove" />
                </tr>
              </thead>
              <tbody>
                {file.streams
                  .filter((stream) => stream.kind === 'audio' || stream.kind === 'subtitle' || stream.kind === 'video')
                  .map((stream) => {
                    const going = tracks[stream.index]?.remove === true
                    const keep = whyKeepTrack(file, edit, stream.index)
                    return (
                    <tr key={stream.index} className={going ? 'track-removed' : undefined}>
                      <td className="mono">{stream.index}</td>
                      <td>
                        {stream.kind} · <span className="mono">{stream.codec}</span>
                      </td>
                      <td>
                        <input
                          type="text"
                          aria-label={`Name of track ${stream.index}`}
                          disabled={going}
                          value={valueFor(stream.index, 'title', stream.title ?? '') ?? ''}
                          onChange={(event) => setTrack(stream.index, { title: event.target.value })}
                        />
                      </td>
                      <td>
                        <LanguagePicker
                          label={`Language of track ${stream.index}`}
                          disabled={going}
                          preferred={settings.preferredLanguages}
                          value={valueFor(stream.index, 'language', stream.language) ?? ''}
                          onChange={(language) => setTrack(stream.index, { language })}
                        />
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Track ${stream.index} plays by default`}
                          disabled={going}
                          checked={valueFor(stream.index, 'default', stream.disposition.default) ?? false}
                          onChange={(event) => setTrack(stream.index, { default: event.target.checked })}
                        />
                      </td>
                      <td>
                        {stream.kind === 'subtitle' ? (
                          <input
                            type="checkbox"
                            aria-label={`Track ${stream.index} is forced`}
                            disabled={going}
                            checked={valueFor(stream.index, 'forced', stream.disposition.forced) ?? false}
                            onChange={(event) => setTrack(stream.index, { forced: event.target.checked })}
                          />
                        ) : null}
                      </td>
                      <td className="track-remove-cell">
                        <button
                          type="button"
                          className={`track-remove${going ? ' is-removing' : ''}`}
                          // The reason it cannot go is the tooltip, so a
                          // disabled button is never a mystery.
                          title={
                            keep && !going
                              ? keep
                              : going
                                ? `Keep track ${stream.index} after all`
                                : `Remove track ${stream.index} from the file`
                          }
                          aria-label={
                            going ? `Keep track ${stream.index}` : `Remove track ${stream.index}`
                          }
                          aria-pressed={going}
                          disabled={keep !== undefined && !going}
                          onClick={() => toggleRemoval(stream.index)}
                        >
                          {going ? <UndoIcon /> : <TrashIcon />}
                        </button>
                      </td>
                    </tr>
                    )
                  })}
              </tbody>
            </table>
          </section>

          <section className="metadata-preview">
            <h4 className="block-heading">What this will do</h4>
            {intent ? (
              <p className="block-note">{intent.note}</p>
            ) : worthDoing ? (
              <>
                {/*
                 * Two offers, because they are genuinely different jobs. The
                 * first writes what you typed, usually without copying the
                 * file. The second repairs the file as well — and what it
                 * wants to do may change once the first has been written,
                 * since a language tag is often the fact the rest is decided
                 * from. Hence the order: the cheap, certain one first.
                 */}
                <h5 className="block-subheading">Save this alone</h5>
                <ul>
                  {alone.plan.actions.map((action) => (
                    <li key={action.label}>{action.label}</li>
                  ))}
                </ul>
                <p className="block-note">{aloneCost}</p>

                <h5 className="block-subheading">Save and repair</h5>
                <ul>
                  {preview.plan.actions.map((action) => (
                    <li key={action.label}>{action.label}</li>
                  ))}
                </ul>
                <p className="block-note">{wholeCost}</p>
                {preview.plan.requiresTranscode ? (
                  <p className="metadata-problem">
                    This file also needs its video re-encoded, which a safe remux will not do — so it would be
                    skipped. Repair it with Force transcode first, then come back.
                  </p>
                ) : null}
              </>
            ) : (
              <p className="block-note">
                Nothing yet. What is here matches what the file already says.
              </p>
            )}
          </section>
        </div>

        <div className="about-actions">
          <span className="spacer" />
          <button ref={closeButton} onClick={onClose}>
            Cancel
          </button>
          {intent ? (
            /*
             * No `worthDoing` guard. That asks whether the edit differs from
             * what the file already says, which is the right question when the
             * answer is a write to that file. Here the answer is a conversion
             * somewhere else, and confirming what an arrival already says is
             * a real thing to want to do.
             */
            <button className="primary" onClick={() => apply(false)}>
              {intent.label}
            </button>
          ) : (
            <>
              <button disabled={!worthDoing} onClick={() => apply(false)}>
                Save and repair
              </button>
              <button className="primary" disabled={!worthDoing} onClick={() => apply(true)}>
                Save this alone
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
