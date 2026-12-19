package app.rapier

import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.attribute.BasicFileAttributes
import java.util.concurrent.atomic.AtomicBoolean

internal object RapierStorageAccount {
    private const val APPLICATION_ID = "app.rapier"
    const val STAGING_TTL_MS = 24L * 60L * 60L * 1000L
    const val TAKEN_SHARE_TTL_MS = 7L * 24L * 3600L * 1000L
    const val MAX_ENTRIES = 50_000
    const val MAX_DEPTH = 16
    val BUCKETS = listOf(
        "notesText", "notesAudio", "notesAttachments", "notesImports", "notesHistory", "notesOther",
        "recordings", "palettes", "preferences", "otherSaved", "protected", "temporary", "cacheKept",
    )

    data class Removed(val bytes: Long = 0, val failures: Int = 0, val skipped: String = "") {
        operator fun plus(other: Removed) = Removed(bytes + other.bytes, failures + other.failures, skipped.ifEmpty { other.skipped })
    }

    class Tally {
        val buckets: LinkedHashMap<String, Long> = linkedMapOf<String, Long>().apply { BUCKETS.forEach { put(it, 0L) } }
        var incomplete = false
        var errors = 0
        var symlinksRefused = 0
        var outsideRefused = 0
        var entries = 0
    }

    data class Outcome(
        val removedBytes: Long = 0,
        val failures: Int = 0,
        val skipped: String = "",
        val refused: String = "",
        val cancelled: Boolean = false,
    )

    fun appStorageTarget(packageName: String): String {
        require(packageName == APPLICATION_ID || packageName.startsWith("$APPLICATION_ID.")) { "refused package" }
        require(!packageName.contains('/') && !packageName.contains('\\') && !packageName.contains(' ') && !packageName.contains(':')) { "refused package" }
        return "package:$packageName"
    }

    fun moveExpiredShares(tally: Tally, expired: Long) {
        val protected = tally.buckets["protected"] ?: 0L
        if (expired > 0 && expired <= protected) {
            tally.buckets["protected"] = protected - expired
            tally.buckets["temporary"] = (tally.buckets["temporary"] ?: 0L) + expired
        } else if (expired > protected) tally.incomplete = true
    }

    fun measure(
        files: File,
        cache: File,
        noBackup: File,
        preferences: File?,
        now: Long,
        processStarted: Long,
        protectedTransfers: Set<String>,
        transfersReadable: Boolean,
        noteTempsOpen: Boolean,
        maxEntries: Int = MAX_ENTRIES,
        maxDepth: Int = MAX_DEPTH,
        cancelled: () -> Boolean = { false },
    ): Tally {
        val tally = Tally()
        if (!transfersReadable) tally.incomplete = true
        walkRoot(files, "files", tally, now, processStarted, protectedTransfers, transfersReadable, noteTempsOpen, maxEntries, maxDepth, cancelled)
        walkRoot(cache, "cache", tally, now, processStarted, protectedTransfers, transfersReadable, noteTempsOpen, maxEntries, maxDepth, cancelled)
        walkRoot(noBackup, "nobackup", tally, now, processStarted, protectedTransfers, transfersReadable, noteTempsOpen, maxEntries, maxDepth, cancelled)
        if (cancelled()) tally.incomplete = true
        if (preferences != null) addFile(preferences, "preferences", tally, "preferences")
        return tally
    }

    fun reclaimExpiredFiles(dir: File, protected: Set<String>, now: Long, ttl: Long): Removed {
        if (!dir.isDirectory || Files.isSymbolicLink(dir.toPath())) return Removed()
        val fence = canonical(dir) ?: return Removed(failures = 1)
        var removed = Removed()
        try {
            Files.newDirectoryStream(dir.toPath()).use { entries ->
                for (child in entries) {
                    val attrs = read(child) ?: continue
                    if (attrs.isSymbolicLink) continue
                    if (!attrs.isRegularFile) continue
                    if (child.fileName.toString() in protected) continue
                    if (now - attrs.lastModifiedTime().toMillis() <= ttl) continue
                    removed += deleteContained(child.toFile(), fence)
                }
            }
        } catch (_: IOException) { removed += Removed(failures = 1) }
        return removed
    }

    fun reclaimOldChildren(dir: File, now: Long, ttl: Long): Removed {
        if (!dir.isDirectory || Files.isSymbolicLink(dir.toPath())) return Removed()
        val fence = canonical(dir) ?: return Removed(failures = 1)
        var removed = Removed()
        try {
            Files.newDirectoryStream(dir.toPath()).use { entries ->
                for (child in entries) {
                    val attrs = read(child) ?: continue
                    if (attrs.isSymbolicLink) continue
                    if (now - attrs.lastModifiedTime().toMillis() <= ttl) continue
                    removed += deleteContained(child.toFile(), fence)
                }
            }
        } catch (_: IOException) { removed += Removed(failures = 1) }
        return removed
    }

