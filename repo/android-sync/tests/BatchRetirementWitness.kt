package app.rapier.sync

import android.content.pm.PackageInfo
import android.content.pm.Signature
import android.os.Binder
import android.os.Bundle
import app.rapier.RapierProducts
import app.rapier.RapierSyncCourier
import app.rapier.RapierSyncSession
import java.io.File
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONArray
import org.json.JSONObject

private val RETIRE_BATCH = "e".repeat(32)
private val RETIRE_IDS = listOf("1".repeat(32), "2".repeat(32))
private val RETIRE_BODIES = listOf("\uFEFF# Earlier\r\nα 😀\r\n".toByteArray(), byteArrayOf(0, 1, 127, -1))
private val RETIRE_HASHES = RETIRE_BODIES.map(SyncPolicy::digest)
private val RETIRE_MARKER = "a".repeat(32)

private class RetirementRemote(private val root: File) : PlainStore {
    init { root.mkdirs() }
    var marker = RETIRE_MARKER
    var beforeRead: () -> Unit = {}
    var afterFence: () -> Unit = {}
    var beforeMutation: () -> Unit = {}
    val writes: Int get() = File(root, "writes").takeIf { it.isFile }?.readText()?.toInt() ?: 0
    fun seed(area: String, name: String, bytes: ByteArray) = Durable.JVM.write(File(root, "$area-$name"), bytes)
    override fun markers() = listOf(PlainRead((marker + "\n").toByteArray(), "marker-rev"))
    override fun list(area: String) = if (area == "notes") listOf(PlainFile(SyncProtocol.PLAIN_MARKER, "marker-rev", 33)) else emptyList()
    override fun get(area: String, name: String): PlainRead? {
        beforeRead()
        return File(root, "$area-$name").takeIf { it.isFile }?.let { PlainRead(it.readBytes(), "r1") }
    }
    override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String {
        val present = get(area, name)
        if (condition is PlainCondition.IfAbsent && present != null || condition is PlainCondition.IfRev && present?.rev != condition.rev) throw PlainConflict()
        beforeMutation(); beforeWrite(); afterFence()
        Durable.JVM.write(File(root, "writes"), (writes + 1).toString().toByteArray())
        seed(area, name, bytes)
        return "r1"
    }
    override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit): Boolean {
        val present = get(area, name) ?: return false
        if (present.rev != ifRev) throw PlainConflict()
        beforeMutation(); beforeWrite(); afterFence()
        check(File(root, "$area-$name").delete()); Durable.JVM.syncDirectory(root)
        Durable.JVM.write(File(root, "writes"), (writes + 1).toString().toByteArray())
        return true
    }
}

private class RetirementFixture(val work: File, durability: FileDurability = Durable.JVM) {
    val root = File(work, "outbox")
    val places = PlainDestinations(File(work, "places"))
    val destination = places.approve("webdav", "retirement-fixture", "Notes", true, true, RETIRE_MARKER)
    val remote = RetirementRemote(File(work, "remote"))
    val verbs = PlainVerbs(places) { remote }
    val queue = PlainOutbox(root, durability = durability)
    fun stage(commit: Boolean = true, removeFirst: Boolean = false, count: Int = RETIRE_IDS.size) {
        for ((index, id) in RETIRE_IDS.take(count).withIndex()) {
            val remove = removeFirst && index == 0
            queue.stage(id, destination, if (index == 0) "notes" else "attachments", if (index == 0) "Earlier.md" else "media.bin",
                if (remove) "remove" else "put", RETIRE_BODIES[index].size.toLong(), RETIRE_HASHES[index], !remove, if (remove) "r1" else null,
                RETIRE_BATCH, index, RETIRE_IDS.size, emptyList(), RETIRE_BODIES[index].inputStream()) {}
        }
        if (commit) queue.commitBatch(destination, RETIRE_BATCH, RETIRE_IDS)
    }
    fun proof() = queue.retireUnsentBatch(destination, RETIRE_BATCH, RETIRE_IDS, RETIRE_HASHES)
    fun proofFile() = File(root, "retired-batches/$RETIRE_BATCH")
    fun attempt(id: String) = File(root, "jobs/$id/attempt")
    fun fences(): Map<String, List<Byte>> = listOf("retired", "retired-batches").flatMap { directory ->
        File(root, directory).listFiles()!!.filter { SyncPolicy.opaqueId.matches(it.name) }.map { (directory + "/" + it.name) to it.readBytes().toList() }
    }.toMap()
    fun originals() = RETIRE_IDS.withIndex().all { (index, id) -> queue.readBody(destination, id).body.readBytes().contentEquals(RETIRE_BODIES[index]) }
}

