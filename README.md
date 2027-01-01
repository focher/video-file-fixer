# Video File Fixer

A desktop app for macOS and Windows that checks whether your MKV and M4V files
will **direct play** on a remote Plex client — and fixes what it can without
re-encoding.

The problem it solves: a file can sit in your library looking fine and still
make the server transcode on every single play. The usual culprits are not
obvious from the filename — a PGS subtitle track flagged as default, an HEVC
stream tagged `hev1` instead of `hvc1`, 10-bit H.264, a `moov` atom at the end
of the file, or an audio track no client can decode. Video File Fixer finds those,
explains why each one matters, and repairs the ones that can be repaired with a
stream copy.

It also fixes the quieter annoyance: **the wrong audio track playing**.
Video File Fixer treats the video track's own language tag as the file's primary
language and makes sure exactly one audio track — in that language, and never a
commentary track — carries the default flag.

## What it checks

Every check in the list below is a module of its own, and so is every repair.
**Settings → Rules** lists all forty, each with a switch and a plain
English account of what it looks for, how it decides, and what you give up by
turning it off. Nothing is hidden behind a general "strictness" dial: if a rule
is reporting something you do not care about, you can read exactly what it does
and switch that one rule off.

Switching a **check** off means it is never reported. Switching a **repair** off
means the problem is still reported, and listed as something the app will not
fix — which is how you run a library you only ever want remuxed, by turning off
*Re-encode video* and leaving every check running.


**Container**
- MKV, which forces a Direct Stream remux on browsers, Chromecast and several TVs
- MP4 files whose index (`moov` atom) sits at the end, so remote clients stall
- Containers outside Plex's reliable set

**Video**
- Codecs with no or patchy client support (VC-1, MPEG-4 Part 2, VP9, AV1, WMV…)
- 10-bit H.264 (High 10) — no consumer device has a hardware decoder for it
- H.264 levels above the configured ceiling (4.1 by default)
- 4:2:2 / 4:4:4 chroma, interlaced sources, anamorphic pixels, high ref-frame counts
- HEVC in MP4 carrying the `hev1` tag, which Apple clients refuse outright
- Dolby Vision profiles with no HDR10 fallback (profile 5 and 7)

**Audio**
- Lossless and legacy formats that are always transcoded (TrueHD, DTS-HD MA, PCM, WMA)
- Whether *any* track is one every client can play
- Channel counts above 5.1, which most clients downmix

**Subtitles**
- Image-based tracks (PGS / VobSub), which Plex burns in — turning a direct play
  into a full video transcode
- Styled ASS/SSA, which is burned in rather than converted
- Tracks that cannot be stored in MP4 at all

**Tracks and language metadata**
- Missing or non-standard language tags (`en-US`, `fra`, `English` → `eng`, `fre`)
- Missing, duplicated, or wrong-language default audio
- Default subtitles that should not be on, and forced tracks missing the forced flag
- The wrong track written first — many clients ignore the default flag and play
  whichever audio track comes first, so the track that should play is moved to
  the front as well as flagged

## What it does about it

**Scan** a folder and every file in it is probed and kept in the app's
library, which persists between launches. Scanning only reads. Re-scanning a
folder updates its files and drops the ones that are gone; changing a setting
re-evaluates the whole library without re-probing anything. A search box
narrows the list by any part of the path, every column header sorts the table,
and the **Fixable** and **Blocked** chips split the library by whether
Video File Fixer can repair a file at all. **Clear list** empties the library —
Video File Fixer forgets what it has scanned, and the files themselves are untouched.

Nothing is written until you ask, per file or for the selection. A row has an
**Actions** menu in the Library, and the toolbar above each list has one that
offers those of the same actions that make sense over a selection. **Repair** is one of them, and it carries its own
options for how this run goes:

| Repair option | Behaviour |
| --- | --- |
| **Each file's own mode** | Use the file's own mode — see *Repair modes* below. |
| **Lossless fixes only** | Apply every fix that is a stream copy. A file needing a re-encode is skipped. |
| **Allow a re-encode** | Also re-encode the video where a remux cannot fix it, with GPU acceleration where available. |

The dialog re-counts what will happen as you change the option. The row also keeps
a direct **Repair** button, which uses the file's own mode and refuses a file that
mode cannot fix, saying why.

The Library's Rescan is not an action: it re-reads the list, and sits with the
list controls. Arrivals keeps its own Rescan, which takes an arrival from the
top again.

### Settings

Settings has seven sections, each named for the question you arrive with:
**Rules** (what makes a file correct, with the dials each rule reads on its own
card), **Actions** (what you can ask for on a file, and what each does by
default), **Repair modes** (what a repair may do, per folder and file),
**Places** (where repaired files, originals and temporary copies go),
**Connections** (services, keys and the remote host), **Watch folders** (the one
part that acts unattended) and **Advanced** (binaries, extensions, and how hard
this machine works). A dial that more than one rule reads appears on each of
their cards, edits the same value, and says which other rules use it.

Every connection has a **Test** button under its fields. It asks that service,
with the keys as they stand, and says either what answered — the version Radarr
gave back — or which half of it went wrong: a key that was refused, a port with
something else listening on it, a host that is not there, an address whose path
a proxy is eating. Each test is the cheapest call the service offers, and none
of them spends anything: the speech and translation endpoints are asked to list
their models rather than to transcribe or translate.

### Checks and repairs are modules

The rules are not one long function with a settings object threaded through it.
Each one is a small file that says what it is for before it says what it does:

```
src/shared/plex/modules/
  framework.ts     What a check is, what a repair is, and how they talk
  engine.ts        Runs them: checks, then repairs, then the plan
  registry.ts      Every module, in the order it runs
  checks/          One file per thing that can be wrong with a file
  repairs/         One file per thing that can be done about it
```

A **check** reads a file and reports findings. A **repair** reads what the
checks concluded and says what to do. Neither imports the other: a check raises
a finding code, a repair declares which codes it answers, and that is the whole
of the coupling. It is what lets either be switched off without the other
noticing.

Checks run in registry order and each is handed what the ones before it
concluded, because some questions cannot be asked until an earlier one is
answered — whether a subtitle track can stay depends on the container, and the
container depends on what the video and audio turned out to be. The order *is*
the pipeline, rather than a dependency graph pretending the rules are
independent.

Adding a rule means adding a file beside the others and a line in the registry.
Nothing else in the app has to know it exists; it appears in Settings with its
own switch because it described itself.

The checks and repairs that ship with the app are **read-only**: they can be
switched off, but not edited or deleted. They are code rather than settings, so
there would be nowhere to keep a change to one.

### Writing your own rule

**Settings → Rules → New rule** opens an editor with two views of
the same rule, switchable at any time.

**Blocks** is the one that opens first. Everything a rule can ask about is
listed down the side; drag one into the rule, or click it, and it becomes a
condition with a dropdown of only the comparisons that fit — so `video.codec
above 3` is unwritable rather than an error message. Repairs drag in the same
way, conditions can be dragged to reorder, and nothing needs a mouse: every
item in the list is a button too.

Two things the blocks are honest about. The order of conditions **does not mean
anything** — they all have to hold — so dragging one above another is tidying,
not logic. And the four explanations are written from the rule itself unless
you fill them in, so a three-line rule still appears in Settings with the same
account of itself as a built-in one.

**Text** is the same rule as lines. Editing in blocks rewrites the text as you
go, and that rewrite is canonical: the steps come out in a fixed order — name,
explanations, conditions, report, fixes — however they were typed. Your
comments survive, attached to the step they sat above, so a note about a
condition follows that condition when it moves. What is not kept is the order
you wrote the steps in and how you spaced them, because the block editor has no
way to express "this fix was written above that condition" and inventing one
would be inventing meaning the language does not have.

A rule is a few lines, one step per line:

```
name Flag DivX video
when video.codec in divx, dx50, xvid
report blocker "DivX video"
       "No mainstream client can decode DivX, so the server re-encodes
        it on every play."
fix transcode-video
```

| Line | What it does |
| --- | --- |
| `name` | What the rule is called. Required. |
| `when` | One question about the file. Several `when` lines must *all* hold. At least one is required, so a rule cannot match the whole library. |
| `report` | `info`, `warning` or `blocker`, then a title and an optional explanation, both in quotes. |
| `fix` | `transcode-video`, `remux`, `drop-track` or `resync-subtitles`. |
| `summary` / `does` / `how` / `off` | Your own wording for the four explanations. Written for you from the rule if you leave them out. |

