# Sync Format

Sync writes plain files to storage the person chooses, with no vault, key, recovery phrase, or Rapier server holding notes (`repo/notes/sync-plain.mjs:2-4`, `repo/notes/sync-plain-session.mjs:12-22`).
Locked notes stay on the device (`repo/notes/sync-state.mjs:46-61`, `repo/notes/sync-replica-session.mjs:118-123`).

## Areas and Store Layout

| Store path | Area | Holds | Writer and trigger | Source |
| --- | --- | --- | --- | --- |
| `<Name>.md` | root (`""`, batch `"notes"`) | One Markdown note, exact UTF-8 bytes | Core A on note save, merge, rename, or republish | `repo/notes/sync-replica.mjs:79`, `repo/notes/sync-replica.mjs:430`, `repo/notes/sync-replica.mjs:682` |
| `<Name>.<ext>` | root (`""`, batch `"notes"`) | One code or text file in `CODE_EXTENSIONS`, exact bytes | Core A on save, rename, or conflict copy | `repo/notes/model.mjs:218-228`, `repo/notes/sync-replica.mjs:17`, `repo/notes/sync-replica.mjs:803` |
| `.rapier-cards/about.json` | `".rapier-cards"` | The sections, what is folded, the devices | Core A when any of them changes | `repo/notes/sync-card-parts.mjs`, `repo/notes/sync-replica.mjs` |
| `.rapier-cards/<hh>.json` | `".rapier-cards"` | The cards of the notes whose path hashes to `<hh>` | Core A on card change, merge, Lock, or rename | `repo/notes/sync-card-parts.mjs`, `repo/notes/sync-replica.mjs` |
| `.rapier-sync` | root (`""`) | 33-byte destination marker | Store driver on first setup (`create: true`), checked before writes | `repo/notes/plain-destination.mjs:29-48`, `repo/notes/plain-drive.mjs:321-329`, `repo/notes/plain-github.mjs:252-260` |
| `.rapier-plain-check-<uuid>` | root (`""`) | Disposable conditional-write probe | Store driver once per destination during `connect()`, then deleted or trashed | `repo/notes/plain-store.mjs:14`, `repo/notes/plain-s3.mjs:83-118`, `repo/notes/plain-drive.mjs:475-501` |
| `attachments/<name>` | `"attachments"` | Linked pictures and files, exact bytes | Core A before publishing any note that links the path | `repo/notes/sync-replica.mjs:16`, `repo/notes/sync-replica.mjs:575-576`, `repo/notes/sync-replica.mjs:645-651` |
| `audio/<name>` | `"audio"` | Linked voice recordings, exact bytes | Core A before publishing any note that links the path | `repo/notes/sync-replica.mjs:16`, `repo/notes/sync-replica.mjs:838`, `repo/notes/audio.mjs:52` |
| `<ImageName>.<imgExt>` | root mapped to `"attachments"` | Existing top-level Obsidian picture | Never created at root by Rapier, kept in place and mapped by `withWikiPictures` | `repo/notes/plain-wiki-pictures.mjs:20`, `repo/notes/plain-wiki-pictures.mjs:155-170` |

- Only root, `attachments`, and `audio` are sync areas (`repo/notes/sync-replica.mjs:79`, `repo/notes/sync-replica.mjs:838`, `repo/notes/plain-cloudflare.mjs:12`, `repo/notes/plain-github.mjs:587`).
- Every store write supplies either `{ifAbsent: true}` for a new path or `{ifRev: <rev>}` for an observed revision, and every delete supplies `{ifRev: <rev>}` (`repo/notes/sync-replica.mjs:682`, `repo/notes/sync-replica.mjs:705`, `repo/notes/sync-replica.mjs:721`, `repo/notes/sync-replica.mjs:726`).
- Batch and companion manifests sort media `put` (`0`) before root `put` (`1`), root `remove` (`2`), and media `remove` (`3`) (`repo/notes/sync-replica.mjs:532`, `repo/notes/sync-replica.mjs:575-576`, `repo/notes/sync-replica.mjs:999`).

## iCloud