private fun retirementCases(work: File): Int {
    var count = 0
    fun yes(value: Boolean, label: String) { check(value) { label }; count++ }
    fun refusal(code: String, action: () -> Unit) {
        val error = runCatching(action).exceptionOrNull()
        yes(error is Refusal && error.code == code, "retirement expected $code, got $error")
    }
    fun fixture(name: String) = RetirementFixture(File(work, name)).also { it.stage() }
    run {
        val f = fixture("whole"); f.queue.pause()
        yes(f.proof(), "AS604_BATCH_RETIRE_WHOLE_PROOF")
        yes(f.queue.destination() == null && f.remote.writes == 0 && f.originals(), "proof preserves Stop and exact originals")
        yes(f.queue.rows(f.destination).all { it.state == "retired" }, "AS604_BATCH_RETIRE_WHOLE_COHORT")
        val before = f.fences()
        yes(f.proof() && f.fences() == before, "a complete conditional proof is repeatable")
        f.queue.retire(f.destination, RETIRE_IDS[0], RETIRE_HASHES[0])
        yes(f.fences() == before && f.proof(), "AS604_BATCH_RETIRE_ORDINARY_PRESERVES_PROOF")
        f.queue.acknowledge(f.destination, RETIRE_IDS[0], RETIRE_HASHES[0], "kept")
        yes(f.proof() && f.queue.retirementBatches(f.destination).single().operations.map { it.first } == RETIRE_IDS,
            "AS604_BATCH_RETIRE_ACK_PREFIX_REPLAY")
        yes(f.queue.snapshot(f.destination).rows.isEmpty(), "conditional proof members do not also appear as generic retired jobs")
        val nextId = "3".repeat(32); val bytes = "next local save".toByteArray(); val hash = SyncPolicy.digest(bytes)
        f.queue.stage(nextId, f.destination, "notes", "Earlier.md", "put", bytes.size.toLong(), hash, true, null,
            nextId, 0, 1, emptyList(), bytes.inputStream()) {}
        refusal("BUSY") { f.queue.commitBatch(f.destination, nextId, listOf(nextId)) }
        f.queue.acknowledge(f.destination, RETIRE_IDS[1], RETIRE_HASHES[1], "kept")
        yes(f.proof() && f.queue.retirementBatches(f.destination).isEmpty(), "fully acknowledged proof remains replayable without repeating its receipt stream")
        yes(f.queue.commitBatch(f.destination, nextId, listOf(nextId)) == 1 && f.queue.destination() == null,
            "only explicit disposition of the complete old cohort permits the next admission; Stop remains stopped")
    }
    for (state in listOf("attempted", "verified", "removed", "held", "oversize", "ordinary", "acknowledged")) {
        val f = RetirementFixture(File(work, state)).also { it.stage(removeFirst = state == "removed") }
        when (state) {
            "attempted" -> {
                f.remote.afterFence = { throw Refusal("NETWORK", "fixture lost result after durable mutation fence") }
                yes(f.queue.drain(f.verbs, { true }, 1).retry && f.attempt(RETIRE_IDS[0]).isFile, "actual beforeWrite persisted the attempt")
            }
            "verified", "acknowledged" -> {
                f.remote.seed("notes", "Earlier.md", RETIRE_BODIES[0])
                yes(f.queue.drain(f.verbs, { true }, 1).verified == 1 && !f.attempt(RETIRE_IDS[0]).exists(), "readback can verify without a mutation attempt")
                if (state == "acknowledged") f.queue.acknowledge(f.destination, RETIRE_IDS[0], RETIRE_HASHES[0], "verified")
            }
            "removed" -> yes(f.queue.drain(f.verbs, { true }, 1).verified == 1 && !f.attempt(RETIRE_IDS[0]).exists(), "absent REMOVE can verify without a mutation attempt")
            "held" -> { f.remote.marker = "b".repeat(32); yes(f.queue.drain(f.verbs, { true }, 1).held == 1, "changed authority holds an original") }
            "oversize" -> {
                f.remote.beforeRead = { throw Refusal("TOO_LARGE", "fixture provider size limit") }
                val drained = f.queue.drain(f.verbs, { true }, 1)
                val kept = f.queue.rows(f.destination).first()
                yes(drained.held == 1 && !drained.retry && kept.state == "held" && kept.code == "TOO_LARGE" &&
                    kept.name == "Earlier.md" && f.queue.readBody(f.destination, RETIRE_IDS[0]).body.readBytes().contentEquals(RETIRE_BODIES[0]),
                    "AS604_OVERSIZE_HELD_WITH_ORIGINAL")
            }
            "ordinary" -> f.queue.retire(f.destination, RETIRE_IDS[1], RETIRE_HASHES[1])
        }
        val before = f.fences()
        yes(!f.proof(), "AS604_BATCH_RETIRE_INELIGIBLE_$state")
        yes(f.fences() == before, "AS604_BATCH_RETIRE_FALSE_CHANGED_COHORT")
    }
    for (damage in listOf("attempt-directory", "attempt-link", "attempt-short", "attempt-foreign", "body", "receipt", "manifest")) {
        val f = fixture(damage)
        val attempt = f.attempt(RETIRE_IDS[1])
        when (damage) {
            "attempt-directory" -> check(attempt.mkdir())
            "attempt-link" -> Files.createSymbolicLink(attempt.toPath(), File(f.work, "missing-attempt").toPath())
            "attempt-short" -> Durable.JVM.write(attempt, "partial".toByteArray())
            "attempt-foreign" -> Durable.JVM.write(attempt, (RETIRE_IDS[0] + "\nput\n" + RETIRE_HASHES[1] + "\n").toByteArray())
            "body" -> check(File(f.root, "jobs/${RETIRE_IDS[1]}/body").delete())
            "receipt" -> Durable.JVM.write(File(f.root, "receipts/${RETIRE_IDS[1]}"), "partial".toByteArray())
            "manifest" -> check(File(f.root, "batches/$RETIRE_BATCH").delete())
        }
        refusal("STORAGE") { f.proof() }
        yes(f.fences().isEmpty(), "AS604_BATCH_RETIRE_DAMAGED_IS_NOT_FALSE")
    }
    run {
        val f = fixture("full-precheck")
        f.remote.afterFence = { throw Refusal("NETWORK", "fixture uncertain") }
        f.queue.drain(f.verbs, { true }, 1)
        Durable.JVM.write(f.attempt(RETIRE_IDS[1]), "partial".toByteArray())
        refusal("STORAGE") { f.proof() }
        yes(f.fences().isEmpty(), "all members are checked even after an earlier attempted member")
    }
    run {
        val f = RetirementFixture(File(work, "dangling-sequence"))
        val sequence = File(f.root, "sequence")
        Files.createSymbolicLink(sequence.toPath(), File(f.work, "missing-sequence").toPath())
        val error = runCatching { f.proof() }.exceptionOrNull()
        yes(error is Refusal && error.code == "STORAGE", "AS604_BATCH_RETIRE_DANGLING_SEQUENCE")
        yes(f.fences().isEmpty() && Files.isSymbolicLink(sequence.toPath()),
            "damaged sequence history is kept without publishing a proof")
    }
    run {
        val f = fixture("binding")
        refusal("CONFLICT") { f.queue.retireUnsentBatch(f.destination, RETIRE_BATCH, RETIRE_IDS.reversed(), RETIRE_HASHES.reversed()) }
        refusal("CONFLICT") { f.queue.retireUnsentBatch(f.destination, RETIRE_BATCH, RETIRE_IDS.take(1), RETIRE_HASHES.take(1)) }
        refusal("DIGEST") { f.queue.retireUnsentBatch(f.destination, RETIRE_BATCH, RETIRE_IDS, listOf(RETIRE_HASHES[0], "0".repeat(64))) }
        refusal("CONFLICT") { f.queue.retireUnsentBatch("f".repeat(32), RETIRE_BATCH, RETIRE_IDS, RETIRE_HASHES) }
        refusal("CONFLICT") { f.queue.retireUnsentBatch(f.destination, "f".repeat(32), RETIRE_IDS, RETIRE_HASHES) }
        yes(f.fences().isEmpty(), "invalid declarations never retire a subset")
        val uncommitted = RetirementFixture(File(work, "uncommitted")).also { it.stage(commit = false) }
        yes(uncommitted.proof() && uncommitted.originals(), "AS604_BATCH_RETIRE_COMPLETE_STAGED")
        refusal("RETIRED") { uncommitted.queue.commitBatch(uncommitted.destination, RETIRE_BATCH, RETIRE_IDS) }
    }
    for (countStaged in listOf(0, 1)) {
        val f = RetirementFixture(File(work, "partial-$countStaged"))
        if (countStaged > 0) f.stage(commit = false, count = countStaged)
        yes(f.proof(), "AS604_BATCH_RETIRE_ABSENT_OR_PARTIAL")
        val proof = f.queue.retirementBatches(f.destination).single()
        yes(proof.operations == RETIRE_IDS.zip(RETIRE_HASHES) && f.queue.snapshot(f.destination).rows.isEmpty(),
            "AS604_BATCH_RETIRE_NO_INVENTED_JOB")
        if (countStaged > 0) yes(f.queue.readBody(f.destination, RETIRE_IDS[0]).body.readBytes().contentEquals(RETIRE_BODIES[0]), "partial admission preserves its real original")
        refusal("RETIRED") { f.stage() }
        refusal("CONFLICT") { f.queue.retireUnsentBatch(f.destination, RETIRE_BATCH, RETIRE_IDS.reversed(), RETIRE_HASHES.reversed()) }
        f.queue.acknowledge(f.destination, RETIRE_IDS[0], RETIRE_HASHES[0], "kept")
        yes(f.proof() && f.queue.retirementBatches(f.destination).single().operations.size == 2, "absent/partial ACK prefixes replay the whole proof")
        f.queue.acknowledge(f.destination, RETIRE_IDS[1], RETIRE_HASHES[1], "kept")
        yes(f.proof() && f.queue.retirementBatches(f.destination).isEmpty(), "never-admitted members have real durable ACK bits")
    }
    run {
        var fail = false
        val dir = File(work, "barrier-failure")
        val f = RetirementFixture(dir, FileDurability { folder ->
            if (fail && folder.name == "retired-batches") throw Refusal("STORAGE", "fixture directory barrier failed after rename")
            Durable.JVM.syncDirectory(folder)
        }).also { it.stage() }
        fail = true
        refusal("STORAGE") { f.proof() }
        yes(f.fences().keys == setOf("retired-batches/" + RETIRE_BATCH), "AS604_BATCH_RETIRE_ATOMIC_COHORT")
        val visible = f.fences()
        refusal("STORAGE") { f.proof() }
        refusal("STORAGE") { f.queue.retirementBatches(f.destination) }
        yes(f.fences() == visible, "visible rename alone never exposes a durable proof")
        refusal("RETIRED") { f.stage() }
        yes(f.queue.drain(f.verbs, { true }).verified == 0 && f.remote.writes == 0, "AS604_BATCH_RETIRE_VISIBLE_FENCE")
        val restarted = RetirementFixture(dir)
        yes(restarted.proof() && restarted.originals(), "a reconstructed owner re-establishes the cohort durability barrier")
        restarted.queue.retire(restarted.destination, RETIRE_IDS[0], RETIRE_HASHES[0])
        yes(restarted.fences() == visible, "ordinary Lock/Forget preserves a whole-cohort proof byte for byte")
    }
    for (route in listOf("conditional", "rows", "ordinary", "reserved")) {
        val dir = File(work, "ack-receipt-barrier-$route")
        if (route == "reserved") {
            val cut = Error("fixture cut after the actual reservation became durable")
            val interrupted = RetirementFixture(dir, FileDurability { folder ->
                Durable.JVM.syncDirectory(folder)
                if (folder.name == "receipts") throw cut
            })
            yes(runCatching { interrupted.stage(commit = false, count = 1) }.exceptionOrNull() === cut,
                "no-body ACK fixture cuts the actual reservation owner before body admission")
        }
        var failing = false
        val durability = FileDurability { folder ->
            if (failing && folder.name == "receipts") throw Refusal("STORAGE", "fixture ACK directory barrier failed after rename")
            Durable.JVM.syncDirectory(folder)
        }
        val f = RetirementFixture(dir, durability)
        if (route != "reserved") f.stage()
        if (route == "ordinary") f.queue.retire(f.destination, RETIRE_IDS[0], RETIRE_HASHES[0])
        else yes(f.proof(), "the ACK replay fixture owns a complete conditional proof")
        val fences = f.fences()
        val body = File(f.root, "jobs/${RETIRE_IDS[0]}/body")
        val hadBody = route != "reserved"
        failing = true
        refusal("STORAGE") { f.queue.acknowledge(f.destination, RETIRE_IDS[0], RETIRE_HASHES[0], "kept") }
        yes(body.isFile == hadBody && f.fences() == fences, "failed row ACK keeps the original and cohort ACK bits")
        val error = runCatching {
            if (route == "rows") f.queue.rows(f.destination)
            else f.queue.acknowledge(f.destination, RETIRE_IDS[0], RETIRE_HASHES[0], "kept")
        }.exceptionOrNull()
        val label = when (route) {
            "rows" -> "AS604_OUTBOX_ROWS_ACK_RECEIPT_BARRIER"
            "ordinary" -> "AS604_OUTBOX_ACK_RECEIPT_BARRIER"
            "reserved" -> "AS604_BATCH_RETIRE_NO_BODY_ACK_RECEIPT_BARRIER"
            else -> "AS604_BATCH_RETIRE_ACK_RECEIPT_BARRIER"
        }
        yes(error is Refusal && error.code == "STORAGE" && body.isFile == hadBody && f.fences() == fences, label)
        failing = false
        val restarted = RetirementFixture(dir, durability)
        restarted.queue.acknowledge(restarted.destination, RETIRE_IDS[0], RETIRE_HASHES[0], "kept")
        yes(!body.exists(), "a reconstructed owner cleans the original only after re-establishing receipt durability")
        if (route != "ordinary") {
            yes(restarted.proof() && restarted.queue.retirementBatches(restarted.destination).single().operations == RETIRE_IDS.zip(RETIRE_HASHES),
                "ACK barrier recovery keeps the whole conditional receipt through its durable prefix")
            restarted.queue.acknowledge(restarted.destination, RETIRE_IDS[1], RETIRE_HASHES[1], "kept")
            yes(restarted.proof() && restarted.queue.retirementBatches(restarted.destination).isEmpty(),
                "complete ACK barrier recovery remains replayable after reconstruction")
        } else yes(!restarted.proof(), "ordinary ACK recovery never earns a never-dispatched proof")
    }
    run {
        val f = fixture("fresh-before-write")
        val other = RetirementFixture(f.work, FileDurability { folder ->
            if (folder.name == "retired-batches") throw Refusal("STORAGE", "fixture whole proof renamed before failed directory sync")
            Durable.JVM.syncDirectory(folder)
        })
        f.remote.beforeMutation = { refusal("STORAGE") { other.proof() } }
        yes(f.queue.drain(f.verbs, { true }).verified == 0 && f.remote.writes == 0 && !f.attempt(RETIRE_IDS[0]).exists(),
            "AS604_BATCH_RETIRE_FRESH_BEFORE_WRITE")
        yes(f.proof() && f.queue.retirementBatches(f.destination).single().operations.size == 2, "later proof cannot follow an overlooked user mutation")
    }
    run {
        val f = fixture("pause-during-wait")
        val reading = CountDownLatch(1); val release = CountDownLatch(1); val proving = CountDownLatch(1); val proved = CountDownLatch(1)
        val drainFailure = AtomicReference<Throwable?>(); val proofFailure = AtomicReference<Throwable?>(); val result = AtomicReference<Boolean?>()
        f.remote.beforeRead = { reading.countDown(); check(release.await(10, TimeUnit.SECONDS)) }
        val drain = Thread { try { f.queue.drain(f.verbs, { true }) } catch (error: Throwable) { drainFailure.set(error) } }.apply { start() }
        check(reading.await(5, TimeUnit.SECONDS))
        val proof = Thread {
            proving.countDown()
            try { result.set(f.proof()) } catch (error: Throwable) { proofFailure.set(error) } finally { proved.countDown() }
        }.apply { start() }
        try {
            check(proving.await(5, TimeUnit.SECONDS))
            yes(!proved.await(100, TimeUnit.MILLISECONDS), "proof waits for the actual in-flight drain")
            f.queue.pause()
        } finally { release.countDown(); drain.join(5000); proof.join(5000) }
        yes(!drain.isAlive && !proof.isAlive && proofFailure.get() == null && result.get() == true &&
            (drainFailure.get() as? Refusal)?.code == "PAUSED" && f.queue.destination() == null && f.remote.writes == 0,
            "AS604_BATCH_RETIRE_MUST_NOT_RESUME_STOP")
    }
    val stopped = RetirementFixture(File(work, "stopped-service")).also { it.stage(); it.queue.pause() }
    stoppedAdmissionAfterRestart(stopped.work)
    count++
    return count
}

