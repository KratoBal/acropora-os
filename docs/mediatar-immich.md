# Mediatar: the OS and the media library (Immich)

The Mediatar is the OS's door to the shop's photos and videos. **The files stay in Immich, on the NAS; the OS does not copy them.** It asks Immich
through its API to search, open and share. Task `os-mediatar-menu`; slice 1 is the server-side client (`apps/api/src/mediatar/`).

## Where the facts come from

The request and response shapes were read from Immich's own OpenAPI document, **release v3.4.2 (2026-11-18)**, not guessed
(`open-api/immich-openapi-specs.json` in the `immich-app/immich` repository). The server in use may be another version: the client reads
`GET /server/version` and the health check reports it, and the shapes it depends on are validated on every answer (an answer that does not
fit is `RESPONSE_INVALID`, never a half-read result).

| What the OS does              | Immich call                                                                                                                        | The key's right                  |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| health                        | `GET /api/server/ping` (`{ "res": "pong" }`), `GET /api/server/version` (`major`, `minor`, `patch`)                                | none (both are open in the spec) |
| search by text                | `POST /api/search/smart` (`query`, `page`, `size`, `type`, `takenAfter`, `takenBefore`, `city`, `country`, `albumIds`, `withExif`) | `asset.read`                     |
| search by metadata            | `POST /api/search/metadata` (the same filters plus `originalFileName`, `order`)                                                    | `asset.read`                     |
| one asset's details (slice 3) | `GET /api/assets/{id}`                                                                                                             | `asset.read`                     |
| a thumbnail (next slice)      | `GET /api/assets/{id}/thumbnail?size=thumbnail\|preview`                                                                           | `asset.view`                     |
| the original (next slice)     | `GET /api/assets/{id}/original`                                                                                                    | `asset.download`                 |
| a share link (later slice)    | `POST /api/shared-links` (`type: INDIVIDUAL`, `assetIds`, `expiresAt`, `allowDownload`)                                            | `sharedLink.create`              |

The key travels in the `x-api-key` header (the `api_key` security scheme). Both searches answer `{ assets: { items, total, count, nextPage } }`
(`nextPage` is a text holding the page number, or null); the items are `AssetResponseDto` (`id`, `originalFileName`, `type` of `IMAGE`, `VIDEO`,
`AUDIO`, `OTHER`, `localDateTime`, `width`, `height`, `duration` in milliseconds, `isFavorite`, `isOffline`, and with `withExif` the `exifInfo`
block: `city`, `country`, `description`, `fileSizeInByte`).