iCloud has no folder a website can write to, so the paths above are records in the person's private CloudKit database: container `iCloud.website.rapier`, zone `RapierNotes`, record type `RapierItem` with two encrypted fields, `about` (text) and `data` (bytes) (`repo/notes/plain-icloud-items.mjs`, `repo/android-sync/src/main/java/app/rapier/sync/NativeICloud.kt`).

| Record name | `about` | `data` |
| --- | --- | --- |
| `key` | `{v: 1, marker}`, the marker being what `.rapier-sync` holds | 32 random bytes |
| `f_<64 hex>`, the HMAC-SHA-256 of the path under `key` | `{v: 1, path, hash, size, time, id, ver}` | The first 512 KiB |
| `p_<64 hex>_<ver>_<n>` | none | Part `n + 1` of a larger file, 512 KiB each |

- Names, hashes, sizes and times are only inside `about`. Apple sees how many records there are, roughly how large, and when each changed.
- A replacement takes a new random `ver`, saves its parts, then swaps the `f_` record at its `recordChangeTag` and deletes the old parts in one atomic request. A second create of one path is refused, because both devices reach the same record name.
- `id` is random and stays while a file keeps its record.
- A file is at most 50 MB. Parts no file names are deleted after a day.
- A missing zone is a removed destination, never a deletion of notes. `about.v` above 1 asks for a newer Rapier. A record of any other kind is skipped.

## Destination Marker and Capability Probe

- `.rapier-sync` is exact ASCII `^[0-9a-f]{32}\n$` (33 bytes: 16 random bytes hex-encoded plus LF byte `10`) (`repo/notes/plain-destination.mjs:4`, `repo/notes/plain-destination.mjs:29-31`, `repo/notes/plain-destination.mjs:43-44`).
- Setup writes `.rapier-sync` with `ifAbsent: true` only when `create: true` and no prior `place` is bound (`repo/notes/plain-destination.mjs:42-46`, `repo/notes/plain-drive.mjs:321-325`, `repo/notes/plain-github.mjs:252-256`).
- Store `list()` hides `.rapier-sync`, and writing passes verify its revision has not changed before mutating user files (`repo/notes/plain-destination.mjs:59-74`, `repo/notes/plain-cloudflare.mjs:212`, `repo/notes/plain-s3.mjs:190`, `repo/notes/plain-webdav.mjs:175`).
- `.rapier-plain-check-<uuid>` matches `/^\.rapier-plain-check-(?:mp-)?[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/` (`repo/notes/plain-store.mjs:14`). One left behind when the app closed during the check is skipped silently in every census.
- Dropbox, OneDrive, S3, WebDAV, GitHub, and Drive write tiny probe payloads (`[0, 13, 10]` then `[255, 10, 0]`, WebDAV empty then `"rapier check one"`/`"rapier check two"`, GitHub `[1, 2, 3]` then `[3, 2, 1]`), require `409`/`412` on stale or duplicate conditions, and delete (or Drive-trash) the probe before admitting notes (`repo/notes/plain-dropbox.mjs:200-222`, `repo/notes/plain-onedrive.mjs:217-241`, `repo/notes/plain-s3.mjs:83-118`, `repo/notes/plain-webdav.mjs:115-156`, `repo/notes/plain-github.mjs:534-548`, `repo/notes/plain-drive.mjs:475-501`).

## Notes, Code Files, and Inline Blocks

