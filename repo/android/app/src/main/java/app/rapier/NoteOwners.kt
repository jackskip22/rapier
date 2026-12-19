package app.rapier

import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.NoSuchFileException
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.nio.file.StandardOpenOption.READ
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.locks.ReentrantLock

internal class NoteOwners {
    private class Gate { val lock = ReentrantLock(); val generation = AtomicLong() }
    private val gates = ConcurrentHashMap<String, Gate>()

    fun key(file: File): String {
        val parent = file.absoluteFile.parentFile
        val real = try { parent.canonicalFile } catch (_: IOException) { parent.absoluteFile }
        return File(real, file.name).path
    }
    private fun gate(file: File): Gate = gates.computeIfAbsent(key(file)) { Gate() }

    fun generation(file: File): Long = gate(file).generation.get()
    fun bump(file: File) { gate(file).generation.incrementAndGet() }

    fun <T> locked(files: Collection<File>, block: () -> T): T {
        val taken = files.map { key(it) }.distinct().sorted().map { k -> gates.computeIfAbsent(k) { Gate() }.lock }
        val held = ArrayList<ReentrantLock>()
        try { for (lock in taken) { lock.lock(); held.add(lock) }; return block() }
        finally { for (lock in held.asReversed()) lock.unlock() }
    }
    fun <T> locked(file: File, block: () -> T): T = locked(listOf(file), block)

    companion object { val shared = NoteOwners() }
}

internal object NoteFiles {
    const val KEPT_LABEL = "kept from Files"
    private const val STAGE_PREFIX = ".rapier-stage-"
    const val PROVIDER_TEMP_PREFIX = ".rapier-stage-provider-"

    fun sha(file: File): String {
        val hash = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input -> val buffer = ByteArray(48 * 1024); while (true) { val n = input.read(buffer); if (n < 0) break; hash.update(buffer, 0, n) } }
        return hash.digest().toHex()
    }
    fun shaOrNull(file: File): String? = try {
        if (Files.isRegularFile(file.toPath(), NOFOLLOW_LINKS)) sha(file) else null
    } catch (_: NoSuchFileException) { null } catch (_: java.io.FileNotFoundException) { null }

    fun syncDirectory(dir: File) { FileChannel.open(dir.toPath(), READ).use { it.force(true) } }

    fun replace(temp: File, target: File) {
        Files.move(temp.toPath(), target.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
        syncDirectory(target.parentFile!!)
    }

    fun tempBeside(source: File, target: File): File {
        val temp = File(target.parentFile, "$PROVIDER_TEMP_PREFIX${UUID.randomUUID()}.tmp")
        try {
            FileInputStream(source).use { input -> FileOutputStream(temp).use { out ->
                val buffer = ByteArray(48 * 1024)
                while (true) { val n = input.read(buffer); if (n < 0) break; out.write(buffer, 0, n) }
                out.fd.sync()
            } }
            check(temp.length() == source.length()) { "The copy differs in length from its source" }
        } catch (error: Throwable) { Files.deleteIfExists(temp.toPath()); throw error }
        return temp
    }

    fun under(file: File): List<File> =
        if (file.isDirectory && !Files.isSymbolicLink(file.toPath())) listOf(file) + (file.listFiles()?.flatMap(::under) ?: emptyList()) else listOf(file)

    fun rename(owners: NoteOwners, file: File, target: File) {
        val moving = under(file)
        owners.locked(moving + target) {
            Files.move(file.toPath(), target.toPath())
            moving.forEach(owners::bump); owners.bump(target)
        }
    }
    fun delete(owners: NoteOwners, file: File, remove: () -> Unit) {
        val all = under(file)
        owners.locked(all) { remove(); all.forEach(owners::bump) }
    }

    fun keepCopy(bytes: File, near: File, owners: NoteOwners): File {
        val name = near.name
        val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
        val stem = name.substring(0, dot).take(200); val suffix = name.substring(dot)
        val want = sha(bytes)
        for (n in 1..99) {
            val label = if (n == 1) KEPT_LABEL else "$KEPT_LABEL $n"
            val copy = File(near.parentFile, "$stem ($label)$suffix")
            try { Files.createFile(copy.toPath()) } catch (_: java.nio.file.FileAlreadyExistsException) { continue }
            try {
                FileInputStream(bytes).use { input -> FileOutputStream(copy).use { out ->
                    val buffer = ByteArray(48 * 1024)
                    while (true) { val r = input.read(buffer); if (r < 0) break; out.write(buffer, 0, r) }
                    out.fd.sync()
                } }
                syncDirectory(copy.parentFile!!)
                check(sha(copy) == want) { "The kept copy did not read back" }
            } catch (error: Throwable) { Files.deleteIfExists(copy.toPath()); throw error }
            owners.bump(copy)
            return copy
        }
        throw IOException("Too many kept copies of this note; nothing was replaced")
    }
}

