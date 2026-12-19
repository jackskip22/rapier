package app.rapier

import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.NoSuchFileException
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.BasicFileAttributes
import java.security.MessageDigest

internal class NativeShareInbox(private val noBackup: File) {
    data class Input(val name: String, val mime: String, val caption: String = "", val open: () -> InputStream)
    data class Entry(val id: String, val name: String, val mime: String, val size: Long, val digest: String, val caption: String)
    data class ShareScan(val bytes: Long = 0, val incomplete: Boolean = false, val errors: Int = 0)
    private val root = File(noBackup, "shared-notes")

    @Synchronized fun contains(batch: String): Boolean {
        require(BATCH.matches(batch))
        val held = anchor() as? Anchor.Open ?: return false
        val directory = File(root, batch)
        if (locate(directory, held.fence) != Child.Ready) return false
        entries(directory)
        return true
    }

    @Synchronized fun stage(batch: String, inputs: List<Input>) {
        require(BATCH.matches(batch)) { "Invalid share identity" }
        if (inputs.isEmpty()) return
        if (Files.isSymbolicLink(noBackup.toPath())) error("The share inbox could not be opened")
        if (!noBackup.isDirectory && !noBackup.mkdirs()) error("The share inbox could not be opened")
        if (Files.isSymbolicLink(noBackup.toPath()) || anchor() !is Anchor.Open) error("The share inbox could not be opened")
        if (Files.isSymbolicLink(root.toPath())) error("The share inbox could not be opened")
        check(root.isDirectory || root.mkdirs()) { "The share inbox could not be opened" }
        val fence = (anchor() as? Anchor.Open ?: error("The share inbox could not be opened")).fence
        val destination = File(root, batch)
        if (Files.isSymbolicLink(destination.toPath())) error("The share inbox could not be opened")
        if (destination.isDirectory) { entries(destination); return }
        val temp = File(root, ".$batch.pending")
        if (Files.isSymbolicLink(temp.toPath())) error("The share inbox could not be opened")
        if (temp.exists()) {
            RapierStorageAccount.deleteWithinFence(temp, fence)
            check(!temp.exists()) { "The share inbox could not be opened" }
        }
        check(temp.mkdir())
        try {
            var total = 0L
            val rows = inputs.mapIndexed { i, input ->
                require(supported(input.mime)) { "This shared file type is not supported" }
                total += exactUtf8(input.caption).size
                require(total <= MAX_BYTES) { "Shared files exceed the Notes attachment limit" }
                val name = input.name.replace(Regex("[\\\\/\\p{Cntrl}]"), "_").take(240).ifBlank { "shared" }
                val file = File(temp, "$i.bytes")
                val digest = MessageDigest.getInstance("SHA-256")
                var size = 0L
                input.open().use { source -> FileOutputStream(file).use { out ->
                    val buffer = ByteArray(65536)
                    while (true) {
                        val n = source.read(buffer)
                        if (n < 0) break
                        if (n == 0) continue
                        size += n; total += n
                        require(total <= MAX_BYTES) { "Shared files exceed the Notes attachment limit" }
                        out.write(buffer, 0, n); digest.update(buffer, 0, n)
                    }
                    out.fd.sync()
                } }
                val hash = digest.digest().toHex()
                check(file.length() == size && hash == FileInputStream(file).use { source ->
                    val verified = MessageDigest.getInstance("SHA-256"); val buffer = ByteArray(65536)
                    while (true) { val n = source.read(buffer); if (n < 0) break; verified.update(buffer, 0, n) }
                    verified.digest().toHex()
                }) { "Shared file readback failed" }
                Entry("$batch:$i", name, input.mime, size, hash, input.caption)
            }
            FileOutputStream(File(temp, "manifest")).use { output ->
                val data = DataOutputStream(output)
                data.writeInt(rows.size)
                for (row in rows) {
                    data.writeUTF(row.name); data.writeUTF(row.mime); data.writeLong(row.size); data.writeUTF(row.digest)
                    val caption = exactUtf8(row.caption); data.writeInt(caption.size); data.write(caption)
                }
                data.flush(); output.fd.sync()
            }
            Files.move(temp.toPath(), destination.toPath(), StandardCopyOption.ATOMIC_MOVE)
        } catch (error: Throwable) {
            if (!Files.isSymbolicLink(temp.toPath())) RapierStorageAccount.deleteWithinFence(temp, fence)
            throw error
        }
    }

