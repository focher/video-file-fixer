/**
 * A file whose name is not the one the Output pattern asks for.
 *
 * This is the only check about the file rather than what is inside it, and it
 * exists because the repair that fixes it was already there and unreachable.
 * A repair run against a file with nothing else wrong has always renamed it to
 * match the pattern — not a byte is copied, the name is simply changed — but
 * nothing ever *said* so, so such a file sat in Passed, nobody had a reason to
 * queue it, and the rename never happened. The capability was complete except
 * for anybody being told about it.
 *
 * Only where a rename would actually happen:
 *
 *   - A pattern has to be set. Empty is the default, and it means "leave names
 *     alone" rather than "every file is wrongly named".
 *   - The pattern has to be fillable from what the file says. A file that has
 *     nothing for {title} keeps its name — see `nameFor`.
 *
 * That second one used to end the matter, and it was the wrong end. A file
 * with no title tag is not a file the pattern has no opinion about; it is a
 * file the pattern is *waiting* on, and what it is waiting for is one search.
 * Saying nothing left the person to work that out, open Identify, search, pick
 * and apply, and then queue the file a second time to get the rename that the
 * first run had been one lookup away from. So an unfillable pattern now says
 * so — `naming-needs-lookup` — and the repair that answers it has the file
 * identified before the job is queued, which makes it one repair again.
 *
 * It used to want a third thing: that repaired files replace their originals.
 * The reasoning was that writing beside the original, or into a folder of its
 * own, leaves the original's name alone by design, and that reporting the
 * source as misnamed would be offering a repair that does not rename it — the
 * only way to get the name being a full copy of the film to a second file.
 *
 * The flaw in that is `rename-to-pattern`, which asks for no strategy. A file
 * whose name is the only thing wrong is renamed *where it lies*; there is no
 * second file for `outputPlacement` to have an opinion about, because nothing
 * is written at all. So the rule stood down for everybody whose repairs go
 * beside the original or into an output folder: the pattern was set, the
 * check was switched on, every file passed, and no file was ever renamed.
 * Where the setting does still matter is a file being rewritten anyway — that
 * one's repaired copy carries the pattern's name wherever it is written, and
 * the source keeps its own, which is the same thing that happens to every
 * other finding when the original is left alone.
 *
 * The extension counts as part of the name. Writing an MP4 as `.m4v` is the
 * same rename by the same rules, and the runner performs it in the same step.
 */

import type { Finding } from '../../../types.js'
import type { CheckModule } from '../framework.js'
import { explainProblem, nameFor, templateFor, type NamingProblem } from '../../naming.js'
import { askFor, isAskable } from '../../bulk-metadata.js'
import { guessedTags, kindOf } from '../../auto-metadata.js'
import { tagsOf } from '../../metadata.js'
import { extensionForName } from '../../output.js'