    fun deleteContained(target: File, fence: File): Removed {
        val fenceReal = canonical(fence) ?: return Removed(failures = 1)
        return deleteInside(target, fenceReal)
    }

    fun deleteWithinFence(target: File, fence: File): Removed = deleteInside(target, fence)

    fun withinFence(realFile: File, fence: File): Boolean = inside(realFile, fence)

    fun containedBytes(target: File, fence: File): Long {
        val fenceReal = canonical(fence) ?: return 0
        return bytesInside(target, fenceReal)
    }

    private fun walkRoot(
        root: File, rootId: String, tally: Tally, now: Long, processStarted: Long,
        protectedTransfers: Set<String>, transfersReadable: Boolean, noteTempsOpen: Boolean,
        maxEntries: Int, maxDepth: Int, cancelled: () -> Boolean,
    ) {
        if (cancelled()) { tally.incomplete = true; return }
        if (!root.exists()) return
        if (Files.isSymbolicLink(root.toPath())) {
            tally.symlinksRefused++
            tally.incomplete = true
            return
        }
        val fence = canonical(root) ?: run { tally.errors++; tally.incomplete = true; return }
        if (!root.isDirectory) {
            tally.errors++
            tally.incomplete = true
            return
        }
        walk(root, fence, rootId, "", tally, 0, now, processStarted, protectedTransfers, transfersReadable, noteTempsOpen, maxEntries, maxDepth, cancelled)
    }

    private fun walk(
        dir: File, fence: File, rootId: String, relative: String, tally: Tally, depth: Int,
        now: Long, processStarted: Long, protectedTransfers: Set<String>, transfersReadable: Boolean,
        noteTempsOpen: Boolean, maxEntries: Int, maxDepth: Int, cancelled: () -> Boolean,
    ) {
        if (cancelled() || tally.entries >= maxEntries || depth > maxDepth) { tally.incomplete = true; return }
        val children = try { Files.newDirectoryStream(dir.toPath()) } catch (_: IOException) { tally.errors++; tally.incomplete = true; return }
        children.use { entries ->
            for (child in entries) {
                if (cancelled() || tally.entries >= maxEntries) { tally.incomplete = true; return }
                tally.entries++
                val attrs = read(child)
                if (attrs == null) { tally.errors++; tally.incomplete = true }
                else {
                    val name = child.fileName.toString()
                    if (name != "." && name != "..") {
                        val path = if (relative.isEmpty()) name else "$relative/$name"
                        if (attrs.isSymbolicLink) { tally.symlinksRefused++; tally.incomplete = true }
                        else {
                            val file = child.toFile()
                            val real = canonical(file)
                            if (real == null || !inside(real, fence)) { tally.outsideRefused++; tally.incomplete = true }
                            else if (attrs.isDirectory) walk(file, fence, rootId, path, tally, depth + 1, now, processStarted, protectedTransfers, transfersReadable, noteTempsOpen, maxEntries, maxDepth, cancelled)
                            else if (attrs.isRegularFile) {
                                val modified = governingModified(fence, rootId, path, attrs.lastModifiedTime().toMillis())
                                add(tally, bucket(rootId, path, modified, now, processStarted, protectedTransfers, transfersReadable, noteTempsOpen), attrs.size())
                            }
                        }
                    }
                }
            }
        }
    }

    private fun addFile(file: File, rootId: String, tally: Tally, bucket: String) {
        if (!file.exists()) return
        val attrs = read(file.toPath()) ?: run { tally.errors++; tally.incomplete = true; return }
        if (attrs.isSymbolicLink || !attrs.isRegularFile) { tally.symlinksRefused++; tally.incomplete = true; return }
        tally.entries++
        add(tally, if (rootId == "preferences") bucket else bucket(rootId, file.name, attrs.lastModifiedTime().toMillis(), 0, 0, emptySet(), true, false), attrs.size())
    }

    private fun add(tally: Tally, bucket: String, size: Long) {
        if (size < 0) { tally.errors++; tally.incomplete = true; return }
        val next = (tally.buckets[bucket] ?: 0L) + size
        if (next < 0) { tally.incomplete = true; return }
        tally.buckets[bucket] = next
    }