private fun retirementIpc(work: File): Int {
    var count = 0
    fun yes(value: Boolean, label: String) { check(value) { label }; count++ }
    val f = RetirementFixture(work).also { it.stage(); it.queue.pause() }
    val certificate = Signature("same fixture signer".toByteArray())
    val service = SyncService().apply {
        noBackupFilesDir = File(work, "companion").apply { mkdirs() }
        packageManager.uidPackages = arrayOf(RapierProducts.APPLICATION_ID)
        packageManager.installed[RapierProducts.APPLICATION_ID] = PackageInfo(arrayOf(certificate))
        packageManager.installed[RapierProducts.SYNC_APPLICATION_ID] = PackageInfo(arrayOf(certificate))
    }
    BuildConfig.APPLICATION_ID = RapierProducts.SYNC_APPLICATION_ID; Binder.uid = 12001
    SyncService.installApproved(SyncService.Runtime(f.verbs, PlainSpool(File(work, "foreground")), f.queue))
    val ipc = service.onBind(null) as IRapierSync
    BuildConfig.OUTBOX_ENABLED = false
    yes(ipc.plainBatchRetire(SyncProtocol.MAJOR, f.destination, RETIRE_BATCH, RETIRE_IDS.toTypedArray(), RETIRE_HASHES.toTypedArray()).getString("code") == "CAPABILITY" && f.fences().isEmpty(),
        "AS604_BATCH_RETIRE_DEFAULT_OFF")
    BuildConfig.OUTBOX_ENABLED = true
    var entitlements = 0
    val grant = object : IRapierPro.Stub() { override fun hasProEntitlement(major: Int) = Bundle().apply {
        entitlements++; putInt("protocolMajor", SyncProtocol.MAJOR); putBoolean("entitled", false)
    } }
    val session = RapierSyncSession.negotiate(ipc, grant)
    val courier = RapierSyncCourier(File(work, "app").apply { mkdirs() }, { error("retirement cannot discover another peer") }) { session }
    val authorized = entitlements; val prepared = OutboxWork.prepared; val kicked = OutboxWork.kicked
    val request = JSONObject().put("destination", f.destination).put("batchId", RETIRE_BATCH)
        .put("operationIds", JSONArray(RETIRE_IDS)).put("sha256s", JSONArray(RETIRE_HASHES))
    try {
        val answer = courier.request("plain.batch.retire", request)
        yes(answer.keys().asSequence().toSet() == setOf("retired", "batchId", "count") && answer.get("retired") == true &&
            answer.get("batchId") == RETIRE_BATCH && answer.get("count") == RETIRE_IDS.size, "actual courier/session/service returns the exact complete proof")
        yes(entitlements == authorized && OutboxWork.prepared == prepared && OutboxWork.kicked == kicked && f.queue.destination() == null && f.originals(),
            "IPC proof neither renews Pro, wakes a worker, resumes Stop nor removes originals")
        f.queue.acknowledge(f.destination, RETIRE_IDS[0], RETIRE_HASHES[0], "kept")
        val replay = courier.request("plain.batch.retire", request)
        yes(replay.get("retired") == true && replay.get("batchId") == RETIRE_BATCH && replay.get("count") == RETIRE_IDS.size,
            "conditional ACK prefix replays its exact whole proof")
        val page = courier.request("plain.outbox.list", JSONObject().put("destination", f.destination))
        val proof = page.getJSONArray("retirements").getJSONObject(0)
        yes(page.getJSONArray("jobs").length() == 0 && proof.getString("reason") == "never_dispatched" &&
            proof.getString("batchId") == RETIRE_BATCH && proof.getJSONArray("operations").length() == 2,
            "AS604_BATCH_RETIRE_IPC_WHOLE_RECEIPT")
        f.queue.acknowledge(f.destination, RETIRE_IDS[1], RETIRE_HASHES[1], "kept")
        yes(courier.request("plain.outbox.list", JSONObject().put("destination", f.destination)).getJSONArray("retirements").length() == 0,
            "only fully durable ACKs remove the whole proof from the receipt stream")
        val ordinary = RetirementFixture(File(work, "ordinary-refusal")).also { it.stage(); it.queue.retire(it.destination, RETIRE_IDS[1], RETIRE_HASHES[1]) }
        SyncService.installApproved(SyncService.Runtime(ordinary.verbs, PlainSpool(File(ordinary.work, "foreground")), ordinary.queue))
        val refused = courier.request("plain.batch.retire", JSONObject(request.toString()).put("destination", ordinary.destination))
        yes(refused.get("retired") == false && refused.get("batchId") == RETIRE_BATCH && refused.get("count") == 2,
            "actual native refusal still binds the complete requested cohort")
        yes(courier.request("plain.outbox.list", JSONObject().put("destination", ordinary.destination)).getJSONArray("retirements").length() == 0,
            "AS604_BATCH_RETIRE_ORDINARY_HAS_NO_PROOF_RECEIPT")
        val oversized = RetirementFixture(File(work, "oversized")).also { it.stage() }
        oversized.remote.beforeRead = { throw Refusal("TOO_LARGE", "fixture provider size limit") }
        check(oversized.queue.drain(oversized.verbs, { true }, 1).held == 1)
        SyncService.installApproved(SyncService.Runtime(oversized.verbs, PlainSpool(File(oversized.work, "foreground")), oversized.queue))
        val held = courier.request("plain.outbox.list", JSONObject().put("destination", oversized.destination)).getJSONArray("jobs").getJSONObject(0)
        yes(held.getString("state") == "held" && held.getString("code") == "TOO_LARGE" && held.getString("name") == "Earlier.md",
            "AS604_OVERSIZE_IPC_RETAINS_NAME")
    } finally { courier.close(); SyncService.disconnect(); BuildConfig.OUTBOX_ENABLED = false }
    return count
}

