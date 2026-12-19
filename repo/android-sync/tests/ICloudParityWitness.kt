package app.rapier.sync

import java.io.File
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import org.json.JSONArray
import org.json.JSONObject

fun main(args: Array<String>) {
    val (port, token, folder, stepsPath, outPath) = args
    val bridge = object : Exchange {
        override fun abort() {}
        override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
            val target = URI(request.url)
            val conn = URL("http://127.0.0.1:$port" + target.rawPath + (target.rawQuery?.let { "?$it" } ?: "")).openConnection() as HttpURLConnection
            conn.requestMethod = request.method
            conn.setRequestProperty("X-Parity-Origin", target.scheme + "://" + target.host)
            request.headers.forEach { (k, v) -> conn.setRequestProperty("X-Parity-Header-" + k, v) }
            val body = request.bodyBytes ?: request.body?.readBytes()
            if (body != null) { conn.doOutput = true; conn.outputStream.use { it.write(body) } }
            val status = conn.responseCode
            val bytes = (if (status >= 400) conn.errorStream else conn.inputStream)?.use { it.readBytes() } ?: ByteArray(0)
            check(bytes.size <= maxBytes) { "reply over its bound" }
            sink.write(bytes)
            val headers = conn.headerFields.filterKeys { it != null }.mapValues { it.value.joinToString(",") }
            return Exchange.Response(status, headers, bytes.size.toLong())
        }
    }
    var current = token
    val store = ICloudPlainStore(
        containerId = "iCloud.website.rapier",
        apiToken = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        environment = "production",
        zoneName = NativeICloud.DEFAULT_ZONE,
        folder = folder,
        readToken = { current },
        rotateToken = { current = it },
        exchange = bridge,
        clock = { 1L },
        readOnly = false,
    )
    val answers = JSONArray()
    val steps = JSONArray(File(stepsPath).readText())
    for (i in 0 until steps.length()) {
        val step = steps.getJSONObject(i)
        val area = step.optString("area", "notes")
        val name = step.optString("name")
        val answer = JSONObject().put("op", step.getString("op"))
        val ifRev = if (step.has("ifRevOf")) answers.getJSONObject(step.getInt("ifRevOf")).optString("rev") else step.optString("ifRev")
        try {
            when (step.getString("op")) {
                "connect" -> store.connect()
                "put" -> {
                    val condition = if (ifRev.isNotEmpty()) PlainCondition.IfRev(ifRev) else PlainCondition.IfAbsent
                    answer.put("rev", store.put(area, name, File(step.getString("file")).readBytes(), condition))
                }
                "get" -> {
                    val got = store.get(area, name)
                    if (got == null) answer.put("missing", true)
                    else { File(step.getString("file")).writeBytes(got.bytes); answer.put("rev", got.rev) }
                }
                "remove" -> answer.put("removed", store.remove(area, name, ifRev))
                "list" -> { store.beginPoll(); answer.put("names", JSONArray(store.list(area).map { it.name })) }
            }
        } catch (error: Refusal) {
            answer.put("refused", error.code)
        } catch (_: PlainConflict) {
            answer.put("refused", "CONFLICT")
        }
        answers.put(answer)
    }
    File(outPath).writeText(answers.toString())
}
