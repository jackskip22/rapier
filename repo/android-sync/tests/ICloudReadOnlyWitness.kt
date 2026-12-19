package app.rapier.sync

import java.io.OutputStream
import java.net.URI
import org.json.JSONObject

fun main() {
    var count = 0
    fun cell(name: String, action: () -> Unit) { action(); count++; System.err.println("PASS icloud-read-only $name") }
    fun refusal(action: () -> Unit): Refusal? = try { action(); null } catch (error: Refusal) { error }
    class CloudKit(val zoneMissing: Boolean) : Exchange {
        val paths = mutableListOf<String>()
        override fun abort() {}
        override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
            val path = URI(request.url).path
            paths += path
            val body = if (path.endsWith("/changes/zone") && zoneMissing) JSONObject().put("zones", org.json.JSONArray().put(JSONObject().put("serverErrorCode", "ZONE_NOT_FOUND")))
            else if (path.endsWith("/changes/zone")) JSONObject().put("zones", org.json.JSONArray().put(JSONObject().put("zoneID", JSONObject().put("zoneName", NativeICloud.DEFAULT_ZONE)).put("records", org.json.JSONArray()).put("syncToken", "t1").put("moreComing", false)))
            else JSONObject()
            val bytes = body.toString().toByteArray(Charsets.UTF_8)
            sink.write(bytes)
            return Exchange.Response(200, mapOf("content-type" to "application/json"), bytes.size.toLong())
        }
    }
    fun store(kit: CloudKit) = ICloudPlainStore(
        containerId = "iCloud.website.rapier",
        apiToken = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        environment = "production",
        zoneName = NativeICloud.DEFAULT_ZONE,
        folder = "Rapier Notes",
        readToken = { "web-token-fixture" },
        exchange = kit,
    )
    val writes = Regex("/(records/modify|zones/modify|assets/upload)$")
    cell("every write refuses before any request") {
        val kit = CloudKit(zoneMissing = false)
        val s = store(kit)
        check(refusal { s.put("notes", "Note.md", "# Note\n".toByteArray(), PlainCondition.IfAbsent) }?.code == "READ_ONLY")
        check(refusal { s.put("notes", SyncProtocol.PLAIN_MARKER, "{}".toByteArray(), PlainCondition.IfAbsent) }?.code == "READ_ONLY")
        check(refusal { s.remove("notes", "Note.md", "etag_1") }?.code == "READ_ONLY")
        check(kit.paths.isEmpty()) { "a refused write sent " + kit.paths }
    }
    cell("connecting creates no zone") {
        val kit = CloudKit(zoneMissing = false)
        store(kit).connect()
        check(kit.paths.none { writes.containsMatchIn(it) }) { "connect wrote " + kit.paths }
    }
    cell("reading an empty zone lists nothing and writes nothing") {
        val kit = CloudKit(zoneMissing = false)
        val s = store(kit)
        s.beginPoll()
        check(s.list("notes").isEmpty())
        check(kit.paths.none { writes.containsMatchIn(it) }) { "reading wrote " + kit.paths }
    }
    cell("a zone the iPhone never filled says how to fill it") {
        val kit = CloudKit(zoneMissing = true)
        val s = store(kit)
        s.beginPoll()
        val refused = refusal { s.list("notes") }
        check(refused?.code == "ICLOUD_EMPTY" && refused.message == ICloudPlainStore.EMPTY_LINE) { "got " + refused?.code + " " + refused?.message }
        check(kit.paths.none { writes.containsMatchIn(it) }) { "reading wrote " + kit.paths }
    }
    println(JSONObject().put("icloudReadOnly", count).toString())
}
