/**
 * What a track change says, in the words every surface uses to say it.
 *
 * A `TrackPlanChange` is read in six places that all have to enumerate its
 * fields: the shared report, the job log, the facet chips, the edit-only
 * plan's summary line, the repair that announces the metadata pass, and the
 * repair that withdraws a subtitle default MP4 will not honour. Each of them
 * had its own list, and the lists had drifted — the report never
 * mentioned a track's name or its retiming, the facets never counted a
 * hearing-impaired flag, and the repair that writes the flags would not say
 * it was writing one.
 *
 * That drift is not carelessness. It is what happens when a field is added
 * to a type and nothing makes the places that describe it fail to compile,
 * which is exactly how `setHearingImpaired` came to be written into a file
 * by a plan that could not say it was writing it.
 *
 * So the fields are enumerated once, here, and the enumeration is typed as
 * `Record<keyof TrackPlanChange, …>` for the same reason `PLAN_FIELDS` in
 * `mp4-tags.ts` is: adding a field to the type and not classifying it here
 * does not compile. Classifying it as something the change *writes* then
 * forces it into the two tables below as well, because both are keyed on
 * the writing fields. The next field is therefore three compile errors
 * rather than four silent omissions.
 */

import type { TrackPlanChange } from '../types.js'

/**
 * Every field of a track change, and whether it says *what* to change or
 * *which track* to change.
 *
 * `reason` is addressing in the sense meant here — it is the sentence the
 * change carries about itself, not an instruction to the muxer — and it is
 * printed beside the phrases rather than among them.
 */
const TRACK_CHANGE_FIELDS = {
  streamIndex: 'addresses',
  kind: 'addresses',
  reason: 'addresses',
  setLanguage: 'writes',
  setTitle: 'writes',
  setDefault: 'writes',
  setForced: 'writes',
  setHearingImpaired: 'writes',
  drop: 'writes',
  convertSubtitleTo: 'writes',
  resync: 'writes'
} as const satisfies Record<keyof TrackPlanChange, 'addresses' | 'writes'>

/** The fields that are an instruction rather than an address. */
export type TrackChangeField = {
  [K in keyof typeof TRACK_CHANGE_FIELDS]: (typeof TRACK_CHANGE_FIELDS)[K] extends 'writes' ? K : never
}[keyof typeof TRACK_CHANGE_FIELDS]

const WRITING_FIELDS = (Object.keys(TRACK_CHANGE_FIELDS) as (keyof typeof TRACK_CHANGE_FIELDS)[]).filter(
  (field): field is TrackChangeField => TRACK_CHANGE_FIELDS[field] === 'writes'
)

/**
 * The kinds of work a change can ask for, as the summary lines count them.
 *
 * Coarser than the fields on purpose: "two default/forced flags" is what a
 * person wants to read, and a change that sets a default and a forced flag
 * at once is one flag fix rather than two.
 */
export type TrackChangeCategory = 'dropped' | 'languages' | 'names' | 'flags' | 'rewrites'

const FIELD_CATEGORY: Record<TrackChangeField, TrackChangeCategory> = {
  setLanguage: 'languages',
  setTitle: 'names',
  setDefault: 'flags',
  setForced: 'flags',
  setHearingImpaired: 'flags',
  drop: 'dropped',
  convertSubtitleTo: 'rewrites',
  resync: 'rewrites'
}

/**
 * One phrase per instruction, or nothing where the change is silent on it.
 *
 * A name tests for the field being present rather than for it being
 * truthy, because an empty name is a real instruction — it clears a name
 * somebody wants gone — and the same is true of the three flags, where
 * `false` is as much an instruction as `true`.
 */
const FIELD_PHRASE: Record<TrackChangeField, (change: TrackPlanChange) => string | undefined> = {
  setLanguage: (change) => (change.setLanguage ? `language -> ${change.setLanguage}` : undefined),
  setTitle: (change) =>
    change.setTitle !== undefined ? `name -> ${change.setTitle === '' ? '(cleared)' : change.setTitle}` : undefined,
  setDefault: (change) => (change.setDefault != null ? `default -> ${change.setDefault}` : undefined),
  setForced: (change) => (change.setForced != null ? `forced -> ${change.setForced}` : undefined),
  setHearingImpaired: (change) =>
    change.setHearingImpaired != null ? `hearing impaired -> ${change.setHearingImpaired}` : undefined,
  drop: (change) => (change.drop ? 'dropped' : undefined),
  convertSubtitleTo: (change) => (change.convertSubtitleTo ? `converted to ${change.convertSubtitleTo}` : undefined),
  resync: (change) => (change.resync ? 'retimed against the audio' : undefined)
}

/**
 * The instructions this change actually carries.
 *
 * Decided by asking each field's phrase whether it has anything to say,
 * rather than by a second set of presence tests: `setTitle: ''` and
 * `setForced: false` are instructions and `drop: false` is not, and two
 * copies of that distinction would eventually disagree.
 */
export function writingFieldsOf(change: TrackPlanChange): TrackChangeField[] {
  return WRITING_FIELDS.filter((field) => FIELD_PHRASE[field](change) !== undefined)
}

/** What this change does, in phrases; empty when it asks for nothing. */
export function trackChangePhrases(change: TrackPlanChange): string[] {
  return WRITING_FIELDS.map((field) => FIELD_PHRASE[field](change)).filter((phrase): phrase is string => phrase != null)
}

/** The kinds of work this change asks for, each counted once. */
export function trackChangeCategories(change: TrackPlanChange): Set<TrackChangeCategory> {
  return new Set(writingFieldsOf(change).map((field) => FIELD_CATEGORY[field]))
}

/** How many changes ask for each kind of work. */
export function tallyTrackChanges(changes: readonly TrackPlanChange[]): Record<TrackChangeCategory, number> {
  const tally: Record<TrackChangeCategory, number> = {
    dropped: 0,
    languages: 0,
    names: 0,
    flags: 0,
    rewrites: 0
  }
  for (const change of changes) {
    for (const category of trackChangeCategories(change)) tally[category]++
  }
  return tally
}
