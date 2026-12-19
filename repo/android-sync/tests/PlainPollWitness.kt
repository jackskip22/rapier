package app.rapier.sync

import java.io.OutputStream
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject

fun main() {
    val input = System.`in`.bufferedReader()
    fun emit(value: JSONObject) { println(value); System.out.flush() }
    fun bytes(text: String) = Base64.getDecoder().decode(text)
    val exchange = object : Exchange {
        override fun abort() {}
        override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
            request.admission?.invoke()
            emit(JSONObject().put("http", request.url).put("method", request.method).put("headers", JSONArray(request.headers.map { JSONArray(listOf(it.first, it.second)) }))
                .put("body", Base64.getEncoder().encodeToString(request.bodyBytes ?: request.body?.readBytes() ?: ByteArray(0))))
            val answer = JSONObject(input.readLine())
            if (answer.optBoolean("network")) throw java.io.IOException("The fixture exchange did not answer.")
            val body = bytes(answer.getString("body"))
            check(body.size <= maxBytes); sink.write(body); request.admission?.invoke()
            val headers = answer.getJSONObject("headers")
            return Exchange.Response(answer.getInt("status"), headers.keySet().associateWith { headers.getString(it) }, body.size.toLong())
        }
    }
    val setup = JSONObject(input.readLine()); val kind = setup.getString("service")
    val store: PlainStore = when (kind) {
        "dropbox" -> DropboxPlainStore(setup.getString("folder"), { setup.getString("token") }, exchange)
        "onedrive" -> OneDrivePlainStore(setup.getString("folder"), { setup.getString("token") }, exchange, setup.optString("approvedFolderId").takeIf { it.isNotEmpty() })
        "drive" -> DrivePlainStore(setup.getString("folder"), { setup.getString("token") }, exchange, setup.optString("approvedFolderId").takeIf { it.isNotEmpty() })
        "webdav" -> WebDavPlainStore(setup.getString("endpoint"), setup.getString("folder"), { WebDavCredential.of(setup.getString("username"), setup.getString("password")) }, exchange)
        "s3" -> S3PlainStore(setup.getString("endpoint"), setup.getString("bucket"), setup.getString("region"), setup.getString("folder"), { S3Key(setup.getString("accessKeyId"), setup.getString("secretAccessKey")) }, exchange)
        else -> error("Unknown fixture")
    }
    while (true) {
        val line = input.readLine() ?: break
        try {
            val args = JSONObject(line); val area = args.optString("area", "notes")
            val value: Any = when (args.getString("op")) {
                "begin" -> { store.resume(); store.beginPoll(); true }
                "pause" -> { store.pause(); true }
                "connect" -> { store.connect(); true }
                "list" -> JSONArray(store.list(area).filter { it.name != SyncProtocol.PLAIN_MARKER }.map { JSONObject().put("name", it.name).put("rev", it.rev).put("size", it.size) })
                "markers" -> JSONArray(store.markers().map { JSONObject().put("rev", it.rev).put("body", Base64.getEncoder().encodeToString(it.bytes)) })
                "write-markers" -> store.writeMarkerRows()?.let { rows -> JSONArray(rows.map { JSONObject().put("name", it.name).put("rev", it.rev).put("size", it.size) }) } ?: JSONObject.NULL
                "put" -> store.put(area, args.getString("name"), bytes(args.getString("body")), if (args.optBoolean("ifAbsent")) PlainCondition.IfAbsent else PlainCondition.IfRev(args.getString("ifRev")))
                else -> error("Unknown operation")
            }
            emit(JSONObject().put("value", value))
        } catch (e: Refusal) { emit(JSONObject().put("error", e.code).put("message", e.message)) }
    }
    store.close()
}
