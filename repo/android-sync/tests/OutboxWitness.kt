package app.rapier.sync

import android.content.Context
import android.content.pm.PackageInfo
import android.content.pm.Signature
import android.os.Binder
import android.os.Bundle
import app.rapier.RapierProducts
import app.rapier.NativeTransport
import app.rapier.RapierSyncCourier
import app.rapier.RapierSyncLink
import app.rapier.RapierSyncSession
import app.rapier.openNativeFrame
import java.io.File
import org.json.JSONObject

private val OUTBOX_BODY = "\ufeff# Offline jot\r\nKept α 😀 words\r\n".toByteArray()
private const val OPERATION = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

private class OutboxDiskStore(private val root: File, private val crashAfterPut: Boolean = false, private val crashAfterRemove: Boolean = false) : PlainStore {
    init { root.mkdirs() }
    override fun markers() = listOf(PlainRead(("a".repeat(32) + "\n").toByteArray(), "marker"))
    override fun markerRows() = listOf(PlainFile(SyncProtocol.PLAIN_MARKER, "marker", 33))

    var beforePut: (String, String) -> Unit = { _, _ -> }
    val order = ArrayList<String>()
    val puts: Int get() = File(root, "puts").takeIf { it.isFile }?.readText()?.toInt() ?: 0
    val removes: Int get() = File(root, "removes").takeIf { it.isFile }?.readText()?.toInt() ?: 0
    override fun list(area: String) = emptyList<PlainFile>()
    override fun get(area: String, name: String) = File(root, "$area-$name").takeIf { it.isFile }?.let { PlainRead(it.readBytes(), "remote-1") }
    override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String {
        beforePut(area, name)
        val existing = get(area, name)
        if (condition is PlainCondition.IfAbsent && existing != null || condition is PlainCondition.IfRev && existing?.rev != condition.rev) throw PlainConflict()
        beforeWrite()
        Durable.JVM.write(File(root, "puts"), (puts + 1).toString().toByteArray())
        Durable.JVM.write(File(root, "$area-$name"), bytes)
        order.add("$area/$name")
        if (crashAfterPut) Runtime.getRuntime().halt(23)
        return "remote-1"
    }
    override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit): Boolean {
        val current = get(area, name) ?: return false
        if (current.rev != ifRev) throw PlainConflict()
        beforeWrite()
        check(File(root, "$area-$name").delete()); Durable.JVM.syncDirectory(root)
        Durable.JVM.write(File(root, "removes"), (removes + 1).toString().toByteArray())
        if (crashAfterRemove) Runtime.getRuntime().halt(26)
        return true
    }
}

private fun typedPlaceIdentity(work: File): Int {
    work.mkdirs()
    var checks = 0
    fun yes(value: Boolean, label: String) { kotlin.check(value) { label }; checks++ }
    val keyMonitor = Any()
    class Slot(val file: File) : CredentialSlot {
        override val monitor: Any get() = keyMonitor
        var failAfterWrite = false
        override fun read(): ByteArray? = file.takeIf { it.isFile }?.readBytes()
        override fun write(bytes: ByteArray) { Durable.JVM.write(file, bytes); if (failAfterWrite) throw Refusal("STORAGE", "fixture committed key then lost reply") }
        override fun remove() { if (file.exists()) { check(file.delete()); Durable.JVM.syncDirectory(file.parentFile) } }
    }
    val slots = HashMap<String, Slot>()
    fun slot(id: String) = slots.getOrPut(id) { Slot(File(work, "key-" + id)) }
    val root = File(work, "places")
    val probe = OutboxDiskStore(File(work, "probe"))
    val disk = OutboxDiskStore(File(work, "remote"))
    val queue = PlainOutbox(File(work, "outbox"))
    val hash = SyncPolicy.digest(OUTBOX_BODY)
    fun approve(service: String, fields: Map<String, String>, folder: String = "Notes"): String {
        val account = PlainPlaces.keyAccount(service, fields)
        return PlainPlaces.approve(PlainDestinations(root), service, account, folder, true, probe) { id, alreadyApproved ->
            PlainPlaces.sealKey(PlainDestination(id, service, account, folder), PlainPlaces.keyFields(service, fields), slot(id), alreadyApproved)
        }
    }
    for (service in listOf("webdav", "s3", "r2")) {
        val fields = when (service) {
            "webdav" -> mapOf("endpoint" to "https://dav.fixture/", "username" to "alice", "password" to "first-secret")
            "s3" -> mapOf("endpoint" to "https://s3.fixture", "bucket" to "notes", "region" to "us-east-1", "accessKeyId" to "first-key", "secretAccessKey" to "first-secret")
            else -> mapOf("accountId" to "a".repeat(32), "jurisdiction" to "default", "bucket" to "notes", "accessKeyId" to "first-key", "secretAccessKey" to "first-secret")
        }
        val id = approve(service, fields)
        val principal = if (service == "webdav") "username" else "accessKeyId"
        val secret = if (service == "webdav") "password" else "secretAccessKey"
        val rotated = fields + (secret to "rotated-secret")
        yes(approve(service, rotated) == id, "the same approved principal keeps its ID across secret rotation and rebuilt owners")
        val kept = slot(id).read()!!
        if (service == "webdav") queue.enqueue("1".repeat(32), id, "notes", "Original.md", "put",
            OUTBOX_BODY.size.toLong(), hash, true, null, OUTBOX_BODY.inputStream()) {}
        val other = rotated + (principal to "another-principal")
        val changed = runCatching { approve(service, other) }.exceptionOrNull()
        yes(changed is Refusal && changed.code == "AUTHORITY", "AS604_PLACE_PRINCIPAL_REBIND")
        yes(slot(id).read()!!.contentEquals(kept), "a refused account change preserves its sealed credentials")
        slot(id).remove()
        val missing = runCatching { approve(service, other) }.exceptionOrNull()
        yes(missing is Refusal && missing.code == "AUTH", "AS604_PLACE_MISSING_KEY_REBIND")
        yes(slot(id).read() == null, "a missing key behind an exposed ID is not repaired with another principal")
        slot(id).write("damaged fixture".toByteArray())
        val damaged = runCatching { approve(service, other) }.exceptionOrNull()
        yes(damaged is Refusal && damaged.code == "AUTH", "a corrupt key behind an exposed ID refuses replacement")
        yes(String(slot(id).read()!!) == "damaged fixture", "a corrupt prior binding is kept for review")
        slot(id).write(kept)
        yes(approve(service, rotated) == id, "an unchanged binding stays stable after reconstruction")
        if (service == "webdav") {
            val verbs = PlainVerbs(PlainDestinations(root)) { place ->
                val bytes = slot(place.id).read()
                val credential = try { PlainPlaces.webDavCredential(bytes, place) } finally { bytes?.fill(0) }
                yes(credential.header() == WebDavCredential.of("alice", "rotated-secret").header(), "published work still uses its original approved principal")
                disk
            }
            yes(queue.drain(verbs, { true }).verified == 1 && disk.puts == 1, "published work remains deliverable to its original authority")
            queue.enqueue("2".repeat(32), id, "notes", "Kept.md", "put", OUTBOX_BODY.size.toLong(), hash,
                true, null, OUTBOX_BODY.inputStream()) {}
            verbs.close()
        }
        PlainDestinations(root).forget(id); slot(id).remove()
        val replacement = approve(service, other)
        yes(replacement != id, "a changed principal after Forget receives a new opaque identity")
        if (service == "webdav") {
            yes(queue.drain(PlainVerbs(PlainDestinations(root)) { disk }, { true }).held == 1 && disk.puts == 1,
                "old published work cannot follow a new approval")
            yes(queue.readBody(id, "2".repeat(32)).body.readBytes().contentEquals(OUTBOX_BODY),
                "old authority refusal preserves the exact published original")
        }
    }
    val fields = mapOf("endpoint" to "https://dav.fixture/", "username" to "first", "password" to "secret")
    val account = PlainPlaces.keyAccount("webdav", fields)
    var unpublished: String? = null
    val failed = runCatching {
        PlainPlaces.approve(PlainDestinations(root), "webdav", account, "Unpublished", true, probe) { id, alreadyApproved ->
            unpublished = id
            val holder = slot(id); holder.failAfterWrite = true
            PlainPlaces.sealKey(PlainDestination(id, "webdav", account, "Unpublished"), PlainPlaces.keyFields("webdav", fields), holder, alreadyApproved)
        }
    }.exceptionOrNull()
    yes(failed is Refusal && failed.code == "STORAGE", "the injected first key publication failed")
    yes(PlainDestinations(root).approved().none { it.id == unpublished }, "AS604_PLACE_EXPOSED_BEFORE_KEY")
    yes(approve("webdav", fields + ("username" to "second"), "Unpublished") != unpublished,
        "a later first approval cannot inherit an unpublished principal's ID")
    return checks
}

