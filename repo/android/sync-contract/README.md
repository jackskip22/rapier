# Rapier Sync plain-file IPC

Source only: both apps compile these AIDL and Kotlin files independently. The main app has no network permission;
the companion owns only provider credentials, approved destinations and plain-file transfers. No Rapier content key,
passphrase, recovery phrase or encrypted-object API exists.

## Admission

Both Android apps ship protocol 2.6 with the Pro courier enabled. The `plain.outbox` capability requires minor 3 and
a journaled operation kind. A build with `RAPIER_SYNC_OUTBOX_ENABLED=false` omits the background transport. Both apps
and the Pro callback compile the same major constant.


The service requires the signature permission, the exact paired package and variant, one-package UID, and the same
current signing certificate. `negotiate` agrees on the major version and required capabilities. Every operational
request checks its protocol major and asks the authenticated `IRapierPro` callback for current entitlement before
reading destinations, credentials, queued files or descriptors. `pause` remains available after entitlement loss.

Capabilities: `pro.entitlement`, `plain.files`, `retry.explicit`. `SyncProtocol.TRANSFER` requires all three.

## Transactions

- 0 `negotiate`: agree protocol and capabilities
- 5 `resume`: explicitly retry only the selected approved destination's retained conditional uploads; returns `verifiedObjects` and `keptObjects`
- 6 `pause`: stop transfers without waiting for the active transfer
- 7 `authorize`: bind the current paired-app entitlement callback
- 8 `plainStatus`: approved destinations as `id/service`
- 9 `plainList`: one complete area listing through a read-only file descriptor
- 10 `plainGet`: complete bytes, revision and SHA-256, or `missing: true`
- 11 `plainPut`: complete descriptor, byte count and SHA-256, with exactly one of `ifAbsent` or `ifRev`
- 12 `plainRemove`: delete only at `ifRev`
- 13 `plainEnqueue`: retain one exact core operation and its staged bytes, without provider I/O
- 14 `plainOutbox`: read retained custody and terminal receipts
- 15 `plainOutboxGet`: read the exact staged original through a read-only descriptor
- 16 `plainOutboxAck`: release staged bytes only after the core's durable settlement or retained conflict copy
- 17 `detach` drains renderer work while admitted background operations remain eligible
- 18 `plainOutboxRetire` fences an operation before Lock, Forget or replacement completes
- 19 `plainBatchCommit` admits a staged ordered batch
- 20 `plainBatchRetire` fences a batch proved never dispatched
- 21 `plainLocate` reads scoped item metadata by the original provider ID
- 22 `plainMove` performs one native rename under the journaled operation ID and observed revision
- 23 `plainGitHubBatchCommit` admits a journaled GitHub batch at the exact observed branch head for the approved destination
- 24 `plainGitHubCensus` reads the notes, attachments and audio listings at a single head of that destination
- 25 `signingPut` and 26 `signingRemove` (minor 6, capability `signing.pending`): the one place a link crosses. A sender's open signing link is an id, a provider (icloud, onedrive or cloudflare), the https origin its status is read from (the Door for icloud and onedrive, the sender's own Worker for cloudflare), a read-only status token, a file name and an expiry at most 31 days out. Rapier Sync keeps the entries sealed under Android Keystore, checks them every 15 minutes, posts one notification per signed document and drops an entry when it is signed, expired or removed. No Rapier content, provider credential or other URL crosses.

`resume` names the approved destination ID and a native-generated control ID/generation; `pause` names the same
control ID with its synchronously incremented generation. The service refuses an older generation before resuming or
replaying. The control ID conveys cancellation order only, never destination or credential authority. Pause bypasses
the data-transfer queue, aborts active provider I/O, and remains caller-authenticated after entitlement loss. Both notes
and attachments share one page cancellation owner. Lock waits for native pause acknowledgement and old work to drain;
explicit Sync resumes only the selected connection. A failed/unknown upload acknowledgement retains its original job.

Transactions 1–4 are removed. No compatibility adapter or old data migration is provided.

## Plain files

