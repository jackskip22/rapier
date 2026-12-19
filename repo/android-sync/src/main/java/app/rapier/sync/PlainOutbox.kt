package app.rapier.sync

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.attribute.BasicFileAttributes
import java.security.MessageDigest

class PlainOutbox(private val root: File, budgetBytes: Long = 512L * 1024 * 1024, private val durability: FileDurability = Durable.JVM) {
    companion object {
        const val MAX_BATCH_FILES = 512
        const val WAVE_FILES = 16
        const val MAX_DEPENDENCIES = 64
        const val MAX_DEPENDENCY_BYTES = 32768
        fun dependencies(text: String): List<Dependency> {
            if (text.toByteArray(Charsets.UTF_8).size > MAX_DEPENDENCY_BYTES) throw Refusal("SIZE", "The dependency declaration exceeds its admitted size.")
            val values = try { org.json.JSONArray(text) } catch (_: Exception) { throw Refusal("PROTOCOL", "The dependency declaration is unreadable.") }
            if (values.length() > MAX_DEPENDENCIES) throw Refusal("SIZE", "The dependency declaration exceeds its admitted size.")
            val seen = HashSet<Pair<String, String>>()
            return (0 until values.length()).map { at ->
                val row = values.optJSONObject(at) ?: throw Refusal("PROTOCOL", "The dependency declaration is unreadable.")
                if (row.keys().asSequence().toSet() != setOf("area", "name", "sha256", "size")) throw Refusal("PROTOCOL", "The dependency declaration is unreadable.")
                val area = row.opt("area") as? String ?: throw Refusal("PROTOCOL", "The dependency declaration is unreadable.")
                val name = row.opt("name") as? String ?: throw Refusal("PROTOCOL", "The dependency declaration is unreadable.")
                val hash = row.opt("sha256") as? String ?: throw Refusal("PROTOCOL", "The dependency declaration is unreadable.")
                val size = when (val value = row.opt("size")) { is Int -> value.toLong(); is Long -> value; else -> throw Refusal("PROTOCOL", "The dependency declaration is unreadable.") }
                val dependency = Dependency(area, name, hash, size)
                validateDependency(dependency)
                if (!seen.add(area to name)) throw Refusal("PROTOCOL", "A dependency was declared more than once.")
                dependency
            }
        }
        private fun validateDependency(value: Dependency) {
            if (value.area !in setOf("attachments", "audio", ".rapier-settings") || !Regex("[a-f0-9]{64}").matches(value.sha256)) throw Refusal("PROTOCOL", "The dependency declaration is unreadable.")
            try { SyncProtocol.plainName(value.area, value.name) } catch (error: ProtocolRefusal) { throw Refusal(error.code, error.message ?: "") }
            SyncPolicy.byteCount(value.size)
        }
    }
    data class Dependency(val area: String, val name: String, val sha256: String, val size: Long)
    data class Row(val operationId: String, val destination: String, val area: String, val name: String, val op: String,
        val size: Long, val sha256: String, val ifAbsent: Boolean, val ifRev: String?,
        val state: String = "staged", val rev: String? = null, val code: String? = null, val sequence: Long = 1,
        val batchId: String = operationId, val batchIndex: Int = 0, val batchSize: Int = 1,
        val dependencies: List<Dependency> = emptyList(), val published: Boolean = false, val acknowledgedAs: String? = null)
    data class Drain(val verified: Int, val held: Int, val retry: Boolean, val daily: Boolean = false)
    private val spool: PlainSpool
    private val receipts: File
    private val control: File
    private val batches: File
    private data class Batch(val id: String, val destination: String, val sequence: Long, val operations: List<Pair<String, String>>,
        val github: GitHubAuthority? = null)
    private data class Retirement(val destination: String, val sha256: String)
    private data class CohortMember(val id: String, val sha256: String, val fingerprint: String?, val body: Boolean, val acknowledged: Boolean = false)
    private data class Cohort(val id: String, val destination: String, val manifestSha256: String?, val members: List<CohortMember>)
    private data class CohortInspection(val members: List<CohortMember>, val manifestSha256: String?, val eligible: Boolean)
    data class RetiredBatch(val batchId: String, val operations: List<Pair<String, String>>)
    data class GitHubAuthority(val place: String, val expectedHead: String)
    data class GitHubReceipt(val id: String, val rev: String?, val sha256: String?)
    data class GitHubPublication(val id: String, val place: String, val expectedHead: String,
        val commit: String, val tree: String, val receipts: List<GitHubReceipt>)
    data class GitHubRefusal(val id: String, val authority: GitHubAuthority, val operations: List<Pair<String, String>>)
    data class Snapshot(val rows: List<Row>, val retirements: List<RetiredBatch>, val publications: List<GitHubPublication> = emptyList(),
        val refusals: List<GitHubRefusal> = emptyList())
    private data class FileStamp(val key: Any?, val size: Long, val mtimeNs: Long)
    private data class DirStamp(val key: Any?, val mtimeNs: Long)
    private data class CachedRow(val stamp: FileStamp?, val row: Row, val fingerprint: String)
    private data class CachedBatch(val stamp: FileStamp?, val batch: Batch)
    private val retiredBatches: File
    private val githubAttempts: File
    private val githubResults: File
    private val retirements: File
    private val retirementLock = Any()
    private val drainLock = Any()
    private val receiptCache = HashMap<String, CachedRow>()
    private val activeReceiptIds = HashSet<String>()
    private val batchMembers = HashMap<String, MutableSet<String>>()
    private val batchCache = HashMap<String, CachedBatch>()
    private val activeBatchIds = HashSet<String>()
    private var maxBatchSequence = 0L
    private var custodyInitialized = false
    private var receiptsDirStamp: DirStamp? = null
    private var batchesDirStamp: DirStamp? = null
    private var cohortsCache: List<Cohort>? = null
    private var cohortsDirStamp: DirStamp? = null
    @Volatile private var active: Set<String> = emptySet()
    @Volatile private var epoch = 0L
    private var committing = 0
    init {
        if (!root.isDirectory && !root.mkdirs()) throw Refusal("STORAGE", "Private staging is unavailable.")
        spool = PlainSpool(File(root, "jobs"), budgetBytes, durability)
        receipts = File(root, "receipts").apply { if (!isDirectory && !mkdirs()) throw Refusal("STORAGE", "Private staging is unavailable.") }
        control = File(root, "control")
        batches = File(root, "batches").apply { if (!isDirectory && !mkdirs()) throw Refusal("STORAGE", "Private staging is unavailable.") }
        retirements = File(root, "retired").apply { if (!isDirectory && !mkdirs()) throw Refusal("STORAGE", "Private staging is unavailable.") }
        retiredBatches = File(root, "retired-batches").apply { if (!isDirectory && !mkdirs()) throw Refusal("STORAGE", "Private staging is unavailable.") }
        githubAttempts = File(root, "github-attempts").apply { if (!isDirectory && !mkdirs()) throw Refusal("STORAGE", "Private staging is unavailable.") }
        githubResults = File(root, "github-results").apply { if (!isDirectory && !mkdirs()) throw Refusal("STORAGE", "Private staging is unavailable.") }
    }

