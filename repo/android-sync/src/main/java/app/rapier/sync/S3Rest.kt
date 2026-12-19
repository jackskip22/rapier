package app.rapier.sync

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.OutputStream
import java.net.URI
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import javax.net.ssl.HttpsURLConnection

class S3Key(val accessKeyId: String, private val secretAccessKey: String, val sessionToken: String? = null) {
    init {
        if (!Regex("[A-Za-z0-9_-]{1,256}").matches(accessKeyId) || !Regex("[\\x21-\\x7e]{1,4096}").matches(secretAccessKey) ||
            (sessionToken != null && !Regex("[\\x21-\\x7e]{1,65536}").matches(sessionToken))) {
            throw Refusal("AUTH", "Reconnect the storage in Rapier Sync: an S3 access key pair is required.")
        }
    }
    internal fun signingKey(date: String, region: String, service: String): ByteArray {
        var key = ("AWS4$secretAccessKey").toByteArray(Charsets.UTF_8)
        for (part in listOf(date, region, service, "aws4_request")) key = S3Sign.hmac(key, part)
        return key
    }
    override fun toString() = "S3Key(${accessKeyId.take(4)}...)"


}

object S3Sign {
    const val EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    fun sha256(bytes: ByteArray): String = SyncPolicy.digest(bytes)
    fun hmac(key: ByteArray, text: String): ByteArray = Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(key, "HmacSHA256")); doFinal(text.toByteArray(Charsets.UTF_8)) }
    fun encode(value: String): String = buildString {
        for (byte in value.toByteArray(Charsets.UTF_8)) {
            val c = byte.toInt() and 255
            if (c in 'A'.code..'Z'.code || c in 'a'.code..'z'.code || c in '0'.code..'9'.code || c == '-'.code || c == '_'.code || c == '.'.code || c == '~'.code) append(c.toChar())
            else { append('%'); append(SyncPolicy.HEX[c shr 4].uppercaseChar()); append(SyncPolicy.HEX[c and 15].uppercaseChar()) }
        }
    }
    fun encodePath(path: String): String = path.split('/').joinToString("/") { encode(it) }
    fun canonicalQuery(pairs: List<Pair<String, String>>): String = pairs.map { encode(it.first) to encode(it.second) }
        .sortedWith(compareBy<Pair<String, String>> { it.first }.thenBy { it.second }).joinToString("&") { it.first + "=" + it.second }
    fun date(now: Instant): String = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'").withZone(ZoneOffset.UTC).format(now)

    fun authorization(method: String, path: String, query: List<Pair<String, String>>, headers: List<Pair<String, String>>,
        payloadHash: String, region: String, key: S3Key, service: String = "s3"): String {
        val fields = sortedMapOf<String, String>()
        for ((name, value) in headers) {
            val lower = name.lowercase(); val clean = value.trim().replace(Regex("[ \\t]+"), " ")
            fields[lower] = fields[lower]?.let { "$it,$clean" } ?: clean
        }
        val stamp = fields["x-amz-date"] ?: throw Refusal("SIGNING", "The request has no signing time.")
        val signed = fields.keys.joinToString(";")
        val canonical = listOf(method, encodePath(path), canonicalQuery(query), fields.entries.joinToString("") { "${it.key}:${it.value}\n" }, signed, payloadHash).joinToString("\n")
        val scope = "${stamp.take(8)}/$region/$service/aws4_request"
        val toSign = "AWS4-HMAC-SHA256\n$stamp\n$scope\n${sha256(canonical.toByteArray(Charsets.UTF_8))}"
        val signature = SyncPolicy.hex(hmac(key.signingKey(stamp.take(8), region, service), toSign))
        return "AWS4-HMAC-SHA256 Credential=${key.accessKeyId}/$scope, SignedHeaders=$signed, Signature=$signature"
    }
}

