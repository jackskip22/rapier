package app.rapier.sync

import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

class WebDavCredential private constructor(private val authorization: String) {
    fun header(): String = authorization
    override fun toString() = "WebDavCredential(...)"

    companion object {
        fun of(username: String, password: String): WebDavCredential {
            if (username.isEmpty() || username.any { it == ':' || it < ' ' || it == '\u007f' } || password.isEmpty() ||
                password.any { it < ' ' || it == '\u007f' } || username.length + password.length > 8192) {
                throw Refusal("AUTH", "Reconnect the WebDAV storage in Rapier Sync: a username and app password are required.")
            }
            return WebDavCredential("Basic " + Base64.getEncoder().encodeToString("$username:$password".toByteArray(Charsets.UTF_8)))
        }

    }
}

object WebDavXml {
    const val MAX_BYTES = 8L * 1024 * 1024
    const val MAX_ROWS = 20000
    private const val DAV = "DAV:"
    private const val XML_NS = "http://www.w3.org/XML/1998/namespace"
    private const val XMLNS = "http://www.w3.org/2000/xmlns/"
    class Row(val href: String, var status: Int) {
        var collection: Boolean? = null; var etag: String? = null; var size: Long? = null; var ctag: String? = null
        internal var parts: List<String> = emptyList()
    }
    private class Node(val q: String, val uri: String, val local: String, val ns: Map<String, String>) {
        val children = mutableListOf<Node>(); val text = StringBuilder()
    }
    private fun bad(): Nothing = throw Refusal("RESPONSE", "The server returned incomplete or ambiguous WebDAV XML; no listing was accepted.")
    private fun valid(n: Int) = n == 9 || n == 10 || n == 13 || n in 32..0xd7ff || n in 0xe000..0xfffd || n in 0x10000..0x10ffff
    private const val START = "A-Za-z_\\u00c0-\\ud7ff\\uf900-\\ufdcf\\ufdf0-\\ufffd"
    private const val PART = "[$START][${START}0-9.\\-\\u00b7]*"
    private val NAME = Regex("$PART(?::$PART)?")
    private val DECLARATION = Regex("xml\\s+version\\s*=\\s*(['\"])1\\.0\\1(?:\\s+encoding\\s*=\\s*(['\"])[Uu][Tt][Ff]-8\\2)?(?:\\s+standalone\\s*=\\s*(['\"])(?:yes|no)\\3)?\\s*")
    private val STATUS = Regex("HTTP/\\d+(?:\\.\\d+)?[ \\t]+([1-5]\\d\\d)(?:[ \\t]+[^\\r\\n]*)?")
    private val REFERENCE = Regex("&([^;]*);")
    private fun entities(value: String): String {
        if (Regex("&(?!(?:amp|lt|gt|apos|quot|#[0-9]+|#x[0-9a-fA-F]+);)").containsMatchIn(value)) bad()
        return REFERENCE.replace(value) { match ->
            when (val name = match.groupValues[1]) {
                "amp" -> "&"; "lt" -> "<"; "gt" -> ">"; "apos" -> "'"; "quot" -> "\""
                else -> {
                    val n = (if (name.startsWith("#x")) name.substring(2).toLongOrNull(16) else name.substring(1).toLongOrNull()) ?: bad()
                    if (n > 0x10ffff || !valid(n.toInt())) bad()
                    String(Character.toChars(n.toInt()))
                }
            }
        }
    }

