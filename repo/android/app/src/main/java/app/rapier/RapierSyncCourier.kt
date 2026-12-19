package app.rapier

import app.rapier.sync.SyncProtocol
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

internal class RapierSyncCourier(private val root: File, private val offer: () -> RapierSyncLink.Offer,
    private val pauseExisting: ((String, Long) -> Unit)? = null, private val detachExisting: ((String, Long) -> Unit)? = null,
    private val session: () -> RapierSyncSession) {
    private class PlainTarget(val area: String, val name: String, val ifAbsent: Boolean, val ifRev: String?, val op: String, val operationId: String? = null,
        val batchId: String? = null, val batchIndex: Int = 0, val batchSize: Int = 0, val dependencies: String? = null)
    private class Out(val destination: String, val size: Long, val sha256: String, val file: File, val plain: PlainTarget, val epoch: Long) {
        val output = FileOutputStream(file); val digest: MessageDigest = MessageDigest.getInstance("SHA-256"); var received = 0L
    }
    private class In(val file: File, val size: Long, val epoch: Long, val recovery: Boolean = false)
    private val controlId = ByteArray(16).also { java.security.SecureRandom().nextBytes(it) }.toHex()
    private val lifecycle = Any()
    private var epoch = 0L
    private var paused = false
    private fun admitted(ticket: Long, allowPaused: Boolean = false) = synchronized(lifecycle) {
        if (ticket != epoch || paused && !allowPaused) throw RapierSyncSession.Refused("PAUSED")
    }
    private fun peer(ticket: Long, allowPaused: Boolean = false): RapierSyncSession = session().also { admitted(ticket, allowPaused) }
    private val outgoing = ConcurrentHashMap<String, Out>()
    private val incoming = ConcurrentHashMap<String, In>()
    private val providerBusy = java.util.concurrent.atomic.AtomicInteger(0)
    private fun reserveProvider(ticket: Long, allowPaused: Boolean = false) = synchronized(lifecycle) {
        admitted(ticket, allowPaused)
        require(outgoing.size + incoming.size + providerBusy.get() < 16) { "Too many sync transfers are open" }
        providerBusy.incrementAndGet()
    }
    private val staging = File(root, "sync-staging")
    val recovered: Int

    init {
        val left = staging.listFiles().orEmpty()
        left.forEach { it.delete() }
        recovered = left.size
        if (!staging.isDirectory && !staging.mkdirs()) throw IllegalStateException("Sync staging is unavailable")
    }

    private fun transferId(): String = ByteArray(16).also { java.security.SecureRandom().nextBytes(it) }.toHex()
    private fun plainDestination(args: JSONObject): String = args.getString("destination").also { require(Regex("[a-f0-9]{32}").matches(it)) { "A plain destination is 32 hexadecimal characters" } }
    private fun area(args: JSONObject): String = args.getString("area").also { require(it in SyncProtocol.AREAS) { "Plain files keep notes and their attachments only" } }
    private fun fileRow(row: RapierSyncSession.PlainRow) = JSONObject().put("name", row.name).put("rev", row.rev).put("size", row.size).put("id", row.id)
    private fun exact(value: Any?, name: String): Long {
        require(value is Number && value.toDouble().isFinite() && value.toDouble() == value.toLong().toDouble()) { "Invalid $name" }
        return value.toLong()
    }

    fun transfersOpen(): Boolean = outgoing.isNotEmpty() || incoming.isNotEmpty() || providerBusy.get() > 0

    fun request(operation: String, args: JSONObject): JSONObject {
        val ticket = synchronized(lifecycle) { epoch }
        return when (operation) {
        "pause", "detach" -> {
            val stopped = synchronized(lifecycle) { paused = true; ++epoch }
            if (operation == "detach") {
                if (detachExisting != null) detachExisting.invoke(controlId, stopped) else session().closeRenderer(controlId, stopped)
            } else if (pauseExisting != null) pauseExisting.invoke(controlId, stopped) else session().pause(controlId, stopped)
            for ((id, out) in outgoing) if (out.epoch < stopped) synchronized(out) {
                if (outgoing.remove(id, out)) { try { out.output.close() } catch (_: Exception) {}; out.file.delete() }
            }
            for ((id, held) in incoming) if (held.epoch < stopped) synchronized(held) {
                if (incoming.remove(id, held)) held.file.delete()
            }
            JSONObject()
        }
        "resume" -> {
            val destination = plainDestination(args)
            synchronized(lifecycle) { admitted(ticket, true); paused = false }
            val result = peer(ticket).resume(destination, controlId, ticket)
            admitted(ticket)
            JSONObject().put("verifiedObjects", result.first).put("keptObjects", result.second)
        }
        "status" -> {
            val known = offer()
            JSONObject().put("state", known.state).put("listing", known.listing).put("ready", known.state == "ready")
        }
        "plain.get.end", "cancel" -> {
            val id = args.getString("transfer")
            incoming[id]?.let { held -> synchronized(held) { if (incoming.remove(id, held)) held.file.delete() } }
            outgoing[id]?.let { out -> synchronized(out) {
                if (outgoing.remove(id, out)) { try { out.output.close() } catch (_: Exception) {}; out.file.delete() }
            } }
            JSONObject()
        }
        "plain.status" -> {
            val connected = peer(ticket, true)
            val places = try { connected.plainDestinations() } catch (e: RapierSyncSession.Refused) {
                when { e.code == "CAPABILITY" -> null; e.code == "PRO_REQUIRED" && connected.outboxOffered -> emptyList(); else -> throw e }
            }
            JSONObject().put("offered", places != null).put("outbox", places != null && connected.outboxOffered)
                .put("destinations", JSONArray().apply { places?.forEach { (id, service, marker) -> put(JSONObject().put("id", id).put("service", service).put("marker", marker)) } })
        }
        "plain.list" -> JSONObject().put("files", JSONArray().apply {
            peer(ticket).plainList(plainDestination(args), area(args)).forEach { put(fileRow(it)) }
        })
        "plain.locate" -> peer(ticket).plainLocate(plainDestination(args), area(args), args.getString("id"),
            if (args.has("operationId")) args.getString("operationId") else null)?.let(::fileRow) ?: JSONObject().put("missing", true)
        "plain.move" -> fileRow(peer(ticket).plainMove(plainDestination(args), area(args), args.getString("from"), args.getString("to"),
            args.getString("id"), args.getString("ifRev"), args.getString("operationId")))
        "plain.get.begin" -> {
            val area = area(args); val name = args.getString("name"); val target = plainDestination(args)
            require(outgoing.size + incoming.size + providerBusy.get() < 16) { "Too many sync transfers are open" }
            val id = transferId(); val file = File(staging, "$id.in")
            reserveProvider(ticket)
            try {
                val read = try { FileOutputStream(file).use { output -> peer(ticket).plainGet(target, area, name, output).also { output.fd.sync() } } }
                    catch (e: Exception) { file.delete(); throw e }
                if (read == null) { file.delete(); JSONObject().put("missing", true) }
                else {
                    try { synchronized(lifecycle) { admitted(ticket); incoming[id] = In(file, file.length(), ticket) } }
                    catch (error: Exception) { file.delete(); throw error }
                    JSONObject().put("transfer", id).put("size", read.size).put("rev", read.rev).put("sha256", read.sha256).put("name", read.name).put("id", read.id)
                }
            } finally { providerBusy.decrementAndGet() }
        }
        "plain.put.begin", "plain.enqueue.begin" -> {
            val area = area(args); val name = args.getString("name"); val size = exact(args.get("size"), "size"); val sha256 = args.getString("sha256")
            val ifAbsent = if (args.has("ifAbsent")) args.get("ifAbsent") as? Boolean ?: throw RapierSyncSession.Refused("PROTOCOL") else false
            val ifRev = if (args.has("ifRev")) args.get("ifRev") as? String ?: throw RapierSyncSession.Refused("PROTOCOL") else null
            require(size in 0..RapierSyncSession.MAX_PLAIN_BYTES && Regex("[a-f0-9]{64}").matches(sha256)) { "The file's size or digest is not admitted" }
            require(ifAbsent == (ifRev == null)) { "A plain file is written only as new or over the revision last read" }
            require(outgoing.size + incoming.size + providerBusy.get() < 16) { "Too many sync transfers are open" }
            val target = plainDestination(args); val id = transferId()
            admitted(ticket)
            val op = if (operation == "plain.enqueue.begin") args.getString("op") else "put"
            if (op !in setOf("put", "remove") || op == "remove" && ifAbsent) throw RapierSyncSession.Refused("PROTOCOL")
            val operationId = if (operation == "plain.enqueue.begin") args.getString("operationId").also {
                require(Regex("[a-f0-9]{32}").matches(it)) { "Invalid queued write identity" }
                if (!peer(ticket).outboxOffered) throw RapierSyncSession.Refused("CAPABILITY")
            } else null
            val batchId = if (operationId == null) null else args.get("batchId") as? String ?: throw RapierSyncSession.Refused("PROTOCOL")
            val batchIndex = if (operationId == null) 0 else args.get("batchIndex") as? Int ?: throw RapierSyncSession.Refused("PROTOCOL")
            val batchSize = if (operationId == null) 0 else args.get("batchSize") as? Int ?: throw RapierSyncSession.Refused("PROTOCOL")
            val dependencies = if (operationId == null) null else (args.get("dependencies") as? JSONArray ?: throw RapierSyncSession.Refused("PROTOCOL")).toString()
            if (operationId != null) {
                if (!Regex("[a-f0-9]{32}").matches(batchId!!) || batchSize !in 1..512 || batchIndex !in 0 until batchSize) throw RapierSyncSession.Refused("PROTOCOL")
                peer(ticket).validateDependencies(dependencies!!)
            }
            synchronized(lifecycle) {
                admitted(ticket)
                require(outgoing.size + incoming.size + providerBusy.get() < 16) { "Too many sync transfers are open" }
                outgoing[id] = Out(target, size, sha256, File(staging, "$id.out"), PlainTarget(area, name, ifAbsent, ifRev, op, operationId, batchId, batchIndex, batchSize, dependencies), ticket)
            }
            JSONObject().put("transfer", id)
        }
        "plain.put.end", "plain.enqueue.end" -> {
            val id = args.getString("transfer")
            val out = outgoing[id] ?: error("Unknown sync transfer")
            synchronized(out) {
            if ((operation == "plain.enqueue.end") != (out.plain.operationId != null)) throw RapierSyncSession.Refused("PROTOCOL")
            admitted(out.epoch)
            providerBusy.incrementAndGet()
            if (!outgoing.remove(id, out)) { providerBusy.decrementAndGet(); error("Unknown sync transfer") }
            try {
                out.output.fd.sync(); out.output.close()
                if (out.received != out.size || out.digest.digest().toHex() != out.sha256) throw RapierSyncSession.Refused("DIGEST")
                val plain = out.plain
                if (plain.operationId != null) peer(ticket).plainEnqueue(out.destination, plain.area, plain.name, out.file,
                    out.size, out.sha256, plain.ifAbsent, plain.ifRev, plain.operationId, plain.op, plain.batchId!!, plain.batchIndex, plain.batchSize, plain.dependencies!!)
                else {
                    val rev = peer(ticket).plainPut(out.destination, plain.area, plain.name, out.file, out.size, out.sha256, plain.ifAbsent, plain.ifRev)
                    JSONObject().put("rev", rev).put("sha256", out.sha256).put("size", out.size)
                }
            } finally {
                providerBusy.decrementAndGet()
                try { out.output.close() } catch (_: Exception) {}
                out.file.delete()
            }
            }
        }
        "plain.remove" -> JSONObject().put("removed", peer(ticket).plainRemove(plainDestination(args), area(args), args.getString("name"), args.getString("ifRev")))
        "plain.batch.commit" -> {
            val operations = args.get("operationIds") as? JSONArray ?: throw RapierSyncSession.Refused("PROTOCOL")
            if (operations.length() !in 1..512) throw RapierSyncSession.Refused("SIZE")
            peer(ticket).plainBatchCommit(plainDestination(args), args.get("batchId") as? String ?: throw RapierSyncSession.Refused("PROTOCOL"),
                (0 until operations.length()).map { operations.get(it) as? String ?: throw RapierSyncSession.Refused("PROTOCOL") })
        }
        "plain.github.batch.commit" -> {
            if (args.keys().asSequence().toSet() != setOf("destination", "batchId", "operationIds", "place", "expectedHead"))
                throw RapierSyncSession.Refused("PROTOCOL")
            val operations = args.opt("operationIds") as? JSONArray ?: throw RapierSyncSession.Refused("PROTOCOL")
            if (operations.length() !in 1..512) throw RapierSyncSession.Refused("SIZE")
            peer(ticket).plainGitHubBatchCommit(plainDestination(args), args.opt("batchId") as? String ?: throw RapierSyncSession.Refused("PROTOCOL"),
                (0 until operations.length()).map { operations.get(it) as? String ?: throw RapierSyncSession.Refused("PROTOCOL") },
                args.opt("place") as? String ?: throw RapierSyncSession.Refused("PROTOCOL"),
                args.opt("expectedHead") as? String ?: throw RapierSyncSession.Refused("PROTOCOL")).also { admitted(ticket) }
        }
        "plain.github.census" -> {
            if (args.keys().asSequence().toSet() != setOf("destination")) throw RapierSyncSession.Refused("PROTOCOL")
            val destination = plainDestination(args)
            reserveProvider(ticket)
            try { peer(ticket).plainGitHubCensus(destination).also { admitted(ticket) } }
            finally { providerBusy.decrementAndGet() }
        }
        "plain.batch.retire" -> {
            val operations = args.get("operationIds") as? JSONArray ?: throw RapierSyncSession.Refused("PROTOCOL")
            val hashes = args.get("sha256s") as? JSONArray ?: throw RapierSyncSession.Refused("PROTOCOL")
            if (operations.length() !in 1..512 || hashes.length() != operations.length()) throw RapierSyncSession.Refused("PROTOCOL")
            peer(ticket, true).plainBatchRetire(plainDestination(args), args.get("batchId") as? String ?: throw RapierSyncSession.Refused("PROTOCOL"),
                (0 until operations.length()).map { operations.get(it) as? String ?: throw RapierSyncSession.Refused("PROTOCOL") },
                (0 until hashes.length()).map { hashes.get(it) as? String ?: throw RapierSyncSession.Refused("PROTOCOL") })
        }
        "plain.outbox.list" -> peer(ticket, true).plainOutboxPage(plainDestination(args))
        "plain.outbox.get.begin" -> {
            val target = plainDestination(args); val operationId = args.getString("operationId")
            require(outgoing.size + incoming.size + providerBusy.get() < 16) { "Too many sync transfers are open" }
            val id = transferId(); val file = File(staging, "$id.in")
            reserveProvider(ticket, allowPaused = true)
            try {
                val read = try { FileOutputStream(file).use { output -> peer(ticket, true).plainOutboxGet(target, operationId, output).also { output.fd.sync() } } }
                    catch (error: Exception) { file.delete(); throw error }
                try { synchronized(lifecycle) { admitted(ticket, true); incoming[id] = In(file, file.length(), ticket, recovery = true) } }
                catch (error: Exception) { file.delete(); throw error }
                JSONObject().put("transfer", id).put("operationId", read.operationId).put("size", read.size).put("sha256", read.sha256)
            } finally { providerBusy.decrementAndGet() }
        }
        "plain.outbox.ack" -> {
            val operationId = args.getString("operationId"); val hash = args.getString("sha256")
            peer(ticket, true).plainOutboxAcknowledge(plainDestination(args), operationId, hash, args.getString("disposition"))
            JSONObject().put("acknowledged", true).put("operationId", operationId).put("sha256", hash)
        }
        "signing.put" -> {
            if (args.keys().asSequence().toSet() != setOf("id", "provider", "origin", "statusToken", "filename", "expiresAt")) throw RapierSyncSession.Refused("PROTOCOL")
            val expires = args.opt("expiresAt") as? Number ?: throw RapierSyncSession.Refused("PROTOCOL")
            val ask = peer(ticket).signingPut(args.getString("id"), args.getString("provider"), args.getString("origin"), args.getString("statusToken"),
                args.getString("filename"), expires.toLong())
            JSONObject().put("kept", true).put("id", args.getString("id")).put("ask", ask)
        }
        "signing.remove" -> {
            if (args.keys().asSequence().toSet() != setOf("id")) throw RapierSyncSession.Refused("PROTOCOL")
            peer(ticket, true).signingRemove(args.getString("id"))
            JSONObject().put("kept", false).put("id", args.getString("id"))
        }
        "plain.outbox.retire" -> {
            val operationId = args.getString("operationId"); val hash = args.getString("sha256")
            peer(ticket, true).plainOutboxRetire(plainDestination(args), operationId, hash)
            JSONObject().put("retired", true).put("operationId", operationId).put("sha256", hash)
        }
        else -> error("Unsupported sync operation")
        }
    }

    fun answer(frame: NativeFrame, binary: Boolean, reply: (Any) -> Unit) {
        fun header(meta: JSONObject) = JSONObject().put("v", NativeTransport.VERSION).put("op", frame.op).put("requestId", frame.requestId)
            .put("generation", frame.generation ?: JSONObject.NULL).put("meta", meta).toString()
        fun ok(result: JSONObject) = JSONObject().put("ok", true).put("result", result)
        try {
            val meta = frame.meta; val id = meta.getString("transfer"); val offset = exact(meta.get("offset"), "offset")
            when (frame.op) {
                "sync.plain.put.chunk" -> {
                    val out = outgoing[id] ?: error("Unknown sync transfer")
                    val count = frame.to - frame.from
                    synchronized(out) {
                        check(outgoing[id] === out) { "Unknown sync transfer" }
                        admitted(out.epoch)
                        require(offset == out.received && count in 1..CHUNK && out.received + count <= out.size) { "The chunk is not the next part of this object" }
                        out.output.write(frame.bytes, frame.from, count); out.digest.update(frame.bytes, frame.from, count); out.received += count
                        reply(header(ok(JSONObject().put("offset", out.received))))
                    }
                }
                "sync.plain.get.chunk" -> {
                    val held = incoming[id] ?: error("Unknown sync transfer")
                    synchronized(held) {
                    check(incoming[id] === held) { "Unknown sync transfer" }
                    admitted(held.epoch, allowPaused = held.recovery)
                    val size = exact(meta.get("size"), "size")
                    require(size in 1..CHUNK && offset in 0..held.size && offset + size <= held.size) { "Invalid read range" }
                    val head = header(ok(JSONObject().put("offset", offset)))
                    val read = { out: ByteArray, at: Int -> RandomAccessFile(held.file, "r").use { it.seek(offset); it.readFully(out, at, size.toInt()) } }
                    reply(if (binary) NativeTransport.frame(head, size.toInt(), read)
                        else JSONObject(head).put("bytes", NativeTransport.textForm(ByteArray(size.toInt()).also { read(it, 0) })).toString())
                    }
                }
                else -> error("Only sync byte operations cross as frames")
            }
        } catch (error: Exception) {
            val refused = (error as? RapierSyncSession.Refused)?.code
            reply(header(JSONObject().put("ok", false).put("error", if (refused != null) "Rapier Sync refused the transfer ($refused)" else (error.message ?: "sync transfer failed").take(240))
                .apply { if (refused != null) put("refused", refused) }))
        }
    }

    fun close() {
        for (id in outgoing.keys + incoming.keys) request("cancel", JSONObject().put("transfer", id))
    }

    companion object { const val CHUNK = 128 * 1024 }
}