- Markdown notes match `/^[^/\\]+\.md$/i` excluding `notes.json`, decoded as fatal UTF-8 (`ignoreBOM: true` on decode, raw `Uint8Array` preserved on `save` and `put` so UTF-8 BOM and LF/CRLF/CR survive unchanged) (`repo/notes/model.mjs:222`, `repo/notes/sync-replica.mjs:10`, `repo/notes/sync-replica.mjs:201-204`).
- Note text rejects unpaired UTF-16 surrogates (`0xD800`-`0xDFFF`) (`repo/kit/ledger/text-merge.mjs:32-42`).
- Code files match `/^([^/\\.][^/\\]*)\.([A-Za-z0-9]+)$/` with lowercased extension in the 69-item `CODE_EXTENSIONS` set (`txt`, `js`, `mjs`, `cjs`, `ts`, `tsx`, `jsx`, `json`, `jsonc`, `html`, `htm`, `xml`, `xhtml`, `vue`, `svelte`, `css`, `scss`, `sass`, `less`, `styl`, `py`, `rb`, `go`, `rs`, `php`, `cs`, `fs`, `fsx`, `java`, `kt`, `swift`, `m`, `mm`, `c`, `h`, `cpp`, `cc`, `cxx`, `hpp`, `hh`, `zig`, `sh`, `bash`, `zsh`, `fish`, `ps1`, `psm1`, `psd1`, `yml`, `yaml`, `toml`, `ini`, `cfg`, `conf`, `env`, `properties`, `sql`, `lua`, `r`, `dart`, `vb`, `pl`, `pm`, `ex`, `exs`, `erl`, `hrl`, `clj`, `cljs`, `scala`, `groovy`, `nim`, `graphql`, `gql`, `proto`, `diff`, `patch`, `tex`, `rst`, `adoc`, `asciidoc`, `tf`, `tfvars`, `hcl`, `sol`, `gradle`, `log`, `csv`, `tsv`), excluding `notes.json` and `rapier-backup.json` (`repo/notes/model.mjs:218-228`).
- Concurrent Markdown edits merge with `mergeText(base, local, remote, {oursId, theirsId: "files"})` where `oursId` is the session `record.device` or replica `state.device` matching `/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/` and never `"files"` (`repo/notes/sync-replica.mjs:804`, `repo/notes/sync-replica-session.mjs:358`, `repo/notes/sync-plain-session.mjs:8`, `repo/notes/sync-plain-session.mjs:19`).
- Unresolved Markdown conflicts write an inline `note-conflict:v1` block inside the `.md` file (`repo/kit/ledger/text-merge.mjs:44`, `repo/kit/ledger/text-merge.mjs:326-335`):
  - Opening line: `<!-- note-conflict:v1 {"id":"<id>","variants":[{"device":"<device>","length":<utf16CodeUnits>},...]} -->\n\n` (`repo/kit/ledger/text-merge.mjs:60-67`, `repo/kit/ledger/text-merge.mjs:330`).
  - Each variant (at least 2, sorted by `device` then `text`): `**Version from <device>**\n\n` + `<fence>markdown\n` + `<variantText>` + (`\n` if `<variantText>` does not end with `\n`) + `<fence>\n\n`, where `<fence>` is `max(2, longestBacktickRun) + 1` backticks (`repo/kit/ledger/text-merge.mjs:68-78`, `repo/kit/ledger/text-merge.mjs:327-333`, `repo/kit/ledger/text-merge.mjs:647`).
  - Closing line: `<!-- /note-conflict:v1 -->\n`, and Core A holds any `.md` note containing an unresolved conflict block with `attention` reason `"conflict"` (`repo/kit/ledger/text-merge.mjs:79`, `repo/kit/ledger/text-merge.mjs:334`, `repo/notes/sync-replica.mjs:414`, `repo/notes/sync-replica.mjs:992`).
- Notes may also carry inline comment footers `<!-- md-comments:v1 {"body":"p1:<len>:<h1>:<h2>","threads":[...]} -->` (`<`, `>`, `&`, `-` Unicode-escaped inside JSON strings) and governance markers `<!-- will/1 edit|append|keep[: <intent>] -->` ... `<!-- /will -->` (`repo/spec/md-comments.mjs:10`, `repo/spec/md-comments.mjs:41`, `repo/spec/md-comments.mjs:178-186`, `repo/agent/will.mjs:4-8`, `repo/agent/will.mjs:32-53`).

## Pictures and Recordings