private fun foregroundCloseIpc(work: File): Int {
    val certificate = Signature("fixture same signer".toByteArray())
    val service = SyncService().apply {
        noBackupFilesDir = File(work, "companion").apply { mkdirs() }
        packageManager.uidPackages = arrayOf(RapierProducts.APPLICATION_ID)
        packageManager.installed[RapierProducts.APPLICATION_ID] = PackageInfo(arrayOf(certificate))
        packageManager.installed[RapierProducts.SYNC_APPLICATION_ID] = PackageInfo(arrayOf(certificate))
    }
    BuildConfig.APPLICATION_ID = RapierProducts.SYNC_APPLICATION_ID; BuildConfig.OUTBOX_ENABLED = false; Binder.uid = 12001
    val places = PlainDestinations(File(service.noBackupFilesDir, "plain"))
    val destination = places.approve("webdav", "fixture", "Notes", true, true, "a".repeat(32))
    val disk = OutboxDiskStore(File(work, "remote"))
    val verbs = PlainVerbs(places) { disk }
    SyncService.installApproved(SyncService.Runtime(verbs, PlainSpool(File(service.noBackupFilesDir, "spool"))))
    val grant = object : IRapierPro.Stub() { override fun hasProEntitlement(major: Int) = Bundle().apply {
        putInt("protocolMajor", SyncProtocol.MAJOR); putBoolean("entitled", true)
    } }
    val session = RapierSyncSession.negotiate(service.onBind(null) as IRapierSync, grant)
    val courier = RapierSyncCourier(File(work, "app").apply { mkdirs() }, { error("Close must not inspect or bind another peer") }) { session }
    val source = File(work, "body").apply { writeBytes(OUTBOX_BODY) }
    val started = java.util.concurrent.CountDownLatch(1); val release = java.util.concurrent.CountDownLatch(1)
    val failed = java.util.concurrent.atomic.AtomicReference<Throwable?>()
    disk.beforePut = { _, _ -> started.countDown(); check(release.await(5, java.util.concurrent.TimeUnit.SECONDS)) }
    val transfer = Thread {
        try { session.plainPut(destination, "notes", "Closing.md", source, OUTBOX_BODY.size.toLong(),
            SyncPolicy.digest(OUTBOX_BODY), true, null) }
        catch (error: Throwable) { failed.set(error) }
    }.apply { start() }
    var closeFailure: Throwable? = null
    try {
        check(started.await(5, java.util.concurrent.TimeUnit.SECONDS))
        try { courier.request("detach", JSONObject()) } catch (error: Throwable) { closeFailure = error }
    } finally { release.countDown(); transfer.join(5000) }
    kotlin.check(disk.puts == 0 && (failed.get() as? RapierSyncSession.Refused)?.code == "PAUSED") { "AS604_FOREGROUND_CLOSE_UNFENCED" }
    check(!transfer.isAlive && closeFailure == null && !session.outboxOffered)
    courier.close(); SyncService.disconnect()
    return 2
}

