# TheTVDB v4, as the published specification describes it

Taken from `https://raw.githubusercontent.com/thetvdb/v4-api/main/docs/swagger.yml`
(OpenAPI 3.0.0, `info.version: 4.9.0`) on 2026-12-29, plus
`https://thetvdb.com/api-information` and its sign-up page.

This file exists so that nobody writes a client against a guess. The bar is
the one `providers/index.ts` already states: *a provider written against a
guessed wire format is worse than no provider.* Everything below is quoted
from the specification; anything the specification does not say is marked
**not stated**.

Two of the obvious sources are dead ends and are recorded here so the next
person does not spend the time again: `https://thetvdb.github.io/v4-api/`
returns a body containing only the words "Swagger UI" (it renders through
JavaScript), and `https://api4.thetvdb.com/v4/swagger.yml` answers 401.

## Base URL

```
https://api4.thetvdb.com/v4
```

## Authentication

`POST /login`, JSON body:

```json
{ "apikey": "...", "pin": "..." }
```

`apikey` is required. `pin` is the subscriber PIN and is sent **only** for a
user-supported key — the specification says to "completely remove `pin` from
your call" otherwise, so an empty string is not the same as leaving it out.

The reply is `{ "status": "...", "data": { "token": "..." } }`, and 401 on
bad credentials. **The token is valid for one month.** Every other call
carries it as `Authorization: Bearer <token>`.

## Search

`GET /search?query=<title>&type=series&year=<yyyy>`

- `query` is the primary parameter; `q` is a deprecated alias.
- `type` is one of `movie`, `series`, `person`, `company`.
- `year` is a number, and the specification says it applies to series and
  movies only.
- `limit` and `offset` are numbers. Search is capped at 5k results.

Reply: `{ status, data: SearchResult[], links }`.

`SearchResult` fields that matter here: `id` (**a string, and prefixed** —
`series-12345`), `tvdb_id` (the bare numeric id, also a string), `name`,
`year` (string), `overview`, `image_url`, `network`, `genres` (string array),
`type`, `primary_type`, `remote_ids` (`RemoteID[]`, each `{ id, type,
sourceName }` — this is where an IMDB id appears), `aliases`, `slug`,
`first_air_time`, `extended_title`, `thumbnail`, `year`.

Note the two id fields: `id` carries the entity-type prefix and `tvdb_id`
does not. A details call wants the bare number.

## A series in full

`GET /series/{id}/extended`

Query parameters: `meta` (`translations` or `episodes`), `short` (boolean —
"reduce the payload and returns the short version of this record without
characters and artworks"), `language`.

`SeriesExtendedRecord` carries, among much else:

- `id` (integer), `name`, `overview`, `year`, `firstAired`, `lastAired`,
  `image`, `averageRuntime`, `slug`, `status`
- `genres`: `GenreBaseRecord[]`, each `{ id, name, slug }`
- `originalNetwork` and `latestNetwork`: `Company` — `{ id, name, slug,
  country, companyType, … }`
- `companies`: `Company[]`
- `contentRatings`: `ContentRating[]`, each `{ id, name, description,
  country, contentType, order, fullName }` — **the certificate is `name`**,
  and `country` is what picks the right one out of the list
- `characters`: `Character[]`, each `{ id, name (the *character's* name),
  personName (**the actor's name**), peopleType, sort, isFeatured, image,
  personImgURL, peopleId, … }` — `peopleType` is the string that separates
  `Actor` from `Director`, `Writer`, `Producer` and so on
- `artworks`: `ArtworkExtendedRecord[]`
- `remoteIds`: `RemoteID[]`
- `seasons`, `episodes` (only with `meta=episodes`)

`short=true` drops `characters` and `artworks`, which is the right call when
only the summary is wanted.

## One episode

`GET /series/{id}/episodes/{season-type}?page=0&season=<n>&episodeNumber=<n>`

`season-type` is `default` (the series' own default order), `official`
(aired order), `dvd`, `absolute`, `alternate`, `regional`, `altdvd` or
`alttwo`. The specification notes that an **unknown value returns an empty
`episodes` list rather than an error**.

`page` is marked required with a default of `0`.

A 400 is returned when "episodeNumber is not null then season must be
present" — the two go together.

Reply: `{ status, data: { series: SeriesBaseRecord, episodes:
EpisodeBaseRecord[] } }`.

`EpisodeBaseRecord`: `id`, `name`, `overview`, `aired`, `runtime`,
`seasonNumber`, `number`, `absoluteNumber`, `image`, `imageType`,
`seriesId`, `year`, `finaleType`, `lastUpdated`.

`GET /episodes/{id}/extended` exists for an episode's own credits.

## Artwork

How an image URL is returned — absolute, or relative to an artwork host — is
**not stated** in the specification. A client that uses one should tolerate
both: a value beginning `http` is already absolute, and anything else is a
path. This matters only when TheTVDB is used as an artwork source, which it
is not as of 0.8.11.

`GET /artwork/types` lists the types that separate a poster from a banner or
a background; the id-to-meaning mapping is **not stated** in the
specification and has to be read from that endpoint.

## Rate limits and User-Agent

**Not stated** in the specification or on the API information page.

## Licensing, and the thing that is not optional

From `https://thetvdb.com/api-information`:

> Unless approved by TheTVDB, attribution with a direct link to TheTVDB.com
> must be displayed to end users viewing metadata from our API.

and

> Command line products or development libraries may display attribution on
> your about or readme pages.

**This is a product requirement, not a nicety.** Anything that ships
TheTVDB as a source ships visible attribution with a working link to
thetvdb.com.

Keys are obtained at `https://thetvdb.com/api-information/signup`, which
requires an account first. The sign-up page prices by the revenue of the
company or project using it: under $50k a year is free **with attribution
required**, $50k–$250k is $1,000 a year, $250k–$1M is $10,000 a year, and
above that is by arrangement.