- Attachments and recordings live at `attachments/<name>` and `audio/<name>` as exact binary files (`repo/notes/sync-replica.mjs:79`, `repo/notes/sync-replica.mjs:643`).
- `r.attach(note, file, bytes)` stores `attachments/<file>` and appends `[<escapedAlt>](attachments/<encodedFile>)` to `<note>` when no link resolves to `attachments/<file>` (`repo/notes/sync-replica.mjs:224-236`).
- Recordings are linked in Markdown as `[Recording <m:ss>](audio/<encodedFile>)` (or `[Recording](audio/<encodedFile>)`) with optional timestamp links `[<m:ss>](audio/<encodedFile>#t=<seconds>)` (`repo/notes/audio.mjs:49-53`, `repo/notes/audio.mjs:72-83`, `repo/notes/audio.mjs:96-99`).
- Core A scans Markdown links (`inline`, `reference`, `wikilink`, `embed`, `html`) and holds a note with `"attachment"` if any relative media path in `attachments/` or `audio/` is missing, excluded, held, or unverified on the store, or if an image link targets a path outside `attachments/` and `audio/` (`repo/notes/sync-replica.mjs:407-413`, `repo/notes/sync-replica.mjs:594-596`, `repo/notes/sync-replica.mjs:645-651`).
- `withWikiPictures` wraps the store so existing root image files (`attachmentKind(name) === "Image"` and `!isNoteFile(name)`) stay at root while translating exact `![[name.png]]` and `![[name.png|alias]]` embeds to `![alias](attachments/name.png)` in memory when reversible (`repo/notes/plain-wiki-pictures.mjs:20`, `repo/notes/plain-wiki-pictures.mjs:28-57`, `repo/notes/plain-wiki-pictures.mjs:124-128`).

## `.rapier-cards/`

- Each device keeps every card in one document, `.rapier-cards.json`, in its own journal. That document never travels. Its parts do.
- `about.json` is `{version: 1, sections, collapsed?, devices?}`. Every other part is `{version: 1, notes}`, note paths in code order.
- A note's part is the SHA-256 of its path (NFC, lower case): the first byte modulo 32, as two hex digits. A case-only rename stays in one part.
- A part is made with its first card. One whose last card left stays, as `{"version":1,"notes":{}}`, so a missing file is never read as a deletion.
- A pass merges every changed part at once, with both parts of a renamed note, writes the result here in one step, then sends the changed parts: where a card arrives first, where it left last.
- A card found in the wrong part is ignored. Any other file name in the folder is another program's and is passed over.

The document each device keeps, and the fields of a card:

- UTF-8 JSON with no BOM (`repo/notes/sync-replica.mjs:10-11`, `repo/notes/sync-replica.mjs:97-108`, `repo/notes/sync-replica-session.mjs:152`).
- Exact top-level fields (`repo/notes/sync-replica.mjs:100-106`):
  - `"version"`: integer `1` (`repo/notes/sync-replica.mjs:100`, `repo/notes/sync-replica-session.mjs:152`).
  - `"notes"`: object mapping note filename `<Name>` to `{at, pinned?, colour?, category?, archived?, order?, skill?, kind?, agent?, remind?, remindDone?, remindDoneFor?, remindSnoozedUntil?}` where `at` is a safe integer millisecond timestamp, `pinned`, `archived`, and sparse `skill` are booleans, `colour` (`""` or `"red"`, `"orange"`, `"yellow"`, `"green"`, `"teal"`, `"blue"`, `"purple"`, `"pink"`, `"brown"`), `category` (section name or `""`), `order` (base-62 fractional order key over `0-9A-Za-z`), and sparse `kind` (e.g. `"document"`) are strings, sparse `agent` is `{by, at}`, and sparse `remind` (`{at, repeat?, every?, unit?, snoozeMinutes?}`) carries rule-bound `remindDone`, `remindDoneFor`, and `remindSnoozedUntil`.
  - `"sections"`: `{at, list, collapsed?}` where `at` is a safe integer millisecond timestamp, `list` is an array of section-name strings in display order, and sparse `collapsed` maps collapsed section names to `true`. Optional root `"collapsed"` (`{at, skills?, pinned?, others?, archive?, trash?}`) records non-default built-in section collapse choices.
- A renamed note's row carries `was`: `{file, hash, at}`, the name it had and the SHA-256 the storage held under it. A device that still holds exactly that file renames its own. Of two, the later `at` stands.
- Merge rule (`mergeCards`): per note field against `base`, a one-sided change wins, two changes compare row `at` (`l.at < r.at` picks remote, else local), a note with no `base` entry takes remote `order` (`r.order ?? l.order`), and `sections` compares `a.sections.at < b.sections.at` when both sides changed `list` (`repo/notes/sync-replica.mjs:109-123`).
- Trashed notes and locked (`!allows(name)`) notes are omitted when building the document and redacted on remote read, and the part that named one is written again without it (`repo/notes/sync-replica.mjs:54`, `repo/notes/sync-replica.mjs:638-642`, `repo/notes/sync-replica-session.mjs:146`).