private fun outboxIpc(work: File): Int {
    val checks = java.util.concurrent.atomic.AtomicInteger()
    fun check(value: Boolean) { kotlin.check(value); checks.incrementAndGet() }
    val certificate = Signature("fixture same signer".toByteArray())
    val context = Context().apply {
        packageName = RapierProducts.APPLICATION_ID
        packageManager.installed[RapierProducts.APPLICATION_ID] = PackageInfo(arrayOf(certificate))
        packageManager.installed[RapierProducts.SYNC_APPLICATION_ID] = PackageInfo(arrayOf(certificate))
    }
    val service = SyncService().apply {
        noBackupFilesDir = File(work, "companion").apply { mkdirs() }
        packageManager.uidPackages = arrayOf(RapierProducts.APPLICATION_ID)
        packageManager.installed[RapierProducts.APPLICATION_ID] = PackageInfo(arrayOf(certificate))
        packageManager.installed[RapierProducts.SYNC_APPLICATION_ID] = PackageInfo(arrayOf(certificate))
    }
    BuildConfig.APPLICATION_ID = RapierProducts.SYNC_APPLICATION_ID; Binder.uid = 12001
    val places = PlainDestinations(File(service.noBackupFilesDir, "plain"))
    val destination = places.approve("webdav", "fixture", "Notes", true, true, "a".repeat(32))
    val disk = OutboxDiskStore(File(work, "remote"))
    val queue = PlainOutbox(File(service.noBackupFilesDir, "outbox"))
    val verbs = PlainVerbs(places) { disk }
    val runtime = SyncService.Runtime(verbs, PlainSpool(File(service.noBackupFilesDir, "spool")), queue)
    SyncService.installApproved(runtime)
    val ipc = service.onBind(null) as IRapierSync
    var entitled = true
    val grant = object : IRapierPro.Stub() { override fun hasProEntitlement(major: Int) = Bundle().apply {
        putInt("protocolMajor", SyncProtocol.MAJOR); putBoolean("entitled", entitled)
    } }
    BuildConfig.OUTBOX_ENABLED = false
    check(!RapierSyncSession.negotiate(ipc, grant).outboxOffered)
    BuildConfig.OUTBOX_ENABLED = true
    val old = ipc.negotiate(SyncProtocol.MAJOR, 0, SyncProtocol.TRANSFER.toTypedArray())
    check(old.get("protocolMinor") == 0 && SyncProtocol.PLAIN_OUTBOX !in old.getStringArray("capabilities").orEmpty())
    check(ipc.negotiate(SyncProtocol.MAJOR, 0, arrayOf(SyncProtocol.PLAIN_OUTBOX)).getString("code") == "CAPABILITY")
    val session = RapierSyncSession.negotiate(ipc, grant)
    check(session.outboxOffered)
    val courier = RapierSyncCourier(File(work, "app").apply { mkdirs() }, { RapierSyncLink.offer(context) }) { session }
    val hash = SyncPolicy.digest(OUTBOX_BODY)
    val request = JSONObject().put("destination", destination).put("area", "notes").put("name", "Note.md").put("op", "put")
        .put("size", OUTBOX_BODY.size).put("sha256", hash).put("ifAbsent", true).put("operationId", OPERATION)
        .put("batchId", OPERATION).put("batchIndex", 0).put("batchSize", 1).put("dependencies", org.json.JSONArray())
    check(runCatching { courier.request("plain.enqueue.begin", JSONObject(request.toString()).apply { remove("op") }) }.isFailure)
    check(queue.rows(destination).isEmpty())
    check(ipc.negotiate(SyncProtocol.MAJOR, 1, arrayOf(SyncProtocol.PLAIN_OUTBOX)).getString("code") == "CAPABILITY")
    check(ipc.negotiate(SyncProtocol.MAJOR, 2, arrayOf(SyncProtocol.PLAIN_OUTBOX)).getString("code") == "CAPABILITY")
    val transfer = courier.request("plain.enqueue.begin", request).getString("transfer")
    val head = JSONObject().put("v", 1).put("op", "sync.plain.put.chunk").put("requestId", "fixture-1")
        .put("generation", "fixture").put("meta", JSONObject().put("transfer", transfer).put("offset", 0)).toString()
    val frame = openNativeFrame(NativeTransport.frame(head, OUTBOX_BODY), null, RapierSyncCourier.CHUNK) ?: error("frame refused")
    courier.answer(frame, true) { check(JSONObject(it as String).getJSONObject("meta").getBoolean("ok")) }
    check((runCatching { courier.request("plain.put.end", JSONObject().put("transfer", transfer)) }.exceptionOrNull() as? RapierSyncSession.Refused)?.code == "PROTOCOL")
    val receipt = courier.request("plain.enqueue.end", JSONObject().put("transfer", transfer))
    check(!receipt.getBoolean("queued") && receipt.getString("state") == "staged" && !receipt.has("rev") && disk.puts == 0)
    check(queue.drain(verbs, { true }).verified == 0 && disk.puts == 0) { "AS604_BATCH_BEFORE_COMMIT" }
    check(OutboxWork.prepared == 0 && OutboxWork.kicked == 0)
    val committed = courier.request("plain.batch.commit", JSONObject().put("destination", destination).put("batchId", OPERATION)
        .put("operationIds", org.json.JSONArray(listOf(OPERATION))))
    check(committed.getBoolean("committed") && committed.getInt("count") == 1)
    check(OutboxWork.prepared == 1 && OutboxWork.kicked == 1)
    check(courier.request("plain.status", JSONObject()).getBoolean("outbox"))
    val row = courier.request("plain.outbox.list", JSONObject().put("destination", destination)).getJSONArray("jobs").getJSONObject(0)
    check(row.getString("operationId") == OPERATION && row.getString("sha256") == hash)
    val download = courier.request("plain.outbox.get.begin", JSONObject().put("destination", destination).put("operationId", OPERATION))
    check(download.getString("operationId") == OPERATION && download.getString("sha256") == hash && !download.has("rev"))
    courier.request("plain.get.end", JSONObject().put("transfer", download.getString("transfer")))
    entitled = false
    val cold = RapierSyncSession.negotiate(ipc, grant)
    val recovery = RapierSyncCourier(File(work, "recovery-app").apply { mkdirs() }, { RapierSyncLink.offer(context) }) { cold }
    val lockedStatus = recovery.request("plain.status", JSONObject())
    check(lockedStatus.getBoolean("outbox") && lockedStatus.getJSONArray("destinations").length() == 0)
    recovery.request("pause", JSONObject())
    check(recovery.request("plain.outbox.list", JSONObject().put("destination", destination)).getJSONArray("jobs").length() == 1)
    val recovered = recovery.request("plain.outbox.get.begin", JSONObject().put("destination", destination).put("operationId", OPERATION))
    val readHead = JSONObject().put("v", 1).put("op", "sync.plain.get.chunk").put("requestId", "recover-1")
        .put("generation", "fixture").put("meta", JSONObject().put("transfer", recovered.getString("transfer")).put("offset", 0).put("size", OUTBOX_BODY.size)).toString()
    val readFrame = openNativeFrame(NativeTransport.frame(readHead, ByteArray(0)), null, RapierSyncCourier.CHUNK) ?: error("recovery frame refused")
    recovery.answer(readFrame, false) {
        val answer = JSONObject(it as String)
        check(answer.getJSONObject("meta").getBoolean("ok") && answer.getString("bytes") == NativeTransport.textForm(OUTBOX_BODY))
    }
    check((runCatching { cold.plainList(destination, "notes") }.exceptionOrNull() as? RapierSyncSession.Refused)?.code == "PRO_REQUIRED")
    check((runCatching { cold.resume(destination, "7".repeat(32), 0) }.exceptionOrNull() as? RapierSyncSession.Refused)?.code == "PRO_REQUIRED")
    val lockedSource = File(work, "locked-source").apply { writeBytes(OUTBOX_BODY) }
    check((runCatching { cold.plainEnqueue(destination, "notes", "Blocked.md", lockedSource, OUTBOX_BODY.size.toLong(), hash, true, null, "0".repeat(32), "put", "0".repeat(32), 0, 1, "[]") }.exceptionOrNull() as? RapierSyncSession.Refused)?.code == "PRO_REQUIRED")
    recovery.close()
    check((runCatching { queue.drain(verbs, { entitled }) }.exceptionOrNull() as? Refusal)?.code == "PRO_REQUIRED")
    check(disk.puts == 0)
    entitled = true
    val kicksBeforeResume = OutboxWork.kicked
    session.resume(destination, "7".repeat(32), 1)
    check(OutboxWork.kicked == kicksBeforeResume + 1)
    check(queue.drain(verbs, { entitled }).verified == 1)
    val kicksBeforeAck = OutboxWork.kicked
    val ack = courier.request("plain.outbox.ack", JSONObject().put("destination", destination).put("operationId", OPERATION).put("sha256", hash).put("disposition", "verified"))
    check(OutboxWork.kicked == kicksBeforeAck)
    check(ack.getBoolean("acknowledged") && ack.getString("operationId") == OPERATION && disk.puts == 1)
    check(courier.request("plain.outbox.list", JSONObject().put("destination", destination)).getJSONArray("jobs").length() == 0)
    val source = File(work, "next-body").apply { writeBytes(OUTBOX_BODY) }
    fun stage(id: String, area: String, name: String, batchId: String = id, index: Int = 0, count: Int = 1) = session.plainEnqueue(destination, area, name, source,
        OUTBOX_BODY.size.toLong(), hash, true, null, id, "put", batchId, index, count, "[]")
    fun enqueue(id: String, area: String, name: String): JSONObject {
        stage(id, area, name)
        return session.plainBatchCommit(destination, id, listOf(id))
    }
    stage("a".repeat(32), "attachments", "First.png", "a".repeat(32), 0, 2)
    stage("b".repeat(32), "attachments", "Second.png", "a".repeat(32), 1, 2)
    session.plainBatchCommit(destination, "a".repeat(32), listOf("a".repeat(32), "b".repeat(32)))
    val started = java.util.concurrent.CountDownLatch(1); val release = java.util.concurrent.CountDownLatch(1)
    val admitted = java.util.concurrent.CountDownLatch(1); val errors = java.util.concurrent.ConcurrentLinkedQueue<Throwable>()
    disk.beforePut = { area, name -> if (area == "attachments" && name == "First.png") {
        started.countDown(); check(release.await(5, java.util.concurrent.TimeUnit.SECONDS))
    } }
    val worker = Thread {
        runtime.gate.acquire()
        try { queue.drain(verbs, { true }) } catch (error: Throwable) { errors.add(error) }
        finally { runtime.gate.release() }
    }.apply { start() }
    try {
        check(started.await(5, java.util.concurrent.TimeUnit.SECONDS))
        val caller = Thread {
            try {
                check(stage("c".repeat(32), "notes", "Next.md").getString("state") == "staged")
                check((runCatching { session.plainBatchCommit(destination, "c".repeat(32), listOf("c".repeat(32))) }.exceptionOrNull() as? RapierSyncSession.Refused)?.code == "BUSY")
                check(session.plainOutbox(destination).length() == 3)
                val body = java.io.ByteArrayOutputStream()
                session.plainOutboxGet(destination, "c".repeat(32), body)
                check(body.toByteArray().contentEquals(OUTBOX_BODY))
                admitted.countDown()
            }
            catch (error: Throwable) { errors.add(error) }
        }.apply { start() }
        check(admitted.await(2, java.util.concurrent.TimeUnit.SECONDS))
        release.countDown(); caller.join(5000); worker.join(5000)
        check(!caller.isAlive && !worker.isAlive && errors.isEmpty())
        check(disk.order.takeLast(2) == listOf("attachments/First.png", "attachments/Second.png")) { "AS604_BATCH_CORE_ORDER" }
        session.plainBatchCommit(destination, "c".repeat(32), listOf("c".repeat(32)))
        check(queue.drain(verbs, { true }).verified == 1)
        check(disk.order.takeLast(3) == listOf("attachments/First.png", "attachments/Second.png", "notes/Next.md"))
    } finally { release.countDown(); worker.join(5000) }
    disk.beforePut = { _, _ -> }
    enqueue("d".repeat(32), "notes", "After-close.md")
    val foregroundAdmission = verbs.admission()
    courier.request("detach", JSONObject()); courier.close()
    check(queue.destination() == destination)
    check((runCatching { foregroundAdmission() }.exceptionOrNull() as? Refusal)?.code == "PAUSED")
    check(queue.drain(verbs, { true }).verified == 1)
    check(disk.get("notes", "After-close.md")!!.bytes.contentEquals(OUTBOX_BODY))
    val next = RapierSyncCourier(File(work, "next-app").apply { mkdirs() }, { RapierSyncLink.offer(context) }) { session }
    enqueue("f".repeat(32), "notes", "Explicitly-paused.md")
    next.request("pause", JSONObject()); next.request("detach", JSONObject())
    check(queue.destination() == null && queue.drain(verbs, { true }).verified == 0)
    val restarted = PlainOutbox(File(service.noBackupFilesDir, "outbox"))
    check(restarted.destination() == null && restarted.readBody(destination, "f".repeat(32)).body.readBytes().contentEquals(OUTBOX_BODY))
    entitled = false
    val retire = next.request("plain.outbox.retire", JSONObject().put("destination", destination).put("operationId", "f".repeat(32)).put("sha256", hash))
    check(retire.getBoolean("retired") && retire.getString("operationId") == "f".repeat(32))
    check(queue.rows(destination).single { it.operationId == "f".repeat(32) }.state == "retired")
    next.request("plain.outbox.ack", JSONObject().put("destination", destination).put("operationId", "f".repeat(32)).put("sha256", hash).put("disposition", "kept"))
    val remaining = next.request("plain.outbox.list", JSONObject().put("destination", destination)).getJSONArray("jobs")
    check((0 until remaining.length()).none { remaining.getJSONObject(it).getString("operationId") in setOf(OPERATION, "f".repeat(32)) })
    entitled = true
    val kicksBeforeEmptyResume = OutboxWork.kicked
    session.resume(destination, "7".repeat(32), 2)
    check(OutboxWork.kicked == kicksBeforeEmptyResume)
    check(queue.drain(verbs, { true }).verified == 0 && disk.get("notes", "Explicitly-paused.md") == null)
    check((runCatching { enqueue("f".repeat(32), "notes", "Explicitly-paused.md") }.exceptionOrNull() as? RapierSyncSession.Refused)?.code == "RETIRED")
    val removalId = "9".repeat(32)
    check(session.plainEnqueue(destination, "notes", "After-close.md", source,
        OUTBOX_BODY.size.toLong(), hash, false, "remote-1", removalId, "remove", removalId, 0, 1, "[]").getString("state") == "staged")
    session.plainBatchCommit(destination, removalId, listOf(removalId))
    check(queue.drain(verbs, { true }).verified == 1)
    val receipts = session.plainOutbox(destination)
    val removed = (0 until receipts.length()).map { receipts.getJSONObject(it) }.single { it.getString("operationId") == removalId }
    check(removed.getString("op") == "remove" && removed.getString("state") == "verified" && removed.has("rev") && removed.isNull("rev"))
    check(removed.getString("sha256") == hash && disk.removes == 1 && disk.get("notes", "After-close.md") == null)
    session.plainOutboxAcknowledge(destination, removalId, hash, "verified")
    check(session.plainEnqueue(destination, "notes", "After-close.md", source,
        OUTBOX_BODY.size.toLong(), hash, false, "remote-1", removalId, "remove", removalId, 0, 1, "[]").getString("state") == "acknowledged")
    check(disk.removes == 1)
    val raw = android.os.ParcelFileDescriptor.open(source, android.os.ParcelFileDescriptor.MODE_READ_ONLY)
    check(ipc.plainPut(SyncProtocol.MAJOR, destination, "notes", "Raw.md", raw, OUTBOX_BODY.size.toLong(),
        hash, true, null).getString("code") == "CAPABILITY")
    check(runtime.spool.jobs().isEmpty() && disk.get("notes", "Raw.md") == null)
    check(ipc.plainRemove(SyncProtocol.MAJOR, destination, "notes", "Note.md", "remote-1").getString("code") == "CAPABILITY")
    check(disk.removes == 1 && disk.get("notes", "Note.md") != null)
    val beforeLegacyOutbox = session.plainOutbox(destination).length()
    val legacy = runtime.spool.stage(destination, "notes", "Locked.md", OUTBOX_BODY.size.toLong(), hash,
        true, null, OUTBOX_BODY.inputStream())
    session.plainOutboxRetire(destination, legacy.id, hash)
    check(session.plainOutbox(destination).length() == beforeLegacyOutbox)
    val restartedSpool = PlainSpool(File(service.noBackupFilesDir, "spool"))
    val restartedQueue = PlainOutbox(File(service.noBackupFilesDir, "outbox"))
    val restartedVerbs = PlainVerbs(places) { disk }
    SyncService.installApproved(SyncService.Runtime(restartedVerbs, restartedSpool, restartedQueue))
    val beforeResume = disk.puts
    val resumed = session.resume(destination, "8".repeat(32), 0)
    kotlin.check(disk.puts == beforeResume && disk.get("notes", "Locked.md") == null) { "AS604_LEGACY_SPOOL_PUBLISHED" }
    checks.incrementAndGet()
    check(resumed == (0 to 0))
    check(restartedSpool.jobs().single().body.readBytes().contentEquals(OUTBOX_BODY))
    check(restartedQueue.drain(restartedVerbs, { true }).verified == 0 && disk.puts == beforeResume)
    check(ipc.pause(SyncProtocol.MAJOR, "7".repeat(32), 3).get("ok") == true)
    check(ipc.resume(SyncProtocol.MAJOR, destination, "7".repeat(32), 2).getString("code") == "PAUSED")
    check(PlainOutbox(File(service.noBackupFilesDir, "outbox")).destination() == null)
    next.close()
    SyncService.disconnect(); BuildConfig.OUTBOX_ENABLED = false
    return checks.get()
}

