package app.rapier

import android.system.Os
import android.system.OsConstants

import java.io.Closeable
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.nio.channels.FileChannel
import java.nio.ByteBuffer
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.NoSuchFileException
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.nio.file.StandardOpenOption.READ
import java.nio.file.StandardOpenOption.WRITE
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.nio.file.attribute.BasicFileAttributes
import java.util.UUID

internal interface NativeNotesBytes : Closeable {
    fun attachmentFile(name: String): File
    fun prepare(): Boolean
    fun stat(name: String): NativeNotesStore.Stat?
    fun list(prefix: String): List<String>
    fun statAll(prefix: String): List<Pair<String, NativeNotesStore.Stat>>
    fun beginRead(id: String, name: String): NativeNotesStore.Stat?
    fun readChunk(id: String, offset: Long, size: Int): ByteArray
    fun readChunkInto(id: String, offset: Long, size: Int, out: ByteArray, start: Int)
    fun closeRead(id: String)
    fun beginWrite(id: String, name: String, size: Long, digest: String)
    fun writeChunk(id: String, offset: Long, bytes: ByteArray, from: Int = 0, to: Int = bytes.size): Long
    fun commitWrite(id: String): NativeNotesStore.Commit
    fun abortWrite(id: String)
    fun beginRecording(name: String): Long
    fun appendRecording(name: String, offset: Long, bytes: ByteArray, from: Int = 0, to: Int = bytes.size): Long
    fun remove(name: String)
}

internal class NativeNotesStore(private val root: File, private val owners: NoteOwners = NoteOwners.shared) : NativeNotesBytes {
    data class Commit(val kept: List<String>, val recreated: Boolean, val written: Boolean = true)
    data class DeletionIdentity(val digest: String, val epoch: String, val generation: Long)
    private data class WriteGuard(val expectedDigest: String?)
    data class Stat(val size: Long, val modified: Long)
    private data class Reader(val stream: FileInputStream, val size: Long, var offset: Long = 0)
    private data class Writer(val target: File, val temp: File, val stream: FileOutputStream,
        val size: Long, val digest: String, val generation: Long, var offset: Long = 0, val guard: WriteGuard? = null)
    private val readers = mutableMapOf<String, Reader>()
    private val writers = mutableMapOf<String, Writer>()
    private var prepared = false
    private var closed = false
    private val prefixes = setOf("", "audio", "attachments", "thumbs", "imports", "history/manifests", "history/texts", "history/blobs")