    class Listing(val rows: List<Row>, val syncToken: String?)
    fun multistatus(bytes: ByteArray, maxResponses: Int = MAX_ROWS): List<Row> = listing(bytes, maxResponses).rows
    fun listing(bytes: ByteArray, maxResponses: Int = MAX_ROWS, sync: Boolean = false): Listing {
        if (bytes.size > MAX_BYTES) throw Refusal("TOO_LARGE", "The WebDAV listing exceeds its complete-response budget; nothing was truncated.")
        val decoded = try { Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(bytes)).toString() } catch (_: Exception) { bad() }
        var i = 0
        while (i < decoded.length) { val cp = decoded.codePointAt(i); if (!valid(cp)) bad(); i += Character.charCount(cp) }
        val text = decoded.removePrefix("\uFEFF").replace("\r\n", "\n").replace('\r', '\n')
        var at = 0; var nodes = 0; var root: Node? = null
        val stack = ArrayList<Node>()
        fun space() { while (at < text.length && (text[at] == '\t' || text[at] == '\n' || text[at] == ' ')) at++ }
        fun name(): String { if (at >= text.length) bad(); val m = NAME.matchAt(text, at) ?: bad(); at = m.range.last + 1; return m.value }
        fun expanded(q: String, ns: Map<String, String>, attribute: Boolean): Pair<String, String> {
            val pair = q.split(':'); val prefix = if (pair.size == 2) pair[0] else ""
            val uri = if (prefix.isNotEmpty()) ns[prefix] else if (attribute) "" else ns[""] ?: ""
            if (prefix.isNotEmpty() && uri.isNullOrEmpty()) bad()
            return (uri ?: "") to pair.last()
        }
        fun addText(value: String) { if (stack.isEmpty()) { if (value.isNotBlank()) bad() } else stack.last().text.append(value) }
        while (at < text.length) {
            if (text[at] != '<') {
                val end = text.indexOf('<', at).let { if (it < 0) text.length else it }
                val run = text.substring(at, end); if (run.contains("]]>")) bad()
                addText(entities(run)); at = end; continue
            }
            if (text.startsWith("<!--", at)) {
                val end = text.indexOf("-->", at + 4)
                if (end < 0 || text.substring(at + 4, end).contains("--") || text[end - 1] == '-') bad()
                at = end + 3; continue
            }
            if (text.startsWith("<![CDATA[", at)) {
                val end = text.indexOf("]]>", at + 9); if (stack.isEmpty() || end < 0) bad()
                addText(text.substring(at + 9, end)); at = end + 3; continue
            }
            if (text.startsWith("<?", at)) {
                val end = text.indexOf("?>", at + 2); if (end < 0) bad()
                val pi = text.substring(at + 2, end)
                if (Regex("^(?i:xml)(?:\\s|$)").containsMatchIn(pi) && (at != 0 || !DECLARATION.matches(pi))) bad()
                if (!Regex("^[A-Za-z_][\\w.:-]*(?:\\s|$)").containsMatchIn(pi)) bad()
                at = end + 2; continue
            }
            if (text.startsWith("<!", at)) bad()
            if (text.startsWith("</", at)) {
                at += 2; val q = name(); space()
                if (at >= text.length || text[at++] != '>' || stack.isEmpty() || stack.removeAt(stack.size - 1).q != q) bad()
                continue
            }
            at++
            val q = name(); val parent = stack.lastOrNull(); val attrs = ArrayList<Pair<String, String>>()
            val ns = HashMap(parent?.ns ?: mapOf("xml" to XML_NS)); val names = HashSet<String>(); var closed = false
            while (true) {
                val before = at; space()
                if (text.startsWith("/>", at)) { closed = true; at += 2; break }
                if (at < text.length && text[at] == '>') { at++; break }
                if (before == at || attrs.size >= 64) bad()
                val a = name(); if (!names.add(a)) bad(); space()
                if (at >= text.length || text[at++] != '=') bad(); space()
                if (at >= text.length) bad()
                val quote = text[at++]; if (quote != '"' && quote != '\'') bad()
                val end = text.indexOf(quote, at); if (end < 0) bad()
                val raw = text.substring(at, end); if (raw.contains('<')) bad()
                val value = entities(raw.replace('\t', ' ').replace('\n', ' ')); at = end + 1; attrs.add(a to value)
                if (a == "xmlns" || a.startsWith("xmlns:")) {
                    val prefix = if (a == "xmlns") "" else a.substring(6)
                    if (prefix == "xmlns" || value == XMLNS || prefix == "xml" && value != XML_NS || prefix != "xml" && value == XML_NS || prefix.isNotEmpty() && value.isEmpty()) bad()
                    ns[prefix] = value
                }
            }
            val seen = HashSet<String>()
            for ((a, _) in attrs) if (a != "xmlns" && !a.startsWith("xmlns:")) {
                val (uri, local) = expanded(a, ns, true)
                if (!seen.add(uri + "\u0000" + local) || uri == XML_NS && local == "base") bad()
            }
            val (uri, local) = expanded(q, ns, false)
            val node = Node(q, uri, local, ns)
            if (++nodes > 150000 || stack.size >= 64) bad()
            if (parent != null) parent.children.add(node) else { if (root != null) bad(); root = node }
            if (!closed) stack.add(node)
        }
        val top = root ?: bad()
        if (stack.isNotEmpty() || top.uri != DAV || top.local != "multistatus" || top.text.isNotBlank()) bad()
        fun children(n: Node, local: String) = n.children.filter { it.uri == DAV && it.local == local }
        fun one(n: Node, local: String): Node? { val found = children(n, local); if (found.size > 1) bad(); return found.firstOrNull() }
        fun scalar(n: Node): String { if (n.children.isNotEmpty()) bad(); return n.text.toString().trim() }
        fun status(n: Node): Int = (STATUS.matchEntire(scalar(n)) ?: bad()).groupValues[1].toInt()
        val responses = children(top, "response"); if (!sync && responses.isEmpty() || responses.size > maxResponses) bad()
        val token = one(top, "sync-token")?.let { scalar(it) }
        val result = responses.map { response ->
            if (response.text.isNotBlank()) bad()
            val href = scalar(one(response, "href") ?: bad()); if (href.isEmpty()) bad()
            val direct = one(response, "status"); val propstats = children(response, "propstat")
            if ((direct != null) == propstats.isNotEmpty()) bad()
            val row = Row(href, direct?.let { status(it) } ?: 200)
            var successes = 0; val seen = HashSet<String>(); val failures = ArrayList<Int>()
            for (ps in propstats) {
                val code = status(one(ps, "status") ?: bad()); val prop = one(ps, "prop") ?: bad()
                if (code !in 200..299) { failures.add(code); continue }
                successes++
                for (p in prop.children) {
                    if (p.uri == "http://calendarserver.org/ns/" && p.local == "getctag") {
                        if (!seen.add("getctag")) bad()
                        row.ctag = scalar(p).ifEmpty { null }; continue
                    }
                    if (p.uri != DAV || p.local !in setOf("resourcetype", "getetag", "getcontentlength")) continue
                    if (!seen.add(p.local)) bad()
                    when (p.local) {
                        "resourcetype" -> { if (p.text.isNotBlank()) bad(); row.collection = children(p, "collection").isNotEmpty() }
                        "getetag" -> row.etag = scalar(p).ifEmpty { null }
                        else -> row.size = scalar(p).let { s -> if (s.isEmpty()) null else if (Regex("[0-9]{1,15}").matches(s)) s.toLong() else bad() }
                    }
                }
            }
            if (propstats.isNotEmpty() && successes == 0) row.status = failures[0]
            row
        }
        return Listing(result, token)
    }
}