private fun batchCases(work: File): Int {
    var checks = 0
    fun yes(value: Boolean, label: String) { check(value) { label }; checks++ }
    fun refusal(code: String, label: String, action: () -> Unit) {
        val error = runCatching(action).exceptionOrNull()
        yes(error is Refusal && error.code == code, label)
    }
    val mediaId = "f".repeat(32); val noteId = "0".repeat(32); val batchId = "b".repeat(32)
    val media = byteArrayOf(0, 1, -128, -1)
    val note = "![photo](attachments/photo.bin)\r\nExact offline words α\n".toByteArray()
    val dependency = PlainOutbox.Dependency("attachments", "photo.bin", SyncPolicy.digest(media), media.size.toLong())
    class Fixture(name: String) {
        val root = File(work, name).apply { mkdirs() }
        val places = PlainDestinations(File(root, "places"))
        val destination = places.approve("webdav", "fixture", "Notes", true, true, "a".repeat(32))
        val remote = File(root, "remote")
        val disk = OutboxDiskStore(remote)
        val verbs = PlainVerbs(places) { disk }
        fun queue() = PlainOutbox(File(root, "outbox"))
        fun stage(q: PlainOutbox, id: String, index: Int, count: Int, area: String, name: String, bytes: ByteArray,
            dependencies: List<PlainOutbox.Dependency> = emptyList(), batch: String = batchId, ifRev: String? = null, op: String = "put") =
            q.stage(id, destination, area, name, op, bytes.size.toLong(), SyncPolicy.digest(bytes), ifRev == null, ifRev,
                batch, index, count, dependencies, bytes.inputStream()) {}
        fun pair(q: PlainOutbox) {
            stage(q, mediaId, 0, 2, "attachments", "photo.bin", media)
            stage(q, noteId, 1, 2, "notes", "Pictured.md", note, listOf(dependency))
        }
        fun commit(q: PlainOutbox) = q.commitBatch(destination, batchId, listOf(mediaId, noteId))
    }
    run {
        val f = Fixture("cut"); val q = f.queue(); f.pair(q)
        yes(f.queue().drain(f.verbs, { true }).verified == 0 && f.disk.puts == 0, "AS604_BATCH_BEFORE_COMMIT")
        yes(f.queue().rows(f.destination).all { it.state == "staged" }, "complete private staging is not a publication")
        refusal("CONFLICT", "AS604_BATCH_ORDER_IMMUTABLE") { q.commitBatch(f.destination, batchId, listOf(noteId, mediaId)) }
        refusal("CONFLICT", "AS604_BATCH_DEPENDENCY_IMMUTABLE") {
            f.stage(q, noteId, 1, 2, "notes", "Pictured.md", note, listOf(dependency.copy(sha256 = "0".repeat(64))))
        }
        f.commit(q)
        refusal("CONFLICT", "the published batch id cannot be reused for a subset") { q.commitBatch(f.destination, batchId, listOf(mediaId)) }
        yes(f.queue().drain(f.verbs, { true }).verified == 2, "AS604_BATCH_CORE_ORDER")
        yes(f.disk.order == listOf("attachments/photo.bin", "notes/Pictured.md"), "AS604_BATCH_CORE_ORDER")
        yes(f.disk.get("notes", "Pictured.md")!!.bytes.contentEquals(note), "the closed-page note remains byte exact")
        q.acknowledge(f.destination, mediaId, SyncPolicy.digest(media), "verified")
        q.acknowledge(f.destination, noteId, SyncPolicy.digest(note), "verified")
        yes(f.commit(f.queue()) == 2 && f.queue().drain(f.verbs, { true }).verified == 0 && f.disk.puts == 2,
            "an acknowledged exact batch replay does not republish")
    }
    run {
        val f = Fixture("already-remote"); val q = f.queue()
        Durable.JVM.write(File(f.remote, "attachments-photo.bin"), media)
        f.stage(q, noteId, 0, 1, "notes", "Pictured.md", note, listOf(dependency))
        q.commitBatch(f.destination, batchId, listOf(noteId))
        Durable.JVM.write(File(f.remote, "attachments-photo.bin"), byteArrayOf(9, 9, 9, 9))
        yes(f.queue().drain(f.verbs, { true }).held == 1 && f.disk.puts == 0, "AS604_BATCH_REMOTE_DEPENDENCY")
        yes(q.rows(f.destination).single().code == "DEPENDENCY" && f.disk.get("notes", "Pictured.md") == null,
            "a media file not PUT in this batch still has an exact declared-byte barrier")
        yes(q.readBody(f.destination, noteId).body.readBytes().contentEquals(note), "a dependency hold keeps the exact note")
    }
    run {
        val f = Fixture("dependency-at-send"); val q = f.queue()
        Durable.JVM.write(File(f.remote, "attachments-photo.bin"), media)
        f.stage(q, noteId, 0, 1, "notes", "Pictured.md", note, listOf(dependency))
        q.commitBatch(f.destination, batchId, listOf(noteId))
        f.disk.beforePut = { _, _ -> Durable.JVM.write(File(f.remote, "attachments-photo.bin"), byteArrayOf(7, 7, 7, 7)) }
        yes(q.drain(f.verbs, { true }).held == 1 && f.disk.puts == 0 && f.disk.get("notes", "Pictured.md") == null,
            "AS604_BATCH_DEPENDENCY_BEFORE_SEND")
        yes(!File(f.root, "outbox/jobs/$noteId/attempt").exists(), "a proved dependency refusal is before the uncertain mutation fence")
    }
    for (retire in listOf(false, true)) run {
        val f = Fixture(if (retire) "retired" else "kept"); val q = f.queue(); f.pair(q); f.commit(q)
        if (retire) q.retire(f.destination, mediaId, SyncPolicy.digest(media))
        else Durable.JVM.write(File(f.remote, "attachments-photo.bin"), byteArrayOf(2, 2, 2, 2))
        q.drain(f.verbs, { true })
        yes(f.disk.get("notes", "Pictured.md") == null, "an unresolved first media operation stops the batch")
        q.acknowledge(f.destination, mediaId, SyncPolicy.digest(media), "kept")
        val before = f.disk.puts
        yes(f.queue().drain(f.verbs, { true }).verified == 0 && f.disk.puts == before && f.disk.get("notes", "Pictured.md") == null &&
            q.rows(f.destination).single { it.operationId == noteId }.state == "queued",
            if (retire) "AS604_BATCH_RETIRED_BARRIER" else "AS604_BATCH_KEPT_BARRIER")
        val fresh = "a".repeat(32)
        f.stage(q, fresh, 0, 1, "notes", "Later.md", OUTBOX_BODY, batch = fresh)
        refusal("BUSY", "AS604_BATCH_UNRESOLVED_ADMISSION") { q.commitBatch(f.destination, fresh, listOf(fresh)) }
        yes(q.readBody(f.destination, noteId).body.readBytes().contentEquals(note), "the later unpublished original remains recoverable")
        q.retire(f.destination, noteId, SyncPolicy.digest(note))
        q.acknowledge(f.destination, noteId, SyncPolicy.digest(note), "kept")
        q.commitBatch(f.destination, fresh, listOf(fresh))
        yes(q.drain(f.verbs, { true }).verified == 1 && f.disk.get("notes", "Pictured.md") == null,
            "only a fresh core admission after complete disposal can run replacement work")
    }
    run {
        val f = Fixture("verified-ack"); val q = f.queue(); f.pair(q); f.commit(q)
        yes(q.drain(f.verbs, { true }, maxFiles = 1).verified == 1, "the worker may yield between declared operations")
        q.acknowledge(f.destination, mediaId, SyncPolicy.digest(media), "verified")
        yes(f.queue().drain(f.verbs, { true }).verified == 1 && f.disk.puts == 2, "AS604_BATCH_VERIFIED_ACK_PROGRESS")
    }
    run {
        val f = Fixture("verified-remove-ack"); val q = f.queue()
        Durable.JVM.write(File(f.remote, "notes-Old.md"), OUTBOX_BODY)
        f.stage(q, mediaId, 0, 2, "notes", "Old.md", OUTBOX_BODY, ifRev = "remote-1", op = "remove")
        f.stage(q, noteId, 1, 2, "notes", "Next.md", note)
        f.commit(q); q.drain(f.verbs, { true }, maxFiles = 1)
        q.acknowledge(f.destination, mediaId, SyncPolicy.digest(OUTBOX_BODY), "verified")
        yes(f.queue().drain(f.verbs, { true }).verified == 1 && f.disk.removes == 1,
            "AS604_BATCH_VERIFIED_ABSENCE_ACK")
    }
    for (missing in listOf("batches/$batchId", "sequence", "receipts/$mediaId")) run {
        val f = Fixture("missing-" + missing.substringBefore('/')); val q = f.queue(); f.pair(q); f.commit(q)
        val file = File(f.root, "outbox/$missing"); val saved = file.readBytes(); check(file.delete())
        refusal("STORAGE", when {
            missing.startsWith("batches") -> "AS604_BATCH_MISSING_MANIFEST"
            missing == "sequence" -> "AS604_BATCH_MISSING_COUNTER"
            else -> "AS604_BATCH_MISSING_RECEIPT"
        }) { f.queue().drain(f.verbs, { true }) }
        yes(f.disk.puts == 0 && !file.exists(), "missing ordering metadata never reconstructs or publishes")
        yes(File(f.root, "outbox/jobs/$mediaId/body").readBytes().contentEquals(media), "missing metadata keeps the published original")
        Durable.JVM.write(file, saved)
        yes(f.queue().drain(f.verbs, { true }).verified == 2, "restoring exact committed metadata recovers the declared order")
    }
    return checks
}

