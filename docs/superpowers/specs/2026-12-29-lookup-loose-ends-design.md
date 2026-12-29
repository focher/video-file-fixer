# Release 0.8.11 — the lookup loose ends

## 1. Intent

Three things the lookup-order work left behind, grouped because they are all
consequences of it and none of them is big enough to be a release of its own.

The lookup order became the user's in 0.8.10. Two things follow from that
which were deferred at the time and recorded rather than done, and a third
is a gap in how this project can test anything the user actually looks at.

## 2. Goals

1. **TheTVDB becomes a naming source.** The naming list has had room for a
   fourth entry since the registry stopped sorting itself. TheTVDB is the
   one worth having: it is the television database that Sonarr itself is
   built on, and for episode titles, air dates and series credits it knows
   things themoviedb.org does not.
2. **A rung that cannot be used stops costing a round trip.** Recorded as
   R27 against the lookup-order work and deferred there.
3. **The renderer gets a DOM in tests.** Ten test files currently read a
   `.tsx` file as text and match substrings. That catches wording and it
   catches nothing else.

## 3. Non-goals

- **TheTVDB as an artwork source.** `artworkOrder` is untouched by this
  release. TheTVDB's artwork endpoints return an image type as an integer
  whose meaning the specification does not state, so telling a poster from
  a banner means reading `/artwork/types` first. That is a second feature
  and it waits.
- **TheTVDB for films.** See the decision below.
- **Rewriting the ten source-as-text tests.** They are cheap and they catch
  copy drift, which is a real class of defect in this app. The DOM is added
  beside them, not over them.
- **A general provider-login framework.** One optional hook, shaped like
  the one the subtitle providers already have.

## 4. Anti-goals

Things that would make this release a mistake.

- **Shipping TheTVDB without its attribution.** The licence is explicit:
  *"attribution with a direct link to TheTVDB.com must be displayed to end
  users viewing metadata from our API."* A provider that ships without it
  puts the user in breach of a licence they did not read.
- **A provider written against a guessed wire format.** The bar
  `providers/index.ts` already sets. Everything here is written against
  `docs/reference/thetvdb-v4-api.md`, which is the published specification.
- **A login on every lookup.** A token lasts a month. Spending a round trip
  to re-learn that on every file would be worse than the problem in goal 2.
- **A second opinion about order.** TheTVDB is one more id in one more
  list. Nothing anywhere ranks it.

## 5. The decisions

### 5.1 Television only

TheTVDB v4 answers about films as well as series, and this release ships
`kinds: ['tv']` anyway.

The reason is that films are a different shape, not a flag:
`/movies/{id}/extended` is its own record with its own fields, so supporting
them is a second client, not a parameter. The value that motivated this is
television — episode titles and air dates, which is exactly where a guessed
title does worst. `askOrder` already filters by kind, so a TV-only provider
is simply never asked about a film, and the row's hint says which it is.

The cost if this is wrong: somebody ticks TheTVDB expecting it to name
their films and it quietly does not. The hint is what has to carry that, so
the hint says *Television* in its first three words.

### 5.2 The key and the PIN are two fields

TheTVDB takes an API key, and a user-supported key also takes a subscriber
PIN. The specification is specific that these are not one thing: *"If you
have a user-supported key, also provide your subscriber PIN as `pin`.
Otherwise completely remove `pin` from your call."* An empty string is not
the same as the field being absent.

So: `tvdbApiKey` and `tvdbPin` in settings, two fields, and the PIN is
omitted from the login body when it is blank rather than sent empty. The
provider `needs` is `'api-key'` — the PIN is genuinely optional and a
project key works without one.

This departs from `tmdbCredential`, which is one field holding either of
two things. That was right there, because a TMDB key and a TMDB token are
alternatives and the user has exactly one of them. A TheTVDB key and PIN
are not alternatives; they are a pair, and half of it is optional.

### 5.3 Signing in is reactive, and the token is held for the run

The subtitle providers already have this exact problem and already solved
it: `login` and `readLogin` on the provider, a refusal carrying
`needsLogin: true`, and a module-level token cache in the service layer
that is never written to disk (`subtitles/service.ts:164`).

The metadata provider interface gains the same optional pair, and
`metadata/service.ts` gains the same reactive retry: a refusal that says
signing in would fix it gets exactly one login and exactly one retry of the
same request.

Reactive rather than up-front, because up-front costs a login on the first
request of every session whether or not the cached token is still good, and
the token is good for a month. Reactive costs two requests the first time
and one every time after.

The cache is keyed by the API key, as the subtitle one is keyed by the
username, so that changing the key in Settings does not keep using a token
minted from the old one.

### 5.4 Attribution is a shipped feature, not a comment

The licence requires it to be *displayed to end users*, and this is a
desktop application, not a command line tool, so the readme concession
does not apply.

It appears in Settings, beside the key fields, as a visible line with a
real link to `https://thetvdb.com` — shown whenever TheTVDB is in the
naming list, which is the condition under which metadata from it can
reach the user at all. The provider's `site` field already carries the URL
and the list already renders hints, so this is a small amount of UI rather
than a new surface.

### 5.5 The usable-rung check uses the one question that already exists

`isSetUp(id, settings)` is already the single question the engine and both
lists ask. The artwork walk asks it too, immediately before it would have
called `whoThisIs()`, and skips the rung when the answer is no.

This is deliberately *not* "check whether the provider has a key" written a
third time. If it ever disagrees with what Settings shows, the bug is one
function, not three.

### 5.6 The renderer gets a real DOM, beside the text tests and not over them

Ten test files read a `.tsx` as text. That is how this project tests the
renderer today, and it is why the last release had to ship a list control
whose keyboard route and disabled-end behaviour were pinned by reading the
source rather than by using it.

`jsdom` and `@testing-library/react` go in as dev dependencies, with a
second vitest project for `tests/dom/**/*.test.tsx`. The existing node
project is left exactly as it is, including its `include` of `.ts` only, so
nothing already passing changes.

The cost is two dev dependencies and a slower suite. The thing it buys is
that release 0.8.14 — which is almost entirely user interface — can be
tested at all. Doing it now, on one small control, is how the setup gets
proved before the release that depends on it.

**The honest limit:** a DOM is not a screen. Layout, spacing and whether
the thing looks right in the built application are still not testable here
and still want a human pass.

## 6. Approaches considered for the login hook

| | What | Why not |
|---|---|---|
| A | An `authorise` step the service runs before the first request | Costs a login per session even when the held token is good; invents a shape nothing else here uses |
| B | **`login`/`readLogin`, reactive, module-level cache** | **Chosen.** Identical to the subtitle providers, so there is one idiom in the codebase rather than two. Costs nothing when the token is good |
| C | The user pastes a bearer token | Tokens expire monthly. This makes the user the cache |

## 7. What done looks like

- A `tvdb` entry in `METADATA_PROVIDERS`, `kinds: ['tv']`, written against
  the saved specification, asked only when the user puts it in
  `namingOrder`.
- `['tmdb']` is still the default naming order. Nothing moves on upgrade,
  and nobody acquires a source they did not ask for.
- Attribution visible wherever TheTVDB is switched on.
- `['neighbours','tmdb']` with no TMDB key performs **zero** network
  lookups per file.
- `tests/dom/` exists, runs under jsdom, and holds real tests for
  `SourceOrderList` covering the keyboard route and the ends of the list.
