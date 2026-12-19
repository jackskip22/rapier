package app.rapier.sync

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.NoSuchFileException
import java.nio.file.attribute.BasicFileAttributes
import java.nio.file.StandardCopyOption
import java.security.MessageDigest

internal fun privateCustodyEntry(file: File): BasicFileAttributes? = try {
    val parent = file.parentFile ?: throw IllegalArgumentException()
    if (!Files.readAttributes(parent.toPath(), BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS).isDirectory)
        throw IllegalArgumentException()
    try { Files.readAttributes(file.toPath(), BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS) }
    catch (_: NoSuchFileException) {
        Files.newDirectoryStream(parent.toPath()).use { entries ->
            if (entries.any { it.fileName.toString() == file.name }) throw IllegalArgumentException()
        }
        null
    }
} catch (_: Exception) { throw Refusal("STORAGE", "Private custody could not be read. The originals are kept.") }

class PlainSpool(private val root: File, private val budgetBytes: Long = 512L * 1024 * 1024, private val durability: FileDurability = Durable.JVM) {
    private val createLocks = java.util.concurrent.ConcurrentHashMap<String, Any>()
    private data class CachedJob(val receiptKey: Any?, val receiptSize: Long, val receiptMtimeNs: Long,
        val bodyKey: Any?, val bodySize: Long, val bodyMtimeNs: Long, val job: Job)
    private val cachedJobs = HashMap<String, CachedJob>()
    private var cachedUsedBytes: Long? = null
    data class Job(val id: String, val destinationId: String, val area: String, val name: String,
        val count: Long, val hash: String, val ifAbsent: Boolean, val ifRev: String?, val body: File, val op: String)
    val recovered: Int
    init {
        require(budgetBytes > 0)
        if (!root.isDirectory && !root.mkdirs()) throw Refusal("STORAGE", "Private staging is unavailable.")
        val abandoned = entries().filter { it.isDirectory && Regex("\\.[a-f0-9]{32}\\.(?:pending|complete)").matches(it.name) }
        if (abandoned.any { it.name.endsWith(".complete") }) durability.syncDirectory(root)
        abandoned.forEach { if (!it.deleteRecursively()) throw Refusal("STORAGE", "Private staging is unavailable.") }
        recovered = abandoned.size
        if (recovered > 0) durability.syncDirectory(root)
    }
    private fun attrStamp(file: File): Triple<Any?, Long, Long>? = try {
        val attr = Files.readAttributes(file.toPath(), BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
        if (!attr.isRegularFile) null else Triple(attr.fileKey(), attr.size(), attr.lastModifiedTime().to(java.util.concurrent.TimeUnit.NANOSECONDS))
    } catch (_: Exception) { null }
    private fun directoryBytes(dir: File): Long {
        val list = dir.listFiles() ?: return 0L
        var total = 0L
        for (entry in list) total += if (entry.isDirectory) directoryBytes(entry) else entry.length()
        return total
    }
    private fun usedBytes(): Long = cachedUsedBytes ?: directoryBytes(root).also { cachedUsedBytes = it }
    private fun writeTracked(file: File, bytes: ByteArray) {
        val before = if (file.isFile) file.length() else 0L
        try {
            durability.write(file, bytes)
            synchronized(this) { cachedUsedBytes = cachedUsedBytes?.let { (it - before + file.length()).coerceAtLeast(0L) } }
        } catch (error: Exception) {
            synchronized(this) { cachedUsedBytes = null }
            throw error
        }
    }
    private fun validate(destination: String, area: String, name: String, count: Long, hash: String, ifAbsent: Boolean, ifRev: String?, op: String) {
        if (!SyncPolicy.opaqueId.matches(destination)) throw Refusal("AUTHORITY", "Choose the sync folder approved in Rapier Sync.")
        try { SyncProtocol.plainName(area, name) } catch (error: ProtocolRefusal) { throw Refusal(error.code, error.message ?: "") }
        SyncPolicy.byteCount(count)
        if (!Regex("[a-f0-9]{64}").matches(hash)) throw Refusal("DIGEST", "The file did not arrive whole; nothing was written.")
        if (ifAbsent == (ifRev != null)) throw Refusal("CONDITIONAL", "A file is written only as new or over the revision last read.")
        if (ifRev != null && !SyncProtocol.PLAIN_REVISION.matches(ifRev)) throw Refusal("PROTOCOL", "The condition is not a revision.")
        if (op !in setOf("put", "remove") || op == "remove" && ifAbsent) throw Refusal("PROTOCOL", "The operation needs its original condition.")
    }
    @Synchronized fun stage(destination: String, area: String, name: String, count: Long, hash: String,
        ifAbsent: Boolean, ifRev: String?, source: InputStream, admission: () -> Unit = {}): Job =
        stageNamed(destination, area, name, count, hash, ifAbsent, ifRev, source, null, "put", admission)
    @Synchronized internal fun stageNamed(destination: String, area: String, name: String, count: Long, hash: String,
        ifAbsent: Boolean, ifRev: String?, source: InputStream, jobId: String?, op: String, admission: () -> Unit = {}): Job {
        validate(destination, area, name, count, hash, ifAbsent, ifRev, op)
        if (jobId != null && !SyncPolicy.opaqueId.matches(jobId)) throw Refusal("PROTOCOL", "The queued write has an invalid identity.")
        val named = if (jobId != null) job(jobId) else null
        if (named != null && (named.destinationId != destination || named.area != area || named.name != name ||
            named.count != count || named.hash != hash || named.ifAbsent != ifAbsent || named.ifRev != ifRev || named.op != op))
            throw Refusal("CONFLICT", "The queued write identity already belongs to another write.")
        val duplicate = named ?: if (jobId == null) jobs().firstOrNull { it.destinationId == destination && it.area == area && it.name == name &&
            it.count == count && it.hash == hash && it.ifAbsent == ifAbsent && it.ifRev == ifRev && it.op == op } else null
        val used = usedBytes()
        if (duplicate == null && count > budgetBytes - used) throw Refusal("STORAGE", "Storage is full. Free some space, then try again.")
        if (duplicate != null) {
            val digest = MessageDigest.getInstance("SHA-256"); val buffer = ByteArray(65536); var total = 0L
            while (true) {
                admission()
                val n = source.read(buffer); if (n < 0) break; if (n == 0) continue
                total += n
                if (total > count) throw Refusal("DIGEST", "The file did not arrive whole; nothing was written.")
                digest.update(buffer, 0, n)
            }
            if (total != count || SyncPolicy.hex(digest.digest()) != hash) throw Refusal("DIGEST", "The file did not arrive whole; nothing was written.")
            admission()
            return duplicate
        }
        val id = jobId ?: Durable.random(); val pending = File(root, ".$id.pending"); val published = File(root, id)
        if (!pending.mkdir()) throw Refusal("STORAGE", "Private staging is unavailable.")
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            FileOutputStream(File(pending, "body")).use { output ->
                val buffer = ByteArray(65536); var total = 0L
                while (true) {
                    admission()
                    val n = source.read(buffer); if (n < 0) break; if (n == 0) continue
                    total += n
                    if (total > count) throw Refusal("DIGEST", "The file did not arrive whole; nothing was written.")
                    output.write(buffer, 0, n); digest.update(buffer, 0, n)
                }
                if (total != count || SyncPolicy.hex(digest.digest()) != hash) throw Refusal("DIGEST", "The file did not arrive whole; nothing was written.")
                output.fd.sync()
            }
            val receipt = ByteArrayOutputStream().also { buffer ->
                DataOutputStream(buffer).use { output ->
                    output.writeInt(2); output.writeUTF(id); output.writeUTF(destination); output.writeUTF(area)
                    output.writeUTF(name); output.writeLong(count); output.writeUTF(hash)
                    output.writeBoolean(ifAbsent); output.writeBoolean(ifRev != null); ifRev?.let(output::writeUTF)
                    output.writeUTF(op)
                }
            }.toByteArray()
            FileOutputStream(File(pending, "receipt")).use { output ->
                output.write(receipt); output.write(MessageDigest.getInstance("SHA-256").digest(receipt)); output.fd.sync()
            }
            durability.syncDirectory(pending)
            admission()
            Files.move(pending.toPath(), published.toPath(), StandardCopyOption.ATOMIC_MOVE)
            durability.syncDirectory(root)
            val publishedBytes = directoryBytes(published)
            val verified = read(published)
            cachedUsedBytes = cachedUsedBytes?.let { it + publishedBytes }
            return verified
        } catch (error: Exception) {
            cachedUsedBytes = null
            cachedJobs.remove(id)
            throw error
        } finally { if (pending.exists()) pending.deleteRecursively() }
    }
    private fun entries(): Array<File> = root.listFiles() ?: throw Refusal("STORAGE", "Private staging is unavailable.")
    @Synchronized internal fun job(operationId: String): Job? {
        if (!SyncPolicy.opaqueId.matches(operationId)) throw Refusal("PROTOCOL", "The queued write has an invalid identity.")
        val dir = File(root, operationId)
        val entry = privateCustodyEntry(dir) ?: return null
        if (!entry.isDirectory) throw Refusal("STORAGE", "Private staging is unavailable.")
        return read(dir)
    }
    @Synchronized fun jobs(): List<Job> {
        val dirs = entries().filter { it.isDirectory && SyncPolicy.opaqueId.matches(it.name) }.sortedBy { it.name }
        if (cachedJobs.isNotEmpty()) {
            val live = dirs.mapTo(HashSet(dirs.size * 2 + 1)) { it.name }
            cachedJobs.keys.retainAll(live)
        }
        return dirs.map(::readCached)
    }
    private fun readCached(dir: File): Job {
        val cached = cachedJobs[dir.name]
        if (cached != null) {
            val rStamp = attrStamp(File(dir, "receipt"))
            val bStamp = attrStamp(File(dir, "body"))
            if (rStamp != null && bStamp != null && rStamp.first != null && bStamp.first != null &&
                rStamp.first == cached.receiptKey && rStamp.second == cached.receiptSize && rStamp.third == cached.receiptMtimeNs &&
                bStamp.first == cached.bodyKey && bStamp.second == cached.bodySize && bStamp.third == cached.bodyMtimeNs)
                return cached.job
        }
        return read(dir)
    }
    @Synchronized internal fun retirementJob(operationId: String, allowAbsent: Boolean = false): Job? {
        if (!SyncPolicy.opaqueId.matches(operationId)) throw Refusal("PROTOCOL", "The queued write has an invalid identity.")
        val dir = File(root, operationId)
        val entry = privateCustodyEntry(dir)
        if (entry == null) {
            if (allowAbsent) return null
            throw Refusal("STORAGE", "The queued original could not be read. It was kept for review.")
        }
        if (!entry.isDirectory || listOf("receipt", "body").any { privateCustodyEntry(File(dir, it))?.isRegularFile != true })
            throw Refusal("STORAGE", "The queued original could not be read. It was kept for review.")
        return read(dir)
    }
    internal fun mutationAttempted(job: Job): Boolean {
        if (!SyncPolicy.opaqueId.matches(job.id) || job.body != File(File(root, job.id), "body"))
            throw Refusal("STORAGE", "The transfer receipt could not be read.")
        val attempt = File(job.body.parentFile, "attempt")
        val entry = privateCustodyEntry(attempt) ?: return false
        val expected = (job.id + "\n" + job.op + "\n" + job.hash + "\n").toByteArray(Charsets.UTF_8)
        try {
            if (!entry.isRegularFile || entry.size() != expected.size.toLong() || !attempt.readBytes().contentEquals(expected))
                throw IllegalArgumentException()
        } catch (_: Exception) { throw Refusal("STORAGE", "The transfer receipt could not be read.") }
        return true
    }
    @Synchronized private fun readBytes(job: Job, message: String): ByteArray = try {
        if (!SyncPolicy.opaqueId.matches(job.id) || readReceipt(File(root, job.id)) != job || job.body.length() != job.count)
            throw IllegalArgumentException()
        job.body.readBytes().also {
            if (it.size.toLong() != job.count || SyncPolicy.digest(it) != job.hash) throw IllegalArgumentException()
        }
    } catch (_: Exception) { throw Refusal("STORAGE", message) }
    @Synchronized internal fun retainedBytes(job: Job): ByteArray =
        readBytes(job, "The queued original could not be read.")
    @Synchronized internal fun fenceBatch(jobs: List<Job>, admission: () -> Unit) {
        if (jobs.isEmpty() || jobs.map { it.id }.toSet().size != jobs.size) throw Refusal("PROTOCOL", "The batch declaration is unreadable.")
        for (job in jobs) {
            admission()
            if (read(File(root, job.id)) != job || mutationAttempted(job)) throw Refusal("UNCONFIRMED", "The original batch outcome needs review.")
        }
        for (job in jobs) {
            admission()
            writeTracked(File(job.body.parentFile, "attempt"), (job.id + "\n" + job.op + "\n" + job.hash + "\n").toByteArray(Charsets.UTF_8))
        }
        for (job in jobs) { admission(); if (!mutationAttempted(job)) throw Refusal("STORAGE", "The batch attempt was not committed.") }
    }
    private fun readReceipt(dir: File): Job {
        val record = File(dir, "receipt")
        if (record.length() !in 33..65536) throw IllegalArgumentException()
        val sealed = record.readBytes(); val receipt = sealed.copyOfRange(0, sealed.size - 32)
        if (!MessageDigest.isEqual(sealed.copyOfRange(sealed.size - 32, sealed.size), MessageDigest.getInstance("SHA-256").digest(receipt))) throw IllegalArgumentException()
        return DataInputStream(ByteArrayInputStream(receipt)).use { input ->
            if (input.readInt() != 2 || input.readUTF() != dir.name) throw IllegalArgumentException()
            val destination = input.readUTF(); val area = input.readUTF(); val name = input.readUTF()
            val count = input.readLong(); val hash = input.readUTF(); val absent = input.readBoolean()
            val rev = if (input.readBoolean()) input.readUTF() else null
            val op = input.readUTF()
            validate(destination, area, name, count, hash, absent, rev, op)
            if (input.read() != -1) throw IllegalArgumentException()
            Job(dir.name, destination, area, name, count, hash, absent, rev, File(dir, "body"), op)
        }
    }
    private fun read(dir: File): Job {
        try {
            val job = readReceipt(dir)
            if (job.body.length() != job.count) throw IllegalArgumentException()
            val digest = MessageDigest.getInstance("SHA-256")
            job.body.inputStream().use { input -> val buffer = ByteArray(65536); while (true) { val n = input.read(buffer); if (n < 0) break; digest.update(buffer, 0, n) } }
            if (SyncPolicy.hex(digest.digest()) != job.hash) throw IllegalArgumentException()
            val rStamp = attrStamp(File(dir, "receipt")); val bStamp = attrStamp(job.body)
            if (rStamp != null && bStamp != null) synchronized(this) {
                cachedJobs[dir.name] = CachedJob(rStamp.first, rStamp.second, rStamp.third, bStamp.first, bStamp.second, bStamp.third, job)
            }
            return job
        } catch (_: Exception) {
            synchronized(this) { cachedJobs.remove(dir.name) }
            throw Refusal("STORAGE", "The file did not arrive whole; nothing was written.")
        }
    }
    private fun driveCreate(job: Job, marker: String, readAttempt: () -> Boolean): PlainCreateOperation {
        val record = File(job.body.parentFile, "drive-create")
        val providerId = Regex("[A-Za-z0-9_-]{1,256}")
        fun damaged(): Nothing = throw Refusal("STORAGE", "The create identity could not be read. The original is kept.")
        fun readTarget(): DriveCreate? = synchronized(this) {
            val sent = readAttempt()
            if (!record.exists()) { if (sent) damaged(); return@synchronized null }
            try {
                if (!record.isFile || record.length() !in 33..8192) damaged()
                val sealed = record.readBytes(); val bytes = sealed.copyOfRange(0, sealed.size - 32)
                if (!MessageDigest.isEqual(sealed.copyOfRange(sealed.size - 32, sealed.size), MessageDigest.getInstance("SHA-256").digest(bytes))) damaged()
                DataInputStream(ByteArrayInputStream(bytes)).use { input ->
                    if (input.readInt() != 1 || input.readUTF() != job.id || input.readUTF() != job.destinationId ||
                        input.readUTF() != job.area || input.readUTF() != job.name || input.readUTF() != job.hash || input.readUTF() != marker) damaged()
                    val target = DriveCreate(input.readUTF(), input.readUTF())
                    if (!providerId.matches(target.id) || !providerId.matches(target.parent) || input.read() != -1) damaged()
                    target
                }
            } catch (_: Exception) { damaged() }
        }
        return object : PlainCreateOperation {
            override val destinationId = job.destinationId
            override val area = job.area
            override val name = job.name
            override val attempted: Boolean get() = readAttempt()
            override fun readDriveCreate() = readTarget()
            override fun reserveDriveCreate(parent: String, allocate: () -> String): DriveCreate =
                synchronized(createLocks.getOrPut(job.id) { Any() }) {
                    if (!providerId.matches(parent)) damaged()
                    readTarget()?.let {
                        if (it.parent != parent) throw Refusal("AUTHORITY", "The connected storage changed. The original files are kept.")
                        return@synchronized it
                    }
                    val target = DriveCreate(allocate(), parent)
                    if (!providerId.matches(target.id)) damaged()
                    synchronized(this@PlainSpool) {
                        if (read(File(root, job.id)) != job) damaged()
                        val bytes = ByteArrayOutputStream().also { buffer -> DataOutputStream(buffer).use { output ->
                            output.writeInt(1); output.writeUTF(job.id); output.writeUTF(job.destinationId)
                            output.writeUTF(job.area); output.writeUTF(job.name); output.writeUTF(job.hash); output.writeUTF(marker)
                            output.writeUTF(target.id); output.writeUTF(target.parent)
                        } }.toByteArray()
                        writeTracked(record, bytes + MessageDigest.getInstance("SHA-256").digest(bytes))
                        if (readTarget() != target) damaged()
                    }
                    target
                }
        }
    }
    fun transfer(job: Job, verbs: PlainVerbs, admission: () -> Unit = {}): String =
        transferRetained(job, verbs, false, admission) ?: throw Refusal("PROTOCOL", "The upload has no revision.")
    internal fun transferRetained(job: Job, verbs: PlainVerbs, retain: Boolean = true, admission: () -> Unit = {}, beforeMutation: () -> Unit = {}): String? =
        verbs.withAdmission(admission) { transferAdmitted(job, verbs, retain, admission, beforeMutation) }
    private fun transferAdmitted(job: Job, verbs: PlainVerbs, retain: Boolean, admission: () -> Unit, beforeMutation: () -> Unit): String? {
        admission()
        val attempt = File(job.body.parentFile, "attempt")
        val fence = (job.id + "\n" + job.op + "\n" + job.hash + "\n").toByteArray(Charsets.UTF_8)
        fun wasAttempted(): Boolean = mutationAttempted(job)
        val attempted = wasAttempted()
        val destination = verbs.destinations.resolve(job.destinationId)
        val create = if (job.op == "put" && job.ifAbsent && destination.service == "drive") driveCreate(job, destination.marker, ::wasAttempted) else null
        create?.readDriveCreate()
        return verbs.withCreateOperation(create) {
            val sharedMedia = create == null && job.area in setOf("attachments", "audio", ".rapier-settings")
            val currentMedia = if (sharedMedia) verbs.media(job.destinationId, job.area, job.name) else null
            val current = if (sharedMedia) null else verbs.get(job.destinationId, job.area, job.name)
            val currentPresent = currentMedia != null || current != null
            val currentRev = currentMedia?.rev ?: current?.rev
            val currentSize = currentMedia?.size ?: current?.bytes?.size?.toLong()
            val currentHash = currentMedia?.sha256 ?: current?.sha256
            admission()
            if (job.op == "remove" && !currentPresent || job.op == "put" && currentPresent && currentSize == job.count && currentHash == job.hash) {
                beforeMutation()
                admission()
                if (!retain) acknowledge(job)
                return@withCreateOperation currentRev
            }
            if (attempted) throw Refusal("UNCONFIRMED", "The transfer outcome needs review. The original is kept.")
            if (job.op == "remove" && (!currentPresent || currentRev != job.ifRev || currentHash != job.hash || currentSize != job.count))
                throw Refusal("CONFLICT", "The file changed since it was read; nothing was removed.")
            admission()
            val bytes = readBytes(job, "The file did not arrive whole; nothing was written.")
            admission()
            val beforeWrite = { admission(); beforeMutation(); admission(); writeTracked(attempt, fence) }
            val confirmed = if (job.op == "put") {
                verbs.putConfirmed(job.destinationId, job.area, job.name, bytes, job.count, job.hash, job.ifAbsent, job.ifRev, beforeWrite)
            } else {
                verbs.remove(job.destinationId, job.area, job.name, job.ifRev!!, beforeWrite)
                admission()
                verbs.get(job.destinationId, job.area, job.name)
            }
            admission()
            if (job.op == "remove" && confirmed != null || job.op == "put" && (confirmed == null || confirmed.bytes.size.toLong() != job.count || confirmed.sha256 != job.hash))
                throw Refusal("UNCONFIRMED", "The transfer outcome needs review. The original is kept.")
            admission()
            if (!retain) acknowledge(job)
            confirmed?.rev
        }
    }
    @Synchronized internal fun acknowledge(job: Job) {
        val dir = File(root, job.id)
        if (!SyncPolicy.opaqueId.matches(job.id) || read(dir) != job) throw Refusal("STORAGE", "The file did not arrive whole; nothing was written.")
        val removedBytes = directoryBytes(dir)
        cachedJobs.remove(job.id)
        val completed = File(root, ".${job.id}.complete")
        try {
            Files.move(dir.toPath(), completed.toPath(), StandardCopyOption.ATOMIC_MOVE)
            durability.syncDirectory(root)
            if (!completed.deleteRecursively()) throw Refusal("STORAGE", "Private staging is unavailable.")
            durability.syncDirectory(root)
            cachedUsedBytes = cachedUsedBytes?.let { (it - removedBytes).coerceAtLeast(0L) }
        } catch (error: Exception) {
            cachedUsedBytes = null
            throw error
        }
    }
}
