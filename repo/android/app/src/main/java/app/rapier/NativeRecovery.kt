package app.rapier

import org.json.JSONObject
import java.io.File

internal class NativeRecovery(private val root: File, private val availableBytes: () -> Long = { root.usableSpace }) : AutoCloseable {
    private val bytes = NativeNotesStore(root)
    private val writing = mutableSetOf<String>()
    private val reading = mutableSetOf<String>()
    private var renderer: String? = null
    fun rendererChanged(generation: String?) {
        if (generation == renderer) return
        var failure: Throwable? = null
        for (id in writing.toList()) runCatching { bytes.abortWrite(id) }.onFailure { if (failure == null) failure = it }
        for (id in reading.toList()) runCatching { bytes.closeRead(id) }.onFailure { if (failure == null) failure = it }
        writing.clear(); reading.clear(); renderer = generation
        failure?.let { throw it }
    }
    private fun name(value: String) = value.also {
        require(it.matches(Regex("(?:document|drawing)-[a-z0-9-]{1,80}\\.(?:body|header|json)"))) { "Invalid recovery filename" }
    }
    fun request(operation: String, args: JSONObject): JSONObject {
        require(operation in setOf("prepare", "list", "stat", "read.begin", "read.close", "write.begin", "write.commit", "write.abort", "remove")) { "Unknown recovery operation" }
        if (args.has("name")) name(args.getString("name"))
        if (operation == "list") require(args.optString("prefix").isEmpty()) { "Recovery has no subfolders" }
        val id = args.optString("id")
        if (operation == "write.begin") {
            val size = args.getLong("size")
            require(args.getDouble("size") == size.toDouble() && size in 0..MAX_BODY) { "Recovery is too large" }
            require(!args.getString("name").let { it.endsWith(".header") || it.endsWith(".json") } || size <= 65536) { "Recovery header is too large" }
            if (availableBytes() < size + 65536) throw java.io.IOException("Not enough storage to keep this copy. Your previous recovery is kept.")
            check(writing.size < 4) { "Another recovery write is still finishing" }
            val existing = bytes.statAll("")
            check(existing.sumOf { it.second.size } + size <= MAX_TOTAL) { "Recovery storage is full. Your previous copies are kept." }
            check(existing.size < 256 || existing.any { it.first == args.getString("name") }) { "Recovery storage is full. Your previous copies are kept." }
        }
        if (operation == "read.begin") check(reading.size < 16) { "Too many recovery reads" }
        val result = if (operation == "write.begin" && args.has("expectedDigest")) {
            require(args.getString("name") == "document-current.json") { "Only the recovery pointer is compared" }
            bytes.beginComparedWrite(id, args.getString("name"), args.getLong("size"), args.getString("digest"),
                if (args.isNull("expectedDigest")) null else args.getString("expectedDigest"))
            JSONObject()
        } else bytes.request(operation, args)
        when (operation) {
            "write.begin" -> writing.add(id)
            "write.commit", "write.abort" -> writing.remove(id)
            "read.begin" -> if (!result.optBoolean("missing") && result.optLong("size") > 0) reading.add(id)
            "read.close" -> reading.remove(id)
        }
        return result
    }
    fun answer(frame: NativeFrame, binary: Boolean, generation: String): Any {
        fun header(meta: JSONObject) = JSONObject().put("v", NativeTransport.VERSION).put("op", frame.op)
            .put("requestId", frame.requestId).put("generation", generation).put("meta", meta)
        try {
            require(frame.generation == generation && generation == renderer) { "The recovery frame's renderer closed" }
            val id = frame.meta.getString("id")
            val offset = frame.meta.getLong("offset")
            require(frame.meta.getDouble("offset") == offset.toDouble()) { "Invalid recovery offset" }
            if (frame.op == "recovery.store.write.chunk") {
                check(id in writing) { "Unknown recovery write" }
                require(frame.to - frame.from in 1..CHUNK) { "Invalid recovery chunk" }
                val end = bytes.writeChunk(id, offset, frame.bytes, frame.from, frame.to)
                return header(JSONObject().put("ok", true).put("result", JSONObject().put("offset", end))).toString()
            }
            require(frame.op == "recovery.store.read.chunk" && id in reading) { "Unknown recovery read" }
            val size = frame.meta.getInt("size")
            require(frame.meta.getDouble("size") == size.toDouble() && size in 1..CHUNK) { "Invalid recovery range" }
            val result = bytes.readChunk(id, offset, size)
            val head = header(JSONObject().put("ok", true).put("result", JSONObject().put("offset", offset)))
            return if (binary) NativeTransport.frame(head.toString(), result) else head.put("bytes", NativeTransport.textForm(result)).toString()
        } catch (error: Exception) {
            return header(JSONObject().put("ok", false).put("error", error.message ?: "Recovery bytes could not be kept")).toString()
        }
    }
    override fun close() { bytes.close(); writing.clear(); reading.clear() }
    companion object { const val CHUNK = 32 * 1024; const val MAX_BODY = 128L * 1024 * 1024; const val MAX_TOTAL = 512L * 1024 * 1024 }
}
