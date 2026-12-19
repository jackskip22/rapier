# rapier-ledger

The edit ledger and its carried parts. MIT, no dependencies. Part of
`rapier-markdown-kit`. The editor and this module use the **same** record validator,
splice replayer, root transition and interval transport. This is not a second history store.

```js
import {openLedger, readLedger, authorship, merge, writeDocument, readDocument} from 'rapier-markdown-kit/rapier-ledger';

// documentAuthority names the document across its copies; pass the same one to copies that may merge.
const ledger = openLedger('Hello', {filename: 'Hello.md', documentAuthority: 'example-document'});
const saved = writeDocument('Hello', {ledger});
const reopened = readDocument(saved);
const verified = readLedger(reopened.ledger, reopened.text);
console.assert(verified.text === 'Hello');
const clean = writeDocument(verified.text, {authorship: authorship(ledger)});
console.assert(readDocument(clean).ledger === null);
const together = merge(ledger, reopened.ledger);
console.assert(together.text === 'Hello');
```

## Record format

`rapier-ledger/2` is a plain JSON object:

```
{format, documentAuthority, start: {text, revision, root, sha256, metadata}, records,
 head: {revision, root, sha256, metadata}, complete, sha256}
records[]: {transaction, splices: [{pos, removed, inserted}], beforeHash, afterHash, metadata?}
transaction: {id, documentAuthority, baseRevision, revision, actor: {kind, id},
 transport, operation, requestId, sourceTransactionId, affectedBlockIds,
 parent, reverts, reapplies, createdAt, turnId?, sourceTransactionIds?}
```

`format` is `rapier-ledger/2`. `start.text` is the exact text before the first
retained record. Every outgoing record carries its own splices, including Undo and
Redo. Offsets and ranges count UTF-16 code units. No boundary may cut a surrogate
pair. Splices execute in their recorded order. UTF-8 checksums preserve CRLF, tabs,
NUL and non-ASCII text. The canonical text limit is 64 MiB. Each record has at most
64 splices. The existing record validator remains authoritative for field bounds.

Each metadata anchor is `{filename, docKind}`. The kind is exactly `markdown`,
`text` or `code`, independent of the filename extension. A record may carry
`metadata: {filename?: {before, after}, docKind?: {before, after}}`. Replay proves
each before value, the resulting head, and the effective assignments after inverse
records. An equal pair retains an explicit choice within an otherwise real act.
An equal pair alone does not create an ordinary act. Empty splices and equal source
roots require a changed metadata field or a valid inverse of an effective earlier
record. Arbitrary empty records are refused. Source roots and text digests remain
source-only. The envelope checksum also binds every metadata value and reference.

`sourceTransactionId` or `sourceTransactionIds` names earlier canonical acts
reversed by this act. Targets must still be effective. Inverses can target inverses.
Later effective assignments win independently for each metadata field. An inverse
that changes no visible value still records withdrawal of its target. Repeating
that withdrawal is a no-op. Compact navigation resolves both source and metadata
from its retained target. Export expands it without changing transaction identity.
A stable `turnId` groups only acts with the same actor kind and actor id. Labels
never group acts. Unknown `createdAt` values remain `null`.

`replayHistory`, `sourceBefore`, `historyProjection`, `selectiveUndo` and
`groupHistoryActs` derive transient views from these records. History input is
`{source, metadata, records, revision?, earliestRevision?, complete?}`.
`selectiveUndo(input, actIds, options?)` selects exactly the supplied act ids.
It returns source splices, `after`, `metadata`, `afterMetadata`, effective
`sourceTransactionIds`, and `effectChanged`. `unchanged` is true only when neither
visible state nor effective history changes. The caller commits the returned
source and metadata through its existing atomic document transaction.

Only this envelope version is read. An unsupported envelope is refused. It is not
converted, silently discarded or reported as complete. `historyEnvelope` produces
editor schema version 5 with `earliestMetadata` and `documentMetadata` anchors.

`start.sha256` and `head.sha256` hash UTF-8 text. The envelope `sha256` hashes
canonical JSON of every other envelope field: recursively sorted object keys,
array order preserved, JSON string/number spelling. Plain finite scalar data only:
no accessors, sparse arrays, cycles, undefined, negative zero or unpaired surrogates.
Readers reject unknown envelope/start/head fields, bad checksums, invalid records,
invalid source boundaries, a replay/root mismatch, or a head different from the
actual document. `historyEnvelope` additionally proves the editor's Undo/Redo branch.
Its optional third and fourth arguments are the expected text and metadata, as in
`readLedger`. Installing history can prove both source and navigation in one pass.

