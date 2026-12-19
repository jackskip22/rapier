package app.rapier

import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONObject

internal class RapierStorage(
    private val activity: MainActivity,
    private val documents: RapierDocuments,
    private val notes: NativeNotesSession,
    private val backup: RapierAndroidBackup,
    private val inbox: NativeShareInbox,
    private val syncBusy: () -> Boolean,
) {
    private val io = Executors.newSingleThreadExecutor { job -> Thread(job, "RapierStorage").apply { isDaemon = true } }
    private val gate = StorageOperationGate()
    private lateinit var cleaner: RapierStorageCleaner

    init {
        cleaner = RapierStorageCleaner(
            blocked = { blocked() },
            reclaimDocuments = { awaitDocuments() },
            reclaimNotes = { awaitNotes() },
            reclaimShares = { inbox.reclaimAcknowledged(cancelled = { cleaner.cancel }) },
        )
    }

    fun cancel() {
        if (gate.cancel() == 2) cleaner.cancel = true
    }

    fun close() {
        if (gate.close() == 2) cleaner.cancel = true
        io.shutdown()
    }

    fun report(reply: (Result<JSONObject>) -> Unit) {
        if (gate.isClosed()) { reply(Result.failure(IllegalStateException("storage closed"))); return }
        try {
            io.execute {
                val token = gate.beginReport()
                if (token == null) { deliver(reply, Result.failure(IllegalStateException("storage closed"))); return@execute }
                try { deliver(reply, runCatching { measure(token) }) }
                finally { gate.endReport(token) }
            }
        } catch (error: RejectedExecutionException) { reply(Result.failure(error)) }
    }

    fun clear(reply: (Result<JSONObject>) -> Unit) {
        if (gate.isClosed()) { reply(Result.failure(IllegalStateException("storage closed"))); return }
        val token = gate.admitClear()
        if (token == null) { reply(Result.success(outcomeJson(RapierStorageAccount.Outcome(refused = "running")))); return }
        try {
            io.execute {
                try {
                    if (!gate.beginAdmittedClear(token)) deliver(reply, Result.failure(IllegalStateException("storage closed")))
                    else deliver(reply, runCatching { clearNow(token) })
                } finally { gate.endClear(token) }
            }
        } catch (error: RejectedExecutionException) {
            gate.endClear(token)
            reply(Result.failure(error))
        }
    }

    private fun deliver(reply: (Result<JSONObject>) -> Unit, result: Result<JSONObject>) {
        if (!gate.isClosed()) reply(result)
    }

    private fun blocked(): String? = when {
        notes.recording() -> "recording"
        documents.storageBusy() -> "documents"
        notes.storageBlocked() || notes.writersBusy() -> "notes"
        syncBusy() -> "sync"
        runCatching { backup.busy() }.getOrDefault(true) -> "backup"
        else -> null
    }

    private fun measure(token: Int): JSONObject {
        val cancelled = { gate.reportCancelled(token) }
        val now = System.currentTimeMillis()
        val guard = documents.transferGuard()
        val tally = RapierStorageAccount.measure(
            files = activity.filesDir,
            cache = activity.cacheDir,
            noBackup = activity.noBackupFilesDir,
            preferences = File(activity.applicationInfo.dataDir, "shared_prefs/${RapierState.STORE}.xml"),
            now = now,
            processStarted = notes.abandonedCutoff(),
            protectedTransfers = if (guard.second) guard.first else emptySet(),
            transfersReadable = guard.second,
            noteTempsOpen = notes.abandonedTempsOpen(),
            cancelled = cancelled,
        )
        val scan = inbox.scanExpired(
            now = now,
            maxEntries = RapierStorageAccount.MAX_ENTRIES,
            maxDepth = RapierStorageAccount.MAX_DEPTH,
            entriesUsed = tally.entries,
            baseDepth = 1,
            cancelled = cancelled,
        )
        if (scan.errors > 0) tally.errors += scan.errors
        if (scan.incomplete || scan.errors > 0 || cancelled()) tally.incomplete = true
        else RapierStorageAccount.moveExpiredShares(tally, scan.bytes)
        val buckets = JSONObject()
        for (name in RapierStorageAccount.BUCKETS) buckets.put(name, tally.buckets[name] ?: 0L)
        val incomplete = tally.incomplete || tally.errors > 0
        return JSONObject()
            .put("complete", !incomplete)
            .put("incomplete", incomplete)
            .put("errors", tally.errors)
            .put("symlinksRefused", tally.symlinksRefused)
            .put("outsideRefused", tally.outsideRefused)
            .put("entries", tally.entries)
            .put("buckets", buckets)
    }

    private fun clearNow(token: Int): JSONObject {
        val outcome = cleaner.clear { gate.clearCancelled(token) }
        return outcomeJson(outcome)
    }

    private fun outcomeJson(outcome: RapierStorageAccount.Outcome): JSONObject = JSONObject()
        .put("removedBytes", outcome.removedBytes)
        .put("failures", outcome.failures)
        .put("skipped", outcome.skipped)
        .put("refused", outcome.refused)
        .put("cancelled", outcome.cancelled)
        .put("partial", outcome.failures > 0 || outcome.cancelled || outcome.skipped.isNotEmpty() && outcome.removedBytes > 0)

    private fun awaitDocuments(): RapierStorageAccount.Removed {
        val latch = CountDownLatch(1)
        val out = AtomicReference(RapierStorageAccount.Removed(skipped = "documents", failures = 1))
        val scheduled = runCatching {
            documents.execute({
                val removed = documents.reclaimExpiredStaging()
                JSONObject().put("bytes", removed.bytes).put("failures", removed.failures).put("skipped", removed.skipped)
            }, { json ->
                out.set(RapierStorageAccount.Removed(json.getLong("bytes"), json.getInt("failures"), json.optString("skipped")))
                latch.countDown()
            }, {
                latch.countDown()
            })
        }
        if (scheduled.isFailure || !latch.await(60, TimeUnit.SECONDS)) return RapierStorageAccount.Removed(skipped = "documents", failures = 1)
        return out.get()
    }

    private fun awaitNotes(): RapierStorageAccount.Removed {
        val latch = CountDownLatch(1)
        val out = AtomicReference(RapierStorageAccount.Removed(skipped = "notes", failures = 1))
        notes.reclaimAbandonedTemps { result ->
            out.set(result.fold(
                { value -> if (value < 0) RapierStorageAccount.Removed(skipped = "notes") else RapierStorageAccount.Removed(bytes = value) },
                { RapierStorageAccount.Removed(failures = 1, skipped = "notes") },
            ))
            latch.countDown()
        }
        if (!latch.await(60, TimeUnit.SECONDS)) return RapierStorageAccount.Removed(skipped = "notes", failures = 1)
        return out.get()
    }
}