class SocketExchange(private val open: (String, Int) -> Socket = ::tlsSocket) : Exchange {
    private val sockets = ConcurrentHashMap.newKeySet<Socket>()
    override fun abort() { sockets.forEach { try { it.close() } catch (_: IOException) {} } }
    override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
        request.admission?.invoke()
        val uri = try { URI(request.url) } catch (_: Exception) { throw Refusal("AUTHORITY", "The storage endpoint is not the approved destination.") }
        if (uri.scheme != "https" || uri.host == null || uri.rawUserInfo != null || uri.rawFragment != null || !uri.rawPath.startsWith("/")) {
            throw Refusal("AUTHORITY", "The storage endpoint is not the approved destination.")
        }
        if (!Regex("[A-Z]{1,16}").matches(request.method)) throw Refusal("AUTHORITY", "The request method is not admitted.")
        val head = StringBuilder()
        head.append(request.method).append(' ').append(uri.rawPath).append(uri.rawQuery?.let { "?$it" } ?: "").append(" HTTP/1.1\r\n")
        head.append("Host: ").append(uri.host.lowercase()).append(if (uri.port == -1 || uri.port == 443) "" else ":${uri.port}").append("\r\n")
        head.append("Connection: close\r\nAccept-Encoding: identity\r\n")
        for ((name, value) in request.headers) {
            if (!Regex("[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}").matches(name) || name.lowercase() in RESERVED || value.any { it < ' ' && it != '\t' || it > '~' }) {
                throw Refusal("AUTHORITY", "A request header is not admitted.")
            }
            head.append(name).append(": ").append(value).append("\r\n")
        }
        val length = request.body?.length() ?: request.bodyBytes?.size?.toLong()
        if (length != null) head.append("Content-Length: ").append(length).append("\r\n")
        head.append("\r\n")
        val socket = open(uri.host.removePrefix("[").removeSuffix("]"), if (uri.port == -1) 443 else uri.port)
        sockets.add(socket)
        try {
            request.admission?.invoke()
            socket.soTimeout = 30_000
            val out = BufferedOutputStream(socket.getOutputStream(), 65536)
            out.write(head.toString().toByteArray(Charsets.US_ASCII))
            request.body?.inputStream()?.use { it.copyTo(out, 65536) }
            request.bodyBytes?.let { out.write(it) }
            out.flush()
            val input = BufferedInputStream(socket.getInputStream(), 65536)
            var status: Int; var headers: Map<String, String>
            do { val read = readHead(input); status = read.first; headers = read.second } while (status in 100..199 && status != 101)
            if (status == 101) throw Refusal("RESPONSE", "The server switched protocols.")
            fun header(name: String) = headers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value
            val chunked = header("transfer-encoding")
            val declared = header("content-length")
            if (chunked != null && declared != null || chunked != null && !chunked.trim().equals("chunked", ignoreCase = true)) throw Refusal("RESPONSE", "The response framing is ambiguous.")
            val cap = if (status >= 400) minOf(maxBytes, 65536) else maxBytes
            val body: InputStream? = when {
                request.method == "HEAD" || status == 204 || status == 304 -> null
                chunked != null -> Chunked(input)
                declared != null -> {
                    val values = declared.split(',').map { it.trim() }.toSet()
                    val count = values.singleOrNull()?.takeIf { Regex("[0-9]{1,15}").matches(it) }?.toLong() ?: throw Refusal("RESPONSE", "The response framing is ambiguous.")
                    if (count > cap) throw Refusal("TOO_LARGE", "The complete response exceeds its admitted budget; nothing was truncated into a valid object.")
                    Exact(input, count)
                }
                else -> input
            }
            var count = 0L
            if (body != null) {
                val buffer = ByteArray(65536)
                while (true) {
                    val n = body.read(buffer); if (n < 0) break
                    count += n; if (count > cap) throw Refusal("TOO_LARGE", "The complete response exceeds its admitted budget; nothing was truncated into a valid object.")
                    sink.write(buffer, 0, n)
                }
            }
            return Exchange.Response(status, headers, count)
        } finally { sockets.remove(socket); try { socket.close() } catch (_: IOException) {} }
    }

    private fun line(input: InputStream, limit: Int): String {
        val bytes = ByteArrayOutputStream()
        while (true) {
            val b = input.read(); if (b < 0) throw IOException("closed")
            if (b == '\n'.code) break
            bytes.write(b); if (bytes.size() > limit) throw Refusal("RESPONSE", "The response head exceeds its budget.")
        }
        val text = bytes.toString(Charsets.ISO_8859_1.name())
        if (!text.endsWith("\r")) throw Refusal("RESPONSE", "The response head is not HTTP/1.1.")
        return text.dropLast(1)
    }
    private fun readHead(input: InputStream): Pair<Int, Map<String, String>> {
        val status = Regex("HTTP/1\\.[01] ([1-5][0-9][0-9])(?: .*)?").matchEntire(line(input, 8192))?.groupValues?.get(1)?.toInt()
            ?: throw Refusal("RESPONSE", "The response is not HTTP/1.1.")
        val headers = LinkedHashMap<String, String>(); var total = 0
        while (true) {
            val text = line(input, 16384); if (text.isEmpty()) break
            total += text.length; if (total > 65536 || headers.size > 200) throw Refusal("RESPONSE", "The response head exceeds its budget.")
            val colon = text.indexOf(':')
            if (colon <= 0 || text[0] == ' ' || text[0] == '\t') throw Refusal("RESPONSE", "The response head is malformed.")
            val name = text.substring(0, colon).lowercase(); val value = text.substring(colon + 1).trim()
            headers[name] = headers[name]?.let { "$it,$value" } ?: value
        }
        return status to headers
    }
    private class Exact(private val input: InputStream, private var left: Long) : InputStream() {
        override fun read(): Int = ByteArray(1).let { if (read(it, 0, 1) < 0) -1 else it[0].toInt() and 255 }
        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (left == 0L) return -1
            val n = input.read(b, off, minOf(len.toLong(), left).toInt()); if (n < 0) throw IOException("The response ended early.")
            left -= n; return n
        }
    }
    private inner class Chunked(private val input: InputStream) : InputStream() {
        private var left = 0L; private var done = false
        override fun read(): Int = ByteArray(1).let { if (read(it, 0, 1) < 0) -1 else it[0].toInt() and 255 }
        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (done) return -1
            if (left == 0L) {
                val size = line(input, 1024).substringBefore(';').trim()
                left = size.takeIf { Regex("[0-9a-fA-F]{1,15}").matches(it) }?.toLong(16) ?: throw Refusal("RESPONSE", "The response framing is malformed.")
                if (left == 0L) { while (line(input, 16384).isNotEmpty()) {}; done = true; return -1 }
            }
            val n = input.read(b, off, minOf(len.toLong(), left).toInt()); if (n < 0) throw IOException("The response ended early.")
            left -= n
            if (left == 0L && line(input, 2).isNotEmpty()) throw Refusal("RESPONSE", "The response framing is malformed.")
            return n
        }
    }
    companion object {
        private val RESERVED = setOf("host", "connection", "content-length", "transfer-encoding", "accept-encoding", "expect", "upgrade")
    }
}

internal fun tlsSocket(host: String, port: Int): Socket {
    val plain = Socket()
    try {
        plain.connect(InetSocketAddress(host, port), 15_000)
        val tls = (SSLSocketFactory.getDefault() as SSLSocketFactory).createSocket(plain, host, port, true) as SSLSocket
        tls.sslParameters = tls.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
        tls.soTimeout = 30_000
        tls.startHandshake()
        return tls
    } catch (e: Exception) { try { plain.close() } catch (_: IOException) {}; throw e }
}