interface Exchange {
    class Request(val method: String, val url: String, val headers: List<Pair<String, String>>, val body: File?, val bodyBytes: ByteArray? = null, val admission: (() -> Unit)? = null) {
        init { require(body == null || bodyBytes == null) }
    }
    class Response(val status: Int, val headers: Map<String, String>, val count: Long)
    fun send(request: Request, sink: OutputStream, maxBytes: Long): Response
    fun abort()
}

object S3Xml {
    private const val NAMESPACE = "http://s3.amazonaws.com/doc/2006-03-01/"
    class Node(val qname: String, val name: String, val ns: Map<String, String>, val uri: String) {
        val text = StringBuilder(); val children = mutableListOf<Node>()
        fun scalar(name: String, required: Boolean = false): String? {
            val found = children.filter { it.name == name }
            if (found.size > 1 || required && found.isEmpty() || found.any { it.children.isNotEmpty() }) throw response("The listing has missing, duplicate or nested scalar fields.")
            return found.firstOrNull()?.text?.toString()
        }
    }
    private fun response(words: String) = Refusal("RESPONSE", words)
    private val entity = Regex("&(?:amp|lt|gt|quot|apos|#\\d+|#x[\\da-fA-F]+);|&")
    private fun text(raw: String): String = entity.replace(raw) { match ->
        when (val m = match.value) {
            "&amp;" -> "&"; "&lt;" -> "<"; "&gt;" -> ">"; "&quot;" -> "\""; "&apos;" -> "'"
            "&" -> throw response("The listing contains an invalid XML entity.")
            else -> {
                val n = (if (m[2] == 'x') m.substring(3, m.length - 1).toLongOrNull(16) else m.substring(2, m.length - 1).toLongOrNull()) ?: -1
                if (!(n == 9L || n == 10L || n == 13L || n in 32..0x10ffff && n !in 0xd800..0xdfff && n != 0xfffeL && n != 0xffffL)) throw response("The listing contains an invalid XML character.")
                String(Character.toChars(n.toInt()))
            }
        }
    }
    private val token = Regex("<!--[\\s\\S]*?-->|<\\?xml\\s[^?]*\\?>|<!\\[CDATA\\[[\\s\\S]*?]]>|<[^>]*>|[^<]+")
    private val closing = Regex("</([A-Za-z_][\\w.-]*(?::[A-Za-z_][\\w.-]*)?)\\s*>")
    private val opening = Regex("<([A-Za-z_][\\w.-]*(?::[A-Za-z_][\\w.-]*)?)([\\s\\S]*?)(/?)>")
    private val attribute = Regex("^\\s+(xmlns(?::[A-Za-z_][\\w.-]*)?)\\s*=\\s*(?:\"([^\"<]*)\"|'([^'<]*)')")
    fun read(source: String, root: String = "ListBucketResult"): Node {
        if (Regex("[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f]").containsMatchIn(source)) throw response("The listing is not valid XML.")
        val input = source.removePrefix("\uFEFF").replace(Regex("\\r\\n?"), "\n")
        val stack = ArrayList<Node>(); val roots = ArrayList<Node>(); var at = 0; var nodes = 0
        while (at < input.length) {
            val found = token.matchAt(input, at) ?: throw response("The listing is not complete XML.")
            val raw = found.value; val start = at; at = found.range.last + 1
            when {
                raw.startsWith("<!--") -> if (raw.substring(4, raw.length - 3).contains("--")) throw response("The listing has an invalid XML comment.")
                raw.startsWith("<?xml") -> if (start != 0) throw response("The listing has a misplaced XML declaration.")
                raw.startsWith("<![CDATA[") -> { if (stack.isEmpty()) throw response("The listing has misplaced XML text."); stack.last().text.append(raw, 9, raw.length - 3) }
                !raw.startsWith("<") -> {
                    if (raw.contains("]]>")) throw response("The listing has invalid XML text.")
                    if (stack.isNotEmpty()) stack.last().text.append(text(raw)) else if (raw.isNotBlank()) throw response("The listing has text outside its root.")
                }
                else -> {
                    val close = closing.matchEntire(raw)
                    if (close != null) { if (stack.isEmpty() || stack.removeAt(stack.size - 1).qname != close.groupValues[1]) throw response("The listing has mismatched XML tags."); continue }
                    val open = opening.matchEntire(raw)
                    if (open == null || ++nodes > 25000 || stack.size >= 16) throw response("The listing has invalid or excessive XML structure.")
                    val ns = HashMap(stack.lastOrNull()?.ns ?: emptyMap()); val seen = HashSet<String>(); var attrs = open.groupValues[2]
                    while (attrs.isNotBlank()) {
                        val attr = attribute.find(attrs) ?: throw response("The listing has unsupported or duplicate XML attributes.")
                        if (!seen.add(attr.groupValues[1])) throw response("The listing has unsupported or duplicate XML attributes.")
                        ns[attr.groupValues[1].removePrefix("xmlns").removePrefix(":")] = text(attr.groups[2]?.value ?: attr.groups[3]?.value ?: "")
                        attrs = attrs.substring(attr.value.length)
                    }
                    val parts = open.groupValues[1].split(':'); val prefix = if (parts.size == 2) parts[0] else ""; val uri = ns[prefix] ?: ""
                    if (prefix.isNotEmpty() && uri.isEmpty() || uri.isNotEmpty() && uri != NAMESPACE) throw response("The listing has an unexpected XML namespace.")
                    val node = Node(open.groupValues[1], parts.last(), ns, uri)
                    if (roots.isNotEmpty() && uri != roots[0].uri) throw response("The listing changes XML namespace.")
                    (stack.lastOrNull()?.children ?: roots).add(node)
                    if (open.groupValues[3].isEmpty()) stack.add(node)
                }
            }
        }
        if (stack.isNotEmpty() || roots.size != 1 || roots[0].name != root) throw response("The listing is not a complete ListObjectsV2 result.")
        return roots[0]
    }
}

