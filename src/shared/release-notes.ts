/**
 * What changed, told once — the first time a version runs.
 *
 * The notes on the releases page are written for someone deciding whether to
 * update. These are for someone who already has: shorter, and only the part
 * that changes what they see. Each release links out to its full notes.
 *
 * Kept here rather than fetched, so the app can say what it is without a
 * network call, and so the text ships with the build it describes — a copy
 * downloaded in a year still explains itself.
 *
 * Adding a release means adding an entry here, newest first, in the same
 * commit as the version bump. A test fails if the version in package.json has
 * no entry, which is the reminder.
 */

import { RELEASES_URL } from './about.js'

export interface ReleaseChange {
  /** A heading that says what changed, not what area it was in. */
  title: string
  /** One short paragraph. The rest is on the releases page. */
  body: string
}

export interface ReleaseNote {
  /** Plain `x.y.z`, matching the version the app reports. */
  version: string
  /** The line under the version: what this release is about. */
  headline: string
  changes: ReleaseChange[]
}

/** Newest first. */
export const RELEASE_NOTES: ReleaseNote[] = [
  {
    version: '1.0.4',
    headline:
      'The artwork inside your files is now actually drawn. It was being read and then blocked, so every picture showed as its caption.',
    changes: [
      {
        title: 'Embedded artwork appears on screen',
        body:
          'Open a file that carries a poster and the space for it held only the words \u201cArtwork in this ' +
          'file\u201d. The picture had been found and read correctly; the app\u2019s own security policy, which ' +
          'lists where images may come from, left out the kind of address the app draws artwork from, so the ' +
          'window refused it and showed the description instead. That address is now allowed, for pictures ' +
          'and nothing else. It applies wherever artwork is shown: Library, the metadata screens and Arrivals.'
      },
      {
        title: 'MKV covers are read too',
        body:
          'Only the MP4 family was ever looked inside for a picture. An MKV keeps its cover as an attachment, ' +
          'usually named cover.jpg, and was always shown as having none. Those are now found as well, ' +
          'reading only the cover and not the fonts stored beside it, so it stays quick over a network share.'
      }
    ]
  },
  {
    version: '1.0.3',
    headline:
      'Converting Dolby Vision profile 5 has been refused on every machine since the rename, because of a typo in the check that decides whether it can run.',
    changes: [
      {
        title: 'Profile 5 can be converted again',
        body:
          'Before it offers the conversion, the app proves it can run: it builds a Vulkan device, pushes a test ' +
          'frame through the real filter chain, and believes the result rather than a list of features. The ' +
          'device is created under a name and the filter then asks for it by that name, and the rename in ' +
          '0.4.0 rewrote the old product name in both lines and hyphenated one of them. ffmpeg refuses the ' +
          'whole run when the two differ \u2014 before it has even opened its input \u2014 and the check read that as ' +
          '\u201cthis ffmpeg cannot do it\u201d. So it said no on every machine and every platform for a month, ' +
          'whatever the build and the graphics card could actually do. The name is now written once and used ' +
          'in all three places that need it, which is the only shape that cannot drift again.'
      },
      {
        title: 'And if it still says no, it now says why',
        body:
          'This survived a month because the check threw away what ffmpeg told it. \u201cThis ffmpeg has no working ' +
          'libplacebo\u201d is a true and ordinary sentence on a machine with no Vulkan driver, and it was the same ' +
          'sentence when the check itself was at fault \u2014 nothing on screen could tell the two apart. What the ' +
          'test run printed is now kept and shown: under the setting in Settings \u2192 Rules, in the message when ' +
          'a repair is refused, and in the diagnostics report, which did not mention libplacebo at all.'
      }
    ]
  },
  {
    version: '1.0.2',
    headline:
      'Asked for MP4, a soundtrack the container cannot hold is re-encoded rather than sending the whole film back to MKV \u2014 and every working file now goes to your temp folder.',
    changes: [
      {
        title: 'MP4 wins over a track it cannot hold',
        body:
          'The container check used to yield. One audio track MP4 has nowhere to put \u2014 TrueHD, DTS-HD MA ' +
          '\u2014 and the whole file stayed MKV so the track would survive. That protected the archive and lost ' +
          'the argument this app exists to win: MKV with a TrueHD track is the combination a remote Plex ' +
          'client is least able to direct play, so the file was being kept pristine and unplayable. Asked ' +
          'for MP4, the track is now re-encoded as AAC in place of itself, keeping its language, its name ' +
          'and its position. The lossless original does not survive, and that is said in the finding, in ' +
          'the action and on the settings card rather than left to be discovered. Set Target container to ' +
          'MKV and none of it happens \u2014 that setting is still the last word.'
      },
      {
        title: 'Radarr and Sonarr can be asked about a real library again',
        body:
          'Every reply from the network was capped at eight megabytes, a number chosen when the only ' +
          'replies were subtitles. Radarr answers \u201cwhat is in your library\u201d with the whole library in one ' +
          'document, which past about three thousand films is more than that \u2014 so identifying a file by ' +
          'its path failed, fell through to a slower route that happened to work, and nothing looked ' +
          'broken. Those two calls now have a ceiling of their own, the size is checked as the reply ' +
          'arrives rather than after it is all in memory, and replies are compressed in transit.'
      },
      {
        title: 'Every working file goes to your temp folder',
        body:
          'Three places were still writing their working files somewhere else: an arrival staged its ' +
          'conversion under the library root, the subtitle workshop wrote its cue files and its extracted ' +
          'audio beside your film, and with no temp folder configured the Dolby Vision conversion fell ' +
          'back to the folder the film was read from. On a network share that last one is tens of ' +
          'gigabytes over SMB into the one place the app promises never to write. One rule now: the temp ' +
          'folder when there is one, the destination folder when there is not, the source folder never. ' +
          'Arrivals included \u2014 a file is converted, read back and judged in the temp folder, and only a ' +
          'copy that has passed is moved into the library.'
      },
      {
        title: 'An arrival says where it is going, before it goes',
        body:
          'Arrivals has a Destination column. It names the folder from the moment the match is accepted ' +
          '\u2014 before the conversion runs, not after it \u2014 because a film aimed at the series root, or ' +
          'either aimed at a volume you did not mean, is a thing to catch while it is still a plan. The ' +
          'whole path is in the tooltip, and opening the row spells it out.'
      },
      {
        title: 'A series folder that already exists wins',
        body:
          'If a show\u2019s folder is already there and keeps every episode loose in it \u2014 no Season 01, no ' +
          'Specials \u2014 a new arrival joins them rather than starting a season folder beside them. Plex ' +
          'reads either layout, so nothing stopped working before; what it produced was a library half ' +
          'one thing and half the other, which is a job by hand to undo.'
      },
      {
        title: 'Thai subtitles were being given half a line',
        body:
          'Thai was grouped with Chinese, Japanese and Korean as a \u201cwide\u201d script and held to half the ' +
          'usual characters per line. Thai letters are not wide; they are narrow and written without ' +
          'spaces, which is a different problem with a different answer. Lines are now measured by width ' +
          'and broken by whether the script uses spaces, as two separate questions, and a break is never ' +
          'put between a letter and the mark sitting on it.'
      },
      {
        title: 'A Report-only file is no longer counted as given a picture',
        body:
          'An artwork run counted a file set to Report only among the ones it had given a picture to. It ' +
          'had not \u2014 Report only means look and do not touch, and the file was correctly left alone. Only ' +
          'the tally was wrong, which is the worst place for it to be: the number is the whole reason to ' +
          'read the summary. Such a file is now reported as what it is.'
      },
      {
        title: 'Leftovers from an interrupted run are cleared again',
        body:
          'A scan recognised every abandoned working file it walked past and removed none of them \u2014 the ' +
          'sweep existed and nothing called it, which has been true since the app moved to its current ' +
          'framework. It is wired up again, and the staged artwork files an interrupted run used to leave ' +
          'hidden beside your films are now remembered and swept at the next launch.'
      }
    ]
  },
  {
    version: '1.0.1',
    headline:
      'A Dolby Vision conversion wrote its working file to the folder your film came from, which on a network share meant it produced nothing at all.',
    changes: [
      {
        title: 'The Dolby Vision working file goes to your temp folder again',
        body:
          'Converting profile 7 to 8.1 writes the picture out as its own file first, about the size of the ' +
          'film\u2019s video track. That belongs on a fast local disk, and 0.8.15 accidentally moved it: the ' +
          'conversion was taking its folder from the decision about whether to *stage the finished file* in ' +
          'the temp folder, and that decision correctly says no when the temp folder is on the same disk the ' +
          'film is going to. Reading that as \u201cthere is no temp folder\u201d sent the working file to the folder ' +
          'the original was in instead \u2014 which for a watch folder is a network share, so the app wrote tens ' +
          'of gigabytes across the network into the one place it promises never to write, and the ' +
          'conversion came back empty after seventeen minutes. The two are different questions now: a file ' +
          'that is written, read once and deleted uses the temp folder whenever there is one, whatever disk ' +
          'the film is going to.'
      },
      {
        title: 'A conversion that comes back empty now says what it saw',
        body:
          'If both programs report success and no file appears, the message used to be only that this had ' +
          'happened \u2014 the branch for a program that *failed* printed what it wrote to its error output, and ' +
          'this one did not. It was the hardest of the outcomes to work out and the one with no evidence ' +
          'attached. It now carries what the programs printed and the path it was writing to.'
      }
    ]
  },
  {
    version: '1.0.0',
    headline:
      'The app updates itself from the releases page, and will not do it while a repair is in flight.',
    changes: [
      {
        title: 'It can update itself now',
        body:
          'It asks the releases page whether there is anything newer, once, when it starts, and puts what ' +
          'it found in About \u2014 the version on offer, or that this is the newest release, or why the check ' +
          'could not be made. That last one is deliberate: an updater that silently never finds anything ' +
          'looks exactly like one that is working, and being able to tell those apart is the reason this is ' +
          'on a screen rather than in a log. Nothing pops up and nothing polls in the background. The ' +
          'download is checked against this build\u2019s signing key before it is installed, as it always was ' +
          '\u2014 the signing and publishing have been running since long before anything asked for them.'
      },
      {
        title: 'It will not restart out from under a repair',
        body:
          'Installing replaces the program and restarts it, and a repair in flight has moved your original ' +
          'aside and is writing a copy into the scratch folder. The original goes back only if that job ' +
          'either finishes or fails cleanly, so ending it in between would leave the film under a temporary ' +
          'name in a folder you did not choose. Install is refused while a repair is running or waiting, and ' +
          'while an arrival is converting, checking or being placed \u2014 and the button says which of those ' +
          'it is waiting for rather than simply going grey.'
      },
      {
        title: 'One point zero',
        body:
          'No behaviour rides on the number. It is the same application it was yesterday, with the last ' +
          'thing it could not do for itself \u2014 fetch its own next version \u2014 now done.'
      }
    ]
  },
  {
    version: '0.8.16',
    headline:
      'The diagnostics report no longer erases itself: a night of watching a folder used to push the whole day out of it, and it now says what is on the arrivals conveyor.',
    changes: [
      {
        title: 'A night of watching a folder stopped erasing the report',
        body:
          'A watch folder is polled every thirty seconds, and each round wrote eight lines into the running ' +
          'account the diagnostics report is built from. A machine left on overnight wrote 113,804 of them, ' +
          'kept four thousand, and printed twelve hundred \u2014 seventy-five minutes of nothing but that poll. ' +
          'The library scan, every repair and every error of the preceding twelve hours had been pushed out ' +
          'of the one document you would send to ask about them. A line that keeps repeating now folds into ' +
          'the line it repeats, saying how many times and since when, so twelve hours of idle polling costs ' +
          'eight lines instead of all of them. It stops folding the moment anything else is happening, which ' +
          'is when the full history is worth having, and a failure never folds at all.'
      },
      {
        title: 'Where the time went is the whole session now',
        body:
          'That table was counted by walking the entries still in memory, so it only ever described what had ' +
          'not yet been forgotten: a library scan from an hour ago contributed nothing to it while the table ' +
          'read as the cost of the session. Every call is counted as it happens instead, so the figures ' +
          'survive both forgetting and folding and are what they have always claimed to be.'
      },
      {
        title: 'The report says what is on the arrivals conveyor',
        body:
          'It could tell you the library had been scanned and that nothing had been repaired, and had no way ' +
          'at all to say whether anything was waiting, what stage it had reached, or how long it had been ' +
          'there \u2014 which on a machine that watches a folder is most of what it does. There is a section ' +
          'for it now, the longest-stuck first, with the watch folders, the notes of anything still moving ' +
          'and the reasons anything held was held. An empty conveyor is printed too, because \u201cnothing is ' +
          'waiting\u201d is an answer and silence is not.'
      }
    ]
  },
  {
    version: '0.8.15',
    headline:
      'Every connection has a Test button, films over four gigabytes show their artwork and tags again, and arrivals look for a picture in your library rather than in the hold folder.',
    changes: [
      {
        title: 'A Test button beside every connection',
        body:
          'Radarr, Sonarr, Bazarr, themoviedb.org, TheTVDB, OpenSubtitles, the speech endpoint and the ' +
          'translation endpoint each have a Test button under their fields. It asks that service, with the ' +
          'keys as they stand, and says what came back \u2014 the version Radarr answered with, or which half ' +
          'of it went wrong: a key that was refused, a port with something else listening on it, a host that ' +
          'is not there, an address whose path a proxy is eating. Each test is the cheapest call the service ' +
          'offers and none of them spends anything: the two model endpoints are asked to list their models ' +
          'rather than to translate or transcribe, and nothing is downloaded or written. Whisper running on ' +
          'this machine has no button, because it is two files on your disk rather than a connection; ' +
          'Advanced already says whether it found them.'
      },
      {
        title: 'Films over four gigabytes show their artwork and their tags again',
        body:
          'A file that big records its length in a wider field, and the reader that walks a header looking ' +
          'for the tags refused to step over it \u2014 so on any such film whose header sits behind the film ' +
          'data, which is most of what other tools write, the app found nothing. The picture was really ' +
          'there: Finder showed it, and the file\u2019s own track list said there was artwork, which is why ' +
          'the pane could claim one and show a blank square at the same time. It reads properly now, and the ' +
          'tags that were coming back empty on those files come back with it.'
      },
      {
        title: 'An arrival looks for its picture where the film belongs',
        body:
          'The search for a picture to copy from a neighbour was reading the hold folder for anything held or ' +
          'converted on request \u2014 this app\u2019s own scratch space, and the one folder in the library ' +
          'certain to hold nothing of the kind. It now reads the folder under \u201CFilms go in\u201D or ' +
          '\u201CSeries go in\u201D that your naming patterns give the file, whether or not this run is going ' +
          'to file it there. A file you named by hand is also asked about now: the title you typed is enough ' +
          'to ask Apple or themoviedb.org with, where before only a service\u2019s own answer was, so those ' +
          'files reached no catalogue at all.'
      },
      {
        title: 'Dismiss on sight reaches the arrivals already on the list',
        body:
          'A rule only ever took rows that had just been seen. Nobody writes a rule for a programme they have ' +
          'not watched arrive several times, by which point its rows are held \u2014 so the rule appeared to ' +
          'do nothing, with no way to tell a pattern that did not match from one that was never asked. It now ' +
          'takes any row that has not got work in flight and is not already in your library. Nothing changed ' +
          'about matching: dots, dashes, underscores and spaces have always been read as the same separator.'
      },
      {
        title: 'An arrival converted into the hold folder is not offered again',
        body:
          'Whatever arrived stays exactly where it is \u2014 it is never this app\u2019s to move \u2014 so ' +
          'nothing on disk said the file had been dealt with, and the next restart offered it and converted ' +
          'it over again. A conversion somebody asked for was already written down; one the automatic pass ' +
          'made and then held was not, which is most of them. The row keeps its stage, its reasons and its ' +
          'buttons, and \u201CPlace it anyway\u201D still works.'
      },
      {
        title: 'Arrivals has one fewer button',
        body:
          'The \u201CSettings\u2026\u201D button on the Arrivals toolbar went to the same place as the ' +
          'Settings tab above it. It is gone; the tab is the way there.'
      },
      {
        title: 'On Windows, a scratch folder on the destination\u2019s own disk no longer costs a copy',
        body:
          'The scratch folder is there so ffmpeg writes to a fast disk and the share takes one sequential ' +
          'copy at the end. When the folder is already on the same disk the file is going to, that copy buys ' +
          'nothing, and the app has always refused the folder in that case \u2014 except on Windows, where ' +
          'it could not tell one disk from another and so never refused. A 5 GB film was written and then ' +
          'copied to its final name in the same directory, fourteen seconds and a second 5 GB of writes for ' +
          'what a rename does instantly. Windows is now asked which volume a path is on, so the refusal ' +
          'works there as everywhere else, and the timings a repair reports say which disk each file was on ' +
          'and whether it was a network drive instead of leaving both blank.'
      },
      {
        title: 'Dolby Vision profile 7 files that stay in MKV now finish',
        body:
          'Converting profile 7 to 8.1 rewrites the picture in a pass of its own and then puts it back ' +
          'beside the original audio and subtitles. The rewritten picture comes back as a bare stream with ' +
          'no timing of its own, and Matroska will not accept a frame that cannot say when it belongs \u2014 ' +
          'so the repair failed on the first frame, every time, and only after the conversion had already ' +
          'read the whole film. One run spent twenty-two minutes and 38 GB to fail in a tenth of a second, ' +
          'and the picture was thrown away with it. That is most UHD remuxes: anything carrying ' +
          'bitmap subtitles has to stay in MKV. The frame timing is now written as the repair carries the ' +
          'picture across, at the film\u2019s own rate, which also settles the rate in MP4 rather than ' +
          'leaving ffmpeg to assume 25 frames a second for a stream that does not say.'
      },
      {
        title: 'A Dolby Vision conversion that fails is not thrown away',
        body:
          'Rewriting the picture reads the whole film and can take twenty minutes on a large one. If ' +
          'anything after it went wrong, the result was deleted and the next attempt did all of it again. ' +
          'It is now named after the film it came from and kept when a repair fails, so trying again picks ' +
          'it up where it was \u2014 the same work, as long as the file itself has not changed since. A ' +
          'cancelled repair still clears it, and one left behind is swept with the other working files.'
      },
      {
        title: 'Watch folders on a slow share are left alone between looks',
        body:
          'Each round walks every watch folder from the top. On a network share that walk can take several ' +
          'seconds \u2014 twenty-three at its worst in one measured run \u2014 and on a thirty-second timer ' +
          'that meant the share was being read a fifth of the time, all day, while repairs were competing ' +
          'for the same connection. The gap between rounds is now at least four times what the last round ' +
          'cost, so a folder that answers quickly keeps exactly the cadence you set and a slow one is given ' +
          'room. Nothing to change: the setting means what it always did.'
      },
      {
        title: 'The timings report reads straight',
        body:
          'Two things in it were misleading. ffmpeg\u2019s own speed figure sat beside the app\u2019s and ' +
          'often disagreed with it wildly \u2014 \u201C62x realtime (ffmpeg said 0.00035x)\u201D \u2014 ' +
          'which corroborates nothing and casts doubt on every other number there; it is now shown only ' +
          'when the two broadly agree. And a slow copy was blamed on a slow local disk even when the file ' +
          'was on a network drive, because on Windows the app could not tell. It can now, so it says so.'
      },
      {
        title: 'A failed mux no longer blames a track that was not at fault',
        body:
          'When ffmpeg refuses a packet the app says which track it meant, and offers to leave that track ' +
          'out. Two things could make it name the wrong one. A repair that rewrites the picture first \u2014 ' +
          'converting Dolby Vision profile 7 to 8.1 \u2014 feeds the rewritten picture back in, so a refusal ' +
          'is about those bytes and not about the track in your file; the app said the track\u2019s own data ' +
          'was what ffmpeg would not take and offered to delete it. And embedded artwork counts as a video ' +
          'stream, so a film with a poster looked like a film with two pictures and the only real one was ' +
          'offered up as the spare. Both are fixed: a rewritten stream says where its bytes came from and ' +
          'points at running the repair again, and artwork is no longer counted as a track you could lose.'
      }
    ]
  },
  {
    version: '0.8.14',
    headline:
      'Settings is seven sections instead of twelve, and the toolbar menu is now called Actions \u2014 nothing you set has changed.',
    changes: [
      {
        title: 'Settings is seven sections, and a rule\u2019s dials are on its own card',
        body:
          'The twelve sections are now Rules, Actions, Repair modes, Places, Connections, Watch folders and ' +
          'Advanced. Nothing you had set has changed its value and nothing needs reconfiguring: the settings ' +
          'are stored exactly as before, and if Settings last opened on a section that has moved, it opens on ' +
          'the section that holds it now. What moved is where a control lives. A rule that has a setting now carries ' +
          'it on its own card: the dials it reads are there, so the encoding a video check wants is on that check rather than in a section ' +
          'of its own. A dial more than one rule reads \u2014 the preferred encoding, the preferred subtitle ' +
          'language and the audio bitrate \u2014 appears on each of their cards, edits the same ' +
          'value, and says which other rules use it.'
      },
      {
        title: 'The toolbar menu is called Actions, in all three lists',
        body:
          'The toolbar menu above the Library, Arrivals and the Queue is called Actions. In the Library a row ' +
          'has an Actions menu of its own, and the toolbar\u2019s offers those of the same actions that make ' +
          'sense over a selection. The Library\u2019s Rescan has left that menu: it re-reads the list rather ' +
          'than doing anything to a file, so it sits with the list controls. Arrivals keeps its own Rescan, ' +
          'which takes an arrival from the top again.'
      },
      {
        title: 'Repair carries its own options',
        body:
          'Force lossless remux and Force transcode are no longer separate menu items. Repair opens a choice of ' +
          'how this run goes \u2014 each file\u2019s own mode, lossless fixes only, or allow a re-encode \u2014 and ' +
          'counts what will happen again as you change it. The row keeps a direct Repair button, which uses the ' +
          'file\u2019s own mode and now refuses a file that mode cannot fix, saying why.'
      },
      {
        title: 'Ticking works the same in every list',
        body:
          'Select-all in the Library, Arrivals and the Queue adds the rows on screen to what is already ticked ' +
          'instead of replacing it, and takes them out again when everything on screen is ticked. A filter can ' +
          'hide rows you ticked; each list now says how many, so the count on the Actions menu and the rows you ' +
          'can see agree about what it will touch.'
      },
      {
        title: 'A repair cancelled while its file was being looked at now says cancelled',
        body:
          'Before a repair starts work on a file it looks at it first, and a repair cancelled during that look ' +
          'used to leave its row saying running for a repair that no longer existed \u2014 so Cancel all could ' +
          'leave a row stuck there. The row now says cancelled.'
      }
    ]
  },
  {
    version: '0.8.13',
    headline:
      'Give artwork no longer copies a film to put a picture on it \u2014 and where it cannot, it says so instead of quietly doing the slow thing.',
    changes: [
      {
        title: 'A bulk artwork run stops copying films it was never meant to copy',
        body:
          'Bulk \u2192 Give artwork was supposed to write a picture into the header and leave the film alone. ' +
          'For a file on a remote host, or with repairs set to be written somewhere other than in place, it ' +
          'could not \u2014 and instead of saying so it fell through to an ordinary repair and copied the whole ' +
          'film. Over a large selection on a library like that, hours of copying nobody asked for. Those files ' +
          'are now skipped, and the run says how many of each and why, with what to change to make them work.'
      },
      {
        title: 'A run tells you which files it could not look at',
        body:
          'A file whose folder would not open, or whose header would not read, used to be a number. Each one ' +
          'is now named with its own reason, in a list beside the run, so a run over four hundred files that ' +
          'could not read three tells you which three. Nothing found and nothing to put it in are not ' +
          'failures and are not in that list.'
      },
      {
        title: 'Radarr and Sonarr can give a file its picture',
        body:
          'They already hold the artwork for the exact release in your library, which makes them the best ' +
          'answer for a title with no neighbour that Apple has never heard of. Both are off until you tick ' +
          'them under Settings \u2192 Metadata, where they take their place in the same list as everything else; ' +
          'each needs its address and key, and says so until it has them. Radarr answers about films, Sonarr ' +
          'about series, and neither is asked about the other.'
      },
      {
        title: 'When a repair fails over a picture, it stops blaming a healthy track',
        body:
          'If the muxer refused a file\u2019s artwork, the advice named whichever track happened to sit at that ' +
          'position \u2014 usually a perfectly good one \u2014 and told you to transcode it. It now names the picture ' +
          'itself, and the compatibility audio track a repair adds, and where it cannot be sure which stream ' +
          'was meant it says nothing rather than something wrong.'
      },
      {
        title: 'The feature is written down, and Apple is credited',
        body:
          'Artwork was the one thing this app did that its own documentation never mentioned. The README now ' +
          'covers where pictures come from, that the list is both the order and the switch, what a bulk run ' +
          'does and what it skips, and the two rules that make it safe to use \u2014 it never remuxes a film for a ' +
          'picture, and it never appends to a header that has no room. Apple\u2019s catalogue service is credited ' +
          'beside the list that offers its pictures, as themoviedb.org and TheTVDB already were.'
      },
      {
        title: 'A season\u2019s worth of smaller corrections',
        body:
          'Folders named S01 and S02 are read as seasons. An extras reel no longer donates its frame grab to ' +
          'the film it sits beside. A folder standing where a poster should be is refused instead of failing ' +
          'the whole repair. A held arrival lets go of the picture it was carrying. And the screens that ' +
          'describe all of this say what the app does rather than what it was meant to do \u2014 several of them ' +
          'had drifted.'
      }
    ]
  },
  {
    version: '0.8.12',
    headline: 'Your subtitle tracks say what they are, worked out from the subtitles themselves rather than a name nobody wrote.',
    changes: [
      {
        title: 'Three subtitle rules were switched on and blind',
        body:
          'Whether a subtitle track is the forced one, the hearing-impaired one or the full one was decided ' +
          'by reading its title \u2014 and almost nothing in a real library has a track title. So three rules ' +
          'that have been switched on all along have been quietly agreeing with every file they ever met. ' +
          'They now work it out from the track itself: how many subtitles it holds, how that compares with ' +
          'the other tracks in the same file, and what the words look like. The moment they can see, they ' +
          'will have opinions about files they passed before \u2014 that is the rules finally working, not ' +
          'something breaking, but a scan after updating will find more than the last one did.'
      },
      {
        title: 'A file that already said something is believed',
        body:
          'A track carrying a forced or hearing-impaired flag is taken at its word: the flag is the file\u2019s ' +
          'own deliberate statement, and it wins over anything measured. What is new reaches only the tracks ' +
          'that said nothing at all. So this does not fix a file whose flags are set wrongly \u2014 a stale ' +
          'forced flag survives untouched, and clearing it is still a hand edit.'
      },
      {
        title: 'Naming your subtitle tracks, when you ask for it',
        body:
          'A new check under Rules writes English, English (SDH) or English (Forced) onto subtitle tracks, ' +
          'with the flags to match. It ships switched off. A name is not a fixed-width field, so writing one ' +
          'rewrites the file \u2014 switching this on will flag most of a library at once, which is why it is ' +
          'yours to turn on rather than ours.'
      },
      {
        title: 'Some names arrive on the second pass',
        body:
          'Telling a forced track from a full one is free: the count is in the file\u2019s own header. Telling ' +
          'the hearing-impaired one from the plain one means reading the words, which costs a pass over the ' +
          'film, so that half rides along with a repair that was already opening it. A track that could not ' +
          'be settled from the header alone is left unnamed rather than guessed at, and gets its name on the ' +
          'next repair. A wrong name is harder to undo than a missing one \u2014 it survives into Plex, and ' +
          'the next scan reads it back as truth. A file with nothing else wrong is never opened, so a track ' +
          'waiting to be read waits for a repair that has some other reason to run.'
      },
      {
        title: 'The track list says what each subtitle is',
        body:
          'Every subtitle row now shows what the track is and how many subtitles it holds, whether or not ' +
          'anything is ever written to the file. A track that has not been settled says so, and one that can ' +
          'never be settled from the file alone \u2014 a picture subtitle has no words to read \u2014 says that ' +
          'differently, so you are not invited to run a repair that cannot help.'
      },
      {
        title: 'Subtitle timing was measured against a film a thousand times too long',
        body:
          'The check that works out whether subtitles are in step with the speech was being handed the ' +
          'film\u2019s length in milliseconds where it expects seconds. Every timing check inside a repair was ' +
          'therefore measured against a timeline a thousand times too long: the share of the film with ' +
          'speech in it, which is shown to you, came out a thousandth of its real value; the floor that says ' +
          'a clip is too short to measure could never apply; and a two-hour film spent minutes correlating ' +
          'empty space. The Subtitles panel\u2019s own measurement was always right \u2014 only the one inside a ' +
          'repair was wrong.'
      },
      {
        title: 'TheTVDB is credited wherever its answers show',
        body:
          'A job whose episode title or air date came from TheTVDB now says so in the job log and in a saved ' +
          'report, not only on screen. Its licence asks for that wherever its answers appear, and a report ' +
          'leaving the app is exactly where it matters.'
      },
      {
        title: 'A description no longer arrives under the wrong service\u2019s name',
        body:
          'When one service worked out what a file was and another filled in its cast, the second ' +
          'service\u2019s description could be written in under the first one\u2019s name. An episode\u2019s own ' +
          'description, title and air date now stay with the service that identified it.'
      }
    ]
  },
  {
    version: '0.8.11',
    headline: 'TheTVDB names your episodes, and a source that cannot be used stops costing you a lookup.',
    changes: [
      {
        title: 'TheTVDB, for the episodes themoviedb.org gets wrong',
        body:
          'The television database Sonarr itself is built on is now one of the services that can work out ' +
          'what a file is. Paste a key under Settings → Metadata and tick it in the naming list. It answers ' +
          'about series only — films still go to Radarr or themoviedb.org — and it is where an episode ' +
          'title, an air date and a series cast are at their best, which is exactly where a title guessed ' +
          'out of a file name is at its worst. A key is free from thetvdb.com for a project of this size, ' +
          'and nothing changes until you add one.'
      },
      {
        title: 'A source with no key no longer costs you a round trip',
        body:
          'Working out who a file is means asking a service, and the artwork ladder was asking whenever it ' +
          'reached a rung — including a rung with no key, which could do nothing with the answer. Over a ' +
          'few hundred files that was a few hundred lookups bought and thrown away. A rung that is not set ' +
          'up is now stepped over before anything is spent.'
      },
      {
        title: 'Links in the app open again',
        body:
          'Releases, What\u2019s New and every other outward link were quietly refusing to open: the app was ' +
          'allowed to ask for a browser but had never been allowed to name an address, so the click was ' +
          'swallowed and nothing happened. They work.'
      },
      {
        title: 'Look up stops offering itself where it cannot help',
        body:
          'With a service that answers only about television, a film row could still offer Look up and then ' +
          'open a screen whose Search button could never be pressed. The button now knows which kind of ' +
          'thing it is being asked about, and when nothing can answer, the screen says what to set up.'
      }
    ]
  },
  {
    version: '0.8.10',
    headline: 'The order services are asked in is yours to set — one list for who names a file, one for where its picture comes from.',
    changes: [
      {
        title: 'Two lists, under Settings → Metadata',
        body:
          'Which services work out what a file is, and where its artwork comes from, were decided in the ' +
          'code. They are two lists now: drag them into the order you want, and untick anything you would ' +
          'rather was never asked. The lists are the switch as well as the order, which is why Radarr and ' +
          'Sonarr no longer have one under Services — their address and key are still there, but whether ' +
          'they are asked, and when, is set beside themoviedb.org in the other list.'
      },
      {
        title: 'The folder next door is a rung like any other',
        body:
          'Artwork still comes from the episodes beside a file first, then Apple, then themoviedb.org, ' +
          'because that is the order the list ships in — not because anything insists on it. Inherit a ' +
          'folder of wrong pictures and you can drop the neighbours below Apple, or switch them off. The ' +
          'bulk Give artwork run honours that too, and only asks who a file is when a rung it has actually ' +
          'reached needs to know.'
      },
      {
        title: 'Nothing moves until you move it',
        body:
          'Updating changes no answers. Whatever you had switched on carries across in the order it ' +
          'effectively had, and a service you switch on later lands where it would have sat before — so ' +
          'two people who want the same thing get the same ladder, whenever they set it up.'
      },
      {
        title: 'A lookup is offered whenever anything can answer it',
        body:
          'Metadata lookup used to be greyed out without a themoviedb.org key, even for somebody running ' +
          'Radarr who had no use for one. It now follows the list: if anything on it can answer about a ' +
          'file, the lookup is offered, and when nothing can, the reason says which of the two places to ' +
          'go and what to do there.'
      }
    ]
  },
  {
    version: '0.8.9',
    headline: 'Files carry artwork now — taken from the episodes beside them, or from Apple, and no key is needed for it.',
    changes: [
      {
        title: 'A repaired file comes out with a picture',
        body:
          'Nothing this app wrote had artwork at all. A picture now rides in with the rest of a repair, ' +
          'written into the header beside the tags that were already there — and where a file only needs ' +
          'the picture and nothing else, it is written where the file lies without copying the film. ' +
          'Matroska has nowhere to put one, so a file on its way to Matroska is not offered one and is no ' +
          'longer told a picture was written when none could be.'
      },
      {
        title: 'The episodes beside it are asked first, then Apple',
        body:
          'A new episode dropped into a season takes the artwork the rest of that season already uses, so ' +
          'it matches the files beside it without asking anybody. Only where there is nobody in is one ' +
          'looked up online — Apple first, which needs no key at all, and themoviedb.org after it, which ' +
          'needs the key under Settings → Metadata. The series is checked as well as the season, so a flat ' +
          'folder holding several programmes cannot hand one show’s poster to another.'
      },
      {
        title: 'See the picture, copy it out, paste one in',
        body:
          'The metadata screen shows the picture the file carries, which is the only way to answer “is this ' +
          'the wrong picture” without opening the file somewhere else, and a pasted one appears beside it as ' +
          'what would be written. An arrival’s own pane shows what it carries, and once there is a converted ' +
          'copy to read, what that copy carries, side by side. Copy puts it on the clipboard; Paste takes one ' +
          'off it — ⌘V works too — and a pasted picture is written exactly like a found one. Anything that is ' +
          'not a JPEG or a PNG, is empty, or is over 8 MiB is refused, and says which.'
      },
      {
        title: 'Give a whole selection its artwork at once',
        body:
          'Bulk → Give artwork walks the files you have selected and, for each one it finds a picture for, ' +
          'queues a repair on the Jobs tab that writes it in. It reads a folder once for a whole season ' +
          'rather than once per episode, works through them one at a time so the window stays usable on a ' +
          'share, and stops when you ask it to — the files it had not reached are left exactly as they ' +
          'were. Every file it did reach is accounted for afterwards: given one, already had one, already ' +
          'waiting on one, nothing found, cannot carry one, or could not be looked at — and only that last ' +
          'is a failure.'
      },
      {
        title: 'An arrival is converted looking like the rest of its season',
        body:
          'The same ladder runs on the way out of the hold folder, so a file converted from a watch folder ' +
          'arrives in the library already matching its neighbours instead of being the one blank tile. ' +
          'Artwork is on by default and lives under Settings → Metadata, next to the choice between a tall ' +
          'poster and a wide still.'
      }
    ]
  },
  {
    version: '0.8.8',
    headline: 'A file you have dealt with stays dealt with, and a programme can be dismissed once instead of nightly.',
    changes: [
      {
        title: 'Converting an arrival by hand writes it down as dealt with',
        body:
          'The source file is left exactly where it is, because it is not ours to move — and nothing recorded ' +
          'that anything had happened to it. The next restart found an untouched file with no history and ' +
          'offered it again, so a file converted last night came back this morning. It goes on the dismissal ' +
          'list now, the way a file placed in the library goes on the handled list. The row keeps its stage, ' +
          'its reasons and its converted file: “Place it anyway” still works, and lifts the dismissal with it.'
      },
      {
        title: 'Dismiss a programme on sight, by name',
        body:
          'A watch folder is shared, and not everything landing in it is this app’s work. Settings now takes a ' +
          'list of names under Watch folders: anything matching is dismissed as it is found and left exactly ' +
          'where it is, with the rule that did it written on the row. Names are matched as words against the ' +
          'whole path, so “The Daily Show” catches “The.Daily.Show.2026.12.19” whatever separators a tracker ' +
          'chose. Restoring one file is the more specific instruction, and the rules leave that file alone ' +
          'afterwards while still catching tomorrow night’s.'
      }
    ]
  },
  {
    version: '0.8.7',
    headline: 'An episode is identified as an episode, and a doubtful match is yours to settle.',
    changes: [
      {
        title: 'The season and episode asked about now come back with the answer',
        body:
          'Looking an episode up asks themoviedb.org about a series, a season and a number, and the answer ' +
          'arrived carrying the series alone. Everything after that reads those numbers: without them the ' +
          'match is a film named after the show, the episode itself is never fetched, and the file cannot be ' +
          'named at all. An episode in a download folder that Sonarr had never imported hit this every time. ' +
          'The numbers travel with the answer now, and the episode’s own name and air date come with it.'
      },
      {
        title: 'Pick the right match from the list, on the row',
        body:
          'A name match is a database’s best guess at a release string, and “worth checking” was no use ' +
          'without anything to check it against. Looking a file up now keeps the other answers it found, and ' +
          'the detail pane shows them as a list beside what it settled on. Choosing one is recorded as a ' +
          'decision somebody made rather than a guess, and the list stays, so a second thought is one click. ' +
          'Nothing is offered where there was nothing to choose between.'
      },
      {
        title: 'Subtitle timing is measured only for a file somebody asked about',
        body:
          'Checking a subtitle track against the audio decodes the audio, and on a long film that is forty ' +
          'minutes of a repair that was otherwise going to take four. It used to run on every repair if the ' +
          'setting was on. It is now a thing you ask for, per file, from the subtitle track list — and the ' +
          'setting that turned it on for everything is gone.'
      }
    ]
  },
  {
    version: '0.8.6',
    headline: 'The window stays usable while the queue runs, and an episode is filed as an episode.',
    changes: [
      {
        title: 'The watch folder no longer scans itself for every tick of a running repair',
        body:
          'A repair reports itself about twice a second for as long as ffmpeg runs, and every one of those ' +
          'started a whole watch-folder round: both download queues fetched, and every watch folder scanned to ' +
          'the bottom. With several conversions at once and a watch folder on a network drive, that was the app ' +
          'spending its life on directory listings — a hundred and seventy rounds and eighty seconds of ' +
          'scanning across four repairs — and the window was unusable throughout. A round now starts only when ' +
          'a job has finished, which is the report an arrival can act on. The message on the row still follows ' +
          'the job as it goes.'
      },
      {
        title: 'Sonarr is asked about an episode it has not imported yet',
        body:
          'A file in a download folder is one Sonarr has not imported, so no folder of Sonarr’s holds it — and ' +
          'the lookup refused on exactly that basis, throwing away the one service that knows the series, the ' +
          'episode, its title and its air date. Sonarr now offers the series it has under that name, and the ' +
          'episode is found by its season and number. Nothing is filed automatically on the strength of it: a ' +
          'watch folder still acts only on a file a service says it put there.'
      },
      {
        title: 'An episode converted by hand is named as an episode',
        body:
          'Converting a held arrival read the tags to decide whether it was a film or an episode, and never the ' +
          'file name. A file plainly called Tulsa.King.S04E10, whose lookup had answered “TV” without saying ' +
          'which episode, was written as Tulsa King (2022-11-13).m4v into the films folder — the series’ title ' +
          'and the series’ premiere. The name is now read where the tags do not say, and the show, season and ' +
          'number from it go into the file as well as the name. Numbers a service gave are never overruled.'
      }
    ]
  },
  {
    version: '0.8.5',
    headline: 'Films with large headers keep their tags, and a wrong year no longer hides a film.',
    changes: [
      {
        title: 'A film with a large header no longer looks untagged',
        body:
          'Scanning a film read its whole MP4 header to find the three tags this app writes by hand — the cast, ' +
          'the rating and the series description. On a long film that header is mostly sample tables and runs to ' +
          'a hundred megabytes, which was more than the app would read at once: the scan gave up and the file ' +
          'came back looking as though it carried no tags at all, so the editor showed those fields empty and ' +
          'every repair decided they needed writing again. Only the one small box the tags live in is read now.'
      },
      {
        title: 'A wrong year in a folder name no longer hides a film from the database',
        body:
          'The year read out of a file or folder name goes to themoviedb.org as a filter, so a film in a folder ' +
          'named for the wrong year came back as "found nothing" — which reads as "this film is not in the ' +
          'database". The search is now sent a second time without the year when the first one finds nothing. ' +
          'Nothing is written on the strength of it: a result whose year disagrees with the name is still shown ' +
          'for you to confirm, so what changes is that "nothing matched" becomes "this matched, but the year is ' +
          'wrong".'
      }
    ]
  },
  {
    version: '0.8.4',
    headline: 'Two fixes: tracks are named for what they are, and clearing the list closes the panel.',
    changes: [
      {
        title: 'A track this app writes is named for its language, not for this app',
        body:
          'A subtitle track added by transcribing or translating was called "English (Video File Fixer)". A track ' +
          'name is read by somebody choosing a subtitle in Plex, and what belongs there is what the track is — so ' +
          'it is now just "English". The same correction was made to the companion audio track a while ago, for ' +
          'the same reason; the subtitle path was written later and never got it.'
      },
      {
        title: 'Clearing the list closes the details panel',
        body:
          'With a file open, clearing the list left the panel on screen showing a file the app had just ' +
          'forgotten — and because the empty list no longer fills the width, the panel slid across to where the ' +
          'list had been. The panel now closes with the list. A panel still survives a refresh or a filter that ' +
          'hides its row, which is what it was built to do.'
      }
    ]
  },
  {
    version: '0.8.3',
    headline: 'Generated subtitles arrive two readable lines at a time.',
    changes: [
      {
        title: 'Long subtitles are broken into cues you can read',
        body:
          'Whisper transcribes in windows of up to thirty seconds and writes one subtitle per window, so a run ' +
          'of dialogue could arrive as a single wall of four or five sentences. Every subtitle this app produces ' +
          'is now cut into pieces of at most two lines, broken at sentence ends first and clause boundaries ' +
          'second, never in the middle of a word. The time the engine gave the whole is shared out across the ' +
          'pieces by how much there is to read, and each piece stays on screen long enough to read it.'
      },
      {
        title: 'Downloaded and translated subtitles get the same treatment',
        body:
          'The same pass runs on a subtitle fetched from a service and on one a model translated, because a long ' +
          'cue reads the same way whoever wrote it. A subtitle that already fits is left exactly as it is, down ' +
          'to the line breaks its author chose, so a well-made download is never rewritten.'
      },
      {
        title: 'Japanese, Chinese and Korean subtitles are laid out properly',
        body:
          'Full-width scripts get a shorter line, because their characters are about twice as wide, and they are ' +
          'broken between characters rather than at spaces they do not use. Punctuation is never left stranded ' +
          'at the start of a line.'
      }
    ]
  },
  {
    version: '0.8.2',
    headline:
      'Writing a subtitle into an HEVC film works, and no longer moves the index to the back of the file.',
    changes: [
      {
        title: 'An HEVC film can be given a subtitle track',
        body:
          'ffmpeg chooses its muxer from the file extension unless told otherwise, and “.m4v” selects '
          + 'one that has no way to store HEVC at all. So the film was transcribed — tens of minutes of '
          + 'it — and then refused on the last step, with nothing written. That is most of a modern '
          + 'library, and every file this app converts to HEVC on purpose. The muxer is now named '
          + 'rather than guessed at.'
      },
      {
        title: 'Adding a subtitle keeps the index at the front',
        body:
          'Writing a subtitle into an MP4 rewrote the file with its index at the end, which is the '
          + 'fault the rules call a blocker: a remote client stalls on it, or asks the server to '
          + 'transcode instead. A track added to help a remote client was costing it the thing that '
          + 'lets it start playing at all. The index now stays where it was found.'
      }
    ]
  },
  {
    version: '0.8.1',
    headline:
      'Five fixes: episode lookups, the index position of every tagged MP4, subtitles for films with chapters, and two parts of the interface that were being cut off.',
    changes: [
      {
        title: 'Looking an episode up asks about an episode',
        body:
          'The lookup screen opened on “Films” whatever was selected, so an episode was searched for by '
          + 'its whole file name — “Severance - S1E01” — and Sonarr’s series list was never searched at '
          + 'all, because a service is only asked about the kind of thing it keeps. Nothing matched, the '
          + 'row arrived unticked, and Apply wrote nothing. It now asks about each file as that file '
          + 'looks, and Films and Episodes remain for a name that reads wrong.'
      },
      {
        title: 'The MP4 index stays at the front',
        body:
          'ffmpeg leaves no room beside the index it has just moved to the front, so the three tags it '
          + 'cannot write — the rating, the cast, and an episode’s series description — were written '
          + 'past the end of the film, taking the index with them. Every file carrying any of those came '
          + 'out with the exact fault the rules call a blocker, and an episode carries one every time. '
          + 'The index is now put back in the same job rather than left for the next scan to find.'
      },
      {
        title: 'A subtitle can be written into a film that has chapters',
        body:
          'ffmpeg reads an MP4 chapter track as a stream rather than as metadata, and the copy asked for '
          + 'every stream — so the muxer refused the whole file and nothing was written. It looked like '
          + 'a recent break; in fact it had only ever worked on films without chapters. The chapters are '
          + 'kept, and are written back by the muxer as they always were.'
      },
      {
        title: 'A narrow window scrolls the lists instead of squashing them',
        body:
          'Columns had permission to shrink to nothing, so in a small window a heading ran out of its '
          + 'own cell and across the one beside it, and the scrollbar that appeared had nothing to '
          + 'scroll to. Each column now has a width it will not go below and the list scrolls properly. '
          + 'A dragged column in the queue also stopped working below a certain window width, and no '
          + 'longer does.'
      },
      {
        title: 'A menu is no longer cut off by the dialog it opens in',
        body:
          'A dialog scrolls its own body, which cut off anything reaching past its edge — so “Where '
          + 'from…” in the subtitle screen showed three of its five sources and left a scrollbar as the '
          + 'only clue. Menus are now drawn above everything, placed against the button that opened '
          + 'them, and flip above it when there is no room below.'
      }
    ]
  },
  {
    version: '0.8.0',
    headline:
      'Arrivals stops asking: it identifies what it can, fixes everything it is allowed to, and tells you what is actually left.',
    changes: [
      {
        title: 'Both Radarr and Sonarr are asked about every file',
        body:
          'Which service got asked used to depend on a guess made from the file name: something that '
          + 'looked like a film was never shown to Sonarr, and something that looked like an episode was '
          + 'never shown to Radarr. But those are the two programs that started the download in the first '
          + 'place, and they match on the path, not the name. Both are now asked about everything, so a '
          + 'badly named episode is still recognised by the service that fetched it.'
      },
      {
        title: 'A held file says what each service actually said',
        body:
          'The note on a held arrival used to be one fixed sentence claiming both services had been '
          + 'consulted — written whether or not either had been. Now it reports what came back: a '
          + 'missing address, a rejected API key, a service that answered but had nothing matching this '
          + 'path. A refusal from one service is no longer swallowed because a later one replied.'
      },
      {
        title: 'More history is read, and only the parts that name a download',
        body:
          'The fallback that identifies a file already imported read one page of two hundred records of '
          + 'every event type — grabs, imports, renames, deletions — which on a busy instance is a '
          + 'few hours. It now reads five hundred and keeps only the records that name a download, '
          + 'including manual imports, which reaches considerably further back.'
      },
      {
        title: 'Preferred final encoding, under Compatibility',
        body:
          'A new three-way setting says what you want files to end up as: leave them alone, H.264, or '
          + 'HEVC. A file that does not match is always reported — but it is only re-encoded on a '
          + 'machine with a working hardware encoder, because a preference is not worth hours of CPU. '
          + 'The old “Treat HEVC as compatible” tickbox becomes an H.264 target if you had turned '
          + 'it off.'
      },
      {
        title: 'A repair never does nothing',
        body:
          'A file that needed a video re-encode used to have its entire repair skipped in a lossless '
          + 'mode, so a wrong container, unnamed tracks and a bad language tag all went unfixed to tell '
          + 'you one thing was impossible. Now everything else is done, the file is written, and the '
          + 'result names what is genuinely left. It is never counted as approved — the remaining '
          + 'fault is still a fault, and the next scan says so. A file that truly cannot play is '
          + 're-encoded whatever the mode says, because that is a defect rather than a preference.'
      }
    ]
  },
  {
    version: '0.7.11',
    headline: 'Transcribing and translating are jobs in the Queue, so starting one no longer costs you the last.',
    changes: [
      {
        title: 'Starting a second transcription no longer throws away the first',
        body:
          'Transcribing ran inside the subtitle screen, which meant it was alive only as long as that '
          + 'screen. Opening the subtitle screen for another film replaced the one the running '
          + 'transcription was reporting to \u2014 so it carried on burning a GPU with nowhere to put what '
          + 'it produced, which from the outside is indistinguishable from it having been cancelled.'
      },
      {
        title: 'They go in the Queue, with everything else',
        body:
          'Transcribing a film\u2019s audio and translating a subtitle are now jobs: they wait their turn '
          + 'behind whatever else is running, they say where they have got to with a clock and a bar, Stop '
          + 'stops them, the log records what happened, and the finished line says what was added and how '
          + 'long it took. Queue as many as you like, from as many films as you like.'
      },
      {
        title: 'Each one is the whole errand',
        body:
          'A job listens to the film, or reads the track and translates it, and then puts the result where '
          + 'you asked \u2014 in as a new track, or beside the film as an .srt. Nothing waits half-finished '
          + 'to be collected by a screen that may not be open any more. A translation is still only ever '
          + 'added: the track it was made from is left exactly as it is.'
      }
    ]
  },
  {
    version: '0.7.10',
    headline: 'Translating a track that is already in the film is two clicks, and never overwrites it.',
    changes: [
      {
        title: 'Tick a track, press Translate',
        body:
          'Translating a subtitle the film already has meant finding it, opening it, and then finding the '
          + 'translate controls underneath everything else \u2014 three steps, the first of which the app '
          + 'should have done itself. Tick the track, choose the language and press the button: it reads the '
          + 'track and translates it in one go.'
      },
      {
        title: 'A translation is only ever added',
        body:
          'It goes in as a new track, or out as a file of its own, and the track it was made from is left '
          + 'exactly as it is. A translation is a second opinion; writing it over the thing it was made from '
          + 'would leave nothing to compare it against. The screen now says so, and offers nothing else.'
      },
      {
        title: 'One dropdown for where a subtitle comes from',
        body:
          'Finding one online, taking one off disk and writing one from the audio were four buttons in a '
          + 'row, reading as four unrelated things to do. They are four answers to one question, and they '
          + 'are now behind one trigger that says what each of them does.'
      }
    ]
  },
  {
    version: '0.7.9',
    headline: 'A picked file that cannot be scanned says so, and a transcription is timed.',
    changes: [
      {
        title: '\u201cAdd files\u2026\u201d says why a file was not added',
        body:
          'The picker shows every file, on purpose \u2014 pointing at something and being told why it is not '
          + 'listed is worth more than a dialog that greys it out and explains nothing. But the scan then '
          + 'kept only the extensions named in Settings and said nothing about the rest, so picking an .avi '
          + 'looked exactly like the button being broken: the dialog opened, the file was picked, the list '
          + 'did not change. It now says which files it will not look at and what is scanned, and adds the '
          + 'rest of what you picked.'
      },
      {
        title: 'A transcription is on the clock',
        body:
          'Writing a subtitle from the audio runs for minutes on a GPU and an hour without one. There is now '
          + 'a clock beside the bar counting the run, and \u2014 once there is enough of it to extrapolate '
          + 'from honestly \u2014 roughly how much is left. It carries on in the corner while the screen is '
          + 'put aside, and when it finishes the line that says where the subtitle came from says how long '
          + 'it took.'
      }
    ]
  },
  {
    version: '0.7.8',
    headline: 'Subtitles can be written into the film again, and a transcription survives being clicked away from.',
    changes: [
      {
        title: 'Putting a subtitle into the film works',
        body:
          'It did not, at all, whatever the subtitle was and wherever it came from: every attempt came back '
          + '\u201cthe tracks could not be written into it\u201d. The cues are written to a working file beside the '
          + 'film first, and the call that wrote it could only overwrite a file that already existed \u2014 so it '
          + 'failed on the very first step, every time. The retiming a repair does to subtitle tracks was '
          + 'failing the same way, quietly, and is fixed with it. A failure here now also says what actually '
          + 'went wrong, which is how this went unexplained for so long.'
      },
      {
        title: 'A subtitle can be saved as a file instead',
        body:
          'Everything on that screen used to end inside the film, which is still the better answer for a '
          + 'library \u2014 one file to move, nothing to lose. It is not the only one. \u201cSave as a file\u2026\u201d writes '
          + 'the subtitle out as an .srt wherever you say, copying no part of the film and making no backup, '
          + 'and suggests the name Plex looks for.'
      },
      {
        title: 'Clicking away no longer throws the work away',
        body:
          'A click beside the subtitle screen closed it. It did not stop what was running, so a transcription '
          + 'went on to the end \u2014 and the screen that was going to receive the result was gone, so the '
          + 'result was dropped when it arrived. All of the cost and none of the work. Now the screen steps '
          + 'aside and keeps going: a line in the corner says what it is doing and how far along, clicking it '
          + 'brings the screen back exactly as it was, and leaving is a choice between leaving it running and '
          + 'stopping it. It survives closing the file, opening another and changing tab, all of which used '
          + 'to kill it.'
      },
      {
        title: 'Whisper says how far through it is',
        body:
          'Transcribing is the longest thing this app does to one file, and it ran behind a bar with nothing '
          + 'in it \u2014 which for forty minutes is indistinguishable from a hang. Whisper is now read while it '
          + 'works, so the bar moves, and pulling the audio out beforehand reports properly too.'
      }
    ]
  },
  {
    version: '0.7.7',
    headline: 'A repair finds out what the file is, and does not leave work for a second pass.',
    changes: [
      {
        title: 'A repair looks the file up itself',
        body:
          'A naming pattern is filled in from what the file says about itself, so a file that says nothing '
          + 'could not be named \u2014 and said nothing about it either, so it sat in Passed. Getting the '
          + 'rename meant opening Identify, searching, picking, applying, and queueing the file a second '
          + 'time. Such a file now shows as fixable, and repairing it does the search, writes in what it '
          + 'finds, and renames it in the one pass. It writes nothing when the answer is in any doubt: the '
          + 'service matched the file itself, or the year agrees with the name, or there was only one '
          + 'result \u2014 anything less and the job says what it found and why it stopped, for Identify to '
          + 'settle. Every job records what it matched and on what grounds.'
      },
      {
        title: 'Writing metadata no longer asks for a second repair',
        body:
          'Tags are written where the file lies, which is instant on a forty-gigabyte film. When they '
          + 'outgrew the padding beside the index, the tool that writes them moved the index to the end of '
          + 'the file \u2014 so a repair that had just succeeded was reported on the next scan as needing the '
          + 'index moved back, a full pass over the whole film. The job now checks and puts the index back '
          + 'itself, in the same run.'
      }
    ]
  },
  {
    version: '0.7.6',
    headline: 'One naming pattern names every file, however it reached the library.',
    changes: [
      {
        title: 'Arrivals are named by your Output pattern',
        body:
          'There were two sets of naming patterns. The one under Output named what a repair wrote; Watch '
          + 'folders had its own pair, and those named arrivals \u2014 so the same film could be called two '
          + 'different things depending on which door it came in through, and the naming rule you had '
          + 'switched on was describing a pattern the intake never read. There is one pair now, under '
          + 'Output. Anything you had typed into the Watch folders boxes has been carried over to it.'
      },
      {
        title: 'The naming rule applies wherever repaired files are written',
        body:
          'It only ever spoke when repairs were set to replace their originals. Everywhere else \u2014 beside the '
          + 'original, or in an output folder of its own \u2014 the rule stood down, every file passed, and not '
          + 'one was renamed, however carefully the pattern was set. The reasoning was that renaming a file '
          + 'written somewhere else would mean copying the whole film to get the name. It would not: a '
          + 'rename writes no bytes and makes no second file, so the file is renamed where it already lies, '
          + 'in its own folder, under its own pattern. Expect a batch of files to turn up as needing a '
          + 'rename on the next scan \u2014 they always did.'
      },
      {
        title: 'A held file says what to do about its name',
        body:
          'Nothing is ever filed under a name that could not be worked out \u2014 that part has not changed. '
          + 'What it says now is where to go: a field with nothing behind it sends you to Identify, and a '
          + 'pattern that is missing or will not fill in sends you to Output.'
      }
    ]
  },
  {
    version: '0.7.5',
    headline:
      'Dragging blocks around in the rule editor works on Windows, and a scan reads out its files '
      + 'in the same order the list puts them in.',
    changes: [
      {
        title: 'The rule editor can be built by dragging again',
        body:
          'On Windows the gesture started and nothing would ever take the block \u2014 the same fault the '
          + 'queue had before 0.7.2, and the same cause: the app keeps the handler that turns files '
          + 'dragged in from Explorer into paths, and that handler takes the page\u2019s own dragging '
          + 'with it. Built from pointer events now, so it behaves the same on every platform, and '
          + 'what you are carrying is drawn under the cursor with a line showing where it would land. '
          + 'The handle is a button too: arrow keys move a condition without a mouse at all.'
      },
      {
        title: 'A scan reads out its files in order',
        body:
          'The list in the window has sorted episode 10 after episode 9 since 0.7.3, but the scanner '
          + 'behind it was still ordering by bytes \u2014 so a long scan counted through the files in one '
          + 'order and then showed them in another. Both read the numbers now.'
      }
    ]
  },
  {
    version: '0.7.4',
    headline:
      'Shift-click ticks a whole run of rows, the queue has tick boxes of its own, and the buttons '
      + 'above a list stay on screen however far down it you are.',
    changes: [
      {
        title: 'Shift-click selects everything in between',
        body:
          'Tick one row, hold shift, tick another, and every row between the two goes with them \u2014 '
          + 'in the library, in Arrivals and in the queue. Shift-clicking a row that is already ticked '
          + 'unticks the run instead, so a selection of three hundred can be undone as quickly as it was '
          + 'made, and a further shift-click grows the same run from where it started rather than from '
          + 'wherever the last one landed. The run is read in the order on screen, filters and sorting '
          + 'included: what is in between is what looks like it is in between.'
      },
      {
        title: 'The queue has tick boxes',
        body:
          'It had none \u2014 every repair had to be stopped one at a time, and the only way to tidy the '
          + 'list was to clear every finished repair at once. Rows now tick like the other two lists, with '
          + 'a Bulk menu over them: Stop, Clear from the list, and Copy reports. Clearing only takes '
          + 'repairs that have finished; one still waiting or running has to be stopped, which tells '
          + 'whatever queued it how it ended instead of dropping it silently.'
      },
      {
        title: 'The buttons above a list stay put',
        body:
          'On Arrivals, Check now, Clear finished, Bulk and the rest scrolled away with the list, so '
          + 'pressing any of them after reading down the page meant scrolling back up first. The list '
          + 'scrolls inside itself now, with its buttons and its column headings fixed above it \u2014 '
          + 'which is what the library and the queue already did.'
      }
    ]
  },
  {
    version: '0.7.3',
    headline: 'Sorting by name counts, so episode 10 comes after episode 9 rather than after episode 1.',
    changes: [
      {
        title: 'Episode 10 sorts after episode 9',
        body:
          'Every list that orders by name \u2014 the library, Arrivals, the folders you browse on a remote '
          + 'machine \u2014 compared the digits in a name one character at a time, which is how "S01E10" '
          + 'came to sit between "S01E01" and "S01E02", and how "Season 10" came to sit above "Season 2". '
          + 'A run of digits is now read as the number it is, so a season or an episode numbered 10 or '
          + 'higher follows 9, padded or not, and a name with two numbers in it ("S10E02") is ordered by '
          + 'both. Names without numbers sort exactly as they did.'
      }
    ]
  },
  {
    version: '0.7.2',
    headline:
      'Dragging a repair up or down the queue works on Windows, and an arrival whose conversion you '
      + 'cancelled stops saying it is still converting.',
    changes: [
      {
        title: 'Reordering the queue works on Windows',
        body:
          'Taking hold of a row\u2019s handle and moving it started a drag that no row would accept \u2014 '
          + 'the cursor sat on the no-entry symbol until you let go. The cause was not the queue: the app '
          + 'keeps the handler that turns files dropped on the window into paths it can read, and on '
          + 'Windows that same handler takes HTML5 drag and drop away from the page. The queue now reorders '
          + 'with pointer events instead, which nothing intercepts \u2014 so it works on Windows, macOS and '
          + 'Linux alike, and on a touchscreen, and dragging files in still works as it did.'
      },
      {
        title: 'A cancelled conversion lets go of the arrival',
        body:
          'Clearing the queue, or cancelling it, before an arrival\u2019s conversion had started left that '
          + 'arrival saying \u201CConverting\u201D for good \u2014 and because that is a working stage, it '
          + 'could not be sent to the queue again either. The repair was dropped without anyone being told '
          + 'how it ended. It now says so, and the arrival goes back to being held, with a note that it was '
          + 'cancelled and nothing was written, ready to be sent again. Cancelling is also no longer '
          + 'reported as a failure: nothing went wrong, you just changed your mind.'
      }
    ]
  },
  {
    version: '0.7.1',
    headline:
      'Two failures that reported themselves as something else: a folder you are not allowed to write in, '
      + 'and a file that will not read back after its tags were written.',
    changes: [
      {
        title: 'A read-only folder now says it is a read-only folder',
        body:
          'A folder the system refuses to let the app write in used to be reported as “ffmpeg exited with '
          + 'code -13” — the errno, negated — which sends you to look at the film. The film is '
          + 'fine. The folder is now named, along with the fact that it is the folder’s permissions and '
          + 'not anything about the file, and the refusals the app had already stepped over on the way there '
          + '(the backup that could not make its folder, the edit that could not open the file) are quoted as '
          + 'the confirmation they always were.'
      },
      {
        title: 'The header write is put back rather than blamed',
        body:
          'The rating, cast and series description are written into the file’s header after ffmpeg has '
          + 'finished, so when the finished file will not read back, that write is the last thing to have '
          + 'touched it — which makes it a suspect and nothing more. The app now puts the header back '
          + 'exactly as ffmpeg left it and reads again. If the file reads, the repair is kept and the missing '
          + 'tags are reported; if it still does not, the header is ruled out in as many words and the output '
          + 'ffmpeg produced is named as the cause.'
      }
    ]
  },
  {
    version: '0.7.0',
    headline:
      'The arrivals list sorts, keeps what you dismissed instead of hiding the decision, and finds out '
      + 'what a file is by its name rather than by its path \u2014 then tags it the way Subler would.',
    changes: [
      {
        title: 'A list you can sort, and a dismissal you can see',
        body:
          'Every column on Arrivals sorts, and the choice is remembered. Dismissing an arrival no longer '
          + 'makes the row disappear: it stays, greyed and marked Dismissed, with a button to offer it again, '
          + 'because a decision you cannot see is one you cannot undo. \u201CHide dismissed\u201D puts them '
          + 'away when you would rather not look at them, and the app forgets a dismissal by itself once the '
          + 'file is no longer in any folder it watches.'
      },
      {
        title: 'Bulk, at the top of the list',
        body:
          'Select some arrivals and the Bulk menu does Rescan, Look up metadata, Convert to hold, Dismiss and '
          + 'Restore over all of them, each with its own count \u2014 the same menu, in the same place, as the '
          + 'Library tab.'
      },
      {
        title: 'Matched by name, not by path',
        body:
          'Radarr and Sonarr are now asked what they are downloading and what they have just imported, not '
          + 'only what is in their libraries, because a file that landed two minutes ago is named in the queue '
          + 'and nowhere else. A match is made on the name of the file or the folder it came in, so a download '
          + 'that has been moved since is still recognised. It is still a match and not a resemblance: the '
          + 'names have to agree exactly once punctuation and case are set aside, a folder called '
          + '\u201Cdownloads\u201D never counts, and a short name cannot claim a folder that merely starts '
          + 'with it.'
      },
      {
        title: 'Look up metadata now fills the answer in',
        body:
          'It used to find three possibilities and tell you to go and choose. It now applies the best one and '
          + 'says how it knows: a service that fetched the file is reported as fact, a database that matched '
          + 'the name says so, and a doubtful match says what is doubtful about it \u2014 the year disagrees, '
          + 'or there was no year to confirm it. The unattended pass has not changed: it still holds anything '
          + 'it cannot be certain of, because nobody is watching it at four in the morning.'
      },
      {
        title: 'The tags Apple\u2019s players actually read',
        body:
          'Cast, directors, producers, screenwriters, composer and studio are written, along with the '
          + 'certificate in the form a player understands and a flag saying whether the picture is SD, 720p, '
          + '1080p or 4K \u2014 measured off the file itself rather than taken from a database. The mapping is '
          + 'Subler\u2019s, down to the entries that look wrong and are not: a film\u2019s Artist is its '
          + 'director, an episode\u2019s Album is \u201CSeries, Season 5\u201D, and the TV Episode ID of '
          + 'S05E14 is 514.'
      }
    ]
  },
  {
    version: '0.6.0',
    headline:
      'The languages you actually use sit at the top of every list, tracks are named for what they are, '
      + 'and the metadata screen writes most of what Subler does \u2014 including the three fields ffmpeg cannot.',
    changes: [
      {
        title: 'Preferred languages, and pickers that open at the top',
        body:
          'Settings \u2192 Metadata takes a list of the languages you actually use, and they go to the top of '
          + 'every language list in the app, in the order you put them in, above the full alphabetical table. '
          + 'The pickers are no longer the browser\u2019s own, because a native dropdown opens scrolled to '
          + 'whatever is already chosen \u2014 which for seventy languages means it opens in the middle of itself '
          + 'with the ones you pinned scrolled off the top. These open at the top, every time. Typing a few '
          + 'letters still jumps, the arrows still move and Enter still chooses.'
      },
      {
        title: 'Tracks are named for what they are',
        body:
          'Video Track, Sound Track, Subtitle Track, Chapter Track \u2014 the names Apple\u2019s own files carry. '
          + 'ffmpeg writes its own, and every tagger before it wrote something different, so a library built '
          + 'over years has the same track called four things. The companion AAC track no longer describes '
          + 'itself either: its codec and channel count are things a player reads off the track, and writing '
          + 'them into the name only put this app\u2019s name in front of you while you watched a film.'
      },
      {
        title: 'Nothing writes an Encoding Tool annotation',
        body:
          'A repaired file used to come out claiming it was made by Lavf, which says nothing about where the '
          + 'film came from and overwrites whatever really made it. It is not written any more. Clearing the '
          + 'tag was not enough \u2014 the muxer writes its own version after the metadata has been applied \u2014 so '
          + 'it is stopped at the muxer, which changes nothing else about the file.'
      },
      {
        title: 'Sixteen more fields on the metadata screen',
        body:
          'Artist, album artist, album, media kind, HD video, track number, TV network, long description, and '
          + 'the episode number and the episode ID as the two separate things they have always been. The ID '
          + 'is a production code rather than a number, so it keeps its leading zeros, and setting the '
          + 'episode number no longer writes itself into it as well.'
      },
      {
        title: 'The rating, the cast and the series description',
        body:
          'Apple keeps these three outside the ordinary tag atoms, and nothing this app shells out to will '
          + 'write them \u2014 ffmpeg drops them and mp4tags has no flag for them. They are written directly into '
          + 'the header instead, where iTunes and Plex read them. The film is never rewritten for it: the new '
          + 'header goes where the old one was when it fits, and is appended with the old one struck out when '
          + 'it does not, so a certificate costs the same on a 40 GB file as on a 40 MB one.'
      }
    ]
  },
  {
    version: '0.5.9',
    headline:
      'An arrival nothing could name can be named by hand, converted into the hold folder, and asked '
      + 'about again \u2014 and the list works the way the library list does.',
    changes: [
      {
        title: 'Say what an arrival is',
        body:
          'Most of what sits held is there because nothing could say what it was. Identify opens the '
          + 'same lookup the library uses, with the saving taken off: nothing is written to the file '
          + 'that arrived, which still belongs to the download client and may still be seeding. What '
          + 'you say it is lives on the arrival until something is made from it.'
      },
      {
        title: 'Convert it into the hold folder on request',
        body:
          'The same machinery the automatic pass runs, with the last step removed. It produces an m4v '
          + 'that passes the rules, named and tagged from whatever said what the file is, and parks it '
          + 'in the hold folder rather than placing it in the library \u2014 so the result is there to '
          + 'look at before anything is filed. The file that arrived is still only read.'
      },
      {
        title: 'Ask Radarr or Sonarr again',
        body:
          'A download usually lands before the service that fetched it has finished importing it, so '
          + 'the answer a minute later is often the one that was missing at the time. A queue saying it '
          + 'put that file at that path is knowledge and is taken as fact. A search matching a release '
          + 'name is a guess, however good it looks, so the closest few are reported for you to '
          + 'recognise and none of them is acted on.'
      },
      {
        title: 'The arrivals list works like the library list',
        body:
          'Tick boxes with a select-all in the header row, so several files can be converted, retried '
          + 'or dismissed at once. Resizable columns, including the day and time each file turned up. '
          + 'The actions for a row are now icons on the row itself rather than buttons under it.'
      }
    ]
  },
  {
    version: '0.5.8',
    headline:
      'A film that ended up in its folder twice can be cleared out, and a folder holding two copies no '
      + 'longer stops its backups being removed.',
    changes: [
      {
        title: 'Duplicate copies in the library folder can be removed',
        body:
          'The same loop that filled the backup folders left copies in the library folder itself \u2014 '
          + '“Film (3)” sitting beside “Film”, the full size of the film, shown by Plex as a second '
          + 'version and cleaned up by nothing. Settings has a new button for them. One copy of each film '
          + 'is kept: the plainly named one, and the larger where the name does not decide it. It is read '
          + 'back by ffprobe before anything beside it is removed, and a copy differing from it by more '
          + 'than a tenth is left alone — at that distance one of the two has been re-encoded or left '
          + 'half written, and no rule here can say which one you want. It is a separate button from '
          + 'Remove all backups because these are files in the library proper.'
      },
      {
        title: 'A folder holding the film twice no longer keeps its backups forever',
        body:
          'Deciding whether a backup can go means finding the film it was taken from. Two files answering '
          + 'to one name used to read as an ambiguity about which film it was, so every backup in that '
          + 'folder was kept — and those were exactly the folders with the most to clear. Copies of one '
          + 'film are now treated as what they are: one of them is picked to vouch for the film, the '
          + 'plainly named one unless it is a stub and the other is whole. Where nothing but size '
          + 'connects two files, as in a season folder full of episodes within a few per cent of each '
          + 'other, guessing is still refused.'
      }
    ]
  },
  {
    version: '0.5.7',
    headline:
      'Backup folders left by older builds are recognised at last, and no backup is removed until the film it was taken from has been found and read back.',
    changes: [
      {
        title: 'Backups from older builds are no longer offered as films to repair',
        body:
          'A backup folder is hidden and its name ends in “-backups”. Until now only the one name this '
          + 'build writes was recognised, so a backup folder left by a build from before the app was renamed '
          + 'was walked like any other folder: the original inside it was listed as a film of its own, and '
          + 'repairing it wrote the result back into that folder and moved what had been there into a new '
          + 'backup folder nested inside. The next scan found the result and offered it again — Film (2), '
          + 'Film (3) — a full-size copy each round and the real film never touched. Backup folders are '
          + 'now recognised by that shape instead of by one name, so a scan steps over all of them, and a '
          + 'repair asked for a file inside one refuses it outright.'
      },
      {
        title: 'Nothing is removed until the film is found, sized and read back',
        body:
          'Removing a backup is not undoable, and the reason to keep one is that a repair might have gone '
          + 'wrong — so a date alone is no longer enough to delete it. Before any backup goes, the film '
          + 'it was taken from has to be in the library folder beside it, within a tenth of its size, and '
          + 'readable by ffprobe. A film that is the right size and will not open is the case every cheaper '
          + 'check waves through, and the one where losing the backup loses the film. Anything that fails is '
          + 'kept and the reason is given. This governs the automatic clear-out as well as the button.'
      },
      {
        title: 'Remove all backups sees what it never could before',
        body:
          'It now finds backup folders under any name, and goes down into a backup folder nested inside '
          + 'another — where, on a library this happened to, most of the wasted space turned out to be. '
          + 'It reports how much it actually gave back, how many it kept, and why it kept them.'
      },
      {
        title: 'A re-encoded film keeps its backup',
        body:
          'A real re-encode makes a much smaller file, which from the outside looks exactly like a repair '
          + 'that stopped half way through writing. Nothing can tell those apart from size alone, so the '
          + 'backup is kept and the reason says which it might be. Remuxed files — almost all repairs '
          + '— are within a tenth of their backups and clear normally.'
      }
    ]
  },
  {
    version: '0.5.6',
    headline:
      'The window moves on a Mac, the queue starts repairing as files arrive, backups are no longer listed as films to fix, and both naming patterns come set.',
    changes: [
      {
        title: 'The window can be moved on a Mac',
        body:
          'Dragging the title bar did nothing, while double-clicking it still zoomed the window. The app '
          + 'draws its own title bar, so that strip is the only thing there is to move the window by — and '
          + 'the request to move it was being refused by the window’s own permission list, which allowed '
          + 'the zoom and not the drag. Both are allowed now.'
      },
      {
        title: 'The queue starts work as files arrive, not after the last one',
        body:
          'Every file is read on its way into the queue, so adding a large selection takes a while — and '
          + 'nothing started until all of it was in. That was deliberate, to keep the first repair from '
          + 'competing with the rest of the reading for the disk, but what it bought was a queue sitting '
          + 'visibly idle for the part of the wait you actually watch. Each repair now begins as soon as its '
          + 'own file is in: the first rows are running while the last are still being read.'
      },
      {
        title: 'Backups are no longer listed as films to repair',
        body:
          'A repair keeps the original in a .videofilefixer-backups folder beside it. A scan has always '
          + 'walked past those folders — but a file handed to the scan by name is never walked, and '
          + 'Refresh all hands it every row that has no folder recorded. So a backup that got into the list '
          + 'once was found again every time, shown with the very faults that had been repaired out of the '
          + 'file replacing it, and could not be put right by repairing it. Several backups of one film read '
          + 'as Film, Film (2), Film (3). They are now refused wherever the path comes from, and any already '
          + 'in your list are dropped the first time this version starts.'
      },
      {
        title: 'Both naming patterns come set',
        body:
          'Films are named “{title} ({date})” and episodes “{show} S{season}E{episode} - '
          + '{title}” unless you have set your own. The patterns used to start empty, which meant every '
          + 'name was left alone and nothing said so. Expect files whose only fault is their name to appear '
          + 'as Fixable after this update — that repair copies nothing and takes no longer than renaming '
          + 'them yourself. A pattern you cleared on purpose stays cleared, and still means “leave names '
          + 'alone”.'
      },
      {
        title: 'A rename no longer changes the extension of a file it is not converting',
        body:
          'With the MKV check switched off, an .mkv could be offered a rename to .mp4. A rename copies '
          + 'nothing, so that would have put an MP4 name on a Matroska file and misled every player that '
          + 'trusts the extension. The extension now only changes when the file really is being rewritten '
          + 'into the other container.'
      }
    ]
  },
  {
    version: '0.5.5',
    headline:
      'Clear list and Remove all backups no longer act before you answer the question, metadata lookups work again, and a file whose name does not match your pattern is offered as a repair.',
    changes: [
      {
        title: 'A question is waited for before anything happens',
        body:
          'Clear list cleared the list the moment it was pressed \u2014 the dialog appeared afterwards and '
          + 'Cancel did nothing. Remove all backups had the same fault and a worse consequence: it removed '
          + 'every original the app had kept, whichever button you chose. In a Tauri window the browser\u2019s '
          + 'confirm box is replaced by one that answers later, and the old code read the unanswered question '
          + 'as a yes. Questions now go through the app rather than the page, so there is no longer a version '
          + 'of them that can be asked and not waited for.'
      },
      {
        title: 'Metadata lookups work again',
        body:
          'Every lookup failed before it reached the network, because the call into the native side was '
          + 'missing an argument it requires. From the bulk screen that showed as an error about a missing '
          + 'key; from a single file it showed as nothing at all \u2014 Search sat there and no results ever '
          + 'came. There is now one function that makes that call, so no caller can get its shape wrong, and '
          + 'a service that cannot be reached is reported as a service that cannot be reached rather than '
          + 'leaving a screen waiting for ever. Watch folders were asking Radarr and Sonarr the same broken '
          + 'way and silently falling back to timing files; that works now too.'
      },
      {
        title: 'A name that does not match your pattern is offered as a repair',
        body:
          'A file whose name does not match the pattern under Output now says so and can be put right from '
          + 'the list. It was always able to do this \u2014 a repair with nothing else to do renames the file '
          + 'and copies not one byte \u2014 but nothing ever reported it, so such a file sat in Passed and the '
          + 'rename was never offered to anybody. It costs nothing however large the file is, and the row '
          + 'says \u201crenamed\u201d rather than claiming a repair it is not doing.'
      },
      {
        title: 'Re-encodes produce HEVC by default',
        body:
          'A re-encode is the one repair that costs hours and a generation of quality, so it should buy '
          + 'something back: HEVC is about half the size of H.264 at the same quality, and the files this app '
          + 're-encodes are the large ones. Every encoder it can use produces it. H.264 is still one click '
          + 'away under Transcoding for a fleet with something old on it.'
      },
      {
        title: 'The window can be moved on a Mac',
        body:
          'The app draws its own title bar, and on macOS that strip could not be dragged \u2014 it was marked '
          + 'as a drag region the way Electron wants, which the Mac\u2019s web view ignores entirely. It is '
          + 'marked the way Tauri wants now, so the window moves, and double-clicking the strip zooms it.'
      },
      {
        title: 'A repair report says what the file calls itself',
        body:
          'The report you copy from a failed repair now carries the file\u2019s own tags and the name the '
          + 'pattern would give it \u2014 the fields every rename is decided from. It also spells out which '
          + 'tag an episode number came from, because an MP4 keeps two and only one of them is the number.'
      }
    ]
  },
  {
    version: '0.5.4',
    headline:
      'Episodes tagged by iTunes, Subler or MetaX are no longer renamed to the wrong number, and a repair that fails inside ffmpeg says which track it was.',
    changes: [
      {
        title: 'Episodes keep their own numbers',
        body:
          'An MP4 holds two different things about an episode: `tves`, the number, and `tven`, a free-form '
          + 'ID. This app read the number out of the second, which is right for a file it tagged itself and '
          + 'wrong for every file iTunes, Subler or MetaX tagged \u2014 those put a production code in '
          + '`tven`, and for television that code is usually the season and episode run together. So a '
          + 'correctly named S2E2 read back as episode 202, and a repair with a naming pattern set renamed '
          + 'the file to S2E202. The number now comes from the atom that holds numbers, and is written to '
          + 'both. If a repair has already renamed files this way, repairing them again puts the names back.'
      },
      {
        title: 'A failed repair says which track ffmpeg refused',
        body:
          'ffmpeg names the stream it would not write in its own numbering \u2014 \u201caost#0:2\u201d is '
          + 'the third audio stream it was asked to produce, which is not a number shown anywhere else in '
          + 'the app, and working out which track it meant took replaying the whole mapping by hand. A '
          + 'failure now names the track the way every other screen does, and where the muxer refused a '
          + 'packet it says what to do about it: that track\u2019s own data is the problem, so remove it on '
          + 'the metadata screen or re-encode the file.'
      },
      {
        title: 'A lookup no longer rewrites a file to set tags it already has',
        body:
          'Writing metadata folded into a whole repair wrote every tag it was given, whether or not the file '
          + 'already said it \u2014 so anything that re-read an already-tagged file copied the whole thing '
          + 'from end to end to change nothing. It compares first now, the way saving an edit on its own '
          + 'always has, and the two paths share the one comparison.'
      },
      {
        title: 'The retry after a bad write stops blaming your network',
        body:
          'When a repair written to the temp folder could not be read back, the app suggested a network '
          + 'share might still be catching up \u2014 about a file that never went near the library. It now '
          + 'says that only when the file was written to the destination.'
      }
    ]
  },
  {
    version: '0.5.3',
    headline:
      'A watch folder takes what your download client finishes, converts it, names it and files it away \u2014 and holds anything that does not pass. One thing can be changed across a whole selection at once.',
    changes: [
      {
        title: 'Watch folders',
        body:
          'Name a folder your download client writes into, and what lands there is carried all the way into '
          + 'your library: converted to an m4v, tagged from what Radarr or Sonarr says it is, named by a '
          + 'pattern and filed where Plex expects it \u2014 a folder per film, a season folder per episode. '
          + 'Radarr and Sonarr are asked whether a download has actually finished rather than it being '
          + 'guessed at from the file; anything they have not heard of waits until it stops changing. '
          + 'Nothing in a watched folder is moved, renamed or deleted \u2014 it is only read, so a torrent '
          + 'goes on seeding. It runs while the app is open, and there is a new Arrivals tab showing what '
          + 'each file is doing and what was decided about it.'
      },
      {
        title: 'Anything that does not pass is held, not filed',
        body:
          'A converted file is read back and the same rules the library uses are asked about it. One that '
          + 'still has something wrong goes to a hold folder instead of your library, with the findings '
          + 'attached and a button to place it anyway. A file nothing could identify, or whose name could '
          + 'not be worked out, is held too \u2014 a film filed as '
          + '\u201cthe.movie.2019.1080p.x264-GROUP\u201d costs more to find later than one sitting in hold.'
      },
      {
        title: 'One change, across a whole selection',
        body:
          'Bulk \u2192 Edit tracks sets the video track\u2019s language on every file you have ticked. It '
          + 'shows which of them disagree before anything is written \u2014 \u201c312 will change, 88 '
          + 'already say English\u201d \u2014 and the ones that already say it are left out of the run '
          + 'rather than queued and skipped. Written into each file where it lies, so a library is a '
          + 'minute rather than a week.'
      },
      {
        title: 'Saving one change keeps you where you were',
        body:
          'Saving an edit on its own no longer throws you to the queue. It is a few bytes written into the '
          + 'file, usually finished before the queue has finished drawing, and the row you were looking at '
          + 'now re-reads itself when it is done. The metadata screen also reads the file before it opens, '
          + 'so what you are editing is what is on disk rather than what the last scan found.'
      },
      {
        title: 'A saved edit that changes nothing says so',
        body:
          'An edit whose values the file already holds used to be answered with \u201cAlready Plex-ready '
          + '\u2014 nothing to change\u201d, which reads as the app having lost it. The queue now says the '
          + 'file already says what you asked for, and lists what that was. Writing a tag a file already '
          + 'carries no longer rewrites the file either, which it had been doing on every lookup.'
      }
    ]
  },
  {
    version: '0.5.2',
    headline: 'A file repaired in an earlier run stops being offered for the repair it has already had, tracks can be removed by hand, and the lists\u2019 columns can be dragged.',
    changes: [
      {
        title: 'The list learns what the queue just read',
        body:
          'Every file is probed again on its way into the queue, and that reading \u2014 not the one the row was '
          + 'built from \u2014 is what the repair is decided by. It used to be thrown away, so a file already put '
          + 'right went on being listed as needing the same repair: queued again, skipped again, for ever. The '
          + 'row is now corrected from what the queue read.'
      },
      {
        title: 'A skipped repair explains itself with the file it actually read',
        body:
          'The report for a job was written from the library row, which is as old as the last scan. A skipped '
          + 'file could print \u201cnothing to change\u201d directly underneath a blocker and a two-step plan that no '
          + 'longer applied to it. A job now carries the analysis it was decided from, and that is what its '
          + 'report describes.'
      },
      {
        title: 'Tracks can be removed by hand',
        body:
          'Each track on a file\u2019s metadata screen has a delete button. A removed track is struck out until '
          + 'the file is written, and one click puts it back. The last video track and the last audio track '
          + 'stay, and the screen says why. Taking a track out means writing the file again without it, so the '
          + 'cost shown is the copy it really is, not a header edit.'
      },
      {
        title: 'The columns can be dragged',
        body:
          'Drag the edge of any heading in the library or the queue to resize that column; double-click it to '
          + 'put it back, or press Escape part-way through a drag. Columns you have not touched keep the width '
          + 'they had, including the narrower one a small window uses. The queue, which had no headings at all, '
          + 'now has them.'
      }
    ]
  },
  {
    version: '0.5.1',
    headline: 'A repair copied back onto a network share is no longer thrown away at the last step.',
    changes: [
      {
        title: 'A finished copy onto a share is kept',
        body:
          'After copying a repair back out of the temp folder, the file was flushed to disk in the one way '
          + 'macOS offers for a local drive \u2014 asking the drive itself to commit. A network share has no '
          + 'drive to ask and answers that it cannot, which was read as a failed copy, so a repair that had '
          + 'already arrived in full was discarded and the original put back. The flush now settles for what '
          + 'the share can do.'
      },
      {
        title: 'A flush that genuinely fails still stops the repair',
        body:
          'Only \u201cthis filesystem has no such thing\u201d is accepted. A share that is full, disconnected or '
          + 'refusing still fails the repair and leaves the original where it was, which is the whole point '
          + 'of checking.'
      }
    ]
  },
  {
    version: '0.5.0',
    headline: 'Repairs can be copied back from the temp folder several at a time, and the queue measures whether that is actually faster.',
    changes: [
      {
        title: 'Several files can be copied back at once',
        body:
          'A repair written to a temp folder is copied back to the library when it finishes, and until now '
          + 'those copies waited for each other, one file at a time. Output now has a checkbox for copying '
          + 'several back at once and a number for how many \u2014 at most the number of files being worked on, '
          + 'since a copy belongs to a repair. It is off to begin with, because more streams is not always '
          + 'faster.'
      },
      {
        title: 'The queue measures the link and says what to set',
        body:
          'Whether a second copy adds speed or merely halves the first one depends on the share, the disk '
          + 'and the network, and the only way to know is to measure. While copies are running the queue '
          + 'credits every byte to the number of copies in flight at the time, so it can compare one stream '
          + 'against two on the link itself. When one is clearly faster it offers the better setting above '
          + 'the job list, with both rates, and applies it to the running queue when you accept.'
      },
      {
        title: 'It stays quiet unless it is sure',
        body:
          'No suggestion appears until a setting has had twelve seconds and 192 MB to prove itself, and none '
          + 'appears for a difference under twelve per cent. If copies are queueing and only one setting has '
          + 'ever run, the queue offers to try one more and says plainly that it is an experiment it will '
          + 'then measure.'
      }
    ]
  },
  {
    version: '0.4.1',
    headline: 'Typing into a Settings field no longer sends the cursor to the end of it.',
    changes: [
      {
        title: 'The cursor stays where you put it',
        body:
          'Every field in Settings saves as you type, and the text on screen was only replaced once the save '
          + 'came back. That put the cursor at the end of the field on every character, so correcting the '
          + 'middle of a translation endpoint, a binary path or a remote host meant retyping the rest of it. '
          + 'What you type now appears at once and is saved behind it.'
      },
      {
        title: 'Fast typing cannot be undone by a slow save',
        body:
          'Each character was its own save, each save answered with a whole copy of the settings, and those '
          + 'answers need not come back in the order they were sent. A slow one could put a field back as it '
          + 'was several characters ago. A save may now only set a field that nothing newer has changed.'
      }
    ]
  },
  {
    version: '0.4.0',
    headline: 'The app is now called Video File Fixer, and a repair written to a temp folder lands under the film\u2019s own name.',
    changes: [
      {
        title: 'A new name, and a fresh start for settings',
        body:
          'Everything it keeps \u2014 your scan folders, the rest of Settings, any Whisper model you downloaded '
          + 'and every saved SSH host key \u2014 lives in a folder named after the app. Renaming the app means a '
          + 'new folder, so this version opens as a new install would. Point it at your library again and '
          + 'download any model you use. The old folder is left alone, and the previous version still starts '
          + 'with everything in it.'
      },
      {
        title: 'Older backup folders are no longer skipped',
        body:
          'Backups used to go into a hidden folder named after the old app, and a scan stepped over it. This '
          + 'version only knows the new name, so a library repaired before today will have those old folders '
          + 'walked and every original inside one listed as a film to repair. Rename each one to '
          + '.videofilefixer-backups, or delete the ones you no longer want, and they go back to being skipped.'
      },
      {
        title: 'The repair is copied straight onto the film\u2019s own name',
        body:
          'With a temp folder set, the finished file used to be copied next to the film under a temporary name '
          + 'and then renamed. Now the original is moved into the backup folder first and the repair is copied '
          + 'directly to where it was, under its own name \u2014 one pass over the link instead of two. If the '
          + 'copy does not finish, the half-written file is removed and the original goes straight back.'
      },
      {
        title: 'A copy back no longer fails on permissions',
        body:
          'Copying out of the temp folder also tried to carry the file\u2019s permissions, access lists and '
          + 'extended attributes across. A share, or any disk that is not APFS, refuses those \u2014 and the copy '
          + 'then failed with \u201cOperation not permitted\u201d after writing every byte. Only the bytes are '
          + 'copied now, and the new file takes the permissions its folder gives anything else.'
      }
    ]
  },
  {
    version: '0.3.13',
    headline: 'With a temp folder set, files are read several at a time and written back one at a time.',
    changes: [
      {
        title: 'One copy reaches the library at a time',
        body:
          'Several repairs at once suit a share well while they are reading \u2014 that is what Files at once is '
          + 'for. The copy at the end is the opposite: all write, all to the same place. Two of those at once '
          + 'make a disk seek between two streams and a share split its upstream in half, and both land later '
          + 'than they would have done in turn. So the copies now go one at a time.'
      },
      {
        title: 'Waiting to write does not cost a reading slot',
        body:
          'A repair that is copying has nothing left to read, so it gives its place in the queue up for the '
          + 'duration and another file starts being read behind it. Files at once now means what it says even '
          + 'while a copy is running: set it to two and two files are read while a third is written. The queue '
          + 'never runs more than one file ahead of the copies, so the temp folder holds at most one more film '
          + 'than Files at once, however long the queue is.'
      },
      {
        title: 'The wait is shown and measured',
        body:
          'A file waiting its turn says so in the queue, and the time it waited is recorded apart from the time '
          + 'it spent copying \u2014 so a repair that waited twenty minutes is not read as a copy that took '
          + 'twenty minutes. If the waits are adding up, the timing report says so and names the setting to '
          + 'change.'
      }
    ]
  },
  {
    version: '0.3.12',
    headline: 'Repairs can be written to a fast local disk first, and copied to the library once.',
    changes: [
      {
        title: 'Write through a temp folder',
        body:
          'Output now has a temp folder setting. Point it at a fast local disk and a repair is written there '
          + 'rather than across the network: ffmpeg writes a mux as thousands of small blocks, which is the '
          + 'slowest way to use a share, and the share then takes one sequential copy of a file that is '
          + 'already whole. Nothing happens to the original until that copy is back beside it and checked '
          + 'byte for byte \u2014 only then is the original moved aside and the repair renamed into its place, '
          + 'so a copy that fails costs the copy and nothing else. Backups are kept or removed exactly as '
          + 'before. The folder is ignored where it would not help: in remote mode, and for any repair whose '
          + 'destination turns out to be on the same disk.'
      },
      {
        title: 'Dolby Vision and subtitle muxes use it too',
        body:
          'Converting a Dolby Vision profile 7 stream writes a working file the size of the film\u2019s video '
          + 'track, and putting subtitles into a film rewrites the whole film. Both went to the share; both '
          + 'now go to the temp folder when one is set.'
      },
      {
        title: 'Leftovers from a repair that crashed are recognised again',
        body:
          'A repair writes to a hidden working file and deletes it however it ends, so only a crash leaves one '
          + 'behind. The pattern that recognises those names still expected a process id, which a webview does '
          + 'not have \u2014 so for several releases the app did not know its own leftovers: a full-size copy of '
          + 'a film was never swept, and the next scan read it as a film in the library. Fixed, and the temp '
          + 'folder is swept before each repair that uses it.'
      }
    ]
  },
  {
    version: '0.3.11',
    headline:
      'The track that should play is written first, and one change to a file can be saved without rewriting it.',
    changes: [
      {
        title: 'The right track is written first, not just flagged',
        body:
          'Many Plex clients never read the default flag \u2014 they play whichever audio track comes first and ' +
          'nothing else. So a file with every flag set correctly still opens on the commentary, or in the ' +
          'wrong language, on half the devices in a house. The track that should play is now moved to the ' +
          'front of the file as well as flagged, and the same for the subtitle that should come up. It only ' +
          'asks for a move where the first track would really play as the wrong thing \u2014 another language, ' +
          'a commentary, or image subtitles that a client would burn into the picture \u2014 because moving a ' +
          'track means rewriting the file, and two English tracks play the same either way.'
      },
      {
        title: 'Save one change without rewriting the film',
        body:
          'The metadata screen now offers Save this alone beside Save and repair, and costs both before you ' +
          'choose. A language tag or a default flag is a fixed-width field, so saving it on its own writes a ' +
          'few bytes where the file lies \u2014 no copy, however large the film \u2014 and the file is then read ' +
          'again on its own. That order matters: a video track that says it is Japanese changes which audio ' +
          'track should play, and therefore which should come first, so the scan after the edit is the one ' +
          'that knows what it is looking at.'
      },
      {
        title: 'Matroska headers can be edited in place too',
        body:
          'Writing a language tag or a default flag straight into the header used to be an MP4 privilege, ' +
          'which left most of a disc-ripped library copying 60 GB to change three letters. MKV does it now ' +
          'as well. Matroska leaves out a field that holds its default value, though, so a track that does ' +
          'not say what language it is has nowhere to write one \u2014 that file is still copied, and the job ' +
          'log says exactly why.'
      }
    ]
  },
  {
    version: '0.3.10',
    headline:
      'A repair says it is running while it is running, and a Dolby Vision conversion says how far it has got.',
    changes: [
      {
        title: 'A repair no longer says \u201cQueued\u201d for an hour while it works',
        body:
          'A repair was not marked as running until ffmpeg was about to be handed a command \u2014 and everything ' +
          'before that point reaches the disk: the checks for an in-place edit, a subtitle pass, and a Dolby ' +
          'Vision conversion that reads the whole film. Converting a 60 GB profile 7 film is an hour of work ' +
          'that was spent under a word meaning it had not begun, which is most of why a queue doing exactly ' +
          'what it should looked like one that had died. The time a repair took is measured from the same ' +
          'moment now, so a conversion that ran first counts as part of what it cost.'
      },
      {
        title: 'A Dolby Vision conversion reports what it has written',
        body:
          'Neither program in it will say: ffmpeg\u2019s progress goes down the pipe into dovi_tool, and dovi_tool ' +
          'draws a progress bar for a terminal rather than reporting to whatever started it. So the file ' +
          'being written is asked its size every few seconds, and the row says how much is there. No ' +
          'percentage \u2014 how much smaller the result is than the film is exactly what the conversion is ' +
          'deciding, and a percentage would be a guess that stops at seventy.'
      }
    ]
  },
  {
    version: '0.3.9',
    headline:
      'A repair can no longer die without telling you \u2014 and on Windows, Dolby Vision profile 7 films were all dying of a program that never made it into the installer.',
    changes: [
      {
        title: 'A queue that looked stuck was full of repairs that had already failed',
        body:
          'A repair that went wrong in a place nothing was expecting reported nothing at all. The queue did ' +
          'everything right \u2014 it freed the slot and started the next one \u2014 but the row went on saying ' +
          '\u201cQueued\u201d for good. Pick eight files, have seven of them fail instantly, and what is left looks ' +
          'exactly like a broken queue: one repair running and seven rows apparently waiting their turn ' +
          'behind it. A repair now either says what became of it or the queue says it for them.'
      },
      {
        title: 'Windows never had dovi_tool, so every profile 7 film failed',
        body:
          'Converting Dolby Vision profile 7 needs dovi_tool, and the Windows installer has never contained ' +
          'it. The build fetched it correctly and then failed to put it in place \u2014 the runner unpacks on one ' +
          'drive and builds on another, and moving between them needs a copy rather than a rename. Fetching ' +
          'it is allowed to fail without failing the release, so the build went green and said nothing. ' +
          'Windows builds now ship it, and profile 7 films convert as they always should have.'
      },
      {
        title: 'Save diagnostics… now saves',
        body:
          'It did nothing at all \u2014 no file, no dialog, no error. The window had never been given permission ' +
          'to open a save dialog, so asking for one failed silently. It works, and if it ever fails again it ' +
          'says so and points at Copy instead.'
      }
    ]
  },
  {
    version: '0.3.8',
    headline:
      'When something stalls, the app can now say what it is waiting on \u2014 and one unreadable file no longer takes the rest of a batch down with it.',
    changes: [
      {
        title: 'Diagnostics says what the app is waiting on',
        body:
          'A queue that appears stuck looks the same whether it is holding while a batch arrives, out of slots, ' +
          'or sitting on one call to a file server that has not come back \u2014 and the log could not tell them ' +
          'apart, because a call that hangs never gets as far as logging anything. Queue \u2192 Diagnostics now ' +
          'opens with every call that started and never finished, and how long ago. Underneath it: where the ' +
          'queue stands, what every kind of call cost, and a timestamped account of what the app did. Copy it ' +
          'or save it to a file. Nothing that could be a password or an API key is written into it.'
      },
      {
        title: 'A repair reports itself during the checks that come before it',
        body:
          'Two checks run before a repair commits to anything \u2014 whether the tags alone would do, and whether ' +
          'the header can be edited where it lies rather than the file being rewritten. Both reach the disk, ' +
          'and on a network share either can take a long time. The row reads \u201cConnecting\u201d throughout, which ' +
          'on a slow share is indistinguishable from a repair that has not started. They are now timed and ' +
          'named in the report.'
      },
      {
        title: 'One unreadable file no longer silently cancels the rest of the batch',
        body:
          'Every file is re-probed on its way into the queue, which reaches the disk \u2014 so a file moved, ' +
          'renamed or unmounted since the scan threw, and the throw took the whole batch with it. Every file ' +
          'after it was never queued and nothing said so. It is now one file\u2019s failure, written into the ' +
          'report, and the rest of the selection is queued as asked.'
      }
    ]
  },
  {
    version: '0.3.7',
    headline:
      'The services you already run \u2014 Radarr, Sonarr and Bazarr \u2014 are asked about your files instead of a database being asked to guess at their names.',
    changes: [
      {
        title: 'Radarr and Sonarr are asked first, and they are not guessing',
        body:
          'Looking a film up used to mean reading a title out of \u201cthe.movie.2019.1080p.x264.mkv\u201d and asking ' +
          'themoviedb.org what that might be \u2014 which is the step that gets a film wrong. If you run Radarr or ' +
          'Sonarr, they already know: they put the file where it is. Switch them on under Settings \u2192 Services ' +
          'and they are asked first, with the file\u2019s path, and themoviedb.org is asked only about files they ' +
          'have never heard of. An episode comes from the file Sonarr imported rather than from the numbers in ' +
          'its name, which is the case nothing else gets right when a release is numbered differently from the ' +
          'series. In a bulk lookup, a row matched this way arrives ticked: it is not a better guess, it is not ' +
          'a guess.'
      },
      {
        title: 'Your library manager is told when a file has been replaced',
        body:
          'Video File Fixer repairs \u201cDune (2021).mkv\u201d into \u201cDune (2021).mp4\u201d and moves the original into the backup ' +
          'folder. Radarr\u2019s record still points at the .mkv: the film reads as missing, and on its next ' +
          'search Radarr downloads a replacement for a film sitting exactly where it left it. A finished repair ' +
          'now asks Radarr or Sonarr to look at the folder again \u2014 the same thing their own \u201cManual Import\u201d ' +
          'button does. Nothing happens if you do not run them.'
      },
      {
        title: 'Subtitles can come from Bazarr instead of OpenSubtitles',
        body:
          'Bazarr already has your accounts at every subtitle provider, your languages and your scoring rules. ' +
          'Asking it is asking all of them at once, under settings you decided on once. It does not hand a ' +
          'subtitle back the way a subtitle service does \u2014 it fetches the file into the film\u2019s own folder and ' +
          'answers with nothing \u2014 so Video File Fixer waits for the file to appear and reads what actually arrived, ' +
          'and says so plainly if nothing does. A subtitle that was already there is never mistaken for the one ' +
          'just fetched.'
      },
      {
        title: 'A bulk lookup no longer stops halfway and sits there',
        body:
          'Looking up a selection could stall on \u201cSearching\u2026 4 of 6\u201d for good, with no error and nothing to do ' +
          'but cancel. The flag that stops the searches was being set by a cleanup that ran whenever the window ' +
          'behind the dialog redrew, and nothing ever set it back.'
      }
    ]
  },
  {
    version: '0.3.6',
    headline: 'Drag the queue into the order you want, and a finished repair is no longer thrown away over a question asked too early.',
    changes: [
      {
        title: 'Drag a waiting repair anywhere in the queue',
        body:
          'A scan queues repairs in the order it walked the library, which is nobody\u2019s order of preference \u2014 and ' +
          'the one film you want tonight ends up behind forty others. Every waiting repair now has a grip ' +
          'handle: take hold of it and drop the row wherever you want it, in one gesture. The one at the ' +
          'front of the queue says \u201cnext\u201d rather than \u201cqueued\u201d. The handle takes focus, so the arrow keys move ' +
          'a repair a place at a time without a mouse. What is already running stays where it is: it has a ' +
          'file open and a temporary half written.'
      },
      {
        title: 'A repair is asked twice before it is given up on',
        body:
          'A 13 GB remux across a network share ran for thirteen minutes, ffmpeg finished cleanly, and the ' +
          'result was discarded \u2014 because the share had not caught up with its own write. The index was ' +
          'visible, the data behind it was not, and the check that followed a fraction of a second later read ' +
          'a file that did not add up. The output is now measured against what ffmpeg says it wrote, and the ' +
          'check is tried again a few seconds later. Something genuinely broken still fails every attempt.'
      },
      {
        title: 'Failures say what actually went wrong',
        body:
          'ffmpeg and ffprobe narrate as they work: every decoder complains on the way past, and the sentence ' +
          'naming the real fault is printed last, after all of it. Video File Fixer kept the first line and dropped ' +
          'the rest, so the repair above was reported as an AAC decoder warning while \u201cInvalid data found ' +
          'when processing input\u201d sat on the line below it, discarded. A failed check now quotes the verdict ' +
          'and keeps everything printed underneath it.'
      }
    ]
  }
]