internal class ProviderStaging(
    private val owners: NoteOwners,
    private val root: File,
    private val stageDir: File,
) {
    class Open(val live: File, val stage: File, val meta: File, val digestAtOpen: String, val generationAtOpen: Long)
    sealed class Outcome {
        object Discarded : Outcome()
        object Unchanged : Outcome()
        object Committed : Outcome()
        class Kept(val copy: File) : Outcome()
    }
    @Volatile var beforeRename: (() -> Unit)? = null

    fun open(live: File, mode: String): Open {
        require(mode.any { it == 'w' }) { "Only a writing open is staged" }
        stageDir.mkdirs()
        return owners.locked(live) {
            check(Files.isRegularFile(live.toPath(), NOFOLLOW_LINKS)) { "The note is gone" }
            val digest = NoteFiles.sha(live)
            val id = UUID.randomUUID().toString()
            val stage = File(stageDir, "$id.stage"); val meta = File(stageDir, "$id.meta")
            try {
                if (mode.contains('a') || mode.contains('r') && !mode.contains('t')) {
                    FileInputStream(live).use { input -> FileOutputStream(stage).use { out -> input.copyTo(out); out.fd.sync() } }
                } else FileOutputStream(stage).use { it.fd.sync() }
                FileOutputStream(meta).use { it.write(live.relativeTo(root).invariantSeparatorsPath.toByteArray()); it.fd.sync() }
            } catch (error: Throwable) { stage.delete(); meta.delete(); throw error }
            Open(live, stage, meta, digest, owners.generation(live))
        }
    }

    fun close(open: Open, failed: Boolean): Outcome {
        if (failed) { open.stage.delete(); open.meta.delete(); return Outcome.Discarded }
        val outcome = owners.locked(open.live) {
            val liveNow = NoteFiles.shaOrNull(open.live)
            val staged = NoteFiles.sha(open.stage)
            if (liveNow == open.digestAtOpen) {
                if (staged == open.digestAtOpen) Outcome.Unchanged
                else if (open.stage.length() == 0L) Outcome.Discarded
                else {
                    val temp = NoteFiles.tempBeside(open.stage, open.live)
                    try { beforeRename?.invoke(); NoteFiles.replace(temp, open.live) }
                    catch (error: Throwable) { Files.deleteIfExists(temp.toPath()); throw error }
                    check(NoteFiles.sha(open.live) == staged) { "The note did not keep the Files bytes" }
                    owners.bump(open.live)
                    Outcome.Committed
                }
            } else if (open.stage.length() == 0L || staged == liveNow) Outcome.Discarded
            else Outcome.Kept(NoteFiles.keepCopy(open.stage, open.live, owners))
        }
        open.stage.delete(); open.meta.delete()
        return outcome
    }

    fun recover(): List<File> {
        val made = ArrayList<File>()
        NoteFiles.under(root).forEach { if (it.name.startsWith(NoteFiles.PROVIDER_TEMP_PREFIX) && it.name.endsWith(".tmp")) it.delete() }
        stageDir.listFiles()?.filter { it.name.endsWith(".stage") }?.forEach { stage ->
            val meta = File(stageDir, stage.name.removeSuffix(".stage") + ".meta")
            val relative = try { meta.readText() } catch (_: IOException) { null }
            try {
                if (stage.length() > 0L) {
                    val named = relative?.let { File(root, it) }?.takeIf { it.canonicalPath.startsWith(root.canonicalPath + File.separator) }
                    val live = (named ?: File(root, "Unplaced Files write.md")).let { if (it.parentFile!!.isDirectory) it else File(root, it.name) }
                    val liveNow = if (named == null) null else NoteFiles.shaOrNull(live)
                    if (liveNow == null || liveNow != NoteFiles.sha(stage)) made.add(owners.locked(live) { NoteFiles.keepCopy(stage, live, owners) })
                }
                stage.delete(); meta.delete()
            } catch (_: IOException) {   }
        }
        stageDir.listFiles()?.forEach {
            if (it.name.endsWith(".meta") && !File(stageDir, it.name.removeSuffix(".meta") + ".stage").exists()) it.delete()
        }
        return made
    }
}
