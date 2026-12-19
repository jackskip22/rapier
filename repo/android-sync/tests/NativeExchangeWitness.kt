package app.rapier.sync

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.net.URL
import java.net.URLConnection
import java.net.URLStreamHandler
import java.security.cert.Certificate
import javax.net.ssl.HttpsURLConnection
import org.json.JSONObject

private class Reply(val status: Int = 200, val bytes: ByteArray = ByteArray(0), val headers: Map<String, String> = emptyMap())
private class Door : URLStreamHandler() {
    val replies = ArrayDeque<Reply>()
    val calls = mutableListOf<Connection>()
    override fun openConnection(url: URL): URLConnection = Connection(url, replies.removeFirst()).also { calls.add(it) }
}
private class Connection(url: URL, private val reply: Reply) : HttpsURLConnection(url) {
    val sent = ByteArrayOutputStream(); val headers = mutableMapOf<String, String>()
    var length = -1L; var closedOutput = false; var closedInput = false; var stopped = false
    override fun connect() {}
    override fun disconnect() { stopped = true }
    override fun usingProxy() = false
    override fun getCipherSuite() = "synthetic connection; no TLS"
    override fun getLocalCertificates(): Array<Certificate>? = null
    override fun getServerCertificates(): Array<Certificate> = emptyArray()
    override fun setRequestProperty(key: String, value: String) { headers[key.lowercase()] = value }
    override fun setFixedLengthStreamingMode(value: Int) { length = value.toLong() }
    override fun setFixedLengthStreamingMode(value: Long) { length = value }
    override fun getOutputStream(): OutputStream = object : OutputStream() {
        override fun write(b: Int) { sent.write(b) }
        override fun write(b: ByteArray, off: Int, len: Int) { sent.write(b, off, len) }
        override fun close() { closedOutput = true }
    }
    override fun getResponseCode(): Int {
        if (requestMethod in setOf("POST", "PUT", "PATCH", "DELETE")) headers.putIfAbsent("content-type", "application/x-www-form-urlencoded")
        return reply.status
    }
    override fun getHeaderFields(): Map<String, List<String>> = mapOf("Content-Length" to listOf(reply.bytes.size.toString())) + reply.headers.mapValues { listOf(it.value) }
    private fun stream(): InputStream = object : ByteArrayInputStream(reply.bytes) {
        override fun close() { closedInput = true; super.close() }
    }
    override fun getInputStream() = stream()
    override fun getErrorStream() = stream()
}
fun main(args: Array<String>) {
    val root = File(args.single()).apply { mkdirs() }
    val door = Door(); URL.setURLStreamHandlerFactory { scheme -> if (scheme == "https") door else null }
    var checks = 0
    fun yes(value: Boolean, message: String = "assertion failed") { check(value) { message }; checks++ }
    fun refusal(code: String, action: () -> Unit) {
        val got = try { action(); null } catch (e: Refusal) { e.code }; yes(got == code)
    }
    val url = "https://api.dropboxapi.com/2/files/get_metadata"
    val exchange = UrlExchange()
    val bytes = "{\"path\":\"/synthetic\"}".toByteArray()
    door.replies.add(Reply(bytes = "{}".toByteArray()))
    val sink = ByteArrayOutputStream()
    val reply = exchange.send(Exchange.Request("POST", url, listOf("Authorization" to "Bearer synthetic"), null, bytes), sink, 100)
    val first = door.calls.last()
    yes(first.sent.toByteArray().contentEquals(bytes)); yes(first.length == bytes.size.toLong())
    yes(first.headers["accept-encoding"] == "identity"); yes(!first.instanceFollowRedirects)
    yes(first.closedOutput && first.closedInput && first.stopped); yes(reply.count == 2L && sink.toString() == "{}")
    val file = File(root, "body").apply { writeBytes(byteArrayOf(1, 2, 3, 4)) }
    door.replies.add(Reply())
    exchange.send(Exchange.Request("PUT", "https://fixture.invalid/bucket/object", emptyList(), file), ByteArrayOutputStream(), 100)
    val second = door.calls.last()
    yes(second.sent.toByteArray().contentEquals(file.readBytes())); yes(second.length == file.length())
    yes(second.closedOutput && second.stopped)
    val before = door.calls.size
    val both = try { Exchange.Request("POST", url, emptyList(), file, bytes); false } catch (_: IllegalArgumentException) { true }
    yes(both && door.calls.size == before)
    refusal("AUTHORITY") { exchange.send(Exchange.Request("POST", "http://fixture.invalid", emptyList(), null), ByteArrayOutputStream(), 100) }
    yes(door.calls.size == before)
    door.replies.add(Reply(409, ByteArray(65536)))
    yes(exchange.send(Exchange.Request("POST", url, emptyList(), null), ByteArrayOutputStream(), 150000000).count == 65536L)
    door.replies.add(Reply(409, ByteArray(65537)))
    val errorSink = ByteArrayOutputStream()
    refusal("TOO_LARGE") { exchange.send(Exchange.Request("POST", url, emptyList(), null), errorSink, 150000000) }
    yes(errorSink.size() <= 65536 && door.calls.last().stopped)
    door.replies.add(Reply(200, ByteArray(11)))
    refusal("TOO_LARGE") { exchange.send(Exchange.Request("POST", url, emptyList(), null), ByteArrayOutputStream(), 10) }
    yes(door.calls.last().stopped && door.calls.last().closedInput)
    door.replies.add(Reply(302))
    yes(exchange.send(Exchange.Request("POST", url, emptyList(), null), ByteArrayOutputStream(), 100).status == 302)
    yes(!door.calls.last().instanceFollowRedirects && door.calls.last().stopped)
    val plain = byteArrayOf(7, 9, 13)
    val metadata = JSONObject().put("id", "id:note").put("name", "Note.md").put("path_lower", "/notes/note.md").put("rev", "abcdef123456").put("size", plain.size)
    door.replies.add(Reply(bytes = plain, headers = mapOf("Dropbox-API-Result" to metadata.toString())))
    val got = DropboxPlainStore("Notes", { "synthetic" }, exchange).get("notes", "Note.md")!!
    val download = door.calls.last()
    yes(download.headers["content-type"] == "application/octet-stream", "download must override Android's form content type")
    yes(download.sent.size() == 0)
    yes(got.bytes.contentEquals(plain))
    door.replies.add(Reply(bytes = "null".toByteArray()))
    DropboxOAuthHttp(exchange).revoke("synthetic")
    val revoke = door.calls.last()
    yes(revoke.headers["content-type"] == "application/json", "revocation must override Android's form content type")
    yes(revoke.sent.toString() == "null" && revoke.length == 4L)
    yes(revoke.headers["authorization"] == "Bearer synthetic")
    println(JSONObject().put("checks", checks).put("kind", "literal UrlExchange with JVM HTTPS connection doubles; no real TLS or network"))
}
