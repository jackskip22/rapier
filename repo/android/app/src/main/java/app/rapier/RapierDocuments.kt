package app.rapier

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.database.ContentObserver
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.system.Os
import android.os.ext.SdkExtensions
import android.provider.DocumentsContract
import android.util.Log
import androidx.core.content.FileProvider
import androidx.webkit.JavaScriptReplyProxy
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.io.InputStream
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONArray
import org.json.JSONObject

private val FILE_GENERATION_REGEX = Regex("sha256:[0-9a-f]{64}:[0-9]{1,8}")
private const val HEX_DIGITS = "0123456789abcdef"

private fun JSONArray.nonBlankValues(key: String): Set<String> = buildSet {
    for (index in 0 until length()) {
        optJSONObject(index)?.optString(key)?.trim()?.takeIf { it.isNotBlank() }?.let(::add)
    }
}

private fun isFileGeneration(value: String): Boolean = FILE_GENERATION_REGEX.matches(value)

private fun fileGeneration(length: Long, digest: String): String = "sha256:$digest:$length"

private fun fileGeneration(length: Long, digest: ByteArray): String =
    fileGeneration(length, digest.toHex())

internal fun bounded(value: String, maxChars: Int, label: String): String =
    if (value.length > maxChars) throw IllegalArgumentException("$label is too long") else value

internal fun ByteArray.toHex(): String = buildString(size * 2) {
    for (byte in this@toHex) {
        val value = byte.toInt() and 0xff
        append(HEX_DIGITS[value ushr 4])
        append(HEX_DIGITS[value and 0x0f])
    }
}

internal fun intakeDisplayName(displayName: String?, lastPathSegment: String?, maxChars: Int = 512): String {
    val named = displayName?.trim().orEmpty()
    if (named.isNotEmpty()) return named.take(maxChars)
    val segment = lastPathSegment?.trim().orEmpty()
    val piece = segment.substringAfterLast('/').substringAfterLast(':').trim()
    return (if (piece.isNotEmpty()) piece else "shared").take(maxChars)
}

internal fun intakeRecordExpired(createdAt: Long, now: Long, ttlMs: Long): Boolean =
    createdAt <= 0L || now - createdAt > ttlMs

internal class RapierDocuments(private val activity: MainActivity) {
    private data class PendingSave(
        val purpose: String,
        val stagedFile: File,
        val length: Long,
        val digest: String,
        val name: String,
        val mime: String,
        val requestId: String,
        val documentAuthority: String,
        val documentGeneration: Long,
        val documentRevision: Long,
        val expectedFileGeneration: String? = null,
        val verifyExpectedGeneration: Boolean = false,
        val targetUri: Uri? = null,
        val destinationSelected: Boolean = false,
        val acquiredGrantModes: Int = 0,
        val rollback: RollbackSnapshot? = null,
        val writeStarted: Boolean = false,
        val writeCompleted: Boolean = false,
        val seedOriginalFolder: Boolean = false,
        val exclusiveNewDestination: Boolean = false,
    ) {
        var transferIncomplete = false
        var terminal: String? = null
    }

    private enum class SavePhase { TRANSFERRING, AWAITING_PICKER, PREPARING, WRITING, CANCELLED, SETTLED }

    private class ActiveSave(@Volatile var payload: PendingSave, @Volatile var phase: SavePhase) {
        var originalFolder = false
        var originalFolderChanged = false
        var terminalRecorded = false
        var terminalRetryQueued = false
        var journalTargetUri: String? = null
    }

    private class UnresolvedSaveTerminalException(val authenticated: Boolean = false) : Exception()

    private data class RollbackSnapshot(
        val file: File,
        val length: Long,
        val digest: String,
    )

    private data class TargetFingerprint(
        val length: Long,
        val digest: String,
    )

    internal data class DurableUriAccess(
        val readable: Boolean,
        val writable: Boolean,
        val acquiredModes: Int,
    )

    private data class NativeIntake(
        val id: Long,
        val name: String,
        val path: String?,
        val uri: Uri? = null,
        val text: String? = null,
        val contentType: String? = null,
        val stagedFile: File? = null,
        val deliveredFileGeneration: String? = null,
        val documentAuthority: String? = null,
        val writable: Boolean = false,
        val transient: Boolean = false,
        val grantBaselineModes: Int = 0,
        val releaseGrantModesOnAbandon: Int = 0,
        val purpose: String = "external",
        val pasteToken: String? = null,
    )

    private data class NativeIntakeAck(
        val id: Long,
        val sequence: Int,
        val generation: Long,
        val frameGeneration: String,
        val latch: CountDownLatch,
    ) {
        @Volatile var refused: String? = null
    }

    private data class SaveEventReceipt(
        val requestId: String,
        val payloadDigest: String,
    ) {
        val key = "$requestId:$payloadDigest"
    }

    private enum class RecoveryRetryOutcome { RETAINED, RESTORED, COMMITTED, UNTOUCHED }

    private data class TransferSession(
        val purpose: String,
        val requestId: String,
        val documentAuthority: String,
        val documentGeneration: Long,
        val documentRevision: Long,
        val expectedFileGeneration: String?,
        val name: String,
        val mime: String,
        val expectedLength: Long,
        val expectedDigest: String,
        val file: File,
        val output: BufferedOutputStream,
        val sink: DocumentTransferSink,
        val seedOriginalFolder: Boolean = false,
        val exclusiveNewDestination: Boolean = false,
    )

    private val transfer = AtomicReference<TransferSession?>(null)
    @Volatile private var activeOriginalFolderUri: Uri? = null

    internal fun setActiveOriginalFolderUri(uri: Uri?) {
        activeOriginalFolderUri = uri
    }
    internal val binaryTransport = NativeTransport.BINARY_LANE
    private val recoveryRetryQueued = AtomicBoolean(false)
    private val recoveryNoticeShown = AtomicBoolean(false)
    private val ioExecutor = processIo
    private val nativeRecovery = lazy { NativeRecovery(File(activity.filesDir, "binary-recovery")) }
    @Volatile private var recoveryRenderer: String? = null

    internal fun recoveryRendererChanged(generation: String) {
        recoveryRenderer = generation
        ioExecutor.execute {
            if (recoveryRenderer == generation && nativeRecovery.isInitialized()) {
                runCatching { nativeRecovery.value.rendererChanged(generation) }
                    .onFailure { Log.w("RapierDocuments", "recovery renderer cleanup failed (${it.javaClass.simpleName})") }
            }
        }
    }
    internal fun releaseRecoveryRenderer(generation: String) {
        if (recoveryRenderer != generation) return
        recoveryRenderer = null
        ioExecutor.execute {
            if (recoveryRenderer == null && nativeRecovery.isInitialized()) {
                runCatching { nativeRecovery.value.rendererChanged(null) }
                    .onFailure { Log.w("RapierDocuments", "recovery renderer cleanup failed (${it.javaClass.simpleName})") }
            }
        }
    }
    internal fun recoveryRequest(operation: String, args: JSONObject, generation: String): JSONObject {
        check(!destroyed && recoveryRenderer == generation) { "The recovery page closed" }
        return nativeRecovery.value.let { it.rendererChanged(generation); it.request(operation, args) }
    }
    internal fun recoveryFrame(frame: NativeFrame, reply: (Any) -> Unit) {
        ioExecutor.execute { reply(nativeRecovery.value.answer(frame, binaryTransport, if (destroyed) "closed" else recoveryRenderer.orEmpty())) }
    }