Lines starting with `#` are ignored, and an indented line continues the one
above it, so a long explanation can be laid out as a paragraph. The whole
script is un-indented before it is read, so indenting all of it is harmless —
only being indented *further* than the script makes a line a continuation.

A `when` line is a subject, a comparison and a value — `video.codec`,
`audio.channels`, `subtitle.language`, `container`, `file.path` and the rest,
compared with `is`, `is not`, `in`, `not in`, `contains`, `above`, `below`,
`at least`, `at most`, `is set` or `is missing`. The editor lists every subject
with what it means, and says your rule back in English as you type it, which is
how you notice it says something other than what you meant.

Two things worth knowing. A question the file does not answer is never true —
`video.profile is not high` is false on a file that does not say what its
profile is, and `is missing` is the way to ask about silence. And a question
about tracks is asked of every track and matches if any one answers: the tracks
that answered are the ones the finding points at, and the ones `drop-track`
acts on.

**Nothing in a rule is executed.** There are no expressions, no variables and
no way to call anything: a script is read into a handful of comparisons, and
the app compares values. A rule directs the repairs the app already has — it
cannot describe a new way of writing a file, so every ffmpeg command that runs
was still built by code that ships with Video File Fixer.

### Changing what a file says about itself

Everything else in this app decides for itself what a file needs. **Edit
metadata**, on any row, is the one place it is told. A viewer knows things the
file does not say and the rules cannot work out — which audio track they
actually want, that the title is wrong, that a track labelled English is really
the director talking.

The screen holds the file's own tags (title, year, summary, genre, and the
series fields for an episode) and every track, with its name, language, and
whether it plays or appears without being chosen. What you change is shown as a
plan and costed before anything is written, then queued like any other repair.
Nothing is stored while you type: an edit is made, previewed and applied in one
go, so there is no pending edit to go stale against a file that changed
underneath it.

There are two ways to save, and the screen costs both before you choose:

| | |
| --- | --- |
| **Save this alone** | Writes what you typed and nothing else. A language tag or a default flag is a fixed-width field, so it goes straight into the header where the file lies — no copy, however large the film. |
| **Save and repair** | Writes it *and* everything else the rules want done to the file, as one pass. |

Saving on its own is usually the thing to do first, because a language tag is
often the fact the rest is decided from: a video track that says it is Japanese
changes which audio track should play, and therefore which should come first.
Write it, and the file is read again on its own — the scan after it is the one
that knows what it is looking at.

What you set beats what the rules decided about the same track — that is the
point of being able to set it — but the two are merged rather than one
replacing the other, so naming a track does not quietly undo a language tag a
check corrected.

Flags and language tags are written straight into the header, in **MP4 and
Matroska alike** — three bytes for three bytes, with the before and after of
every field listed in the job log and the edit undone automatically if the file
does not read back correctly. Matroska leaves out a field that holds its
default value, though, so a track that does not say what language it is has
nowhere to write one: that file is copied, and the log says why. A **title, or
any file tag, is text of any length** and cannot be slotted into the space the
old one occupied, so setting one rewrites the file either way. The plan says so
before you agree to it.

