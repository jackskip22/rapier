package app.rapier.sync;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import app.rapier.sync.IRapierPro;

// Source-only contract compiled independently into each APK. Plain names and bytes only; no URL,
// storage path, provider credential or arbitrary network request crosses this interface, with one exception: IPC 2.6,
// signing.pending, carries a sender's open signing link (id, provider, the https origin the link is read from, a read-only
// status token, the file name and its expiry) so Rapier Sync can say when it is signed. The token reads a link's status only.
// Each request authenticates its Binder caller and protocol before reading any local state.
interface IRapierSync {
    Bundle negotiate(int major, int minor, in String[] requiredCapabilities) = 0;
    Bundle resume(int major, String destinationId, String controlId, long generation) = 5;
    Bundle pause(int major, String controlId, long generation) = 6;
    Bundle authorize(int major, IRapierPro entitlement) = 7;
    // IPC 2.0, plain files (capability plain.files): note names and plain bytes, still no URL, path or credential. A plain
    // destination is an opaque id Rapier Sync's plain-files setup approved; area is notes or attachments; name is one file
    // at its top (SyncProtocol.plainName). plainStatus names the approved plain destinations as id/service.
    Bundle plainStatus(int major) = 8;
    Bundle plainList(int major, String destinationId, String area) = 9;
    Bundle plainGet(int major, String destinationId, String area, String name) = 10;
    Bundle plainPut(int major, String destinationId, String area, String name,
                    in ParcelFileDescriptor bytes, long byteCount, String sha256, boolean ifAbsent, String ifRev) = 11;
    Bundle plainRemove(int major, String destinationId, String area, String name, String ifRev) = 12;
    // IPC 2.3 stages immutable ordered batches; only plainBatchCommit admits execution. plain.outbox is offered only by an enabled build. Queued custody has no remote revision.
    Bundle plainEnqueue(int major, String destinationId, String area, String name,
                    in ParcelFileDescriptor bytes, long byteCount, String sha256, boolean ifAbsent, String ifRev, String operationId, String op, String batchId, int batchIndex, int batchSize, String dependencies) = 13;
    Bundle plainOutbox(int major, String destinationId) = 14;
    Bundle plainOutboxGet(int major, String destinationId, String operationId) = 15;
    Bundle plainOutboxAcknowledge(int major, String destinationId, String operationId, String sha256, String disposition) = 16;
    // Renderer disposal fences old foreground work but preserves the person's durable outbox selection.
    Bundle detach(int major, String controlId, long generation) = 17;
    Bundle plainOutboxRetire(int major, String destinationId, String operationId, String sha256) = 18;
    // At most 512 IDs (32 hex characters each), well below the Binder transaction budget.
    Bundle plainBatchCommit(int major, String destinationId, String batchId, in String[] operationIds) = 19;
    // IPC 2.4, plain.batch.retire: a complete durable never-dispatched proof, or false with no new retirement.
    Bundle plainBatchRetire(int major, String destinationId, String batchId, in String[] operationIds, in String[] sha256s) = 20;
    // IPC 2.5. The page journal owns both the move intent and recovery by the original provider item ID.
    Bundle plainLocate(int major, String destinationId, String area, String id, String operationId) = 21;
    Bundle plainMove(int major, String destinationId, String area, String from, String to, String id, String ifRev, String operationId) = 22;
    // IPC 2.5, plain.github.batch: immutable public place/head authority belongs to the core's complete cohort.
    Bundle plainGitHubBatchCommit(int major, String destinationId, String batchId, in String[] operationIds, String place, String expectedHead) = 23;
    // One bounded descriptor carries the exact public place, observed head and all three complete area listings.
    Bundle plainGitHubCensus(int major, String destinationId) = 24;
    // IPC 2.6, signing.pending. Rapier Sync keeps the entries sealed, checks them every 15 minutes and drops an entry when it is signed or expired.
    Bundle signingPut(int major, String id, String provider, String origin, String statusToken, String filename, long expiresAt) = 25;
    Bundle signingRemove(int major, String id) = 26;
}