    @Synchronized fun list(): List<Entry> {
        val held = anchor()
        if (held !is Anchor.Open || !root.exists()) return emptyList()
        val ranked = ArrayList<File>()
        try { Files.newDirectoryStream(root.toPath()).use { stream -> for (child in stream) ranked.add(child.toFile()) } }
        catch (_: IOException) { return emptyList() }
        ranked.sortWith(compareBy({ it.lastModified() }, { it.name }))
        val found = ArrayList<Entry>()
        for (directory in ranked) {
            if (locate(directory, held.fence) != Child.Ready) continue
            val all = try { entries(directory) } catch (_: Exception) { continue }
            val open = all.filterIndexed { index, _ -> !regularDone(directory, index) }
            if (open.isEmpty() && taken(directory, System.currentTimeMillis()) == Taken.Expired) {
                RapierStorageAccount.deleteWithinFence(directory, held.fence)
            }
            found.addAll(open)
        }
        return found
    }

    @Synchronized fun read(id: String, offset: Long, size: Int): ByteArray {
        val (directory, index) = locateId(id)
        val entry = entries(directory).getOrNull(index) ?: error("Unknown shared file")
        check(!regularDone(directory, index)) { "Shared file was already accepted" }
        require(offset >= 0 && size in 1..CHUNK && offset <= entry.size - size) { "Invalid shared file range" }
        val file = File(directory, "$index.bytes")
        if (refusesLink("shared-notes/${directory.name}/$index.bytes")) error("Shared file changed")
        check(file.length() == entry.size) { "Shared file changed" }
        return FileInputStream(file).use { input ->
            input.channel.position(offset)
            ByteArray(size).also { DataInputStream(input).readFully(it) }
        }
    }

    @Synchronized fun expiredAcknowledgedBytes(now: Long = System.currentTimeMillis()): Long {
        val scan = scanExpired(now)
        if (scan.errors > 0 || scan.incomplete) throw IOException("acknowledged share metadata was unreadable")
        return scan.bytes
    }

    @Synchronized fun scanExpired(
        now: Long = System.currentTimeMillis(),
        maxEntries: Int = RapierStorageAccount.MAX_ENTRIES,
        maxDepth: Int = RapierStorageAccount.MAX_DEPTH,
        entriesUsed: Int = 0,
        baseDepth: Int = 0,
        cancelled: () -> Boolean = { false },
    ): ShareScan {
        if (maxEntries < 0 || maxDepth < 0 || entriesUsed < 0 || baseDepth < 0) return ShareScan(incomplete = true, errors = 1)
        val budget = Budget(entriesUsed, maxEntries, maxDepth, cancelled)
        if (budget.exhausted()) return ShareScan(incomplete = true)
        when (val held = anchor()) {
            Anchor.Absent -> return ShareScan()
            is Anchor.Refused -> return ShareScan(incomplete = true, errors = 1)
            is Anchor.Open -> {
                if (!root.exists()) return ShareScan()
                if (budget.exhausted()) return ShareScan(incomplete = true)
                budget.entries++
                val children = try { Files.newDirectoryStream(root.toPath()) } catch (_: IOException) {
                    return ShareScan(incomplete = true, errors = budget.errors + 1)
                }
                var expiredBytes = 0L
                children.use { stream ->
                    for (child in stream) {
                        if (budget.exhausted()) break
                        budget.entries++
                        val directory = child.toFile()
                        when (locate(directory, held.fence)) {
                            Child.Skip -> {}
                            Child.Linked -> budget.incomplete = true
                            Child.Unreadable -> { budget.errors++; budget.incomplete = true }
                            Child.Ready -> when (taken(directory, now)) {
                                Taken.Unreadable -> { budget.errors++; budget.incomplete = true }
                                Taken.Open, Taken.Fresh -> {}
                                Taken.Expired -> {
                                    val size = bytesOf(directory, held.fence, baseDepth + 1, budget)
                                    if (size == null) budget.incomplete = true
                                    else if (expiredBytes > Long.MAX_VALUE - size) { budget.errors++; budget.incomplete = true }
                                    else expiredBytes += size
                                }
                            }
                        }
                    }
                }
                if (budget.incomplete || budget.errors > 0) return ShareScan(bytes = 0, incomplete = true, errors = budget.errors)
                return ShareScan(bytes = expiredBytes)
            }
        }
    }