## Conflict Copies and Media Choice Copies

- Replica conflict copy name (`copyTarget`): `<stem> (conflict YYYY-MM-DD)<ext>`, where `<ext>` is from the last `.` after `/` (or `""` if none) and `YYYY-MM-DD` is `new Date(now()).toISOString().slice(0, 10)` (`repo/notes/sync-replica.mjs:764-766`).
- If that name is already occupied by different bytes locally or remotely, Core A appends a 12-hex SHA-256 prefix: `<stem> (conflict YYYY-MM-DD <sha256[0..12]>)<ext>` (if also occupied by different bytes, holds with `"taken"`) (`repo/notes/sync-replica.mjs:767-770`).
- Recorded in `state.copies["<name>:<sha256>"] = "<target>"` so retries reuse the same target name (`repo/notes/sync-replica.mjs:761-762`, `repo/notes/sync-replica.mjs:777`).
- When conflict copies are created (`repo/notes/sync-replica.mjs:785-828`, `repo/notes/sync-replica.mjs:940-966`):
  - Code file edited on both sides with a shared `base`: local bytes keep `<name>` and remote bytes are published to `<stem> (conflict YYYY-MM-DD)<ext>` (`repo/notes/sync-replica.mjs:803`).
  - First-join code collision (`!old`) or local edit republished after remote delete when another writer took `<name>` (`keepBeside`): remote bytes keep `<name>` and local bytes are published to `<stem> (conflict YYYY-MM-DD)<ext>` (`repo/notes/sync-replica.mjs:785-791`, `repo/notes/sync-replica.mjs:940`, `repo/notes/sync-replica.mjs:952`, `repo/notes/sync-replica.mjs:958-966`).
  - Media collision with shared `base`: both remote and local bytes are published to conflict copy names and `<name>` is held with `"conflict"` (`repo/notes/sync-replica.mjs:798-801`, `repo/notes/sync-replica.mjs:956`).
  - First-join media collision (`!old`, `separateNewMedia`) when no agreed unchanged note links `<name>`: local media moves to `<stem> (conflict YYYY-MM-DD)<ext>`, local Markdown links to `<name>` are rewritten to the copy, and remote bytes take `<name>` (`repo/notes/sync-replica.mjs:809-828`, `repo/notes/sync-replica.mjs:955`).
- Explicit held-media resolution (`resolvePlainMedia`) writes immutable copies `<area>/sync-<64-hex-sha256><ext>` (extension matching `/\.[a-z0-9]{1,24}$/i` or `""`) for both `local` and `remote` bytes locally and remotely before rewriting the note link to the chosen `sync-<sha256><ext>` path (`repo/notes/sync-plain-media.mjs:72-92`, `repo/notes/sync-plain-media.mjs:115-125`).

## Ledgers, Journals, and Tombstones

- Plain Sync writes no ledger, journal, or tombstone file into the user-visible store folder (`repo/notes/sync-replica.mjs:76-81`, `repo/notes/sync-plain.mjs:15-16`).
- Local Core A `disk` keys (`repo/notes/sync-replica.mjs:11`, `repo/notes/sync-replica.mjs:132-188`):
  - `.rapier-sync-core/journal/<16-digit-zero-padded-seq>-<64-hex-sha256>`: UTF-8 JSON (`version: 1`, `seq`, `place`, `device`, `files`, `base`, `moves`, `pending`, `outcomes`, `copies`, `merges`, `excluded`, `holds`, `last`, `syncedAt`, plus optional `head`, `batch`, `publication`, `refusal`) (`repo/notes/sync-replica.mjs:11`, `repo/notes/sync-replica.mjs:26-37`, `repo/notes/sync-replica.mjs:131`, `repo/notes/sync-replica.mjs:181-188`).
  - `.rapier-sync-core/bytes/<64-hex-sha256>`: verified content-addressed file blobs (`repo/notes/sync-replica.mjs:132-151`).