/**
 * `-1`, `0` or `1`, comparing `0.2.10` above `0.2.9` rather than below it.
 *
 * Anything after a `-` or `+` is ignored, and a part that is not a number
 * counts as zero: a version this cannot read sorts low rather than throwing,
 * which at worst shows notes that have been seen before.
 */
export function compareVersions(a: string, b: string): number {
  const parts = (version: string): number[] =>
    version
      .trim()
      .split(/[-+]/)[0]
      .split('.')
      .map((part) => {
        const value = Number.parseInt(part, 10)
        return Number.isFinite(value) ? value : 0
      })

  const left = parts(a)
  const right = parts(b)
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference < 0 ? -1 : 1
  }
  return 0
}

/** Newest first, whatever order the table was written in. */
function newestFirst(notes: readonly ReleaseNote[]): ReleaseNote[] {
  return [...notes].sort((a, b) => compareVersions(b.version, a.version))
}

/** The notes for `version` and everything older, newest first. */
function upTo(version: string, notes: readonly ReleaseNote[]): ReleaseNote[] {
  return newestFirst(notes).filter((note) => compareVersions(note.version, version) <= 0)
}

/**
 * What this run should show, newest first — empty when there is nothing to say.
 *
 * `lastSeen` is the version that last showed its notes, or `undefined` on a
 * machine that has never recorded one. That covers two different people: a
 * fresh install, and someone who updated from a version released before this
 * screen existed. They are told apart by nothing available here, so both are
 * shown the current release and no further back. A new user gets one screen
 * saying what the thing they just installed recently gained, rather than a
 * history of releases they never ran.
 *
 * Skipping versions is not skipping notes: updating from 0.2.4 straight to
 * 0.2.6 shows both. Notes newer than what is running are never shown — a
 * downgraded install is not told about a version it does not have.
 */
export function notesSince(
  lastSeen: string | undefined,
  current: string,
  notes: readonly ReleaseNote[] = RELEASE_NOTES
): ReleaseNote[] {
  const available = upTo(current, notes)
  if (lastSeen === undefined) {
    // Only the current release, and only if it has an entry at all.
    return available[0]?.version === current ? [available[0]] : []
  }
  return available.filter((note) => compareVersions(note.version, lastSeen) > 0)
}

/**
 * What "What's new" shows when it is asked for rather than shown.
 *
 * The newest notes this build has, which is normally its own version — and on
 * a build whose notes were never written, the release before it rather than
 * nothing.
 */
export function latestNotes(current: string, notes: readonly ReleaseNote[] = RELEASE_NOTES): ReleaseNote[] {
  const available = upTo(current, notes)
  return available.length > 0 ? [available[0]] : []
}

/** The releases page, at this version's entry. */
export function releaseUrl(version: string): string {
  return `${RELEASES_URL}/tag/v${version}`
}
