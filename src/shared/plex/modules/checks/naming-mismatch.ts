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
 *     nothing for {title} keeps its name — see `nameFor` — so there is nothing
 *     to report and nothing to offer.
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

import type { CheckModule } from '../framework.js'
import { explainProblem, nameFor, templateFor } from '../../naming.js'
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
    'when there is a pattern to compare against and every field in it has something behind it. Where ' +
    'repaired files are written does not come into it: a rename copies nothing and makes no second file, ' +
    'so it happens where the file already is.',
  ifDisabled:
    'Files keep whatever names they have, and are reported as having nothing to do. A repair run for some ' +
    'other reason still renames them.',
  raises: ['naming-mismatch'],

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

    const wanted = `${named.stem}${extensionForName(extension, container, settings)}`
    if (wanted === file.fileName) return {}

    return {
      signals: { rename: { from: file.fileName, to: wanted } },
      findings: [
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