private fun stoppedAdmissionAfterRestart(work: File) {
    val f = RetirementFixture(work)
    check(f.queue.destination() == null)
    val certificate = Signature("restart fixture signer".toByteArray())
    val service = SyncService().apply {
        noBackupFilesDir = File(work, "companion").apply { mkdirs() }
        packageManager.uidPackages = arrayOf(RapierProducts.APPLICATION_ID)
        packageManager.installed[RapierProducts.APPLICATION_ID] = PackageInfo(arrayOf(certificate))
        packageManager.installed[RapierProducts.SYNC_APPLICATION_ID] = PackageInfo(arrayOf(certificate))
    }
    BuildConfig.APPLICATION_ID = RapierProducts.SYNC_APPLICATION_ID; BuildConfig.OUTBOX_ENABLED = true; Binder.uid = 12001
    SyncService.installApproved(SyncService.Runtime(f.verbs, PlainSpool(File(work, "foreground")), f.queue))
    val session = RapierSyncSession.negotiate(service.onBind(null) as IRapierSync, object : IRapierPro.Stub() {
        override fun hasProEntitlement(major: Int) = Bundle().apply { putInt("protocolMajor", SyncProtocol.MAJOR); putBoolean("entitled", true) }
    })
    val bytes = "next local save".toByteArray(); val hash = SyncPolicy.digest(bytes); val id = "3".repeat(32)
    val file = File(work, "later-original").apply { writeBytes(bytes) }
    fun enqueue() = session.plainEnqueue(f.destination, "notes", "Later.md", file, bytes.size.toLong(), hash, true, null, id, "put", id, 0, 1, "[]")
    try {
        val wakes = OutboxWork.kicked; val prepared = OutboxWork.prepared
        check((runCatching { enqueue() }.exceptionOrNull() as? RapierSyncSession.Refused)?.code == "PAUSED") { "AS604_DURABLE_STOP_RESTART_ENQUEUE" }
        check((runCatching { session.plainBatchCommit(f.destination, RETIRE_BATCH, RETIRE_IDS) }.exceptionOrNull() as? RapierSyncSession.Refused)?.code == "PAUSED") { "AS604_DURABLE_STOP_RESTART_COMMIT" }
        check(!File(f.root, "receipts/$id").exists() && OutboxWork.kicked == wakes && OutboxWork.prepared == prepared)
        session.resume(f.destination, "f".repeat(32), 1)
        check(enqueue().getString("state") == "staged") { "explicit activation still admits a pending later batch" }
        check((runCatching { session.plainBatchCommit(f.destination, id, listOf(id)) }.exceptionOrNull() as? RapierSyncSession.Refused)?.code == "BUSY")
    } finally { SyncService.disconnect(); BuildConfig.OUTBOX_ENABLED = false }
}