    private fun governingModified(root: File, rootId: String, relative: String, own: Long): Long {
        if (rootId != "cache" || !relative.startsWith("shared/")) return own
        val id = relative.removePrefix("shared/").substringBefore('/')
        if (id.isEmpty()) return own
        val share = File(root, "shared/$id")
        return read(share.toPath())?.lastModifiedTime()?.toMillis() ?: own
    }

    fun bucket(
        rootId: String, relative: String, modified: Long, now: Long, processStarted: Long,
        protectedTransfers: Set<String>, transfersReadable: Boolean, noteTempsOpen: Boolean,
    ): String {
        val name = relative.substringAfterLast('/')
        if (rootId == "files") {
            if (relative == "water-palettes.json") return "palettes"
            if (relative == "android-backup" || relative.startsWith("android-backup/")) return "protected"
            if (relative == "notes" || relative.startsWith("notes/")) {
                if (name.startsWith(".rapier-recording-") && name.endsWith(".partial")) return "recordings"
                if ((name.startsWith(".rapier-stage-") || name.startsWith(".rapier-probe-")) && name.endsWith(".tmp")) {
                    return if (noteTempsOpen && modified < processStarted) "temporary" else "protected"
                }
                val rest = relative.removePrefix("notes/")
                return when {
                    rest == "audio" || rest.startsWith("audio/") -> "notesAudio"
                    rest == "attachments" || rest.startsWith("attachments/") -> "notesAttachments"
                    rest == "imports" || rest.startsWith("imports/") -> "notesImports"
                    rest == "history" || rest.startsWith("history/") -> "notesHistory"
                    rest.contains('/') -> "notesOther"
                    else -> "notesText"
                }
            }
            return "otherSaved"
        }
        if (rootId == "cache") {
            if (relative == "shared" || relative.startsWith("shared/")) {
                return if (now - modified > STAGING_TTL_MS) "temporary" else "cacheKept"
            }
            return "cacheKept"
        }
        if (rootId == "preferences") return "preferences"
        if (relative == "transfers" || relative.startsWith("transfers/")) {
            if (!transfersReadable) return "protected"
            val leaf = relative.removePrefix("transfers/")
            if (leaf.isEmpty() || leaf.contains('/')) return "protected"
            if (leaf in protectedTransfers || now - modified <= STAGING_TTL_MS) return "protected"
            return "temporary"
        }
        if (relative == "intake" || relative.startsWith("intake/")) return "protected"
        if (relative == "shared-notes" || relative.startsWith("shared-notes/")) return "protected"
        if (relative == "android-restore" || relative.startsWith("android-restore/")) return "protected"
        if (relative == "sync-staging" || relative.startsWith("sync-staging/")) return "protected"
        if (relative == "provider-stage" || relative.startsWith("provider-stage/")) return "protected"
        if (name == "reminders.json" || name.startsWith("android-backup-")) return "preferences"
        return "otherSaved"
    }

    private fun deleteInside(target: File, fence: File): Removed {
        val attrs = read(target.toPath()) ?: return Removed(failures = 1)
        if (attrs.isSymbolicLink) return Removed()
        val real = canonical(target) ?: return Removed(failures = 1)
        if (!inside(real, fence)) return Removed()
        if (attrs.isRegularFile) {
            val size = attrs.size()
            return try {
                if (Files.deleteIfExists(target.toPath())) Removed(bytes = size) else Removed()
            } catch (_: IOException) { Removed(failures = 1) }
        }
        if (!attrs.isDirectory) return Removed()
        var removed = Removed()
        try {
            Files.newDirectoryStream(target.toPath()).use { entries ->
                for (child in entries) removed += deleteInside(child.toFile(), fence)
            }
            try { Files.deleteIfExists(target.toPath()) } catch (_: IOException) { removed += Removed(failures = 1) }
        } catch (_: IOException) { removed += Removed(failures = 1) }
        return removed
    }

    private fun bytesInside(target: File, fence: File): Long {
        val attrs = read(target.toPath()) ?: return 0
        if (attrs.isSymbolicLink) return 0
        val real = canonical(target) ?: return 0
        if (!inside(real, fence)) return 0
        if (attrs.isRegularFile) return attrs.size()
        if (!attrs.isDirectory) return 0
        var total = 0L
        try {
            Files.newDirectoryStream(target.toPath()).use { entries ->
                for (child in entries) total += bytesInside(child.toFile(), fence)
            }
        } catch (_: IOException) { return total }
        return total
    }

    private fun read(path: java.nio.file.Path): BasicFileAttributes? = try {
        Files.readAttributes(path, BasicFileAttributes::class.java, NOFOLLOW_LINKS)
    } catch (_: IOException) { null }

    private fun canonical(file: File): File? = try { file.canonicalFile } catch (_: IOException) { null }

