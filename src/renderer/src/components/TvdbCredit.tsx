/**
 * TheTVDB's attribution, written once and shown wherever its answers are.
 *
 * **This is a licence term and not decoration.** TheTVDB's terms, recorded in
 * `docs/reference/thetvdb-v4-api.md`, say that attribution with a direct link
 * to TheTVDB.com must be displayed to end users viewing metadata from their
 * API. They then permit a command line product or a development library to
 * put it on an about or readme page instead — and a concession written for
 * those two is what settles the question for this one: a program with a
 * window does not get it. Shipping TheTVDB as a source without this on the
 * screens that show its answers is shipping it outside its licence.
 *
 * It is one component rather than four copies for the obvious reason: four
 * copies are how three of them come to be deleted by somebody tidying up, and
 * the deletion would look like a cleanup rather than like a licence breach.
 *
 * **What decides whether it is shown is where the answer on screen came
 * from, and never a setting.** Unticking TheTVDB in the naming list stops it
 * being asked about the next file; it does not unsay the series name already
 * in an Arrivals row or already written into a tag field, and the credit for
 * that is still owed. So every caller passes the matches it is displaying and
 * `creditsTvdb` reads the provider off them. That predicate lives in
 * `@shared/metadata/credit.js` rather than here: it is a question about where
 * a match came from, which is that folder's subject, and a predicate standing
 * behind a licence term is worth testing without a DOM. Settings is the one
 * exception and the one screen that displays no metadata at all: there it
 * hangs off the naming list, because there is no match on that screen to ask.
 *
 * The link is a plain anchor with `target="_blank"`, which is both the house
 * pattern — `AboutDialog` and `WhatsNewDialog` are written identically — and
 * the documented front door of `tauri-plugin-opener`. `init()` builds with
 * `open_js_links_on_click` true, which injects a click handler that catches
 * exactly this shape and invokes `open_url`; that is why
 * `src-tauri/capabilities/default.json` grants `opener:allow-open-url` with
 * nothing in the renderer calling it by hand.
 */

/**
 * The line itself.
 *
 * `className` is the only thing that varies: Settings writes its paragraphs
 * as `section-hint` and the three dialogs as `block-note`, and the credit has
 * to read as the rest of the screen rather than as a banner, or it is the
 * first thing somebody asks to have removed.
 */
export default function TvdbCredit({ className = 'block-note' }: { className?: string }): React.JSX.Element {
  return (
    <p className={className}>
      Series and episode information is provided by{' '}
      <a href="https://thetvdb.com" target="_blank" rel="noreferrer">
        TheTVDB.com
      </a>
      . Please consider adding missing information or subscribing.
    </p>
  )
}