- Local Notes folder bookkeeping (`repo/notes/sync-replica-session.mjs:181-337`, `repo/notes/sync-state.mjs:5-42`):
  - `.rapier-sync.json`: UTF-8 JSON `{v: 1, plain: {provider, place, device, layout: "plain", connectionId, destination?, binding?, syncedAt?, replica: {key, text}}, lockedFiles?: string[], providerMetadata?: {[provider]: {[key]: base64}}}`, staged via `.rapier-sync-stage-<64-hex-sha256>.tmp` (`repo/notes/sync-state.mjs:5`, `repo/notes/sync-state.mjs:11-26`, `repo/notes/sync-state.mjs:48`, `repo/notes/sync-replica-session.mjs:311-314`, `repo/notes/sync-provider-metadata.mjs:28-45`, `repo/notes/owner.mjs:1319-1323`).
  - `history/blobs/<64-hex-sha256>`: shared blob store backing `.rapier-sync-core/bytes/<sha256>` in page sessions (`repo/notes/sync-replica-session.mjs:189-194`, `repo/notes/sync-replica-session.mjs:288-306`).
  - `providerMetadata` keys: `sync-cursor:<place>` (`{hash, place, snapshot}` or GitHub `{body, sha256}`), `sync-picture-map:<place>` (`{hash, version: 1, place, top}`), `drive/cursor/<sha256>` (`{value: {format: 1, place, token, scopes}, sha256}`), and `drive/create/<marker>/<requestId>` (`repo/notes/plain-destination.mjs:80`, `repo/notes/plain-destination.mjs:92-101`, `repo/notes/plain-github.mjs:91`, `repo/notes/plain-github.mjs:100-107`, `repo/notes/plain-wiki-pictures.mjs:78-108`, `repo/notes/plain-drive.mjs:233`, `repo/notes/plain-drive.mjs:365`, `repo/notes/plain-drive.mjs:404-410`).
  - `history/manifests/<noteId with : replaced by !>.json` (`version: 2`) holds each note's local history and canonical `rapier-ledger/2` envelope (`notes.sync.pull`, `notes.sync.merge`, `notes.sync.resolve`, `notes.sync.media`) (`repo/notes/history.mjs:15`, `repo/notes/history.mjs:118-125`, `repo/kit/ledger/format.mjs:79`, `repo/notes/sync-replica-session.mjs:267`, `repo/notes/sync-plain-conflicts.mjs:85`, `repo/notes/sync-plain-media.mjs:117`).
  - `notes.json` (`version: 1`) holds local `notes` (including `trashed`, `trashedAt`, `trashDigest`), `tombstones` (local permanent-delete proofs `{opId, file, revision, digest, device, at, deletedAt}`), and `conflicts` (proven conflict descriptors `{kind, path, blockHash, variants, resolvedBy?}`), committed under `.rapier-owner.json` (`repo/notes/model.mjs:18-19`, `repo/notes/model.mjs:192-212`, `repo/notes/owner.mjs:24`, `repo/notes/trash.mjs:65-75`, `repo/notes/trash.mjs:414`, `repo/notes/sync-plain-conflicts.mjs:11-14`, `repo/notes/sync-plain-conflicts.mjs:92-95`).
- Provider-side deletion retention and commit metadata outside the plain folder seam (`repo/workspace/sync-sqlite-worker.mjs:346-373`, `repo/notes/plain-drive.mjs:174-184`, `repo/notes/plain-github.mjs:331-337`):
  - Cloudflare SQLite Sync Worker (`rapier-sync` v3) moves `DELETE`d rows to `.rapier/removed/<ISO-timestamp-colons-dots-as-hyphens>-<uuid>/<path>` in SQLite (pruned past 30 days, 256 copies, or 64 MiB) (`repo/workspace/sync-sqlite-worker.mjs:8`, `repo/workspace/sync-sqlite-worker.mjs:12`, `repo/workspace/sync-sqlite-worker.mjs:349-372`).
  - Legacy R2 Sync Worker (`sync-worker.mjs` v2) copies deleted objects under `.rapier/removed/` and writes `<!-- rapier:removed <uuid> -->\n` with `customMetadata.rapierRemoved = "1"` (`repo/workspace/sync-worker.mjs:8`, `repo/workspace/sync-worker.mjs:17-21`, `repo/workspace/sync-worker.mjs:34-43`).
  - Google Drive stamps folders with `appProperties: {rapierPlain: "1"}`, created files with `appProperties: {rapierOp, rapierMarker}`, and removes files via conditional v2 `labels: {trashed: true}` (`repo/notes/plain-drive.mjs:108`, `repo/notes/plain-drive.mjs:174-184`, `repo/notes/plain-drive.mjs:614`).
  - GitHub commits single-file writes with headline `"Rapier: 1 file updated"` and batch commits with `"Rapier: <N> files updated\n\nRapier-Batch: <32-hex-id>\nRapier-Batch-Authority: sha256:<64-hex>"` (`repo/notes/plain-github.mjs:335`, `repo/notes/plain-github.mjs:422-424`).