class UrlExchange : Exchange {
    private val open = ConcurrentHashMap.newKeySet<HttpsURLConnection>()
    override fun abort() { open.forEach { it.disconnect() } }
    override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
        request.admission?.invoke()
        val uri = URI(request.url)
        if (uri.scheme != "https" || uri.rawUserInfo != null || uri.rawFragment != null) throw Refusal("AUTHORITY", "The storage endpoint is not the approved destination.")
        val connection = uri.toURL().openConnection() as HttpsURLConnection
        open.add(connection)
        try {
            request.admission?.invoke()
            connection.instanceFollowRedirects = false; connection.requestMethod = request.method
            connection.connectTimeout = 15_000; connection.readTimeout = 30_000; connection.useCaches = false
            connection.setRequestProperty("Accept-Encoding", "identity")
            for ((name, value) in request.headers) connection.setRequestProperty(name, value)
            request.admission?.invoke()
            val body = request.body
            if (body != null) {
                connection.doOutput = true; connection.setFixedLengthStreamingMode(body.length())
                body.inputStream().use { input -> connection.outputStream.use { input.copyTo(it) } }
            } else if (request.bodyBytes != null) {
                connection.doOutput = true; connection.setFixedLengthStreamingMode(request.bodyBytes.size)
                connection.outputStream.use { it.write(request.bodyBytes) }
            }
            val status = connection.responseCode
            val headers = connection.headerFields.filterKeys { it != null }.mapValues { it.value.joinToString(",") }
            val stream = if (status >= 400) connection.errorStream else connection.inputStream
            var count = 0L
            stream?.use { input ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val n = input.read(buffer); if (n < 0) break
                    count += n; if (count > if (status >= 400) minOf(maxBytes, 65536) else maxBytes) throw Refusal("TOO_LARGE", "The complete response exceeds its admitted budget; nothing was truncated into a valid object.")
                    sink.write(buffer, 0, n)
                }
            }
            return Exchange.Response(status, headers, count)
        } finally { open.remove(connection); connection.disconnect() }
    }
}