    private fun inside(file: File, fence: File): Boolean {
        if (file == fence) return true
        val prefix = fence.path + File.separator
        return file.path.startsWith(prefix)
    }
}

internal class RapierStorageCleaner(
    private val blocked: () -> String?,
    private val reclaimDocuments: () -> RapierStorageAccount.Removed,
    private val reclaimNotes: () -> RapierStorageAccount.Removed,
    private val reclaimShares: () -> RapierStorageAccount.Removed,
) {
    private val running = AtomicBoolean(false)
    private val generation = java.util.concurrent.atomic.AtomicInteger(0)
    @Volatile private var cancelledGeneration = -1

    var cancel: Boolean
        get() = cancelledGeneration == generation.get()
        set(value) {
            val current = generation.get()
            if (value) cancelledGeneration = current
            else if (cancelledGeneration == current) cancelledGeneration = -1
        }

    fun clear(also: () -> Boolean = { false }): RapierStorageAccount.Outcome {
        if (!running.compareAndSet(false, true)) return RapierStorageAccount.Outcome(refused = "running")
        val mine = generation.incrementAndGet()
        try {
            fun stopped() = cancelledGeneration == mine || also()
            val reason = blocked()
            if (reason != null) return RapierStorageAccount.Outcome(skipped = reason)
            if (stopped()) return RapierStorageAccount.Outcome(cancelled = true)
            var removed = 0L
            var failures = 0
            val documents = reclaimDocuments()
            removed += documents.bytes
            failures += documents.failures
            if (documents.skipped.isNotEmpty()) return RapierStorageAccount.Outcome(removed, failures, documents.skipped)
            if (stopped()) return RapierStorageAccount.Outcome(removed, failures, cancelled = true)
            val notes = reclaimNotes()
            removed += notes.bytes
            failures += notes.failures
            if (notes.skipped.isNotEmpty()) return RapierStorageAccount.Outcome(removed, failures, notes.skipped)
            if (stopped()) return RapierStorageAccount.Outcome(removed, failures, cancelled = true)
            val shares = reclaimShares()
            removed += shares.bytes
            failures += shares.failures
            if (shares.skipped.isNotEmpty()) return RapierStorageAccount.Outcome(removed, failures, shares.skipped)
            if (stopped()) return RapierStorageAccount.Outcome(removed, failures, cancelled = true)
            return RapierStorageAccount.Outcome(removed, failures)
        } finally {
            if (cancelledGeneration == mine) cancelledGeneration = -1
            running.set(false)
        }
    }
}

internal class StorageOperationGate {
    private val lock = Any()
    private val clearHeld = AtomicBoolean(false)
    private val epoch = java.util.concurrent.atomic.AtomicInteger(0)
    @Volatile private var active = 0
    @Volatile private var kind = 0
    @Volatile private var pendingClear = 0
    @Volatile private var cancelledReport = 0
    @Volatile private var cancelledClear = 0
    @Volatile private var closed = false

    fun isClosed(): Boolean = closed

    fun close(): Int = synchronized(lock) {
        closed = true
        cancelLocked()
    }

    fun cancel(): Int = synchronized(lock) { cancelLocked() }

    fun reportCancelled(token: Int): Boolean = token != 0 && cancelledReport == token
    fun clearCancelled(token: Int): Boolean = token != 0 && cancelledClear == token

    fun beginReport(): Int? = synchronized(lock) {
        if (closed) return null
        val token = epoch.incrementAndGet()
        active = token
        kind = 1
        token
    }

    fun endReport(token: Int) = synchronized(lock) {
        if (active == token) { active = 0; kind = 0 }
        if (cancelledReport == token) cancelledReport = 0
    }

    fun admitClear(): Int? = synchronized(lock) {
        if (closed || !clearHeld.compareAndSet(false, true)) return null
        val token = epoch.incrementAndGet()
        pendingClear = token
        token
    }

    fun beginAdmittedClear(token: Int): Boolean = synchronized(lock) {
        if (closed || pendingClear != token) return false
        pendingClear = 0
        active = token
        kind = 2
        true
    }

    fun endClear(token: Int) = synchronized(lock) {
        if (pendingClear == token) pendingClear = 0
        if (active == token) { active = 0; kind = 0 }
        if (cancelledClear == token) cancelledClear = 0
        clearHeld.set(false)
    }

    private fun cancelLocked(): Int {
        val queued = pendingClear
        if (queued != 0) cancelledClear = queued
        val current = when (kind) {
            1 -> if (queued == 0 || closed) { cancelledReport = active; 1 } else 0
            2 -> { cancelledClear = active; 2 }
            else -> 0
        }
        return if (queued != 0) 2 else current
    }
}
