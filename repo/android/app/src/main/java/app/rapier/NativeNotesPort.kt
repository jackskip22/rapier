package app.rapier

import android.system.ErrnoException
import android.system.OsConstants
import org.json.JSONArray
import org.json.JSONObject
import java.nio.file.AtomicMoveNotSupportedException

private fun JSONObject.exact(name: String): Long {
    val value = get(name)
    require(value is Number && value.toDouble().isFinite() && value.toDouble() == value.toLong().toDouble()) { "Invalid $name" }
    return value.toLong()
}

internal fun NativeNotesBytes.request(operation: String, args: JSONObject): JSONObject {
    fun ordinary() = this as? NativeNotesStore ?: error("Locked notes do not use ordinary storage")
    fun integer(name: String): Long = args.exact(name)
    fun optionalDigest(name: String): String? {
        require(args.has(name)) { "Missing $name" }
        return if (args.isNull(name)) null else args.getString(name)
    }
    fun result(stat: NativeNotesStore.Stat?): JSONObject = if (stat == null) JSONObject().put("missing", true)
        else JSONObject().put("size", stat.size).put("modified", stat.modified)
    return when (operation) {
        "prepare" -> try { JSONObject().put("writable", prepare()) }
            catch (_: AtomicMoveNotSupportedException) { JSONObject().put("writable", false).put("reason", "This device cannot atomically replace a note; Notes is read-only.") }
            catch (error: Exception) {
                if (generateSequence<Throwable>(error) { it.cause }.any { it is ErrnoException && it.errno == OsConstants.ENOSPC })
                    JSONObject().put("writable", false).put("storageFull", true).put("reason", error.message ?: "Not enough storage to prepare Notes")
                else throw error
            }
        "list" -> JSONObject().put("names", JSONArray(list(args.optString("prefix"))))
        "stat" -> result(stat(args.getString("name")))
        "stat.all" -> statAll(args.optString("prefix")).let { rows -> JSONObject().put("names", JSONArray(rows.map { it.first }))
            .put("sizes", JSONArray(rows.map { it.second.size })).put("modified", JSONArray(rows.map { it.second.modified })) }
        "read.begin" -> result(beginRead(args.getString("id"), args.getString("name")))
        "read.close" -> { closeRead(args.getString("id")); JSONObject() }
        "write.begin" -> { beginWrite(args.getString("id"), args.getString("name"), integer("size"), args.getString("digest")); JSONObject() }
        "write.commit" -> commitWrite(args.getString("id")).let { done ->
            JSONObject().put("written", done.written).also { out ->
                if (done.kept.isNotEmpty()) out.put("kept", JSONArray(done.kept))
                if (done.recreated) out.put("recreated", true)
            }
        }
        "delete.write.begin" -> { ordinary().beginDeletionWrite(args.getString("id"), args.getString("name"), integer("size"), args.getString("digest"), optionalDigest("expectedDigest")); JSONObject() }
        "delete.frame" -> {
            val slot = integer("slot"); require(slot in 0..1) { "Invalid deletion frame slot" }
            val bytes = NativeTransport.textBytes(args.getString("frame"), 4096) ?: error("Invalid deletion frame bytes")
            JSONObject().put("written", ordinary().writeDeletionFrame(slot.toInt(), optionalDigest("expectedDigest"), bytes, optionalDigest("reserveDigest")))
        }
        "delete.observe" -> ordinary().observeDeletion(args.getString("name")).let { identity ->
            if (identity == null) JSONObject().put("missing", true)
            else JSONObject().put("digest", identity.digest).put("epoch", identity.epoch).put("generation", identity.generation)
        }
        "delete.detach" -> JSONObject().put("state", ordinary().detachDeletion(args.getString("name"), args.getString("held"), args.getString("digest"), args.getString("epoch"), integer("generation")))
        "delete.remove" -> JSONObject().put("removed", ordinary().removeDeletion(args.getString("name"), args.getString("digest")))
        "write.abort" -> { abortWrite(args.getString("id")); JSONObject() }
        "recording.begin" -> JSONObject().put("size", beginRecording(args.getString("name")))
        "remove" -> { remove(args.getString("name")); JSONObject() }
        else -> error("Unsupported native Notes operation")
    }
}