    @Synchronized fun reclaimAcknowledged(now: Long = System.currentTimeMillis(), cancelled: () -> Boolean = { false }): RapierStorageAccount.Removed {
        when (val held = anchor()) {
            Anchor.Absent -> return RapierStorageAccount.Removed()
            is Anchor.Refused -> return RapierStorageAccount.Removed(failures = 1)
            is Anchor.Open -> {
                if (!root.exists()) return RapierStorageAccount.Removed()
                var removed = RapierStorageAccount.Removed()
                val children = try { Files.newDirectoryStream(root.toPath()) } catch (_: IOException) {
                    return RapierStorageAccount.Removed(failures = 1)
                }
                children.use { stream ->
                    for (child in stream) {
                        if (cancelled()) break
                        val directory = child.toFile()
                        when (locate(directory, held.fence)) {
                            Child.Skip, Child.Linked -> {}
                            Child.Unreadable -> removed += RapierStorageAccount.Removed(failures = 1)
                            Child.Ready -> when (taken(directory, now)) {
                                Taken.Unreadable -> removed += RapierStorageAccount.Removed(failures = 1)
                                Taken.Open, Taken.Fresh -> {}
                                Taken.Expired -> removed += RapierStorageAccount.deleteWithinFence(directory, held.fence)
                            }
                        }
                    }
                }
                return removed
            }
        }
    }

    @Synchronized fun ack(id: String, digest: String) {
        val (directory, index) = locateId(id)
        val entry = entries(directory).getOrNull(index) ?: error("Unknown shared file")
        require(entry.digest == digest) { "Shared file acknowledgement changed" }
        val done = File(directory, "$index.done")
        if (Files.isSymbolicLink(done.toPath())) error("The share inbox could not be opened")
        if (!done.exists()) {
            val temp = File(directory, "$index.ack")
            if (Files.isSymbolicLink(temp.toPath())) error("The share inbox could not be opened")
            FileOutputStream(temp).use { out -> out.write(digest.toByteArray()); out.fd.sync() }
            Files.move(temp.toPath(), done.toPath(), StandardCopyOption.ATOMIC_MOVE)
        }
        val bytes = File(directory, "$index.bytes")
        if (!Files.isSymbolicLink(bytes.toPath())) bytes.delete()
    }

    private fun locateId(id: String): Pair<File, Int> {
        val split = id.split(':')
        require(split.size == 2 && BATCH.matches(split[0]) && split[1].matches(Regex("0|[1-9][0-9]*"))) { "Invalid shared file identity" }
        return File(root, split[0]) to split[1].toInt()
    }

    private fun entries(directory: File): List<Entry> {
        val held = anchor() as? Anchor.Open ?: error("The share inbox could not be opened")
        if (locate(directory, held.fence) != Child.Ready) error("The share inbox could not be opened")
        val manifest = File(directory, "manifest")
        if (refusesLink("shared-notes/${directory.name}/manifest")) error("The share inbox could not be opened")
        return DataInputStream(FileInputStream(manifest)).use { data ->
            val count = data.readInt(); require(count > 0 && count <= manifest.length() / 66)
            List(count) { index ->
                val name = data.readUTF(); val mime = data.readUTF(); val size = data.readLong(); val hash = data.readUTF()
                require(size in 0..MAX_BYTES && supported(mime) && hash.matches(Regex("[a-f0-9]{64}")))
                val length = data.readInt(); require(length in 0..MAX_BYTES.toInt())
                val caption = ByteArray(length).also { data.readFully(it) }.toString(Charsets.UTF_8)
                Entry("${directory.name}:$index", name, mime, size, hash, caption)
            }.also { check(data.read() == -1) }
        }
    }