    private fun live() { check(!closed) { "The native folder session has closed" } }
    private fun directory(prefix: String, create: Boolean = false): File {
        require(prefix in prefixes) { "This folder is not part of Notes" }
        var dir = root
        if (create) Files.createDirectories(root.toPath())
        require(!Files.isSymbolicLink(root.toPath())) { "The Notes folder cannot be a symbolic link" }
        for (part in prefix.split('/').filter { it.isNotEmpty() }) {
            dir = File(dir, part)
            if (create) try { Files.createDirectory(dir.toPath()) } catch (error: java.nio.file.FileAlreadyExistsException) {   }
            require(!Files.isSymbolicLink(dir.toPath())) { "A Notes directory cannot be a symbolic link" }
        }
        return dir
    }
    private fun file(name: String, createParent: Boolean = false): File {
        require(name.isNotEmpty() && !name.startsWith('/') && '\\' !in name && '\u0000' !in name) { "Invalid Notes filename" }
        val slash = name.lastIndexOf('/'); val prefix = if (slash < 0) "" else name.substring(0, slash)
        val leaf = name.substring(slash + 1)
        require(leaf.isNotEmpty() && leaf != "." && leaf != "..") { "Invalid Notes filename" }
        val out = File(directory(prefix, createParent), leaf)
        require(!Files.isSymbolicLink(out.toPath())) { "A Notes file cannot be a symbolic link" }
        return out
    }
    private fun attributes(file: File): BasicFileAttributes? = try {
        Files.readAttributes(file.toPath(), BasicFileAttributes::class.java, NOFOLLOW_LINKS).also {
            require(it.isRegularFile) { "A Notes filename names something other than a file" }
        }
    } catch (_: NoSuchFileException) { null }
    @Synchronized override fun attachmentFile(name: String): File {
        live()
        require(name.isNotBlank() && !name.startsWith('.') && '/' !in name && '\\' !in name && name.none { it.code < 32 || it.code == 127 }) { "Invalid attachment filename" }
        val source = file("attachments/$name")
        require(attributes(source) != null) { "The attachment file is missing. Its note link was kept." }
        return source
    }
    private fun clearAbandonedTemps(): Long = synchronized(cleanedRoots) {
        val key = try { root.canonicalPath } catch (_: java.io.IOException) { return@synchronized 0L }
        if (key in cleanedRoots) return@synchronized 0L
        var bytes = 0L
        for (prefix in prefixes) {
            val dir = directory(prefix)
            if (!Files.isDirectory(dir.toPath(), NOFOLLOW_LINKS)) continue
            var removed = false
            Files.newDirectoryStream(dir.toPath()).use { entries -> for (path in entries) {
                val name = path.fileName.toString()
                if (!(name.startsWith(".rapier-stage-") || name.startsWith(".rapier-probe-")) || !name.endsWith(".tmp")) continue
                val info = Files.readAttributes(path, BasicFileAttributes::class.java, NOFOLLOW_LINKS)
                if (info.isSymbolicLink || !info.isRegularFile || info.lastModifiedTime().toMillis() >= processStarted) continue
                val size = info.size()
                Files.delete(path)
                bytes += size
                removed = true
            } }
            if (removed) NoteFiles.syncDirectory(dir)
        }
        cleanedRoots.add(key)
        bytes
    }
    @Synchronized fun storageBusy(): Boolean = readers.isNotEmpty() || writers.isNotEmpty()
    @Synchronized fun reclaimAbandonedTemps(): Long {
        if (readers.isNotEmpty() || writers.isNotEmpty()) return -1L
        return clearAbandonedTemps()
    }
    fun abandonedTempsOpen(): Boolean = synchronized(cleanedRoots) {
        val key = try { root.canonicalPath } catch (_: java.io.IOException) { return@synchronized false }
        key !in cleanedRoots
    }
    fun abandonedCutoff(): Long = processStarted
    @Synchronized override fun prepare(): Boolean {
        live(); if (prepared) return true
        directory("", true)
        clearAbandonedTemps()
        val target = File(root, ".rapier-probe-${UUID.randomUUID()}.tmp")
        val temp = File.createTempFile(".rapier-stage-", ".tmp", root)
        try {
            FileOutputStream(target).use { it.write(byteArrayOf(1, 2)); it.fd.sync() }
            FileOutputStream(temp).use { it.write(byteArrayOf(3, 0, -1)); it.fd.sync() }
            check(temp.readBytes().contentEquals(byteArrayOf(3, 0, -1))) { "Native temporary readback failed" }
            Files.move(temp.toPath(), target.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
            NoteFiles.syncDirectory(root)
            check(target.readBytes().contentEquals(byteArrayOf(3, 0, -1))) { "Native replacement readback failed" }
            prepared = true; return true
        } finally { Files.deleteIfExists(temp.toPath()); Files.deleteIfExists(target.toPath()) }
    }
    @Synchronized override fun stat(name: String): Stat? { live(); return attributes(file(name))?.let { Stat(it.size(), it.lastModifiedTime().toMillis()) } }
    @Synchronized override fun list(prefix: String): List<String> {
        live(); val dir = directory(prefix)
        return try { Files.newDirectoryStream(dir.toPath()).use { entries -> entries.filter {
            val name = it.fileName.toString()
            !(name.endsWith(".tmp") && (name.startsWith(".rapier-stage-") || name.startsWith(".rapier-probe-"))) && Files.isRegularFile(it, NOFOLLOW_LINKS)
        }.map { it.fileName.toString() }.sorted() } } catch (_: NoSuchFileException) { emptyList() }
    }
    @Synchronized override fun statAll(prefix: String): List<Pair<String, Stat>> {
        live(); val dir = directory(prefix)
        return try { Files.newDirectoryStream(dir.toPath()).use { entries -> entries.mapNotNull { path ->
            val name = path.fileName.toString()
            if (name.endsWith(".tmp") && (name.startsWith(".rapier-stage-") || name.startsWith(".rapier-probe-"))) return@mapNotNull null
            val info = try { Files.readAttributes(path, BasicFileAttributes::class.java, NOFOLLOW_LINKS) } catch (_: NoSuchFileException) { return@mapNotNull null }
            if (!info.isRegularFile) null else name to Stat(info.size(), info.lastModifiedTime().toMillis())
        }.sortedBy { it.first } } } catch (_: NoSuchFileException) { emptyList() }
    }
    @Synchronized override fun beginRead(id: String, name: String): Stat? {
        live(); require(id.isNotBlank() && id.length <= 160 && !readers.containsKey(id)) { "Invalid read transfer" }
        val target = file(name); val info = attributes(target) ?: return null
        val input = try { FileInputStream(target) } catch (error: java.io.FileNotFoundException) {
            if (attributes(target) == null) return null else throw error
        }
        val size = input.channel.size()
        if (size == 0L) input.close() else readers[id] = Reader(input, size)
        return Stat(size, info.lastModifiedTime().toMillis())
    }
    override fun readChunk(id: String, offset: Long, size: Int): ByteArray = ByteArray(size).also { readChunkInto(id, offset, size, it, 0) }
    @Synchronized override fun readChunkInto(id: String, offset: Long, size: Int, out: ByteArray, start: Int) {
        live(); val reader = readers[id] ?: error("Unknown native read transfer")
        require(size in 1..CHUNK && offset == reader.offset && size <= reader.size - offset) { "Invalid read range" }
        require(start >= 0 && start <= out.size - size) { "Invalid read target" }
        var at = 0
        while (at < size) { val n = reader.stream.read(out, start + at, size - at); if (n <= 0) throw IOException("The native file ended before its reported length"); at += n }
        reader.offset += size
        if (reader.offset == reader.size) { readers.remove(id); reader.stream.close() }
    }
    @Synchronized override fun closeRead(id: String) { readers.remove(id)?.stream?.close() }
    @Synchronized override fun beginWrite(id: String, name: String, size: Long, digest: String) {
        stageWrite(id, name, size, digest)
    }
    @Synchronized internal fun beginComparedWrite(id: String, name: String, size: Long, digest: String, expectedDigest: String?) {
        require(expectedDigest == null || expectedDigest.matches(hashPattern)) { "Invalid recovery comparison" }
        stageWrite(id, name, size, digest, WriteGuard(expectedDigest))
    }
    private fun stageWrite(id: String, name: String, size: Long, digest: String, guard: WriteGuard? = null) {
        live(); check(prepared) { "The native folder has not been prepared" }
        require(id.isNotBlank() && id.length <= 160 && !writers.containsKey(id)) { "Invalid write transfer" }
        require(size >= 0 && size <= 9_007_199_254_740_991L && digest.matches(Regex("[0-9a-f]{64}"))) { "Invalid write proof" }
        val target = file(name, true); attributes(target)
        val temp = File.createTempFile(".rapier-stage-", ".tmp", target.parentFile)
        try { writers[id] = Writer(target, temp, FileOutputStream(temp), size, digest, owners.generation(target), guard = guard) }
        catch (error: Throwable) { Files.deleteIfExists(temp.toPath()); throw error }
    }
    @Synchronized fun beginDeletionWrite(id: String, name: String, size: Long, digest: String, expectedDigest: String?) {
        live()
        require(name == DELETE_RESERVE || name == "notes.json") { "Invalid deletion checkpoint target" }
        require(name != "notes.json" || expectedDigest != null) { "A deletion checkpoint must guard an existing index" }
        require(id.isNotBlank() && id.length <= 160 && !writers.containsKey(id)) { "Invalid write transfer" }
        require(size in 0..MAX_EXACT && digest.matches(hashPattern) && (expectedDigest == null || expectedDigest.matches(hashPattern))) { "Invalid deletion write proof" }
        val target = file(name); attributes(target)
        val temp = File.createTempFile(".rapier-stage-", ".tmp", target.parentFile)
        var output: FileOutputStream? = null
        try {
            output = FileOutputStream(temp)
            if (name == DELETE_RESERVE && size > 0) Os.posix_fallocate(output.fd, 0, size)
            writers[id] = Writer(target, temp, output, size, digest, owners.generation(target), guard = WriteGuard(expectedDigest))
        } catch (error: Throwable) {
            try { output?.close() } finally { Files.deleteIfExists(temp.toPath()) }; throw error
        }
    }
    @Synchronized override fun writeChunk(id: String, offset: Long, bytes: ByteArray, from: Int, to: Int): Long {
        live(); val writer = writers[id] ?: error("Unknown native write transfer")
        require(from in 0..to && to <= bytes.size) { "Invalid write range" }
        val size = to - from
        require(size in 1..CHUNK && offset == writer.offset && size <= writer.size - offset) { "Invalid write range" }
        writer.stream.write(bytes, from, size); writer.offset += size; return writer.offset
    }
    @Synchronized override fun commitWrite(id: String): Commit {
        live(); val writer = writers[id] ?: error("Unknown native write transfer")
        check(writer.offset == writer.size) { "The native write is incomplete" }
        writer.stream.fd.sync(); writer.stream.close()
        check(writer.temp.length() == writer.size && NoteFiles.sha(writer.temp) == writer.digest) { "The native temporary readback differs from the requested bytes" }
        file(writer.target.relativeTo(root).invariantSeparatorsPath)
        val kept = ArrayList<String>(); var recreated = false; var written = true
        owners.locked(writer.target) {
            if (writer.guard != null) {
                file(writer.target.relativeTo(root).invariantSeparatorsPath)
                val current = attributes(writer.target)
                val expected = writer.guard.expectedDigest
                if (if (expected == null) current != null else current == null || NoteFiles.sha(writer.target) != expected) {
                    written = false; return@locked
                }
            } else if (owners.generation(writer.target) != writer.generation) {
                val liveNow = attributes(writer.target)
                if (liveNow == null) recreated = true
                else if (liveNow.size() > 0L && NoteFiles.sha(writer.target) != writer.digest) {
                    kept.add(NoteFiles.keepCopy(writer.target, writer.target, owners).relativeTo(root).invariantSeparatorsPath)
                }
            }
            Files.move(writer.temp.toPath(), writer.target.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
            NoteFiles.syncDirectory(writer.target.parentFile!!)
            owners.bump(writer.target)
        }
        if (!written) {
            Files.deleteIfExists(writer.temp.toPath()); writers.remove(id)
            return Commit(emptyList(), false, false)
        }
        check(writer.target.length() == writer.size && NoteFiles.sha(writer.target) == writer.digest) { "The native file did not keep the published bytes" }
        writers.remove(id)
        return Commit(kept, recreated)
    }
    @Synchronized override fun abortWrite(id: String) {
        val writer = writers.remove(id) ?: return
        try { writer.stream.close() } finally { Files.deleteIfExists(writer.temp.toPath()) }
    }
    private fun deletionNote(name: String) {
        require('/' !in name && '\\' !in name && name.none { it.code < 32 || it.code == 127 } &&
            (name.endsWith(".md", ignoreCase = true) && name.length > 3 ||
                name.isNotEmpty() && !name.startsWith('.') && name != "notes.json" && name != "rapier-backup.json" &&
                name.substringAfterLast('.', "").lowercase() in codeExtensions)) { "Invalid deletion note filename" }
    }
    private fun deletionOwned(name: String): Boolean {
        if (heldPattern.matches(name) || historyObjectPattern.matches(name)) return true
        val match = manifestPattern.matchEntire(name) ?: return false
        return match.groupValues[1].toLongOrNull()?.let { it in 1..MAX_EXACT } == true
    }
    private fun deletionDigest(target: File): String? = if (attributes(target) == null) null else NoteFiles.sha(target)
    @Synchronized fun observeDeletion(name: String): DeletionIdentity? {
        live(); deletionNote(name); val target = file(name)
        return owners.locked(target) {
            file(name)
            val digest = deletionDigest(target) ?: return@locked null
            val generation = owners.generation(target)
            check(generation in 0..MAX_EXACT) { "The native note generation is exhausted" }
            DeletionIdentity(digest, processEpoch, generation)
        }
    }
    @Synchronized fun detachDeletion(name: String, held: String, digest: String, epoch: String, generation: Long): String {
        live(); deletionNote(name)
        require(heldPattern.matches(held) && digest.matches(hashPattern) && epoch.matches(epochPattern) && generation in 0..MAX_EXACT) { "Invalid deletion identity" }
        val source = file(name); val target = file(held)
        return owners.locked(listOf(source, target)) {
            file(name); file(held)
            require(attributes(target) == null) { "The held deletion body already exists" }
            if (attributes(source) == null) return@locked "missing"
            if (epoch != processEpoch || owners.generation(source) != generation || NoteFiles.sha(source) != digest) return@locked "changed"
            Files.move(source.toPath(), target.toPath(), ATOMIC_MOVE)
            owners.bump(source); owners.bump(target); NoteFiles.syncDirectory(root)
            check(attributes(source) == null && deletionDigest(target) == digest) { "The native held body did not verify" }
            "detached"
        }
    }
    @Synchronized fun removeDeletion(name: String, digest: String): Boolean {
        live(); require((name == DELETE_RESERVE || deletionOwned(name)) && digest.matches(hashPattern)) { "Invalid owned deletion target" }
        val target = file(name)
        return owners.locked(target) {
            file(name)
            val current = deletionDigest(target) ?: return@locked true
            if (current != digest) return@locked false
            Files.delete(target.toPath()); owners.bump(target); NoteFiles.syncDirectory(target.parentFile!!)
            check(attributes(target) == null) { "The native owned deletion file was not removed" }; true
        }
    }
    @Synchronized fun writeDeletionFrame(slot: Int, expectedDigest: String?, bytes: ByteArray, reserveDigest: String?): Boolean {
        live()
        require(slot in 0..1 && bytes.size == DELETE_FRAME_BYTES && (expectedDigest == null || expectedDigest.matches(hashPattern)) &&
            (reserveDigest == null || reserveDigest.matches(hashPattern))) { "Invalid deletion frame proof" }
        val name = ".rapier-delete-$slot.bin"; val target = file(name); val reserve = file(DELETE_RESERVE)
        return owners.locked(if (reserveDigest == null) listOf(target) else listOf(target, reserve)) {
            file(name); file(DELETE_RESERVE)
            val info = attributes(target)
            if (expectedDigest == null) { if (info != null) return@locked false }
            else {
                if (info?.size() != DELETE_FRAME_BYTES.toLong() || NoteFiles.sha(target) != expectedDigest) return@locked false
                val prior = target.readBytes()
                require((0 until DELETE_HEADER_BYTES).all { prior[it] == bytes[it] }) { "A deletion frame cannot replace its ownership header" }
            }
            if (reserveDigest != null && deletionDigest(reserve) != reserveDigest) return@locked false
            fun writePayload(channel: FileChannel, offset: Int) {
                channel.position(offset.toLong()); val input = ByteBuffer.wrap(bytes, offset, bytes.size - offset)
                while (input.hasRemaining()) if (channel.write(input) <= 0) throw IOException("The deletion frame write did not advance")
                channel.force(true)
                check(channel.size() == DELETE_FRAME_BYTES.toLong()) { "The deletion frame length changed" }
            }
            if (expectedDigest == null) {
                val temp = File(root, ".rapier-stage-delete-${UUID.randomUUID()}.tmp")
                var created = false; var published = false
                try {
                    val descriptor = Os.open(temp.path, OsConstants.O_CREAT or OsConstants.O_EXCL or OsConstants.O_WRONLY or OsConstants.O_NOFOLLOW, 384)
                    created = true
                    FileOutputStream(descriptor).use { output ->
                        Os.posix_fallocate(output.fd, 0, DELETE_FRAME_BYTES.toLong())
                        writePayload(output.channel, 0)
                    }
                    check(temp.readBytes().contentEquals(bytes)) { "The native initial frame did not verify" }
                    file(name)
                    if (attributes(target) != null) return@locked false
                    Files.move(temp.toPath(), target.toPath(), ATOMIC_MOVE); published = true
                } finally { if (created && !published) Files.deleteIfExists(temp.toPath()) }
            } else FileChannel.open(target.toPath(), WRITE, NOFOLLOW_LINKS).use { channel ->
                check(channel.size() == DELETE_FRAME_BYTES.toLong()) { "The deletion frame size changed" }
                writePayload(channel, DELETE_HEADER_BYTES)
            }
            owners.bump(target); NoteFiles.syncDirectory(root)
            check(target.readBytes().contentEquals(bytes)) { "The native deletion frame did not verify" }
            if (reserveDigest != null) {
                if (deletionDigest(reserve) != reserveDigest) return@locked false
                Files.delete(reserve.toPath()); owners.bump(reserve); NoteFiles.syncDirectory(root)
                check(attributes(reserve) == null) { "The deletion reserve was not released" }
            }
            true
        }
    }
    @Synchronized override fun beginRecording(name: String): Long {
        live(); check(prepared) { "The native folder has not been prepared" }
        require(recordingPartial.matches(name)) { "This is not an unfinished recording" }
        val target = file(name)
        FileChannel.open(target.toPath(), CREATE_NEW, WRITE, NOFOLLOW_LINKS).use { it.force(true) }
        NoteFiles.syncDirectory(root)
        check(attributes(target)?.size() == 0L) { "The unfinished recording could not be started safely" }
        return 0
    }
    @Synchronized override fun appendRecording(name: String, offset: Long, bytes: ByteArray, from: Int, to: Int): Long {
        live(); check(prepared) { "The native folder has not been prepared" }
        require(recordingPartial.matches(name)) { "This is not an unfinished recording" }
        require(from in 0..to && to <= bytes.size) { "Invalid recording byte range" }
        val size = to - from
        require(offset >= 0 && offset <= MAX_EXACT - size && size <= CHUNK) { "Invalid recording byte range" }
        val target = file(name)
        require(attributes(target) != null) { "The unfinished recording is missing" }
        FileChannel.open(target.toPath(), READ, WRITE, NOFOLLOW_LINKS).use { channel ->
            check(channel.size() == offset) { "The unfinished recording changed. Its bytes were kept." }
            channel.position(offset)
            val input = ByteBuffer.wrap(bytes, from, size)
            while (input.hasRemaining()) channel.write(input)
            channel.force(true)
            val end = offset + size
            check(channel.size() == end) { "The recording byte count changed during append" }
            val tail = ByteArray(size); val back = ByteBuffer.wrap(tail); channel.position(offset)
            while (back.hasRemaining()) if (channel.read(back) <= 0) throw IOException("The last recording chunk could not be read back")
            check((0 until size).all { tail[it] == bytes[from + it] }) { "The last recording chunk could not be verified. Keep the audio captured so far." }
            return end
        }
    }
    @Synchronized override fun remove(name: String) {
        live(); check(prepared) { "The native folder has not been prepared" }
        val target = file(name); if (attributes(target) == null) return
        owners.locked(target) { Files.delete(target.toPath()); NoteFiles.syncDirectory(target.parentFile!!); owners.bump(target) }
        check(attributes(target) == null) { "The native folder still holds the removed file" }
    }
    @Synchronized override fun close() {
        closed = true
        for (id in readers.keys.toList()) runCatching { closeRead(id) }
        for (id in writers.keys.toList()) runCatching { abortWrite(id) }
    }
    companion object {
        const val CHUNK = 48 * 1024
        private const val MAX_EXACT = 9_007_199_254_740_991L
        private const val DELETE_FRAME_BYTES = 4096
        private const val DELETE_HEADER_BYTES = 256
        private const val DELETE_RESERVE = ".rapier-delete-reserve.bin"
        private val hashPattern = Regex("[0-9a-f]{64}")
        private val epochPattern = Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
        private val heldPattern = Regex("\\.rapier-delete-[0-9a-f]{32}\\.held")
        private val historyObjectPattern = Regex("history/(?:texts|blobs)/[0-9a-f]{64}")
        private val manifestPattern = Regex("history/manifests/[A-Za-z0-9][A-Za-z0-9._-]{0,63}!([1-9][0-9]*)\\.json")
        private val codeExtensions = ("txt js mjs cjs ts tsx jsx json jsonc html htm xml xhtml vue svelte css scss sass less styl " +
            "py rb go rs php cs fs fsx java kt swift m mm c h cpp cc cxx hpp hh zig sh bash zsh fish ps1 psm1 psd1 yml yaml toml ini " +
            "cfg conf env properties sql lua r dart vb pl pm ex exs erl hrl clj cljs scala groovy nim graphql gql proto diff patch " +
            "tex rst adoc asciidoc tf tfvars hcl sol gradle log csv tsv").split(' ').toSet()
        private val processEpoch = UUID.randomUUID().toString()
        private val processStarted = System.currentTimeMillis()
        private val cleanedRoots = mutableSetOf<String>()
        private val recordingPartial = Regex("\\.rapier-recording-[a-f0-9]{32}-[A-Za-z0-9_.%~-]{1,144}\\.partial")
    }
}