A destination is an opaque 32-character lowercase hexadecimal ID, approved inside the companion. The service names
are `cloudflare`, `dropbox`, `drive`, `github`, `onedrive`, `webdav`, `s3`, `r2` and `workspace`. Areas are `notes` (the chosen folder's top) and
`attachments` and `audio` (its attachments and recordings folders). Names contain no slash, backslash, dot segment or control character. Provider
revisions are opaque printable ASCII, at most 256 characters. They are never interpreted as timestamps.

IPC 2.5 offers `plain.case.rename`. Dropbox and OneDrive return the provider's exact name and stable item ID with
reads and listings. A different spelling returns `CASE`. Only a confirmed missing item returns `missing`. A locate
or move receipt carries the name, ID, revision and size. The core journals the intent before asking for a move.
Dropbox moves the original ID through the temporary name for that operation. OneDrive uses a single PATCH with
the observed eTag. After a lost response the core locates the original ID before choosing any further move.

An upload descriptor is a regular file, opened read-only at offset zero, of exactly the admitted length. The complete
stream must match its digest before a durable upload job is published. The job retains its original destination and
write condition. Recovery reads back to recognize a prior unknown success. An uncertain attempted mutation is not
repeated, even if its target has since disappeared. A conflict or forgotten destination keeps the queued file.
Successful readback precedes acknowledgement.

The descriptor and journal are private, excluded from backup, and expose no shared folder capability. URLs, provider
keys, bearer tokens and arbitrary HTTP verbs never cross this boundary. Plain file names and contents do cross it.

## The core's courier contract

The JavaScript core alone owns the journal, agreed base, conflicts, state and decisions to retry. The companion
keeps only the custody needed to execute the core's operations while the page is closed. Neither queue admission
nor worker completion settles the core's journal.

An operation is `{id, op, name, area, sha256, condition}` plus its staged bytes. `id` is 32 lowercase hexadecimal
characters allocated and journaled by the core, `op` is `put` or `remove`, and `sha256` binds the exact staged bytes.
The condition is exactly `{ifAbsent: true}` or `{ifRev: revision}`. REMOVE requires `ifRev` and stages the retained
previous bytes. The transport binds the approved destination and lifecycle separately.

The page calls `store.enqueue(operation, bytes)`. This snapshots the bytes before yielding, verifies their journaled
digest, and stages them through the existing bounded IPC frames. The companion verifies the complete descriptor
before publishing the job. Repeating an operation ID is allowed only for the identical destination, kind, area,
name, bytes and original condition. The queue never allocates another ID or changes that condition.

`await store.receipts()` returns only terminal outcomes. A verified PUT receipt is `{id, rev, sha256}` from exact remote
readback. A verified REMOVE receipt is `{id, rev: null, sha256: null}` after confirmed absence. A refusal is
`{id, reason}`, including `conflict`, `not_configured`, `unconfirmed` or `retired`. Waiting jobs are not receipts.

Before the final conditional provider mutation, custody durably records the attempt. After interruption, readback
may verify that operation. A different or missing PUT target, or a still-present REMOVE target, after an uncertain
attempt returns `unconfirmed` for the core to reconcile. Native code never refreshes the condition, recreates an
externally deleted file, chooses a merge or conflict filename, or turns a held operation into another write.

For GitHub, transaction 14 can also return a complete preflight refusal. The companion records it when the approved
branch moved before any member could reach the provider. The proof names the batch, original place and head, and the
ordered operation IDs and SHA-256 digests. It survives restarts and partial acknowledgments. The page gives the proof
to the core as one batch so it can acknowledge the originals, read the new head and merge the saved edits.

If a GitHub commit reply is lost, the next foreground Sync reads the approved branch history. The submitted commit
carries the batch ID and a digest of the durable declaration. Recovery matches that identity, the original parent,
the whole resulting tree and the retained files before issuing the same publication receipt. A peer's later commit
can sit above the recovered one. The companion retains an uncertain batch until it finds complete evidence.

The core matches the receipt to its retained operation, durably settles its journal, then calls
`acknowledgeOutbox(id, originalSha256, 'verified')`. If it retains the original as a conflict or canceled operation,
it can acknowledge with `kept` after that retention is durable. Staged originals remain available through
`outboxBytes(id, {size, sha256})` until acknowledgment. Reading receipts does not acknowledge them.

Acknowledged identities and explicit retirement fences remain durable. A failed stage releases only an unpublished,
readable reservation. Recovery never erases a published job, an acknowledged identity, a retirement or unreadable
custody to free a slot. Lock, Forget and replacement fence the same operation IDs before old transfers can continue.

The existing Android Play entitlement is checked before provider setup and each transfer. Cleanup remains available
after entitlement loss. WorkManager carries only journaled operations. The main app has no INTERNET permission.
Pairing is a separate setup feature and is not required for this courier contract.

The Sync lead's 2 December 22:12 AWST ruling permits the core to retry an uncertain missing PUT once with `ifAbsent`.
That is a new durable journal decision and a new operation ID, after the original custody is settled or retained.
Reusing the old ID returns its held receipt and cannot clear an attempted-mutation or retirement fence. Native code
never authorizes this retry. The core settles an uncertain REMOVE found absent, and keeps both when an uncertain
replacement meets another revision.

With the courier enabled, raw `plainPut` and `plainRemove` are refused before staging or provider access. `resume` runs
only journaled outbox work and never replays the old foreground spool. Existing staged originals remain intact.
Renderer closure selects its negotiated mode explicitly: detach keeps journaled background work eligible, while a
foreground-only session uses its existing pause fence. No failed enqueue falls back to a raw mutation.


## Stable core destination identity

The page store exposes `place = companion:<destination>:<area>`. The destination is the existing opaque approved ID,
not an endpoint or credential. Native approval owns its service/account/folder binding. Rebuilding a driver, resuming it,
or refreshing a token preserves that identity. A different approved destination or area has a different identity.

An existing typed-key destination can rotate its secret only for the same username or access-key ID. Changing that
principal requires Forget and a new approval. Missing or corrupt sealed state behind an already published ID refuses
reuse. A new key is sealed before its destination ID is published. Typed setup still probes the explicitly entered
credentials before replacing the sealed key. No previously queued payload is sent through that probe.

A Cloudflare custody reuses its validated account, endpoint and folder without rediscovering or provisioning another
target. Missing or corrupt binding state behind an existing approval refuses reuse. The core receives none of those
private fields.

The selected core must also provide safe media dependency ordering. The inherited native notes-first queue policy is
not yet qualified for a linked note waiting on new media while the page is closed. No adapter may drop those dependencies
or infer permission to publish from a queued status.