**`assets.total` is the count of the page asked for, not of the whole search** (measured on the stage, 2026-12-07: 12 pictures, size 5, pages 1 to 3
answered 5, 5 and 2). The OS therefore ignores it: `MediaLibrarySearchResult.total` is what the pages show so far (the full pages before this one
plus this page's items), and `totalIsExact` is true only on the last page (no `nextPage`). The screen says "több mint N találat" until then.

## What the OS keeps of an asset

Only the asset's Immich id (a UUID) is a key. `MediaLibraryAsset` (`packages/types/src/integrations/media-library.ts`, shared with the web app) carries what a screen needs and drops the rest: the path on the NAS,
the owner record and the face data are not passed on.

## What one search covers (read from Immich's v3.4.2 source by nautilus: `search.service.ts` 89-97 and 356-367, `utils/database.ts` 312-320)

- A metadata search **without `albumIds`** looks only at the account's OWN pictures and the ones it gets by partner sharing (its timeline). Pictures in albums that were merely shared with the account are **not** returned.
- **With `albumIds`** the restriction to the account is lifted and access comes from `album.read`, so it works for a shared album too.
- With **several** `albumIds` only the pictures in **all** of the given albums come back (a count of distinct albums must equal the number given). Searching several shared albums therefore means one call per album, or an album picker in the OS.

So the business material should be the business account's OWN (the company devices upload with that account), and a shared album only a supplement: then one search covers the whole business library. An album picker or a per-album search is a later slice of the menu. Smart search follows the same rule.

## Whose library the OS reads (decision, acrobot 2026-12-07 08:4x)

On the NAS Immich the OS key belongs to a **separate, business Immich account** (for example `acropora-os`), **not** to anyone's personal account. The OS reads with one key, and whatever that account's library sees is seen by every user with `mediatar.view` (OWNER, ADMIN, MANAGER by their role): a personal library behind the key would be a library shown to all of them. Business albums reach the business account through sharing or Immich's partner sharing. `sharedLink.delete` deletes EVERY shared link of the key's account, which is another reason the account is separate. The owner's NAS steps are in nautilus's `immich-reggeli-lista.md`, point 2.

## The key travels in a header

Over plain `http` the key and every picture are readable on the path. The stage Immich is on the private network (`10.20.0.3`); a connection to the NAS goes over the tailnet or `https`, never plain http across the open internet.

The key's seven rights: `asset.read`, `asset.view`, `asset.download`, `album.read`, `sharedLink.read`, `sharedLink.create`, `sharedLink.delete`.

## Pictures and the right to look

A thumbnail is answered with `Cache-Control: private, max-age=3600`: after someone's `mediatar.view` is taken away, their browser still shows the pictures it already loaded for up to an hour (new ones are refused at once). For an internal tool that is accepted, and said here.

## Settings

`IMMICH_API_MODE` (`stub`, the default, or `live`), `IMMICH_BASE_URL`, `IMMICH_API_KEY` (kept in the Vault as `IMMICH_OS_API_KEY`, `IMMICH_STAGE_OS_API_KEY` on the stage), `IMMICH_TIMEOUT_MS`, `IMMICH_SMART_SEARCH` (`on` only when the server has its machine-learning service, otherwise a text is searched in the file name); see both env templates. The stub answers
from sixty invented assets and contacts nothing. A `live` mode with a missing or malformed address or key fails with `NOT_CONFIGURED` and does not fall back
to the stub.

## Not in slice 1

The menu and the search screen (slice 2), links to OS records and share links (slice 3), and any connection to the production NAS Immich (its port and keys
are on the owner's list).

## Credit

nautilus wrote a first server-side client before the split (a metadata search, shared types in `packages/types`); this slice adopts its shared types, the key-proving health check and the `IMMICH_API_KEY` name, and adds the smart search switch, the test double, the strict answer checks and the factory.

## Links to OS records (slice 3)

A picture is attached to an OS record by a `MediaLink` row: the library's asset id, the record kind (`PRODUCT` today) and the record's id, an
optional note and who linked it. Nothing of the picture is stored; the details (file name, date, type) are asked from the library per list.

- **A link is made only to a picture the library has right now and a record the OS has.** The library is asked first (`GET /assets/{id}`): a
  picture it does not have is 404, one it cannot confirm (down, refused key) is 502, and in neither case is a row written.
- **The same picture on the same record twice is one link** (unique key on asset, kind, record): the second call returns the first and says
  `created: false`.
- **A link whose picture later disappears from the library stays visible** as `missing`; a library that cannot answer makes it `unavailable`.
  Nothing is hidden or deleted behind the user's back.
- **Rights:** reading needs `mediatar.view`; making or removing a link needs `mediatar.view` and `products.manage`.
- **Another kind of record** (a service job photo) is a new `MediaLinkSubjectType` value, a new case in `MediaLinkService.subjectLabel` and a
  new migration for the enum; the table does not change.
- Routes: `GET /mediatar/links?subjectType&subjectId`, `GET /mediatar/assets/:id/links`, `POST /mediatar/links`, `DELETE /mediatar/links/:id`.
- Screens: the open-picture dialog of the Mediatar shows where the picture is attached and, with the right, attaches it to a product by name;
  the product page has a "Képek a Mediatárból" card.

**An id Immich does not have answers 400, not 404** (measured on the stage, 2026-12-07, `GET /assets/{id}` and its `/thumbnail`: "Not found or no
asset.read access"). The client turns a 400 on these two calls into `not_found` (the id is checked as a UUID before it is sent, so it cannot be a
malformed id); without it a deleted picture showed as `unavailable` instead of `missing`, and a link to an unknown picture answered 502.

## Tags on the screen (os-mediatar-menu, tag screen)

The tags themselves (tables, the AI runner, the routes) are the back end of task `mediatar-ai-cimkezes`; the contract is `packages/types/src/integrations/media-tags.ts`.
The screen is built to that contract and **shows nothing of it until the server has `GET /mediatar/tag-vocabulary`**: a 404 (or any failure) of that call is the switch,
no environment variable. With the vocabulary:

- the open-picture dialog has a "Címkék" panel: the tags with their Hungarian names (the latin name as the hint), the source (`AI` with its confidence, or `kézi`), the
  rejected AI tags struck through and restorable. With `mediatar.tag`: reject (reversible, no question), restore, add a tag from the closed list, delete a HUMAN tag (asks first,
  because it is a DELETE call);
- the filter bar has a "Címke" select (kinds as groups, Hungarian labels). Choosing a tag writes `tag=<KIND>:<KEY>` (for example `TAXON:ACROPORA`) to the address and
  **clears the text, type, date and city filters** (the library's search cannot filter an id set, so they could not be applied under paging) and **keeps the album** the
  screen showed: the tag then searches inside that album (the "Album" select, with "Album: bármelyik" for the whole library). Its payoff is an exact count.

### The tag search on the server

`GET /mediatar/search?tag=<KIND>:<KEY>` (for example `TAXON:ACROPORA`; capitals, validated by the query DTO and again by the service). The ids of one page and the
**exact** total come from the OS's own tag table (`MediaTagService.assetIdsMatching`, a one-term expression; a taxon finds everything under it, a rejected AI tag does not count, a human one does);
each picture's details come from the library, one `GET /assets/{id}` per id, **five at a time** (`mapLimited`). The tag takes no library filter but an album: `text`, `fileName`,
`description`, `type`, `takenAfter`, `takenBefore`, `city` or `country` next to it is 400; `page` and `size` go with it, and so does `albumId` (below). A picture the library no longer
has is left out of the page (the count stays the tag table's); any other failure of the library fails the search (502 or 503), so a half-filled page is never passed off as
the whole. `totalIsExact` is always true here (the set is ours), so the screen says "N találat", not "több mint N".

## Share links (os-mediatar-menu, share links; the rules are acrobot's, 68170)

A share link gives anyone who holds its address the pictures it names, so the rules are the OS's, enforced on the server whatever the form sends:

- **Expiry required:** `expiresInDays`, 7 by default, 1 to 30 (the library gets the date). A link that never expires is not made.
- **Password optional**, passed to the library and **never stored** (the row only remembers `hasPassword`). **Downloads are off** unless asked for. **The pictures' metadata is never shown** (`showMetadata: false`: the EXIF holds the place) and nothing can be uploaded: the client fixes both, the caller cannot change them.
- **Pictures** (1 to 50 a link, each checked in the library first: one it does not have is 404 and nothing is made) **or a whole album** (next section).
- **The log:** every making and every revoking is a `MediaShareEvent` row (who, when, which pictures, the expiry), written in the **same transaction** as the link row, append-only. A revoked link keeps its `MediaShareLink` row (`revokedAt`, `revokedBy`): it is the log. Two revokes at once write one log row.
- **The OS revokes only links it made** (a row in `MediaShareLink`), by the library's own link id (`DELETE /shared-links/{id}`). It never lists or deletes the key's other links, which matters because `sharedLink.delete` can delete every link of the key's account. A link the library no longer has is revoked here too; any other library failure leaves the row alone (the link may still be alive).
- **If the row cannot be written after the library made the link**, the library's link is removed again (best effort), so a link nobody recorded does not stay alive.
- **Right:** `mediatar.share` (OWNER and ADMIN by their role, NOT the MANAGER), on every route, **the list included** (the address is the secret). Routes: `GET /mediatar/shares?assetId=`, `POST /mediatar/shares`, `POST /mediatar/shares/:id/revoke` (a POST: the row stays).
- **The address receivers open** is `IMMICH_SHARE_BASE_URL` + `/share/` + the library's key. It is the library's PUBLIC address (https only), not the private one the OS calls (`IMMICH_BASE_URL`). Unset (or not an https address): the share routes answer 503 `not_configured` and nothing is made. In the stub mode the address is a made-up one (`https://stub.invalid`) that opens nothing.
- **Key rights:** `sharedLink.create`, `sharedLink.read` and `sharedLink.delete` (already in the seven). The OS uses `create` and `delete`; it never calls `GET /shared-links`.
- **Screen:** the open-picture dialog has a "Megosztás linkkel" panel for who has the right: the expiry choice (1, 3, 7, 14, 30 days), a password, a note, the download switch, the made address (copyable), the picture's links with their state (Aktív, Lejárt, Visszavonva) and the maker, and "Visszavonás" (asks first).

### Album links (acrobot 68222)

`POST /mediatar/shares` takes **exactly one** of `assetIds` and `albumId` (both, or neither, is 400). An album link is `type: ALBUM` with the album id; the **same rules** hold (expiry 1 to 30 days, 7 by default; password optional and never stored; downloads off; no metadata; no upload; log rows in the same transaction; revoke only our own). The link row and its log rows record **the album's id and its name when the link was made** (`albumId`, `albumName`; the library's album can be renamed), and no pictures.

**What an album link shows is the album as it is, while the link lives:** a picture added to the album later is seen by whoever holds the address too (a phone's automatic upload, a colleague the album is shared with: a picture nobody looked at can become public). A picture link names its pictures once. Therefore (acrobot 68231, barracuda 68228):

- **The sender must acknowledge it, on the server too:** `acknowledgeLiveAlbum: true` is REQUIRED with `albumId`; absent, `false` or anything but `true` is 400 `acknowledgement_required`, before the library is asked about anything, so a caller without the screen cannot make an album link without it. The link row and its CREATED log row record it (`liveAlbumAcknowledged`). A picture link needs none and is never recorded as acknowledged.
- **The screen has a checkbox** before the "Link készítése" button ("Tudom, hogy amit a lejáratig az albumba tesznek, az is látszik annak, aki a címet ismeri."); the button does not work until it is ticked, and choosing another album gives a fresh form (the checkbox empty again).
- **The default expiry of an album link is 3 days** (a picture link: 7); the range is the same, 1 to 30.

- `GET /mediatar/albums` (right `mediatar.view`): the library's albums (`GET /albums`, `album.read`), newest change first, for the picker. An empty album is listed but not selectable.
- `GET /mediatar/shares?kind=ALBUM` (or `ASSETS`): only the album links, or only the picture links. An album link is not the link of a picture in it (`?assetId=` finds picture links only).
- An album the library does not have is 404 (the library answers 400 or 404 for an unknown album id, as for an unknown asset) and nothing is made.
- **Screen:** an "Album megosztása" button in the page header for who has `mediatar.share`; it opens a dialog with the album picker, the same form as the picture's, the made address, and the list of our album links with revoke (asks first).

## Links to service records: a ticket and a worksheet (task os-mediatar-szerviz-foto; acrobot 68282, 68285)

`MediaLinkSubjectType` has two more kinds: `SERVICE_JOB` (a hibajegy and the maintenance sheet: the same `ServiceJob` record, labelled by its number) and `WORKSHEET` (a munkalap, labelled by its number). The record's id is still a plain id; the service checks that the record exists when the link is made (404 `subject_not_found`).

**The right depends on the KIND of the record** (`media-link-access.ts`, one place for all the routes):

| kind                       | read (list, picture through a link) | create                                | remove                                |
| -------------------------- | ----------------------------------- | ------------------------------------- | ------------------------------------- |
| `PRODUCT`                  | `mediatar.view`                     | `mediatar.view` and `products.manage` | `mediatar.view` and `products.manage` |
| `SERVICE_JOB`, `WORKSHEET` | `service.view`                      | `service.manage` and `mediatar.view`  | `service.manage`                      |

- **The service kinds are for the company's own staff only.** A partner account (a customer or a supplier) is refused whatever rights it carries: the `PARTNER_SERVICE` role carries `service.view` and `service.manage` and sees its own sites' tickets, and a picture of the library is the company's own material. Making a picture visible to a partner is a separate, spoken decision (a marker on the link): it is not built.
- **A product manager cannot detach a service photo, and the other way round.** The routes only let a request in (`mediatar.view` or the service right); the service decides by the kind of the row.
- **A service person without `mediatar.view` sees the pictures of THEIR record through the link:** `GET /mediatar/links/:id/thumbnail` (the small picture only; `?size=preview` is the library's and needs `mediatar.view`). The library does not open for them.
- **A refusal never says whether a link exists:** a link that is not there, a service link asked by a partner, a product link asked by someone without `mediatar.view`, and a detach the caller may not do all answer the **same** 404 (`there is no such link`).
- `GET /mediatar/assets/:id/links` (the library's own list for a picture) shows only the kinds the caller may read: a library viewer does not learn which tickets a picture is on.
- **A person without `mediatar.view` gets only what a card needs of a linked picture** (the file name, the kind and the time): the place (city, country), the description, the size and the dimensions stay in the library (barracuda on #3283). A library viewer gets everything.

### The screens for service records (os-mediatar-szerviz-foto, PR 2)

- **A "Képek a Mediatárból" card on the ticket (`/szerviz/hibajegyek/:id`, and the maintenance sheet, the same page) and on the worksheet (`/szerviz/munkalapok/:id`):** the linked pictures' thumbnails (the picture comes **through the link**, `GET /mediatar/links/:id/thumbnail`, so a service person without `mediatar.view` sees them; the library does not open), the file name and note, and the states "missing" and "unavailable" in their own sentences. **Only for our own staff with `service.view`:** a partner account never sees the card (the server refuses it too).
- **"Kép kapcsolása a Mediatárból"** (needs `service.manage` and `mediatar.view`) opens a small library picker (search in the file name, thumbnails, one click chooses; a picture already on the record is marked and not selectable). **"Leválasztás"** (needs `service.manage`) asks first: the picture stays in the library, only the link goes.
- In the Mediatar's open-picture dialog the "Hova tartozik" list shows the service links the caller may read (as "Hibajegy: SZ-…", "Munkalap: MK-…", each linking to its page); a service photo is detached from the record's page, not from the dialog.

## The tagging switch covers the manual run too

`MEDIA_TAGGING_ENABLED=true` is needed for ANY picture to go to the AI service: the scheduled round and `POST /mediatar/tagging/runs`. `mediaTaggerFromEnv` returns no tagger without it, and a run then answers 503 `not_configured`. Before this, only the scheduled round read the switch, and the manual run depended on the AI url and token alone, which production has for the chat: a user with `mediatar.tag` could have sent pictures to the provider before the owner decided about pictures with people. The stage has the switch on, so nothing changes there.

## The taxon list, version 2: the shop's own species (task mediatar-fajlista-v2)

`MEDIA_TAG_VOCABULARY_VERSION` is `media-vocabulary/v2`. The list (`MEDIA_TAXA`, in `packages/types/src/integrations/media-tags.ts` and `media-taxa-v2.ts`) is the 29 entries of version 1 first,
**key for key, level for level, parent for parent as written** (a test freezes them: the tags already recorded stay valid), then 286 new entries: 25 groups, 94 genera and 167 species, 315 in all.
The chain is species -> genus -> group, and the model is told to give the DEEPEST level it is sure of (its instructions in acropora-ai-agent already say so), so a picture it can only place
as a genus still gets the genus. A search for a group or a genus finds the species under it (`mediaTaxonWithDescendants`).

**Where the species come from:** the shop's own live-animal products (the Halak, Korallok and Gerinctelenek branches), read-only from the test OS's copy of the UNAS import (207 products, 2026-12-07);
the Latin name is the start of the product title. The Latin name is the English label (what the model is told: nothing is invented); the Hungarian label is the shop's own common name from the title
when it has a clean one, else the Latin name. A word that is not a species in a title ("frag", "spec", "mix") is never a species. Where the shop's title has a typo or an outdated name the VALID name
is on the list (barracuda's fact-check, message 68572): Anampses caeruleopunctatus, Calcinus laevimanus, Acropora austera, Tubastraea faulkneri, Mithraculus sculptus, Hymenocera picta, Micromussa lordhowensis.
Names the revision of which is not certain stay as the shop writes them (Premnas biaculeatus, Periclimenes brevicarpalis, Mirolabrichthys dispar and evansi); they wait for a taxonomy database
(WoRMS, Eschmeyer) and, once decided, a new version: **a key is never changed or removed in a version.**

**What the AI service accepts** (acropora-ai-agent `apps/api/src/media-tags.ts`): at most 400 taxa (315 now, room for 85), a key in UPPER_SNAKE of at most 64 characters, a name of at most 120 printable
characters, a parent that is on the list, no circle, a level of SPECIES, GENUS or GROUP; the guard on its answer keeps only keys from the list we sent. The tests of `media-tags.test.ts` pin all of it,
so a list the service would refuse does not pass CI.

**What it costs per picture (MEASURED on the test OS, 2026-12-07, after #3300 was deployed).** The service puts the lists into the prompt as JSON text before the picture. Five pictures of the shared test album,
`apply: false`, low detail, in both sizes (preview and thumbnail), one call each, model gpt-5.1: **10510 input tokens on every picture in both sizes** (at low detail the picture's size does not count, the lists
set the number), 59 to 74 output tokens, 0.9 to 2.0 seconds. Version 1's call was about 1700 input tokens, so **version 2 is 6.2 times the input: 8.8 thousand tokens more a picture, 10.5 million input tokens
for a thousand pictures instead of 1.7 million.** The estimate made before the measurement (9 to 10 thousand tokens of lists) held: the lists measured about 9.9 thousand (10510 less about 570 for the instructions and the picture, from version 1's 1696), at the top of the range; this JSON gives about 2.9 characters a token, not the 3.2 assumed. The run rows' `promptVersion` stayed `media-tags/v1` (it is the AI service's prompt, not the vocabulary): and the row does not store the vocabulary version either: a version 1 call and a version 2 call are told apart only by time (before or after the deploy of #3300 on the test OS). If the split is ever needed, `MEDIA_TAG_VOCABULARY_VERSION` would be a column of the run row, a PR of its own. What the run row does
NOT say is how much of the input the provider served from a cached prefix (the lists are the same for every picture and come first): the row stores the whole input count, so the price is read off the provider's
bill (cached input), not from here. The narrowing that costs least, if the bill says it is too much, is two calls: the first with the groups and genera only (139 entries, 11 thousand characters, about 3.5 thousand
tokens), the second with only the species of the group it found (3 to 22 species of a hobby group, 0.3 to 2.5 thousand characters): about 6 thousand tokens a picture, 40 percent less, for twice the calls and the
delay, new failure paths, and a change of the AI service and of the runner. It is not built.

**Re-tagging a picture that has earlier tags (rule of 2026-12-08, card f29e1f81).** A picture with a DONE run is skipped (`ALREADY_TAGGED`) unless the run says `force: true`, and the scheduled round never asks
again (it leaves the processed pictures alone), so a re-run is a deliberate manual one. **A re-run's answer REPLACES what the AI said before: every AI tag of the picture that nobody turned down is deleted and the
answer's tags are written, in one transaction.** A tag the new answer does not say is gone (a wrong species from an earlier run does not sit beside the right one; a species run that names only the species takes the
genus and the group of the first run with it), and a key the new answer says again carries the NEW confidence. An answer with no taxon in it clears the taxa. **A person's tags are never touched**, **a tag a person turned down
stays turned down** (its row stays, so the same key is not written again), and **a taxon under one a person turned down is not written at all** (barracuda, #3300): a person who said "ez nem Acropora" keeps that
true when a re-run names ACROPORA_AUSTERA, because the search for a genus counts its species and the picture would be found again; a turned-down group shuts its whole branch, and another branch of the same answer is
written. (Before this rule a key the picture already had from the AI stayed as it was, with the FIRST answer's confidence, and an AI tag the new answer did not say stayed too: a live Amphiprion ocellaris kept a
PREMNAS_BIACULEATUS tag at MEDIUM beside the right species.)

**No group or genus beside a taxon under it (card f29e1f81).** The answer's taxa pass `withoutParentTaxa` before they are written: a taxon that is ABOVE another taxon of the picture (through any number of levels of the chain, so a
missing middle level does not hide it) is left out, whether the other one is in the same answer or is a taxon a PERSON put on the picture. FISH beside CENTROPYGE_LORICULA and the genus ZEBRASOMA beside ZEBRASOMA_XANTHURUM,
measured on the stage test album on 2026-12-08, were doubles left by runs from before the replace rule (the old code kept the earlier run's tags; none of the 170 recorded dry-run answers, as the service returned them, holds a genus with its own species in ONE
answer, and the AI service's guard drops a parent of a given taxon, `PARENT_OF_GIVEN`, as the run rows show). The AI service's guard is not taken on trust: the OS applies the same rule to what it writes, and it also sees what a
person put there, which the service cannot. A person's group does not hold back the AI's species under it (both stay), and a person's tag is never touched. Not done: a person who ADDS a species over an AI group tag leaves
that AI group standing (deleting an AI tag is not a person's act here, and rejecting it would say "no"); and tags already written by older runs stay until the picture is re-run.

**To start it on the test album** (one picture a request, a paid call each, under the daily ceiling, `MEDIA_TAGGING_ENABLED=true` and `MEDIA_TAGGING_ALBUM_ID` set): `POST /mediatar/tagging/runs` with
`{"assetIds": ["<picture id>"], "imageSize": "preview", "detail": "low", "force": true}` (and `"apply": false` first, to see the answer on the run row without writing a tag). The picture must be in the tagging album
(`NOT_IN_TAGGING_ALBUM` otherwise: `force` does not pass that gate). The run row has the input tokens, which is the measurement of the cost above.

**The AI service's per-minute limit is not the picture's failure (card 9fdd6c73).** The AI service allows 20 `/v1/media-tags` calls a minute per caller address and answers 429 over it, without asking a model (measured on the stage 2026-12-08: a 150-call measurement got 15 of them). The OS used to write that as a FAILED run row (`HTTP 429`), so it grew the picture's failures (three park a picture from the scheduled rounds) and kept the day's call it had reserved. Now the tagger answers `RATE_LIMITED` (with the service's `Retry-After`), no run row is written, the reserved call is given back (`releaseCall`), and the caller gets **429 `ai_rate_limited`** with `retryAfterSeconds`; a scheduled round stops with `RATE_LIMITED` (not `CEILING`), and the next round goes on. A 429 of the provider behind the service comes through the service as another status and stays a FAILED row.

## The album filter of the search

`GET /mediatar/search?albumId=<uuid>` narrows the search to one album of the library (the library's `albumIds`). It combines with the text, type, date and city filters, and, like them, it also goes with a tag (see the next section but one: the tag then counts inside the album). A malformed id is a 400 before the library is asked; an album the library does not have is a 404 `album_not_found` (see below). The screen's "Album" select lists the library's albums with their picture counts (`GET /mediatar/albums`, the one the share dialog uses) and writes `?album=<id>` to the address; if the albums cannot be loaded the select is not shown and the search still works. The stub's three invented albums hold the first twelve, the next seven and no pictures of its 60, so a search inside an album agrees with its count.

### What a search covers when no album is chosen (the live fix)

A search without an album covers the library account's OWN pictures only (see above). The live business account owns nothing and sees one shared album, so a search without an album came back empty there (measured by acrobot on the live OS, 2026-12-07: `/mediatar/albums` listed "Mediatár próba" with 93 pictures, every search 0). The stage account owns its pictures, which is why the stage showed them. So the Mediatár screen and the service picture picker now wait for `GET /mediatar/albums` and, when the address has no album, search the FIRST album of the library; the select also offers "Saját képek (albumon kívül)" (`album=own`, no `albumId` sent) for an account that owns pictures. With no albums at all, or when the list cannot be loaded, the search runs on the own pictures as before. A tag search takes an album only when one is chosen (no default album: without one the tag searches the whole library). An empty answer on the own pictures says the library's pictures are in albums.

### A tag inside an album

`GET /mediatar/search?tag=<KIND>:<KEY>&albumId=<uuid>`: the tag counts and pages INSIDE the album. The library cannot filter an id set, and the tag table (the OS's own) knows nothing of albums, so the server reads the album's picture ids from the library (its search with `albumIds`, 200 a call) and hands them to the tag table as `within` (`MediaTagService.assetIdsMatching(..., { within })`, `= ANY(...)` in the set's SQL, for the page and the exact count alike). An album with no pictures is an empty exact page without a tag-table query; one the library does not have is a 404 `album_not_found`. An album of 5000 pictures or more is a 400 `album_too_large` (the ids are not read on without end). The album's ids are **remembered for a minute** (`ALBUM_IDS_TTL_MS`, up to 20 albums, the oldest goes first): every page of a tag search inside an album used to read the whole album again (one library call a 200 pictures, up to 25), so paging made each step as slow as the first (barracuda on #3291). Within the minute the second page costs no library call for the ids; two searches of the same album at the same moment share one read; only a success is remembered (an album that is gone or too large is asked again). The price is staleness: a picture put into the album, or taken out of it, shows in the tag search for up to a minute (a picture taken out of an album stays in the library, so asking its details still works); a picture DELETED from the library drops out at once (its details answer not found and it is left out of the page). The memory is one for everyone, which is right because the OS reads the library with one key, so an album's id list is the same for every user; if a user or key of their own ever reads the library, the user or the key must become part of the memory's key. The memory is per API process.

### An album the library does not have: 404 album_not_found

Measured on the live OS (acrobot, 2026-12-07, the made-up album id of the live check's calibration): Immich answers **400** to a search with `albumIds` of an album it does not have or the key may not read ("Not found or no album.read access"). The OS client used to map every error but 401 and 403 to `upstream_error`, so the caller got 502 and the screen said "the library answered with an error, try again", which is wrong for a deleted album bookmarked in an address (`?album=<id>`). Now a 400 on a search that has an album in it is `album_not_found`: **404** from the API (`{ code: "album_not_found" }`), and the screen says "Ez az album már nincs a fotótárban." A 400 anywhere else, and any other status inside an album (500, 403, 401), keep their codes. **The mapping rests on one assumption, and a library update is where to look first if it breaks:** the client checks the album ids (UUIDs), the dates, the type and the paging itself before it sends a search, so a 400 on a search that has an album in it is taken to be the album. If a future Immich rejects some other combination of filters with a 400, that would also read as "the album is gone". `ImmichApiError` keeps the library's status as `httpStatus` (never the body). The stub refuses an album it does not know the same way, so the two clients agree. The tag search inside an album (`tag` with `albumId`) reads the album's ids through the same search, so an album that is gone is the same 404 there. (`GET /albums/{id}`, used by the share dialog, already answered `not_found` for 400 and 404 and is unchanged.)

## Uploading from the OS (card 56d7a410; barracuda 68789)

`POST /mediatar/upload` (multipart, field `file`, one picture a request) puts a picture into ONE target album of the library.
`GET /mediatar/upload` says whether it is on. Both need `mediatar.view`, and a partner account is refused (the library's own gate).

- **Its own user and key.** `IMMICH_UPLOAD_API_KEY` is the key of a separate Immich user with exactly `asset.upload` and
  `albumAsset.create`, an EDITOR of the album `IMMICH_UPLOAD_ALBUM_ID` and of no other.
  - Measured on the stage Immich 3.4.2 (2026-12-08, `agents/nautilus/immich-stage/feltolto-kulcs-hatar-2026-12-08.json`): such a key uploads and puts its own upload into that album.
  - It cannot remove from an album, rename one, delete, read any picture (its own either), list or read albums, search, create an album or a share link, or put anything into an album it only views or is not shared with. 18 of 18 refused.
  - Both settings empty, or the stub mode: no upload, and the screen shows no button.
- **Never the tagging album.** An upload album equal to `MEDIA_TAGGING_ALBUM_ID` turns the upload off at the start, with an error in the log, and every call checks it again. Uploading never starts the AI tagging.
- **Checked and cleaned before it leaves** (`apps/api/src/mediatar/upload/media-upload-image.ts`):
  - **Kind:** read from the bytes. JPEG, PNG, HEIC/HEIF and WebP pass; SVG, PDF (whatever its name), AVIF and RAW do not. A new kind is one row of the kind table.
  - **Size:** at most 50 MB a file.
  - **Pixels:** at most 100 megapixels, read from the header, nothing decoded.
  - **Metadata:** cleaned IN PLACE, losslessly (`tiff-metadata-scrub.ts`).
    - Taken out: the GPS directory; Artist, Copyright, XPAuthor, CameraOwnerName; the body, lens and camera serial numbers; the MakerNote.
    - Blanked: the XMP and IPTC blocks.
    - Kept: the orientation and everything else.
    - A file whose metadata cannot be followed is refused rather than sent half-cleaned.
  - **Name:** the library gets a generated one (`acropora-<time>-<random>.<ext>`), never the user's.
- **Memory and disk.** multer writes the file to a temporary file (this route's own limits: one file, 50 MB, one short field). A refused request is stopped by the guard before a byte is written. At most two pictures are cleaned and sent at once, the file is streamed to the library from the disk, and the temporary file is deleted whatever happens.
- **Answers.** A duplicate (the same bytes again) is `status: "duplicate"` with the picture the library has: "already up there", not an error. The album step reads each picture's own `success`: Immich answers 200 even when it refused the picture.
- **Log.** One `AuditLog` row per picture that reached the library (`MEDIATAR_UPLOAD`, entity `ImmichAsset` and its id), so a deletion request can be answered from who uploaded what.
- **Rate.** 300 pictures an hour per person, 600 for everybody (per API process).

## Video playback (card d3bf65d2, task os-mediatar-video-lejatszas)

`GET /mediatar/assets/:id/video` (`mediatar.view`, internal only, the picture preview's right) streams Immich's `GET /assets/{id}/video/playback`, with the browser's single `bytes=` range passed on, so the player seeks with 206 answers (Safari on an iPhone too). The big preview asks first with a two-byte range and then plays it in a `<video>`; the request is authenticated by the session cookie.

**What leaves, honestly.** Immich v3.4.2 plays its transcoded copy, or the ORIGINAL file when it made none (`playbackVideo`: `encodedVideoPath || originalPath`), typed by the file's extension. The route passes only `video/mp4` and `video/webm`: a ProRes or BRAW original, or a `.mov` not transcoded yet, is a 409 `video_not_transcoded` (the screen keeps the preview picture with a sentence). But a browser-playable original (an h264 `.mp4` Immich never transcodes, a `.webm`, any `.mp4` before its transcoding ends) goes out unchanged, with its metadata (GPS, device): the type cannot tell it from a transcoded copy (barracuda on #3358). So **every playback start is a row of the download log**, variant `PLAYBACK`, once per person and video in an hour (`PLAYBACK_LOG_WINDOW_MS`); seeking writes none; a log that cannot be written stops the video. **The log is a signal, not a control** (barracuda on #3358): a start is a request with no range or one from byte 0, which is how a player and a browser begin, so a client that asks `bytes=1-` on purpose gets all but the first byte without a row; it records what an honest player hands out, it does not stop a colleague who means to get around it. The screen's two-byte check and the player's first request arrive almost together, so a start can be two rows (noise, never a gap). Videos uploaded through the OS are cleaned of their metadata by the upload (task os-mediatar-video-feltoltes); those of the external library and of the Immich app are not.

**The container setting.** With `ffmpeg.acceptedContainers` [mov, ogg, webm] an h264 `.mov` is not transcoded and its original `.mov` is not playable here. On the stage `.mov` was taken out (acrobot, 2026-12-09: [ogg, webm]), so every `.mov` is transcoded to mp4 (measured: a 10 s h264 `.mov` played as `video/quicktime` at once and as `video/mp4` after 3 s). The live NAS setting is changed by hand at release.

### Uploading a video, in chunks (card 3c51d89f; plan `exchange-out/mediatar-video-feltoltes-terv.md` v2)

`/mediatar/upload/video` takes a video of at most 4 GiB (mp4 or mov) in 8 MiB chunks through the API and sends it to the library as ONE file. The picture route cannot: it stops at 50 MiB, and the web `/api` proxy keeps a request body in memory (64 MiB). **It is ON only when all three hold:** `MEDIATAR_VIDEO_UPLOAD_ENABLED=true`, `MEDIATAR_VIDEO_TEMP_DIR` (an absolute path: a named volume, never the container's own layer) AND the metadata cleaner runs (`ffmpeg` and `ffprobe` start in the API's image; checked once at the start, and without them the route stays off: a video would otherwise reach the NAS with its GPS and device).

- **Routes** (`mediatar.view` and `mediatar.upload`, internal staff): `GET` (status and this person's running upload), `POST` (start: size and kind), `GET :id` (state and the chunks held), `PUT :id/chunks/:n` (a raw `application/octet-stream` body; idempotent), `POST :id/complete` (a 202 at once; the work runs in the background), `DELETE :id` (abort).
- **An upload is a row** (`MediaVideoUpload`, UPLOADING, PROCESSING, DONE, FAILED, ABORTED), owned by one person; another person's id is a 404. The database holds the rules: ONE active upload per person (a partial unique index), two in all and 20 GiB a day per person under an advisory lock in the transaction that inserts the row. The daily bytes count the reservation, so an aborted or failed upload has used it.
- **A chunk** is counted as it streams (`Content-Length` is not believed), written to a temporary file and renamed. A chunk of a PROCESSING upload is a 409.
- **The cleaner (`ffmpeg-video-preparer.ts`).** The probe decides whether it is a video at all (an mp4 or mov container, a real video stream that is not a cover picture, a size in range, a duration; at most 32 streams), then `ffmpeg -c copy` writes a NEW file with only the video and audio streams and no metadata at the file, stream and chapter level (`-map 0:V -map 0:a? -map_metadata -1 -map_metadata:s:v -1 -map_metadata:s:a -1 -map_chapters -1`, `bitexact`, `+faststart`): no re-encoding, so it is fast and lossless, and a cover picture, a location track and the iPhone's timed-metadata track do not come along. **The result is checked, not trusted:** the clean file is probed again and must have only video and audio streams and no tag outside a closed list of structural ones (brands, handler names, language, vendor id); anything else fails the upload (`cleaner_failed`) and nothing goes to the NAS. Both programs read UNTRUSTED bytes AND decode (the stream-info search takes frames out), so each runs with `-probesize` and `-analyzeduration` small, a `ulimit` CPU-time and memory limit (a launcher that `exec`s the program with its arguments as arguments: no shell string), a wall-clock kill, `-protocol_whitelist file`, `-nostdin`, an environment with only `PATH`, and the program's own words are never kept (they may hold the file's text). An exit other than 0 or a signal is a failed upload; the original does not go on. **What it cleans, and what it does not:** the CONTAINER's metadata. `-c copy` carries the coded bitstream untouched, so anything inside the H.264 or HEVC stream itself (the SEI "user data unregistered" messages) stays, and ffprobe does not show it. Phones (iPhone and the big Android makers) do not put the place there; some drones and action cameras (some DJI models) do. If such a source ever comes, the `h264_metadata` or `hevc_metadata` bitstream filter that drops the SEI is the next step (carefully: the HDR mastering SEI must stay). **The switch (`MEDIATAR_VIDEO_UPLOAD_ENABLED=true`, in any environment) waits for two things, not for the merge:** the REAL phone clip's acceptance, and the CI's ffmpeg step; until both, only a local run measures the cleaner per change. **Not proven by the specs:** a REAL phone clip (the synthetic ones carry the tags an iPhone writes, but not its `mebx` track): the acceptance is a hand run on a real clip.
- **`complete` is one conditional update** (UPLOADING, or a FAILED upload with a restartable code, to PROCESSING): a second call changes nothing, so two make one library call. The job puts the chunks together, checks the `ftyp` box, runs the cleaner, sends the file with `node:http` (measured: `fetch` gathers the whole body in memory, 512 MiB took 576-591 MB of RSS, `node:http` with `pipe` 93 MB), puts it into the album, records who in the audit log and removes the folder. A heartbeat shows it is alive; a PROCESSING row whose heartbeat stopped is failed as `restart` by the sweeper, which also removes abandoned, finished and orphan folders (never a PROCESSING one).
- **ffmpeg and ffprobe** are in the API image (`apk add ffmpeg`, the distribution's package, not a downloaded binary); the image build checks that both run and that the mp4 and mov (de)muxers are there. The cleaner that uses them is the next change; every run of them reads UNTRUSTED bytes and is started with `-nostdin`, `-protocol_whitelist file` and a time limit.
- **The disk:** the reservation is three times the video's size (the chunks, the put-together file and the cleaned copy), taken off the free bytes of the volume together with every running upload's. With more than one API instance the temp folder must be ONE shared volume.

## Download at original size (card 39bb3232, task os-mediatar-letoltes)

**Why the OS serves it, and in two copies.** The original file of a picture comes from a phone with its WHOLE metadata: the place (GPS), the device and often its serial number, the exact time, an author and free text.
The pictures in the library are from a personal account, and a link or a download travels outside the company (barracuda's survey 2026-12-08, section 4). A share link never lets the receiver download
(`allowDownload` is always false: #3310); the download below is the OS's own, behind a login.

- `GET /mediatar/assets/:id/download`: **the cleaned copy**, `mediatar.view`. The OS pulls the original from the library (the key's `asset.download` right) and cleans a COPY of it with the upload's cleaner (`prepareUploadImage`, one cleaner for both):
  the GPS, the author and copyright, the serial numbers, the MakerNote, the free text and the XMP and IPTC blocks go (as for an upload), and **for the download also the device's make and model, the software and the lens**
  (`DEVICE_TIFF_TAGS`, passed as `withoutDevice: true`; the upload keeps them because they tie no picture to one camera, a copy that LEAVES the company does not carry them). The orientation and the date taken stay, nothing is re-encoded.
  A picture the cleaner cannot read with certainty, or of a kind it does not know (a video, a PDF, RAW), is refused **422** (`cannot_clean_*`, with a Hungarian sentence) and never handed out half-cleaned; only the original, for the narrow right, can be taken then.
- `GET /mediatar/assets/:id/download-original`: **the original with its metadata**, `mediatar.view` AND `mediatar.share` (OWNER and ADMIN), a route of its own so the narrow right is a decorator and not an `if`.
- `GET /mediatar/downloads`: **the log**, the same narrow right: which picture, which copy (`CLEANED` or `ORIGINAL`), how big, who and when, newest first, paged (`?assetId=` for one picture). The table `MediaDownloadEvent` is append-only; a download that failed (the library did not answer,
  the picture could not be cleaned) leaves no row, because nothing was handed out.

Every answer is `Cache-Control: no-store`, `nosniff`, with the policy header of a file that must run nothing, and a `Content-Disposition: attachment` (an ASCII name and the real one in RFC 5987 form; the name comes from the library, stripped of path characters, quotes and control characters).
The cleaned copy is named `<name>-tisztitott.<ext>`. A picture over 50 MB (the upload's own limit) is refused by the library client before its body is read. A partner account is refused whatever rights it carries (the library is the company's own material).

## Several tags, the order, and the place switch (card 5fe0bd74)

- **Several tags together:** `GET /mediatar/search?tags=TAXON:ACROPORA,SCENE:AKVARIUM&match=all|any`, at most ten terms; `tag=` is still one term.
  - The expression lives in `packages/types` (`media-tag-expression.ts`: parse, format, each term's keys), not in a controller: the collections (b4058c7e) will keep one each.
  - A taxon term finds everything under it (the v2 list), inside an album too.
  - `all` is measured term by term (`bool_or` per term in the HAVING), so one tag under two terms (a genus and its species asked together) counts for both.
- **The order:** `sort=newest|oldest|name`; without it, the library's own order.
  - **The library's search:** the date order is Immich's own (`order` of the metadata search). A smart text search keeps its relevance order, and an asked order is refused (400), not dropped.
  - **The file name:** Immich cannot order by name, so the whole filtered result is read (200 a call, at most 2000, else 400 `too_many_to_sort`), ordered by `mediaFileNameSortKey` (case and accents off, numbers by value: IMG_9 before IMG_10), paged by the OS, and remembered for a minute.
  - **A tag search:** ordered in the database by `MediaAssetFact` (the picture's file name, its order key and the date taken), the asset id breaking ties. The search fills the facts itself: before an ordered tag search, up to 300 of the set's pictures without facts are read from the library (5 at a time). A picture the library does not have is kept with no name and no date. A picture without facts comes last. The name key is compared in code point order (`COLLATE "C"`), the same order the library path uses.
  - **The facts do not stay old (card 5fe0bd74, mediatar-teny-frissites).** A fact's `updatedAt` is the last time the library was read for the picture. An ordered tag search reads again, besides the pictures with no facts (at most 300), the facts older than 30 days (at most 50 a search, the oldest first), so a picture renamed or re-dated in the library, or one the library lost (it is kept with no name and no date, and written as missing), does not keep its old name in the order. Three more rules: **a page that is shown keeps its pictures' facts for nothing** (the library was just read for the page: an unknown one is saved, a changed name or date corrected, an unchanged one only touched; best effort, a failure there is not the search's); **the reads are single-flight** (a read of one picture already on its way is waited for, not repeated, so two ordered searches of one album at the same moment ask the library once for each picture, and the call that started a read is the one that writes it); and nothing runs on a timer or in bulk: the refresh is the search's own and bounded. The 30 days is a cautious baseline, not a measurement: the facts table is new (first written on 2026-12-08), so on the stage no fact is older than a day, and the stage's read-only database role does not read these tables; the only measurement possible through the API (the order of an ordered search against the library's names and dates) found no difference on the 9 stage pictures that have tags. The scope's lists in `memberSql` are used as Sets (an album can be 5000 pictures).
- **The place switch:** `MediatarService.search(query, { place })`. With `place: false` the SERVER leaves out the city, the country and the description; the internal route passes `true`. A public reader of the library must get `false`, not a screen that hides them.

## Collections: tags as virtual folders, with a hand override (card b4058c7e; Balázs 2026-12-08)

A collection is a saved tag expression (`MediaTagExpression`, card 5fe0bd74) plus two hand lists. "Doktorhalak" is `any` of `TAXON:SURGEONFISH`; a picture of a doctorfish with no tag yet can still be put in, and one the tags wrongly call a doctorfish can be taken out.

- **Membership, one sentence:** a picture is in a collection when `(it matches the expression OR it was put in by hand) AND it was not taken out by hand`. The hand beats the tags in both directions. A taxon term counts everything under it, as in the search.
- **One engine.** Who is in a collection is never worked out by the collection's own code: the count and the pages go through `MediaTagService.assetIdsMatching` with the two hand lists as its scope (`alsoInclude`, `except`), and the pictures through `MediatarService.pageOfExpression`, the same page assembly the tag search uses (the library read five at a time, a picture the library lost left out, the count the table's). Only ONE question is answered in code: where ONE open picture stands (`mediaTagExpressionMatches`, over that picture's tags that count: a person's, and an AI tag nobody turned down). A test holds the two equal on the database, for every mix of expressions, tags and hand rows (`media-collection.engine.integration.spec.ts`).
- **The tables:** `MediaCollection` (name, its uniqueness key, description, the expression as JSON, the maker) and `MediaCollectionMember` (collection, picture, `INCLUDE` or `EXCLUDE`, who, when; one row per picture and collection, so a picture is never both). The maker leaving the OS leaves the collection (`SetNull`); deleting a collection takes its hand rows with it. The picture id has no foreign key (it is the library's own UUID), as in the tag table.
- **The name** is unique as a person reads it: in the composed (NFC) form, trimmed, spaces made one, lower case by the Hungarian rules (`nameKeyOf`), so a name pasted with a combining accent is the same name; a name taken between the check and the write is the database's refusal, answered 409 `name_taken` like the check.
- **What is saved is checked** (`mediaTagExpressionProblem`): a closed object `{match, terms}`, 1 to 10 terms, each `{kind, key}` ON THE LISTS, none twice. The search lets a key off the list find nothing; a SAVED expression must mean something. A stored row that does not pass is 500 `collection_corrupt`, never searched with.
- **Routes** (`/mediatar`, internal staff only; reading needs `mediatar.view`, every write also `mediatar.tag`): `GET collections`, `POST collections`, `GET|PATCH|DELETE collections/:id`, `GET collections/:id/assets?page&size&sort&albumId`, `GET assets/:assetId/collections` (where the picture stands against every collection: `IN_BY_RULE`, `IN_BY_HAND`, `OUT_BY_HAND`, `NOT_IN`, and whether it matches the rule), `PUT collections/:id/assets/:assetId {mode}` (put in or take out; the picture must be in the library, else 404), `DELETE collections/:id/assets/:assetId` (back to the rule). Both picture routes answer the picture's states after the change.
- **A collection is not an access boundary.** It groups pictures whoever may open the library may see anyway; nothing here is a second reader of the library.

## Sharing a collection (card 93949ded; acrobot 68938)

`POST /mediatar/collections/:id/shares` makes a share link from a collection's pictures. Needs `mediatar.view` AND `mediatar.share` (OWNER, ADMIN: the address in the answer opens the pictures), internal staff only. Body: the picture link's own `expiresInDays` (1 to 30, default 7), `password`, `description`; `allowDownload: true` is refused as for every link (400 `download_not_allowed`).

- **A snapshot, not an album.** The link is a picture link (the library's shared link naming the pictures) made from the collection's members AT THAT MOMENT, through the one picture-link code (`MediaShareService.createFromCollection`): same expiry rule, same library check, no download, no metadata, the same log. An ad hoc Immich album would need library writes and cleanup, and could not follow the collection either, so it buys nothing.
- **When the collection changes later, the link does not.** A picture put in afterwards is not on the link; a picture taken out afterwards STAYS on it until it expires (30 days at most) or is revoked. The screen says so before the link is made. The link row, its view and both log rows (made, revoked) name the collection, copied (`collectionName`; the collection can be renamed or deleted, and then `collectionId` goes null and the name stays).
- **Which pictures:** `MediaCollectionService.memberIds`: the same engine and hand lists as the collection's page, at most 51 asked, so "exactly 50" (a link) can be told from "more" (400 `collection_too_large`, with the number). Empty: 400 `collection_empty`. A picture the library has lost is left out of the link (the view's `assetIds` shows how many went); all lost is `collection_empty` too. Only a collection's link tolerates a lost picture: a picture link that names one is still 404, and a library that does not answer is still 502.
- **The limit is the picture link's 50** (`MEDIA_SHARE_MAX_ASSETS`), not a new one.
- **A picture taken out of a shared collection** (barracuda, #3330): the picture's collection states (`GET assets/:assetId/collections`) carry `liveLinks`, how many LIVE links (not revoked, not expired) made from that collection name the picture (`MediaShareRepository.liveCollectionLinkCounts`: a count by collection id, never an address, so reading the section needs no share right). Where the picture is NOT in the collection and `liveLinks` is above zero, the section says "Ez a kép még N élő linken látszik, amit ebből a gyűjteményből készítettek": taking a picture out by hand is often done so that it is not seen (a face), and a snapshot link keeps showing it until it ends or is revoked.

## Erasure on request (task os-mediatar-eltunt-kepek, PR 3; barracuda 69045, acrobot 69046 and 69051)

A person may ask for pictures of them to be erased. The OS part happens at once, the Immich part is a person's step.

- **The gate** (#3332): every library call of the Mediatar module goes through `ErasedFilteringImmichClient`. A picture on the erased list (`MediaAssetErased`) answers like one the library does not have: no details, thumbnail, preview or original, not in a library search or a tag search (hand lists included), no new share link, no tagging. The ids are kept in memory for 30 s per API process; the process that takes a request forgets them at once, any other within 30 s.
- **The preview** (`POST /mediatar/erasure-requests/preview`, card e3c2977b; OWNER and ADMIN): every id is read through the library gate. An id the library does not show is looked up in the OS: if the OS still keeps traces of it (a file name, a tag, a link to a record, album memory, a missing row, a share link naming it) it is listed as not shown, with those traces, because that is the typical case of a person's request (the picture was already deleted in Immich or taken out of the shared album); an id with no traces either (a typo, one already erased) refuses the whole preview with 422 `unknown_assets` and names the ids. Otherwise it answers each shown picture's name, kind and date, and a `confirmHash` over all of them (a not-shown picture as such). Nothing is written.
- **The request** (`POST /mediatar/erasure-requests`, #3333; OWNER and ADMIN): it carries the preview's `confirmHash`, and the preview is run again first: an id neither the library nor the OS knows is 422, and a hash for other pictures (or for a name, a date or a shown state that changed since) is 409 `preview_changed`, before anything is read or written. The albums of a shown picture come from the library, of a not-shown one from the OS's album memory. Then the pictures' albums are read first, then one transaction puts the pictures on the erased list, deletes everything the OS keeps of them (facts, every tag, runs, record links, album memory, missing rows), and empties the free text of the share links that showed them (description, album and collection names, on the log lines too; the ids stay). Every live link that named a picture or showed its album is revoked: the OS's key has no `albumAsset.delete` and no `sharedLink.update`, so it can take a picture neither out of an album nor out of a link (measured on stage 2026-12-08). Each link's maker gets a task saying why; the requester gets the Immich step as a task due in 72 hours.
- **Done** (`POST /mediatar/erasure-requests/:id/immich-done`, #3335): refused while links are pending, while the library still shows a picture, or while a link that showed one is live. **The limit:** with our key a picture deleted in Immich and one only taken out of the shared album give the same answer (measured on stage 2026-12-08, card comment 8101), so the check is necessary but not sufficient. "Done" means the pictures were deleted in Immich for good (force, past the trash), and that is the marker's word; the check only proves the OS's key no longer reaches them. The requester's task says the same.
- **The answer to the person** (`GET /mediatar/erasure-requests/:id`): two sentences from the settings, `MEDIATAR_ERASURE_BACKUP_NOTE` (how long the NAS's backups keep a picture; empty until the owner says it, and the answer is marked incomplete) and `MEDIATAR_ERASURE_AI_NOTE` (what the AI provider may keep of a tagged picture's request: the standard API terms, at most 30 days).

## Video projects: one NAS folder per video (task mediatar-projektek-s1; Balázs 2026-12-08, acrobot 69139)

A video project is one video's folder on the NAS, always with the same eleven subfolders (`MEDIA_PROJECT_FOLDERS`: `00_projekt` to `10_licenc`; the template and its decisions: `exchange/tartalom/mediatar-projekt-egy-oldal-2026-12-08.md`). The OS keeps the register and answers the path and the folder names. Slice 1 wrote nothing to the NAS (the folder was made by hand); since card ac6f3a34 the API can make the folder over SFTP, switched on by a setting (below).

- **The code is the folder's name:** `YYYY-MM-short-name` (`mediaProjectCode` in `@acropora/types`): lower case, accents taken off (ő and ű too), every other run of characters one hyphen, the short name at most 40 characters, cut at a hyphen. The screen's preview and the server call the same function, so they cannot differ. The code never changes, the title may (the folder may already exist).
- **The path:** the root `MEDIATAR_PROJECTS_ROOT` (`smb://host/share[/more]`, no credentials, no dot segments) plus `YYYY/code`, put together at answer time, so a new NAS is this one setting. The answer carries `relativePath`, `nasUrl` (`smb://...`, Finder's "Connect to Server") and `finderPath` (`/Volumes/<share>/...`, once the share is connected; if a volume of that name is already mounted, macOS adds `-1`). Without the root both are null and the list says `rootConfigured: false`; that is not an error.
- **The same title and month twice makes one project:** the code is unique; a second save answers 200 with `created: false` and the project that is there (a save racing another answers the one that won). A new one is 201, `created: true`.
- **State and marks, all set by hand:** `status` (`PLANNING`, `SHOOTING`, `EDITING`, `DONE`, `PUBLISHED`, any to any); `cutDone` (Luca's cut in the Blackmagic Cloud project is done: `true` keeps the first time and person, `false` clears both); the YouTube video (`youtube`: the id or a `watch?v=`, `youtu.be`, `shorts`, `live` or `embed` link, kept as the 11-character id; null clears it).
- **Routes** (`/mediatar`, internal staff only, all need `mediatar.view` and nothing more: whoever has the Mediatár may make a project): `GET projects` (newest first, no paging), `POST projects {title, month}`, `GET projects/:id`, `PATCH projects/:id {title?, status?, cutDone?, youtube?}`. Errors: 400 `invalid_title`, `invalid_month`, `invalid_status`, `invalid_youtube`, `invalid_project` (nothing to change); 404 `not_found`.
- **The table** `MediaProject` (code, title, status, `cutDoneAt` and who, `youtubeVideoId`, the maker, times); the maker or the marker leaving the OS leaves the project (`SetNull`). Nothing here touches Immich; tying renders and pictures to a project (by the library's original path) is slice 3.

### The project folder made on the NAS (card ac6f3a34, task os-videoprojekt-nas-mappa-sftp; Balázs 2026-12-09)

With the switch on, **making a project also makes its folder** (`YYYY/code`) and the eleven subfolders on the NAS, over SFTP, as a NAS user that sees only the projects share (`os-projekt-iro`; measured by acrobot from the fleet machine 2026-12-09 15:37: the SFTP root lists only `/projektek`, the other shares answer Permission denied, `mkdir` and `rmdir` work there). The writer is `apps/api/src/mediatar/media-project-nas.writer.ts`, its settings `media-project-nas.config.ts`.

- **It only makes folders.** It never deletes, renames or writes into a file, and a folder already there is left as it is: a second make makes only what is missing (a subfolder taken away by hand is filled in, the files in the others stay).
- **Where it may write:** only `<root>/YYYY/code[/one of the eleven]`, the path built from a code `isMediaProjectCode` takes (no `/`, no `..`, no capital) and the fixed folder names; the root itself is never made. A file or a **link** where a folder should be is refused (`not_a_folder`, at that place): a link could lead out of the share, so nothing is made through it or over it.
- **The host key is pinned:** the NAS must answer with the SHA256 fingerprint set in `MEDIATAR_NAS_SFTP_HOST_KEY`, else the connection is closed before the password is sent (`host_key`). Without a valid fingerprint the writer stays off; there is no "trust on first use".
- **The project never depends on the NAS:** when the NAS cannot be reached or refuses, the project is made all the same; the create answer's `nasFolder` says `failed` and why (`unreachable`, `login`, `host_key`, `root_missing`, `not_a_folder`, `write_failed`), and the screen shows the hand-made way and the zip. A second save of the same title and month (and `POST projects/:id/nas-folder`) tries again; an archived project's folder is only looked at, never made.
- **Settings** (all in the env templates; off unless the switch is exactly `true`; switched on with a setting missing or wrong, the start log says which setting, never its value): `MEDIATAR_NAS_FOLDERS_ENABLED`, `MEDIATAR_NAS_SFTP_HOST`, `MEDIATAR_NAS_SFTP_PORT` (22), `MEDIATAR_NAS_SFTP_USER`, `MEDIATAR_NAS_SFTP_PASSWORD` (a secret: never logged or answered), `MEDIATAR_NAS_SFTP_ROOT` (the share as the SFTP server shows it, `/projektek`), `MEDIATAR_NAS_SFTP_HOST_KEY` (`SHA256:...`, from `ssh-keyscan -p PORT HOST | ssh-keygen -lf -`).
- **Routes** (internal staff, `mediatar.view`, the same right as making a project): `GET /mediatar/projects/:id/nas-folder` (the folder as it is now, nothing written: `{state: complete|partial|missing|failed|off, missing, made, reason}`, paths relative to the root), `POST /mediatar/projects/:id/nas-folder` (makes what is missing; 400 `project_archived` for an archived project). `POST projects` answers `nasFolder` the same way.
- **One connection per call, one call at a time**, closed after it; 10 s to connect, 30 s for the whole call (past it: `unreachable`). The log names the project's code, how many folders were made and the reason of a failure, never a setting.
- **The NAS is spared** (barracuda 69542, acrobot 69545): every look is an SSH login, and a NAS bans an address after failed logins. A project's look is kept for 30 s (a make's answer too), looks of one project at once share one call, and after a refused login or a wrong host key no call goes to the NAS for 10 minutes (the same refusal comes back): neither heals by trying again. The answers are kept in the API process only, a restart forgets them.
- **Traced:** a make that made something writes an audit row, `MEDIATAR_NAS_FOLDER` (who, the project's id, the code and the folders made); a failed audit write is logged and never fails the make.
- **The real boundary is the NAS user's right, not this code:** between the check (`lstat`) and the make (`mkdir`) someone writing on the share could swap a folder for a link, and the SFTP server resolves the parent path itself. So the NAS user may see and write only the projects share (measured 2026-12-09 15:37: only `/projektek`, the other shares Permission denied). Before switching on: that right, and the Synology auto-block with the API's address in mind.

### A project's renders and pictures from the library (task mediatar-projektek-s3)

The library sees a project's files through an Immich **external library** over the NAS project folders, read only (the renders, the pictures and the cover: `03_kepek`, `08_render`, `09_kozzetetel`, `MEDIA_PROJECT_LIBRARY_FOLDERS`). Making that library is an Immich admin step on the NAS, not code; its owner is the OS's business user, so the OS's key sees it with the rights it has (acrobot 69162). Nothing here writes to the NAS or to the library.

- **A file belongs to a project by its path, and nothing else:** `mediaProjectOfPath` finds the first `YYYY/YYYY-MM-short-name/<one of the eleven>/` run of segments in Immich's `originalPath` (the path inside the library's container, whatever the share is mounted as), matched exactly; subfolders of a project folder count. AND the file must come from an external library (`libraryId` set): an upload is never a NAS project file, whatever its path.
- **The library is asked by the path only to narrow the fetch.** The v3.4.2 metadata search takes the flat `originalPath` field (deprecated in v3.2.0 for the `filter` tree, still served; the rest of the client uses the same flat form) and matches it as `f_unaccent(originalPath) ILIKE '%x%'` (`server/src/utils/database.ts` 512-513). Measured on the stage Immich 3.4.2 with the OS's key, read only (2026-12-08, `agents/nautilus/immich-stage/ut-szuro-2026-12-08.json`): the field is served, it is a substring match, case is ignored, `_` is a wildcard, and an uploaded picture's `libraryId` is null. So every path that comes back is checked again here; `skipped` on the page says how many the check dropped. NOT measured yet: the paths of a real external library (none exists on the stage); the first one made is to be measured before the live one.
- **Routes** (internal staff, `mediatar.view`): `GET /mediatar/projects/:id/assets?folder=03_kepek|08_render|09_kozzetetel&page&size` (newest first; the items are the library's usual assets, the thumbnail and the large view are the usual routes; the count is the library's, exact on the last page), `GET /mediatar/assets/:assetId/project` (which project a picture lies in, by its folder: `{code, folder, project}` with `project` null when the folder has no project in the OS, or null when the picture lies in none).
- **The published render** is a mark, not a file name: `PATCH /mediatar/projects/:id {publishedRender: assetId | null}`. The asset is read from the library and must lie in THIS project's `08_render` from an external library, else 400 `not_a_render_of_project`; an erased or lost one is 404. The view carries `publishedRenderAssetId`.
- **Every call goes through the erased-picture gate:** the path search leaves an erased picture out (and its count), an erased picture's source is `not_found`. In the stub mode the invented pictures are uploads, so a project page is empty there, not made up.

**The projects screen (task mediatar-projektek-s2).** `/mediatar/projektek` is the list: a card for each project in the server's order (newest first), with the title as a link, the code and month, the status, Luca's cut ("Luca vágása kész" with its date, or that it is not done yet) and the YouTube link; the "Új videóprojekt" button is there for whoever has `mediatar.view`, as the routes are. The dialog asks the title and the month and shows the FOLDER'S NAME as it will be (`mediaProjectCode` from `@acropora/types`, the function the server calls, so the preview and the saved code cannot differ); a title with no letter or digit cannot be saved; the same title and month makes no second project, the dialog says so and opens the one that is there (`created: false`). `/mediatar/projektek/<id>` is the page: the status (any to any, by hand), the "Luca vágása kész" mark, the YouTube field (a pasted link or an id, the id previewed with `youtubeVideoId`, a non-link refused before it is sent; an emptied field with a video set clears it with `null`), the three paths each with its own copy button (relative, `smb://` address, Finder path), and **the steps to make the folder by hand with the eleven names and a copy-all**: the OS writes nothing to the NAS (slice 1), so this is the work until a later slice. While `MEDIATAR_PROJECTS_ROOT` is not set the list and the page say so and show only the path relative to the store. The library pictures follow in the next paragraph.

**The pictures on the project page (task mediatar-projektek-s3, the screen).** Under the paths the page has three sections, one for each library folder, asked on their own: "Renderek" (`08_render`), "Képek" (`03_kepek`) and "Közzététel (borító)" (`09_kozzetetel`). Each is a grid of the usual thumbnails, newest first, 24 to a page with "Több betöltése" appending the next; the heading shows the count, an empty folder says that the files go in the NAS folder and the library reads them in, and the pictures the library found but the server left out (not in this project's folder) are counted in one sentence (the counts of the pages add up). A click opens the library's own large view (`MediaDetail`, now in `media-detail.tsx` and shared with the library screen, so tags, links, sharing and collections work as there). The render section has the hand mark: every render has "Közzétettnek jelölöm", the marked one shows "Közzétett render" and "Jelölés levétele" (`PATCH {publishedRender}` with the asset id, or `null`); a file the server does not take for a render of this project says so (`not_a_render_of_project`), and one already gone from the library (404) has its own sentence. The large view of a picture that lies in a project folder has one more line, "Ehhez a projekthez tartozik: <title> (folder mappa)", linking to the project (`GET /mediatar/assets/:assetId/project`); when the folder's code has no project in the OS the line says that, and a picture of no project (most of them) shows nothing, an error included. The tests: `media-project-images.component.test.tsx` and `media-asset-project.component.test.tsx`.

**Archiving a project instead of deleting it (task mediatar-projekt-archivalas).** There is no delete route, on purpose: a project's code IS the NAS folder's name, and a project deleted and made again with the same title and month would point at the folder of the old one. So a project is archived: `MediaProject.archivedAt` (a nullable time, migration `20261208235900_media_project_archive`, no row changed). It is a column of its own and not a sixth value of `MediaProjectStatus`, because the status is the video's stage: an archived published video stays published, putting it back changes nothing else, and an enum value would have lost the stage it was archived from. The row, the code and the folder name stay taken: the same title and month as an archived project makes no second one (`created: false`, the archived project is the answer, with its `archivedAt`). `PATCH /mediatar/projects/:id {archived: true | false}` archives (a project already archived keeps its FIRST time) and puts it back; `GET /mediatar/projects` answers the active projects, and `?archived=true` only the archived ones (`archived` is `true` or `false`, else 400). An archived project is still read by its id, its pictures are still read, and the library picture's project line still names it; nothing about it is frozen (it can be edited, and the same right, `mediatar.view`, archives it). On the screen the list has an "Aktív" and an "Archivált" view, the project page has the "Archiválás" / "Visszaállítás" button and a notice while archived, and the new-project dialog says when the project that is there is archived. The tests: the service spec (the list's filter, the two changes, the answer's `archivedAt`, the archived project as the answer of a second save), the integration spec (the row and the code stay, the first time stays, the lists, put back) and `media-projects.component.test.tsx`.