    private fun anchor(): Anchor {
        if (Files.isSymbolicLink(noBackup.toPath())) return Anchor.Refused
        if (!noBackup.exists()) return Anchor.Absent
        val attrs = readAttrs(noBackup) ?: return Anchor.Refused
        if (!attrs.isDirectory || attrs.isSymbolicLink) return Anchor.Refused
        val fence = try { noBackup.canonicalFile } catch (_: IOException) { return Anchor.Refused }
        if (Files.isSymbolicLink(noBackup.toPath())) return Anchor.Refused
        if (Files.isSymbolicLink(root.toPath())) return Anchor.Refused
        if (!root.exists()) return Anchor.Open(fence)
        if (refusesLink("shared-notes")) return Anchor.Refused
        val rootAttrs = readAttrs(root) ?: return Anchor.Refused
        if (!rootAttrs.isDirectory || rootAttrs.isSymbolicLink) return Anchor.Refused
        val real = try { root.canonicalFile } catch (_: IOException) { return Anchor.Refused }
        if (!RapierStorageAccount.withinFence(real, fence)) return Anchor.Refused
        return Anchor.Open(fence)
    }

    private fun refusesLink(relative: String): Boolean {
        var path = noBackup.toPath()
        if (Files.isSymbolicLink(path)) return true
        for (part in relative.split('/')) {
            if (part.isEmpty() || part == "." || part == "..") return true
            path = path.resolve(part)
            if (Files.isSymbolicLink(path)) return true
        }
        return false
    }

    private fun locate(directory: File, fence: File): Child {
        val name = directory.name
        if (!BATCH.matches(name)) return Child.Skip
        if (refusesLink("shared-notes/$name")) return Child.Linked
        val attrs = try { Files.readAttributes(directory.toPath(), BasicFileAttributes::class.java, NOFOLLOW_LINKS) }
            catch (_: NoSuchFileException) { return Child.Skip }
            catch (_: IOException) { return Child.Unreadable }
        if (attrs.isSymbolicLink) return Child.Linked
        if (!attrs.isDirectory) return Child.Skip
        val real = try { directory.canonicalFile } catch (_: IOException) { return Child.Unreadable }
        if (!RapierStorageAccount.withinFence(real, fence)) return Child.Linked
        return Child.Ready
    }

    private fun acknowledgement(directory: File): Int? {
        val manifest = File(directory, "manifest")
        if (refusesLink("shared-notes/${directory.name}/manifest")) return null
        val length = try { Files.size(manifest.toPath()) } catch (_: IOException) { return null }
        return try {
            DataInputStream(FileInputStream(manifest)).use { data ->
                val count = data.readInt()
                if (count <= 0 || count.toLong() > length / 66) return null
                repeat(count) {
                    val name = data.readUTF()
                    val mime = data.readUTF()
                    val size = data.readLong()
                    val hash = data.readUTF()
                    if (name.isEmpty() || size !in 0..MAX_BYTES || !supported(mime) || !hash.matches(Regex("[a-f0-9]{64}"))) return null
                    val caption = data.readInt()
                    if (caption !in 0..MAX_BYTES.toInt()) return null
                    skipFully(data, caption)
                }
                if (data.read() != -1) return null
                count
            }
        } catch (_: Exception) { null }
    }

    private fun taken(directory: File, now: Long): Taken {
        val count = acknowledgement(directory) ?: return Taken.Unreadable
        for (index in 0 until count) {
            val done = File(directory, "$index.done")
            val attrs = try { Files.readAttributes(done.toPath(), BasicFileAttributes::class.java, NOFOLLOW_LINKS) }
                catch (_: NoSuchFileException) { return Taken.Open }
                catch (_: IOException) { return Taken.Unreadable }
            if (attrs.isSymbolicLink || !attrs.isRegularFile) return Taken.Unreadable
        }
        val manifest = try { Files.readAttributes(File(directory, "manifest").toPath(), BasicFileAttributes::class.java, NOFOLLOW_LINKS) }
            catch (_: IOException) { return Taken.Unreadable }
        if (manifest.isSymbolicLink || !manifest.isRegularFile) return Taken.Unreadable
        return if (now - manifest.lastModifiedTime().toMillis() > KEEP_TAKEN_MS) Taken.Expired else Taken.Fresh
    }