**Roots are path-dependent.** `textRoot(text)` mints the existing
`chars:fnv-base36:adler-base36` initial root. Each splice advances it with
`rootAfter(priorRoot, splice)`, matching the source store. A later root is **not**
a fresh hash of the whole current text. SHA-256 of the exact checkpoint text is
separate. This distinction preserves the editor's actual format rather than the
earlier design shorthand. A nonzero start names a retained checkpoint. It does not
claim to reconstruct discarded events. `complete: false` also permits a stated
revision gap in a partial ledger. Each retained splice must still replay exactly. An incomplete ledger never
claims to reconstruct events it does not contain.

`actor.kind` is `human`, `agent` or `system`. A named agent's `actor.id` is
`<door>/<host-given name>` (name at most 96 characters, combined id at most 160).
Without a name, the door stands alone. The name is a **host-supplied claim**, not a
verified identity. Timestamps are supplied record times, not independently attested.
Checksums detect inconsistency/corruption, **not forgery**: anyone able to rewrite a
file can rewrite its checksums and labels. Importing a label never grants a live
principal's read handles or authenticated document access.

## Optional carried parts

The default is **neither part**. In a self-contained page these inert scripts stand
beside the document's existing carried source:

| Element | Type and contents | Choice |
| --- | --- | --- |
| `#rapier-authorship` | `application/json`, `rapier-authorship/1` | Who wrote what |
| `#rapier-ledger` | `application/json`, `rapier-ledger/2` | The whole history |

Each body uses the same reversible `encodeCarried`/`decodeCarried` escape as the
page's source. `writeParts`, `readParts` and `takeParts` implement it. Duplicate,
executable, malformed or wrong-document parts are refused. If both are present,
the authorship projection recomputed from the ledger must agree exactly.

`rapier-authorship/1` is `{format, sha256, runs}`. `sha256` hashes the **current**
text. Runs are `[start, end, actorKind, actorId, at]`, in order, nonoverlapping and
covering every current character. A start without earlier authorship is attributed
to `system/unattributed`, time zero. Insertions take the inserting record's actor
and time, except text an Undo or Redo puts back: a splice inserting exactly the text
that a splice of the referenced act removed keeps the runs that text had. Deleted
runs disappear. Thus the projection contains **no removed text**.
An authorship-only import becomes a clearly incomplete insertion ledger. Future
attribution is again derived from that one ledger, never a mutable blame database.

A Markdown file carries the same optional JSON at EOF, outside its exact source:

```


<!-- rapier-carried/1
{"ledger":...,"authorship":...}
-->

```

The writer escapes `<`, `>` and `-` in that JSON (`\u003c`, `\u003e`, `\u002d`), so no `--` sits inside the comment.
This versioned EOF marker is reserved. An unfinished marker is refused, not silently imported as prose. The words
`<!-- rapier-carried/1` quoted inside a fenced code block are not a marker. The reader strips
only that exact suffix, validates it against the remaining exact text, and treats a
leading BOM as file metadata. Other Markdown readers ignore the comment. Plain
saves without a choice are unchanged. For executable code, use a web
page to carry metadata rather than appending a Markdown comment to program source.

The comparison page's `#rapier-base` is independent: `text/markdown`, with
`data-name`, `data-revision`, `data-sha256`, `data-by` and `data-at`, carries an exact
display reference. It is not reconstructed from the optional ledger and never
replaces current source. `rapier-html --compare original.md revised.md` packages both texts.

A comparison may also carry `data-fonts`, an HTML-attribute-escaped JSON string of
canonical embedded `[font:]` reference definitions. The admitted base record exposes
this as `fonts`. These resources belong to the exact comparison, outside its text,
digest and revision; they never become a source edit or ledger record. Font preparation
validates their actual bytes and reads font usage only from the original comparison.
Existing source-owned assets remain authoritative. A missing personal-library font is
embedded here when available, otherwise export refuses. Reopening and resaving need
no library or network, and never substitute the current device's default font.

## Merging copies without a server