private fun batchProcess(mode: String, root: File): JSONObject {
    val places = PlainDestinations(File(root, "places"))
    val destination = places.approve("webdav", "fixture", "Notes", true, true, "a".repeat(32))
    val queue = PlainOutbox(File(root, "outbox"))
    val remote = File(root, "remote")
    val disk = OutboxDiskStore(remote, crashAfterPut = mode == "batch-upload-crash")
    val verbs = PlainVerbs(places) { disk }
    val media = byteArrayOf(0, 1, -128, -1); val note = "![photo](attachments/photo.bin)\r\nKept offline α\n".toByteArray()
    val mediaId = "f".repeat(32); val noteId = "0".repeat(32); val batchId = "b".repeat(32)
    fun stage() {
        queue.stage(mediaId, destination, "attachments", "photo.bin", "put", media.size.toLong(), SyncPolicy.digest(media), true, null,
            batchId, 0, 2, emptyList(), media.inputStream()) {}
        queue.stage(noteId, destination, "notes", "Pictured.md", "put", note.size.toLong(), SyncPolicy.digest(note), true, null,
            batchId, 1, 2, listOf(PlainOutbox.Dependency("attachments", "photo.bin", SyncPolicy.digest(media), media.size.toLong())), note.inputStream()) {}
    }
    when (mode) {
        "batch-stage-private" -> { stage(); check(disk.puts == 0) }
        "batch-before-commit" -> {
            check(queue.drain(verbs, { true }).verified == 0 && disk.puts == 0) { "AS604_BATCH_BEFORE_COMMIT" }
            check(queue.rows(destination).map { it.state } == listOf("staged", "staged"))
            check(queue.readBody(destination, mediaId).body.readBytes().contentEquals(media))
            check(queue.readBody(destination, noteId).body.readBytes().contentEquals(note))
        }
        "batch-stage", "batch-commit" -> { stage(); queue.commitBatch(destination, batchId, listOf(mediaId, noteId)); check(disk.puts == 0) }
        "batch-upload-crash" -> { queue.drain(verbs, { true }); error("the media commit crash did not happen") }
        "batch-recover" -> {
            check(queue.drain(verbs, { true }).verified == 2 && disk.puts == 2) { "AS604_BATCH_CLOSED_PAGE" }
            check(disk.get("attachments", "photo.bin")!!.bytes.contentEquals(media))
            check(disk.get("notes", "Pictured.md")!!.bytes.contentEquals(note))
            check(queue.rows(destination).all { it.state == "verified" })
        }
        "batch-remote-delete" -> { check(File(remote, "attachments-photo.bin").delete()); Durable.JVM.syncDirectory(remote) }
        "batch-held" -> {
            check(queue.drain(verbs, { true }).held == 1 && disk.puts == 1 && disk.get("notes", "Pictured.md") == null) { "AS604_BATCH_UNKNOWN_STOPS_NOTE" }
            check(queue.rows(destination).first().code == "UNCONFIRMED")
            check(queue.readBody(destination, mediaId).body.readBytes().contentEquals(media))
            check(queue.readBody(destination, noteId).body.readBytes().contentEquals(note))
        }
        else -> error("unknown batch process mode")
    }
    return JSONObject().put("mode", mode).put("ok", true).put("puts", disk.puts)
}