    private fun fileStamp(file: File): FileStamp? = try {
        val attr = Files.readAttributes(file.toPath(), BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
        if (!attr.isRegularFile) null else FileStamp(attr.fileKey(), attr.size(), attr.lastModifiedTime().to(java.util.concurrent.TimeUnit.NANOSECONDS))
    } catch (_: Exception) { null }
    private fun dirStamp(dir: File): DirStamp? = try {
        val attr = Files.readAttributes(dir.toPath(), BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
        if (!attr.isDirectory) null else DirStamp(attr.fileKey(), attr.lastModifiedTime().to(java.util.concurrent.TimeUnit.NANOSECONDS))
    } catch (_: Exception) { null }

    private fun id(value: String) { if (!SyncPolicy.opaqueId.matches(value)) throw Refusal("PROTOCOL", "The queued write has an invalid identity.") }
    private fun entries(dir: File): Array<File> = dir.listFiles() ?: throw Refusal("STORAGE", "Private staging is unavailable.")
    private fun bodyBinding(row: Row): List<Any?> = listOf(row.operationId, row.destination, row.area, row.name, row.op, row.size, row.sha256, row.ifAbsent, row.ifRev)
    private fun bodyBinding(job: PlainSpool.Job): List<Any?> = listOf(job.id, job.destinationId, job.area, job.name, job.op, job.count, job.hash, job.ifAbsent, job.ifRev)
    private fun binding(row: Row): List<Any?> = bodyBinding(row) + listOf(row.batchId, row.batchIndex, row.batchSize, row.dependencies)
    private fun fingerprint(row: Row): String = SyncPolicy.digest(ByteArrayOutputStream().also { buffer -> DataOutputStream(buffer).use { out ->
        for (value in listOf(row.operationId, row.destination, row.area, row.name, row.op, row.sha256, row.ifRev ?: "", row.batchId)) out.writeUTF(value)
        out.writeLong(row.size); out.writeBoolean(row.ifAbsent); out.writeInt(row.batchIndex); out.writeInt(row.batchSize)
        out.writeInt(row.dependencies.size)
        for (value in row.dependencies) { out.writeUTF(value.area); out.writeUTF(value.name); out.writeUTF(value.sha256); out.writeLong(value.size) }
    } }.toByteArray())
    private fun job(operationId: String): PlainSpool.Job = spool.job(operationId)
        ?: throw Refusal("STORAGE", "The queued original could not be read. It was kept for review.")

    fun enqueue(operationId: String, destination: String, area: String, name: String, op: String,
        size: Long, sha256: String, ifAbsent: Boolean, ifRev: String?, source: InputStream, admission: () -> Unit): Row {
        stage(operationId, destination, area, name, op, size, sha256, ifAbsent, ifRev,
            operationId, 0, 1, emptyList(), source, admission)
        commitBatch(destination, operationId, listOf(operationId), admission)
        return row(destination, operationId)
    }

    @Synchronized fun stage(operationId: String, destination: String, area: String, name: String, op: String,
        size: Long, sha256: String, ifAbsent: Boolean, ifRev: String?, batchId: String, batchIndex: Int, batchSize: Int,
        dependencies: List<Dependency>, source: InputStream, admission: () -> Unit): Row {
        admission(); id(operationId); id(destination); id(batchId)
        refuseRetiredBatch(destination, batchId)
        try { SyncProtocol.plainName(area, name) } catch (error: ProtocolRefusal) { throw Refusal(error.code, error.message ?: "") }
        SyncPolicy.byteCount(size)
        if (!Regex("[a-f0-9]{64}").matches(sha256) || ifAbsent == (ifRev != null) ||
            ifRev != null && !SyncProtocol.PLAIN_REVISION.matches(ifRev) || op !in setOf("put", "remove") || op == "remove" && ifAbsent ||
            batchSize !in 1..MAX_BATCH_FILES || batchIndex !in 0 until batchSize || dependencies.size > MAX_DEPENDENCIES)
            throw Refusal("PROTOCOL", "The queued write has an invalid operation, condition or batch declaration.")
        val copiedDependencies = dependencies.map { it.copy().also(::validateDependency) }
        if (copiedDependencies.map { it.area to it.name }.toSet().size != copiedDependencies.size) throw Refusal("PROTOCOL", "A dependency was declared more than once.")
        val requested = Row(operationId, destination, area, name, op, size, sha256, ifAbsent, ifRev,
            sequence = batchIndex.toLong() + 1, batchId = batchId, batchIndex = batchIndex, batchSize = batchSize, dependencies = copiedDependencies)
        fun admitted() { admission(); refuseRetired(destination, operationId, sha256) }
        admitted()
        reconcileCustody()
        val storedFile = File(receipts, operationId)
        val stored = if (storedFile.isFile) readCachedRow(storedFile).row else null
        if (stored != null && binding(stored) != binding(requested)) throw Refusal("CONFLICT", "The queued write identity already belongs to another write.")
        val sameBatch = batchMembers[batchId].orEmpty()
        if (stored == null && (batchId in batchCache || File(batches, batchId).exists() ||
            sameBatch.any { memberId -> receiptCache[memberId]?.row?.let { it.destination == destination && it.state != "reserved" && (it.batchSize != batchSize || it.batchIndex == batchIndex) } == true }))
            throw Refusal("CONFLICT", "The batch position already belongs to another write.")
        if (stored?.state == "acknowledged") {
            verify(source, size, sha256, ::admitted)
            return stored
        }
        if (stored == null && receiptCache.size >= 100_000)
            throw Refusal("STORAGE", "Storage is full. Free some space, then try again.")
        admitted()
        try {
            ensureOrder()
            val reserved = stored ?: requested.copy(state = "reserved").also(::write)
            if (!control.isFile) writeControl(destination)
            spool.stageNamed(destination, area, name, size, sha256, ifAbsent, ifRev, source, operationId, op, ::admitted)
            admitted()
            return if (reserved.state == "reserved") reserved.copy(state = "staged").also(::write) else reserved
        } catch (error: Exception) {
            try { reconcileCustody() } catch (recovery: Exception) { error.addSuppressed(recovery) }
            throw error
        }
    }

    @Synchronized fun commitBatch(destination: String, batchId: String, operationIds: List<String>, admission: () -> Unit = {}): Int =
        commitBatchOwned(destination, batchId, operationIds, null, admission)
    @Synchronized fun commitGitHubBatch(destination: String, batchId: String, operationIds: List<String>, place: String,
        expectedHead: String, admission: () -> Unit = {}): Int {
        if (place.isEmpty() || place.toByteArray(Charsets.UTF_8).size > 4096 || place.any { it.code < 32 || it.code == 127 } ||
            !Regex("[a-f0-9]{40}").matches(expectedHead)) throw Refusal("CONDITIONAL", "The GitHub batch needs its original observed place and head.")
        return commitBatchOwned(destination, batchId, operationIds, GitHubAuthority(place, expectedHead), admission)
    }
    private fun commitBatchOwned(destination: String, batchId: String, operationIds: List<String>, github: GitHubAuthority?, admission: () -> Unit): Int {
        admission(); id(destination); id(batchId)
        refuseRetiredBatch(destination, batchId)
        if (operationIds.size !in 1..MAX_BATCH_FILES || operationIds.toSet().size != operationIds.size) throw Refusal("PROTOCOL", "The batch declaration is unreadable.")
        operationIds.forEach(::id)
        reconcileCustody()
        val selected = operationIds.mapIndexed { index, operationId ->
            val cached = receiptCache[operationId]?.takeIf { it.row.destination == destination && it.row.state != "reserved" }
                ?: throw Refusal("CONFLICT", "The complete batch has not arrived.")
            val row = cached.row
            if (row.batchId != batchId || row.batchIndex != index || row.batchSize != operationIds.size) throw Refusal("CONFLICT", "The batch order belongs to another declaration.")
            cached
        }
        val presentInBatch = batchMembers[batchId].orEmpty().count { memberId ->
            receiptCache[memberId]?.row?.let { it.destination == destination && it.state != "reserved" } == true
        }
        if (presentInBatch != operationIds.size) throw Refusal("CONFLICT", "The batch membership belongs to another declaration.")
        val bindings = selected.map { it.row.operationId to it.fingerprint }
        val file = File(batches, batchId)
        if (file.exists()) {
            val saved = readCachedBatch(file).batch
            if (saved.destination != destination || saved.operations != bindings || saved.github != github) throw Refusal("CONFLICT", "The batch identity already belongs to another declaration.")
            return operationIds.size
        }
        synchronized(retirementLock) {
            if (cohorts().any { it.destination == destination && it.members.any { member -> !member.acknowledged } })
                throw Refusal("BUSY", "Acknowledge the previous retirement proof before admitting another batch.")
        }
        for (priorId in activeBatchIds.toList()) {
            val previous = batchCache[priorId]?.batch ?: throw damagedOrder()
            if (previous.destination != destination) continue
            val prior = previous.operations.map { (operationId, _) ->
                receiptCache[operationId]?.row?.takeIf { it.destination == destination && it.state != "reserved" } ?: throw damagedOrder()
            }
            val verified = prior.all { it.state == "verified" || it.state == "acknowledged" && it.acknowledgedAs == "verified" }
            if (!verified && !prior.all { it.state == "acknowledged" })
                throw Refusal("BUSY", "Reconcile the previous batch before admitting another one.")
        }
        for (cached in selected) {
            val row = cached.row
            if (row.state != "staged" || row.published) throw Refusal("CONFLICT", "The complete batch is not available for admission.")
            refuseRetired(destination, row.operationId, row.sha256)
        }
        admission()
        if (github != null && selected.size > 1 && selected.sumOf { it.row.size } > GitHubPlainStore.MAX_BATCH_BYTES)
            throw Refusal("TOO_LARGE", "The core-declared GitHub batch exceeds its packing allowance.")
        val batch = Batch(batchId, destination, nextSequence(), bindings, github)
        writeBatch(batch)
        reconcileCustody()
        return operationIds.size
    }

    private fun readCachedRow(file: File): CachedRow {
        val stamp = fileStamp(file)
        val cached = receiptCache[file.name]
        if (cached != null && stamp != null && stamp.key != null && cached.stamp == stamp) return cached
        val row = read(file)
        val fp = if (cached != null && bodyBinding(cached.row) == bodyBinding(row) &&
            cached.row.batchId == row.batchId && cached.row.batchIndex == row.batchIndex &&
            cached.row.batchSize == row.batchSize && cached.row.dependencies == row.dependencies) cached.fingerprint else fingerprint(row)
        return CachedRow(stamp, row, fp).also { receiptCache[file.name] = it }
    }
    private fun readCachedBatch(file: File): CachedBatch {
        val stamp = fileStamp(file)
        val cached = batchCache[file.name]
        if (cached != null && stamp != null && stamp.key != null && cached.stamp == stamp) return cached
        val batch = readBatch(file)
        return CachedBatch(stamp, batch).also { batchCache[file.name] = it }
    }

    private fun loadCustody(jobs: List<PlainSpool.Job>, forceDirectoryScan: Boolean): Boolean {
        val rDir = dirStamp(receipts) ?: throw Refusal("STORAGE", "Private staging is unavailable.")
        val bDir = dirStamp(batches) ?: throw Refusal("STORAGE", "Private staging is unavailable.")
        var needFullScan = !custodyInitialized || forceDirectoryScan || rDir != receiptsDirStamp || bDir != batchesDirStamp
        if (!needFullScan) {
            for (opId in activeReceiptIds) {
                val stamp = fileStamp(File(receipts, opId))
                if (stamp == null || stamp.key == null || receiptCache[opId]?.stamp != stamp) { needFullScan = true; break }
            }
        }
        if (!needFullScan) {
            for (job in jobs) {
                val stamp = fileStamp(File(receipts, job.id))
                if (stamp == null || stamp.key == null || receiptCache[job.id]?.stamp != stamp) { needFullScan = true; break }
            }
        }
        if (!needFullScan) {
            for (batchId in activeBatchIds) {
                val stamp = fileStamp(File(batches, batchId))
                if (stamp == null || stamp.key == null || batchCache[batchId]?.stamp != stamp) { needFullScan = true; break }
            }
        }
        if (needFullScan) {
            val batchFiles = entries(batches).filter { SyncPolicy.opaqueId.matches(it.name) }
            val liveBatches = batchFiles.mapTo(HashSet(batchFiles.size * 2 + 1)) { it.name }
            batchCache.keys.retainAll(liveBatches)
            for (file in batchFiles) readCachedBatch(file)
            val order = currentSequence()
            if (batchCache.values.any { it.batch.sequence > order } ||
                batchCache.values.mapTo(HashSet(batchCache.size * 2 + 1)) { it.batch.sequence }.size != batchCache.size)
                throw damagedOrder()
            maxBatchSequence = batchCache.values.maxOfOrNull { it.batch.sequence } ?: 0L

            val receiptFiles = entries(receipts).filter { SyncPolicy.opaqueId.matches(it.name) }
            val liveReceipts = receiptFiles.mapTo(HashSet(receiptFiles.size * 2 + 1)) { it.name }
            receiptCache.keys.retainAll(liveReceipts)
            activeReceiptIds.clear()
            batchMembers.clear()
            for (file in receiptFiles) {
                if (forceDirectoryScan && privateCustodyEntry(file)?.isRegularFile != true) throw damagedOrder()
                val cached = readCachedRow(file)
                batchMembers.getOrPut(cached.row.batchId) { HashSet() }.add(cached.row.operationId)
                if (cached.row.state != "acknowledged") activeReceiptIds.add(cached.row.operationId)
            }

            activeBatchIds.clear()
            for (cb in batchCache.values) {
                val batch = cb.batch
                var anyUnacknowledged = false
                for ((index, pair) in batch.operations.withIndex()) {
                    val cr = receiptCache[pair.first] ?: throw damagedOrder()
                    val row = cr.row
                    if (row.destination != batch.destination || row.batchId != batch.id || row.batchIndex != index ||
                        row.batchSize != batch.operations.size || cr.fingerprint != pair.second) throw damagedOrder()
                    if (row.state != "acknowledged") anyUnacknowledged = true
                }
                if (anyUnacknowledged) activeBatchIds.add(batch.id)
            }
            for (cr in receiptCache.values) {
                if (cr.row.published && cr.row.batchId !in batchCache) throw damagedOrder()
            }
            receiptsDirStamp = dirStamp(receipts)
            batchesDirStamp = dirStamp(batches)
            custodyInitialized = true
            return true
        } else {
            val order = currentSequence()
            if (maxBatchSequence > order) throw damagedOrder()
            for (batchId in activeBatchIds) {
                val batch = batchCache[batchId]?.batch ?: throw damagedOrder()
                for ((index, pair) in batch.operations.withIndex()) {
                    val cr = receiptCache[pair.first] ?: throw damagedOrder()
                    val row = cr.row
                    if (row.destination != batch.destination || row.batchId != batch.id || row.batchIndex != index ||
                        row.batchSize != batch.operations.size || cr.fingerprint != pair.second) throw damagedOrder()
                }
            }
            for (opId in activeReceiptIds) {
                val cr = receiptCache[opId] ?: throw damagedOrder()
                if (cr.row.published && cr.row.batchId !in batchCache) throw damagedOrder()
            }
            return false
        }
    }

    @Synchronized private fun reconcileCustody() {
        try {
            val jobs = spool.jobs()
            val fullScan = loadCustody(jobs, forceDirectoryScan = false)
            val batchesToCheck = if (fullScan) batchCache.values.map { it.batch } else activeBatchIds.map { batchCache[it]?.batch ?: throw damagedOrder() }
            for (batch in batchesToCheck) if (batch.github != null) readGitHubResult(batch)?.let { result ->
                for (receipt in result.receipts) {
                    val operationId = receipt.id; val revision = receipt.rev
                    val row = receiptCache[operationId]?.row ?: throw damagedOrder()
                    if ((row.op == "put") != (revision != null)) throw damagedOrder()
                    if (row.state == "queued" || row.state == "staged" || row.state == "held" && row.code == "UNCONFIRMED") {
                        write(row.copy(state = "verified", code = null, rev = revision, published = true))
                    }
                }
            }
            for (batch in batchesToCheck) if (batch.github != null && headRefused(batch)) {
                for ((opId, _) in batch.operations) {
                    val row = receiptCache.getValue(opId).row
                    if (row.state == "queued" || row.state == "staged") {
                        write(row.copy(state = "held", code = "CONFLICT", published = true))
                    }
                }
            }
            val jobIds = HashSet<String>(jobs.size * 2 + 1)
            for (job in jobs) {
                jobIds.add(job.id)
                var row = receiptCache[job.id]?.row ?: throw damagedOrder()
                if (bodyBinding(row) != bodyBinding(job)) throw damagedOrder()
                if (row.published && row.batchId !in batchCache) throw damagedOrder()
                val committed = row.batchId in batchCache
                if (row.state != "acknowledged" && retired(row.destination, row.operationId, row.sha256)) row = row.copy(state = "retired", code = null)
                else if (row.state == "reserved") row = row.copy(state = "staged")
                if (committed) {
                    if (row.state == "staged") row = row.copy(state = "queued")
                    row = row.copy(published = true)
                }
                if (row != receiptCache[job.id]?.row) write(row)
                if (row.state == "acknowledged") {
                    durability.syncDirectory(receipts)
                    spool.acknowledge(job)
                }
            }
            val conditionalByOp = synchronized(retirementLock) {
                val found = cohorts()
                if (found.isEmpty()) emptyMap()
                else HashMap<String, Pair<Cohort, CohortMember>>().also { map ->
                    for (cohort in found) for (member in cohort.members) map[member.id] = cohort to member
                }
            }
            val inspectIds = if (conditionalByOp.isEmpty()) activeReceiptIds.toList()
            else (activeReceiptIds + conditionalByOp.keys.filter { it in receiptCache }).toList()
            var removed = false
            for (opId in inspectIds) {
                val cached = receiptCache[opId] ?: continue
                val row = cached.row
                if (row.published && row.batchId !in batchCache) throw damagedOrder()
                val conditional = conditionalByOp[row.operationId]?.also { (cohort, member) ->
                    if (cohort.destination != row.destination || member.sha256 != row.sha256)
                        throw Refusal("CONFLICT", "The retirement proof belongs to another write.")
                }
                if (row.state != "acknowledged" && row.operationId !in jobIds && conditional != null) {
                    if (conditional.second.body || conditional.second.fingerprint != cached.fingerprint) throw damagedOrder()
                    if (row.state != "retired") write(row.copy(state = "retired", code = null))
                } else if (row.state == "reserved" && row.operationId !in jobIds) {
                    if (row.batchId in batchCache) throw damagedOrder()
                    if (!File(receipts, row.operationId).delete()) throw Refusal("STORAGE", "Private staging is unavailable.")
                    receiptCache.remove(row.operationId)
                    activeReceiptIds.remove(row.operationId)
                    batchMembers[row.batchId]?.let { set -> set.remove(row.operationId); if (set.isEmpty()) batchMembers.remove(row.batchId) }
                    removed = true
                } else if (row.state != "acknowledged" && row.operationId !in jobIds) throw damagedOrder()
            }
            if (removed) {
                durability.syncDirectory(receipts)
                receiptsDirStamp = dirStamp(receipts)
            }
        } catch (error: Exception) {
            custodyInitialized = false
            throw error
        }
    }

    @Synchronized fun rows(destination: String): List<Row> {
        id(destination)
        reconcileCustody()
        return receiptCache.values.asSequence()
            .map { it.row }
            .filter { it.destination == destination && it.state != "reserved" }
            .sortedWith(compareBy<Row> { batchCache[it.batchId]?.batch?.sequence ?: Long.MAX_VALUE }.thenBy { it.batchIndex })
            .toList()
    }
    @Synchronized fun readBody(destination: String, operationId: String): PlainSpool.Job {
        val row = row(destination, operationId)
        if (row.state == "acknowledged") throw Refusal("NOT_FOUND", "The queued write has already been acknowledged.")
        return job(operationId).also { if (bodyBinding(it) != bodyBinding(row)) throw Refusal("STORAGE", "The queued original could not be read. It was kept for review.") }
    }
    fun acknowledge(destination: String, operationId: String, sha256: String, disposition: String) {
        synchronized(drainLock) { synchronized(this) {
            id(destination); id(operationId)
            synchronized(retirementLock) {
                conditionalMember(destination, operationId, sha256)?.let { (cohort, member) ->
                    if (disposition != "kept") throw Refusal("CONFLICT", "An unsent original needs the core's kept disposition.")
                    val inspection = inspectCohort(cohort.destination, cohort.id, cohort.members.map { it.id }, cohort.members.map { it.sha256 }, cohort)
                    if (!inspection.eligible) throw Refusal("STORAGE", "The retirement proof conflicts with its history. The originals are kept.")
                    durability.syncDirectory(retiredBatches)
                    val file = File(receipts, operationId)
                    val row = privateCustodyEntry(file)?.let { if (!it.isRegularFile) throw damagedOrder(); readCachedRow(file).row }
                    val original = spool.retirementJob(operationId, allowAbsent = !member.body || row?.state == "acknowledged")
                    if (row != null && row.state != "acknowledged") write(row.copy(state = "acknowledged", code = null, acknowledgedAs = "kept"))
                    if (row != null) durability.syncDirectory(receipts)
                    original?.let(spool::acknowledge)
                    val acknowledged = cohort.copy(members = cohort.members.map { if (it.id == operationId) it.copy(acknowledged = true) else it })
                    writeCohort(acknowledged)
                    if (readCohort(File(retiredBatches, cohort.id)) != acknowledged) throw damagedCohort()
                    return
                }
            }
            if (disposition == "kept" && retired(destination, operationId, sha256)) {
                val file = File(receipts, operationId)
                if (!file.isFile) return
                val reservation = readCachedRow(file).row
                if (reservation.state == "reserved" && spool.job(operationId) == null) {
                    write(reservation.copy(state = "acknowledged", acknowledgedAs = "kept")); return
                }
            }
            val row = row(destination, operationId)
            if (row.sha256 != sha256) throw Refusal("DIGEST", "The queued original did not match the acknowledgement.")
            if (disposition !in setOf("verified", "kept")) throw Refusal("PROTOCOL", "The queued write acknowledgement was not recognized.")
            if (row.state == "acknowledged") {
                durability.syncDirectory(receipts)
                spool.job(operationId)?.let(spool::acknowledge)
                return
            }
            if (!(row.state == "verified" && disposition == "verified" || row.state in setOf("held", "retired") && disposition == "kept"))
                throw Refusal("CONFLICT", "Keep the queued original until its result has been saved locally.")
            val original = readBody(destination, operationId)
            write(row.copy(state = "acknowledged", code = null, acknowledgedAs = disposition))
            spool.acknowledge(original)
        } }
    }

    fun retireUnsentBatch(destination: String, batchId: String, operationIds: List<String>, sha256s: List<String>): Boolean {
        id(destination); id(batchId)
        val ids = operationIds.toList(); val hashes = sha256s.toList()
        if (ids.size !in 1..MAX_BATCH_FILES || ids.size != hashes.size || ids.toSet().size != ids.size)
            throw Refusal("PROTOCOL", "The batch retirement declaration is unreadable.")
        ids.forEach(::id)
        if (hashes.any { !Regex("[a-f0-9]{64}").matches(it) }) throw Refusal("DIGEST", "The batch originals did not match the retirement.")
        return synchronized(drainLock) { synchronized(this) { synchronized(retirementLock) {
            val all = cohorts()
            val previous = all.singleOrNull { it.id == batchId }
            if (previous != null && (previous.destination != destination || previous.members.map { it.id } != ids || previous.members.map { it.sha256 } != hashes))
                throw Refusal("CONFLICT", "The retirement proof belongs to another declaration.")
            if (all.any { it.id != batchId && it.members.any { member -> member.id in ids } })
                throw Refusal("CONFLICT", "An operation already belongs to another retirement proof.")
            val inspection = inspectCohort(destination, batchId, ids, hashes, previous)
            if (!inspection.eligible) false else {
                if (all.sumOf { it.members.size } + (if (previous == null) ids.size else 0) > 100_000) throw Refusal("STORAGE", "Storage is full. Free some space, then try again.")
                val proof = previous ?: Cohort(batchId, destination, inspection.manifestSha256, inspection.members)
                if (previous == null) writeCohort(proof) else durability.syncDirectory(retiredBatches)
                if (readCohort(File(retiredBatches, batchId)) != proof) throw damagedCohort()
                true
            }
        } } }
    }

    private fun inspectCohort(destination: String, batchId: String, ids: List<String>, hashes: List<String>, prior: Cohort?): CohortInspection {
        loadCustody(emptyList(), forceDirectoryScan = true)
        val batch = batchCache[batchId]?.batch
        if (batch != null && (batch.destination != destination || batch.operations.map { it.first } != ids))
            throw Refusal("CONFLICT", "The batch retirement belongs to another declaration.")
        val idsSet = ids.toHashSet()
        if (batchMembers[batchId].orEmpty().any { it !in idsSet })
            throw Refusal("CONFLICT", "The batch retirement omitted an admitted member.")
        val manifestHash = batch?.let { SyncPolicy.digest(batchBytes(it)) }
        if (prior != null && prior.manifestSha256 != manifestHash) throw damagedCohort()
        var eligible = if (batch != null) !gitHubAttempted(batch) else {
            if (privateCustodyEntry(File(githubAttempts, batchId)) != null || privateCustodyEntry(File(githubResults, batchId)) != null) throw damagedOrder()
            true
        }
        val members = ids.mapIndexed { index, operationId ->
            val cached = receiptCache[operationId]
            val row = cached?.row
            val saved = prior?.members?.get(index)
            if (row != null && (row.destination != destination || row.batchId != batchId || row.batchIndex != index || row.batchSize != ids.size))
                throw Refusal("CONFLICT", "An operation belongs to another batch declaration.")
            if (row != null && row.sha256 != hashes[index]) throw Refusal("DIGEST", "The batch originals did not match the retirement.")
            val rowFingerprint = cached?.fingerprint
            if (saved != null && saved.fingerprint != rowFingerprint) throw damagedCohort()
            val original = spool.retirementJob(operationId, allowAbsent = row == null || row.state == "acknowledged" || row.state == "reserved" && batch == null ||
                saved != null && !saved.body)
            if (original != null && (row == null || bodyBinding(original) != bodyBinding(row))) throw damagedOrder()
            if (saved != null && (saved.body && original == null && row?.state != "acknowledged" || !saved.body && original != null)) throw damagedCohort()
            val attempted = original?.let(spool::mutationAttempted) ?: false
            val ordinary = retirement(File(retirements, operationId))
            if (ordinary != null && (ordinary.destination != destination || ordinary.sha256 != hashes[index]))
                throw Refusal("CONFLICT", "An ordinary retirement belongs to another write.")
            if (row?.state == "retired" && ordinary == null && prior == null) throw damagedCohort()
            if (saved?.acknowledged == true && row != null && (row.state != "acknowledged" || row.acknowledgedAs != "kept")) throw damagedCohort()
            if (attempted || ordinary != null || row?.state in setOf("held", "verified") ||
                row?.state in setOf("retired", "acknowledged") && prior == null || row?.state == "acknowledged" && row.acknowledgedAs != "kept") eligible = false
            saved ?: CohortMember(operationId, hashes[index], rowFingerprint, original != null)
        }
        return CohortInspection(members, manifestHash, eligible)
    }

    @Synchronized fun retirementBatches(destination: String): List<RetiredBatch> = synchronized(retirementLock) {
        id(destination)
        val found = cohorts().filter { it.destination == destination }
        for (cohort in found) if (!inspectCohort(destination, cohort.id, cohort.members.map { it.id }, cohort.members.map { it.sha256 }, cohort).eligible)
            throw damagedCohort()
        if (found.isNotEmpty()) durability.syncDirectory(retiredBatches)
        found.filter { it.members.any { member -> !member.acknowledged } }.map { RetiredBatch(it.id, it.members.map { member -> member.id to member.sha256 }) }
    }

    @Synchronized fun snapshot(destination: String): Snapshot {
        val proofs = retirementBatches(destination)
        val proven = if (proofs.isEmpty()) emptySet() else proofs.flatMap { it.operations }.mapTo(HashSet()) { it.first }
        reconcileCustody()
        val activeRows = activeReceiptIds.asSequence()
            .mapNotNull { receiptCache[it]?.row }
            .filter { it.destination == destination && it.state != "reserved" && it.state != "acknowledged" && it.operationId !in proven }
            .sortedWith(compareBy<Row> { batchCache[it.batchId]?.batch?.sequence ?: Long.MAX_VALUE }.thenBy { it.batchIndex })
            .toList()
        val gitBatches = activeBatchIds.asSequence()
            .mapNotNull { batchCache[it]?.batch }
            .filter { it.destination == destination && it.github != null }
            .sortedBy { it.sequence }
            .toList()
        val publications = gitBatches.mapNotNull { batch ->
            val members = batch.operations.map { receiptCache[it.first]?.row?.takeIf { r -> r.destination == destination && r.state != "reserved" } ?: throw damagedOrder() }
            if (members.all { it.state == "acknowledged" } || members.any { it.state != "verified" && !(it.state == "acknowledged" && it.acknowledgedAs == "verified") }) null
            else readGitHubResult(batch) ?: throw damagedOrder()
        }
        val refusals = gitBatches.mapNotNull { batch ->
            val members = batch.operations.map { receiptCache.getValue(it.first).row }
            if (members.none { it.state == "held" } || !headRefused(batch) ||
                members.any { it.operationId in proven || !(it.state == "held" && it.code == "CONFLICT" || it.state == "acknowledged" && it.acknowledgedAs == "kept") }) null
            else GitHubRefusal(batch.id, requireNotNull(batch.github), members.map { it.operationId to it.sha256 })
        }
        return Snapshot(activeRows, proofs, publications, refusals)
    }
    private fun cohorts(): List<Cohort> {
        val stamp = dirStamp(retiredBatches)
        val cached = cohortsCache
        if (cached != null && cached.isEmpty() && stamp != null && stamp == cohortsDirStamp) return emptyList()
        val found = ArrayList<Cohort>(); val seen = HashSet<String>()
        for (file in entries(retiredBatches).filter { SyncPolicy.opaqueId.matches(it.name) }) {
            val cohort = readCohort(file)
            for (member in cohort.members) if (!seen.add(member.id) || seen.size > 100_000) throw damagedCohort()
            found.add(cohort)
        }
        cohortsCache = if (found.isEmpty()) emptyList() else null
        cohortsDirStamp = if (found.isEmpty()) stamp else null
        return found
    }
    private fun writeCohort(cohort: Cohort) {
        val bytes = ByteArrayOutputStream().also { buffer -> DataOutputStream(buffer).use { out ->
            out.writeInt(1); out.writeUTF(cohort.id); out.writeUTF(cohort.destination)
            out.writeBoolean(cohort.manifestSha256 != null); cohort.manifestSha256?.let(out::writeUTF)
            out.writeInt(cohort.members.size)
            for (member in cohort.members) {
                out.writeUTF(member.id); out.writeUTF(member.sha256)
                out.writeBoolean(member.fingerprint != null); member.fingerprint?.let(out::writeUTF)
                out.writeBoolean(member.body); out.writeBoolean(member.acknowledged)
            }
        } }.toByteArray()
        if (bytes.size > 131040) throw Refusal("SIZE", "The retirement declaration exceeds its admitted size.")
        cohortsCache = null; cohortsDirStamp = null
        durability.syncDirectory(root)
        durability.syncDirectory(root.parentFile ?: throw damagedCohort())
        durability.write(File(retiredBatches, cohort.id), seal(bytes))
    }
    private fun readCohort(file: File): Cohort = try {
        if (privateCustodyEntry(file)?.isRegularFile != true || file.length() !in 32..131072) throw IllegalArgumentException()
        val sealed = file.readBytes(); val bytes = sealed.copyOfRange(0, sealed.size - 32)
        if (!MessageDigest.isEqual(sealed.copyOfRange(sealed.size - 32, sealed.size), MessageDigest.getInstance("SHA-256").digest(bytes))) throw IllegalArgumentException()
        DataInputStream(ByteArrayInputStream(bytes)).use { input ->
            if (input.readInt() != 1) throw IllegalArgumentException()
            val batchId = input.readUTF(); val destination = input.readUTF(); id(batchId); id(destination)
            if (batchId != file.name) throw IllegalArgumentException()
            val manifest = if (input.readBoolean()) input.readUTF() else null
            if (manifest != null && !Regex("[a-f0-9]{64}").matches(manifest)) throw IllegalArgumentException()
            val count = input.readInt(); if (count !in 1..MAX_BATCH_FILES) throw IllegalArgumentException()
            val members = List(count) {
                val operationId = input.readUTF(); val hash = input.readUTF(); id(operationId)
                val fingerprint = if (input.readBoolean()) input.readUTF() else null
                val body = input.readBoolean(); val acknowledged = input.readBoolean()
                if (!Regex("[a-f0-9]{64}").matches(hash) || fingerprint != null && !Regex("[a-f0-9]{64}").matches(fingerprint) || body && fingerprint == null)
                    throw IllegalArgumentException()
                CohortMember(operationId, hash, fingerprint, body, acknowledged)
            }
            if (members.map { it.id }.toSet().size != members.size || input.read() != -1) throw IllegalArgumentException()
            Cohort(batchId, destination, manifest, members)
        }
    } catch (_: Exception) { throw damagedCohort() }
    private fun damagedCohort() = Refusal("STORAGE", "The whole-batch retirement proof could not be read. The originals are kept.")
    private fun conditionalMember(destination: String, operationId: String, sha256: String): Pair<Cohort, CohortMember>? = synchronized(retirementLock) {
        val found = cohorts().firstNotNullOfOrNull { cohort -> cohort.members.firstOrNull { it.id == operationId }?.let { cohort to it } } ?: return@synchronized null
        if (found.first.destination != destination || found.second.sha256 != sha256) throw Refusal("CONFLICT", "The retirement proof belongs to another write.")
        found
    }
    private fun refuseRetiredBatch(destination: String, batchId: String) = synchronized(retirementLock) {
        cohorts().firstOrNull { it.id == batchId }?.let {
            if (it.destination != destination) throw Refusal("CONFLICT", "The retirement proof belongs to another destination.")
            throw Refusal("RETIRED", "This batch was retired and cannot be admitted again.")
        }
    }

    fun retire(destination: String, operationId: String, sha256: String, cancel: () -> Unit = {}) {
        id(destination); id(operationId)
        if (!Regex("[a-f0-9]{64}").matches(sha256)) throw Refusal("DIGEST", "The queued original did not match the retirement.")
        synchronized(retirementLock) {
            val conditional = conditionalMember(destination, operationId, sha256)
            if (conditional != null) durability.syncDirectory(retiredBatches)
            else {
                val file = File(retirements, operationId)
                val saved = retirement(file)
                if (saved != null) {
                    if (saved.destination != destination || saved.sha256 != sha256) throw Refusal("CONFLICT", "This retirement belongs to another write.")
                    durability.syncDirectory(retirements)
                } else {
                    File(receipts, operationId).takeIf { it.isFile }?.let(::read)?.also {
                        if (it.destination != destination || it.sha256 != sha256) throw Refusal("CONFLICT", "This retirement belongs to another write.")
                    }
                    if (entries(retirements).count { SyncPolicy.opaqueId.matches(it.name) } >= 100_000) throw Refusal("STORAGE", "Storage is full. Free some space, then try again.")
                    val bytes = ByteArrayOutputStream().also { buffer -> DataOutputStream(buffer).use {
                        it.writeInt(1); it.writeUTF(operationId); it.writeUTF(destination); it.writeUTF(sha256)
                    } }.toByteArray()
                    durability.write(file, seal(bytes))
                }
            }
        }
        if (operationId in active) cancel()
        synchronized(drainLock) { synchronized(this) { reconcileCustody() } }
    }
    private fun retirement(file: File): Retirement? {
        val entry = privateCustodyEntry(file) ?: return null
        try {
            if (!entry.isRegularFile) throw IllegalArgumentException()
            return DataInputStream(ByteArrayInputStream(open(file))).use {
                if (it.readInt() != 1 || it.readUTF() != file.name) throw IllegalArgumentException()
                val destination = it.readUTF(); val digest = it.readUTF(); id(file.name); id(destination)
                if (!Regex("[a-f0-9]{64}").matches(digest) || it.read() != -1) throw IllegalArgumentException()
                Retirement(destination, digest)
            }
        } catch (_: Exception) { throw Refusal("STORAGE", "A retired write's replay fence could not be read.") }
    }
    private fun retired(destination: String, operationId: String, sha256: String): Boolean = synchronized(retirementLock) {
        if (conditionalMember(destination, operationId, sha256) != null) true else {
            val proof = retirement(File(retirements, operationId))
            if (proof == null) false else {
                if (proof.destination != destination || proof.sha256 != sha256) throw Refusal("CONFLICT", "This retirement belongs to another write.")
                true
            }
        }
    }
    private fun refuseRetired(destination: String, operationId: String, sha256: String) {
        if (retired(destination, operationId, sha256)) throw Refusal("RETIRED", "This queued write was retired and cannot be uploaded again.")
    }
    @Synchronized private fun row(destination: String, operationId: String): Row {
        id(destination); id(operationId)
        val file = File(receipts, operationId)
        if (!file.isFile) reconcileCustody()
        if (!file.isFile) throw Refusal("NOT_FOUND", "The queued write was not found.")
        return readCachedRow(file).row.also { if (it.destination != destination) throw Refusal("AUTHORITY", "The queued write belongs to another destination.") }
    }

    @Synchronized private fun hasGitHubBatchFor(destination: String): Boolean {
        reconcileCustody()
        return batchCache.values.any { it.batch.destination == destination && it.batch.github != null }
    }
    @Synchronized private fun nextQueuedRow(destination: String): Row? {
        reconcileCustody()
        val activeBatches = activeBatchIds.asSequence()
            .map { batchCache[it]?.batch ?: throw damagedOrder() }
            .filter { it.destination == destination }
            .sortedBy { it.sequence }
            .toList()
        for (batch in activeBatches) {
            val ordered = batch.operations.map {
                receiptCache[it.first]?.row?.takeIf { r -> r.destination == destination && r.state != "reserved" } ?: throw damagedOrder()
            }
            if (ordered.all { it.state == "acknowledged" }) continue
            val pending = ordered.firstOrNull { it.state != "verified" && !(it.state == "acknowledged" && it.acknowledgedAs == "verified") }
                ?: continue
            return if (pending.state == "queued") pending else null
        }
        return null
    }
    @Synchronized private fun nextQueuedGitHubBatch(destination: String): Pair<Batch, List<Row>>? {
        reconcileCustody()
        val activeBatches = activeBatchIds.asSequence()
            .map { batchCache[it]?.batch ?: throw damagedOrder() }
            .filter { it.destination == destination }
            .sortedBy { it.sequence }
            .toList()
        val next = activeBatches.firstOrNull { batch ->
            val members = batch.operations.map {
                receiptCache[it.first]?.row?.takeIf { r -> r.destination == destination && r.state != "reserved" } ?: throw damagedOrder()
            }
            !members.all { it.state == "acknowledged" } && !members.all { it.state == "verified" || it.state == "acknowledged" && it.acknowledgedAs == "verified" }
        } ?: return null
        val members = next.operations.map {
            receiptCache[it.first]?.row?.takeIf { r -> r.destination == destination && r.state != "reserved" } ?: throw damagedOrder()
        }
        return if (members.any { it.state != "queued" }) null else (next to members)
    }

    @Synchronized fun admitStaging() {
        val entry = privateCustodyEntry(control)
        if (entry != null && !entry.isRegularFile) throw Refusal("STORAGE", "The durable sync control could not be read.")
        if (entry != null && destination() == null) throw Refusal("PAUSED", "Sync is paused.")
    }
    @Synchronized private fun beginCommit() { committing++ }
    @Synchronized private fun endCommit() { committing-- }
    internal fun <T> withCommit(action: () -> T): T {
        beginCommit()
        return try { action() } finally { endCommit() }
    }
    @Synchronized internal fun hasHistory(): Boolean = File(root, "sequence").isFile
    @Synchronized fun hasWork(): Boolean {
        if (committing > 0) return true
        val selected = destination() ?: return false
        reconcileCustody()
        val orderedBatches = activeBatchIds.mapNotNull { batchCache[it]?.batch }.filter { it.destination == selected }.sortedBy { it.sequence }
        if (orderedBatches.isEmpty()) return false
        for (batch in orderedBatches) {
            val ordered = batch.operations.map {
                receiptCache[it.first]?.row?.takeIf { row -> row.destination == selected && row.state != "reserved" } ?: throw damagedOrder()
            }
            if (ordered.all { it.state == "acknowledged" }) continue
            val pending = ordered.firstOrNull { it.state != "verified" && !(it.state == "acknowledged" && it.acknowledgedAs == "verified") }
                ?: continue
            return if (batch.github != null) ordered.all { it.state == "queued" } else pending.state == "queued"
        }
        return false
    }
    @Synchronized fun pause() { epoch++; writeControl("") }
    @Synchronized fun resume(destination: String) { id(destination); epoch++; writeControl(destination) }
    @Synchronized fun destination(): String? = if (!control.isFile) null else open(control).toString(Charsets.UTF_8).let {
        if (it.isEmpty()) null else it.also(::id)
    }
    @Synchronized fun hasQueuedWork(destination: String): Boolean {
        id(destination)
        if (destination() != destination) return false
        return nextQueuedRow(destination) != null || nextQueuedGitHubBatch(destination) != null
    }
    private fun writeControl(destination: String) = durability.write(control, seal(destination.toByteArray(Charsets.UTF_8)))

    fun drain(verbs: PlainVerbs, entitled: () -> Boolean, maxFiles: Int = Int.MAX_VALUE, stopped: () -> Boolean = { false }): Drain =
        drainWave(verbs, entitled, maxFiles, { false }, stopped)
    internal fun drainWave(verbs: PlainVerbs, entitled: () -> Boolean, maxFiles: Int = WAVE_FILES,
        yieldBetweenFiles: () -> Boolean = { false }, stopped: () -> Boolean = { false }): Drain = synchronized(drainLock) {
        require(maxFiles > 0)
        drainOwned(verbs, entitled, maxFiles, yieldBetweenFiles, stopped)
    }
    private fun drainOwned(verbs: PlainVerbs, entitled: () -> Boolean, maxFiles: Int,
        yieldBetweenFiles: () -> Boolean, stopped: () -> Boolean): Drain {
        if (!entitled()) throw Refusal("PRO_REQUIRED", "Rapier Pro is required to sync your notes.")
        val selected: String
        val generation: Long
        synchronized(this) { selected = destination() ?: return Drain(0, 0, false); generation = epoch }
        fun admit() {
            if (stopped()) throw Refusal("PAUSED", "Sync is paused.")
            if (!entitled()) throw Refusal("PRO_REQUIRED", "Rapier Pro is required to sync your notes.")
            synchronized(this) { if (generation != epoch || destination() != selected) throw Refusal("PAUSED", "Sync is paused.") }
        }
        admit()
        val service = try { verbs.destinations.resolve(selected).service } catch (error: Refusal) {
            if (error.code != "NOT_CONFIGURED") throw error
            null
        }
        val hasGitHub = hasGitHubBatchFor(selected)
        if (service == "github" || service == null && hasGitHub)
            return drainGitHub(verbs, selected, maxFiles, ::admit)
        if (hasGitHub)
            throw Refusal("AUTHORITY", "The GitHub batch belongs to its original approved destination.")
        admit()
        var pendingRow: Row? = nextQueuedRow(selected) ?: return Drain(0, 0, false)
        return verbs.withDrainPass {
            var verified = 0; var held = 0; var retry = false; var daily = false
            val runWave: (() -> Unit) -> Unit = if (service != null) ({ block -> verbs.withWorkerPoll(block) }) else ({ block -> block() })
            runWave {
                while (verified + held < maxFiles) {
                    if ((verified + held) > 0 && yieldBetweenFiles()) break
                    admit()
                    val row = pendingRow ?: nextQueuedRow(selected) ?: break
                    pendingRow = null
                    fun admitJob() { admit(); refuseRetired(selected, row.operationId, row.sha256) }
                    active = setOf(row.operationId)
                    try {
                        admitJob()
                        if (service == null) throw Refusal("NOT_CONFIGURED", "Sync is not configured.")
                        fun dependencies() {
                            for (dependency in row.dependencies) {
                                admitJob()
                                val media = verbs.media(selected, dependency.area, dependency.name)
                                if (media == null || media.size != dependency.size || media.sha256 != dependency.sha256)
                                    throw Refusal("DEPENDENCY", "A declared media file changed. The queued original is kept.")
                            }
                            admitJob()
                        }
                        val revision = spool.transferRetained(readBody(selected, row.operationId), verbs, admission = ::admitJob, beforeMutation = ::dependencies)
                        admitJob()
                        synchronized(this) { write(row.copy(state = "verified", rev = revision)) }
                        verified++
                    } catch (error: Refusal) {
                        when (error.code) {
                            "CONFLICT", "NOT_CONFIGURED", "UNCONFIRMED", "AUTHORITY", "DEPENDENCY", "TOO_LARGE" -> { synchronized(this) {
                                if (!retired(selected, row.operationId, row.sha256)) write(row.copy(state = "held", code = error.code))
                            }; held++; break }
                            "RETIRED" -> break
                            "PRO_REQUIRED", "PAUSED" -> throw error
                            "DAILY_LIMIT" -> { daily = true; break }
                            else -> { retry = true; break }
                        }
                    } catch (_: Exception) { retry = true; break }
                    finally { active = emptySet() }
                }
            }
            Drain(verified, held, retry, daily)
        }
    }

    private fun gitHubTag(batch: Batch) = "Rapier-Batch: " + batch.id + "\nRapier-Batch-Authority: sha256:" + SyncPolicy.digest(batchBytes(batch))
    private fun gitHubOriginals(members: List<Row>): List<PlainSpool.Job> = members.map { row ->
        (spool.job(row.operationId) ?: throw damagedOrder()).also { if (bodyBinding(it) != bodyBinding(row)) throw damagedOrder() }
    }
    private fun gitHubWrites(members: List<Row>, originals: List<PlainSpool.Job>, admit: () -> Unit) = members.mapIndexed { index, row ->
        admit()
        GitHubJournalWrite(row.operationId, row.area, row.name, row.op, spool.retainedBytes(originals[index]),
            if (row.ifAbsent) PlainCondition.IfAbsent else PlainCondition.IfRev(row.ifRev ?: throw damagedOrder()),
            row.dependencies.map { GitHubDependency(it.area, it.name, it.sha256, it.size) })
    }

    fun recoverGitHub(verbs: PlainVerbs, destination: String, census: GitHubCensus, admission: () -> Unit): Unit = synchronized(drainLock) {
        admission()
        val generation = synchronized(this) { epoch }
        val all = rows(destination)
        val first = all.firstOrNull { it.published && it.state in setOf("queued", "held") } ?: return@synchronized
        val batch = synchronized(this) { batchCache[first.batchId]?.batch?.takeIf { it.destination == destination } } ?: throw damagedOrder()
        val authority = batch.github ?: return@synchronized
        if (authority.place != census.place || authority.expectedHead == census.expectedHead || !gitHubAttempted(batch)) return@synchronized
        val byId = all.associateBy { it.operationId }; val members = batch.operations.map { byId.getValue(it.first) }
        if (members.any { it.state != "queued" && !(it.state == "held" && it.code == "UNCONFIRMED") }) return@synchronized
        val originals = gitHubOriginals(members)
        if (!originals.all(spool::mutationAttempted)) return@synchronized
        fun admit() {
            admission()
            synchronized(this) { if (epoch != generation || destination() != destination) throw Refusal("PAUSED", "Sync is paused.") }
            members.forEach { refuseRetired(destination, it.operationId, it.sha256) }
        }
        val writes = gitHubWrites(members, originals, ::admit)
        val result = verbs.withAdmission(::admit) {
            verbs.recoverGitHub(destination, census, authority.place, authority.expectedHead, gitHubTag(batch), writes)
        } ?: return@synchronized
        synchronized(this) { synchronized(retirementLock) {
            admit()
            writeGitHubResult(batch, result, writes)
            reconcileCustody()
        } }
        Unit
    }

    private fun drainGitHub(verbs: PlainVerbs, destination: String, maxFiles: Int, admission: () -> Unit): Drain {
        var verified = 0; var held = 0
        while (verified + held < maxFiles) {
            admission()
            val (next, members) = nextQueuedGitHubBatch(destination) ?: break
            fun admitBatch() { admission(); for (row in members) refuseRetired(destination, row.operationId, row.sha256) }
            fun hold(code: String) = synchronized(this) {
                for (row in members) if (!retired(destination, row.operationId, row.sha256)) write(row.copy(state = "held", code = code))
            }
            var originals = emptyList<PlainSpool.Job>()
            active = members.map { it.operationId }.toSet()
            try {
                admitBatch()
                verbs.destinations.resolve(destination)
                val authority = next.github ?: throw Refusal("AUTHORITY", "The GitHub batch needs its original observed place and head.")
                originals = gitHubOriginals(members)
                if (gitHubAttempted(next) || originals.any(spool::mutationAttempted))
                    throw Refusal("UNCONFIRMED", "The original GitHub batch outcome needs review.")
                val writes = gitHubWrites(members, originals, ::admitBatch)
                verbs.withAdmission(::admitBatch) {
                    val result = verbs.publishGitHub(destination, authority.place, authority.expectedHead, gitHubTag(next), writes) {
                        fenceGitHubBatch(next, originals, ::admitBatch)
                    }
                    admitBatch()
                    synchronized(this) {
                        writeGitHubResult(next, result, writes)
                        reconcileCustody()
                    }
                }
                verified += members.size
            } catch (error: Refusal) {
                if (error.code in setOf("PRO_REQUIRED", "PAUSED")) throw error
                if (error.code == "RETIRED") break
                if (readGitHubResult(next) != null) { reconcileCustody(); verified += members.size; continue }
                val attempted = gitHubAttempted(next) || originals.any(spool::mutationAttempted)
                if (!attempted && error.cause is GitHubPreflightHeadChanged) {
                    synchronized(this) {
                        admitBatch()
                        val file = File(githubResults, next.id + ".head-changed")
                        durability.write(file, seal(SyncPolicy.digest(batchBytes(next)).toByteArray(Charsets.US_ASCII)))
                        reconcileCustody()
                    }
                    held += members.size
                    break
                }
                val code = if (attempted) "UNCONFIRMED" else error.code.takeIf { it in setOf("CONFLICT", "NOT_CONFIGURED", "UNCONFIRMED", "AUTHORITY", "DEPENDENCY", "TOO_LARGE") }
                if (code == null) return Drain(verified, held, true)
                hold(code); held += members.size; break
            } catch (_: Exception) {
                if (readGitHubResult(next) != null) { reconcileCustody(); verified += members.size; continue }
                if (gitHubAttempted(next) || originals.any(spool::mutationAttempted)) {
                    hold("UNCONFIRMED"); held += members.size; break
                }
                return Drain(verified, held, true)
            } finally { active = emptySet() }
        }
        return Drain(verified, held, false)
    }

    private fun verify(source: InputStream, size: Long, sha256: String, admission: () -> Unit) {
        val digest = MessageDigest.getInstance("SHA-256"); var count = 0L; val buffer = ByteArray(65536)
        while (true) {
            admission(); val n = source.read(buffer); if (n < 0) break; if (n == 0) continue
            count += n; if (count > size) throw Refusal("DIGEST", "The file did not arrive whole.")
            digest.update(buffer, 0, n)
        }
        admission()
        if (count != size || SyncPolicy.hex(digest.digest()) != sha256) throw Refusal("DIGEST", "The file did not arrive whole.")
    }
    private fun write(row: Row) {
        val bytes = ByteArrayOutputStream().also { buffer -> DataOutputStream(buffer).use { out ->
            out.writeInt(3)
            for (text in listOf(row.operationId, row.destination, row.area, row.name, row.op)) out.writeUTF(text)
            out.writeLong(row.size); out.writeUTF(row.sha256); out.writeBoolean(row.ifAbsent)
            for (text in listOf(row.ifRev, row.rev, row.code)) { out.writeBoolean(text != null); if (text != null) out.writeUTF(text) }
            out.writeUTF(row.state)
            out.writeLong(row.sequence)
            out.writeUTF(row.batchId); out.writeInt(row.batchIndex); out.writeInt(row.batchSize)
            out.writeInt(row.dependencies.size)
            for (value in row.dependencies) { out.writeUTF(value.area); out.writeUTF(value.name); out.writeUTF(value.sha256); out.writeLong(value.size) }
            out.writeBoolean(row.published)
            out.writeBoolean(row.acknowledgedAs != null); row.acknowledgedAs?.let(out::writeUTF)
        } }.toByteArray()
        if (bytes.size > 65504) throw Refusal("SIZE", "The queued declaration exceeds its admitted size.")
        val target = File(receipts, row.operationId)
        try {
            durability.write(target, seal(bytes))
            val existing = receiptCache[row.operationId]
            val fp = if (existing != null && bodyBinding(existing.row) == bodyBinding(row) &&
                existing.row.batchId == row.batchId && existing.row.batchIndex == row.batchIndex &&
                existing.row.batchSize == row.batchSize && existing.row.dependencies == row.dependencies) existing.fingerprint else fingerprint(row)
            receiptCache[row.operationId] = CachedRow(fileStamp(target), row, fp)
            batchMembers.getOrPut(row.batchId) { HashSet() }.add(row.operationId)
            if (row.state == "acknowledged") {
                activeReceiptIds.remove(row.operationId)
                val batch = batchCache[row.batchId]?.batch
                if (batch != null && batch.operations.all { receiptCache[it.first]?.row?.state == "acknowledged" }) {
                    activeBatchIds.remove(row.batchId)
                }
            } else {
                activeReceiptIds.add(row.operationId)
                if (row.batchId in batchCache) activeBatchIds.add(row.batchId)
            }
            if (custodyInitialized) receiptsDirStamp = dirStamp(receipts)
        } catch (error: Exception) {
            custodyInitialized = false
            throw error
        }
    }
    private fun read(file: File): Row = try {
        DataInputStream(ByteArrayInputStream(open(file))).use { input ->
            if (input.readInt() != 3) throw IllegalArgumentException()
            val operationId = input.readUTF(); val destination = input.readUTF(); val area = input.readUTF(); val name = input.readUTF()
            val op = input.readUTF()
            val size = input.readLong(); val hash = input.readUTF(); val absent = input.readBoolean()
            val optional = List(3) { if (input.readBoolean()) input.readUTF() else null }
            val state = input.readUTF()
            val sequence = input.readLong()
            val batchId = input.readUTF(); val batchIndex = input.readInt(); val batchSize = input.readInt()
            val dependencyCount = input.readInt()
            if (dependencyCount !in 0..MAX_DEPENDENCIES) throw IllegalArgumentException()
            val dependencies = List(dependencyCount) { Dependency(input.readUTF(), input.readUTF(), input.readUTF(), input.readLong()).also(::validateDependency) }
            val published = input.readBoolean()
            val acknowledgedAs = if (input.readBoolean()) input.readUTF() else null
            if (input.read() != -1 || operationId != file.name || sequence != batchIndex.toLong() + 1 ||
                state !in setOf("reserved", "staged", "queued", "held", "verified", "retired", "acknowledged") ||
                !SyncPolicy.opaqueId.matches(batchId) || batchSize !in 1..MAX_BATCH_FILES || batchIndex !in 0 until batchSize ||
                dependencies.map { it.area to it.name }.toSet().size != dependencies.size ||
                state in setOf("queued", "held", "verified") && !published || state in setOf("reserved", "staged") && published ||
                (state == "acknowledged") != (acknowledgedAs != null) || acknowledgedAs != null && acknowledgedAs !in setOf("verified", "kept")) throw IllegalArgumentException()
            id(operationId); id(destination); SyncProtocol.plainName(area, name); SyncPolicy.byteCount(size)
            if (!Regex("[a-f0-9]{64}").matches(hash) || absent == (optional[0] != null) ||
                optional[0] != null && !SyncProtocol.PLAIN_REVISION.matches(optional[0]!!) ||
                optional[1] != null && !SyncProtocol.PLAIN_REVISION.matches(optional[1]!!) ||
                op !in setOf("put", "remove") || op == "remove" && absent ||
                optional[2] != null && optional[2] !in setOf("CONFLICT", "NOT_CONFIGURED", "UNCONFIRMED", "AUTHORITY", "DEPENDENCY", "TOO_LARGE") ||
                state == "verified" && (op == "put") != (optional[1] != null) || state == "held" && optional[2] == null ||
                op == "remove" && optional[1] != null ||
                state in setOf("reserved", "staged", "queued", "held") && optional[1] != null || state != "held" && optional[2] != null) throw IllegalArgumentException()
            if (acknowledgedAs == "verified" && (op == "put") != (optional[1] != null)) throw IllegalArgumentException()
            Row(operationId, destination, area, name, op, size, hash, absent, optional[0], state, optional[1], optional[2], sequence,
                batchId, batchIndex, batchSize, dependencies, published, acknowledgedAs)
        }
    } catch (_: Exception) { throw Refusal("STORAGE", "The queued original could not be read. It was kept for review.") }
    private fun seal(bytes: ByteArray) = bytes + MessageDigest.getInstance("SHA-256").digest(bytes)
    private fun damagedOrder() = Refusal("STORAGE", "The published batch order could not be read. The originals are kept.")
    private fun currentSequence(): Long {
        val counter = File(root, "sequence")
        val entry = privateCustodyEntry(counter)
        if (entry == null) {
            if (entries(receipts).any { SyncPolicy.opaqueId.matches(it.name) } || entries(batches).any { SyncPolicy.opaqueId.matches(it.name) } || spool.jobs().isNotEmpty()) throw damagedOrder()
            return 0
        }
        if (!entry.isRegularFile) throw damagedOrder()
        val text = open(counter).toString(Charsets.UTF_8)
        val value = text.toLongOrNull() ?: throw damagedOrder()
        if (value < 0 || text != value.toString()) throw damagedOrder()
        return value
    }
    private fun ensureOrder() {
        val value = currentSequence()
        if (!File(root, "sequence").exists()) durability.write(File(root, "sequence"), seal(value.toString().toByteArray(Charsets.UTF_8)))
    }
    private fun nextSequence(): Long {
        val previous = currentSequence()
        if (previous == Long.MAX_VALUE) throw damagedOrder()
        val next = previous + 1
        durability.write(File(root, "sequence"), seal(next.toString().toByteArray(Charsets.UTF_8)))
        return next
    }
    private fun batchBytes(batch: Batch): ByteArray = ByteArrayOutputStream().also { buffer -> DataOutputStream(buffer).use { out ->
        out.writeInt(if (batch.github == null) 1 else 2); out.writeUTF(batch.id); out.writeUTF(batch.destination); out.writeLong(batch.sequence); out.writeInt(batch.operations.size)
        for ((operationId, digest) in batch.operations) { out.writeUTF(operationId); out.writeUTF(digest) }
        batch.github?.let { out.writeUTF(it.place); out.writeUTF(it.expectedHead) }
    } }.toByteArray()
    private fun writeBatch(batch: Batch) {
        val bytes = batchBytes(batch)
        if (bytes.size > 65504) throw Refusal("SIZE", "The batch declaration exceeds its admitted size.")
        val target = File(batches, batch.id)
        try {
            durability.write(target, seal(bytes))
            batchCache[batch.id] = CachedBatch(fileStamp(target), batch)
            if (batch.sequence > maxBatchSequence) maxBatchSequence = batch.sequence
            if (batch.operations.any { receiptCache[it.first]?.row?.state != "acknowledged" }) activeBatchIds.add(batch.id)
            else activeBatchIds.remove(batch.id)
            if (custodyInitialized) batchesDirStamp = dirStamp(batches)
        } catch (error: Exception) {
            custodyInitialized = false
            throw error
        }
    }
    private fun readBatch(file: File): Batch = try {
        if (privateCustodyEntry(file)?.isRegularFile != true) throw IllegalArgumentException()
        DataInputStream(ByteArrayInputStream(open(file))).use { input ->
            val format = input.readInt()
            if (format != 1 && format != 2) throw IllegalArgumentException()
            val batchId = input.readUTF(); val destination = input.readUTF(); val sequence = input.readLong(); val count = input.readInt()
            id(batchId); id(destination)
            if (batchId != file.name || sequence < 1 || count !in 1..MAX_BATCH_FILES) throw IllegalArgumentException()
            val operations = List(count) { input.readUTF().also(::id) to input.readUTF().also { if (!Regex("[a-f0-9]{64}").matches(it)) throw IllegalArgumentException() } }
            val github = if (format == 2) GitHubAuthority(input.readUTF(), input.readUTF()) else null
            if (github != null && (github.place.isEmpty() || github.place.toByteArray(Charsets.UTF_8).size > 4096 ||
                github.place.any { it.code < 32 || it.code == 127 } || !Regex("[a-f0-9]{40}").matches(github.expectedHead))) throw IllegalArgumentException()
            if (input.read() != -1 || operations.map { it.first }.toSet().size != operations.size) throw IllegalArgumentException()
            Batch(batchId, destination, sequence, operations, github)
        }
    } catch (_: Exception) { throw damagedOrder() }
    private fun gitHubAttempted(batch: Batch): Boolean {
        val file = File(githubAttempts, batch.id)
        val entry = privateCustodyEntry(file)
        if (batch.github == null) {
            if (entry != null || privateCustodyEntry(File(githubResults, batch.id)) != null) throw damagedOrder()
            return false
        }
        if (entry == null) return false
        try {
            if (!entry.isRegularFile) throw IllegalArgumentException()
            DataInputStream(ByteArrayInputStream(open(file))).use { input ->
                if (input.readInt() != 1 || input.readUTF() != batch.id || input.readUTF() != SyncPolicy.digest(batchBytes(batch)) || input.read() != -1)
                    throw IllegalArgumentException()
            }
            return true
        } catch (_: Exception) { throw damagedOrder() }
    }
    private fun fenceGitHubBatch(batch: Batch, jobs: List<PlainSpool.Job>, admission: () -> Unit) = synchronized(this) { synchronized(retirementLock) {
        admission()
        if (gitHubAttempted(batch) || jobs.any(spool::mutationAttempted)) throw Refusal("UNCONFIRMED", "The original GitHub batch outcome needs review.")
        val bytes = ByteArrayOutputStream().also { buffer -> DataOutputStream(buffer).use { out ->
            out.writeInt(1); out.writeUTF(batch.id); out.writeUTF(SyncPolicy.digest(batchBytes(batch)))
        } }.toByteArray()
        durability.syncDirectory(root)
        durability.syncDirectory(root.parentFile ?: throw damagedOrder())
        durability.write(File(githubAttempts, batch.id), seal(bytes))
        if (!gitHubAttempted(batch)) throw damagedOrder()
        durability.syncDirectory(githubAttempts)
        spool.fenceBatch(jobs, admission)
        admission()
    } }
    private fun headRefused(batch: Batch): Boolean {
        val file = File(githubResults, batch.id + ".head-changed")
        val entry = privateCustodyEntry(file) ?: return false
        if (!entry.isRegularFile || batch.github == null || gitHubAttempted(batch) || privateCustodyEntry(File(githubResults, batch.id)) != null ||
            !open(file).contentEquals(SyncPolicy.digest(batchBytes(batch)).toByteArray(Charsets.US_ASCII))) throw damagedOrder()
        durability.syncDirectory(githubResults)
        return true
    }
    private fun writeGitHubResult(batch: Batch, result: GitHubBatchResult, writes: List<GitHubJournalWrite>): GitHubPublication {
        val authority = batch.github ?: throw damagedOrder()
        if (!gitHubAttempted(batch) || result.expectedHead != authority.expectedHead ||
            !Regex("[a-f0-9]{40}").matches(result.commit) || !Regex("[a-f0-9]{40}").matches(result.tree) ||
            result.revisions.keys != batch.operations.map { it.first }.toSet() || writes.map { it.id } != batch.operations.map { it.first }) throw damagedOrder()
        for (write in writes) {
            val expected = if (write.op == "remove") null else MessageDigest.getInstance("SHA-1").run {
                update(("blob " + write.bytes.size + "\u0000").toByteArray(Charsets.UTF_8)); update(write.bytes); SyncPolicy.hex(digest())
            }
            if (result.revisions[write.id] != expected) throw damagedOrder()
        }
        val bytes = ByteArrayOutputStream().also { buffer -> DataOutputStream(buffer).use { out ->
            out.writeInt(1); out.writeUTF(batch.id); out.writeUTF(SyncPolicy.digest(batchBytes(batch)))
            out.writeUTF(result.expectedHead); out.writeUTF(result.commit); out.writeUTF(result.tree); out.writeInt(batch.operations.size)
            for ((operationId, _) in batch.operations) {
                out.writeUTF(operationId); val revision = result.revisions[operationId]
                out.writeBoolean(revision != null); revision?.let(out::writeUTF)
            }
        } }.toByteArray()
        if (bytes.size > 65504 || privateCustodyEntry(File(githubResults, batch.id)) != null) throw damagedOrder()
        durability.write(File(githubResults, batch.id), seal(bytes))
        return readGitHubResult(batch) ?: throw damagedOrder()
    }
    private fun readGitHubResult(batch: Batch): GitHubPublication? {
        val file = File(githubResults, batch.id)
        val entry = privateCustodyEntry(file) ?: return null
        try {
            val authority = batch.github ?: throw IllegalArgumentException()
            if (!entry.isRegularFile || !gitHubAttempted(batch)) throw IllegalArgumentException()
            val result = DataInputStream(ByteArrayInputStream(open(file))).use { input ->
                if (input.readInt() != 1 || input.readUTF() != batch.id || input.readUTF() != SyncPolicy.digest(batchBytes(batch)) ||
                    input.readUTF() != authority.expectedHead) throw IllegalArgumentException()
                val commit = input.readUTF(); val tree = input.readUTF(); val count = input.readInt()
                if (!Regex("[a-f0-9]{40}").matches(commit) || !Regex("[a-f0-9]{40}").matches(tree) || count != batch.operations.size) throw IllegalArgumentException()
                val found = List(count) { index ->
                    val operationId = input.readUTF(); val revision = if (input.readBoolean()) input.readUTF() else null
                    if (operationId != batch.operations[index].first || revision != null && !Regex("[a-f0-9]{40}").matches(revision)) throw IllegalArgumentException()
                    val cached = readCachedRow(File(receipts, operationId))
                    val row = cached.row
                    if (cached.fingerprint != batch.operations[index].second || (row.op == "put") != (revision != null)) throw IllegalArgumentException()
                    GitHubReceipt(operationId, revision, if (row.op == "put") row.sha256 else null)
                }
                if (input.read() != -1) throw IllegalArgumentException()
                GitHubPublication(batch.id, authority.place, authority.expectedHead, commit, tree, found)
            }
            durability.syncDirectory(githubResults)
            return result
        } catch (_: Exception) { throw damagedOrder() }
    }
    private fun open(file: File): ByteArray {
        if (file.length() !in 32..65536) throw Refusal("STORAGE", "The queued original could not be read. It was kept for review.")
        val bytes = file.readBytes(); val plain = bytes.copyOfRange(0, bytes.size - 32)
        if (!MessageDigest.isEqual(bytes.copyOfRange(bytes.size - 32, bytes.size), MessageDigest.getInstance("SHA-256").digest(plain)))
            throw Refusal("STORAGE", "The queued original could not be read. It was kept for review.")
        return plain
    }
}