`merge(first, second)` locates a common checkpoint with the same source root, exact
text, metadata, revision and record identity, then transports the second copy's record splices over the first's through
the shared interval transport. It preserves the first's ancestry and incoming
act identities, actors and times while minting local revision/root links. Both the public reader and the
editor's restore reader can replay the result. Both merge orders yield the same
text for independently edited nonoverlapping ranges; their ordered ledgers need
not be identical. Full and conflict receipts make repeated imports idempotent.

An identical replacement, the same removed units and the same inserted text, converges.
Both original acts, authors and authored rows remain. One of them carries the physical
splice; undoing that one leaves the text unchanged while the other act remains, and
undoing both restores the earlier text. The ledger format identifier stays `rapier-ledger/2`.
That unchanged identifier is not backward compatibility with an older reader. An empty
physical splice whose authored rows still name that replacement is part of this source's
reading of `rapier-ledger/2`. There is no `rapier-ledger/3`, no compatibility reader, and
no migration. A reader from before this rule rejects the record chain (`ledger_invalid`,
`Ledger: record chain differs`) and does not mutate the ledger. Mixed-version sync throws
`notes_history_unavailable` (`the note and its canonical history cannot be proved`). The
older participant's store snapshot and remote object count stay unchanged. That throw is
not a per-note `held` or `caughtUp` result, and the same format string is not
interoperability. This source does not rewrite the ledger into the older shape, and it
does not teach the older reader to accept the row. Reactivating any author of that
replacement checks the shared text again, including when the undone inverse stored no
splice and a later inverse still carries the withdrawal. Undoing that author withdraws
the text once no author remains. A different overlap does not. `merge` returns
`text_overlap_unpreserved` with the text merge's alternatives and the caller's exact
ledger. It does not append a synthetic act or drop either history. A ledger that already
contains `document.merge` is still recognized on a later import. Different Will `keep`
regions require conflict review even when one copy was unchanged. `review.required` names an unresolved result; a UI must not auto-accept
it. Rapier offers carried-copy imports from Compare through its existing review,
checks the live document again at commit, and installs the proven ledger before
publishing its receipt or opening the durable-save barrier. A rejected or stale
copy import mutates nothing. A failed install rolls the source and undo window back.
Copies without a proven common checkpoint are refused by this API. Independent
metadata fields travel with their source records. Divergent assignments to the
same field produce `metadata_assignment_conflict` with the original local ledger
unchanged. A metadata or inverse record that cannot be transported atomically
produces a typed conflict instead of a partial import. Imported acts keep their original
transaction IDs, authors, times, labels and turn IDs; inverse references name those same
retained acts. Repeated IDs must agree on their immutable act fingerprint (including
ordered removed/inserted bytes, explicit metadata choices and semantic inverse targets),
while positions, revisions, roots and parents may rebase. A mismatch produces
`act_identity_conflict` and changes nothing. A previously recorded synthetic conflict act
keeps the identity derived from both original envelopes; a new overlap does not mint one.

## Host integration and retention

The embed helper accepts `agentName`; the checked `rapier-connect` message carries
`agent: {name}`. WebMCP uses the registration owner's supplied client name. Modern
MCP uses the request's client metadata, outside tool arguments; a request without a supplied name stays unnamed. MCP editor snapshots include the
server's retained journal only in editor metadata, not in model-facing tool results.
The browser proves a replay suffix before preserving remote writers under local
revision links; missing remote events never become an invented complete history.

Rapier's live history supports before previews and Undo for individual acts or turns, preserving later edits.
Canonical records have no record-count or byte-window truncation. Storage and
recovery owners must retain the same records and their metadata baseline. A
bounded viewport or in-memory projection is a cache, not permission to delete
older acts. An explicitly incomplete input stays incomplete. Full history includes
removed text and can be much larger than the current document; carried export is
opt-in for each outgoing file. Authorship is also opt-in. Neither choice implies
signatures, identity verification, a relay server or automatic synchronization.

### Closed encrypted notes

The note owner stores this same envelope in its existing encrypted note-version
and recovery transaction. It binds document authority to the exact note identity,
checks the current read base and custody before commit, and saves the new source,
metadata and record atomically. On open, `readLedger(envelope, text, metadata)`
proves that state; `historyEnvelope` supplies the editor's derived navigation.
`exportLedger` and `ledgerFromAuthorship` require the actual current metadata.
A filename assignment never grants permission to rename a Notes storage path or
index. Encryption, enrollment, folder saves and note identity remain the note
owner's responsibility; the ledger adds no second store or plaintext side data.