    private val intakeIds = AtomicLong(0L)
    private val intakeExecutor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "RapierNativeIntake").apply { isDaemon = true }
    }
    private val intakeAckLock = Any()
    @Volatile private var pendingIntake: NativeIntake? = null
    private val intakeQueueLock = Any()
    private val queuedIntakes = sortedMapOf<Long, NativeIntake>()
    private val preparingIntakes = sortedSetOf<Long>()
    private val clipboardIntakes = mutableSetOf<Long>()
    private val intakePreparing: Boolean get() = synchronized(intakeQueueLock) { preparingIntakes.isNotEmpty() }
    @Volatile private var pendingIntakeError: String? = null
    @Volatile private var activeIntakeId = 0L
    @Volatile private var activeIntakeGeneration = -1L
    @Volatile private var activeIntakeAck: NativeIntakeAck? = null
    @Volatile private var intakeReplyProxy: JavaScriptReplyProxy? = null
    @Volatile private var intakePageSession = ""
    private val intakeDeliveryGeneration = AtomicLong(0L)
    private var deliveredIntakeIdForSession = 0L
    @Volatile private var nativeIntakeMessagingSupported = false
    @Volatile private var parkedIntake: NativeIntake? = null
    @Volatile private var ownWriteUntil = 0L
    private val watchHandler = Handler(Looper.getMainLooper())
    private var boundObserver: ContentObserver? = null
    private var observedUri: Uri? = null
    private val watchRunnable = Runnable {
        if (!destroyed) activity.postHostEvent("file.check")
    }

    private val prefs by lazy {
        activity.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
    }
    private val restoredPending = AtomicBoolean(false)
    private val saveRestorationPending = AtomicBoolean(true)
    @Volatile private var destroyed = false

    init {
        ioExecutor.execute {
            try {
                synchronized(saveEventLock) {
                    restoreSaveOwner()
                    if (prefs.contains(PENDING_SAVE_PICKER) && !prefs.contains(RapierState.PENDING_SAVE)) {
                        prefs.edit().remove(PENDING_SAVE_PICKER).commit()
                    }
                }
            }
            finally { saveRestorationPending.set(false) }
        }
        val records = runCatching { pendingIntakeRecords() }.getOrNull()
        intakeIds.set(records?.maxOfOrNull { it.optLong("id") }?.coerceAtLeast(0L) ?: 0L)
        records?.forEach { preparingIntakes.add(it.optLong("id")) }
        intakeExecutor.execute {
            records?.sortedBy { it.optLong("id") }?.forEach { record ->
                val candidate = restorePendingIntake(record)
                if (candidate == null && isUnrestorablePendingIntake(record)) {
                    dropExpiredIntakeRecord(record)
                }
                val restored = if (candidate?.purpose == "clipboard") {
                    releaseAbandonedIntake(candidate); null
                } else candidate
                val kept = synchronized(intakeQueueLock) {
                    preparingIntakes.remove(record.optLong("id")).also { if (it && restored != null) queuedIntakes[restored.id] = restored }
                }
                if (!kept && restored != null) releaseAbandonedIntake(restored)
            }
            if (records != null) synchronized(intakeQueueLock) { runCatching { pendingIntakeRecords() }.getOrNull() }?.let { live ->
                pruneIntakeStaging(live.mapNotNull { it.optString("file").takeIf(String::isNotBlank) }.toSet())
            }
            activity.runOnUiThread { advanceIntakeQueue() }
        }
    }

    private fun isUnrestorablePendingIntake(record: JSONObject): Boolean {
        if (intakeRecordExpired(record.optLong("createdAt"), System.currentTimeMillis(), STAGING_TTL_MS)) return true
        if (record.optString("kind") == "uri") {
            val uri = record.optString("uri").takeIf { it.isNotBlank() }?.let { runCatching { Uri.parse(it) }.getOrNull() }
            if (uri != null && uri.scheme == "content" && persistedUriModes(uri) and Intent.FLAG_GRANT_READ_URI_PERMISSION == 0) {
                return true
            }
        }
        return false
    }

    private fun dropExpiredIntakeRecord(record: JSONObject) {
        if (!clearPersistedPendingIntake(record.optLong("id"))) return
        val uri = record.optString("uri").takeIf { it.isNotBlank() }?.let { runCatching { Uri.parse(it) }.getOrNull() }
        if (uri != null && uri.scheme == "content" && documentAuthorityForUri(uri) == null &&
            synchronized(intakeQueueLock) { runCatching { pendingIntakeRecords() }.getOrNull() }
                ?.none { it.optString("uri") == uri.toString() } == true
        ) releasePersistedUriGrant(uri, record.optInt("releaseModes"))
        intakeTrace("an expired pending document was dropped")
    }

    private fun restoreSaveOwner() {
        if (activeSave != null) {
            if (activeSave?.phase in setOf(SavePhase.AWAITING_PICKER, SavePhase.SETTLED)) restoredPending.set(true)
            return
        }
        restorePendingSave()?.let { payload ->
            activeSave = ActiveSave(payload, when {
                payload.terminal != null -> SavePhase.SETTLED
                payload.transferIncomplete -> SavePhase.TRANSFERRING
                payload.writeStarted -> SavePhase.WRITING
                payload.targetUri == null -> SavePhase.AWAITING_PICKER
                else -> SavePhase.PREPARING
            }).also { owner ->
                owner.journalTargetUri = runCatching {
                    JSONObject(prefs.safeString(RapierState.PENDING_SAVE) ?: "").optString("targetUri").takeIf { it.isNotBlank() }
                }.getOrNull()
                if (payload.terminal != null) {
                    owner.terminalRecorded = true
                    val message = JSONObject(payload.terminal).getString("message")
                    val receipt = requireNotNull(parseSaveEventReceipt(message, payload.requestId))
                    pendingSaveEvents[receipt.key] = message
                }
            }
            restoredPending.set(true)
        }
    }

    private data class RecentUpdate(
        val records: JSONArray,
        val evictedAuthorities: Set<String>,
        val evictedPaths: Set<String>,
    )

    private fun readRecentFiles(): JSONArray = synchronized(saveEventLock) {
        val records = runCatching {
            JSONArray(prefs.safeString(RapierState.RECENTS) ?: "[]")
        }.getOrNull()
        if (records != null) return@synchronized records
        Log.w("RapierDocuments", "discarding invalid recent-file metadata")
        prefs.edit().remove(RapierState.RECENTS).commit()
        JSONArray()
    }

    fun recentFiles(): JSONArray = readRecentFiles()

    private fun updatedRecents(name: String, path: String, documentAuthority: String): RecentUpdate {
        val current = readRecentFiles()
        val kept = JSONArray()
        val authority = documentAuthority.trim()
        kept.put(JSONObject().apply {
            put("name", name)
            put("path", path)
            if (authority.isNotBlank()) put("documentAuthority", authority)
            put("ts", System.currentTimeMillis())
        })
        var index = 0
        while (index < current.length() && kept.length() < RapierState.RECENTS_CAP) {
            current.optJSONObject(index)?.let { entry ->
                val sameAuthority = authority.isNotBlank() &&
                    entry.optString("documentAuthority") == authority
                if (!sameAuthority && entry.optString("path") != path) kept.put(entry)
            }
            index += 1
        }
        return RecentUpdate(
            records = kept,
            evictedAuthorities = current.nonBlankValues("documentAuthority") -
                kept.nonBlankValues("documentAuthority"),
            evictedPaths = current.nonBlankValues("path") - kept.nonBlankValues("path"),
        )
    }

    fun noteRecent(name: String, path: String, documentAuthority: String) {
        if (name.isBlank()) return
        synchronized(saveEventLock) {
            try {
                val update = updatedRecents(name, path.ifBlank { name }, documentAuthority)
                if (prefs.edit().putString(RapierState.RECENTS, update.records.toString()).commit()) {
                    update.evictedAuthorities.forEach(::releaseDocumentAuthority)
                    update.evictedPaths.forEach(::releaseUnboundRecent)
                }
            } catch (error: Throwable) {
                Log.w("RapierDocuments", "noteRecent failed (${error.javaClass.simpleName})")
            }
        }
    }


    private fun transferDirectory(): File {
        val dir = File(activity.noBackupFilesDir, "transfers")
        if (!dir.isDirectory && !dir.mkdirs()) {
            throw IllegalStateException("could not create transaction directory")
        }
        return dir
    }

    private fun cleanupOrphanedTransactions(dir: File) {
        val (protected, readable) = transferGuard()
        if (!readable) return
        RapierStorageAccount.reclaimExpiredFiles(dir, protected, System.currentTimeMillis(), STAGING_TTL_MS)
    }

    internal fun storageBusy(): Boolean =
        destroyed || saveRestorationPending.get() || transfer.get() != null || synchronized(saveEventLock) { activeSave != null } || hasPendingDocumentIntake() || recoveryRetryQueued.get()

    internal fun transferGuard(): Pair<Set<String>, Boolean> {
        return runCatching {
            val active = prefs.getString(RapierState.PENDING_SAVE, null)?.let { custodyRecord(org.json.JSONObject(it)) }
            val records = retainedRecords() ?: error("unreadable save-recovery metadata")
            transactionPaths(active, records) to true
        }.getOrElse { emptySet<String>() to false }
    }

    private fun custodyRecord(value: Any?): org.json.JSONObject {
        val record = value as? org.json.JSONObject ?: error("save record is not an object")
        require(record.opt("stagedPath").let { it is String && it.isNotBlank() }) { "save record names no staged file" }
        require(record.opt("rollbackPath").let { it == null || it is String }) { "save record's rollback name is not text" }
        return record
    }

    private fun retainedRecords(): org.json.JSONArray? = runCatching {
        val records = prefs.getString(RapierState.PENDING_SAVE_RECOVERY, null)?.let { org.json.JSONArray(it) } ?: org.json.JSONArray()
        for (index in 0 until records.length()) custodyRecord(records.opt(index))
        records
    }.getOrNull()

    internal fun reclaimExpiredStaging(): RapierStorageAccount.Removed {
        if (storageBusy()) return RapierStorageAccount.Removed(skipped = "documents")
        val guard = transferGuard()
        if (!guard.second) return RapierStorageAccount.Removed(skipped = "documents")
        val transfers = File(activity.noBackupFilesDir, "transfers")
        val shares = File(activity.cacheDir, "shared")
        val now = System.currentTimeMillis()
        return RapierStorageAccount.reclaimExpiredFiles(transfers, guard.first, now, STAGING_TTL_MS) +
            RapierStorageAccount.reclaimOldChildren(shares, now, STAGING_TTL_MS)
    }

    private fun persistPendingSave(payload: PendingSave): Boolean = synchronized(saveEventLock) {
        val owner = activeSave
        if (owner == null || owner.payload.requestId != payload.requestId ||
            owner.phase == SavePhase.CANCELLED || owner.phase == SavePhase.SETTLED) throw SaveCancelledException()
        if (!prefs.edit().putString(RapierState.PENDING_SAVE, pendingSaveRecord(payload).toString()).commit()) return@synchronized false
        owner.payload = payload
        owner.journalTargetUri = payload.targetUri?.toString()
        true
    }

    private fun pendingSaveRecord(payload: PendingSave): JSONObject {
        val record = org.json.JSONObject()
            .put("version", 1)
            .put("purpose", payload.purpose)
            .put("stagedPath", payload.stagedFile.name)
            .put("length", payload.length)
            .put("digest", payload.digest)
            .put("name", payload.name)
            .put("mime", payload.mime)
            .put("requestId", payload.requestId)
            .put("documentAuthority", payload.documentAuthority)
            .put("documentGeneration", payload.documentGeneration)
            .put("documentRevision", payload.documentRevision)
            .put("createdAt", System.currentTimeMillis())
        if (payload.transferIncomplete) record.put("transferIncomplete", true)
        payload.expectedFileGeneration?.let { record.put("expectedFileGeneration", it) }
        if (payload.verifyExpectedGeneration) record.put("verifyExpectedGeneration", true)
        payload.targetUri?.let { record.put("targetUri", it.toString()) }
        if (payload.destinationSelected) record.put("destinationSelected", true)
        if (payload.seedOriginalFolder) record.put("seedOriginalFolder", true)
        if (payload.exclusiveNewDestination) record.put("exclusiveNewDestination", true)
        if (payload.acquiredGrantModes != 0) record.put("acquiredGrantModes", payload.acquiredGrantModes)
        if (payload.writeStarted) record.put("writeStarted", true)
        if (payload.writeCompleted) record.put("writeCompleted", true)
        payload.rollback?.let { rollback ->
            record
                .put("rollbackPath", rollback.file.name)
                .put("rollbackLength", rollback.length)
                .put("rollbackDigest", rollback.digest)
        }
        return record
    }

    private fun reachedNoDestination(raw: String): Boolean = runCatching {
        val record = JSONObject(raw)
        record.optBoolean("transferIncomplete") && record.optString("targetUri").isBlank() && !record.optBoolean("destinationSelected") &&
            record.optInt("acquiredGrantModes") == 0 && !record.optBoolean("writeStarted") && !record.optBoolean("writeCompleted") &&
            !record.has("rollbackPath")
    }.getOrDefault(false)

    private fun dropIncompleteJournal(raw: String) {
        val staged = runCatching { JSONObject(raw).optString("stagedPath") }.getOrNull()
        val held = retainedRecords()?.let { transactionPaths(null, it) }
        if (held != null && staged != null && TRANSFER_FILE_REGEX.matches(staged) && staged !in held) runCatching {
            val dir = transferDirectory().canonicalFile
            File(dir, staged).canonicalFile.takeIf { it.parentFile == dir }?.delete()
        }
        clearPersistedPendingSave()
        Log.w("RapierDocuments", "an interrupted transfer that reached no destination was dropped")
    }

    private fun clearPersistedPendingSave(requestId: String? = null): Unit = synchronized(saveEventLock) {
        if (requestId != null) {
            val current = prefs.safeString(RapierState.PENDING_SAVE)
            val currentId = runCatching { org.json.JSONObject(current ?: "").optString("requestId") }
                .getOrNull()
            if (currentId != requestId) return@synchronized
        }
        if (!prefs.edit().remove(RapierState.PENDING_SAVE).commit()) {
            Log.w("RapierDocuments", "could not clear pending save metadata")
        }
    }

    private fun recoveryRecords(): org.json.JSONArray = retainedRecords() ?: org.json.JSONArray().also {
        Log.e("RapierDocuments", "unreadable save-recovery metadata retained")
    }

    fun hasSaveRecovery(): Boolean = recoveryRecords().length() > 0

    private fun quarantinePendingSave(
        raw: String,
        requestId: String? = null,
        recoveryAction: String? = null,
        failedTarget: TargetFingerprint? = null,
    ): Boolean {
        if (requestId != null) {
            val current = prefs.safeString(RapierState.PENDING_SAVE) ?: return true
            val currentId = runCatching { org.json.JSONObject(current).optString("requestId") }.getOrNull()
            if (currentId != requestId) return true
        }
        val record = runCatching { org.json.JSONObject(raw) }.getOrNull() ?: return false
        val recordId = record.optString("requestId")
        val existing = retainedRecords() ?: return false
        val recovery = org.json.JSONArray()
        var index = 0
        while (index < existing.length()) {
            val candidate = existing.optJSONObject(index)
            if (candidate != null && (recordId.isBlank() || candidate.optString("requestId") != recordId)) {
                recovery.put(candidate)
            }
            index += 1
        }
        record.put("quarantinedAt", System.currentTimeMillis())
        recoveryAction?.let { record.put("recoveryAction", it) }
        failedTarget?.let {
            record
                .put("recoveryTargetLength", it.length)
                .put("recoveryTargetDigest", it.digest)
        }
        recovery.put(record)
        val committed = prefs.edit()
            .putString(RapierState.PENDING_SAVE_RECOVERY, recovery.toString())
            .remove(RapierState.PENDING_SAVE)
            .commit()
        if (committed) {
            if (recoveryAction != RECOVERY_ACTION_RESTORE_ROLLBACK &&
                record.optInt("acquiredGrantModes") != 0
            ) {
                record.optString("targetUri").takeIf { it.isNotBlank() }
                    ?.let { runCatching { Uri.parse(it) }.getOrNull() }
                    ?.takeIf { it.scheme == "content" }
                    ?.let { rollbackGrant(it, record.optInt("acquiredGrantModes")) }
            }
            notifySaveRecoveryPendingOnce()
        }
        return committed
    }

    private fun quarantinePendingSave(
        requestId: String,
        recoveryAction: String? = null,
        failedTarget: TargetFingerprint? = null,
    ): Boolean {
        val raw = prefs.safeString(RapierState.PENDING_SAVE) ?: return true
        return quarantinePendingSave(raw, requestId, recoveryAction, failedTarget)
    }

    fun retryRetainedSaveRecoveries() {
        if (destroyed || !recoveryRetryQueued.compareAndSet(false, true)) return
        try {
            ioExecutor.execute {
                try {
                    retryRetainedSaveRecoveriesOnIo()
                } finally {
                    recoveryRetryQueued.set(false)
                }
            }
        } catch (_: Throwable) {
            recoveryRetryQueued.set(false)
        }
    }

    private fun retryRetainedSaveRecoveriesOnIo() {
        val recovery = retainedRecords() ?: return
        if (recovery.length() == 0) return
        val retained = org.json.JSONArray()
        val resolved = ArrayList<org.json.JSONObject>()
        var restoredCount = 0
        var untouched = 0
        var index = 0
        while (index < recovery.length()) {
            val record = recovery.getJSONObject(index)
            when (retryRetainedSaveRecovery(record)) {
                RecoveryRetryOutcome.RETAINED -> retained.put(record)
                RecoveryRetryOutcome.RESTORED -> {
                    restoredCount += 1
                    resolved.add(record)
                }
                RecoveryRetryOutcome.COMMITTED -> resolved.add(record)
                RecoveryRetryOutcome.UNTOUCHED -> {
                    untouched += 1
                    resolved.add(record)
                }
            }
            index += 1
        }
        if (resolved.isNotEmpty()) {
            val edit = prefs.edit()
            if (retained.length() == 0) edit.remove(RapierState.PENDING_SAVE_RECOVERY)
            else edit.putString(RapierState.PENDING_SAVE_RECOVERY, retained.toString())
            if (!edit.commit()) return
            if (retained.length() == 0) recoveryNoticeShown.set(false)
            resolved.forEach { releaseResolvedRecovery(it, retained) }
            if (resolved.size > untouched) activity.notifySaveRecoveryResolved(restoredCount)
        } else if (retained.hasRetainedSaveRecovery()) {
            notifySaveRecoveryPendingOnce()
        }
    }

    private fun notifySaveRecoveryPendingOnce() {
        if (recoveryNoticeShown.compareAndSet(false, true)) {
            activity.notifySaveRecoveryPending()
        }
    }

    private fun org.json.JSONArray.hasRetainedSaveRecovery(): Boolean =
        (0 until length()).any {
            optJSONObject(it)?.optString("recoveryAction") == RECOVERY_ACTION_RESTORE_ROLLBACK
        }

    private fun retryRetainedSaveRecovery(record: org.json.JSONObject): RecoveryRetryOutcome {
        if (!record.optBoolean("writeStarted")) return RecoveryRetryOutcome.UNTOUCHED
        val target = runCatching { Uri.parse(record.getString("targetUri")) }.getOrNull()
            ?.takeIf { it.scheme == "content" } ?: return RecoveryRetryOutcome.RETAINED
        if (!hasDurableUriAccess(target)) return RecoveryRetryOutcome.RETAINED

        val dir = runCatching { transferDirectory().canonicalFile }.getOrNull()
            ?: return RecoveryRetryOutcome.RETAINED
        val rollback = runCatching {
            val name = record.getString("rollbackPath")
            require(ROLLBACK_FILE_REGEX.matches(name))
            val length = record.getLong("rollbackLength")
            require(length in 0..MAX_DOCUMENT_BYTES)
            val digest = record.getString("rollbackDigest").lowercase(Locale.ROOT)
            require(SHA256_REGEX.matches(digest))
            val file = File(dir, name).canonicalFile
            require(file.parentFile == dir && verifyFile(file, length, digest))
            RollbackSnapshot(file, length, digest)
        }.getOrNull() ?: return RecoveryRetryOutcome.RETAINED

        if (targetMatches(target, rollback.length, rollback.digest)) {
            return RecoveryRetryOutcome.RESTORED
        }
        val stagedLength = record.optLong("length", -1L)
        val stagedDigest = record.optString("digest").lowercase(Locale.ROOT)
        if (stagedLength in 0..MAX_DOCUMENT_BYTES && SHA256_REGEX.matches(stagedDigest) &&
            targetMatches(target, stagedLength, stagedDigest)
        ) {
            return RecoveryRetryOutcome.COMMITTED
        }

        if (record.optString("recoveryAction") != RECOVERY_ACTION_RESTORE_ROLLBACK) {
            return RecoveryRetryOutcome.RETAINED
        }
        val quarantinedAt = record.optLong("quarantinedAt", 0L)
        if (System.currentTimeMillis() - quarantinedAt < RECOVERY_RETRY_MIN_AGE_MS) {
            return RecoveryRetryOutcome.RETAINED
        }

        val failedLength = record.optLong("recoveryTargetLength", -1L)
        val failedDigest = record.optString("recoveryTargetDigest").lowercase(Locale.ROOT)
        if (failedLength !in 0..MAX_DOCUMENT_BYTES ||
            !SHA256_REGEX.matches(failedDigest)
        ) return RecoveryRetryOutcome.RETAINED

        val staged = runCatching {
            val name = record.getString("stagedPath")
            require(TRANSFER_FILE_REGEX.matches(name))
            File(dir, name)
        }.getOrNull() ?: return RecoveryRetryOutcome.RETAINED
        if (ownedTargetFingerprint(target, staged, stagedLength, stagedDigest) !=
            TargetFingerprint(failedLength, failedDigest)
        ) return RecoveryRetryOutcome.RETAINED
        return try {
            restoreRollbackAfterFailedWrite(target, rollback, failedLength, failedDigest)
            RecoveryRetryOutcome.RESTORED
        } catch (error: Throwable) {
            Log.w("RapierDocuments", "retained save rollback retry failed (${error.javaClass.simpleName})")
            RecoveryRetryOutcome.RETAINED
        }
    }

    private fun releaseResolvedRecovery(
        record: org.json.JSONObject,
        retained: org.json.JSONArray,
    ) {
        val (guarded, readable) = transferGuard()
        val active = runCatching { prefs.getString(RapierState.PENDING_SAVE, null)?.let { org.json.JSONObject(it) } }.getOrNull()
        val protectedPaths = guarded + transactionPaths(null, retained)
        val dir = runCatching { transferDirectory().canonicalFile }.getOrNull()
        if (dir != null && readable) {
            listOf("stagedPath", "rollbackPath").forEach { key ->
                record.optString(key).takeIf { it.isNotBlank() }?.let { name ->
                    val file = runCatching { File(dir, name).canonicalFile }.getOrNull()
                    if (name !in protectedPaths && file?.parentFile == dir) file.delete()
                }
            }
        }
        if (record.optInt("acquiredGrantModes") != 0) {
            val targetValue = record.optString("targetUri")
            val retainedReference = !readable || active?.optString("targetUri") == targetValue ||
                (0 until retained.length()).any {
                    retained.optJSONObject(it)?.optString("targetUri") == targetValue
                }
            targetValue.takeIf { it.isNotBlank() && !retainedReference }
                ?.let { runCatching { Uri.parse(it) }.getOrNull() }
                ?.takeIf {
                    it.scheme == "content" && documentAuthorityForUri(it) == null
                }
                ?.let { rollbackGrant(it, record.optInt("acquiredGrantModes")) }
        }
    }

    private fun restorePendingSave(reconcileConfirmedReceipt: Boolean = false): PendingSave? {
        val raw = prefs.safeString(RapierState.PENDING_SAVE) ?: return null
        val pendingId = runCatching { JSONObject(raw).optString("requestId") }.getOrNull()
        val pendingDigest = runCatching { JSONObject(raw).optString("digest") }.getOrNull()
        val incompleteJournal = runCatching { JSONObject(raw).has("transferIncomplete") }.getOrDefault(false)
        restorePendingSaveEventsLocked()
        if (!pendingSaveEventStoreReadable) return null
        val terminalMessage = pendingSaveEvents["$pendingId:$pendingDigest"]
        val terminal = terminalMessage?.let { JSONObject(it).getJSONObject("detail") }
        if (reconcileConfirmedReceipt && terminal?.optString("status") != "confirmed") return null
        if (terminal?.optString("status") == "cancelled") {
            clearPersistedPendingSave(pendingId)
            return null
        }
        var terminalFound = false
        val restored = runCatching {
            var record = org.json.JSONObject(raw)
            val dir = transferDirectory().canonicalFile
            val stagedPath = record.getString("stagedPath")
            require(TRANSFER_FILE_REGEX.matches(stagedPath))
            val stagedFile = File(dir, stagedPath).canonicalFile
            require(stagedFile.parentFile == dir)
            var terminalRecord = try { readSaveTerminal(stagedFile, record) }
            catch (error: UnresolvedSaveTerminalException) {
                if (!reconcileConfirmedReceipt || error.authenticated) throw error
                null
            }
            if (reconcileConfirmedReceipt && terminalRecord == null) {
                terminalRecord = confirmedSaveReceiptTerminal(record, requireNotNull(terminalMessage))
            }
            if (terminalRecord == null && terminal != null) throw UnresolvedSaveTerminalException()
            terminalFound = terminalRecord != null
            if (terminalRecord != null && terminalMessage != null) {
                require(JSONObject(terminalRecord).getString("message") == terminalMessage)
            }
            if (terminalRecord != null) record = JSONObject(terminalRecord).getJSONObject("pending")
            require(record.optInt("version") == 1)
            val purpose = record.getString("purpose")
            require(purpose in SAVE_PURPOSES)
            val length = record.getLong("length")
            require(length in 0..MAX_DOCUMENT_BYTES)
            val digest = record.getString("digest").lowercase(Locale.ROOT)
            require(SHA256_REGEX.matches(digest))
            val name = record.getString("name")
            val mime = record.getString("mime")
            val requestId = record.getString("requestId")
            val authority = record.getString("documentAuthority")
            val expectedFileGeneration = record.optString("expectedFileGeneration")
                .takeIf { it.isNotBlank() }
            require(name.length <= MAX_DOCUMENT_NAME_CHARS)
            require(mime.length <= HOST_MIME_MAX_CHARS)
            require(requestId.isNotBlank() && requestId.length <= MAX_REQUEST_ID_CHARS)
            require(authority.length <= HOST_AUTHORITY_MAX_CHARS)
            require(expectedFileGeneration == null || isFileGeneration(expectedFileGeneration))
            val writeCompleted = record.optBoolean("writeCompleted")
            val targetUri = record.optString("targetUri")
                .takeIf { it.isNotBlank() }
                ?.let(Uri::parse)
            val destinationSelected = record.optBoolean("destinationSelected")
            val acquiredGrantModes = record.optInt("acquiredGrantModes")
            val transferIncomplete = if (record.has("transferIncomplete")) {
                require(record.get("transferIncomplete") == true)
                true
            } else false
            require(!transferIncomplete || targetUri == null && !destinationSelected && acquiredGrantModes == 0 &&
                !record.optBoolean("writeStarted") && !writeCompleted && !record.has("rollbackPath"))
            require(acquiredGrantModes and URI_PERMISSION_MODES.inv() == 0)
            require(terminalRecord != null || targetUri == null || targetUri.scheme == "content")
            require(terminalRecord != null || !destinationSelected || targetUri != null)
            if (targetUri != null && !writeCompleted && terminalRecord == null) {
                require(hasDurableUriAccess(targetUri))
            }
            val createdAt = record.getLong("createdAt")
            val now = System.currentTimeMillis()
            require(terminalRecord != null || transferIncomplete || createdAt <= now + PERSISTED_TIMESTAMP_SKEW_MS)
            require(terminalRecord != null || transferIncomplete || targetUri != null || now - createdAt <= STAGING_TTL_MS)
            require(terminalRecord != null || stagedFile.isFile &&
                (if (transferIncomplete) stagedFile.length() in 0..length else stagedFile.length() == length))
            val rollback = record.optString("rollbackPath")
                .takeIf { it.isNotBlank() }
                ?.let { rollbackPath ->
                    require(ROLLBACK_FILE_REGEX.matches(rollbackPath))
                    val rollbackLength = record.getLong("rollbackLength")
                    require(rollbackLength in 0..MAX_DOCUMENT_BYTES)
                    val rollbackDigest = record.getString("rollbackDigest").lowercase(Locale.ROOT)
                    require(SHA256_REGEX.matches(rollbackDigest))
                    val rollbackFile = File(dir, rollbackPath).canonicalFile
                    require(rollbackFile.parentFile == dir)
                    require(terminalRecord != null || rollbackFile.isFile && rollbackFile.length() == rollbackLength)
                    RollbackSnapshot(rollbackFile, rollbackLength, rollbackDigest)
                }
            val writeStarted = record.optBoolean("writeStarted")
            require(!writeStarted || (targetUri != null && rollback != null))
            require(!writeCompleted || (purpose == "export" && writeStarted))
            require(terminalRecord == null || (!writeStarted && acquiredGrantModes == 0) || targetUri?.scheme == "content")
            PendingSave(
                purpose = purpose,
                stagedFile = stagedFile,
                length = length,
                digest = digest,
                name = name,
                mime = mime,
                requestId = requestId,
                documentAuthority = authority,
                documentGeneration = record.optLong("documentGeneration").coerceAtLeast(0L),
                documentRevision = record.optLong("documentRevision").coerceAtLeast(0L),
                expectedFileGeneration = expectedFileGeneration,
                verifyExpectedGeneration = record.optBoolean("verifyExpectedGeneration"),
                targetUri = targetUri,
                destinationSelected = destinationSelected,
                acquiredGrantModes = acquiredGrantModes,
                rollback = rollback,
                writeStarted = writeStarted,
                writeCompleted = writeCompleted,
                seedOriginalFolder = record.optBoolean("seedOriginalFolder"),
                exclusiveNewDestination = record.optBoolean("exclusiveNewDestination"),
            ).also { it.terminal = terminalRecord; it.transferIncomplete = transferIncomplete }
        }
        if (incompleteJournal && terminal == null && !terminalFound && restored.isFailure &&
            restored.exceptionOrNull() !is UnresolvedSaveTerminalException && reachedNoDestination(raw)) {
            dropIncompleteJournal(raw)
            return null
        }
        if (restored.exceptionOrNull() is UnresolvedSaveTerminalException ||
            ((terminalFound || terminal != null || incompleteJournal) && restored.isFailure)
        ) {
            Log.e("RapierDocuments", "unreadable terminal save custody retained")
            return null
        }
        val payload = restored.getOrNull()
        if (payload == null) {
            val record = runCatching { org.json.JSONObject(raw) }.getOrNull()
            val target = record?.optString("targetUri")?.takeIf { it.isNotBlank() }
                ?.let { runCatching { Uri.parse(it) }.getOrNull() }
            if (target?.scheme == "content" && record.optBoolean("writeStarted")) {
                if (quarantinePendingSave(raw)) {
                    Log.e("RapierDocuments", "invalid in-flight save moved to recovery storage")
                } else {
                    Log.e("RapierDocuments", "invalid in-flight save retained as active")
                }
                return null
            }
            if (target?.scheme == "content" && record.optInt("acquiredGrantModes") != 0) {
                rollbackGrant(target, record.optInt("acquiredGrantModes"))
            }
            retainedRecords()?.let { transactionPaths(null, it) }?.let { held -> runCatching {
                val dir = transferDirectory().canonicalFile
                listOf("stagedPath", "rollbackPath").forEach { key ->
                    record?.optString(key)?.takeIf { it.isNotBlank() && it !in held }?.let { name ->
                        val file = runCatching { File(dir, name).canonicalFile }.getOrNull()
                        if (file?.parentFile == dir) file.delete()
                    }
                }
            } }
            clearPersistedPendingSave()
        }
        return payload
    }

    private fun transactionPaths(
        active: org.json.JSONObject?,
        records: org.json.JSONArray,
    ): Set<String> = buildSet {
        fun addPaths(record: org.json.JSONObject?) {
            record?.optString("stagedPath")?.takeIf { it.isNotBlank() }?.let(::add)
            record?.optString("rollbackPath")?.takeIf { it.isNotBlank() }?.let(::add)
        }
        addPaths(active)
        for (index in 0 until records.length()) addPaths(records.optJSONObject(index))
    }

    fun resumeRestoredPendingSave(resumeWrite: Boolean, relaunchPicker: Boolean) {
        ioExecutor.execute resume@{
            val owner = synchronized(saveEventLock) {
                activeSave ?: restorePendingSave(reconcileConfirmedReceipt = true)?.let { payload ->
                    val terminal = JSONObject(requireNotNull(payload.terminal))
                        .put("pending", pendingSaveRecord(payload)).put("stageLength", payload.length)
                    val journalTarget = JSONObject(requireNotNull(prefs.safeString(RapierState.PENDING_SAVE)))
                        .optString("targetUri").takeIf { it.isNotBlank() }
                    payload.targetUri?.toString()?.takeIf { it == journalTarget }?.let { target ->
                        terminal.getJSONObject("pending").remove("targetUri")
                        terminal.put("targetUriDigest", MessageDigest.getInstance("SHA-256")
                            .digest(target.toByteArray(Charsets.UTF_8)).toHex())
                    }
                    payload.terminal = terminal.toString()
                    ActiveSave(payload, SavePhase.SETTLED).also {
                        it.journalTargetUri = journalTarget
                        activeSave = it
                        restoredPending.set(true)
                    }
                }
            } ?: return@resume
            val payload = owner.payload
            if (payload.terminal != null) {
                completeTerminalSave(owner)
                return@resume
            }
            if (payload.transferIncomplete) {
                if (restoredPending.compareAndSet(true, false)) failSaveBeforeWrite(owner, "document transfer failed")
                return@resume
            }
            val target = payload.targetUri
            if (target == null) {
                if (!relaunchPicker || !restoredPending.compareAndSet(true, false)) return@resume
                try { dispatchCreateDocument(owner) }
                catch (error: Throwable) {
                    Log.w("RapierDocuments", "restored picker not relaunched (${error.javaClass.simpleName})")
                    if (synchronized(saveEventLock) { activeSave === owner && owner.phase == SavePhase.AWAITING_PICKER }) {
                        restoredPending.set(true)
                    }
                }
                return@resume
            }
            if (!resumeWrite || !restoredPending.compareAndSet(true, false)) return@resume
            if (payload.writeCompleted) {
                synchronized(saveEventLock) {
                    if (activeSave !== owner || owner.phase == SavePhase.CANCELLED) return@resume
                    owner.phase = SavePhase.WRITING
                }
                dispatchSaveResult(
                    payload,
                    "confirmed",
                    verified = true,
                    destinationName = runCatching { destinationNameForUri(target) }.getOrDefault(""),
                )
                return@resume
            }
            val durable = hasDurableUriAccess(target)
            writePendingSave(
                target = target,
                payload = payload,
                documentAuthority = payload.documentAuthority.takeIf {
                    durable && it.isNotBlank() && payload.purpose != "export"
                },
                acquiredGrantModes = payload.acquiredGrantModes,
            )
        }
    }

    fun beginTransfer(args: org.json.JSONObject): org.json.JSONObject {
        if (destroyed) throw IllegalStateException("native host is closing")
        val purpose = args.optString("purpose")
        if (purpose !in TRANSFER_PURPOSES) {
            throw IllegalArgumentException("unsupported transfer purpose")
        }
        if (purpose == "waterVideo") ProGate.requireWater(RapierBilling.granted(activity), "video")
        val requestId = bounded(args.optString("requestId"), MAX_REQUEST_ID_CHARS, "transfer request id")
        if (requestId.isBlank()) throw IllegalArgumentException("transfer request id is required")
        if (purpose in SAVE_PURPOSES) synchronized(saveEventLock) {
            makeRoomForSaveLocked()
            check(pendingSaveEventStoreReadable && pendingSaveEvents.size < MAX_PENDING_SAVE_EVENTS) {
                "previous save results are waiting for the document"
            }
        }
        if (transfer.get() != null) throw IllegalStateException("another transfer is active")
        if (purpose in SAVE_PURPOSES && (synchronized(saveEventLock) { activeSave != null } || prefs.contains(RapierState.PENDING_SAVE))) {
            throw IllegalStateException("save already in progress")
        }
        val expectedLength = args.optLong("payloadLength", -1L)
        if (expectedLength !in 0..(if (purpose == "waterVideo") MAX_WATER_VIDEO_BYTES else MAX_DOCUMENT_BYTES)) {
            throw IllegalArgumentException("document is too large")
        }
        val expectedDigest = args.optString("payloadDigest").lowercase(Locale.ROOT)
        if (!SHA256_REGEX.matches(expectedDigest)) {
            throw IllegalArgumentException("SHA-256 payload digest is required")
        }
        val name = sanitizeFilename(args.optString("name").ifBlank { "document.md" })
        val mime = bounded(
            resolveDocumentMime(name, args.optString("mime")),
            HOST_MIME_MAX_CHARS,
            "MIME type",
        )
        if (purpose == "waterVideo") {
            val length = args.get("payloadLength")
            require(length is Number && length.toDouble() == expectedLength.toDouble() && expectedLength > 0 &&
                mime == "video/mp4" && name.endsWith(".mp4", true)) { "A Water video needs an exact MP4 byte length" }
        }
        val authority = bounded(
            args.optString("documentAuthority").trim(),
            HOST_AUTHORITY_MAX_CHARS,
            "document authority",
        )
        val generation = args.optLong("documentGeneration", 0L).coerceAtLeast(0L)
        val revision = args.optLong("documentRevision", 0L).coerceAtLeast(0L)
        val expectedFileGeneration = args.optString("fileGeneration")
            .trim()
            .takeIf { it.isNotBlank() && it != "null" }
        if (expectedFileGeneration != null && !isFileGeneration(expectedFileGeneration)) {
            throw IllegalArgumentException("invalid file generation")
        }
        val dir = transferDirectory()
        cleanupOrphanedTransactions(dir)
        val file = File.createTempFile("rapier-", ".part", dir)
        val output = BufferedOutputStream(FileOutputStream(file))
        val session = TransferSession(
            purpose = purpose,
            requestId = requestId,
            documentAuthority = authority,
            documentGeneration = generation,
            documentRevision = revision,
            expectedFileGeneration = expectedFileGeneration,
            name = name,
            mime = mime,
            expectedLength = expectedLength,
            expectedDigest = expectedDigest,
            file = file,
            output = output,
            sink = DocumentTransferSink(requestId, NativeDocumentFrames.generation(), expectedLength, output),
            seedOriginalFolder = args.optBoolean("originalFolder"),
            exclusiveNewDestination = args.optBoolean("exclusiveNewDestination"),
        )
        synchronized(saveEventLock) {
            if (requestId in cancelledTransferRequests ||
                purpose in SAVE_PURPOSES && (activeSave != null || prefs.contains(RapierState.PENDING_SAVE)) ||
                !transfer.compareAndSet(null, session)) {
                session.output.close()
                file.delete()
                throw IllegalStateException(if (requestId in cancelledTransferRequests) "transfer was canceled before acceptance" else "another transfer is active")
            }
            if (purpose in SAVE_PURPOSES) {
                val owner = ActiveSave(session.pendingSave().also { it.transferIncomplete = true }, SavePhase.TRANSFERRING)
                activeSave = owner
                try {
                    FileOutputStream(file, true).use { it.fd.sync() }
                    if (!persistPendingSave(owner.payload)) throw IllegalStateException("could not retain transfer admission")
                } catch (error: Throwable) {
                    transfer.compareAndSet(session, null)
                    runCatching { session.output.close() }
                    failSaveBeforeWrite(owner, "document transfer failed")
                    throw error
                }
            }
        }
        return org.json.JSONObject().put("accepted", true).put("chunkBytes", IO_CHUNK_BYTES)
            .put("generation", session.sink.generation)
    }

    private fun TransferSession.pendingSave() = PendingSave(
        purpose = purpose, stagedFile = file, length = expectedLength, digest = expectedDigest,
        name = name, mime = mime, requestId = requestId, documentAuthority = documentAuthority,
        documentGeneration = documentGeneration, documentRevision = documentRevision,
        expectedFileGeneration = expectedFileGeneration,
        seedOriginalFolder = seedOriginalFolder,
        exclusiveNewDestination = exclusiveNewDestination,
    )

    internal fun saveOriginalFolderFile(target: Uri, name: String, source: File, length: Long,
                                        digest: String, expectedGeneration: String) {
        require(target.scheme == "content" && length in 0..MAX_DOCUMENT_BYTES &&
            SHA256_REGEX.matches(digest) && isFileGeneration(expectedGeneration))
        val owner = synchronized(saveEventLock) {
            makeRoomForSaveLocked()
            check(!destroyed && activeSave == null && transfer.get() == null && !prefs.contains(RapierState.PENDING_SAVE))
            check(pendingSaveEventStoreReadable && pendingSaveEvents.size < MAX_PENDING_SAVE_EVENTS)
            val stage = File.createTempFile("rapier-", ".part", transferDirectory())
            try {
                FileOutputStream(stage).use { output -> source.inputStream().use { it.copyTo(output) }; output.fd.sync() }
                check(verifyFile(stage, length, digest))
            } catch (error: Throwable) { stage.delete(); throw error }
            val payload = PendingSave("export", stage, length, digest, name, "text/markdown",
                "folder-" + UUID.randomUUID(), "", 0L, 0L, expectedFileGeneration = expectedGeneration,
                verifyExpectedGeneration = true, targetUri = target)
            ActiveSave(payload, SavePhase.PREPARING).also {
                it.originalFolder = true; activeSave = it
                if (!persistPendingSave(payload)) {
                    failSaveBeforeWrite(it, "could not retain folder save")
                    throw FolderRefused("storage_unavailable")
                }
            }
        }
        writePendingSave(target, owner.payload)
        val terminal = owner.payload.terminal ?: throw FolderRefused("write_unverified")
        val detail = JSONObject(JSONObject(terminal).getString("message")).getJSONObject("detail")
        acknowledgeSaveEvent(owner.payload.requestId, digest)
        if (owner.originalFolderChanged) throw FolderRefused("external_file_changed")
        if (detail.optString("status") != "confirmed" || !detail.optBoolean("verified")) throw FolderRefused("write_unverified")
    }

    fun answerTransferFrame(frame: NativeFrame, reply: (Any) -> Unit) {
        fun answer(meta: JSONObject) = reply(JSONObject().put("v", NativeTransport.VERSION).put("op", frame.op)
            .put("requestId", frame.requestId).put("generation", frame.generation ?: JSONObject.NULL).put("meta", meta).toString())
        execute({
            val session = transfer.get() ?: throw NativeFrameRefused("generation")
            if (session.purpose == "waterVideo") {
                try { ProGate.requireWater(RapierBilling.granted(activity), "video") }
                catch (error: Exception) { cancelTransfer(session.requestId); throw error }
            }
            val sequence = frame.meta.optInt("sequence", -1)
            val received = synchronized(saveEventLock) {
                if (transfer.get() !== session) throw NativeFrameRefused("generation")
                session.sink.append(frame.meta.optString("requestId"), frame.generation, sequence, frame.bytes, frame.from, frame.to)
            }
            JSONObject().put("sequence", sequence).put("received", received)
        }, { answer(JSONObject().put("ok", true).put("result", it)) }, { error ->
            answer(JSONObject().put("ok", false).put("error", (error.message?.takeIf { it.isNotBlank() } ?: "native operation failed").take(240))
                .apply { if (error is NativeFrameRefused) put("refused", error.reason) })
        })
    }

    fun finishTransfer(args: org.json.JSONObject): org.json.JSONObject {
        val session = transfer.get() ?: throw IllegalStateException("no active transfer")
        if (args.optString("requestId") != session.requestId) {
            throw IllegalArgumentException("transfer request does not match")
        }
        val owner = synchronized(saveEventLock) { activeSave?.takeIf { it.payload.requestId == session.requestId } }
        try {
            if (session.purpose == "waterVideo") ProGate.requireWater(RapierBilling.granted(activity), "video")
            synchronized(saveEventLock) {
                if (transfer.get() !== session || owner?.phase == SavePhase.CANCELLED) throw SaveCancelledException()
                session.output.flush()
                session.output.close()
                FileOutputStream(session.file, true).use { it.fd.sync() }
                val actualDigest = session.sink.digestHex()
                if (session.sink.received != session.expectedLength || actualDigest != session.expectedDigest) {
                    throw IllegalStateException("transferred bytes do not match the intended document")
                }
                transfer.compareAndSet(session, null)
            }
            val payload = session.pendingSave()
            if (session.purpose in setOf("share", "waterVideo")) {
                val shared = shareStagedFile(payload)
                session.file.delete()
                if (!shared) throw IllegalStateException("share chooser is unavailable")
                return org.json.JSONObject().put("shared", true)
            }

            if (session.purpose == "saveInPlace" && payload.documentAuthority.isNotBlank()) {
                val uri = documentUriForAuthority(payload.documentAuthority)
                if (uri != null && payload.expectedFileGeneration != null) {
                    if (hasDurableUriAccess(uri)) {
                        val direct = payload.copy(targetUri = uri, verifyExpectedGeneration = true)
                        synchronized(saveEventLock) {
                            requireActiveSave(owner)
                            if (!persistPendingSave(direct)) throw IllegalStateException("could not stage save metadata")
                            owner!!.phase = SavePhase.PREPARING
                        }
                        ioExecutor.execute {
                            writePendingSave(uri, direct, direct.documentAuthority)
                        }
                        return org.json.JSONObject().put("accepted", true).put("picker", false)
                    }
                    forgetDocumentAuthority(payload.documentAuthority)
                }
            }

            synchronized(saveEventLock) {
                requireActiveSave(owner)
                if (!persistPendingSave(payload)) throw IllegalStateException("could not stage save metadata")
                owner!!.phase = SavePhase.AWAITING_PICKER
            }
            dispatchCreateDocument(requireNotNull(owner))
            return org.json.JSONObject().put("accepted", true).put("picker", true)
        } catch (error: Throwable) {
            transfer.compareAndSet(session, null)
            try { session.output.close() } catch (_: Throwable) {}
            if (owner != null) failSaveBeforeWrite(owner, "document transfer failed")
            else session.file.delete()
            throw error
        }
    }

    private fun requireActiveSave(owner: ActiveSave?) {
        if (owner == null || activeSave !== owner || owner.phase == SavePhase.CANCELLED || owner.phase == SavePhase.SETTLED) {
            throw SaveCancelledException()
        }
    }

    private fun releaseSaveOwner(owner: ActiveSave) = synchronized(saveEventLock) {
        if (activeSave === owner) activeSave = null
    }

    private fun failSaveBeforeWrite(owner: ActiveSave, error: String, errorCode: String? = null) {
        synchronized(saveEventLock) {
            if (activeSave !== owner || owner.phase == SavePhase.CANCELLED || owner.phase == SavePhase.SETTLED) return
            dispatchSaveResult(owner.payload, "failed", error, errorCode = errorCode ?: classifySaveErrorMessage(error))
        }
    }

    fun discardRendererTransfer() {
        transfer.get()?.requestId?.let { cancelTransfer(it) }
    }

    fun cancelTransfer(requestId: String): JSONObject = synchronized(saveEventLock) {
        if (activeSave == null) restoreSaveOwner()
        val owner = activeSave?.takeIf { requestId.isBlank() || it.payload.requestId == requestId }
        if (owner != null) {
            if (owner.phase == SavePhase.WRITING || owner.phase == SavePhase.SETTLED) {
                return@synchronized JSONObject().put("cancelled", false).put("accepted", true)
                    .put("status", if (owner.phase == SavePhase.WRITING) "writing" else "settled")
            }
            val previousPhase = owner.phase
            owner.phase = SavePhase.CANCELLED
            val payload = owner.payload
            val durable = publishSaveResult(saveResultDetail(payload, "cancelled", "cancelled"),
                cancelPendingRequestId = payload.requestId)
            if (!durable) {
                owner.phase = previousPhase
                return@synchronized JSONObject().put("cancelled", false).put("accepted", true).put("status", "unresolved")
            }
            transfer.get()?.takeIf { it.requestId == payload.requestId }?.let { staged ->
                if (transfer.compareAndSet(staged, null)) runCatching { staged.output.close() }
            }
            restoredPending.set(false)
            payload.stagedFile.delete()
            payload.rollback?.file?.delete()
            releaseSaveOwner(owner)
            payload.targetUri?.let { target ->
                ioExecutor.execute {
                    if (payload.destinationSelected) deleteCancelledPickerFile(target)
                    rollbackGrant(target, payload.acquiredGrantModes)
                }
            }
            return@synchronized JSONObject().put("cancelled", true).put("accepted", true).put("status", "cancelled")
        }
        val staged = transfer.get()?.takeIf { requestId.isBlank() || it.requestId == requestId }
        if (staged != null && transfer.compareAndSet(staged, null)) {
            runCatching { staged.output.close() }
            staged.file.delete()
            return@synchronized JSONObject().put("cancelled", true).put("accepted", true)
        }
        restorePendingSaveEventsLocked()
        pendingSaveEvents.values.firstOrNull { JSONObject(it).getJSONObject("detail").optString("requestId") == requestId }?.let { message ->
            val status = JSONObject(message).getJSONObject("detail").optString("status")
            return@synchronized JSONObject().put("cancelled", status == "cancelled").put("accepted", true).put("status", status)
        }
        if (requestId.isBlank()) return@synchronized JSONObject().put("cancelled", false).put("accepted", false)
        val persistedRequestId = runCatching { JSONObject(prefs.safeString(RapierState.PENDING_SAVE) ?: "").optString("requestId") }.getOrNull()
        if (persistedRequestId == requestId) {
            return@synchronized JSONObject().put("cancelled", false).put("accepted", true).put("status", "unresolved")
        }
        if (requestId !in cancelledTransferRequests && cancelledTransferRequests.size >= MAX_CANCELLED_TRANSFER_REQUESTS) {
            return@synchronized JSONObject().put("cancelled", false).put("accepted", JSONObject.NULL).put("status", "unresolved")
        }
        cancelledTransferRequests.add(requestId)
        JSONObject().put("cancelled", true).put("accepted", false).put("status", "cancelled")
    }

    private fun dispatchCreateDocument(owner: ActiveSave) {
        val payload = owner.payload
        synchronized(saveEventLock) {
            requireActiveSave(owner)
            val previous = pendingPickerRecord()
            if (prefs.contains(PENDING_SAVE_PICKER) && previous?.optString("requestId") != payload.requestId) {
                failSaveBeforeWrite(owner, "document picker is already active")
                return
            }
            check(prefs.edit().putString(PENDING_SAVE_PICKER, JSONObject().put("requestId", payload.requestId)
                .put("cancelled", false).toString()).commit()) { "could not retain document picker" }
        }
        val readSavedTree = payload.seedOriginalFolder && activeOriginalFolderUri == null
        val savedTree: String? = if (readSavedTree) activity.getSharedPreferences("original-folder", 0).getString("tree", null) else null
        val savedTreeUri: Uri? = savedTree?.let { runCatching { Uri.parse(it) }.getOrNull() }
        val folderUri: Uri? = if (payload.seedOriginalFolder) activeOriginalFolderUri ?: savedTreeUri else null
        val authority: String? = payload.documentAuthority.takeIf { it.isNotBlank() }
        val documentUri: Uri? = authority?.let { documentUriForAuthority(it) }
        val initialUri: Uri? = folderUri ?: documentUri
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = resolveDocumentMime(payload.name, payload.mime)
            putExtra(Intent.EXTRA_TITLE, payload.name)
            initialUri?.let { putExtra("android.provider.extra.INITIAL_URI", it) }
            addFlags(
                URI_PERMISSION_MODES or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
            )
        }
        activity.runOnUiThread {
            try {
                synchronized(saveEventLock) {
                    if (activeSave !== owner || owner.phase != SavePhase.AWAITING_PICKER) {
                        ioExecutor.execute {
                            runCatching { clearPendingPicker(payload.requestId) }
                            failSaveBeforeWrite(owner, "the document picker did not open")
                        }
                        return@runOnUiThread
                    }
                    activity.launchSaveAs(intent)
                }
            } catch (error: Throwable) {
                Log.e("RapierDocuments", "document picker launch failed (${error.javaClass.simpleName})")
                restoredPending.set(false)
                ioExecutor.execute {
                    synchronized(saveEventLock) {
                        runCatching { clearPendingPicker(payload.requestId) }
                        failSaveBeforeWrite(owner, "document picker unavailable")
                    }
                }
            }
        }
    }

    private fun freshShareDir(): File {
        val root = File(activity.cacheDir, "shared").apply { mkdirs() }
        RapierStorageAccount.reclaimOldChildren(root, System.currentTimeMillis(), STAGING_TTL_MS)
        return File(root, UUID.randomUUID().toString()).also { check(it.mkdir()) { "The outgoing copy could not be staged" } }
    }

    fun openAttachment(source: File): Boolean {
        var staged: File? = null
        return try {
            val dir = freshShareDir()
            staged = dir
            val target = File(dir, source.name)
            val expected = NoteFiles.sha(source)
            FileInputStream(source).use { input -> FileOutputStream(target).use { output -> input.copyTo(output, DEFAULT_BUFFER_SIZE); output.fd.sync() } }
            check(expected == NoteFiles.sha(target) && expected == NoteFiles.sha(source)) { "The attachment changed while its copy was being prepared" }
            dir.setLastModified(System.currentTimeMillis())
            val uri = FileProvider.getUriForFile(activity, activity.packageName + ".fileprovider", target)
            val mime = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(source.extension.lowercase(Locale.ROOT)) ?: "application/octet-stream"
            val view = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, mime)
                clipData = ClipData.newUri(activity.contentResolver, source.name, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val launched = launchShareChooser(Intent.createChooser(view, "Open ${source.name}").apply { addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION) })
            if (!launched) dir.deleteRecursively()
            launched
        } catch (error: Throwable) {
            staged?.deleteRecursively()
            Log.w("RapierDocuments", "attachment open failed (${error.javaClass.simpleName})")
            false
        }
    }

    private fun shareStagedFile(payload: PendingSave): Boolean {
        var shareDir: File? = null
        return try {
            if (payload.purpose == "waterVideo") ProGate.requireWater(RapierBilling.granted(activity), "video")
            val dir = freshShareDir()
            shareDir = dir
            val file = File(dir, payload.name)
            try {
                Os.link(payload.stagedFile.path, file.path)
            } catch (_: Throwable) {
                FileInputStream(payload.stagedFile).use { input ->
                    FileOutputStream(file).use { output ->
                        input.copyTo(output, DEFAULT_BUFFER_SIZE)
                        output.fd.sync()
                    }
                }
            }
            dir.setLastModified(System.currentTimeMillis())
            val effectiveMime = shareMime(payload.mime, payload.name)
            val uri = FileProvider.getUriForFile(activity, activity.packageName + ".fileprovider", file)
            val sendIntent = Intent(Intent.ACTION_SEND).apply {
                type = effectiveMime
                clipData = ClipData.newUri(activity.contentResolver, payload.name, uri)
                putExtra(Intent.EXTRA_STREAM, uri)
                putExtra(Intent.EXTRA_TITLE, payload.name)
                putExtra(Intent.EXTRA_SUBJECT, payload.name)
                if (isTextMime(effectiveMime) && file.length() <= MAX_SHARE_TEXT_BYTES) {
                    putExtra(Intent.EXTRA_TEXT, file.readText(Charsets.UTF_8))
                }
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val launched = launchShareChooser(
                Intent.createChooser(sendIntent, "Share ${payload.name}").apply {
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                },
                requireWaterPro = payload.purpose == "waterVideo",
            )
            if (!launched) dir.deleteRecursively()
            launched
        } catch (error: Throwable) {
            shareDir?.deleteRecursively()
            Log.w("RapierDocuments", "share failed (${error.javaClass.simpleName})")
            false
        }
    }

    private fun launchShareChooser(intent: Intent, requireWaterPro: Boolean = false): Boolean {
        fun launch(): Boolean = try {
            if (requireWaterPro) ProGate.requireWater(RapierBilling.granted(activity), "video")
            activity.startActivity(intent)
            true
        } catch (error: Throwable) {
            Log.w("RapierDocuments", "share chooser failed (${error.javaClass.simpleName})")
            false
        }
        if (Looper.myLooper() == Looper.getMainLooper()) return launch()
        val task = FutureTask<Boolean> { launch() }
        activity.runOnUiThread(task)
        return try {
            task.get(HOST_UI_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        } catch (error: Throwable) {
            task.cancel(false)
            if (error is InterruptedException) Thread.currentThread().interrupt()
            Log.w("RapierDocuments", "share chooser dispatch failed (${error.javaClass.simpleName})")
            false
        }
    }

    fun completePendingSave(target: Uri?, grantFlags: Int, consumed: () -> Unit = {}) {
        ioExecutor.execute complete@{
            val picker = synchronized(saveEventLock) { pendingPickerRecord() }
            val requestId = picker?.optString("requestId") ?: run {
                consumed()
                resumeRestoredPendingSave(resumeWrite = true, relaunchPicker = false)
                return@complete
            }
            fun tryClearPicker(): Boolean = runCatching { clearPendingPicker(requestId); true }.getOrElse {
                Log.w("RapierDocuments", "document picker record not cleared (${it.javaClass.simpleName})")
                false
            }
            val owner = synchronized(saveEventLock) { activeSave?.takeIf { it.payload.requestId == requestId } }
            if (owner?.payload?.terminal != null) {
                if (completeTerminalSave(owner)) consumed()
                return@complete
            }
            if (owner == null) {
                if (picker.optBoolean("cancelled") && target != null) deleteCancelledPickerFile(target)
                if (!tryClearPicker()) return@complete
                consumed()
                return@complete
            }
            if (owner.payload.targetUri != null) {
                if (!tryClearPicker()) return@complete
                consumed()
                resumeRestoredPendingSave(resumeWrite = true, relaunchPicker = false)
                return@complete
            }
            restoredPending.set(false)
            if (target == null) {
                if (!cancelTransfer(requestId).optBoolean("cancelled")) return@complete
                if (!tryClearPicker()) return@complete
                consumed()
                return@complete
            }
            val selected = synchronized(saveEventLock) {
                if (activeSave !== owner || owner.phase != SavePhase.AWAITING_PICKER) null
                else owner.payload.copy(targetUri = target, destinationSelected = true).also {
                    owner.payload = it
                    owner.phase = SavePhase.PREPARING
                }
            }
            if (selected == null) {
                if (owner.phase == SavePhase.CANCELLED) deleteCancelledPickerFile(target)
                if (!tryClearPicker()) return@complete
                consumed()
                return@complete
            }
            var acquiredGrant = 0
            try {
                if (target.scheme != "content" || pendingSaveRecord(selected).toString().toByteArray(Charsets.UTF_8).size > MAX_SAVE_INLINE_PENDING_BYTES) {
                    synchronized(saveEventLock) {
                        requireActiveSave(owner)
                        owner.payload = selected.copy(targetUri = null)
                    }
                    throw IllegalStateException("unsupported document destination")
                }
                val access = prepareDurableUriAccess(target, grantFlags)
                acquiredGrant = access.acquiredModes
                if (!access.writable) throw IllegalStateException("provider did not grant durable write access")
                val payload = selected.copy(acquiredGrantModes = acquiredGrant)
                synchronized(saveEventLock) { requireActiveSave(owner); owner.payload = payload }
                if (!persistPendingSave(payload)) throw IllegalStateException("could not retain pending save")
                clearPendingPicker(requestId)
                consumed()
                writePendingSave(
                    target = target,
                    payload = payload,
                    documentAuthority = payload.documentAuthority.takeIf { it.isNotBlank() && payload.purpose != "export" },
                    acquiredGrantModes = acquiredGrant,
                )
            } catch (error: Throwable) {
                if (owner.phase == SavePhase.CANCELLED) {
                    deleteCancelledPickerFile(target)
                    rollbackGrant(target, acquiredGrant)
                    if (!tryClearPicker()) return@complete
                    consumed()
                } else {
                    synchronized(saveEventLock) {
                        if (activeSave === owner && owner.payload.terminal == null) {
                            owner.payload = owner.payload.copy(acquiredGrantModes = acquiredGrant)
                        }
                    }
                    failSaveBeforeWrite(owner, error.message ?: "could not retain pending save", classifySaveErrorCode(error))
                    if (synchronized(saveEventLock) { activeSave !== owner }) consumed()
                }
            }
        }
    }

    private fun pendingPickerRecord(): JSONObject? =
        prefs.safeString(PENDING_SAVE_PICKER)?.let { runCatching { JSONObject(it) }.getOrNull() }

    private fun clearPendingPicker(requestId: String) = synchronized(saveEventLock) {
        if (pendingPickerRecord()?.optString("requestId") == requestId) {
            check(prefs.edit().remove(PENDING_SAVE_PICKER).commit()) { "could not clear document picker" }
        }
    }

    private fun deleteCancelledPickerFile(target: Uri) {
        if (target.scheme != "content" || documentAuthorityForUri(target) != null) return
        runCatching {
            val empty = providerInput(target)?.use { it.read() == -1 } == true
            if (empty) DocumentsContract.deleteDocument(activity.contentResolver, target)
        }.onFailure { Log.w("RapierDocuments", "canceled picker cleanup failed (${it.javaClass.simpleName})") }
    }

    private fun writePendingSave(
        target: Uri,
        payload: PendingSave,
        documentAuthority: String? = null,
        acquiredGrantModes: Int = 0,
    ) {
        val owner = synchronized(saveEventLock) {
            activeSave?.takeIf { it.payload.requestId == payload.requestId && it.phase in setOf(SavePhase.PREPARING, SavePhase.WRITING) }
        } ?: return
        var working = payload
        var rollback = payload.rollback
        var writeMayHaveStarted = payload.writeStarted
        var writeAttemptedThisRun = false
        var keepJournal = false
        var recoveryAction: String? = null
        var failedTarget: TargetFingerprint? = null
        try {
            synchronized(saveEventLock) { requireActiveSave(owner) }
            if (!verifyFile(working.stagedFile, working.length, working.digest)) {
                throw IllegalStateException("staged document is corrupt")
            }
            var snapshotJustRead = false
            if (rollback == null) {
                rollback = snapshotTarget(target)
                snapshotJustRead = true
                working = payload.copy(rollback = rollback, writeStarted = false)
                if (!persistPendingSave(working)) {
                    throw IllegalStateException("could not retain rollback metadata")
                }
            } else if (!verifyFile(rollback.file, rollback.length, rollback.digest)) {
                if (writeMayHaveStarted) keepJournal = true
                throw IllegalStateException("rollback snapshot is corrupt")
            }

            val snapshot = requireNotNull(rollback)
            if (working.exclusiveNewDestination && snapshot.length > 0L) {
                throw ProviderChangedException()
            }
            val oldGeneration = fileGeneration(snapshot.length, snapshot.digest)
            if (working.verifyExpectedGeneration &&
                working.expectedFileGeneration != oldGeneration
            ) {
                throw ProviderChangedException()
            }

            var alreadyWritten = false
            if (writeMayHaveStarted) {
                when {
                    targetMatches(target, working.length, working.digest) -> {
                        synchronized(saveEventLock) {
                            requireActiveSave(owner)
                            owner.phase = SavePhase.WRITING
                        }
                        alreadyWritten = true
                    }
                    targetMatches(target, snapshot.length, snapshot.digest) -> writeMayHaveStarted = false
                    else -> {
                        keepJournal = true
                        throw RecoveryPendingException()
                    }
                }
            }

            if (!alreadyWritten) {
                if (!snapshotJustRead && !targetMatches(target, snapshot.length, snapshot.digest)) {
                    throw ProviderChangedException()
                }
                working = working.copy(writeStarted = true)
                if (!persistPendingSave(working)) {
                    throw IllegalStateException("could not retain write checkpoint")
                }
                if (!targetMatches(target, snapshot.length, snapshot.digest)) {
                    writeMayHaveStarted = false
                    throw ProviderChangedException()
                }
                writeMayHaveStarted = true
                writeAttemptedThisRun = true
                writeAndVerify(target, working.stagedFile, working.length, working.digest,
                    TargetFingerprint(snapshot.length, snapshot.digest)) {
                    synchronized(saveEventLock) {
                        requireActiveSave(owner)
                        owner.phase = SavePhase.WRITING
                    }
                }
            }

            finalizeVerifiedSave(target, working, documentAuthority, acquiredGrantModes)
        } catch (initialError: Throwable) {
            if (initialError is ProviderChangedException && owner.originalFolder) owner.originalFolderChanged = true
            if (initialError is SaveCancelledException || owner.phase == SavePhase.CANCELLED) return
            if (owner.payload.terminal != null) return
            var error = initialError
            var previousFileRestored = false
            var recoveryPending = false
            if (initialError is ProviderUnavailableException) {
                keepJournal = writeMayHaveStarted
                recoveryPending = writeMayHaveStarted
            } else if (writeMayHaveStarted && targetMatches(target, working.length, working.digest)) {
                try {
                    finalizeVerifiedSave(target, working, documentAuthority, acquiredGrantModes)
                    keepJournal = false
                    return
                } catch (retryError: Throwable) {
                    error = retryError
                    keepJournal = true
                    recoveryPending = true
                }
            } else if (writeAttemptedThisRun && rollback != null) {
                val observed = ownedTargetFingerprint(target, working.stagedFile, working.length, working.digest)
                try {
                    if (observed == null) throw RecoveryPendingException()
                    restoreRollbackAfterFailedWrite(target, rollback, observed.length, observed.digest)
                    previousFileRestored = true
                    keepJournal = false
                } catch (rollbackError: Throwable) {
                    rollbackError.addSuppressed(error)
                    error = rollbackError
                    failedTarget = observed ?: targetFingerprint(target)
                    if (observed != null) recoveryAction = RECOVERY_ACTION_RESTORE_ROLLBACK
                    keepJournal = true
                    recoveryPending = true
                }
            } else if (writeMayHaveStarted && rollback != null &&
                targetMatches(target, rollback.length, rollback.digest)
            ) {
                previousFileRestored = true
                keepJournal = false
            } else if (writeMayHaveStarted) {
                keepJournal = true
                recoveryPending = true
            }
            val resultErrorCode = classifySaveErrorCode(initialError, error)
            val resultError = if (initialError is ProviderUnavailableException) {
                initialError.message!!
            } else if (recoveryPending) {
                Log.e("RapierDocuments", "save recovery remains pending (${error.javaClass.simpleName})")
                "previous file recovery is pending"
            } else if (previousFileRestored) {
                Log.w("RapierDocuments", "save failed, previous file restored (${error.javaClass.simpleName})")
                "save failed, previous file was restored"
            } else if (error is ProviderChangedException) {
                Log.w("RapierDocuments", "provider changed before save (${error.javaClass.simpleName})")
                "document changed outside Rapier"
            } else if (error is UnverifiedSaveException) {
                Log.w("RapierDocuments", "provider write could not be verified (${error.javaClass.simpleName})")
                "saved bytes could not be verified"
            } else {
                Log.e("RapierDocuments", "save failed (${error.javaClass.simpleName})")
                "write failed"
            }
            dispatchSaveResult(working, "failed", resultError, keepRecovery = keepJournal,
                recoveryAction = recoveryAction, failedTarget = failedTarget, errorCode = resultErrorCode)
        } finally {
            if (owner.phase == SavePhase.CANCELLED) {
                rollback?.file?.delete()
            }
        }
    }

    private fun finalizeVerifiedSave(
        target: Uri,
        payload: PendingSave,
        documentAuthority: String?,
        acquiredGrantModes: Int,
    ) {
        val nextGeneration = fileGeneration(payload.length, payload.digest)
        noteOwnWrite()
        val destinationName = runCatching { destinationNameForUri(target) }.getOrDefault("")
        var bindingPublished = false
        if (!documentAuthority.isNullOrBlank() && documentAuthority == payload.documentAuthority) {
            val previous = documentUriForAuthority(documentAuthority)
            bindingPublished = runCatching { bindSavedDocument(
                    target.toString(),
                    documentAuthority,
                    nextGeneration,
                    destinationName,
                )
            }.getOrDefault(false)
            if (bindingPublished && previous != null && previous != target && documentAuthorityForUri(previous) == null) {
                try {
                    activity.contentResolver.releasePersistableUriPermission(
                        previous,
                        URI_PERMISSION_MODES,
                    )
                } catch (_: Throwable) {}
            }
        }
        dispatchSaveResult(
            payload.copy(writeCompleted = payload.purpose == "export"),
            "confirmed",
            verified = true,
            destinationName = destinationName,
            bindingPublished = bindingPublished,
        )
        runCatching { watchBoundDocument() }
    }

    private fun snapshotTarget(target: Uri): RollbackSnapshot {
        val dir = transferDirectory()
        val file = File.createTempFile("rapier-rollback-", ".part", dir)
        val digest = MessageDigest.getInstance("SHA-256")
        var length = 0L
        try {
            providerInput(target)?.use { raw ->
                BufferedInputStream(raw).use { input ->
                    FileOutputStream(file).use { rawOutput ->
                        val output = BufferedOutputStream(rawOutput)
                        val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
                        while (true) {
                            val count = input.read(buffer)
                            if (count < 0) break
                            if (count == 0) continue
                            length += count
                            if (length > MAX_DOCUMENT_BYTES) {
                                throw IllegalStateException("existing file is too large to overwrite safely")
                            }
                            digest.update(buffer, 0, count)
                            output.write(buffer, 0, count)
                        }
                        output.flush()
                        rawOutput.fd.sync()
                    }
                }
            } ?: throw IllegalStateException("existing file could not be read before overwrite")
            return RollbackSnapshot(
                file = file,
                length = length,
                digest = digest.digest().toHex(),
            )
        } catch (error: Throwable) {
            file.delete()
            throw error
        }
    }

    private fun restoreRollbackAfterFailedWrite(
        target: Uri,
        rollback: RollbackSnapshot,
        currentLength: Long,
        currentDigest: String,
    ) {
        if (!verifyFile(rollback.file, rollback.length, rollback.digest)) {
            throw IllegalStateException("rollback snapshot is corrupt")
        }
        if (targetMatches(target, rollback.length, rollback.digest)) return
        if (!targetMatches(target, currentLength, currentDigest)) {
            throw RecoveryPendingException()
        }
        try {
            writeAndVerify(target, rollback.file, rollback.length, rollback.digest,
                TargetFingerprint(currentLength, currentDigest))
        } catch (error: Throwable) {
            if (targetMatches(target, rollback.length, rollback.digest)) return
            throw IllegalStateException("previous document could not be restored", error)
        }
        if (!targetMatches(target, rollback.length, rollback.digest)) {
            throw IllegalStateException("restored document could not be verified")
        }
    }

    private fun ownedTargetFingerprint(
        target: Uri,
        staged: File,
        stagedLength: Long,
        stagedDigest: String,
    ): TargetFingerprint? {
        return try {
            if (stagedLength !in 0..MAX_DOCUMENT_BYTES || !SHA256_REGEX.matches(stagedDigest)) return null
            val dir = transferDirectory().canonicalFile
            val file = staged.canonicalFile
            if (file.parentFile != dir || !TRANSFER_FILE_REGEX.matches(file.name) || !file.isFile ||
                file.length() < stagedLength
            ) return null
            val raw = providerInput(target) ?: return null
            BufferedInputStream(raw).use { actual ->
                BufferedInputStream(file.inputStream()).use { expected ->
                    val bodyDigest = MessageDigest.getInstance("SHA-256")
                    val targetDigest = MessageDigest.getInstance("SHA-256")
                    val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
                    var bodyLength = 0L
                    var targetLength = 0L
                    var targetEnded = false
                    while (bodyLength < stagedLength) {
                        val count = expected.read(buffer, 0, minOf(buffer.size.toLong(), stagedLength - bodyLength).toInt())
                        if (count < 0) return null
                        if (count == 0) continue
                        bodyLength += count
                        bodyDigest.update(buffer, 0, count)
                        for (index in 0 until count) {
                            if (targetEnded) break
                            val byte = actual.read()
                            if (byte < 0) targetEnded = true
                            else {
                                if (byte != (buffer[index].toInt() and 0xff)) return null
                                targetDigest.update(byte.toByte())
                                targetLength += 1
                            }
                        }
                    }
                    if ((!targetEnded && actual.read() != -1) || bodyDigest.digest().toHex() != stagedDigest) return null
                    TargetFingerprint(targetLength, targetDigest.digest().toHex())
                }
            }
        } catch (_: Throwable) {
            null
        }
    }

    private fun targetFingerprint(target: Uri): TargetFingerprint? {
        return try {
            val input = providerInput(target) ?: return null
            fingerprint(input, MAX_DOCUMENT_BYTES)
        } catch (_: Throwable) {
            null
        }
    }

    private fun rollbackGrant(target: Uri, acquiredModes: Int) {
        releasePersistedUriGrant(target, acquiredModes)
    }

    private fun writeAndVerify(target: Uri, source: File, expectedLength: Long, expectedDigest: String,
                               expectedTarget: TargetFingerprint,
                               beforeOpen: (() -> Unit)? = null) {
        noteOwnWrite()
        val resolver = activity.contentResolver
        var descriptorFailure: Throwable? = null
        var destructiveWorkStarted = false
        beforeOpen?.invoke()
        try {
            val descriptor = ProviderIO.shared.call { resolver.openFileDescriptor(target, "rwt") }
                ?: throw IllegalStateException("document provider returned no descriptor")
            destructiveWorkStarted = true
            ProviderIO.shared.use(android.os.ParcelFileDescriptor.AutoCloseOutputStream(descriptor)) { output ->
                ProviderIO.shared.call { output.channel.truncate(0L) }
                copyToProvider(source, output)
                ProviderIO.shared.call { output.flush(); descriptor.fileDescriptor.sync() }
            }
        } catch (error: Throwable) {
            descriptorFailure = error
            if (error is ProviderUnavailableException) throw error
            if (!destructiveWorkStarted) {
                if (!targetMatches(target, expectedTarget.length, expectedTarget.digest)) throw ProviderChangedException()
                beforeOpen?.invoke()
                val stream = ProviderIO.shared.call { resolver.openOutputStream(target, "wt") }
                    ?: throw IllegalStateException("document provider refused write", error)
                ProviderIO.shared.use(stream) { output ->
                    copyToProvider(source, output)
                    ProviderIO.shared.call { output.flush(); (output as? FileOutputStream)?.fd?.sync() }
                }
            }
        }

        var verificationFailure: Throwable? = null
        repeat(2) { attempt ->
            try {
                if (verifyTarget(target, expectedLength, expectedDigest)) return
            } catch (error: Throwable) {
                verificationFailure = error
            }
            if (attempt == 0) Thread.sleep(PROVIDER_VERIFY_RETRY_MS)
        }
        throw UnverifiedSaveException("saved document did not read back exactly", verificationFailure ?: descriptorFailure)
    }

    private fun copyToProvider(source: File, output: java.io.OutputStream) {
        FileInputStream(source).use { input ->
            val bytes = ByteArray(NativeDocumentFrames.CHUNK)
            while (true) {
                val count = input.read(bytes)
                if (count < 0) break
                ProviderIO.shared.call { output.write(bytes, 0, count) }
            }
        }
    }

    private fun verifyTarget(target: Uri, expectedLength: Long, expectedDigest: String): Boolean {
        val input = providerInput(target) ?: return false
        return fingerprint(input, expectedLength) == TargetFingerprint(expectedLength, expectedDigest)
    }

    private fun targetMatches(target: Uri, expectedLength: Long, expectedDigest: String): Boolean =
        runCatching { verifyTarget(target, expectedLength, expectedDigest) }.getOrDefault(false)

    private fun verifyFile(file: File, expectedLength: Long, expectedDigest: String): Boolean {
        if (!file.isFile || file.length() != expectedLength) return false
        return fingerprint(FileInputStream(file), expectedLength) ==
            TargetFingerprint(expectedLength, expectedDigest)
    }

    private fun fingerprint(input: InputStream, maxLength: Long): TargetFingerprint? {
        val digest = MessageDigest.getInstance("SHA-256")
        var length = 0L
        BufferedInputStream(input).use { source ->
            val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
            while (true) {
                val count = source.read(buffer)
                if (count < 0) break
                if (count == 0) continue
                length += count
                if (length > maxLength) return null
                digest.update(buffer, 0, count)
            }
        }
        return TargetFingerprint(length, digest.digest().toHex())
    }

    private fun dispatchSaveResult(
        payload: PendingSave,
        status: String,
        error: String? = null,
        verified: Boolean = false,
        destinationName: String = "",
        bindingPublished: Boolean = false,
        keepRecovery: Boolean = false,
        recoveryAction: String? = null,
        failedTarget: TargetFingerprint? = null,
        errorCode: String? = null,
    ): Boolean = synchronized(saveEventLock) {
        val owner = activeSave?.takeIf { it.payload.requestId == payload.requestId } ?: return@synchronized false
        if (owner.phase == SavePhase.CANCELLED) return@synchronized false
        if (owner.payload.terminal == null) {
            val detail = saveResultDetail(payload, status, error, verified,
                destinationName.takeIf(::isDestinationNameAdmissible).orEmpty(), bindingPublished, errorCode)
            var message = JSONObject().put("type", "event").put("event", "document.saveResult").put("detail", detail).toString()
            if (parseSaveEventReceipt(message, payload.requestId) == null) {
                detail.put("destinationName", "").remove("error")
                if (error != null) detail.put("error", "native save receipt failed validation")
                message = JSONObject().put("type", "event").put("event", "document.saveResult").put("detail", detail).toString()
            }
            requireNotNull(parseSaveEventReceipt(message, payload.requestId))
            val pending = pendingSaveRecord(payload)
            val record = JSONObject().put("pending", pending).put("message", message)
                .put("stageLength", payload.stagedFile.length()).put("keepRecovery", keepRecovery)
            payload.targetUri?.toString()?.takeIf { it == owner.journalTargetUri }?.let { target ->
                pending.remove("targetUri")
                record.put("targetUriDigest", MessageDigest.getInstance("SHA-256").digest(target.toByteArray(Charsets.UTF_8)).toHex())
            }
            recoveryAction?.let { record.put("recoveryAction", it) }
            failedTarget?.let { record.put("recoveryTargetLength", it.length).put("recoveryTargetDigest", it.digest) }
            owner.payload = payload.copy().also {
                it.transferIncomplete = payload.transferIncomplete
                it.terminal = record.toString()
            }
            owner.phase = SavePhase.SETTLED
            if (status == "confirmed" && verified && payload.purpose != "export") {
                payload.targetUri?.let { runCatching { activity.reviewPrompt.savedDocument("file:$it") } }
            }
        }
        completeTerminalSave(owner, postEvent = !owner.originalFolder)
    }

    private fun saveResultDetail(
        payload: PendingSave,
        status: String,
        error: String? = null,
        verified: Boolean = false,
        destinationName: String = "",
        bindingPublished: Boolean = false,
        errorCode: String? = null,
    ): JSONObject {
        val detail = JSONObject()
            .put("requestId", payload.requestId)
            .put("purpose", payload.purpose)
            .put("documentAuthority", payload.documentAuthority)
            .put("documentGeneration", payload.documentGeneration)
            .put("documentRevision", payload.documentRevision)
            .put("payloadDigest", payload.digest)
            .put("payloadLength", payload.length)
            .put("status", status)
            .put("ok", status == "confirmed")
            .put("verified", verified)
            .put("bindingPublished", bindingPublished)
            .put("destinationName", destinationName)
            .put("destinationSelected", payload.destinationSelected)
            .put("fileGeneration", fileGeneration(payload.length, payload.digest))
        if (error != null) detail.put("error", error)
        if (status == "failed") {
            val code = errorCode?.takeIf { it in ADMISSIBLE_SAVE_ERROR_CODES } ?: "native_save_failed"
            detail.put("errorCode", code)
        }
        return detail
    }

    private fun requireSavePendingIdentity(record: JSONObject): JSONObject = record.also {
        require(record.get("version") == 1)
        for (field in listOf("requestId", "digest", "purpose", "documentAuthority")) {
            require(record.get(field) is String)
        }
        require(record.getString("requestId").let { it.isNotBlank() && it.length <= MAX_REQUEST_ID_CHARS })
        require(SHA256_REGEX.matches(record.getString("digest")))
        require(record.getString("purpose") in SAVE_PURPOSES)
        require(record.getString("documentAuthority").length <= HOST_AUTHORITY_MAX_CHARS)
        for (field in listOf("length", "documentGeneration", "documentRevision")) {
            require(record.get(field) is Int || record.get(field) is Long)
            require(record.getLong(field) >= 0L)
        }
        require(record.getLong("length") <= MAX_DOCUMENT_BYTES)
    }

    private fun requireMatchingSaveReceiptIdentity(record: JSONObject, detail: JSONObject) {
        for ((stored, delivered) in listOf("requestId" to "requestId", "digest" to "payloadDigest",
            "purpose" to "purpose", "documentAuthority" to "documentAuthority")) {
            require(detail.get(delivered) is String && record.getString(stored) == detail.getString(delivered))
        }
        for ((stored, delivered) in listOf("length" to "payloadLength",
            "documentGeneration" to "documentGeneration", "documentRevision" to "documentRevision")) {
            require(detail.get(delivered) is Int || detail.get(delivered) is Long)
            require(record.getLong(stored) == detail.getLong(delivered))
        }
    }

    private fun confirmedSaveReceiptTerminal(record: JSONObject, message: String): String {
        requireSavePendingIdentity(record)
        requireNotNull(parseSaveEventReceipt(message, record.getString("requestId")))
        val detail = JSONObject(message).getJSONObject("detail")
        require(detail.get("status") == "confirmed" && detail.get("verified") == true)
        requireMatchingSaveReceiptIdentity(record, detail)
        require(record.get("writeStarted") == true)
        for (field in listOf("destinationSelected", "writeCompleted")) {
            require(!record.has(field) || record.get(field) is Boolean)
        }
        require(record.optBoolean("destinationSelected") == detail.getBoolean("destinationSelected"))
        require(record.get("targetUri") is String && Uri.parse(record.getString("targetUri")).scheme == "content")
        require(!record.has("acquiredGrantModes") || record.get("acquiredGrantModes") is Int)
        require(record.optInt("acquiredGrantModes") and URI_PERMISSION_MODES.inv() == 0)
        require(record.get("stagedPath") is String && TRANSFER_FILE_REGEX.matches(record.getString("stagedPath")))
        require(record.get("rollbackPath") is String && ROLLBACK_FILE_REGEX.matches(record.getString("rollbackPath")))
        require(record.get("rollbackLength") is Int || record.get("rollbackLength") is Long)
        require(record.getLong("rollbackLength") in 0..MAX_DOCUMENT_BYTES)
        require(record.get("rollbackDigest") is String && SHA256_REGEX.matches(record.getString("rollbackDigest")))
        return JSONObject().put("pending", record).put("message", message)
            .put("stageLength", record.getLong("length")).put("keepRecovery", false).toString()
    }

    private fun recordSaveTerminal(payload: PendingSave) {
        val raw = requireNotNull(payload.terminal)
        val record = JSONObject(raw)
        requireNotNull(parseSaveEventReceipt(record.getString("message"), payload.requestId))
        val bytes = raw.toByteArray(Charsets.UTF_8)
        require(bytes.size <= MAX_SAVE_TERMINAL_BYTES)
        val stageLength = record.getLong("stageLength")
        require(stageLength in 0..MAX_DOCUMENT_BYTES)
        java.io.RandomAccessFile(payload.stagedFile, "rw").use { file ->
            require(file.length() >= stageLength)
            file.seek(stageLength)
            file.write(bytes)
            file.write(MessageDigest.getInstance("SHA-256").digest(bytes))
            file.writeInt(bytes.size)
            file.writeLong(SAVE_TERMINAL_MAGIC)
            file.setLength(file.filePointer)
            file.fd.sync()
        }
    }

    private fun readSaveTerminal(file: File, pending: JSONObject): String? {
        if (!file.isFile) return null
        var authenticated = false
        return try {
            java.io.RandomAccessFile(file, "r").use { input ->
                val length = input.length()
                val bodyLength = pending.getLong("length")
                if (length < SAVE_TERMINAL_FOOTER_BYTES) {
                    check(length <= bodyLength)
                    return null
                }
                input.seek(length - 12L)
                val size = input.readInt()
                if (input.readLong() != SAVE_TERMINAL_MAGIC) {
                    check(length <= bodyLength)
                    return null
                }
                if (length == bodyLength && verifyFile(file, bodyLength, pending.getString("digest"))) return null
                require(size in 1..MAX_SAVE_TERMINAL_BYTES && size.toLong() + SAVE_TERMINAL_FOOTER_BYTES <= length)
                val stageLength = length - size - SAVE_TERMINAL_FOOTER_BYTES
                input.seek(stageLength)
                val bytes = ByteArray(size).also(input::readFully)
                val digest = ByteArray(32).also(input::readFully)
                require(MessageDigest.isEqual(MessageDigest.getInstance("SHA-256").digest(bytes), digest))
                authenticated = true
                val raw = bytes.toString(Charsets.UTF_8)
                val terminal = JSONObject(raw)
                require(terminal.getLong("stageLength") == stageLength && stageLength in 0..MAX_DOCUMENT_BYTES)
                val saved = terminal.getJSONObject("pending")
                requireSavePendingIdentity(pending)
                requireSavePendingIdentity(saved)
                if (terminal.has("targetUriDigest")) {
                    require(!saved.has("targetUri"))
                    val target = pending.getString("targetUri")
                    require(target.isNotBlank())
                    require(terminal.getString("targetUriDigest") == MessageDigest.getInstance("SHA-256")
                        .digest(target.toByteArray(Charsets.UTF_8)).toHex())
                    saved.put("targetUri", target)
                }
                for (key in listOf("stagedPath", "purpose", "requestId", "documentAuthority", "digest")) {
                    require(saved.getString(key) == pending.getString(key))
                }
                for (key in listOf("length", "documentGeneration", "documentRevision")) {
                    require(saved.getLong(key) == pending.getLong(key))
                }
                val message = terminal.getString("message")
                requireNotNull(parseSaveEventReceipt(message, saved.getString("requestId")))
                val detail = JSONObject(message).getJSONObject("detail")
                requireMatchingSaveReceiptIdentity(saved, detail)
                require(detail.getBoolean("destinationSelected") == saved.optBoolean("destinationSelected"))
                require(terminal.get("keepRecovery") is Boolean)
                require(!terminal.getBoolean("keepRecovery") || detail.getString("status") == "failed")
                val action = terminal.optString("recoveryAction")
                require(action.isBlank() || action == RECOVERY_ACTION_RESTORE_ROLLBACK)
                require(action.isBlank() || terminal.getBoolean("keepRecovery"))
                if (terminal.has("recoveryTargetLength")) {
                    require(terminal.getLong("recoveryTargetLength") in 0..MAX_DOCUMENT_BYTES)
                    require(SHA256_REGEX.matches(terminal.getString("recoveryTargetDigest")))
                }
                terminal.toString()
            }
        } catch (_: Throwable) {
            throw UnresolvedSaveTerminalException(authenticated)
        }
    }

    private fun completeTerminalSave(owner: ActiveSave, postEvent: Boolean = true): Boolean = synchronized(saveEventLock) {
        if (activeSave !== owner) return@synchronized false
        val payload = owner.payload
        val raw = payload.terminal ?: return@synchronized false
        val terminal = JSONObject(raw)
        if (!owner.terminalRecorded) {
            owner.terminalRecorded = runCatching { recordSaveTerminal(payload); true }.getOrElse {
                Log.e("RapierDocuments", "could not retain terminal save custody")
                false
            }
        }
        val detail = JSONObject(terminal.getString("message")).getJSONObject("detail")
        if (!publishSaveResult(detail, terminalPending = payload, postEvent = postEvent)) return@synchronized false
        if (terminal.getBoolean("keepRecovery")) {
            if (terminal.optString("recoveryAction") != RECOVERY_ACTION_RESTORE_ROLLBACK) {
                releaseTerminalSaveGrant(payload)
            }
            notifySaveRecoveryPendingOnce()
        } else {
            payload.rollback?.file?.delete()
            payload.stagedFile.delete()
            if (payload.purpose == "export" || !detail.optBoolean("bindingPublished")) {
                releaseTerminalSaveGrant(payload)
            }
        }
        restoredPending.set(false)
        releaseSaveOwner(owner)
        true
    }

    private fun releaseTerminalSaveGrant(payload: PendingSave) {
        val target = payload.targetUri?.takeIf { it.scheme == "content" } ?: return
        if (payload.acquiredGrantModes == 0 || documentAuthorityForUri(target) != null) return
        val retained = runCatching { JSONArray(prefs.safeString(RapierState.PENDING_SAVE_RECOVERY) ?: "[]") }
            .getOrNull() ?: return
        for (index in 0 until retained.length()) {
            val record = retained.optJSONObject(index) ?: return
            if (record.optString("requestId") != payload.requestId && record.optString("targetUri") == target.toString()) return
        }
        rollbackGrant(target, payload.acquiredGrantModes)
    }

    private fun publishSaveResult(detail: org.json.JSONObject, isRefusal: Boolean = false,
                                  cancelPendingRequestId: String? = null, terminalPending: PendingSave? = null,
                                  postEvent: Boolean = true): Boolean {
        val message = terminalPending?.terminal?.let { JSONObject(it).getString("message") } ?: org.json.JSONObject()
            .put("type", "event")
            .put("event", "document.saveResult")
            .put("detail", detail)
            .toString()
        val requestId = detail.optString("requestId")
        val receipt = parseSaveEventReceipt(message, requestId) ?: run {
            Log.e("RapierDocuments", "refused malformed save result")
            if (!isRefusal && terminalPending == null) {
                return publishSaveResult(
                    org.json.JSONObject()
                        .put("requestId", requestId)
                        .put("purpose", detail.optString("purpose"))
                        .put("documentAuthority", detail.optString("documentAuthority"))
                        .put("documentGeneration", detail.optLong("documentGeneration", -1L))
                        .put("documentRevision", detail.optLong("documentRevision", -1L))
                        .put("payloadDigest", detail.optString("payloadDigest"))
                        .put("payloadLength", detail.optLong("payloadLength", -1L))
                        .put("fileGeneration", detail.optString("fileGeneration"))
                        .put("status", "failed")
                        .put("ok", false)
                        .put("verified", false)
                        .put("bindingPublished", false)
                        .put("destinationName", "")
                        .put("destinationSelected", false)
                        .put("error", "native save receipt failed validation"),
                    isRefusal = true,
                    cancelPendingRequestId = cancelPendingRequestId,
                    terminalPending = terminalPending,
                    postEvent = postEvent,
                )
            }
            return false
        }
        var persisted = false
        synchronized(saveEventLock) {
            restorePendingSaveEventsLocked()
            if (!pendingSaveEventStoreReadable) return false
            val previousEvents = if (cancelPendingRequestId != null) LinkedHashMap(pendingSaveEvents) else null
            val previousPending = prefs.safeString(RapierState.PENDING_SAVE)
            val previousPicker = prefs.safeString(PENDING_SAVE_PICKER)
            val previousRecovery = prefs.safeString(RapierState.PENDING_SAVE_RECOVERY)
            val previousEventStore = if (cancelPendingRequestId != null) prefs.safeString(RapierState.PENDING_SAVE_EVENTS) else null
            pendingSaveEvents[receipt.key] = message
            val edit = prefs.edit()
            if (cancelPendingRequestId != null) {
                val currentId = runCatching { JSONObject(prefs.safeString(RapierState.PENDING_SAVE) ?: "").optString("requestId") }.getOrNull()
                if (currentId == cancelPendingRequestId) edit.remove(RapierState.PENDING_SAVE)
                pendingPickerRecord()?.takeIf { it.optString("requestId") == cancelPendingRequestId }?.let { picker ->
                    edit.putString(PENDING_SAVE_PICKER, picker.put("cancelled", true).toString())
                }
            }
            if (terminalPending != null) {
                val currentId = previousPending?.let { runCatching { JSONObject(it).optString("requestId") }.getOrNull() }
                if (previousPending != null && currentId != requestId) return false
                val terminal = JSONObject(requireNotNull(terminalPending.terminal))
                if (terminal.getBoolean("keepRecovery")) {
                    val recovery = runCatching { JSONArray(previousRecovery ?: "[]") }.getOrNull() ?: return false
                    val retained = JSONArray()
                    for (index in 0 until recovery.length()) {
                        val record = recovery.optJSONObject(index) ?: return false
                        if (record.optString("requestId") != requestId) retained.put(record)
                    }
                    val record = pendingSaveRecord(terminalPending).put("quarantinedAt", System.currentTimeMillis())
                    for (key in listOf("recoveryAction", "recoveryTargetLength", "recoveryTargetDigest")) {
                        if (terminal.has(key)) record.put(key, terminal.get(key))
                    }
                    retained.put(record)
                    edit.putString(RapierState.PENDING_SAVE_RECOVERY, retained.toString())
                }
                edit.remove(RapierState.PENDING_SAVE)
                pendingPickerRecord()?.takeIf { it.optString("requestId") == requestId }?.let {
                    edit.remove(PENDING_SAVE_PICKER)
                }
            }
            persisted = runCatching { persistPendingSaveEventsLocked(edit) }.getOrDefault(false)
            if (!persisted) {
                Log.w("RapierDocuments", "could not retain pending save result")
                if (cancelPendingRequestId != null) {
                    pendingSaveEvents.clear()
                    pendingSaveEvents.putAll(requireNotNull(previousEvents))
                    val restore = prefs.edit()
                    listOf(RapierState.PENDING_SAVE to previousPending, PENDING_SAVE_PICKER to previousPicker,
                        RapierState.PENDING_SAVE_EVENTS to previousEventStore).forEach { (key, value) ->
                        if (value == null) restore.remove(key) else restore.putString(key, value)
                    }
                    if (!restore.commit()) Log.w("RapierDocuments", "could not retain unresolved cancellation state")
                    return false
                }
                if (terminalPending != null) {
                    val restore = prefs.edit()
                    listOf(RapierState.PENDING_SAVE to previousPending, PENDING_SAVE_PICKER to previousPicker,
                        RapierState.PENDING_SAVE_RECOVERY to previousRecovery).forEach { (key, value) ->
                        if (value == null) restore.remove(key) else restore.putString(key, value)
                    }
                    runCatching { persistPendingSaveEventsLocked(restore) }
                }
            }
            activeSave?.takeIf { it.payload.requestId == requestId && it.phase != SavePhase.CANCELLED }?.phase = SavePhase.SETTLED
        }
        if (postEvent) activity.postHostEventMessage(message)
        return persisted
    }

    fun pendingSaveEventMessages(): List<String> = synchronized(saveEventLock) {
        restorePendingSaveEventsLocked()
        pendingSaveEvents.values.toList()
    }

    internal fun canCloseWithSettledSaveReceipts(): Boolean = synchronized(saveEventLock) {
        restorePendingSaveEventsLocked()
        pendingSaveEventStoreReadable && pendingSaveEvents.isEmpty()
    }

    fun acknowledgeSaveEvent(requestId: String, payloadDigest: String): Boolean {
        if (requestId.isBlank() || requestId.length > MAX_REQUEST_ID_CHARS ||
            !SHA256_REGEX.matches(payloadDigest)
        ) return false
        synchronized(saveEventLock) {
            restorePendingSaveEventsLocked()
            if (!pendingSaveEventStoreReadable) return false
            val key = "$requestId:$payloadDigest"
            val pending = if (prefs.contains(RapierState.PENDING_SAVE)) runCatching {
                requireSavePendingIdentity(JSONObject(requireNotNull(prefs.safeString(RapierState.PENDING_SAVE))))
            }.getOrNull() ?: return false else null
            activeSave?.takeIf { it.payload.requestId == requestId && it.payload.digest == payloadDigest }?.let { owner ->
                if (owner.payload.terminal != null) {
                    if (pending != null) {
                        val payload = owner.payload
                        if (pending.getString("requestId") != payload.requestId ||
                            pending.getString("digest") != payload.digest ||
                            pending.getString("purpose") != payload.purpose ||
                            pending.getString("documentAuthority") != payload.documentAuthority ||
                            pending.getLong("length") != payload.length ||
                            pending.getLong("documentGeneration") != payload.documentGeneration ||
                            pending.getLong("documentRevision") != payload.documentRevision
                        ) return false
                    }
                    if (!owner.terminalRetryQueued) {
                        owner.terminalRetryQueued = true
                        try {
                            ioExecutor.execute {
                                try { completeTerminalSave(owner, postEvent = false) }
                                finally { synchronized(saveEventLock) { owner.terminalRetryQueued = false } }
                            }
                        } catch (_: Throwable) {
                            owner.terminalRetryQueued = false
                        }
                    }
                    return false
                }
            }
            if (pending?.getString("requestId") == requestId) return false
            val message = pendingSaveEvents[key] ?: return true
            pendingSaveEvents.remove(key)
            if (persistPendingSaveEventsLocked()) return true
            pendingSaveEvents[key] = message
            runCatching { persistPendingSaveEventsLocked() }
            Log.w("RapierDocuments", "could not acknowledge delivered save result")
            return false
        }
    }

    private fun makeRoomForSaveLocked() {
        restorePendingSaveEventsLocked()
        if (!pendingSaveEventStoreReadable) {
            if (runCatching { prefs.edit().remove(RapierState.PENDING_SAVE_EVENTS).commit() }.getOrDefault(false)) {
                pendingSaveEvents.clear()
                pendingSaveEventStoreReadable = true
                Log.w("RapierDocuments", "an unreadable save result store started again")
                if (activeSave == null) restoreSaveOwner()
            }
            return
        }
        if (pendingSaveEvents.isEmpty()) return
        val inProgress = setOfNotNull(activeSave?.payload?.requestId,
            runCatching { JSONObject(prefs.safeString(RapierState.PENDING_SAVE) ?: "").optString("requestId") }.getOrNull())
        val requestOf = { message: String -> parseSaveEventReceipt(message)?.requestId }
        val drop = mutableListOf<String>()
        for ((key, message) in pendingSaveEvents) {
            if (pendingSaveEvents.size - drop.size < MAX_PENDING_SAVE_EVENTS) break
            if (requestOf(message) !in inProgress) drop += key
        }
        if (drop.isEmpty()) return
        drop.forEach { pendingSaveEvents.remove(it) }
        if (!persistPendingSaveEventsLocked()) Log.w("RapierDocuments", "dropped save results could not be written; they stay dropped in this process")
        Log.w("RapierDocuments", "dropped ${drop.size} held save result(s) to make room for a save")
    }

    private fun restorePendingSaveEventsLocked() {
        if (pendingSaveEventStoreHydrated) return
        pendingSaveEventStoreHydrated = true
        val raw = try {
            prefs.getString(RapierState.PENDING_SAVE_EVENTS, null)
        } catch (_: Throwable) {
            pendingSaveEventStoreReadable = false
            Log.e("RapierDocuments", "unreadable save receipts retained")
            return
        } ?: return
        val restored = runCatching {
            require(raw.length <= MAX_PENDING_SAVE_EVENTS_JSON_CHARS)
            val records = org.json.JSONArray(raw)
            require(records.length() <= MAX_PENDING_SAVE_EVENTS)
            val result = LinkedHashMap<String, String>()
            for (index in 0 until records.length()) {
                val record = records.getJSONObject(index)
                val requestId = record.getString("requestId")
                val message = record.getString("message")
                val receipt = requireNotNull(parseSaveEventReceipt(message, requestId))
                result[receipt.key] = message
            }
            result
        }.getOrNull()
        if (restored == null) {
            pendingSaveEventStoreReadable = false
            Log.e("RapierDocuments", "unreadable save receipts retained")
            return
        }
        pendingSaveEvents.putAll(restored)
    }

    private fun persistPendingSaveEventsLocked(edit: android.content.SharedPreferences.Editor = prefs.edit()): Boolean {
        if (!pendingSaveEventStoreReadable || pendingSaveEvents.size > MAX_PENDING_SAVE_EVENTS) return false
        if (pendingSaveEvents.isEmpty()) {
            edit.remove(RapierState.PENDING_SAVE_EVENTS)
        } else {
            val records = org.json.JSONArray()
            pendingSaveEvents.forEach { (_, message) ->
                val receipt = requireNotNull(parseSaveEventReceipt(message))
                records.put(
                    org.json.JSONObject()
                        .put("requestId", receipt.requestId)
                        .put("message", message)
                )
            }
            edit.putString(RapierState.PENDING_SAVE_EVENTS, records.toString())
        }
        return edit.commit()
    }

    private fun parseSaveEventReceipt(
        message: String,
        expectedRequestId: String? = null,
    ): SaveEventReceipt? = runCatching {
        require(message.isNotBlank() && message.length <= MAX_SAVE_EVENT_MESSAGE_CHARS)
        val envelope = org.json.JSONObject(message)
        val event = envelope.getString("event")
        require(event == "document.saveResult")
        val detail = envelope.getJSONObject("detail")
        val requestId = detail.getString("requestId")
        require(requestId.isNotBlank() && requestId.length <= MAX_REQUEST_ID_CHARS)
        require(expectedRequestId == null || requestId == expectedRequestId)
        val payloadDigest = detail.getString("payloadDigest")
        require(SHA256_REGEX.matches(payloadDigest))
        require(detail.getString("purpose") in SAVE_PURPOSES)
        require(detail.getString("documentAuthority").length <= HOST_AUTHORITY_MAX_CHARS)
        require(detail.getLong("documentGeneration") >= 0 && detail.getLong("documentRevision") >= 0)
        val payloadLength = detail.getLong("payloadLength")
        require(payloadLength in 0..MAX_DOCUMENT_BYTES)
        require(detail.getString("fileGeneration") == fileGeneration(payloadLength, payloadDigest))
        val status = detail.getString("status")
        require(status in setOf("confirmed", "cancelled", "failed"))
        require((detail.get("ok") as? Boolean) == (status == "confirmed"))
        require((detail.get("verified") as? Boolean) == (status == "confirmed"))
        val bindingPublished = detail.get("bindingPublished") as? Boolean
            ?: error("save result omitted binding truth")
        detail.get("destinationSelected") as? Boolean
            ?: error("save result omitted destination-selection truth")
        val destinationName = detail.getString("destinationName")
        require(destinationName.isEmpty() || isDestinationNameAdmissible(destinationName))
        if (detail.has("errorCode")) {
            require(status == "failed" && detail.getString("errorCode") in ADMISSIBLE_SAVE_ERROR_CODES)
        }
        if (bindingPublished) {
            require(detail.optString("status") == "confirmed")
            require(detail.optBoolean("verified"))
            require(detail.optString("purpose") != "export")
            require(detail.optString("documentAuthority").isNotBlank())
        }
        SaveEventReceipt(requestId, payloadDigest)
    }.getOrNull()


    internal fun setNativeIntakeMessagingSupported(supported: Boolean) {
        nativeIntakeMessagingSupported = supported
        if (!supported) dispatchPendingIntake()
    }

    internal fun detachRendererIntake() {
        synchronized(intakeAckLock) {
            activeIntakeAck?.latch?.countDown()
            activeIntakeAck = null
        }
        intakeDeliveryGeneration.incrementAndGet()
        activeIntakeId = 0L
        activeIntakeGeneration = -1L
        intakeReplyProxy = null
        intakePageSession = ""
        deliveredIntakeIdForSession = 0L
        nativeIntakeMessagingSupported = false
        synchronized(intakeQueueLock) {
            preparingIntakes.removeAll(clipboardIntakes)
            queuedIntakes.values.filter { it.purpose == "clipboard" }.toList().forEach {
                if (releaseAbandonedIntake(it)) queuedIntakes.remove(it.id)
            }
            pendingIntake?.takeIf { it.purpose == "clipboard" }?.let {
                if (releaseAbandonedIntake(it)) pendingIntake = null
            }
            clipboardIntakes.clear()
        }
    }

    internal fun onNativeIntakeMessage(raw: String, replyProxy: JavaScriptReplyProxy) {
        val message = try { JSONObject(raw) } catch (_: Throwable) { return }
        when (message.optString("type")) {
            "ready" -> {
                val session = message.optString("session")
                intakeTrace("page ready" + (if (pendingIntake != null || intakePreparing) ", a document is pending" else ", nothing pending"))
                if (session != intakePageSession) {
                    intakePageSession = session
                    intakeDeliveryGeneration.incrementAndGet()
                    deliveredIntakeIdForSession = 0L
                    synchronized(intakeAckLock) {
                        activeIntakeAck?.latch?.countDown()
                        activeIntakeAck = null
                    }
                    activeIntakeId = 0L
                    activeIntakeGeneration = -1L
                }
                intakeReplyProxy = replyProxy
                pendingIntakeError?.let { error ->
                    pendingIntakeError = null
                    postIntakeControl(
                        replyProxy,
                        JSONObject().put("type", "error").put("message", error).toString(),
                    )
                }
                dispatchPendingIntake()
            }
            else -> if (message.optInt("v") == NativeTransport.VERSION && message.has("op")) onIntakeAnswer(message)
        }
    }

    private fun onIntakeAnswer(message: JSONObject) {
        val meta = message.optJSONObject("meta") ?: JSONObject()
        val result = meta.optJSONObject("result")
        val ok = meta.optBoolean("ok")
        synchronized(intakeAckLock) {
            val ack = activeIntakeAck
            val refused = when {
                ack == null -> "request"
                ack.generation != intakeDeliveryGeneration.get() -> "generation"
                else -> NativeDocumentFrames.intakeAnswerRefusal(
                    message.optString("op"), message.optString("requestId"),
                    if (message.isNull("generation")) null else message.optString("generation"),
                    if (ok) result?.optInt("sequence", -1) ?: -1 else null,
                    ack.id, ack.frameGeneration, ack.sequence,
                )
            }
            if (ack == null || refused != null) {
                Log.w("RapierDocuments", "intake answer refused: $refused")
                intakeTrace("answer refused: $refused (op ${message.optString("op")}, ok $ok, ${meta.optString("refused").ifBlank { "no refusal" }})")
                return
            }
            if (!ok) ack.refused = meta.optString("refused").ifBlank { "page" }
            activeIntakeAck = null
            ack.latch.countDown()
        }
    }

    private fun supersedeActiveIntake() {
        val cancelId = when {
            activeIntakeId != 0L -> activeIntakeId
            deliveredIntakeIdForSession != 0L -> deliveredIntakeIdForSession
            else -> 0L
        }
        synchronized(intakeAckLock) {
            activeIntakeAck?.latch?.countDown()
            activeIntakeAck = null
        }
        val proxy = intakeReplyProxy
        if (cancelId != 0L && proxy != null && nativeIntakeMessagingSupported) {
            postIntakeControl(
                proxy,
                JSONObject().put("type", "cancel").put("id", cancelId).toString(),
            )
        }
    }

    internal fun queueTextIntake(
        text: String,
        name: String,
        path: String? = null,
        transient: Boolean = true,
    ) {
        val id = reserveIntake() ?: return
        val request = NativeIntake(id = id, name = name.ifBlank { "shared.txt" }.take(MAX_DOCUMENT_NAME_CHARS),
            path = null, text = text, contentType = "text/plain", transient = true)
        intakeExecutor.execute {
            try { retainPreparedIntake(stageTransientIntake(request)) }
            catch (error: Throwable) { preparationFailed(id, "couldn't keep shared text", error) }
        }
    }

    internal fun queueClipboardIntake(
        item: android.content.ClipData.Item, mime: String, plain: Boolean, token: String, release: () -> Unit,
    ): Boolean {
        val uri = item.uri
        if (uri != null && uri.scheme != "content") return false
        val id = reserveIntake() ?: return false
        synchronized(intakeQueueLock) { clipboardIntakes.add(id) }
        intakeExecutor.execute {
            try {
                if (uri != null) requireExternalIntakeUri(uri)
                val html = if (plain) null else item.htmlText
                val contentType = if (uri != null) providerType(uri) ?: mime
                    else if (html != null) "text/html" else "text/plain"
                val request = NativeIntake(id, if (uri != null) intakeDisplayName(queryDisplayName(uri), uri.lastPathSegment, MAX_DOCUMENT_NAME_CHARS)
                    else if (html != null) "clipboard.html" else "clipboard.txt", null, uri = uri,
                    text = if (uri == null) html ?: item.text?.toString().orEmpty() else null,
                    contentType = contentType, transient = true, purpose = "clipboard", pasteToken = token)
                retainPreparedIntake(stageTransientIntake(request))
            } catch (error: Throwable) { preparationFailed(id, "Couldn't paste. Your document is unchanged.", error) }
            finally { release() }
        }
        return true
    }

    private fun reserveIntake(): Long? = synchronized(intakeQueueLock) {
        if (runCatching { pendingIntakeRecords() }.isFailure || intakeIds.get() == Long.MAX_VALUE) {
            activity.runOnUiThread { activity.showNativeToast("Could not keep this file") }
            return@synchronized null
        }
        if (destroyed || preparingIntakes.size + queuedIntakes.size + (if (pendingIntake != null) 1 else 0) >= 16) {
            activity.runOnUiThread { activity.showNativeToast("Open a waiting file before sending another") }
            return@synchronized null
        }
        nextIntakeId().also { preparingIntakes.add(it) }
    }

    private fun preparingIntake(id: Long): Boolean = synchronized(intakeQueueLock) {
        !destroyed && id in preparingIntakes
    }

    private fun retainPreparedIntake(request: NativeIntake) {
        if (synchronized(intakeQueueLock) { request.id !in preparingIntakes }) { releaseAbandonedIntake(request); return }
        if (!persistPendingIntake(request)) throw IllegalStateException("could not retain pending document")
        val kept = synchronized(intakeQueueLock) {
            preparingIntakes.remove(request.id).also { if (it) queuedIntakes[request.id] = request }
        }
        if (!kept) { releaseAbandonedIntake(request); return }
        activity.runOnUiThread { advanceIntakeQueue() }
    }

    private fun advanceIntakeQueue() {
        synchronized(intakeQueueLock) {
            if (pendingIntake == null) {
                val first = queuedIntakes.keys.firstOrNull()
                if (first != null && (preparingIntakes.firstOrNull() ?: Long.MAX_VALUE) > first) {
                    pendingIntake = queuedIntakes.remove(first)
                    deliveredIntakeIdForSession = 0L
                }
            }
        }
        dispatchPendingIntake()
    }

    private fun preparationFailed(id: Long, message: String, error: Throwable) {
        synchronized(intakeQueueLock) { preparingIntakes.remove(id); clipboardIntakes.remove(id) }
        intakeTrace("preparation refused: ${error.javaClass.simpleName}")
        activity.runOnUiThread { activity.showNativeToast(if (error is ProviderUnavailableException) error.message!! else message); advanceIntakeQueue() }
    }

    private fun stageTransientIntake(request: NativeIntake): NativeIntake {
        val file = File(intakeStageDirectory(), "intake-${request.id}.body")
        val temp = File(file.path + ".tmp")
        var ownsFile = false
        var ownsTemp = false
        try {
            check(file.createNewFile()) { "pending document stage already exists" }
            ownsFile = true
            check(temp.createNewFile()) { "pending document temporary stage already exists" }
            ownsTemp = true
            FileOutputStream(temp).use { fileOutput ->
                val output = object : java.io.OutputStream() {
                    private var length = 0L
                    override fun write(value: Int) = write(byteArrayOf(value.toByte()), 0, 1)
                    override fun write(bytes: ByteArray, offset: Int, count: Int) {
                        if (!preparingIntake(request.id)) throw NativeIntakeSupersededException()
                        if (length + count > MAX_DOCUMENT_BYTES) throw NativeIntakeLimitException()
                        fileOutput.write(bytes, offset, count)
                        length += count
                    }
                }
                if (request.text != null) {
                    output.writer(Charsets.UTF_8).use { writer ->
                        request.text.reader().use { it.copyTo(writer, 16 * 1024) }
                    }
                } else openNativeIntakeStream(request).use { input ->
                    requireNotNull(input) { "document is no longer available" }
                    val buffer = ByteArray(NativeDocumentFrames.CHUNK)
                    while (true) {
                        if (!preparingIntake(request.id)) throw NativeIntakeSupersededException()
                        val count = input.read(buffer)
                        if (count < 0) break
                        output.write(buffer, 0, count)
                    }
                }
                fileOutput.fd.sync()
            }
            commitIntakeStage(temp, file)
            return request.copy(path = null, uri = null, text = null, stagedFile = file,
                documentAuthority = null, writable = false, transient = true)
        } catch (error: Throwable) {
            if (ownsTemp) temp.delete()
            if (ownsFile) file.delete()
            throw error
        }
    }

    internal fun queueUriIntake(
        uri: Uri,
        transient: Boolean = false,
        grantedFlags: Int = 0,
        mimeHint: String? = null,
    ) {
        if (uri.scheme?.lowercase() != "content") {
            Log.w("RapierDocuments", "ignored non-content document URI")
            activity.showNativeToast("Rapier can only open a file another app hands over as a document")
            return
        }
        val requestId = reserveIntake() ?: return
        intakeTrace("queued ${uri.authority ?: "?"} ${mimeHint ?: "no type"}${if (transient) " transient" else ""}")
        pendingIntakeError = null
        intakeExecutor.execute {
            var access = DurableUriAccess(readable = false, writable = false, acquiredModes = 0)
            var baselineModes = 0
            try {
                requireExternalIntakeUri(uri)
                val name = intakeDisplayName(queryDisplayName(uri), uri.lastPathSegment, MAX_DOCUMENT_NAME_CHARS)
                if (!preparingIntake(requestId)) {
                    return@execute
                }
                if (!activity.isWatercolorApp && isPdfUri(uri, name, mimeHint) && pdfTextAvailable()) {
                    preparePdfIntake(requestId, uri, name)
                    return@execute
                }
                if (!transient) {
                    baselineModes = persistedUriModes(uri)
                    if (!persistPendingUriIntakeSeed(requestId, uri, name, baselineModes)) {
                        throw IllegalStateException("could not stage pending document")
                    }
                    if (!preparingIntake(requestId)) {
                        clearPersistedPendingIntake(requestId)
                        return@execute
                    }
                    access = prepareDurableUriAccess(uri, grantedFlags)
                }
                val durable = !transient && access.readable
                val request = NativeIntake(
                    id = requestId,
                    name = name,
                    path = if (durable) uri.toString() else null,
                    uri = uri,
                    contentType = mimeHint?.takeIf { it.isNotBlank() }
                        ?: providerType(uri),
                    documentAuthority = if (durable) documentAuthorityForUri(uri) else null,
                    writable = access.writable,
                    transient = !durable,
                    grantBaselineModes = baselineModes,
                    releaseGrantModesOnAbandon = access.acquiredModes,
                )
                retainPreparedIntake(if (durable) request else stageTransientIntake(request))
            } catch (error: Throwable) {
                val inferredModes = persistedUriModes(uri) and baselineModes.inv() and URI_PERMISSION_MODES
                releasePersistedUriGrant(uri, access.acquiredModes or inferredModes)
                clearPersistedPendingIntake(requestId)
                preparationFailed(requestId, "couldn't open document", error)
            }
        }
    }

    private fun preparePdfIntake(requestId: Long, uri: Uri, displayName: String) {
        if (!preparingIntake(requestId)) return
        activity.runOnUiThread { activity.showNativeToast("extracting PDF text…") }
        try {
            if (!pdfTextAvailable()) throw PdfTextImportException(
                "PDF text import requires Android 15 or current Android 12–14 system updates",
            )
            val directory = intakeStageDirectory()
            deletePdfStages(requestId)
            val source = File(directory, "pdf-$requestId.source")
            val sourceTemp = File(directory, "pdf-$requestId.source.tmp")
            copyPdfSource(uri, sourceTemp, requestId)
            commitIntakeStage(sourceTemp, source)

            val text = File(directory, "pdf-$requestId.md")
            val textTemp = File(directory, "pdf-$requestId.md.tmp")
            extractPdfPlainText(source, textTemp, requestId)
            commitIntakeStage(textTemp, text)
            source.delete()

            if (!preparingIntake(requestId)) throw NativeIntakeSupersededException()
            val request = NativeIntake(
                id = requestId,
                name = pdfMarkdownName(displayName),
                path = null,
                stagedFile = text,
                transient = true,
            )
            retainPreparedIntake(request)
        } catch (_: NativeIntakeSupersededException) {
            deletePdfStages(requestId)
            clearPersistedPendingIntake(requestId)
        } catch (error: Throwable) {
            deletePdfStages(requestId)
            clearPersistedPendingIntake(requestId)
            preparationFailed(requestId, friendlyPdfImportError(error), error)
        }
    }

    private fun nextIntakeId(): Long = intakeIds.updateAndGet { current ->
        if (current <= 0L || current == Long.MAX_VALUE) 1L else current + 1L
    }

    internal fun dispatchPendingIntake() {
        if (destroyed) return
        if (android.os.Looper.myLooper() != android.os.Looper.getMainLooper()) {
            activity.runOnUiThread { dispatchPendingIntake() }
            return
        }
        val request = pendingIntake ?: return
        if (activeIntakeId != 0L || deliveredIntakeIdForSession == request.id) {
            intakeTrace(if (activeIntakeId != 0L) "held: another delivery is active" else "held: already delivered to this page")
            return
        }

        val proxy = intakeReplyProxy ?: run { intakeTrace("prepared ${request.name}; waiting for the page"); return }
        val generation = intakeDeliveryGeneration.get()
        activeIntakeId = request.id
        activeIntakeGeneration = generation
        intakeTrace("sending ${request.name}")
        intakeExecutor.execute { streamNativeIntake(request, proxy, generation) }
    }

    private fun nativeIntakeMime(name: String, mime: String): String {
        if (mime == "application/zip" && name.endsWith(".ora", ignoreCase = true)) return "image/openraster"
        if (mime in RASTER_MIMES || mime in IMPORT_MIMES) return mime
        return when (name.substringAfterLast('.', "").lowercase(Locale.ROOT)) {
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "jxl" -> "image/jxl"
            "svg" -> "image/svg+xml"
            "ora" -> "image/openraster"
            "gif" -> "image/gif"
            "avif" -> "image/avif"
            "heic" -> "image/heic"
            "heif" -> "image/heif"
            "pdf" -> "application/pdf"
            "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            "zip", "textpack" -> "application/zip"
            else -> mime
        }
    }

    private fun updateDeliveredIntakeEvidence(id: Long, generation: Long, fileEvidence: String?) =
        synchronized(intakeQueueLock) {
            if (generation != intakeDeliveryGeneration.get()) return@synchronized
            pendingIntake?.takeIf { it.id == id }?.let {
                pendingIntake = it.copy(deliveredFileGeneration = fileEvidence)
            }
        }

    private fun streamNativeIntake(
        request: NativeIntake,
        proxy: JavaScriptReplyProxy,
        generation: Long,
    ) {
        try {
            if (generation != intakeDeliveryGeneration.get()) throw NativeIntakeSupersededException()
            updateDeliveredIntakeEvidence(request.id, generation, null)
            val mime = (request.contentType ?: request.uri?.let { providerType(it) })
                ?.lowercase()?.substringBefore(';')?.trim().orEmpty()
            val raster = mime in RASTER_MIMES || RASTER_SUFFIX_REGEX.containsMatchIn(request.name)
            val binary = request.text == null &&
                (raster || IMPORT_SUFFIX_REGEX.containsMatchIn(request.name) || mime in IMPORT_MIMES)
            val frameGeneration = NativeDocumentFrames.generation()
            val begin = JSONObject().apply {
                put("type", "begin")
                put("id", request.id)
                put("deliveryGeneration", generation)
                put("generation", frameGeneration)
                put("name", request.name)
                put("binary", binary)
                put("purpose", request.purpose.ifBlank { "external" })
                request.pasteToken?.let { put("pasteToken", it) }
                if (binary) {
                    val type = nativeIntakeMime(request.name, mime)
                    if (type.isNotBlank()) put("contentType", type)
                }
                if (!request.path.isNullOrBlank()) put("path", request.path)
                if (!request.documentAuthority.isNullOrBlank()) {
                    put("documentAuthority", request.documentAuthority)
                }
                if (request.transient) put("transient", true)
                if (mime.isNotBlank() && !has("contentType")) put("contentType", mime)
            }
            if (!postIntakeControl(proxy, begin.toString())) {
                throw NativeIntakeException("page stopped receiving the document")
            }
            intakeTrace("begin posted for ${request.name}")

            val digest = MessageDigest.getInstance("SHA-256")
            var totalBytes = 0L
            openNativeIntakeStream(request).use { input ->
                if (input == null) throw NativeIntakeException("document is no longer available")
                val buffer = ByteArray(NativeDocumentFrames.CHUNK)
                var sequence = 0
                while (true) {
                    if (Thread.currentThread().isInterrupted || pendingIntake?.id != request.id ||
                        generation != intakeDeliveryGeneration.get()
                    ) {
                        throw NativeIntakeSupersededException()
                    }
                    val count = input.read(buffer)
                    if (count < 0) break
                    if (count == 0) continue
                    totalBytes += count
                    if (totalBytes > (if (binary) MAX_IMPORTED_FILE_BYTES else MAX_DOCUMENT_BYTES)) throw NativeIntakeLimitException()
                    digest.update(buffer, 0, count)
                    if (!postIntakeChunk(proxy, request.id, sequence, generation, frameGeneration, buffer, count)) {
                        throw NativeIntakeException("document transfer timed out")
                    }
                    sequence += 1
                }
            }

            if (generation != intakeDeliveryGeneration.get()) throw NativeIntakeSupersededException()
            val fileEvidence = fileGeneration(totalBytes, digest.digest())
            updateDeliveredIntakeEvidence(request.id, generation, fileEvidence)
            val end = JSONObject()
                .put("type", "end")
                .put("id", request.id)
                .put("deliveryGeneration", generation)
                .put("fileGeneration", fileEvidence)
                .toString()
            if (!postIntakeControl(proxy, end)) {
                throw NativeIntakeException("page stopped receiving the document")
            }
            intakeTrace("delivered ${request.name}, $totalBytes bytes")
            activity.runOnUiThread {
                if (generation == intakeDeliveryGeneration.get() && pendingIntake?.id == request.id) {
                    deliveredIntakeIdForSession = request.id
                }
                if (activeIntakeId == request.id && activeIntakeGeneration == generation) {
                    activeIntakeId = 0L
                    activeIntakeGeneration = -1L
                }
                if (request.purpose == "read-current") {
                    synchronized(intakeQueueLock) {
                        if (pendingIntake?.id == request.id) {
                            pendingIntake = parkedIntake
                            parkedIntake = null
                        }
                    }
                    return@runOnUiThread
                }
                val newer = pendingIntake
                if (generation != intakeDeliveryGeneration.get() ||
                    (newer != null && newer.id != request.id)
                ) dispatchPendingIntake()
            }
        } catch (_: NativeIntakeSupersededException) {
            activity.runOnUiThread {
                if (activeIntakeId == request.id && activeIntakeGeneration == generation) {
                    activeIntakeId = 0L
                    activeIntakeGeneration = -1L
                }
                val restoredRead = synchronized(intakeQueueLock) {
                    if (request.purpose == "read-current" && pendingIntake?.id == request.id) {
                        pendingIntake = parkedIntake
                        parkedIntake = null
                        true
                    } else false
                }
                if (restoredRead) {
                    return@runOnUiThread
                }
                dispatchPendingIntake()
            }
        } catch (error: NativeIntakeLimitException) {
            failNativeIntake(request.id, generation, "file exceeds its supported size limit", error)
        } catch (error: Throwable) {
            failNativeIntake(request.id, generation, if (error is ProviderUnavailableException) error.message!! else "couldn't transfer document", error)
        }
    }

    private fun openNativeIntakeStream(request: NativeIntake): InputStream? {
        request.stagedFile?.let { return FileInputStream(it) }
        val uri = request.uri ?: return null
        return externalProviderInput(uri)
    }

    @SuppressLint("RequiresFeature")
    private fun postIntakeChunk(
        proxy: JavaScriptReplyProxy,
        id: Long,
        sequence: Int,
        generation: Long,
        frameGeneration: String,
        buffer: ByteArray,
        count: Int,
    ): Boolean {
        val ack = NativeIntakeAck(id, sequence, generation, frameGeneration, CountDownLatch(1))
        synchronized(intakeAckLock) { activeIntakeAck = ack }

        val frame = NativeDocumentFrames.intakeChunk(id, frameGeneration, sequence, buffer, count, binaryTransport)
        val posted = postIntakeOnMain {
            when (frame) {
                is ByteArray -> proxy.postMessage(frame)
                is String -> proxy.postMessage(frame)
            }
        }
        if (!posted) {
            synchronized(intakeAckLock) { activeIntakeAck = null }
            intakeTrace("chunk $sequence could not be posted")
            return false
        }
        if (sequence == 0) intakeTrace("chunk 0 posted as ${if (frame is ByteArray) "bytes" else "text"}, waiting for the page's answer")
        return try {
            val answered = ack.latch.await(NATIVE_INTAKE_ACK_SECONDS, TimeUnit.SECONDS)
            if (!answered) intakeTrace("chunk $sequence unanswered after $NATIVE_INTAKE_ACK_SECONDS s")
            else if (ack.refused != null) intakeTrace("chunk $sequence refused by the page: ${ack.refused}")
            answered && ack.refused == null
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            false
        } finally {
            synchronized(intakeAckLock) {
                if (activeIntakeAck === ack) activeIntakeAck = null
            }
        }
    }

    @SuppressLint("RequiresFeature")
    private fun postIntakeControl(proxy: JavaScriptReplyProxy, message: String): Boolean {
        return postIntakeOnMain { proxy.postMessage(message) }
    }

    private fun postIntakeOnMain(action: () -> Unit): Boolean {
        val posted = CountDownLatch(1)
        var succeeded = false
        activity.runOnUiThread {
            try {
                if (!destroyed) {
                    action()
                    succeeded = true
                }
            } catch (error: Throwable) {
                Log.w("RapierDocuments", "native intake post failed (${error.javaClass.simpleName})")
                intakeTrace("post failed: ${error.javaClass.simpleName}: ${error.message}")
            } finally {
                posted.countDown()
            }
        }
        return try {
            posted.await(NATIVE_INTAKE_POST_SECONDS, TimeUnit.SECONDS) && succeeded
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            false
        }
    }

    internal fun intakeTrace(step: String) {
        Log.i("RapierIntake", step)
    }

    private fun failNativeIntake(id: Long, generation: Long, message: String, error: Throwable) {
        intakeTrace("failed: ${error.message ?: error.javaClass.simpleName}")
        if (id != pendingIntake?.id || generation != intakeDeliveryGeneration.get()) {
            activity.runOnUiThread {
                if (activeIntakeId == id && activeIntakeGeneration == generation) {
                    activeIntakeId = 0L
                    activeIntakeGeneration = -1L
                }
                dispatchPendingIntake()
            }
            return
        }
        Log.w("RapierDocuments", "native intake failed (${error.javaClass.simpleName})")
        synchronized(intakeAckLock) {
            activeIntakeAck?.latch?.countDown()
            activeIntakeAck = null
        }
        intakeDeliveryGeneration.incrementAndGet()
        synchronized(intakeQueueLock) {
            if (pendingIntake?.id == id && pendingIntake?.purpose == "read-current") {
                pendingIntake = parkedIntake
                parkedIntake = null
            }
        }
        activeIntakeId = 0L
        activeIntakeGeneration = -1L
        pendingIntakeError = message
        val proxy = intakeReplyProxy
        if (proxy != null && nativeIntakeMessagingSupported) {
            val control = JSONObject()
                .put("type", "error")
                .put("id", id)
                .put("deliveryGeneration", generation)
                .put("message", message)
                .toString()
            postIntakeControl(proxy, control)
            pendingIntakeError = null
        } else {
            activity.showNativeToast(message)
        }
    }

    private fun persistPendingIntake(request: NativeIntake): Boolean {
        val record = JSONObject()
            .put("version", 2)
            .put("id", request.id)
            .put("name", request.name)
            .put("contentType", request.contentType)
            .put("purpose", request.purpose)
            .put("pasteToken", request.pasteToken)
            .put("createdAt", System.currentTimeMillis())
        val staged = request.stagedFile
        val uri = request.uri
        when {
            staged != null -> {
                val directory = intakeStageDirectory().canonicalFile
                val file = runCatching { staged.canonicalFile }.getOrNull() ?: return false
                if (!request.transient || request.path != null || uri != null ||
                    file.parentFile != directory || !INTAKE_BODY_STAGE_REGEX.matches(file.name) ||
                    !file.isFile || file.length() !in 0L..MAX_DOCUMENT_BYTES
                ) return false
                record
                    .put("kind", "staged")
                    .put("file", file.name)
                    .put("length", file.length())
            }
            uri != null -> {
                if (request.transient || uri.scheme != "content" || request.path != uri.toString()) {
                    return false
                }
                record
                    .put("kind", "uri")
                    .put("uri", uri.toString())
                    .put("baselineModes", request.grantBaselineModes and URI_PERMISSION_MODES)
                    .put("releaseModes", request.releaseGrantModesOnAbandon and URI_PERMISSION_MODES)
            }
            else -> return false
        }
        return updatePendingIntakeRecord(record)
    }

    private fun persistPendingUriIntakeSeed(
        id: Long,
        uri: Uri,
        name: String,
        baselineModes: Int,
    ): Boolean {
        val record = JSONObject()
            .put("version", 2)
            .put("kind", "uri")
            .put("id", id)
            .put("uri", uri.toString())
            .put("name", name)
            .put("baselineModes", baselineModes and URI_PERMISSION_MODES)
            .put("releaseModes", 0)
            .put("createdAt", System.currentTimeMillis())
        return updatePendingIntakeRecord(record)
    }

    private fun pendingIntakeRecords(): List<JSONObject> {
        val raw = prefs.safeString(RapierState.PENDING_INTAKE) ?: return emptyList()
        val first = JSONObject(raw)
        require(first.getInt("version") == 2)
        val waiting = first.optJSONArray("waiting") ?: JSONArray()
        val rows = listOf(first) + (0 until waiting.length()).map { waiting.getJSONObject(it) }
        require(rows.size <= 16 && rows.map { it.getLong("id") }.toSet().size == rows.size)
        first.remove("waiting")
        return rows
    }

    private fun writePendingIntakeRecords(rows: List<JSONObject>): Boolean {
        val edit = prefs.edit()
        if (rows.isEmpty()) edit.remove(RapierState.PENDING_INTAKE)
        else {
            val ordered = rows.sortedBy { it.getLong("id") }
            val first = ordered.first()
            if (ordered.size > 1) first.put("waiting", JSONArray(ordered.drop(1))) else first.remove("waiting")
            edit.putString(RapierState.PENDING_INTAKE, first.toString())
        }
        return edit.commit()
    }

    private fun updatePendingIntakeRecord(record: JSONObject): Boolean = synchronized(intakeQueueLock) {
        runCatching {
            val current = pendingIntakeRecords()
            val previous = current.find { it.getLong("id") == record.getLong("id") }
            if (record.optString("kind") == "uri" && previous?.optString("uri") == record.optString("uri")) {
                record.put("releaseModes", record.optInt("releaseModes") or previous.optInt("releaseModes"))
            }
            val rows = current.filter { it.getLong("id") != record.getLong("id") } + record
            require(rows.size <= 16)
            writePendingIntakeRecords(rows)
        }.getOrDefault(false)
    }

    private fun clearPersistedPendingIntake(intakeId: Long): Boolean = synchronized(intakeQueueLock) {
        runCatching { writePendingIntakeRecords(pendingIntakeRecords().filter { it.getLong("id") != intakeId }) }.getOrDefault(false)
    }

    private fun restorePendingIntake(record: JSONObject): NativeIntake? {
        val directory = intakeStageDirectory().canonicalFile
        val restored = runCatching {
            require(record.optInt("version") == 2)
            val id = record.getLong("id")
            require(id > 0L)
            val name = record.getString("name")
            require(name.isNotBlank() && name.length <= MAX_DOCUMENT_NAME_CHARS)
            val createdAt = record.getLong("createdAt")
            val now = System.currentTimeMillis()
            require(createdAt <= now + PERSISTED_TIMESTAMP_SKEW_MS)
            require(now - createdAt <= STAGING_TTL_MS)
            when (record.getString("kind")) {
                "staged" -> {
                    val fileName = record.getString("file")
                    require(INTAKE_BODY_STAGE_REGEX.matches(fileName))
                    val file = File(directory, fileName).canonicalFile
                    require(file.parentFile == directory)
                    val length = record.getLong("length")
                    require(length in 0L..MAX_DOCUMENT_BYTES && file.isFile && file.length() == length)
                    NativeIntake(
                        id = id,
                        name = name,
                        path = null,
                        stagedFile = file,
                        contentType = record.optString("contentType").takeIf(String::isNotBlank),
                        transient = true,
                        purpose = record.optString("purpose", "external"),
                        pasteToken = record.optString("pasteToken").takeIf(String::isNotBlank),
                    )
                }
                "uri" -> {
                    val uri = Uri.parse(record.getString("uri"))
                    require(uri.scheme == "content")
                    val modes = persistedUriModes(uri)
                    require(modes and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
                    val documentAuthority = documentAuthorityForUri(uri)
                    val baselineModes = record.optInt("baselineModes") and URI_PERMISSION_MODES
                    val acquiredModes =
                        (record.optInt("releaseModes") or (modes and baselineModes.inv())) and modes
                    NativeIntake(
                        id = id,
                        name = name,
                        path = uri.toString(),
                        uri = uri,
                        contentType = record.optString("contentType").takeIf(String::isNotBlank),
                        documentAuthority = documentAuthority,
                        writable = modes and URI_PERMISSION_MODES == URI_PERMISSION_MODES,
                        transient = false,
                        grantBaselineModes = baselineModes,
                        releaseGrantModesOnAbandon = if (documentAuthority == null) {
                            acquiredModes
                        } else 0,
                    )
                }
                else -> error("unsupported pending intake")
            }
        }.getOrNull()
        if (restored == null) intakeTrace("pending input retained but could not be restored")
        return restored
    }

    internal fun openRecentByPath(path: String) {
        if (path.isBlank()) return
        try {
            val uri = Uri.parse(path)
            if (uri.scheme == "content") {
                queueUriIntake(uri)
                return
            }
        } catch (_: Throwable) {   }
        val suffix = path.substringBefore('?').substringBefore('#').substringAfterLast('/')
            .substringAfterLast('.', "").lowercase(java.util.Locale.ROOT)
        val extension = suffix.takeIf { it in setOf("md", "markdown", "txt", "html", "htm", "pdf", "docx", "textpack", "textbundle") } ?: "other"
        Log.w("RapierDocuments", "recent entry is not reopenable: extension=$extension length=${path.length}")
    }

    private fun isPdfUri(uri: Uri, displayName: String, mimeHint: String?): Boolean {
        if (displayName.endsWith(".pdf", ignoreCase = true)) return true
        if (mimeHint?.equals("application/pdf", ignoreCase = true) == true) return true
        return runCatching {
            providerType(uri)?.equals("application/pdf", ignoreCase = true) == true
        }.getOrDefault(false)
    }

    private fun pdfMarkdownName(displayName: String): String {
        val clean = displayName.trim().ifBlank { "document.pdf" }
        val stem = clean.replace(PDF_SUFFIX_REGEX, "").ifBlank { "document" }
        return "${stem.take(MAX_DOCUMENT_NAME_CHARS - 3)}.md"
    }

    private fun pdfTextAvailable(): Boolean = Build.VERSION.SDK_INT >= 35 ||
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
        SdkExtensions.getExtensionVersion(Build.VERSION_CODES.S) >= PDF_TEXT_EXTENSION_VERSION

    @SuppressLint("NewApi")
    private fun <T> withPdfText(descriptor: ParcelFileDescriptor, read: (Int, (Int) -> List<String>) -> T): T =
        if (Build.VERSION.SDK_INT >= 35) {
            android.graphics.pdf.PdfRenderer(descriptor).use { renderer ->
                read(renderer.pageCount) { index -> renderer.openPage(index).use { page -> page.textContents.map { it.text } } }
            }
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            SdkExtensions.getExtensionVersion(Build.VERSION_CODES.S) >= PDF_TEXT_EXTENSION_VERSION) {
            android.graphics.pdf.PdfRendererPreV(descriptor).use { renderer ->
                read(renderer.pageCount) { index -> renderer.openPage(index).use { page -> page.textContents.map { it.text } } }
            }
        } else throw PdfTextImportException("PDF text import needs current Android system updates")

    private fun intakeStageDirectory(): File {
        val directory = File(activity.noBackupFilesDir, INTAKE_STAGE_DIRECTORY)
        if (!directory.isDirectory && !directory.mkdirs()) {
            throw IllegalStateException("couldn't create intake staging")
        }
        return directory
    }

    private fun pruneIntakeStaging(keep: Set<String>) {
        val directory = File(activity.noBackupFilesDir, INTAKE_STAGE_DIRECTORY)
        if (!directory.isDirectory) return
        directory.listFiles()?.forEach { file ->
            if ((PDF_STAGE_REGEX.matches(file.name) || INTAKE_STAGE_REGEX.matches(file.name)) &&
                file.name !in keep
            ) file.delete()
        }
    }

    private fun deletePdfStages(requestId: Long) {
        val directory = File(activity.noBackupFilesDir, INTAKE_STAGE_DIRECTORY)
        if (!directory.isDirectory) return
        for (suffix in PDF_STAGE_SUFFIXES) File(directory, "pdf-$requestId.$suffix").delete()
    }

    private fun copyPdfSource(uri: Uri, destination: File, requestId: Long) {
        try {
            val input = externalProviderInput(uri)
                ?: throw PdfTextImportException("the PDF couldn't be opened")
            var total = 0L
            BufferedInputStream(input).use { source ->
                FileOutputStream(destination).use { fileOutput ->
                    BufferedOutputStream(fileOutput).use { output ->
                        val buffer = ByteArray(IO_CHUNK_BYTES)
                        while (true) {
                            ensurePdfImportActive(requestId)
                            val count = source.read(buffer)
                            if (count < 0) break
                            if (count == 0) continue
                            total += count
                            if (total > MAX_IMPORTED_FILE_BYTES) {
                                throw PdfTextImportException("PDF too large (max 25 MiB)")
                            }
                            output.write(buffer, 0, count)
                        }
                        output.flush()
                        fileOutput.fd.sync()
                    }
                }
            }
            if (total == 0L || !hasPdfHeader(destination)) {
                throw PdfTextImportException("this isn't a supported PDF")
            }
        } catch (_: SecurityException) {
            throw PdfTextImportException("the PDF couldn't be opened")
        }
    }

    private fun hasPdfHeader(file: File): Boolean {
        val prefix = ByteArray(PDF_HEADER_SCAN_BYTES)
        val count = FileInputStream(file).use { it.read(prefix) }
        if (count < PDF_HEADER.size) return false
        for (offset in 0..(count - PDF_HEADER.size)) {
            if (PDF_HEADER.indices.all { index -> prefix[offset + index] == PDF_HEADER[index] }) {
                return true
            }
        }
        return false
    }

    private fun commitIntakeStage(source: File, destination: File) {
        if (destination.exists() && !destination.delete()) {
            throw IllegalStateException("couldn't replace intake staging")
        }
        if (!source.renameTo(destination)) {
            throw IllegalStateException("couldn't commit intake staging")
        }
    }

    private fun extractPdfPlainText(source: File, destination: File, requestId: Long) {
        val descriptor = ParcelFileDescriptor.open(source, ParcelFileDescriptor.MODE_READ_ONLY)
        try {
            withPdfText(descriptor) { pageCount, pageText ->
                if (pageCount > MAX_PDF_PAGES) {
                    throw PdfTextImportException("PDF has too many pages (max $MAX_PDF_PAGES)")
                }
                var textBytes = 0L
                var documentHasText = false
                FileOutputStream(destination).use { fileOutput ->
                    BufferedOutputStream(fileOutput).use { output ->
                        for (pageIndex in 0 until pageCount) {
                            ensurePdfImportActive(requestId)
                            var pageHasText = false
                            for (value in pageText(pageIndex)) {
                                ensurePdfImportActive(requestId)
                                val separator = when {
                                    pageHasText -> PDF_CHUNK_SEPARATOR
                                    documentHasText -> PDF_PAGE_SEPARATOR
                                    else -> EMPTY_BYTES
                                }
                                val written = writeNormalizedPdfText(
                                    value = value,
                                    output = output,
                                    prefix = separator,
                                    bytesAlreadyWritten = textBytes,
                                    requestId = requestId,
                                )
                                if (written == 0L) continue
                                textBytes += written
                                pageHasText = true
                                documentHasText = true
                            }
                        }
                        if (!documentHasText) {
                            throw PdfTextImportException(
                                "no selectable text found — scanned PDFs aren't supported",
                            )
                        }
                        output.flush()
                        fileOutput.fd.sync()
                    }
                }
            }
        } finally {
            runCatching { descriptor.close() }
        }
    }

    private fun ensurePdfImportActive(requestId: Long) {
        if (Thread.currentThread().isInterrupted || !preparingIntake(requestId)) {
            throw NativeIntakeSupersededException()
        }
    }

    private fun writeNormalizedPdfText(
        value: String,
        output: BufferedOutputStream,
        prefix: ByteArray,
        bytesAlreadyWritten: Long,
        requestId: Long,
    ): Long {
        val buffer = StringBuilder(PDF_TEXT_OUTPUT_CHARS)
        var written = 0L
        var started = false
        var pendingWhitespaceStart = -1
        var pendingBreaks = 0
        var cancellationCheckedAt = 0

        fun isStripped(codePoint: Int): Boolean =
            codePoint == 0x00AD || codePoint in 0x00..0x08 || codePoint == 0x0B ||
                codePoint in 0x0E..0x1F || codePoint == 0x7F

        fun isTrimWhitespace(codePoint: Int): Boolean =
            codePoint <= Char.MAX_VALUE.code && codePoint.toChar().isWhitespace()

        fun writeBytes(bytes: ByteArray) {
            if (bytesAlreadyWritten + written + bytes.size > MAX_DOCUMENT_BYTES) {
                throw PdfTextImportException("extracted PDF text too large (max 64 MiB)")
            }
            output.write(bytes)
            written += bytes.size
        }

        fun flush() {
            if (buffer.isEmpty()) return
            ensurePdfImportActive(requestId)
            writeBytes(buffer.toString().toByteArray(Charsets.UTF_8))
            buffer.setLength(0)
        }

        fun appendCodePoint(codePoint: Int) {
            buffer.appendCodePoint(codePoint)
            if (buffer.length >= PDF_TEXT_OUTPUT_CHARS &&
                !Character.isHighSurrogate(buffer[buffer.lastIndex])
            ) flush()
        }

        fun appendPendingWhitespace(start: Int, end: Int) {
            var cursor = start
            var checkedAt = start
            var asciiSpace = false
            while (cursor < end) {
                val codePoint = value.codePointAt(cursor)
                when {
                    isStripped(codePoint) -> Unit
                    codePoint == ' '.code || codePoint == '\t'.code -> asciiSpace = true
                    else -> {
                        if (asciiSpace) appendCodePoint(' '.code)
                        appendCodePoint(codePoint)
                        asciiSpace = false
                    }
                }
                cursor += Character.charCount(codePoint)
                if (cursor - checkedAt >= PDF_IMPORT_CANCEL_CHECK_CHARS) {
                    ensurePdfImportActive(requestId)
                    checkedAt = cursor
                }
            }
            if (asciiSpace) appendCodePoint(' '.code)
        }

        ensurePdfImportActive(requestId)
        var index = 0
        while (index < value.length) {
            var codePoint = value.codePointAt(index)
            val charCount = Character.charCount(codePoint)
            var nextIndex = index + charCount
            if (codePoint == '\r'.code) {
                if (nextIndex < value.length && value[nextIndex] == '\n') nextIndex += 1
                codePoint = '\n'.code
            } else if (codePoint == '\u000C'.code) {
                codePoint = '\n'.code
            }
            when {
                isStripped(codePoint) -> Unit
                codePoint == '\n'.code -> {
                    pendingWhitespaceStart = -1
                    pendingBreaks = (pendingBreaks + 1).coerceAtMost(2)
                }
                isTrimWhitespace(codePoint) -> {
                    if (started && pendingWhitespaceStart < 0) pendingWhitespaceStart = index
                }
                else -> {
                    if (!started) {
                        started = true
                        if (prefix.isNotEmpty()) writeBytes(prefix)
                    } else {
                        repeat(pendingBreaks) { appendCodePoint('\n'.code) }
                        if (pendingWhitespaceStart >= 0) {
                            appendPendingWhitespace(pendingWhitespaceStart, index)
                        }
                    }
                    appendCodePoint(codePoint)
                    pendingWhitespaceStart = -1
                    pendingBreaks = 0
                }
            }
            index = nextIndex
            if (index - cancellationCheckedAt >= PDF_IMPORT_CANCEL_CHECK_CHARS) {
                ensurePdfImportActive(requestId)
                cancellationCheckedAt = index
            }
        }
        flush()
        return if (started) written else 0L
    }

    private fun friendlyPdfImportError(error: Throwable): String {
        if (error is PdfTextImportException) return error.message ?: "PDF import failed"
        if (error is SecurityException) return "password-protected PDFs aren't supported"
        val message = error.message.orEmpty().lowercase()
        return when {
            "password" in message || "encrypted" in message ->
                "password-protected PDFs aren't supported"
            error is ClassNotFoundException || error is NoSuchMethodException ||
                "textcontents" in message || "nosuchmethod" in message ->
                "PDF text import needs current Android system updates"
            error is IllegalArgumentException -> "this PDF is damaged or unsupported"
            else -> "couldn't extract text from this PDF"
        }
    }

    private fun releaseAbandonedIntake(request: NativeIntake?): Boolean = synchronized(intakeQueueLock) {
        request ?: return@synchronized true
        val records = runCatching { pendingIntakeRecords() }.getOrNull() ?: return@synchronized false
        val own = records.find { it.optLong("id") == request.id }
        val modes = request.releaseGrantModesOnAbandon or (own?.optInt("releaseModes") ?: 0)
        val remaining = records.filter { it.optLong("id") != request.id }
        val next = request.uri?.let { uri -> remaining.find { it.optString("uri") == uri.toString() } }
        if (next != null) next.put("releaseModes", next.optInt("releaseModes") or modes)
        if (!writePendingIntakeRecords(remaining)) return@synchronized false
        request.stagedFile?.delete()
        clipboardIntakes.remove(request.id)
        if (next == null) request.uri?.let {
            if (documentAuthorityForUri(it) == null) releasePersistedUriGrant(it, modes)
        }
        true
    }


    internal fun acceptOpenedIntake(
        intakeId: Long,
        path: String,
        authority: String,
        fileGeneration: String,
        nativeAuthority: String,
    ): Boolean {
        val value = authority.trim()
        if (intakeId <= 0L || path.isBlank()) return false
        val bound = synchronized(intakeQueueLock) {
            val request = pendingIntake ?: return false
            val existing = request.documentAuthority?.trim().orEmpty()
            if (request.id != intakeId || request.transient || request.path != path ||
                value.isBlank() || request.deliveredFileGeneration != fileGeneration || !isFileGeneration(fileGeneration) ||
                existing != nativeAuthority.trim()
            ) return false
            val accepted = synchronized(saveEventLock) {
                val previous = prefs.safeString(RapierState.CURRENT_AUTHORITY)
                val published = request.writable && bindDocumentAuthority(path, value, fileGeneration)
                if (!published) clearCurrentDocumentBinding(previous)
                published
            }
            val retained = request.copy(
                documentAuthority = if (accepted) value else request.documentAuthority,
                grantBaselineModes = request.uri?.let(::persistedUriModes) ?: request.grantBaselineModes,
                releaseGrantModesOnAbandon = 0,
            )
            val retainedPersisted = persistPendingIntake(retained)
            if (accepted || retainedPersisted) pendingIntake = retained
            accepted
        }
        watchBoundDocument()
        return bound
    }

    private fun providerInput(uri: Uri): InputStream? = ProviderIO.shared.input { activity.contentResolver.openInputStream(uri) }
    private fun providerType(uri: Uri): String? = ProviderIO.shared.call { activity.contentResolver.getType(uri) }

    private fun queryDisplayName(uri: Uri): String? {
        return try {
            ProviderIO.shared.call { activity.contentResolver.query(
                uri,
                arrayOf(android.provider.OpenableColumns.DISPLAY_NAME),
                null,
                null,
                null,
            )?.use { c ->
                val ix = c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
                if (ix >= 0 && c.moveToFirst()) c.getString(ix) else null
            } }
        } catch (error: ProviderUnavailableException) { throw error }
        catch (_: Throwable) { null }
    }

    private val privateIntakeRoots: Set<String> by lazy {
        buildSet {
            val tmpCanonical = System.getProperty("java.io.tmpdir")?.let {
                runCatching { File(it).canonicalPath.trimEnd(File.separatorChar) }.getOrNull()
            }
            val candidates = buildList {
                add(activity.filesDir)
                add(activity.cacheDir)
                add(activity.noBackupFilesDir)
                add(activity.codeCacheDir)
                activity.filesDir.parentFile?.let { parent ->
                    add(File(parent, "shared_prefs"))
                    add(File(parent, "databases"))
                    add(File(parent, "app_webview"))
                    val parentCanonical = runCatching { parent.canonicalPath.trimEnd(File.separatorChar) }.getOrNull()
                    if (parentCanonical != null && parentCanonical != tmpCanonical) add(parent)
                }
                activity.applicationInfo?.dataDir?.let { add(File(it)) }
                runCatching { activity.createDeviceProtectedStorageContext().dataDir }.getOrNull()?.let(::add)
            }
            for (dir in candidates) {
                val raw = dir.absolutePath.trimEnd(File.separatorChar)
                if (raw.isNotEmpty() && raw != tmpCanonical) add(raw)
                val canonical = runCatching { dir.canonicalPath.trimEnd(File.separatorChar) }.getOrNull()
                if (!canonical.isNullOrEmpty() && canonical != tmpCanonical) add(canonical)
            }
        }
    }

    internal fun requireExternalIntakeUri(uri: Uri) {
        val authority = uri.authority ?: return
        if (authority.equals("${activity.packageName}.fileprovider", ignoreCase = true)) {
            throw SecurityException("Internal FileProvider URI rejected")
        }
    }

    private fun isNotesDocumentsAuthority(uri: Uri): Boolean {
        if (activity.isWatercolorApp) return false
        val authority = uri.authority ?: return false
        return authority.equals("${activity.packageName}.documents", ignoreCase = true)
    }

    private fun isAllowedNotesDocumentPath(canonicalPath: String): Boolean {
        if (activity.isWatercolorApp) return false
        val root = runCatching { notesDirectory(activity).canonicalPath.trimEnd(File.separatorChar) }.getOrNull() ?: return false
        val prefix = "$root${File.separator}"
        if (!canonicalPath.startsWith(prefix)) return false
        val relative = canonicalPath.removePrefix(prefix)
        if (relative.isEmpty()) return false
        val parts = relative.split(File.separatorChar)
        if (parts.any { it.isEmpty() || it.startsWith(".") }) return false
        return parts.first() !in setOf("notes.json", "rapier-backup.json", "history", "thumbs", "imports")
    }

    private fun verifyExternalInputStream(uri: Uri, stream: InputStream) {
        if (stream !is FileInputStream) return
        val target = runCatching {
            ParcelFileDescriptor.dup(stream.fd).use { dup -> Os.readlink("/proc/self/fd/${dup.fd}") }
        }.getOrNull()?.removeSuffix(" (deleted)") ?: return
        if (!target.startsWith("/")) return
        val normalized = target.trimEnd(File.separatorChar)
        val canonical = runCatching { File(target).canonicalPath.trimEnd(File.separatorChar) }.getOrDefault(normalized)
        val insidePrivate = privateIntakeRoots.any { root ->
            normalized == root || normalized.startsWith("$root${File.separator}") ||
                canonical == root || canonical.startsWith("$root${File.separator}")
        }
        if (insidePrivate && !(isNotesDocumentsAuthority(uri) && isAllowedNotesDocumentPath(canonical))) {
            throw SecurityException("Private app storage descriptor rejected")
        }
    }

    private fun queryExternalDisplayName(uri: Uri, io: ProviderIO): String? {
        requireExternalIntakeUri(uri)
        return try {
            io.call {
                activity.contentResolver.query(
                    uri,
                    arrayOf(android.provider.OpenableColumns.DISPLAY_NAME),
                    null,
                    null,
                    null,
                )?.use { c ->
                    val ix = c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
                    if (ix >= 0 && c.moveToFirst()) c.getString(ix) else null
                }
            }
        } catch (error: ProviderUnavailableException) { throw error }
        catch (error: SecurityException) { throw error }
        catch (_: Throwable) { null }
    }

    private fun queryExternalType(uri: Uri, io: ProviderIO): String? {
        requireExternalIntakeUri(uri)
        return try {
            io.call { activity.contentResolver.getType(uri) }
        } catch (error: ProviderUnavailableException) { throw error }
        catch (error: SecurityException) { throw error }
        catch (_: Throwable) { null }
    }

    internal fun externalProviderInput(uri: Uri, io: ProviderIO = ProviderIO.shared): InputStream? {
        requireExternalIntakeUri(uri)
        return io.input {
            val stream = activity.contentResolver.openInputStream(uri) ?: return@input null
            try {
                verifyExternalInputStream(uri, stream)
                stream
            } catch (error: Throwable) {
                runCatching { stream.close() }
                throw error
            }
        }
    }

    internal fun sharedInputsFromIntent(intent: Intent, io: ProviderIO = ProviderIO.shared): List<NativeShareInbox.Input> =
        sharedNoteInputs(
            intent = intent,
            resolver = activity.contentResolver,
            queryName = { uri -> queryExternalDisplayName(uri, io) },
            resolveType = { uri -> queryExternalType(uri, io) },
            openStream = { uri -> externalProviderInput(uri, io) },
        )

    internal fun viewedJpegXlFromUri(uri: Uri, type: String?, io: ProviderIO = ProviderIO.shared): NativeShareInbox.Input? {
        requireExternalIntakeUri(uri)
        return viewedJpegXlInput(
            uri = uri,
            type = type,
            resolver = activity.contentResolver,
            queryName = { target -> queryExternalDisplayName(target, io) },
            resolveType = { target -> queryExternalType(target, io) },
            openStream = { target -> externalProviderInput(target, io) },
        )
    }

    private fun destinationNameForUri(uri: Uri): String {
        val name = queryDisplayName(uri) ?: return ""
        return name.takeIf(::isDestinationNameAdmissible).orEmpty()
    }

    private fun isDestinationNameAdmissible(name: String): Boolean =
        name.isNotBlank() && name.length <= MAX_DOCUMENT_NAME_CHARS &&
            !INVALID_FILENAME_REGEX.containsMatchIn(name)

    internal fun hasPendingDocumentIntake(): Boolean = synchronized(intakeQueueLock) {
        intakePreparing || pendingIntake != null || queuedIntakes.isNotEmpty()
    }

    internal fun clearDocumentIntakePayload(requestedId: Long) {
        val intakeId = synchronized(intakeQueueLock) {
            val request = pendingIntake
            when {
                request == null -> if (requestedId == 0L && preparingIntakes.pollFirst() != null) 0L else null
                requestedId < 0L || requestedId != 0L && request.id != requestedId -> null
                !releaseAbandonedIntake(request) -> null
                else -> {
                    pendingIntake = null
                    pendingIntakeError = null
                    request.id
                }
            }
        } ?: return
        if (intakeId == 0L) {
            advanceIntakeQueue()
            return
        }
        if (activeIntakeId == intakeId || deliveredIntakeIdForSession == intakeId) {
            supersedeActiveIntake()
            intakeDeliveryGeneration.incrementAndGet()
            if (activeIntakeId == intakeId) {
                activeIntakeId = 0L
                activeIntakeGeneration = -1L
            }
            if (deliveredIntakeIdForSession == intakeId) deliveredIntakeIdForSession = 0L
        }
        advanceIntakeQueue()
    }


    private fun sanitizeFilename(name: String): String {
        val cleaned = name
            .replace(INVALID_FILENAME_REGEX, "_")
            .trim()
            .trim('.')
            .ifBlank { "document.md" }
        if (cleaned.toByteArray(Charsets.UTF_8).size <= MAX_FILENAME_UTF8_BYTES) return cleaned

        val dot = cleaned.lastIndexOf('.')
        val candidateExtension = if (dot > 0) cleaned.substring(dot) else ""
        val extension = candidateExtension.takeIf {
            it.toByteArray(Charsets.UTF_8).size <= MAX_EXTENSION_UTF8_BYTES
        }.orEmpty()
        val stemSource = if (extension.isEmpty()) cleaned else cleaned.substring(0, dot)
        val stemBudget = MAX_FILENAME_UTF8_BYTES - extension.toByteArray(Charsets.UTF_8).size
        val stem = utf8Prefix(stemSource, stemBudget).trim().trim('.').ifBlank {
            utf8Prefix("document", stemBudget)
        }
        return stem + extension
    }

    private fun utf8Prefix(value: String, maxBytes: Int): String {
        val out = StringBuilder()
        var bytes = 0
        var index = 0
        while (index < value.length) {
            val codePoint = value.codePointAt(index)
            val encoded = String(Character.toChars(codePoint)).toByteArray(Charsets.UTF_8).size
            if (bytes + encoded > maxBytes) break
            out.appendCodePoint(codePoint)
            bytes += encoded
            index += Character.charCount(codePoint)
        }
        return out.toString()
    }

    internal fun resolveDocumentMime(name: String, requestedMime: String): String {
        val trimmed = requestedMime.trim().lowercase(Locale.ROOT)
        val ext = name.substringAfterLast('.', "").lowercase(Locale.ROOT)
        if (ext.isNotEmpty() && ext != name.lowercase(Locale.ROOT)) {
            val systemMime = runCatching {
                val cls = Class.forName("android.webkit.MimeTypeMap")
                val singleton = cls.getMethod("getSingleton").invoke(null)
                cls.getMethod("getMimeTypeFromExtension", String::class.java).invoke(singleton, ext) as? String
            }.getOrNull()?.trim()?.lowercase(Locale.ROOT)
            val fallbackMime = when (ext) {
                "patch", "diff" -> "text/x-diff"
                "md", "markdown", "mdown" -> "text/markdown"
                "txt", "text", "log" -> "text/plain"
                else -> null
            }
            val canonical = systemMime ?: fallbackMime
            if (canonical != null && (trimmed.isBlank() || trimmed == "application/octet-stream" ||
                    (ext in setOf("patch", "diff") && trimmed != canonical))) {
                return canonical
            }
        }
        return trimmed.ifBlank { "application/octet-stream" }
    }

    internal fun classifySaveErrorMessage(message: String?): String {
        val text = message.orEmpty().lowercase(Locale.ROOT)
        return when {
            "changed outside" in text || "provider changed" in text -> "external_file_changed"
            "verified" in text -> "save_verification_failed"
            "no space" in text || "enospc" in text || "edquot" in text || "disk full" in text -> "disk_full"
            "read-only" in text || "eacces" in text || "erofs" in text || "permission" in text ||
                "durable write access" in text -> "read_only"
            "enoent" in text || "not found" in text || "no longer available" in text ||
                "could not be read before overwrite" in text || "returned no descriptor" in text -> "file_missing"
            else -> "native_save_failed"
        }
    }

    internal fun classifySaveErrorCode(primary: Throwable?, secondary: Throwable? = null): String {
        val chain = buildList {
            fun collect(root: Throwable?) {
                var cur = root
                var depth = 0
                while (cur != null && depth++ < 8) {
                    add(cur)
                    cur.suppressed.forEach(::add)
                    cur = cur.cause
                }
            }
            collect(primary)
            if (secondary !== primary) collect(secondary)
        }
        for (err in chain) {
            if (err is ProviderChangedException) return "external_file_changed"
            if (err is UnverifiedSaveException) return "save_verification_failed"
        }
        for (err in chain) {
            if (err is SecurityException) return "read_only"
            if (err.javaClass.name == "android.system.ErrnoException") {
                val code = runCatching {
                    val errno = err.javaClass.getField("errno").getInt(err)
                    val os = Class.forName("android.system.OsConstants")
                    fun constVal(field: String) = os.getField(field).getInt(null)
                    when (errno) {
                        constVal("ENOSPC"), constVal("EDQUOT") -> "disk_full"
                        constVal("EACCES"), constVal("EROFS"), constVal("EPERM") -> "read_only"
                        constVal("ENOENT") -> "file_missing"
                        else -> null
                    }
                }.getOrNull()
                if (code != null) return code
            }
            if (err is FileNotFoundException || err is ProviderUnavailableException) {
                val msg = classifySaveErrorMessage(err.message)
                return if (msg != "native_save_failed") msg else "file_missing"
            }
            val byMsg = classifySaveErrorMessage(err.message)
            if (byMsg != "native_save_failed") return byMsg
        }
        return "native_save_failed"
    }

    private fun shareMime(mime: String, name: String): String {
        val m = mime.trim().lowercase(Locale.ROOT)
        if (m == "text/markdown") return "text/plain"
        if (m.startsWith("text/")) return m
        return when (name.substringAfterLast('.', "").lowercase(Locale.ROOT)) {
            "md", "markdown", "mdown", "txt", "text", "log" -> "text/plain"
            "patch", "diff" -> "text/x-diff"
            else -> if (m.isNotBlank() && m != "application/octet-stream") m else "text/plain"
        }
    }

    private fun isTextMime(mime: String): Boolean =
        mime.startsWith("text/") || mime in SHAREABLE_TEXT_MIMES

    internal fun prepareDurableUriAccess(uri: Uri, grantedFlags: Int): DurableUriAccess {
        val before = persistedUriModes(uri)
        val offered = grantedFlags and URI_PERMISSION_MODES
        val persistable = grantedFlags and Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION != 0
        if (persistable && offered != 0 && offered and before.inv() != 0) {
            try { activity.contentResolver.takePersistableUriPermission(uri, offered) }
            catch (_: Throwable) {   }
        }
        val after = persistedUriModes(uri)
        return DurableUriAccess(
            readable = after and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0,
            writable = after and URI_PERMISSION_MODES == URI_PERMISSION_MODES,
            acquiredModes = after and before.inv() and URI_PERMISSION_MODES,
        )
    }

    internal fun persistedUriModes(uri: Uri): Int {
        val permission = activity.contentResolver.persistedUriPermissions.firstOrNull { it.uri == uri }
        return (if (permission?.isReadPermission == true) Intent.FLAG_GRANT_READ_URI_PERMISSION else 0) or
            (if (permission?.isWritePermission == true) Intent.FLAG_GRANT_WRITE_URI_PERMISSION else 0)
    }

    internal fun hasDurableUriAccess(uri: Uri): Boolean =
        uri.scheme == "content" &&
            (persistedUriModes(uri) and URI_PERMISSION_MODES) == URI_PERMISSION_MODES

    internal fun releasePersistedUriGrant(uri: Uri, modes: Int = URI_PERMISSION_MODES) {
        val release = modes and URI_PERMISSION_MODES
        if (uri.scheme != "content" || release == 0) return
        try { activity.contentResolver.releasePersistableUriPermission(uri, release) } catch (_: Throwable) {}
    }

    fun documentAuthorityForUri(uri: Uri): String? = synchronized(saveEventLock) {
        if (uri.scheme != "content") return@synchronized null
        prefs.safeString(uriAuthorityKey(uri.toString()))
    }

    fun documentUriForAuthority(authority: String): Uri? = synchronized(saveEventLock) {
        val value = authority.trim()
        if (value.isBlank()) return@synchronized null
        val stored = prefs.safeString(authorityKey(value)) ?: return@synchronized null
        runCatching { Uri.parse(stored) }.getOrNull()?.takeIf { it.scheme == "content" }
    }

    fun bindDocumentAuthority(
        uriString: String,
        authority: String,
        fileGeneration: String,
    ): Boolean = persistDocumentBinding(uriString, authority, fileGeneration, null)

    fun bindSavedDocument(
        uriString: String,
        authority: String,
        fileGeneration: String,
        name: String,
    ): Boolean = persistDocumentBinding(uriString, authority, fileGeneration, name)

    private fun persistDocumentBinding(
        uriString: String,
        authority: String,
        fileGeneration: String,
        recentName: String?,
    ): Boolean = synchronized(saveEventLock) {
        val value = authority.trim()
        if (value.isBlank() || uriString.isBlank() || !isFileGeneration(fileGeneration)) return@synchronized false
        val uri = runCatching { Uri.parse(uriString) }.getOrNull() ?: return@synchronized false
        if (uri.scheme != "content") return@synchronized false
        if (!hasDurableUriAccess(uri)) return@synchronized false
        val canonicalUri = uri.toString()
        val previousUri = prefs.safeString(authorityKey(value))
        val displacedAuthority = prefs.safeString(uriAuthorityKey(canonicalUri))
        val changes = LinkedHashMap<String, String?>()
        if (!previousUri.isNullOrBlank() && previousUri != canonicalUri &&
            prefs.safeString(uriAuthorityKey(previousUri)) == value
        ) {
            changes[uriAuthorityKey(previousUri)] = null
        }
        if (!displacedAuthority.isNullOrBlank() && displacedAuthority != value &&
            prefs.safeString(authorityKey(displacedAuthority)) == canonicalUri
        ) {
            changes[authorityKey(displacedAuthority)] = null
            changes[authorityGenerationKey(displacedAuthority)] = null
        }
        val recentUpdate = recentName?.takeIf { it.isNotBlank() }
            ?.let { updatedRecents(it, canonicalUri, value) }
        if (recentUpdate != null) {
            changes[RapierState.RECENTS] = recentUpdate.records.toString()
        }
        changes[authorityKey(value)] = canonicalUri
        changes[uriAuthorityKey(canonicalUri)] = value
        changes[authorityGenerationKey(value)] = fileGeneration
        changes[RapierState.CURRENT_AUTHORITY] = value
        val previous = changes.keys.associateWith { prefs.safeString(it) }
        val edit = prefs.edit()
        changes.forEach { (key, next) ->
            if (next == null) edit.remove(key) else edit.putString(key, next)
        }
        if (!runCatching { edit.commit() }.getOrDefault(false)) {
            val restore = prefs.edit()
            previous.forEach { (key, old) ->
                if (old == null) restore.remove(key) else restore.putString(key, old)
            }
            if (!runCatching { restore.commit() }.getOrDefault(false)) {
                Log.w("RapierDocuments", "could not retain previous document binding")
            }
            return@synchronized false
        }
        recentUpdate?.let { update ->
            (update.evictedAuthorities - value).forEach { evicted ->
                runCatching { releaseDocumentAuthority(evicted) }.onFailure { error ->
                    Log.w("RapierDocuments", "bound-document cleanup failed (${error.javaClass.simpleName})")
                }
            }
            (update.evictedPaths - canonicalUri).forEach { evicted ->
                runCatching { releaseUnboundRecent(evicted) }.onFailure { error ->
                    Log.w("RapierDocuments", "recent-file grant cleanup failed (${error.javaClass.simpleName})")
                }
            }
        }
        true
    }

    fun currentDocumentBinding(): JSONObject = synchronized(saveEventLock) {
        val authority = prefs.safeString(RapierState.CURRENT_AUTHORITY)?.trim().orEmpty()
        if (authority.isBlank()) return@synchronized JSONObject().put("currentFileBound", false)
        val uri = documentUriForAuthority(authority)
        val generation = prefs.safeString(authorityGenerationKey(authority)).orEmpty()
        val durable = uri?.let(::hasDurableUriAccess) == true
        if (!durable || !isFileGeneration(generation)) {
            clearCurrentDocumentBinding(authority)
            return@synchronized JSONObject().put("currentFileBound", false)
        }
        JSONObject()
            .put("currentFileBound", true)
            .put("currentFileAuthority", authority)
            .put("currentFileGeneration", generation)
    }

    private fun clearCurrentDocumentBinding(authority: String? = null) {
        synchronized(saveEventLock) {
            if (authority != null && prefs.safeString(RapierState.CURRENT_AUTHORITY) != authority) return
            prefs.edit().remove(RapierState.CURRENT_AUTHORITY).commit()
        }
    }

    fun detachCurrentDocument(authority: String) {
        clearCurrentDocumentBinding(authority.trim().ifBlank { null })
        watchBoundDocument()
    }

    fun forgetDocumentAuthority(authority: String): Uri? = synchronized(saveEventLock) {
        val value = authority.trim()
        if (value.isBlank()) return@synchronized null
        val stored = prefs.safeString(authorityKey(value))
        val edit = prefs.edit()
            .remove(authorityKey(value))
            .remove(authorityGenerationKey(value))
        if (prefs.safeString(RapierState.CURRENT_AUTHORITY) == value) {
            edit.remove(RapierState.CURRENT_AUTHORITY)
        }
        if (!stored.isNullOrBlank() && prefs.safeString(uriAuthorityKey(stored)) == value) {
            edit.remove(uriAuthorityKey(stored))
        }
        if (!edit.commit()) return@synchronized null
        stored?.let { runCatching { Uri.parse(it) }.getOrNull() }
    }

    fun releaseDocumentAuthority(authority: String) {
        val uri = forgetDocumentAuthority(authority) ?: return
        releasePersistedUriGrant(uri)
    }

    fun releaseUnboundRecent(path: String) {
        val uri = runCatching { Uri.parse(path) }.getOrNull() ?: return
        if (uri.scheme != "content" || documentAuthorityForUri(uri) != null) return
        releasePersistedUriGrant(uri, persistedUriModes(uri))
    }

    private fun authorityKey(authority: String) = "authority:$authority"

    private fun authorityGenerationKey(authority: String) = "authority-generation:$authority"

    private fun uriAuthorityKey(uri: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(uri.toByteArray(Charsets.UTF_8))
            .toHex()
        return "uri-authority:$digest"
    }

    internal fun noteOwnWrite() {
        ownWriteUntil = android.os.SystemClock.elapsedRealtime() + OWN_WRITE_QUIET_MS
    }

    internal fun queueBoundRead(authority: String): JSONObject {
        if (destroyed) return JSONObject().put("started", false)
        val value = authority.trim()
        if (value.isBlank()) return JSONObject().put("started", false)
        val uri = documentUriForAuthority(value) ?: return JSONObject().put("started", false)
        val modes = persistedUriModes(uri)
        if (modes and Intent.FLAG_GRANT_READ_URI_PERMISSION == 0) {
            return JSONObject().put("started", false)
        }
        discardInFlightRead()
        val name = (queryDisplayName(uri) ?: uri.lastPathSegment ?: "opened.md")
            .take(MAX_DOCUMENT_NAME_CHARS)
        val request = NativeIntake(
            id = nextIntakeId(),
            name = name.ifBlank { "opened.md" },
            path = uri.toString(),
            uri = uri,
            documentAuthority = value,
            purpose = "read-current",
            writable = modes and Intent.FLAG_GRANT_WRITE_URI_PERMISSION != 0,
            transient = false,
            releaseGrantModesOnAbandon = 0,
        )
        synchronized(intakeQueueLock) {
            val live = pendingIntake
            if (live != null && live.purpose != "read-current") parkedIntake = live
            pendingIntakeError = null
            pendingIntake = request
        }
        supersedeActiveIntake()
        dispatchPendingIntake()
        return JSONObject().put("started", true)
    }

    internal fun inspectExternalChange(authority: String): JSONObject {
        val value = authority.trim()
        val quiet = android.os.SystemClock.elapsedRealtime() < ownWriteUntil
        val uri = if (value.isBlank()) null else documentUriForAuthority(value)
        val expected = if (value.isBlank()) "" else prefs.safeString(authorityGenerationKey(value)).orEmpty()
        if (uri == null) {
            val kind = ExternalFileChange.classify(
                selfWrite = quiet,
                present = false,
                readable = false,
                expectedGeneration = "",
                observedGeneration = "",
                bound = false,
            )
            return JSONObject().put("status", kind.name.lowercase())
        }
        val look = lookAtTarget(uri)
        val kind = ExternalFileChange.classify(
            selfWrite = quiet,
            present = look.presence != TargetPresence.ABSENT,
            readable = look.presence == TargetPresence.READABLE,
            expectedGeneration = expected,
            observedGeneration = look.generation,
        )
        val out = JSONObject().put("status", kind.name.lowercase())
        if (kind == ExternalChange.CHANGED) out.put("fileGeneration", look.generation)
        return out
    }

    internal fun watchBoundDocument() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            activity.runOnUiThread { watchBoundDocument() }
            return
        }
        if (destroyed) return
        val binding = currentDocumentBinding()
        val authority = binding.optString("currentFileAuthority")
        val uri = authority.takeIf { it.isNotBlank() }?.let(::documentUriForAuthority)
        if (uri == observedUri && boundObserver != null) return
        stopWatchingBoundDocument()
        if (uri == null) return
        val observer = object : ContentObserver(watchHandler) {
            override fun onChange(selfChange: Boolean) = scheduleExternalCheck()
            override fun onChange(selfChange: Boolean, uri: Uri?) = scheduleExternalCheck()
        }
        try {
            activity.contentResolver.registerContentObserver(uri, false, observer)
            boundObserver = observer
            observedUri = uri
        } catch (_: Throwable) {}
    }

    private fun scheduleExternalCheck() {
        watchHandler.removeCallbacks(watchRunnable)
        watchHandler.postDelayed(watchRunnable, 200L)
    }

    private fun stopWatchingBoundDocument() {
        boundObserver?.let { observer ->
            runCatching { activity.contentResolver.unregisterContentObserver(observer) }
        }
        boundObserver = null
        observedUri = null
        watchHandler.removeCallbacks(watchRunnable)
    }

    private fun discardInFlightRead() {
        val reading = synchronized(intakeQueueLock) {
            val request = pendingIntake?.takeIf { it.purpose == "read-current" } ?: return
            pendingIntake = parkedIntake
            parkedIntake = null
            request
        }
        reading.stagedFile?.delete()
        supersedeActiveIntake()
    }

    private enum class TargetPresence { ABSENT, UNREADABLE, READABLE }

    private data class TargetLook(val presence: TargetPresence, val generation: String)

    private fun lookAtTarget(uri: Uri): TargetLook {
        return try {
            val input = providerInput(uri)
                ?: return TargetLook(TargetPresence.UNREADABLE, "")
            val seen = fingerprint(input, MAX_DOCUMENT_BYTES)
                ?: return TargetLook(TargetPresence.UNREADABLE, "")
            TargetLook(TargetPresence.READABLE, fileGeneration(seen.length, seen.digest))
        } catch (_: FileNotFoundException) {
            TargetLook(TargetPresence.ABSENT, "")
        } catch (_: Throwable) {
            TargetLook(TargetPresence.UNREADABLE, "")
        }
    }

    fun execute(
        action: () -> org.json.JSONObject,
        onSuccess: (org.json.JSONObject) -> Unit,
        onFailure: (Throwable) -> Unit,
    ) {
        if (destroyed) {
            onFailure(IllegalStateException("native document owner is closing"))
            return
        }
        ioExecutor.execute {
            runCatching(action).onSuccess(onSuccess).onFailure(onFailure)
        }
    }

    fun destroy() {
        destroyed = true
        stopWatchingBoundDocument()
        detachRendererIntake()
        intakeExecutor.shutdownNow()
        runCatching { discardRendererTransfer() }
        ioExecutor.execute { if (nativeRecovery.isInitialized()) nativeRecovery.value.close() }
    }

    private class ProviderChangedException : Exception("document changed outside Rapier")
    private class SaveCancelledException : Exception("save was canceled")
    private class RecoveryPendingException : Exception("save recovery is pending")
    private class UnverifiedSaveException(message: String, cause: Throwable? = null) : Exception(message, cause)

    private class PdfTextImportException(message: String) : Exception(message)
    private class NativeIntakeException(message: String) : Exception(message)
    private class NativeIntakeSupersededException : Exception()
    private class NativeIntakeLimitException : Exception()

    companion object {
        private val processIo = Executors.newSingleThreadExecutor { runnable ->
            Thread(runnable, "RapierHostIO").apply { isDaemon = true }
        }
        private val saveEventLock = Any()
        private var activeSave: ActiveSave? = null
        private val cancelledTransferRequests = LinkedHashSet<String>()
        private val pendingSaveEvents = LinkedHashMap<String, String>()
        private var pendingSaveEventStoreHydrated = false
        private var pendingSaveEventStoreReadable = true

        private const val MAX_PENDING_SAVE_EVENTS = 8
        private const val MAX_CANCELLED_TRANSFER_REQUESTS = 128
        private const val PENDING_SAVE_PICKER = "pending_save_picker"
        private const val MAX_PENDING_SAVE_EVENTS_JSON_CHARS = 64 * 1024
        private const val MAX_REQUEST_ID_CHARS = 160
        private const val MAX_SAVE_EVENT_MESSAGE_CHARS = 4 * 1024
        private const val MAX_SAVE_INLINE_PENDING_BYTES = 11 * 1024
        private const val MAX_SAVE_TERMINAL_BYTES = 32 * 1024
        private const val SAVE_TERMINAL_FOOTER_BYTES = 44L
        private const val SAVE_TERMINAL_MAGIC = 0x52505445524d3031L
        private const val IO_CHUNK_BYTES = NativeDocumentFrames.CHUNK
        private const val NATIVE_INTAKE_ACK_SECONDS = 15L
        private const val NATIVE_INTAKE_POST_SECONDS = 5L
        private const val MAX_DOCUMENT_BYTES = 64L * 1024L * 1024L
        private const val MAX_IMPORTED_FILE_BYTES = 25L * 1024L * 1024L
        private const val MAX_WATER_VIDEO_BYTES = 64L * 1024L * 1024L
        private const val MAX_DOCUMENT_NAME_CHARS = 512
        private const val MAX_PDF_PAGES = 4096
        private const val PDF_TEXT_OUTPUT_CHARS = 64 * 1024
        private const val PDF_IMPORT_CANCEL_CHECK_CHARS = 16 * 1024
        private const val PDF_TEXT_EXTENSION_VERSION = 13
        private const val PDF_HEADER_SCAN_BYTES = 1024
        private const val INTAKE_STAGE_DIRECTORY = "intake"
        private const val STAGING_TTL_MS = 24L * 60L * 60L * 1000L
        private const val PERSISTED_TIMESTAMP_SKEW_MS = 5L * 60L * 1000L
        private const val RECOVERY_ACTION_RESTORE_ROLLBACK = "restoreRollback"
        private const val URI_PERMISSION_MODES = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        private const val HOST_AUTHORITY_MAX_CHARS = 256
        private val INTAKE_BODY_STAGE_REGEX = Regex("(?:pdf-[1-9][0-9]*\\.md|intake-[1-9][0-9]*\\.body)")
        private val INTAKE_STAGE_REGEX = Regex("intake-[1-9][0-9]*\\.body(?:\\.tmp)?")
        private val PDF_STAGE_REGEX = Regex("pdf-[1-9][0-9]*\\.(source|source\\.tmp|md|md\\.tmp)")
        private val PDF_SUFFIX_REGEX = Regex("\\.pdf$", RegexOption.IGNORE_CASE)
        private val IMPORT_SUFFIX_REGEX = Regex("\\.(docx|pdf|textpack|zip)$", RegexOption.IGNORE_CASE)
        private val IMPORT_MIMES = setOf("application/pdf", "application/zip", "application/x-zip-compressed",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
        private val RASTER_MIMES = setOf("image/png", "image/jpeg", "image/webp", "image/jxl", "image/svg+xml",
            "image/gif", "image/avif", "image/heic", "image/heif", "image/openraster")
        private val RASTER_SUFFIX_REGEX = Regex("\\.(png|jpe?g|webp|jxl|svg|gif|avif|hei[cf]|ora)$", RegexOption.IGNORE_CASE)
        private val PDF_STAGE_SUFFIXES = arrayOf("source", "source.tmp", "md", "md.tmp")
        private val PDF_HEADER = "%PDF-".toByteArray(Charsets.US_ASCII)
        private val PDF_CHUNK_SEPARATOR = "\n".toByteArray(Charsets.UTF_8)
        private val PDF_PAGE_SEPARATOR = "\n\n".toByteArray(Charsets.UTF_8)
        private val EMPTY_BYTES = ByteArray(0)
        private const val HOST_MIME_MAX_CHARS = 128
        private const val HOST_UI_TIMEOUT_SECONDS = 10L
        private const val MAX_SHARE_TEXT_BYTES = 64L * 1024L
        private const val MAX_FILENAME_UTF8_BYTES = 240
        private const val MAX_EXTENSION_UTF8_BYTES = 32
        private const val RECOVERY_RETRY_MIN_AGE_MS = 5_000L
        private const val PROVIDER_VERIFY_RETRY_MS = 250L
        private const val OWN_WRITE_QUIET_MS = 1_500L
        private val SAVE_PURPOSES = setOf("saveAs", "saveInPlace", "export")
        private val TRANSFER_PURPOSES = SAVE_PURPOSES + setOf("share", "waterVideo")
        private val TRANSFER_FILE_REGEX = Regex("rapier-[A-Za-z0-9._-]+\\.part")
        private val ROLLBACK_FILE_REGEX = Regex("rapier-rollback-[A-Za-z0-9._-]+\\.part")
        private val INVALID_FILENAME_REGEX = Regex(
            "[\\\\/:*?\"<>|\\u0000-\\u001F\\u007F\\u200E-\\u200F\\u202A-\\u202E\\u2066-\\u2069]+",
        )
        private val ADMISSIBLE_SAVE_ERROR_CODES = setOf(
            "read_only",
            "read_only_folder",
            "file_missing",
            "disk_full",
            "external_file_changed",
            "save_verification_failed",
            "native_save_failed",
        )
        private val SHAREABLE_TEXT_MIMES = setOf(
            "application/json",
            "application/xml",
            "application/xhtml+xml",
            "application/javascript",
        )
    }
}