object BatchRetirementWitness {
    @JvmStatic fun main(args: Array<String>) {
        require(args.size == 2)
        val work = File(args[1]).apply { mkdirs() }
        when (args[0]) {
            "cases" -> println("PASS: ${retirementCases(work)} native conditional retirement checks")
            "ipc" -> println("PASS: ${retirementIpc(work)} actual courier/session/service retirement checks")
            "stage" -> RetirementFixture(work).stage()
            "retire-cut" -> {
                val f = RetirementFixture(work, FileDurability { dir ->
                    Durable.JVM.syncDirectory(dir)
                    if (dir.name == "retired-batches") Runtime.getRuntime().halt(29)
                })
                f.proof(); error("process-cut fixture did not exit")
            }
            "barrier" -> {
                val f = RetirementFixture(work)
                check(f.fences().keys == setOf("retired-batches/" + RETIRE_BATCH)) { "AS604_BATCH_RETIRE_ATOMIC_COHORT" }
                check(f.queue.drain(f.verbs, { true }).verified == 0 && f.remote.writes == 0 && f.originals()) { "AS604_BATCH_RETIRE_VISIBLE_FENCE" }
                check(f.queue.retirementBatches(f.destination).single().operations == RETIRE_IDS.zip(RETIRE_HASHES))
            }
            "retry" -> {
                val f = RetirementFixture(work); val before = f.proofFile().readBytes()
                f.queue.retire(f.destination, RETIRE_IDS[0], RETIRE_HASHES[0])
                check(f.proofFile().readBytes().contentEquals(before)) { "AS604_BATCH_RETIRE_ORDINARY_PRESERVES_PROOF" }
                check(f.proof() && f.originals() && f.remote.writes == 0)
            }
            "ack-prefix" -> {
                val f = RetirementFixture(work); check(f.proof())
                f.queue.acknowledge(f.destination, RETIRE_IDS[0], RETIRE_HASHES[0], "kept")
            }
            "replay-prefix" -> {
                val f = RetirementFixture(work)
                check(f.proof() && f.queue.retirementBatches(f.destination).single().operations == RETIRE_IDS.zip(RETIRE_HASHES)) { "AS604_BATCH_RETIRE_ACK_PREFIX_REPLAY" }
                check(!File(f.root, "jobs/${RETIRE_IDS[0]}").exists() && f.queue.readBody(f.destination, RETIRE_IDS[1]).body.readBytes().contentEquals(RETIRE_BODIES[1]))
            }
            "ack" -> {
                val f = RetirementFixture(work); check(f.proof())
                for ((index, id) in RETIRE_IDS.withIndex()) f.queue.acknowledge(f.destination, id, RETIRE_HASHES[index], "kept")
                check(f.proof() && f.queue.retirementBatches(f.destination).isEmpty() && f.remote.writes == 0)
            }
            "absent-retire" -> { val f = RetirementFixture(work); check(f.proof() && f.queue.snapshot(f.destination).rows.isEmpty()) }
            "absent-restart" -> {
                val f = RetirementFixture(work)
                check(f.proof() && f.queue.retirementBatches(f.destination).single().operations == RETIRE_IDS.zip(RETIRE_HASHES))
                check((runCatching { f.stage() }.exceptionOrNull() as? Refusal)?.code == "RETIRED")
                for ((index, id) in RETIRE_IDS.withIndex()) f.queue.acknowledge(f.destination, id, RETIRE_HASHES[index], "kept")
                check(f.proof() && f.queue.snapshot(f.destination).rows.isEmpty() && f.queue.retirementBatches(f.destination).isEmpty())
            }
            "reserved-cut" -> {
                val f = RetirementFixture(work, FileDurability { dir ->
                    Durable.JVM.syncDirectory(dir)
                    if (dir.name == "receipts") Runtime.getRuntime().halt(30)
                })
                f.stage(commit = false, count = 1); error("reservation-cut fixture did not exit")
            }
            "reserved-proof" -> {
                val f = RetirementFixture(work)
                check(f.proof() && f.queue.snapshot(f.destination).rows.isEmpty()) { "AS604_BATCH_RETIRE_RESERVED_WITHOUT_BODY" }
                check(f.queue.retirementBatches(f.destination).single().operations == RETIRE_IDS.zip(RETIRE_HASHES))
                for ((index, id) in RETIRE_IDS.withIndex()) f.queue.acknowledge(f.destination, id, RETIRE_HASHES[index], "kept")
                check(f.proof() && f.queue.retirementBatches(f.destination).isEmpty())
            }
            "stop-stage" -> RetirementFixture(work).also { it.stage(); it.queue.pause() }
            "stop-restart" -> stoppedAdmissionAfterRestart(work)
            else -> error("Unknown conditional retirement witness mode")
        }
        println("PASS: " + args[0])
    }
}