**Looking a title up.** Settings → Connections takes a credential for
[themoviedb.org](https://www.themoviedb.org) and a key for
[TheTVDB](https://thetvdb.com), and the search box on the metadata screen
fills the tags in from a result. If you run Radarr or Sonarr, you can have
them asked too, and choose the order — see **Your own services** below.

TMDB hands out two and does not make it obvious that either will do: an **API
Key**, which is 32 characters and travels in the address, and an **API Read
Access Token**, which is much longer and travels in a header. Paste whichever
you have — Video File Fixer reads the shape and works out which it is. A token is
never put in a URL, so nothing that logs one gets to keep it.

Either way it is yours rather than one shipped with Video File Fixer: TMDB gives them
away for the asking and asks that they not be passed around, which rules out
putting one inside a program anybody can open. Without one the screen still
works — you type the fields yourself.

The search term is guessed from the file name (`Casino.Royale.2006.1080p…`
becomes *Casino Royale*, 2006) and is editable. **Only that term is sent.**
Nothing else about the file leaves the machine, and nothing is looked up unless
you press the button — there is no background lookup over a library.

The request is made from Rust rather than from the page. The page is allowed to
talk to this app and to nothing else, and widening that to reach an outside host
would widen it for everything else the page could ever be made to do; a command
with the host written into it cannot be pointed anywhere else. Video File Fixer is not
endorsed by or affiliated with TMDB.

**TheTVDB** is the other key that field takes, and it is worth having for one
thing the database beside it is weakest at: the name, the air date and the
summary of a numbered episode, which is exactly what a guessed episode title
gets wrong and what nobody notices until the file is in Plex. A key is
registered at [thetvdb.com](https://thetvdb.com), free under a revenue
threshold and yours rather than one shipped inside this program, for the same
reason as the TMDB one. A user-supported key also has a subscriber PIN, which
has its own field; leave it empty if yours does not, because an empty PIN and
a blank one are different things to their sign-in. The key is traded for a
token that is held in memory for as long as the app runs and is never written
to disk.

Metadata provided by [TheTVDB.com](https://thetvdb.com). Please consider
adding missing information or subscribing. Video File Fixer is not endorsed by
or affiliated with TheTVDB.

### Your own services

Radarr, Sonarr and Bazarr are not alternatives to themoviedb.org and
OpenSubtitles so much as answers to a different question. A database will tell
anybody about any film, and has to be asked about a title guessed out of a file
name — which is the step that gets a film wrong. A library manager is the thing
that *put the file where it is*: it is only useful to somebody who runs it, and
to that person it is right, because it is not guessing.

Settings → Connections takes an address and an API key for each. Nothing here is
required, and with none of them set up everything works as it did.

**Radarr and Sonarr** are told the file's path — that is how they know which
film it is. They are asked once you have ticked them in the naming list under
Settings → Actions, and wherever you put them in it; a service that does not
know the file is skipped and the next is tried. Put them ahead of themoviedb.org
and it is asked only about files they have never heard of, which is the
ordinary case for anything imported by hand. A path match is stated as such on
screen, and in a lookup over a selection those rows arrive ticked: a file name whose year
disagrees with the film's is a fact about the file name.

An episode is taken from the file Sonarr imported rather than from the numbers
in its name. A release numbered differently from the series itself is the case
nothing but a library manager gets right.

A finished repair also **tells them the file has been replaced**. This is the
least visible part and the one that matters most: Video File Fixer turns
`Dune (2021).mkv` into `Dune (2021).mp4` and moves the original into the backup
folder, and Radarr's record still points at the `.mkv`. The film reads as
missing, and on its next search Radarr downloads a replacement for a film
sitting exactly where it left it. One rescan command fixes that — the same
thing their own *Manual Import* button runs. It is sent with the path the
service still knows, since that is the only one it can find the film by, and
only to a service that matched the file itself.

**Bazarr** replaces OpenSubtitles as where subtitles are looked for, if you
switch it on. It already has your accounts at every provider, your languages
and your scoring rules, so asking it is asking all of them under settings you
decided on once.

It does not behave like a subtitle service, and Video File Fixer does not pretend it
does. Its download endpoint answers `204` with an empty body: what it has
actually done is queue the work, and some seconds later the subtitle is written
into the film's own folder. So Video File Fixer notes what is beside the film *before*
asking, waits up to a minute for something new to appear, and reads that — and
says plainly if nothing does. A subtitle the film already had is never mistaken
for the one just fetched.

Addresses typed here are the only outside addresses Video File Fixer will reach beyond
the ones built into it, and they are read from the saved settings when a
request is made rather than passed in alongside one. Naming Radarr on one port
does not let anything reach a different service on another.

### Artwork

A file's picture is the cover art in its MP4 header, which is what Plex shows
as its poster. Video File Fixer can find one for a file that has none, from
several places you choose and order, and over a selection it writes it in
without copying the film.

It is on or off with **Give files artwork** under Settings → Actions, and it
ships on. With it off nothing is read and nothing is asked. Some
files are not given one: a file on its way to Matroska, which has nowhere to
hold a picture, and a file that already carries one. A repair set to Report
only is not given one either, because a hidden picture left beside a film is a
thing written. **Actions → Give artwork**, below, is the exception to the
*looking*: pressing it is the instruction, so Report only is not a reason for
the run to pass a file over, and a picture found for one is counted as *given
a picture* like any other. Writing is not excepted. The repair the run queues
takes the file's own mode, and for a file set to Report only that repair is
skipped on the Jobs tab with nothing written into the file — so a run over a
Report-only folder reports pictures given that are not there. Whoever
put an existing picture there knew something Video File Fixer does not, so replacing it is something you ask for by hand, for the one file
you are looking at, with **Replace the artwork this file already has** on its
metadata screen. That screen also shows the picture a file carries, lets you
copy it out of a file that has one, and takes one pasted in, which is then the
picture that is written; nothing is looked for while one is there.

**Where a picture comes from.** *Where artwork comes from*, in the same
place, lists five sources:

| | |
| --- | --- |
| **Files next door** | The picture another file in the same folder already carries. For a film, another copy or edition of that film, matched by name. For an episode, another episode of the same series where the series is known, the nearest season first. A folder looking alike is why it is first by default. |
| **Apple TV** | Apple's catalogue. Needs no key and no account. |
| **Radarr** | The picture Radarr already holds for the film, fetched from Radarr itself. Films only. Needs its address and key under Connections. |
| **Sonarr** | The picture Sonarr already holds for the series, fetched from Sonarr itself; every episode gets the series' own. Series only. Needs its address and key under Connections. |
| **themoviedb.org** | A poster or backdrop for almost anything. Needs the key from Settings → Connections. |

**The list is the order and the switch.** A ticked source is asked from the
top down and the first with a picture for the file is used. A source that is not
ticked, which Settings lists under *Not asked*, is not asked at all: there is
no separate on/off beside each one, because being in the list is the switch. A
source that has no picture for the file, or that fails, is skipped and the next
is tried. **Shape to fetch** chooses a tall poster or
a wide image from the services, which each give the nearest they have; a
picture copied from a neighbour keeps the shape that neighbour has.

A source can be ticked and still not asked, because it is not set up. Radarr
without an address, themoviedb.org without a key: the row says *Switched on, but
not set up* and says what is missing, and the file is not looked up on its
behalf. Neighbours and Apple need nothing, so they are never in that state.

Radarr and Sonarr ship unticked, for a machine that already has settings as
well as for a new one, so neither is asked about anything until you tick it.
Out of the box the order is files next door, then Apple, then themoviedb.org.
Tick one to switch it on, and move it where you want it.

**Who the file is.** Every source but the folder is asked about a particular
film or series, so something has to say which it is. That is the same naming
list as everywhere else (Settings → Actions → *Who names a file*). It is
consulted at most once for a file and only when the walk reaches a source that
needs the answer, and a run over a selection takes its answer only when it is confident: a
wrong poster written into somebody's film is worse than none. With nothing in
that list set up, such a run can only look next door. Apple is sent the title it is asked
about and nothing else about the file.

**Giving a whole selection artwork.** In the Library, select the files and
choose **Actions → Give artwork**. It goes through them one file at a time, and
**Stop** ends it after the file it is on, which is finished first; what it never reached is left as it
was. It does not write into the films itself: it finds each picture, puts it
beside the film, and queues one repair per file that was given one, to write
it into the header; each shows on the Jobs tab and says there what it did.
Each of those repairs that runs
takes an instant backup first where the file system can, and also gives the
file its name under your naming pattern, where that changes it, as any repair
does.

When it finishes, the banner counts what became of every file, in these words:

| | |
| --- | --- |
| **given a picture** | One was found, and a repair is queued to write it. Not yet written: if the header has no room the repair says *no room beside the header for a picture* and nothing goes into the file, and if the picture is gone by the time it runs, or is not an image, the repair is reported as blocked. |
| **already had one** | The file already carries one, and nothing was asked. |
| **already waiting on one** | A picture is already waiting beside it — one you pasted and have not saved, or one staged for a repair that has not run. Left alone, because it is your choice. |
| **nothing found** | The sources had no picture for it, or could not be asked. The file is untouched. |
| **cannot carry one** | Not an MP4, judged by what is inside as well as by the name; there is nowhere to put a picture. |
| **set to Report only** | This file, or a folder above it, is set to Report only. Nothing was asked and nothing was staged: Report only means nothing is written, and a picture waiting beside the film is a write. |
| **on another machine** | The film is on another machine, with Settings → Connections → Remote host switched on. Skipped. |
| **would have had to be copied** | Repairs are set to be written somewhere other than over the original. Skipped. |
| **could not be looked at** | The one failure. Listed by name with the reason, and the rest of the run carries on. |

The last two before it are refusals and not faults in a file. The banner says
once, for the whole run, how many files each skipped and why. For the second the
fix is Settings → Places → *Write repaired files* → *Replace the original*,
and then running it again. Three answers are decided before either refusal —
*already had one*, *already waiting on one* and *cannot carry one* — so a
selection that already had its pictures says so and is not reported as refused;
any other file is refused before a picture is looked for, *nothing found*
included, because finding that out is the cost the refusal exists to avoid.
*Set to Report only* is asked after both refusals and, like them, before a
picture is looked for.

**It never copies a film for a picture.** A run over a selection refuses what
it could only do by writing the whole film out again, which is what the two
refusals are: a library on another machine, and repairs set to be written
anywhere but over the original. A run over four hundred files would otherwise
be four hundred copies of a library this app is only supposed to read. The one
file whose metadata screen you opened is different, and is treated as such: you
chose it and can watch it finish, so under those same two conditions it takes
the ordinary repair, which does copy the film. And a queued repair reads your
settings when it runs, so switching either of those two on while it waits can
make it copy the film after all.

**It never appends a header.** A picture written into a header that is not
being rewritten goes only where there is room already: the header's own space
and the padding box directly behind it, if there is one with something after it,
which `+faststart` often leaves. Where it does not fit
it is not written, and the job log says why. Making room would mean putting the
header after the film, which is the fault this app exists to fix, and a poster
is not worth that. The rule is the same in Arrivals and for a picture you
pasted. When a file is being rewritten anyway the picture goes in with the
rewrite.

**Arrivals** gives a file coming through a watch folder a picture from the same
list, skipping a file on its way to Matroska and one that already carries a picture, on the file it makes — the one in the
watch folder is not written to.

Pictures from Apple TV come from Apple's catalogue service. No key or account
is involved. These addresses are not a documented interface of this program's
own, so if they stop answering the source is skipped and the next one is tried. Video File Fixer is not endorsed by or affiliated with Apple.

### Subtitles

**Subtitles**, on any row, is a workshop for one film. It is deliberately not
four screens for the four things it does, because a person opening it has one
subtitle in mind and everything they might want is the same sentence: get a
subtitle from somewhere, see whether it fits, change it, save it.

Everything it does ends up **inside the film**. A subtitle living beside the
film is a second file to copy, move and lose track of; a track in the film is
the film. So writing one in means rewriting the file, which is done exactly the
way a repair is done: copy to a working file, check what came out, then replace
— with the original moved into the backup folder first when backups are on.
Nothing is edited in place and nothing is removed until a readable file exists
to put in its place.

**Putting a track back in time.** The text subtitle tracks in the file are
listed with a tick box each. Tick one or several, press **Resync to the audio**,
and Video File Fixer finds the speech in the audio, compares it with where each track
says the lines are, and writes the corrected timings back into the film. The
speech is found once however many tracks are ticked, and every corrected track
goes back in a single rewrite — retiming three tracks the obvious way would copy
a 40 GB film three times. A track that turns out to be in step is reported and
left exactly as it was, because rewriting a subtitle that was already right is
not a fix.

Each track gets a verdict: **in step**, **offset** (a constant shift fixes it),
**drifting** (the timeline needs stretching as well — usually a 23.976 vs 25 fps
conversion), **does not match** (a subtitle for another cut of the film, which no
shift will rescue) or **cannot tell**. Only offset and drifting are moved, and
only when the measurement is confident: a shift applied on a guess is somebody's
file damaged.

**Where a subtitle comes from.** Any text track already in the file, an `.srt`
picked from anywhere on disk, a search on OpenSubtitles, or the audio itself.
Picture subtitles (PGS, VobSub) are listed and cannot be resynced — there is no
text in them to compare against speech. Writing one from the audio produces a
text track that can be. Anything loaded can be put into the film: over the track
it came from, or as a new one.

**Finding one.** Settings → Connections takes an OpenSubtitles API key, which is
yours rather than one shipped with Video File Fixer for the same reason as the TMDB
one. (If you run Bazarr, switch it on under Actions instead and these fields
stop being used — see **Your own services** above.) Searching needs only the key; *downloading* spends one of a daily
allowance that belongs to an account, so that needs a username and password
too. Both go into `settings.json` in the clear, like every other credential
here — Video File Fixer has no keychain integration, and that is worth knowing before
you type a password in. Leave it empty and everything else here still works.

The search sends the film's **hash** as well as its title. The hash is its size
plus its first and last 64 KB, which identifies this exact encode: a result
marked *matches this file* was uploaded for this encode and its timing is
usually right to the frame, where a result matched by name is a subtitle for a
film of that title and its timing is anybody's guess.

**Checking the timing.** This is the part with real work in it. There is no
metadata anywhere that says whether a subtitle matches a film, but there are
two timelines — when somebody is speaking, and when a line is on screen — and if
the subtitle belongs to this cut they line up.

Video File Fixer finds the first by running ffmpeg's `silencedetect` over the
original-language audio track and inverting what it reports: the gaps between
the silences are, near enough, the dialogue. Then it correlates the two and
reports one of four things — in step, out by a constant amount, drifting, or not
this film at all. Drifting is the one a person notices last and which no shift
can fix: a subtitle timed against a 25 fps broadcast transfer laid over a 23.976
fps source is nearly five minutes out by the end of a feature while the first
ten minutes look fine. Each of the frame rate conversions that actually happen
is tried, and the one that lines up is named. **Move the lines to match**
applies what it found; nothing is on disk until you save.

The report carries a confidence, and the percentage beside it is reported next
to the share of the film that has sound in it, because without that baseline it
is not a measurement: on a talkative film a subtitle picked at random begins on
speech about three quarters of the time.

The check runs ffmpeg where the film is, so it works with a remote host
switched on.

**Writing one from the audio.** This is Whisper's job and not a language
model's. Chat endpoints take text; Ollama serves text and vision models and has
no speech-to-text endpoint of any kind, so there is nowhere to send the
request. "Local" here therefore means a `whisper.cpp` build and a `ggml` model
file on your own disk, which Settings points at; the hosted alternative is a
*speech* endpoint — Groq or OpenAI — which is a different address from the chat
endpoint below, even at the same vendor.

A hosted endpoint takes 25 MB at a time, so a film goes up in pieces. The cuts
land in a silence rather than on the clock, because a cut through the middle of
a word gives both halves a fragment the model guesses at and the guesses arrive
in the subtitle as invented sentences. Whisper also pads silence with the most
common line in its training data — subtitle credits, in whatever language — and
those are dropped rather than written out.

Sending audio needs the audio on this machine, so a hosted transcription does
not work with a remote host switched on. A local Whisper does.

**Both files Video File Fixer will fetch.** On Windows, Settings → Advanced offers
the two whisper.cpp builds that matter — the CUDA one, which runs on the
graphics card and is the difference between minutes and an afternoon on a
feature film, and the processor-only one — downloads it, checks it against the
SHA-256 GitHub publishes for the asset, unpacks it into the app's own folder
and points itself at the `whisper-cli` inside. Nothing is installed
system-wide; removing it is deleting one folder. The CUDA archive carries the
CUDA runtime with it, so there is no toolkit to install — only a current NVIDIA
driver. It is 736 MB and unpacks to about 1.4 GB, which the panel says before
you press anything.

On macOS there is nothing to download: whisper.cpp publishes an xcframework for
embedding and no command-line build. `brew install whisper.cpp` is the answer
there, and Video File Fixer finds that one on PATH without anything being typed in.
The same resolution order applies everywhere — a path named in Settings, then a
build Video File Fixer installed, then whatever is on PATH — so a binary you installed
yourself is used as readily as one fetched here.

The **model** Video File Fixer will fetch too. Nothing installs one,
the file names say nothing about what is in them, and the obvious choice is a
three-gigabyte download that transcribes a film slower than watching it, so
Settings → Advanced lists six of them with what each is for and downloads the
chosen one into the app's own folder. Each is pinned to the size and the
SHA-256 published for it, hashed as it arrives, and thrown away if it does not
match — the same discipline the bundled ffmpeg downloads are held to, and for
the same reason: a model file is read by a binary this app then runs. The
address is not something the page can name. It asks for a *file*, whose shape
is checked, and the URL is built on the native side from a prefix compiled into
the binary; a redirect is followed only to Hugging Face's own hosts.

If you keep models somewhere of your own, the path field underneath still takes
one directly.

**Translating one.** This is where a language model belongs, and three shapes
are supported: the OpenAI chat shape that half the industry copied (so Groq,
Together, LM Studio and llama.cpp's own server all answer), Anthropic's
messages, and **Ollama**, which is the one that matters for a model on your own
machine — no key, no bill, nothing leaving the house. Ollama gets a model
picker rather than a text box, because a local install has whichever models
somebody pulled under names only that machine knows.

Lines go to the model forty at a time with a few already-translated lines in
front as context. That is not an optimisation, it is what makes the translation
correct: Russian drops pronouns and marks gender on the verb, `Вы` and `ты` are
both "you" but only one is polite, and a two-word line is routinely the second
half of the sentence before it. A model shown a scene gets those right and a
model shown one line cannot.

Every batch goes out numbered and is counted back. A model asked for forty
lines occasionally returns thirty-nine, having merged two short ones, and a
subtitle whose lines have shifted by one is far worse than one that failed —
nothing about it looks wrong until you watch it. A batch that does not
reconcile is asked again for the lines that are missing and then split; only
after that does a line give up and keep its original wording, which is a
visible imperfection rather than a quiet one.

Whisper can also translate to English by itself, in the same pass as the
transcription, with no language model involved at all. That is a genuinely
different route to an English subtitle from Russian audio — one model's guess at
what was said in English, against two models' guesses at what was said and then
what it means — so both are offered and which is better depends on the film.

### When a file is blocked

**Blocked** means no automatic repair applies. Opening the row says why, which
is a different question from what is wrong: DRM cannot be remuxed by anything;
Dolby Vision profile 5 needs its RPU metadata rewritten, which ffmpeg alone
cannot do and a plain re-encode would destroy; a file above the height ceiling
would have to be scaled down, which throws away detail permanently and which
Force transcode will *not* do either. Each reason comes with the move that is
actually open to you — a setting to change, a client preference, or a different
tool.

### Repair modes

Every file has a mode, which is what **Repair** does to it:

| Mode | Behaviour |
| --- | --- |
| **Report only** | Never write. The file is analysed and flagged, and a repair is recorded as skipped. |
| **Safe remux** | The default: every fix that is a stream copy. |
| **Force transcode** | Also re-encode the video where a remux cannot fix it. |

The mode comes from the most specific setting that covers the file: its own, then
the nearest folder above it with one of its own, then the global default in
Settings. So the whole `Anime` folder can be set to force-transcode while one
episode inside it stays on report-only.

Set a folder, or a single file, from the row's details in the library; Settings →
*Repair modes* lists every override, and adds folders that are not in
the library yet. A row whose mode is not the default says so next to its
*details* link.

Repair's **Lossless fixes only** and **Allow a re-encode** options are for one run
and override the mode — except report-only, which is never written to by either.

A repair uses the stored scan only if the file on disk has not changed since
(same size and modification time); otherwise it probes the file again first.

A "safe remux" never re-encodes video or discards audio. It rewraps the
container, moves the MP4 index to the front, fixes codec tags, corrects language
tags and default/forced flags, rewrites styled subtitles as plain text, and —
when nothing in the file is universally playable — **adds** an AAC track
alongside the originals rather than replacing them.

If MP4 cannot hold one of your audio tracks — TrueHD, DTS-HD MA and FLAC are the
common ones — **MP4 wins**: the track is re-encoded as AAC in place of itself,
keeping its language, its name and its position, and the lossless original does
not survive. The reasoning is the directive this app exists for. A file kept as
MKV with a TrueHD track is the combination remote clients are least able to
direct play, so keeping it pristine means keeping it unplayable. Set **Target
container** to MKV if you would rather have the lossless track than the direct
play; that setting is the last word and nothing is re-encoded to satisfy a
container you did not ask for. Video is the one thing that can still force MKV,
and only when it is being copied rather than re-encoded — a copied VC-1 track
has nowhere to go.

Originals are kept by default (moved to a `.videofilefixer-backups` folder beside the
file). Output is written to a temporary file and only promoted into place after
ffmpeg exits cleanly *and* the result re-probes with the streams it should have
and runs as long as the original — a file that stops early is refused, and the
original stays where it is.

The original is never the first thing to go. Replacing a file under its own
name is a single rename; when the container changes, the repaired file is put
in beside the original before the original is moved or removed, so a move that
fails leaves two files rather than none. Nothing that was not asked about is
touched: if a different file already has the name the repair would take —
repairing `Movie.mkv` beside an unrelated `Movie.mp4` — that file is left alone
and the repaired one is written as `Movie (2).mp4`.

### Where the repaired file goes

Settings holds the standing answer — beside the original with a suffix, over the
original, or into a separate folder with the library's folder structure
mirrored inside it. Any repair that will re-encode video asks before it starts,
a single file included, and the question it asks is *where*: as Settings says,
beside each original, replacing each original, or into a folder chosen right
then. The choice applies to that run and nothing else; Settings is not touched.

This is asked at the start of a re-encode and not of a remux because a re-encode
is the repair where the standing answer is most often the wrong one. It takes
hours, it is not lossless, and "put this one on the scratch disk" or "write it
somewhere I can watch it before it goes near the library" is a decision made
when starting it, not months earlier in Settings.

The folder is created before ffmpeg is pointed at it. ffmpeg does not create the
folder it is told to write into: it opens the output file and stops with *No
such file or directory*, which is how a 27 GB transcode into a fresh output
folder used to fail in under a second.

### Writing through a temp folder

For a library on a network share. ffmpeg writes thousands of small blocks,
which is the slowest possible way to use a share; point **Write through a temp
folder** (Settings → Places) at a fast local disk and the share sees one
sequential copy of a file that is already whole instead of the whole mux. The
original is moved aside first and put straight back under its own name if the
copy does not finish.

It is off by default. Set one and **everything** is done there — the mux, the
Dolby Vision conversion, the retimed subtitles, and the read-back that checks
the result. The finished file moves to its destination once, at the end, after
it has passed. That is the same rule for Library repairs and for Arrivals:
work on the fast disk, verify there, cross the slow link once.

It declines only when it cannot be used at all — each refusal says so on the
job, and none of them is a failure:

| It is not used when | Because |
| --- | --- |
| No folder is set | The default. The file is written where it is going. |
| The repair runs on the machine holding the files | There is no slow link to write across. |
| The path is not absolute | It names nothing certain. |
| The folder cannot be made or written to | Falls back to writing in place. |

There used to be a fifth: a temp folder on the same volume as the destination
was turned down, because moving the finished file out of it was always a byte
copy and staging there cost a second full write. It is a rename when it can be
now, so that case costs nothing and the folder you set is the folder that gets
used. The same change removed the one circumstance in which the app could
write a large working file into the folder the source came from.

**Copy several back at once** is off by default and worth leaving off unless
the queue says otherwise: while files are copying, the queue watches what the
link actually carries at each setting and offers the faster one. One at a time
is right for a single spinning disk; more at once pays on a share faster than
one stream can fill.

### Arrivals: the watch-folder conveyor

The Library is a workbench — it waits for a scan and a click. **Arrivals** is a
conveyor: it watches the folders a download client writes into and carries what
lands there all the way into the library, named and tagged, without being
asked. It is off until you turn it on in **Settings → Watch folders**, and it
runs **only while the app is open**. There is no background service and nothing
is queued for later, which is worth knowing before relying on it.

What it needs is three folders: **Folders to watch**, **Films go in**, and
**Series go in**. Those last two are where arrivals are *filed*, and they are
not the Output folder under Settings → Places — Output governs Library
repairs, and Arrivals has its own destinations. The conversion itself happens
in the temp folder when one is set, and under the destination root otherwise.
Finished films get a folder per film named after the film;
series get a folder per series, then `Season 01`, `Season 02`, and `Specials`
for season zero — which is the layout Plex asks for. Leave a root empty and
files of that kind are held rather than filed.

**A series folder that already exists wins.** If the show's folder is there
and keeps every episode loose in it — no `Season 01`, no `S02`, no
`Specials` — the arrival joins them rather than starting a season folder
beside them. Plex reads either layout, so the harm is not that something
stops working; it is a library that is half one thing and half the other,
which is a job by hand to undo. A show nothing has filed yet, or one whose
folder already has a season folder in it, gets the layout above.

**Every row says where it is going.** The **Destination** column names the
folder the file is bound for from the moment its match is accepted — before
the conversion runs, not after it. That is the point: a film aimed at the
series root, or either aimed at a volume you did not mean, is a thing to
catch while it is still a plan. The folder is on the row, the whole path is
in its tooltip, and opening the row spells it out under **Going to**. Once
the file is in the library that line becomes **Placed at**, with the name it
was actually given.

A file crosses the conveyor in stages, and the row says which one it is in and
how long it has been there:

| Stage | What is happening |
| --- | --- |
| **Waiting** | Seen, and not yet known to have finished arriving. |
| **Identifying** | Working out which film or episode it is. |
| **Converting** | A repair job is converting and tagging it in the staging folder. |
| **Checking** | Reading the converted file back and asking the rules about it. |
| **Placing** | Moving it into the library. |
| **Placed** | In the library, under its proper name. |
| **Held** | Converted, but the rules said no. It is in the hold folder. |
| **Failed** | Something went wrong that is not the file's fault. |

**Knowing when a download has finished** is two different questions. If Radarr
or Sonarr has claimed the file, their queue is a statement and it is believed.
If nothing has claimed it, the app falls back to a guess — the file must hold
still, same size and same timestamp, for the **Quiet period** before it counts
as finished — and the guess is not added on top of the statement. Files no
download queue has heard of are ignored altogether unless **Files nobody
claimed** is ticked.

**The source file is never written to.** A conversion reads the arrival and
writes somewhere else; the watch folder is left exactly as it was found. An
arrival that has been dealt with is remembered by path and size, so it is not
taken again on the next round — and a file genuinely replaced at the same path,
a proper upgrade over a scene release, has a different size and *is* taken.

**Held** is the normal outcome for anything the rules refuse, and the hold
folder is where it goes. Left empty, that is a `.videofilefixer-hold` folder
under the root the file would have gone to, which is on the right volume and so
costs a rename rather than a copy of the film. The row says what it was held
for.

**Conversion is `safe-remux` by default**, so an arrival that would need its
video re-encoded is held and says so rather than quietly costing two hours of
GPU time per file at three in the morning. Change that on the same settings
page if that is what you want.

**Dismiss on sight** is for the programmes that are somebody else's to deal
with. A watch folder is shared, and not everything landing in it is this app's
work — a talk show that a script of your own renames and files every night
still arrives here, and dismissing each night's episode by hand is the wrong
shape of work, because the decision is about the programme. Each entry is
matched against the whole path, as words, so separators do not matter:
`The Daily Show` catches `The.Daily.Show.2026.12.19`. Anything matching is
dismissed on sight and **left exactly where it is**, with the rule that did it
written on the row. Dismissal is not a stage — the row keeps where it had got
to, and is simply out of the way.

### Transcoding

Force transcode uses hardware encoding where it is genuinely available —
**NVENC** on NVIDIA, Quick Sync on Intel, AMF on AMD, VideoToolbox on Apple
silicon — falling back to libx264/libx265. Availability is confirmed at startup
by running a real test encode, so a build that merely advertises `h264_nvenc` on
a machine with no NVIDIA driver will not be offered.

Decoding and filtering stay on the CPU, which keeps deinterlacing and scaling
correct on every build; the encode, which dominates the cost, runs on the GPU.

### About

**About** — in the app menu, or the button at the right of the title bar — reports
the version, the Tauri and webview under it, which ffmpeg is in use and where
that binary came from, the hardware encoders that were actually detected, and the
folder settings live in. **Copy details** puts the same lines on the clipboard, which
is what a useful bug report starts with; the version now appears in the per-file and
per-job diagnostic reports too.

### What's new

The first time a version runs, it says what changed in it — a short screen,
one paragraph per change, with a link to the full notes on the releases page.
It is shown once per version and never again, and an update that skipped a
release shows each release it skipped rather than only the last. A machine
that has no recorded version, which is a fresh install and also anyone
updating from before this screen existed, is shown the release it just
installed and nothing older.

The same notes are in **About → What's new** whenever you want them back.

### Updating itself

The app asks the releases page whether there is anything newer, once, when it
starts. What it finds is a line in **About**: the version on offer, or that this
is the newest release, or why the check could not be made. Nothing pops up and
nothing nags — a background poll that interrupted a two-hour queue to announce
a release would be worse than not having this at all.

**Install and restart** downloads the release, installs it, and starts the new
version. It is refused while a repair is running or waiting, or while an arrival
is part-way through the conveyor, and the button says which of those it is
waiting for. That gate is not politeness: a repair has moved the original aside
and is writing a copy into the scratch folder, and the original goes back only
if the job either finishes or fails cleanly. Ending the process between those
two leaves a film under a temporary name in a folder nobody chose.

The download is verified against the public key in `tauri.conf.json` before it
is installed, and the signatures are made by the release workflow — see
[The updater manifest](#the-updater-manifest).

## Running it on the machine that holds the files

A remux copies every byte of the file. Across a mounted share that is two
network trips per byte — in to this machine and straight back out — so a repair
that takes seconds on the server can take many minutes over the mount. Settings
→ **Remote host** moves the work to where the disk is: `ffprobe` and `ffmpeg`
run there, and only the probe output and the progress come back.

Video File Fixer shells out to your own `ssh`, so your keys, your `~/.ssh/config`, your
agent and your `known_hosts` all apply, and the app never sees a credential. It
never asks for a password — a prompt on a pipe would simply hang — so key-based
login has to work on its own (`ssh-copy-id user@host`). **Private key** points at
one key if you would rather not rely on the agent or the default identities;
with it set, only that key is offered, so a host that refuses it says so at once
instead of after trying everything else.

The first connection to a host is the question SSH normally asks at a prompt,
and a batch-mode connection cannot ask it. So the connection test asks instead:
it fetches the key the host offers, shows you every fingerprint, and writes them
to `~/.ssh/known_hosts` only when you press **Trust this host** — the same thing
typing `yes` at an ssh prompt does, with the fingerprint in front of you first.

What it will not do is accept a *changed* key. If there is already an entry for
that host and the key no longer matches, the test says so and stops: that is
either a rebuilt machine or something else answering at that address, and only
you know which. It prints the `ssh-keygen -R` line to run once you are sure.

**Test connection** reports what answered: the platform, both binaries with
their versions, and every POSIX utility the repair flow shells out to — `ls`,
`find`, `stat`, `df`, `mkdir`, `mv`, `rm`, `tail`, `head`, `base64` and `pkill`.
A missing one is named rather than discovered half way through a repair.

With it on, **Add folder…** and **Add files…** open a browser for the *remote*
filesystem — the native dialog can only see this machine. It scans the folder
you are standing in, or, if you click media files to choose them, just those.
Everything downstream behaves as it always has: the same analysis, the same
plans, the same temporary-file, re-probe, back-up and promote dance, all
happening on the far end. The encoders reported are the remote machine's,
confirmed by test encodes there, so a force transcode uses the NAS's NVENC
rather than this laptop's idea of it.

Two limits worth knowing: the remote host must be POSIX (Linux, macOS, BSD —
not Windows), and the in-place header edit, which rewrites a few bytes rather
than the file, only runs locally; a remote repair always rewrites the file.

## Measuring a repair

Every repair records what each stage cost: the check for an in-place edit,
ffmpeg itself, the second pass that moves an MP4 index to the front, re-probing
the output, and moving the finished file into place. The queue shows where the
time went as a bar per stage, with the throughput and the realtime multiple, and
names what the numbers point at — a network mount, an index move that is half
the run, a destination on another volume that forces the output to be copied
again rather than renamed.

The queue also shows *where* each repair has got to, as steps rather than a
number: **Connecting → Copying 42% → Verifying → Moving**, with the index move
and the subtitle timing check appearing when a file needs them. A percentage only
exists while ffmpeg is copying; the steps either side of it are the ones that
go quiet on a remote host or a slow link, and a bar sitting at 100% with no
explanation is indistinguishable from a repair that has died. A job running on
another machine says so on its own row, and if nothing is reported for 20
seconds the row says how long it has been silent rather than letting a stopped
bar speak for itself. A job that fails stays at the step it failed in.

**Copy diagnostics** (or **Save diagnostics…**) in the Queue tab collects the
build, the ffmpeg in use, the settings that shape repair cost, how the scanned
library breaks down, what is on the Arrivals conveyor, and the measurements of
every repair in the session into one plain-text block to paste into a bug
report. Each individual repair also still has its own **Copy report**.

### When something has stalled

Measurements describe repairs that finished. They say nothing about one that
has not, which is the case somebody actually writes in about — and a queue that
appears stuck looks identical whether it is holding while a batch arrives, out
of slots, or sitting on a single call to a file server that has not come back.
The job log cannot tell them apart either: a call that hangs never gets as far
as logging anything, so it leaves a silence rather than a line.

So the same report carries a running account of what the app did, and it opens
with **the calls that started and never finished** — what each one was, and how
long ago it began. Anything there for more than a few seconds is where the app
is stuck. Underneath it:

- **State right now** — how many repairs may run at once, how many are running,
  how many are waiting, and whether the queue is being held.
- **Where the time went** — every kind of call totalled: how many, how long
  altogether, the worst one, and how many failed. A thousand slow reads of a
  network share reads as one line rather than a thousand. These cover the
  whole session, including calls the history below has since forgotten or
  folded together — they used to be counted by walking whatever was still in
  memory, which quietly meant a library scan from an hour ago contributed
  nothing while the table read as the cost of the session.
- **Arrivals** — what is on the conveyor, longest-stuck first, with the watch
  folders, the stage each file has reached and how long it has been there,
  the notes of anything still moving, and the reasons anything held was held.
  An empty conveyor is printed too, because "nothing is waiting" is an answer
  and a report that silently omits the fact is not.
- **What the app did** — timestamped, with job ids shortened to eight
  characters so one file can be followed across the queue, the runner and the
  bridge. A call that keeps repeating folds into the line it repeats and says
  how many times and since when, so a machine left watching a folder all night
  costs a handful of lines rather than the whole history. Folding stops as
  soon as anything else is happening, which is when the full account is worth
  having, and a failure never folds at all.

Every call across the bridge is timed, and every ffmpeg or ffprobe process is
timed from the moment it starts to the code it exits with. The two checks that
run *before* a repair commits to anything — whether its tags alone would do,
and whether its header can be edited where it lies — are named and timed too.
Those run while the row still says **Connecting**, which on a slow share is
indistinguishable from a repair that has not started.

Nothing secret is written down. A value is hidden by the name of its field, so
anything called a key, token, password, credential or authorization is recorded
as `(hidden)` or `(unset)` and never by value; a URL keeps its path and loses
its query, because that is where every service here takes its key. The report
is meant to be pasted somewhere public, and it is safe to.

## Running it

```bash
npm install
```

```bash
npm run fetch:ffmpeg
```

```bash
npm run dev
```

Video File Fixer needs `ffmpeg` and `ffprobe`. `npm run fetch:ffmpeg` downloads them
into `resources/bin/<platform>-<arch>/`; failing that the app falls back to
whatever is on `PATH` (Homebrew's `ffmpeg` works), and Settings → Advanced lets
you point at a specific binary. Add `--force` to replace binaries already
there, or name a platform (`linux-x64`) to fetch one we do not ship.

Every download is pinned to a release tag and held to a SHA-256; one that does
not match is discarded and the fetch fails. These binaries go inside a signed
installer, so what ships is what was chosen, not what a URL served that day.
To move to a newer build, change the tag and the checksum together in
`scripts/fetch-ffmpeg.mjs` — GitHub lists a `digest` for every release asset.

`qt-faststart` is fetched as source and compiled, because none of those builds
ships one. It moves an MP4's index in a single pass where ffmpeg rewrites the
whole file twice, and the app uses it when moving the index is the entire
repair. It needs a C compiler on the machine doing the fetch — one Mac builds
both macOS architectures, and Windows uses the MSVC that building Video File Fixer
already requires. Without one the fetch says so, notes it in the platform
folder so it does not ask again, and ffmpeg does the job as before.

Windows and Linux use FFmpeg's *shared* builds, so the folder holds two small
executables plus the libav* libraries they load from beside them — half the
size of bundling two static binaries that each embed the whole library. Both
macOS builds are static, and the two architectures come from different
upstreams: arm64 from Vodes/ffmpeg-mt, which has libplacebo with Vulkan and
MoltenVK linked in, and x64 from shaka-project, which does not. libplacebo is
the only thing in ffmpeg that can read a Dolby Vision RPU, so an Intel Mac
reports the profile 5 conversion as unavailable instead of doing it wrong.

The fetch refuses a build configured `--enable-nonfree`, which may be used but
not redistributed; `--allow-nonfree` overrides that for local use, and the
packaging hook refuses it again if one would be shipped — or if a binary's
configure line cannot be read at all, since an unverified licence is not a
licence. See [NOTICE.md](NOTICE.md).

You can also launch it scanning a folder:

```bash
npm run dev --volume "/Volumes/Media/Movies"
```

`--volume` can be repeated, and a bare path works too.

## Surveying a library

Before trimming the bundled ffmpeg down to only what is needed, find out what a
real library actually contains:

```
node scripts/survey-library.mjs "/Volumes/Media/Movies" "/Volumes/Media/TV"
```

It walks the folders recursively, probes every media file, and tallies
containers, video and audio codecs with their profiles, pixel formats, codec
tags, levels, channel layouts, subtitle formats, cover art, interlacing, HDR and
Dolby Vision. The summary prints to stdout and the full detail is written to
`video-file-fixer-survey.json`.

Symlinked folders are followed (libraries are often assembled out of them) and
each folder is visited once, so a link pointing back up the tree neither loops
nor double-counts. The run reports how many files each root contributed and how
many folders it walked — a root showing `0 media files` is a wrong path, not a
walk that stopped early. Folders it could not read are listed rather than
skipped in silence.

It uses Video File Fixer's bundled ffprobe when it can find one, otherwise ffprobe from
`PATH`; set `FFPROBE=/path/to/ffprobe` to choose explicitly. Useful flags:
`--json <file>` to change the output path, `--jobs N` for probe concurrency,
`--all-files` to probe every extension rather than the known media ones, and
`--verbose` to print every folder as it is walked.

## Building installers

```bash
npm run dist
```

That builds for the machine it runs on. Other targets are named:

| Command | Builds |
| --- | --- |
| `npm run dist:mac-arm` | macOS, Apple Silicon |
| `npm run dist:mac-intel` | macOS, Intel |
| `npm run dist:mac` | both Macs, one after the other |
| `npm run dist:mac-universal` | one Mac app with both architectures in it |
| `npm run dist:win` | Windows x64 — **only on Windows** |

Artifacts land in `release/`:

| Artifact | Platform |
| --- | --- |
| `VideoFileFixer_<version>_aarch64.dmg` | macOS, Apple Silicon |
| `VideoFileFixer_<version>_x64.dmg` | macOS, Intel |
| `VideoFileFixer_<version>_x64-setup.exe` | Windows x64, NSIS installer |
| `VideoFileFixer_<version>_x64_en-US.msi` | Windows x64, MSI installer |
| `VideoFileFixer_<version>_<arch>.app.tar.gz` + `.sig` | macOS update packages |
| `VideoFileFixer_<version>_x64-setup.exe` + `.sig` | Windows update package (NSIS) |
| `VideoFileFixer_<version>_x64_en-US.msi` + `.sig` | Windows update package (MSI) |

The Windows installer *is* its own update package — the updater downloads and
runs the same `.exe` or `.msi` a person would, which is why those rows name
the same file twice. Only the `.sig` beside it is extra.

The ffmpeg binaries for the target are downloaded if they are not already
there, so no separate fetch step is needed; `npm run fetch:ffmpeg -- --all`
still gets all three platforms at once if you would rather have them up front.
Each build embeds only its own platform's: a `beforeBundleCommand` hook stages
the right folder and fails the build if it is empty, rather than shipping an
installer that cannot probe anything.

The build signs macOS apps with the single Developer ID certificate in your
keychain, naming it so the log says which one was used. `--no-sign` skips it,
and `--identity="Developer ID Application: …"` picks one on a machine that has
several. Update packages are signed with `TAURI_SIGNING_PRIVATE_KEY`, which the
build insists on rather than quietly producing a release no client can update
to; `--no-updater` is the way to build without it.

### One Mac builds both Macs

Xcode carries the SDKs for both macOS architectures, so an Apple Silicon Mac
builds the Intel app and the other way round. The only thing needed is the Rust
target, which `scripts/dist.mjs` installs itself.

`dist:mac-universal` is the other way to cover both: a single app with both
slices, which also has to carry both ffmpeg builds, so its DMG is roughly the
two separate ones added together. Two downloads are usually the better trade.

### Windows is built on Windows

Tauri compiles a native binary and needs the MSVC toolchain, so unlike the
electron-builder setup this replaced there is no Wine trick that produces a
Windows installer from a Mac. `npm run dist:win` refuses to run anywhere else
rather than producing something broken.

Two ways to get one:

- Run `npm run dist:win` on a Windows machine with Rust, Node and the Visual
  Studio build tools. The same script runs there.
- Push a tag: `.github/workflows/release.yml` builds macOS (both
  architectures) and Windows on their own runners, then uploads everything to
  that tag as a **draft** release. Run it from the Actions tab without a tag to
  test a build without publishing anything.

The workflow needs `TAURI_SIGNING_PRIVATE_KEY` as a repository secret, or the
build fails on the update packages. macOS signing in CI is optional and off
unless `APPLE_CERTIFICATE` (a base64 `.p12`), `APPLE_CERTIFICATE_PASSWORD` and
`APPLE_SIGNING_IDENTITY` are set; without them the runner produces an unsigned
build, which is worth knowing before publishing one.

Exporting that `.p12` is a Keychain Access job: select the certificate *and*
the private key beneath it, Export 2 items, and give the file a password.
Keychain asks for two passwords in a row — first the one protecting the file,
then your login password to release the key from the keychain — and typing the
login password at the first prompt is the usual way this goes wrong.

Checking that password afterwards needs care, because the obvious tool lies.
Keychain writes the file with RC2-40 and 3DES, which OpenSSL 3 moved into its
legacy provider, so a Homebrew `openssl` answers `Mac verify error: invalid
password?` for a password that is perfectly correct. Use the LibreSSL macOS
ships, which reads the file as written:

    /usr/bin/openssl pkcs12 -in developer-id.p12 -noout -nokeys

`MAC verified OK` means the password is right. Note that an unsupported-cipher
failure is not a wrong password: the MAC is checked first, so a complaint about
`RC2-40-CBC` means the password was already accepted. CI never goes near
OpenSSL — the runner imports the file with `security import`, which has no such
trouble.

### Publishing a build

A version bump is not finished until its notes are written. The screen the app
shows on first run reads `src/shared/release-notes.ts`, newest entry first, and
a test fails when the version in `package.json` has no entry there — so the
bump commit carries the notes with it. The text is the short version: a
headline and a paragraph per change, with the full story left to the release
on GitHub.

The build writes to `release/` and stops there. `--publish` attaches what it
just built to a GitHub release:

```bash
npm run release:win    # on Windows: build, upload, refresh the manifest
npm run release:mac    # on a Mac: both architectures, same thing
node scripts/dist.mjs win --publish --tag=v0.2.1   # a tag other than the version's
```

The tag defaults to `v<version>` from `tauri.conf.json`; `--tag=` overrides it
and `--repo=owner/name` overrides the `origin` remote. A tag with no release
yet gets one, as a **draft** — publishing it is a decision about notes and
timing, not one a build should make for you. Credentials come from the GitHub
CLI, so `gh auth login` is the whole setup and none of these scripts handles a
token.

It uploads only the files that run produced, never the contents of `release/`,
and then rebuilds `latest.json` to cover **every** platform on the release, not
just the one it built. The signatures already attached are fetched first — a
few hundred bytes each, not the packages — and merged with this build's, so
publishing Windows from a Windows machine leaves the Macs on the updater
rather than withdrawing them. Publishing in either order gives the same
result.

A platform only reaches the updater if its update package was signed, which
needs `TAURI_SIGNING_PRIVATE_KEY` (and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`)
on the machine that builds it. Build with `--no-updater` and the installer
still publishes; it just is not offered as an update.

### Setting up a second build machine

Windows is built on Windows, so the signing key has to be there too. It lives
in `video-file-fixer.env` at the root of the clone, which the build scripts read on
their own — there is no shell command to remember, and nothing to set up that
survives a reboot:

1. Copy `video-file-fixer.env` from the machine that already has it. It is
   gitignored, so it is not in the clone and will not be committed. Any way of
   moving a file works; it never needs to go through a service.
2. Put it beside `package.json` in the clone.
3. `npm ci`, then `npm run release:win`.

The build prints the names of what it loaded and never the values, so its
output can be pasted into an issue. Anything already set in the environment
wins over the file, which is how CI keeps using its own secrets. If the file
is not there, the build says so and names the file to copy.

### The updater manifest

The updater reads one `latest.json` covering every platform, so it can only be
written once all the builds exist in one place:

```bash
node scripts/release-manifest.mjs --tag v0.2.1
```

It reads `release/`, pairs each update package with its `.sig`, and writes
`release/latest.json`. Platforms that are not there are left out — an entry
whose download 404s is worse than no entry — and it says which ones those were.
The release workflow runs this after collecting every runner's artifacts.

### Signing, and not notarizing

macOS builds are signed if a Developer ID certificate is available. They are
**not notarized** — notarization needs a paid Apple Developer account, and
Video File Fixer does not have one. That is a deliberate, settled choice, not a gap
waiting to be filled, and the build clears any stray Apple credentials from the
environment so it cannot happen by accident.

The consequence is that macOS blocks the app on first launch, and since Sequoia
Control-clicking it no longer offers a way past. The DMG therefore ships
**Allow Video File Fixer to open.command** beside the app: it clears the quarantine
flag from `/Applications/VideoFileFixer.app`, confirms the signature is still intact
(and refuses if it is not), then opens it. That is the supported path, not a
stopgap. The equivalent by hand is:

```bash
xattr -dr com.apple.quarantine /Applications/VideoFileFixer.app
```

or System Settings → Privacy & Security → Open Anyway. macOS quarantines the
`.command` too, so a Mac that blocks the script as well needs one of those two.

Windows builds are unsigned, so SmartScreen shows "Windows protected your PC"
on first run; More info → Run anyway is the way past.

## Tests

```bash
npm test
```

The suite covers the compatibility rules, the default-track resolver and the
ffmpeg command builder. It also includes integration tests that synthesise real
media with ffmpeg, run the generated repair commands and re-probe the output to
confirm the problems are actually gone — those are skipped automatically when
ffmpeg is not installed.

The two header readers — the ones that write into other people's films — can
also be pointed at a real library, which is the only way to find out whether
they agree with ffprobe about files this repository did not write:

```bash
REAL_MEDIA="/path/a.mkv,/path/b.m4v" npx vitest run tests/real-media.test.ts
```

It is skipped when `REAL_MEDIA` is unset, and it never writes to the files it
is given: where it has to test a write, it copies the header into a temporary
directory and patches the copy. Safe to point at a library that matters, or at
a read-only share.

The subtitle code is tested the same way, in two halves. The arithmetic — cue
parsing, the correlation, the chunking, the batching — is checked against
timelines and payloads built by hand, including a saved reply from each service
so that a wire format is never learned from production. What that cannot check
is the one place the code meets text it did not write, so a second file
synthesises audio with silence in known places, runs ffmpeg's real
`silencedetect` over it, and confirms the silence comes back where it actually
was. A regex against a remembered log format is a guess, and a wrong guess here
produces a film with no silence in it anywhere and a timing check that
confidently reports that nothing matches.

## Layout

```
src/
  shared/           Pure, dependency-free domain logic (unit tested)
    types.ts        Domain model
    languages.ts    ISO 639 normalisation
    plex/rules.ts   The compatibility tables
    plex/tracks.ts  Default/forced track resolution
    plex/analyze.ts The door the modules are behind
    plex/modules/   One file per check, one per repair, and the engine
    plex/modules/script/  The little language rules are written in
                          (parse, serialize, evaluate, edit — the blocks
                           and the text are two views of one structure)
    plex/probe.ts   ffprobe output, normalised
    plex/command.ts The ffmpeg arguments a plan becomes
    plex/metadata.ts What a person may change by hand
    plex/destination.ts Where one run writes, as against where Settings says
    tmdb.ts         Addresses and answers for themoviedb.org
    providers/http.ts  What every outside service is talked to through
    metadata/       Who to ask about a file, and in what order
      providers/      One file per service: TMDB, Radarr, Sonarr
      service.ts      Asking them in turn, and caching what came back
      tags.ts         What a match writes into the file, whoever answered
      rescan.ts       Telling a library manager its file has been replaced
    subtitles/      Finding, timing, transcribing and translating subtitles
      cues.ts         The cue list every subtitle becomes, whatever it arrived as
      hash.ts         The file hash that identifies this exact encode
      silence.ts      Where the talking is, from where the silence is not
      sync.ts         Whether a subtitle follows the audio, and by how much it does not
      providers/      One file per subtitle service (OpenSubtitles, Bazarr)
      asr.ts          Whisper, local and hosted — not a language model's job
      models.ts       The ggml models: what there is, and fetching one
      llm.ts          Chat endpoints: OpenAI-shaped, Anthropic, Ollama
      translate.ts    Batching lines out and counting them back
      audio.ts        The one part that runs ffmpeg
      service.ts      The one part that knows a host exists
    intake/         Arrivals: the watch-folder conveyor
      watch.ts        When to look again, and how far to back off
      run.ts          One round: find, identify, convert, check, place
      compliance.ts   Whether the converted file may go in the library
      place.ts        The folder and name it goes under
      dismiss-rules.ts  Programmes that are somebody else's to deal with
    release-notes.ts What changed, and which versions a run is shown
    updates.ts      Whether to offer an update, and whether now is the moment
    trace.ts        What the app actually did, kept for the report
    report.ts       The diagnostics and per-repair reports
    plex/runner.ts  Running repairs: queue, progress, promotion, backups
    plex/ssh.ts     The ssh transport, and the host that speaks it
    host.ts         What the code needs from a machine, local or remote
  renderer/         React UI
    bridge/         `window.videofilefixer`, over Tauri commands
src-tauri/          The native side, in Rust
  src/host.rs       Files and the filesystem walk
  src/process.rs    Long-running ffmpeg, streamed and stoppable
  src/settings.rs   The settings file
  src/environment.rs What this machine's ffmpeg can actually do
  src/net.rs        The one door out: allowed hosts, and the ones Settings names
  src/models.rs     Fetching a Whisper model: streamed, hashed, and only from one place
  src/whisper.rs    Installing whisper.cpp itself: the same, plus unpacking it
```

**Rust does only what a native process must** — spawn ffmpeg, walk a
filesystem, open a dialog, write a file — and TypeScript keeps every decision.
The analysis engine, the compatibility rules and the repair planner run in the
webview, which is why they are also the part with the tests.

The analysis is deliberately pure: probe output in, findings and a plan out.
That is what makes it testable, and what lets the UI show exactly which ffmpeg
command will run before anything touches the disk.

## Caveats

- Compatibility tiers are judgement calls about a *typical* client fleet, not a
  Plex-published matrix. Settings exist for the three that most often differ:
  whether to warn about HEVC (it does not warn by default, and only ever warns),
  the preferred
  final encoding, and the H.264 level ceiling.
- The two Dolby Vision conversions are both off by default, on the
  **Dolby Vision fallback** rule in Settings → Rules, and they are not the
  same kind of job.

  **Profile 7 → profile 8.1** discards the enhancement layer and rewrites the
  metadata. The picture is copied, not re-encoded, so it costs one pass over
  the file rather than hours. It uses the bundled `dovi_tool`
  (see [NOTICE.md](NOTICE.md)), and Settings says so if that binary is
  missing.

  **Profile 5 → plain HDR10** is a full re-encode through libplacebo, and the
  Dolby Vision layer is deliberately dropped: profile 5 has no HDR10 base
  layer, so relabelling it 8.1 leaves a file that still renders with the
  wrong colours. Only rebuilding the picture fixes it. The conversion is
  offered only where the active ffmpeg can actually run libplacebo, which
  Video File Fixer checks by running it rather than by reading the filter
  list.

  Any other profile is reported and not repaired.
- The bundled ffmpeg binaries are **GPL** builds (that is what carries NVENC and
  libx264); Video File Fixer's own code is MIT. They are shipped as separate
  executables and invoked as subprocesses, never linked. Sources and versions are
  listed in [NOTICE.md](NOTICE.md).

## License

MIT