    private fun regularDone(directory: File, index: Int): Boolean {
        val attrs = try { Files.readAttributes(File(directory, "$index.done").toPath(), BasicFileAttributes::class.java, NOFOLLOW_LINKS) }
            catch (_: IOException) { return false }
        return !attrs.isSymbolicLink && attrs.isRegularFile
    }

    private fun bytesOf(dir: File, fence: File, depth: Int, budget: Budget): Long? {
        if (budget.cancelled()) { budget.incomplete = true; return null }
        if (depth > budget.maxDepth || Files.isSymbolicLink(dir.toPath())) { budget.incomplete = true; return null }
        val real = try { dir.canonicalFile } catch (_: IOException) { budget.errors++; budget.incomplete = true; return null }
        if (!RapierStorageAccount.withinFence(real, fence)) { budget.incomplete = true; return null }
        var total = 0L
        val children = try { Files.newDirectoryStream(dir.toPath()) } catch (_: IOException) { budget.errors++; budget.incomplete = true; return null }
        children.use { stream ->
            for (child in stream) {
                if (budget.exhausted()) return null
                budget.entries++
                val attrs = try { Files.readAttributes(child, BasicFileAttributes::class.java, NOFOLLOW_LINKS) }
                    catch (_: IOException) { budget.errors++; budget.incomplete = true; return null }
                if (attrs.isSymbolicLink) { budget.incomplete = true; return null }
                val file = child.toFile()
                val childReal = try { file.canonicalFile } catch (_: IOException) { budget.errors++; budget.incomplete = true; return null }
                if (!RapierStorageAccount.withinFence(childReal, fence)) { budget.incomplete = true; return null }
                if (attrs.isDirectory) {
                    val sub = bytesOf(file, fence, depth + 1, budget) ?: return null
                    if (total > Long.MAX_VALUE - sub) { budget.errors++; budget.incomplete = true; return null }
                    total += sub
                } else if (attrs.isRegularFile) {
                    val size = attrs.size()
                    if (size < 0 || total > Long.MAX_VALUE - size) { budget.errors++; budget.incomplete = true; return null }
                    total += size
                }
            }
        }
        return total
    }

    private fun readAttrs(file: File): BasicFileAttributes? = try {
        Files.readAttributes(file.toPath(), BasicFileAttributes::class.java, NOFOLLOW_LINKS)
    } catch (_: IOException) { null }

    private fun skipFully(data: InputStream, count: Int) {
        var left = count
        val buffer = ByteArray(minOf(8192, maxOf(count, 1)))
        while (left > 0) {
            val n = data.read(buffer, 0, minOf(buffer.size, left))
            if (n < 0) throw java.io.EOFException()
            left -= n
        }
    }

    private class Budget(var entries: Int, val maxEntries: Int, val maxDepth: Int, val cancelled: () -> Boolean) {
        var incomplete = false
        var errors = 0
        fun exhausted(): Boolean {
            if (cancelled() || entries >= maxEntries) { incomplete = true; return true }
            return false
        }
    }

    private sealed class Anchor {
        data object Absent : Anchor()
        data object Refused : Anchor()
        data class Open(val fence: File) : Anchor()
    }
    private enum class Child { Skip, Linked, Unreadable, Ready }
    private enum class Taken { Open, Fresh, Expired, Unreadable }

    companion object {
        const val CHUNK = 65536
        const val MAX_BYTES = 300_000_000L
        private const val KEEP_TAKEN_MS = 7L * 24 * 3600 * 1000
        const val CONVERT = "jxl-"
        private val BATCH = Regex("(?:$CONVERT)?[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}")
        fun supported(mime: String) = mime.startsWith("text/") || mime.startsWith("image/") ||
            mime == "application/pdf" || mime == "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        fun exactUtf8(text: String): ByteArray {
            val buffer = Charsets.UTF_8.newEncoder().onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
                .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT).encode(java.nio.CharBuffer.wrap(text))
            return ByteArray(buffer.remaining()).also { buffer.get(it) }
        }
    }
}