export const namingMismatch: CheckModule = {
  id: 'check.naming-mismatch',
  title: 'Name does not match the pattern',
  summary: 'Files whose names do not match the Output naming pattern',
  whatItDoes:
    'Reports a file whose name is not the one your naming pattern asks for, so it can be put right. The fix ' +
    'is a rename and nothing else: no part of the file is read, copied or rewritten, and it takes no longer ' +
    'than renaming it in Finder or Explorer would.',
  howItWorks:
    'The pattern under Settings → Output is filled in from what the file says about itself — its title, its ' +
    'series, its season and episode — and the result is compared with the name the file has. It is raised ' +
    'when there is a pattern to compare against and every field in it has something behind it. When a ' +
    'field has nothing behind it — the file does not say what it is — that is reported instead, and the ' +
    'repair looks it up before it renames. Where ' +
    'repaired files are written does not come into it: a rename copies nothing and makes no second file, ' +
    'so it happens where the file already is.',
  ifDisabled:
    'Files keep whatever names they have, and are reported as having nothing to do. A repair run for some ' +
    'other reason still renames them.',
  raises: ['naming-mismatch', 'naming-needs-lookup'],

  run({ file, settings, state }) {
    const tags = tagsOf(file)
    const template = templateFor(
      { movie: settings.movieTemplate, episode: settings.episodeTemplate },
      tags,
      file.fileName
    )
    if (template.trim() === '') return {}

    const dot = file.fileName.lastIndexOf('.')
    const extension = dot > 0 ? file.fileName.slice(dot) : ''
    const stem = dot > 0 ? file.fileName.slice(0, dot) : file.fileName
    /*
     * A pattern that cannot be filled in is not a complaint about the stem —
     * `nameFor` hands back the name the file had and says why — but it is not
     * a reason to say nothing either. The extension is part of the name, and
     * a file whose stem has to stay as it is can still be the wrong kind of
     * MP4. What decides this is the comparison below: anything that comes out
     * the same as the name on disk is not a rename, whatever the reason.
     */
    const named = nameFor(template, tags, stem)

    /*
     * The container the file will actually be in — which is its own unless
     * something has decided to rewrap it.
     *
     * Not `state.targetContainer` on its own. That starts as the setting and
     * stays there for a file nothing is rewrapping, so an MKV being left as an
     * MKV still reads as "headed for MP4". Renaming it `.mp4` on the strength
     * of that would put an MP4 extension on a Matroska file: the rename does
     * not convert anything, and every player that trusts the extension would
     * then be lied to. `containerChange` is the one signal that says the file
     * really is being rewritten into the other container.
     *
     * The extension can still change without a container change — an `.m4v`
     * written as `.mp4` because Output says so — and that is `extensionForName`
     * reading the setting. MP4 and M4V are the same container, so that rename
     * tells the truth.
     */
    const container = state.containerChange
      ? state.targetContainer
      : file.container === 'matroska'
        ? 'mkv'
        : file.container === 'mp4'
          ? 'mp4'
          : // Anything else is a container we do not write, so there is no
            // extension of ours to compare against and nothing is claimed.
            undefined
    if (container === undefined) return {}

    /**
     * Whether a lookup has anything to offer this file.
     *
     * Three things have to hold, and the third is the one that keeps this from
     * being a row against half a library:
     *
     *   - The pattern is unfillable for the one reason a lookup can mend. A
     *     misspelled token is not fixed by knowing what the film is, and a
     *     pattern that sanitises away to nothing is a pattern to change.
     *   - The file name poses a question at all. `video1.mp4` has asked
     *     nothing, and a search on it would answer something.
     *   - The name would come out different. What the file name suggests is
     *     not what a database would say, but it is close enough to answer
     *     "would this change anything": a file already called
     *     `Example (2020).mp4` under `{title} ({year})` is one the search
     *     arrives back at, and a row for it would be telling somebody their
     *     correctly named library needs work. Where the guess cannot fill the
     *     pattern either — an episode whose own name nothing but a database
     *     knows — the lookup is exactly what is missing, so that counts as a
     *     difference.
     */
    function lookupWanted(): boolean {
      if (named.problem?.kind !== 'empty') return false
      const asked = askFor(file, kindOf(file))
      if (!isAskable(asked)) return false
      const guessed = nameFor(template, { ...tags, ...guessedTags(asked) }, stem)
      return guessed.problem !== undefined || guessed.stem !== stem
    }

    const wanted = `${named.stem}${extensionForName(extension, container, settings)}`

    /*
     * The pattern is sound and the file is the gap.
     *
     * `empty` is the one problem a lookup can close: every token is a real
     * token, and one of them has nothing behind it. The others cannot be — a
     * pattern with a misspelled token is not fixed by knowing what the film
     * is, and a pattern that sanitises down to nothing is a pattern to change.
     * So only this one is offered, and only when there is something in the
     * name to search on; a file called `video1.mp4` has posed no question.
     *
     * It is `info` rather than a warning, and the reason is the size of the
     * population. A library of correctly named films that carry no tags of
     * their own is an ordinary library, not a library of two thousand faults,
     * and turning every one of those rows amber would say the opposite. What
     * it does do is put the file in Fixable — see `fileStatus` — because a
     * repair genuinely would change it, and a row nobody can act on is the
     * other way of saying nothing.
     */
    const lookupFinding = lookupWanted() ? needsLookupFinding(named.problem) : undefined

    if (wanted === file.fileName) {
      return lookupFinding ? { signals: { needsLookup: true }, findings: [lookupFinding] } : {}
    }

    return {
      signals: { rename: { from: file.fileName, to: wanted }, needsLookup: lookupFinding !== undefined },
      findings: [
        // Before the rename it is waiting on: the order the two will happen in.
        ...(lookupFinding ? [lookupFinding] : []),
        {
          code: 'naming-mismatch',
          severity: 'warning',
          remedy: 'lossless',
          title: named.problem ? 'Extension does not match your settings' : 'Name does not match your pattern',
          detail:
            (named.problem
              ? `This file would be written as “${wanted}”. ${explainProblem(named.problem)} ` +
                'The extension is settled separately, under Output, and that is what differs here. '
              : `Your pattern would call this file “${wanted}”. `) +
            'Renaming costs nothing — no part of the file is read or written, only its name changes — and ' +
            'it is what Plex matches on, so a file named the way you asked is one Plex identifies without ' +
            'being told.'
        }
      ]
    }
  }
}

/**
 * The row a file gets while it is waiting to be identified.
 *
 * `info` rather than a warning, and the reason is the size of the population.
 * A library of films that carry no tags of their own is an ordinary library,
 * not a library of two thousand faults, and turning every one of those rows
 * amber would say the opposite. What it does do is put the file in Fixable —
 * see `fileStatus` — because a repair genuinely would change it, and a row
 * nobody can act on is the other way of saying nothing.
 */
function needsLookupFinding(problem: NamingProblem | undefined): Finding {
  const token = problem?.kind === 'empty' ? problem.token : 'title'
  return {
    code: 'naming-needs-lookup',
    severity: 'info',
    remedy: 'lossless',
    title: 'This file does not say what it is, so it cannot be named',
    detail:
      `Your pattern asks for {${token}}, and the file carries nothing for it. Repairing it looks the file ` +
      'up first, writes in what it finds, and then renames it — all in the one pass, and only when the ' +
      'answer is not in doubt. Where it is in doubt, nothing is written and the job says what it found and ' +
      'why it stopped, for Edit metadata to settle.'
  }
}