fun main(args: Array<String>) {
    val mode = args[0]; val root = File(args[1]).apply { mkdirs() }
    if (mode == "batch-cases") { println(JSONObject().put("checks", batchCases(root))); return }
    if (mode.startsWith("batch-")) { println(batchProcess(mode, root)); return }
    if (mode == "ipc") { println(JSONObject().put("checks", typedPlaceIdentity(File(root, "place-identity")) + foregroundCloseIpc(File(root, "foreground-close")) + outboxIpc(root))); return }
    val places = PlainDestinations(File(root, "places"))
    val destination = places.approve("webdav", "fixture", "Notes", true, true, "a".repeat(32))
    val crashBarrier = FileDurability { dir ->
        Durable.JVM.syncDirectory(dir)
        if (mode == "reservation-crash" && dir == File(root, "outbox/receipts") && File(dir, OPERATION).isFile) Runtime.getRuntime().halt(25)
        if (mode == "published-crash" && dir == File(root, "outbox/jobs") && File(dir, OPERATION).isDirectory) Runtime.getRuntime().halt(24)
    }
    val queue = PlainOutbox(File(root, "outbox"), durability = crashBarrier)
    val disk = OutboxDiskStore(File(root, "remote"), crashAfterPut = mode == "upload-crash", crashAfterRemove = mode == "remove-crash")
    val verbs = PlainVerbs(places) { disk }
    val hash = SyncPolicy.digest(OUTBOX_BODY)
    fun enqueue() = queue.enqueue(OPERATION, destination, "notes", "Note.md", "put", OUTBOX_BODY.size.toLong(), hash, true, null, OUTBOX_BODY.inputStream()) {}
    when (mode) {
        "stage" -> { check(enqueue().state == "queued"); check(disk.puts == 0) }
        "reservation-crash" -> { enqueue(); error("reservation crash did not happen") }
        "reservation-recover" -> {
            check(queue.rows(destination).isEmpty())
            check(!File(root, "outbox/receipts/" + OPERATION).exists())
            check(enqueue().state == "queued")
            check(queue.drain(verbs, { true }).verified == 1 && disk.puts == 1)
        }
        "remote-delete" -> {
            check(File(root, "remote/notes-Note.md").delete()); Durable.JVM.syncDirectory(File(root, "remote"))
        }
        "uncertain-recover" -> {
            check(queue.drain(verbs, { true }).held == 1)
            check(queue.rows(destination).single().code == "UNCONFIRMED")
            check(disk.puts == 1 && disk.get("notes", "Note.md") == null)
            check(queue.readBody(destination, OPERATION).body.readBytes().contentEquals(OUTBOX_BODY))
        }
        "remove-stage" -> {
            Durable.JVM.write(File(root, "remote/notes-Note.md"), OUTBOX_BODY)
            queue.enqueue(OPERATION, destination, "notes", "Note.md", "remove", OUTBOX_BODY.size.toLong(),
                hash, false, "remote-1", OUTBOX_BODY.inputStream()) {}
            check(disk.removes == 0)
        }
        "remove-crash" -> { queue.drain(verbs, { true }); error("removal crash did not happen") }
        "remove-recover" -> {
            check(queue.drain(verbs, { true }).verified == 1)
            check(queue.rows(destination).single().rev == null)
            check(disk.removes == 1 && disk.get("notes", "Note.md") == null)
            queue.acknowledge(destination, OPERATION, hash, "verified")
        }
        "published-crash" -> { enqueue(); error("publication crash did not happen") }
        "publication-recover" -> {
            check(queue.rows(destination).single().state == "staged")
            check(queue.drain(verbs, { true }).verified == 0 && disk.puts == 0) { "AS604_BATCH_BEFORE_COMMIT" }
            queue.commitBatch(destination, OPERATION, listOf(OPERATION))
            check(queue.drain(verbs, { true }).verified == 1 && disk.puts == 1)
        }
        "upload-crash" -> { queue.drain(verbs, { true }); error("upload crash did not happen") }
        "recover" -> {
            check(queue.destination() == destination)
            check(queue.drain(verbs, { true }).verified == 1)
            check(disk.puts == 1)
            check(queue.rows(destination).single().state == "verified")
            check(queue.readBody(destination, OPERATION).body.readBytes().contentEquals(OUTBOX_BODY))
        }
        "ack-replay" -> {
            queue.acknowledge(destination, OPERATION, hash, "verified")
            check(enqueue().state == "acknowledged")
            queue.drain(verbs, { true }); check(disk.puts == 1)
        }
        "retire-after-ack", "retire-repeat-after-restart" -> {
            if (mode == "retire-repeat-after-restart") check(File(root, "outbox/retired/$OPERATION").isFile)
            check(queue.rows(destination).single().state == "acknowledged")
            repeat(2) {
                queue.retire(destination, OPERATION, hash)
                queue.acknowledge(destination, OPERATION, hash, "kept")
            }
            check((runCatching { enqueue() }.exceptionOrNull() as? Refusal)?.code == "RETIRED")
            val neverAdmitted = "f".repeat(32)
            repeat(2) {
                queue.retire(destination, neverAdmitted, hash)
                queue.acknowledge(destination, neverAdmitted, hash, "kept")
            }
            check((runCatching {
                queue.enqueue(neverAdmitted, destination, "notes", "Never-upload.md", "put", OUTBOX_BODY.size.toLong(),
                    hash, true, null, OUTBOX_BODY.inputStream()) {}
            }.exceptionOrNull() as? Refusal)?.code == "RETIRED")
            queue.resume(destination); check(queue.drain(verbs, { true }).verified == 0); check(disk.puts == 1)
        }
        else -> error("unknown mode")
    }
    println(JSONObject().put("mode", mode).put("ok", true).put("puts", disk.puts))
}