internal fun NativeNotesSession.request(operation: String, args: JSONObject, reply: (Result<JSONObject>) -> Unit) {
    try {
        when (operation) {
            "lock.acquire" -> {
                val available = args.get("ifAvailable")
                require(available is Boolean) { "Invalid Notes availability request" }
                acquireLease(args.getString("id"), args.getString("name"), available) { result -> reply(result.map { JSONObject().put("acquired", it) }) }
            }
            "lock.cancel" -> { cancelLease(args.getString("id")); reply(Result.success(JSONObject())) }
            "lock.release" -> releaseLease(args.getString("id")) { result -> reply(result.map { JSONObject() }) }
            else -> execute({ request(operation, args) }, reply)
        }
    } catch (error: Exception) { reply(Result.failure(error)) }
}

internal class NativeFrame(val op: String, val requestId: String, val generation: String?, val meta: JSONObject,
    val bytes: ByteArray, val from: Int, val to: Int)

internal fun openNativeFrame(binary: ByteArray?, text: String?, limit: Int = NativeNotesStore.CHUNK): NativeFrame? {
    val opened = binary?.let { NativeTransport.open(it) ?: return null }
    return try {
        val head = JSONObject(opened?.header ?: text ?: return null)
        if (head.optInt("v") != NativeTransport.VERSION) return null
        val bytes = when {
            opened != null -> opened.bytes
            head.has("bytes") -> NativeTransport.textBytes(head.getString("bytes"), limit) ?: return null
            else -> ByteArray(0)
        }
        NativeFrame(head.getString("op"), head.getString("requestId"), if (head.isNull("generation")) null else head.getString("generation"),
            head.optJSONObject("meta") ?: JSONObject(), bytes, opened?.payloadOffset ?: 0, bytes.size)
    } catch (_: org.json.JSONException) { null }
}

internal fun NativeNotesSession.answer(frame: NativeFrame, binary: Boolean, reply: (Any) -> Unit) {
    fun header(meta: JSONObject) = JSONObject().put("v", NativeTransport.VERSION).put("op", frame.op)
        .put("requestId", frame.requestId).put("generation", generation).put("meta", meta).toString()
    fun ok(result: JSONObject) = JSONObject().put("ok", true).put("result", result)
    fun fail(error: Throwable, refused: String? = null) = reply(header(JSONObject().put("ok", false)
        .put("error", (error.message?.takeIf { it.isNotBlank() } ?: "native operation failed").take(240)).apply { if (refused != null) put("refused", refused) }))
    if (frame.generation != generation) return fail(IllegalStateException("The native frame was refused: generation"), "generation")
    try {
        val meta = frame.meta
        when (frame.op) {
            "notes.store.read.chunk" -> {
                val id = meta.getString("id"); val offset = meta.exact("offset"); val size = meta.exact("size")
                require(size in 1..NativeNotesStore.CHUNK.toLong()) { "Invalid read range" }
                val head = header(ok(JSONObject().put("offset", offset)))
                execute({
                    if (binary) NativeTransport.frame(head, size.toInt()) { out, at -> readChunkInto(id, offset, size.toInt(), out, at) }
                    else JSONObject(head).put("bytes", NativeTransport.textForm(readChunk(id, offset, size.toInt()))).toString()
                }) { result -> result.fold({ reply(it) }, { fail(it) }) }
            }
            "notes.store.write.chunk" -> {
                val id = meta.getString("id"); val offset = meta.exact("offset")
                execute({ writeChunk(id, offset, frame.bytes, frame.from, frame.to) }) { result ->
                    result.fold({ reply(header(ok(JSONObject().put("offset", it)))) }, { fail(it) }) }
            }
            "notes.store.recording.append" -> {
                val name = meta.getString("name"); val offset = meta.exact("offset")
                execute({ appendRecording(name, offset, frame.bytes, frame.from, frame.to) }) { result ->
                    result.fold({ reply(header(ok(JSONObject().put("offset", it)))) }, { fail(it) }) }
            }
            else -> error("Only byte operations cross as frames")
        }
    } catch (error: Exception) { fail(error) }
}