## Name Rules and Size Limits

- Portable store leaf (`plainName`): non-empty well-formed UTF-16 string, `<= 255` UTF-16 code units and `<= 255` UTF-8 bytes, not `.` or `..`, no leading space, no trailing space or `.` (`repo/notes/plain-store.mjs:15-17`, `repo/notes/plain-store.mjs:30-33`).
- Forbidden characters in `plainName`: `/ \ < > : " | ? *`, controls `U+0000`-`U+001F` and `U+007F`-`U+009F`, and bidi/confusable code points `U+061C`, `U+200E`, `U+200F`, `U+2024`, `U+2025`, `U+2028`-`U+202E`, `U+2044`, `U+2066`-`U+2069`, `U+2215`, `U+29F8`, `U+29F9`, `U+FE52`, `U+FE68`, `U+FEFF`, `U+FF0E`, `U+FF0F`, `U+FF3C` (`repo/notes/plain-store.mjs:8`).
- Forbidden stems and prefixes in `plainName`: Windows device names `CON`, `PRN`, `AUX`, `NUL`, `COM0`-`COM9`, `COM¹`/`²`/`³`, `LPT0`-`LPT9`, `LPT¹`/`²`/`³` (alone or before `.`, case-insensitive), OneDrive reserved `.lock`, `desktop.ini`, `~$*`, and `*_vti_*` (case-insensitive), and any leading `.` except `.rapier-sync` and `.rapier-cards.json` (`repo/notes/plain-store.mjs:9-14`, `repo/notes/plain-store.mjs:30-32`).
- Store folder path (`plainFolder`): `/` segments trimmed of leading/trailing `/`, each passing `portableSegment` and not starting with `U+309B` or `U+1027`, plus no `.git` segment on GitHub (`repo/notes/plain-store.mjs:44-48`, `repo/notes/plain-github.mjs:43-47`).
- Ignored OS junk (`plainIgnoredName`): `.DS_Store`, `._*`, `Thumbs.db` (case-insensitive), and `desktop.ini` (case-insensitive) are skipped silently in every area, never read, uploaded, or deleted, and never block `synced` (`repo/notes/plain-store.mjs:26-29`, `repo/notes/sync-replica.mjs:86`, `repo/notes/sync-replica.mjs:847`, `repo/notes/sync-replica.mjs:1018`).
- Refused outside names: any listed leaf rejected by `plainName` sets `holds[<path>] = "authority"` (`attention`) and marks only its area `incomplete`, blocking deletion and rename inference in that area while valid files still sync (`repo/notes/sync-replica.mjs:849-857`, `repo/notes/sync-replica.mjs:873`, `repo/notes/sync-replica.mjs:915`, `repo/notes/sync-replica.mjs:930`).
- Unrecognized portable files: any listed path that passes `plainName` but fails `path()` (such as an unknown root file extension) is skipped by Core A and left untouched in the store (`repo/notes/sync-replica.mjs:76-81`, `repo/notes/sync-replica.mjs:852`).
- Byte limits: default `PLAIN_MAX_BYTES = 150000000` (150 MB), OneDrive `250000000` (250 MB), GitHub `100000000` (100 MB, batch cohort 512 ops / 8 MiB), Cloudflare SQLite Worker `2 MiB` text / `16 MiB` binary / `512 MiB` total / `10000` files (`repo/notes/plain-store.mjs:6`, `repo/notes/plain-onedrive.mjs:14`, `repo/notes/plain-github.mjs:12-14`, `repo/workspace/sync-sqlite-worker.mjs:6-7`).
