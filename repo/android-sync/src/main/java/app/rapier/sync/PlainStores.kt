package app.rapier.sync

import java.io.ByteArrayOutputStream
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.time.Instant
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import org.json.JSONArray
import org.json.JSONObject


internal class PlainHttp(private val exchange: Exchange, private val service: String) {
    private val lifecycle = Any()
    private var paused = false
    private var closed = false
    private var epoch = 0L
    private val operation = ThreadLocal<(() -> Unit)?>()
    fun <T> withAdmission(admission: () -> Unit, action: () -> T): T {
        val previous = operation.get()
        val check = { previous?.invoke(); admission() }
        check(); operation.set(check)
        return try { action().also { check() } } finally {
            if (previous == null) operation.remove() else operation.set(previous)
        }
    }
    fun check() { admission()(); operation.get()?.invoke() }
    fun pause() { synchronized(lifecycle) { paused = true; epoch++ }; exchange.abort() }
    fun resume() = synchronized(lifecycle) { if (closed) throw Refusal("PAUSED", "Sync is paused."); paused = false }
    fun close() { synchronized(lifecycle) { closed = true }; pause() }
    private fun admission(): () -> Unit = synchronized(lifecycle) {
        val current = epoch
        val check = { synchronized(lifecycle) { if (closed || paused || current != epoch) throw Refusal("PAUSED", "Sync is paused.") } }
        check(); check
    }
    class Answer(val status: Int, val headers: Map<String, String>, val bytes: ByteArray) {
        fun header(name: String) = headers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value
        fun json(): JSONObject = try { JSONObject(String(bytes, Charsets.UTF_8)) } catch (_: Exception) { throw Refusal("RESPONSE", "The storage answered in an unreadable form.") }
    }
    fun send(method: String, url: String, headers: List<Pair<String, String>>, body: ByteArray? = null, max: Long = 4L * 1024 * 1024): Answer {
        val current = admission()
        val parent = operation.get()
        val admitted = { parent?.invoke(); current() }
        admitted()
        val sink = ByteArrayOutputStream()
        val response = try { exchange.send(Exchange.Request(method, url, headers, null, body, admitted), sink, max) }
            catch (e: Refusal) { throw e }
            catch (_: Exception) { throw Refusal("NETWORK", "$service did not answer; the files and the notes are kept.") }
        admitted()
        val answer = Answer(response.status, response.headers, sink.toByteArray())
        when (response.status) {
            401 -> throw Refusal("AUTH", "$service refused the sign-in or key. Set up $service again in Rapier Sync.")
            429 -> throw Refusal("RATE", "$service is limiting requests; the notes are kept.")
            in 300..307, in 309..399 -> throw Refusal("REDIRECT", "$service redirected; nothing was sent there.")
            in 500..599 -> if (response.status != 501 && response.status != 507) throw Refusal("SERVER", "$service is refusing requests for now; the notes are kept.")
        }
        if (answer.header("content-encoding")?.let { !it.equals("identity", ignoreCase = true) } == true || answer.header("content-range") != null) {
            throw Refusal("RESPONSE", "$service did not return the whole file.")
        }
        return answer
    }
}

private fun conflict(): Nothing = throw PlainConflict()
private fun outside(service: String): Nothing = throw Refusal("AUTHORITY", "$service returned a file outside the sync folder.")
private fun unconfirmed(service: String, status: Int): Nothing =
    throw Refusal(if (status == 507) "QUOTA" else "HTTP", "$service did not confirm the change (HTTP $status); the note is kept.")
private fun plainName(value: String?, service: String, listing: Boolean = false): String {
    if (value == null) outside(service)
    if (value == SyncProtocol.PLAIN_MARKER) return value
    try { SyncProtocol.plainName("notes", value, listing) } catch (_: ProtocolRefusal) { outside(service) }
    return value
}
private fun caseFileName(value: String, service: String): String =
    if (value.equals(SyncProtocol.PLAIN_MARKER, ignoreCase = true)) SyncProtocol.PLAIN_MARKER else plainName(value, service, listing = true)
private fun checkSpelling(requested: String, returned: String) {
    if (requested != returned) throw Refusal("CASE", "The file has another spelling and is kept.")
}
internal fun plainFolder(value: String): List<String> {
    val parts = value.trim('/').split('/')
    if (value.isBlank() || parts.any { it.isEmpty() || it == "." || it == ".." || it.length > 255 || it.any { c -> c == '\\' || c < ' ' || c == '\u007f' } }) {
        throw Refusal("CONFIG", "Choose a sync folder.")
    }
    return parts
}
private fun areaParts(folder: String, area: String): List<String> =
    plainFolder(folder) + if (area == "notes") emptyList() else if (area in SyncProtocol.AREAS) area.split('/') else throw Refusal("AUTHORITY", "Sync keeps notes, attachments and recordings only.")
private fun size(value: Any?, service: String): Long {
    if (value !is Number || value.toString().toLongOrNull() == null || value.toLong() < 0) throw Refusal("RESPONSE", "$service gave no size for a file.")
    return value.toLong()
}
private fun asciiJson(value: JSONObject) = buildString { for (c in value.toString()) if (c.code in 0x20..0x7e) append(c) else append("\\u%04x".format(c.code)) }
private fun query(vararg pairs: Pair<String, String>) = pairs.joinToString("&") { URLEncoder.encode(it.first, "UTF-8") + "=" + URLEncoder.encode(it.second, "UTF-8") }
private fun component(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20")

class DropboxPlainStore(private val folder: String, private val bearer: () -> String, exchange: Exchange, private val approvedFolderId: String? = null) : CaseRenameStore {
    override val caseRenameTemp = true
    private val http = PlainHttp(exchange, "Dropbox")
    override fun pause() = http.pause()
    override fun resume() = http.resume()
    private val poll = PlainPoll { refresh() }
    override fun beginPoll() = poll.begin()
    override fun close() = http.close()
    override fun <T> withAdmission(admission: () -> Unit, action: () -> T): T = http.withAdmission(admission, action)
    private val rev = Regex("[0-9a-f]{9,64}", RegexOption.IGNORE_CASE)
    private var checkedRootPath: String? = null
    init { if (approvedFolderId != null && !Regex("id:[A-Za-z0-9_-]{1,128}").matches(approvedFolderId)) outside("Dropbox") }
    private fun path(area: String): String = if (approvedFolderId == null) "/" + areaParts(folder, area).joinToString("/")
        else approvedFolderId + if (area == "notes") "" else if (area in SyncProtocol.AREAS) "/$area" else outside("Dropbox")
    private fun visiblePath(area: String) = if (approvedFolderId == null) path(area) else
        (checkedRootPath ?: outside("Dropbox")) + if (area in SyncProtocol.AREAS && area != "notes") "/$area" else ""
    private fun checkBinding(fresh: Boolean = false) {
        if (approvedFolderId == null || !fresh && checkedRootPath != null) return
        val answer = call(false, "files/get_metadata", JSONObject().put("path", approvedFolderId).put("include_deleted", false))
        if (answer.status != 200) outside("Dropbox")
        val root = answer.json(); val at = root.optString("path_lower")
        if (root.optString("id") != approvedFolderId || root.optString(".tag") != "folder" || !at.startsWith("/") || at.endsWith("/")) outside("Dropbox")
        checkedRootPath = at
    }
    override fun connect() { if (approvedFolderId == null) place() else checkBinding() }
    private fun call(content: Boolean, operation: String, args: JSONObject, body: ByteArray? = null, max: Long = 4L * 1024 * 1024): PlainHttp.Answer {
        http.check()
        val token = bearer()
        if (token.isEmpty() || token.any { it <= ' ' || it > '~' }) throw Refusal("AUTH", "Sign in to Dropbox again in Rapier Sync.")
        val headers = mutableListOf("Authorization" to "Bearer $token")
        val answer = if (content) {
            headers += "Dropbox-API-Arg" to asciiJson(args); headers += "Content-Type" to "application/octet-stream"
            http.send("POST", "https://content.dropboxapi.com/2/$operation", headers, body ?: ByteArray(0), max)
        } else {
            headers += "Content-Type" to "application/json"
            http.send("POST", "https://api.dropboxapi.com/2/$operation", headers, args.toString().toByteArray(Charsets.UTF_8), max)
        }
        if (answer.status == 403) throw Refusal("PERMISSION", "Dropbox did not allow this folder.")
        if (answer.status >= 400 && answer.status != 409) unconfirmed("Dropbox", answer.status)
        return answer
    }
    private fun tag(answer: PlainHttp.Answer): String = try {
        val error = answer.json().optJSONObject("error"); val first = error?.optString(".tag") ?: ""
        first + "/" + (error?.optJSONObject(first)?.optString(".tag") ?: "")
    } catch (_: Refusal) { "" }
    private fun row(value: JSONObject, area: String): PlainFile {
        val lower = visiblePath(area).lowercase(); val name = value.optString("name")
        if (value.has(".tag") && value.optString(".tag") != "file" || value.optString("path_lower") != lower + "/" + name.lowercase() || !rev.matches(value.optString("rev"))) outside("Dropbox")
        return PlainFile(caseFileName(name, "Dropbox"), value.optString("rev"), size(value.opt("size"), "Dropbox"),
            value.optString("id").takeIf { SyncProtocol.DROPBOX_ID.matches(it) } ?: outside("Dropbox"))
    }
    fun place(): String {
        if (approvedFolderId != null) { checkBinding(); return approvedFolderId }
        var answer = call(false, "files/get_metadata", JSONObject().put("path", path("notes")).put("include_deleted", false))
        if (answer.status == 409 && tag(answer) == "path/not_found") {
            answer = call(false, "files/create_folder_v2", JSONObject().put("path", path("notes")).put("autorename", false))
            if (answer.status == 409) answer = call(false, "files/get_metadata", JSONObject().put("path", path("notes")).put("include_deleted", false))
            else if (answer.status == 200) return answer.json().optJSONObject("metadata")?.optString("id")?.takeIf { Regex("id:[A-Za-z0-9_-]{1,128}").matches(it) } ?: outside("Dropbox")
        }
        if (answer.status != 200) unconfirmed("Dropbox", answer.status)
        val row = answer.json()
        if (row.optString(".tag") != "folder" || row.optString("path_lower") != path("notes").lowercase()) outside("Dropbox")
        return row.optString("id").takeIf { Regex("id:[A-Za-z0-9_-]{1,128}").matches(it) } ?: outside("Dropbox")
    }
    private var cursor: String? = null
    private var snapshot = linkedMapOf<String, JSONObject>()
    private fun refresh() {
        checkBinding()
        var reset = false
        while (true) {
            val staged = if (cursor == null) linkedMapOf() else LinkedHashMap(snapshot)
            var next = cursor
            var answer = if (next == null) call(false, "files/list_folder", JSONObject().put("path", path("notes")).put("recursive", true).put("include_deleted", true).put("limit", 2000))
                else call(false, "files/list_folder/continue", JSONObject().put("cursor", next))
            val seen = HashSet<String>()
            var retry = false
            for (pages in 0 until 1000) {
                if (answer.status == 409 && tag(answer).startsWith("reset/") && !reset) { cursor = null; reset = true; retry = true; break }
                if (answer.status == 409 && tag(answer) == "path/not_found" && approvedFolderId == null && cursor == null && snapshot.isEmpty()) { snapshot.clear(); return }
                if (answer.status != 200) unconfirmed("Dropbox", answer.status)
                val page = answer.json(); val entries = page.optJSONArray("entries") ?: outside("Dropbox")
                val more = page.opt("has_more") as? Boolean ?: outside("Dropbox")
                val after = page.optString("cursor").takeIf { it.isNotEmpty() } ?: outside("Dropbox")
                val root = visiblePath("notes").lowercase()
                for (i in 0 until entries.length()) {
                    val value = entries.getJSONObject(i); val at = value.optString("path_lower")
                    if (!at.startsWith("$root/")) outside("Dropbox")
                    val parts = at.substring(root.length + 1).split('/')
                    parts.forEach { plainName(it, "Dropbox", listing = true) }
                    when (value.optString(".tag")) {
                        "deleted" -> staged.keys.filter { it == at || it.startsWith("$at/") }.forEach { staged.remove(it) }
                        "folder" -> staged[at] = value
                        "file" -> {
                            if (!rev.matches(value.optString("rev")) || at.substringAfterLast('/') != caseFileName(value.optString("name"), "Dropbox").lowercase()) outside("Dropbox")
                            size(value.opt("size"), "Dropbox"); staged[at] = value
                        }
                        else -> outside("Dropbox")
                    }
                }
                if (!more) { http.check(); snapshot = staged; cursor = after; return }
                if (!seen.add(after) || after == next) outside("Dropbox")
                next = after; answer = call(false, "files/list_folder/continue", JSONObject().put("cursor", after))
            }
            if (!retry) throw Refusal("CURSOR", "Dropbox did not finish listing the folder.")
        }
    }
    override fun list(area: String): List<PlainFile> {
        http.check(); poll.read(); http.check()
        val prefix = visiblePath(area).lowercase() + "/"
        return snapshot.filter { (at, value) -> at.startsWith(prefix) && !at.substring(prefix.length).contains('/') && value.optString(".tag") == "file" }.values.map { row(it, area) }
    }
    override fun get(area: String, name: String): PlainRead? {
        checkBinding()
        val answer = call(true, "files/download", JSONObject().put("path", path(area) + "/" + plainName(name, "Dropbox")), max = PlainVerbs.MAX_BYTES)
        if (answer.status == 409 && tag(answer) == "path/not_found") return null
        if (answer.status != 200) unconfirmed("Dropbox", answer.status)
        val meta = try { JSONObject(answer.header("dropbox-api-result") ?: "") } catch (_: Exception) { throw Refusal("RESPONSE", "Dropbox returned no download metadata.") }
        val file = row(meta, area)
        if (!file.name.equals(name, ignoreCase = true) || file.size != answer.bytes.size.toLong()) throw Refusal("RESPONSE", "Dropbox returned a different or incomplete file.")
        checkSpelling(name, file.name)
        return PlainRead(answer.bytes, file.rev, file.name, file.id)
    }
    override fun locate(area: String, id: String): PlainFile? {
        if (!SyncProtocol.DROPBOX_ID.matches(id)) outside("Dropbox")
        checkBinding(fresh = true)
        val answer = call(false, "files/get_metadata", JSONObject().put("path", id).put("include_deleted", false))
        if (answer.status == 409 && tag(answer) == "path/not_found") return null
        if (answer.status != 200) unconfirmed("Dropbox", answer.status)
        return row(answer.json(), area)
    }
    override fun move(area: String, id: String, to: String, ifRev: String): PlainFile {
        val answer = call(false, "files/move_v2", JSONObject().put("from_path", id).put("to_path", path(area) + "/" + to).put("autorename", false))
        if (answer.status == 409) conflict()
        if (answer.status != 200) unconfirmed("Dropbox", answer.status)
        return row(answer.json().optJSONObject("metadata") ?: outside("Dropbox"), area)
    }
    override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String {
        checkBinding()
        val mode: Any = when (condition) { PlainCondition.IfAbsent -> "add"; is PlainCondition.IfRev -> if (rev.matches(condition.rev)) JSONObject().put(".tag", "update").put("update", condition.rev) else conflict() }
        beforeWrite()
        val answer = call(true, "files/upload", JSONObject().put("path", path(area) + "/" + plainName(name, "Dropbox")).put("mode", mode).put("autorename", false).put("strict_conflict", true).put("mute", true), bytes)
        if (answer.status == 409 && tag(answer).startsWith("path/")) conflict()
        if (answer.status != 200) unconfirmed("Dropbox", answer.status)
        val file = row(answer.json(), area)
        if (!file.name.equals(name, ignoreCase = true) || file.size != bytes.size.toLong()) throw Refusal("RESPONSE", "Dropbox's receipt names another file or size.")
        return file.rev
    }
    override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit): Boolean {
        if (!rev.matches(ifRev)) conflict()
        checkBinding()
        beforeWrite()
        val answer = call(false, "files/delete_v2", JSONObject().put("path", path(area) + "/" + plainName(name, "Dropbox")).put("parent_rev", ifRev))
        if (answer.status == 409) { if (tag(answer) == "path_lookup/not_found") return false; conflict() }
        if (answer.status != 200) unconfirmed("Dropbox", answer.status)
        return true
    }
}

class WebDavPlainStore(endpoint: String, private val folder: String, private val credential: () -> WebDavCredential, exchange: Exchange) : PlainStore {
    private val http = PlainHttp(exchange, "The WebDAV server")
    override fun pause() = http.pause()
    override fun resume() = http.resume()
    private val poll = PlainPoll { refresh() }
    override fun beginPoll() = poll.begin()
    override fun close() = http.close()
    override fun <T> withAdmission(admission: () -> Unit, action: () -> T): T = http.withAdmission(admission, action)
    private val base: URI = URI(endpoint.trimEnd('/') + "/").also { if (it.scheme != "https" || it.host == null || it.rawUserInfo != null || it.rawQuery != null || it.rawFragment != null) throw Refusal("CONFIG", "Enter the WebDAV address, starting with https://.") }
    private val origin = "https://" + base.host.lowercase() + if (base.port == -1 || base.port == 443) "" else ":${base.port}"
    private val root = WebDavPaths.segments(base.rawPath, typed = true)
    private val strong = Regex("\"[\\x21\\x23-\\x7e\\x80-\\xff]*\"")
    private val prop = "<?xml version=\"1.0\" encoding=\"utf-8\"?><d:propfind xmlns:d=\"DAV:\"><d:prop><d:resourcetype/><d:getetag/><d:getcontentlength/><c:getctag xmlns:c=\"http://calendarserver.org/ns/\"/></d:prop></d:propfind>".toByteArray()
    @Volatile private var ready = false
    private val made = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    private fun parts(area: String) = root + areaParts(folder, area)
    private fun url(parts: List<String>, collection: Boolean = false) = origin + "/" + parts.joinToString("/") { S3Sign.encode(it) } + if (collection) "/" else ""
    private fun send(method: String, parts: List<String>, headers: List<Pair<String, String>> = emptyList(), body: ByteArray? = null, collection: Boolean = false, max: Long = 65536): PlainHttp.Answer {
        http.check()
        val answer = http.send(method, url(parts, collection), listOf("Authorization" to credential().header()) + headers, body, max)
        if (answer.status == 403 && method != "REPORT") throw Refusal("PERMISSION", "The WebDAV server does not allow this folder.")
        return answer
    }
    private fun propfind(parts: List<String>, depth: Int): List<WebDavXml.Row>? {
        val answer = send("PROPFIND", parts, listOf("Depth" to depth.toString(), "Content-Type" to "application/xml; charset=utf-8"), prop, depth == 1, WebDavXml.MAX_BYTES)
        if (answer.status == 404) return null
        if (answer.status != 207) unconfirmed("The WebDAV server", answer.status)
        val rows = WebDavXml.multistatus(answer.bytes); val seen = HashSet<List<String>>()
        for (row in rows) {
            val raw = Regex("(?i)^(https?://[^/?#]+)?(/[^?#]*)$").matchEntire(row.href) ?: outside("The WebDAV server")
            if (raw.groupValues[1].isNotEmpty() && raw.groupValues[1].lowercase() != origin) outside("The WebDAV server")
            val at = try { WebDavPaths.segments(raw.groupValues[2]) } catch (_: Refusal) { outside("The WebDAV server") }
            if (at.size < parts.size || at.size > parts.size + depth || at.subList(0, parts.size) != parts) outside("The WebDAV server")
            if (!seen.add(at)) throw Refusal("LISTING", "The WebDAV listing names one file twice.")
            if (row.status !in 200..299) throw Refusal("LISTING", "Part of the WebDAV listing failed; it was not read as complete.")
            row.parts = at
        }
        return rows
    }
    override fun connect() = connect("notes")
    @Synchronized private fun connect(area: String) {
        if (area !in made) {
            val at = parts(area)
            if (area.contains('/')) {
                val parent = at.dropLast(1); val parentSelf = propfind(parent, 0)
                if (parentSelf == null) { if (send("MKCOL", parent, collection = true).status !in setOf(201, 405)) throw Refusal("COLLECTION", "The WebDAV folder could not be made; choose an existing folder.") }
                else if (parentSelf.firstOrNull()?.collection != true) throw Refusal("COLLECTION", "The WebDAV folder is a file.")
            }
            val self = propfind(at, 0)
            if (self == null) { if (send("MKCOL", at, collection = true).status != 201) throw Refusal("COLLECTION", "The WebDAV folder could not be made; choose an existing folder.") }
            else if (self.firstOrNull()?.collection != true) throw Refusal("COLLECTION", "The WebDAV folder is a file.")
            made += area
        }
        if (ready) return
        val notes = parts("notes"); if ("notes" !in made) { connect("notes"); return }
        val name = CHECK + "-" + Durable.random(); val probe = notes + name
        fun unsafe(): Nothing = throw Refusal("CONDITIONAL", "This WebDAV server cannot sync safely. Nothing was written.")
        fun fileIdentity(row: PlainRead, modified: String?): String? {
            val seconds = try { ZonedDateTime.parse(modified ?: return null, DateTimeFormatter.RFC_1123_DATE_TIME).toEpochSecond() }
                catch (_: DateTimeParseException) { return null }
            val suffix = "-$seconds-${row.bytes.size}\""
            return if (row.rev.endsWith(suffix)) row.rev.substring(1, row.rev.length - suffix.length) else null
        }
        val first = send("PUT", probe, listOf("If-None-Match" to "*", "Content-Type" to "application/octet-stream"), ByteArray(0))
        if (first.status != 201) { if (first.status in setOf(200, 204, 412)) unsafe(); unconfirmed("The WebDAV server", first.status) }
        val createdTag = first.header("etag")?.trim()?.takeIf { strong.matches(it) } ?: unsafe()
        var (current, modified) = read("notes", name) ?: unsafe()
        if (current.rev != createdTag || current.bytes.isNotEmpty()) unsafe()
        fun unchanged() {
            val back = get("notes", name) ?: unsafe()
            if (back.rev != current.rev || !back.bytes.contentEquals(current.bytes)) unsafe()
        }
        val wrong = "\"rapier-check-${Durable.random()}\""
        for (header in listOf("If-None-Match" to "*", "If-Match" to wrong)) {
            if (send("PUT", probe, listOf(header, "Content-Type" to "application/octet-stream"), "rapier check old".toByteArray()).status != 412) unsafe()
            unchanged()
        }
        if (send("DELETE", probe, listOf("If-Match" to wrong)).status != 412) unsafe()
        unchanged()
        var stale = current.rev
        for (text in listOf("rapier check one", "rapier check two")) {
            val expected = text.toByteArray()
            val answer = send("PUT", probe, listOf("If-Match" to current.rev, "Content-Type" to "application/octet-stream"), expected)
            if (answer.status !in setOf(200, 204)) unsafe()
            val answerTag = answer.header("etag")?.trim()?.takeIf { strong.matches(it) } ?: unsafe()
            val (next, nextModified) = read("notes", name) ?: unsafe()
            if (next.rev == current.rev || answerTag != next.rev || !next.bytes.contentEquals(expected)) unsafe()
            if (next.bytes.size == current.bytes.size) {
                val identity = fileIdentity(current, modified)
                if (identity != null && identity == fileIdentity(next, nextModified)) unsafe()
            }
            stale = current.rev; current = next; modified = nextModified
        }
        for (method in listOf("PUT", "DELETE")) {
            val body = if (method == "PUT") "rapier check old".toByteArray() else null
            if (send(method, probe, listOf("If-Match" to stale, "Content-Type" to "application/octet-stream"), body).status != 412) unsafe()
            unchanged()
        }
        val removed = send("DELETE", probe, listOf("If-Match" to current.rev))
        if (removed.status !in setOf(200, 204) || get("notes", name) != null) unsafe()
        ready = true
    }
    private var snapshot = linkedMapOf<List<String>, WebDavXml.Row>()
    private var syncToken: String? = null
    private var reports = true
    private var fallback = linkedMapOf<String, Pair<String?, List<WebDavXml.Row>>>()
    private fun inSyncArea(at: List<String>, root: List<String>): Boolean =
        at.size == root.size + 1 || (at.size == root.size + 2 && at[root.size] in setOf("attachments", "audio", ".rapier-settings")) ||
            (at.size == root.size + 3 && at[root.size] == ".rapier" && at[root.size + 1] in setOf("history", "removed"))
    private fun file(row: WebDavXml.Row): PlainFile {
        val listed = row.etag?.let { if (Regex("[\\x21\\x23-\\x7e\\x80-\\xff]+").matches(it)) "\"$it\"" else it }
        val tag = listed?.takeIf { strong.matches(it) } ?: throw Refusal("ETAG", "The WebDAV listing gave no strong ETag for a file; it cannot be synced safely.")
        return PlainFile(plainName(row.parts.last(), "The WebDAV server"), tag, row.size ?: 0)
    }
    private fun refresh() {
        if (reports) {
            var token = syncToken; var reset = false
            var staged = if (token == null) linkedMapOf() else LinkedHashMap(snapshot)
            val root = parts("notes"); val seen = HashSet<String>()
            for (pages in 0 until 1000) {
                fun xml(text: String) = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                val body = ("<?xml version=\"1.0\"?><d:sync-collection xmlns:d=\"DAV:\"><d:sync-token>" + xml(token ?: "") +
                    "</d:sync-token><d:sync-level>infinite</d:sync-level><d:prop><d:resourcetype/><d:getetag/><d:getcontentlength/></d:prop></d:sync-collection>").toByteArray()
                val answer = send("REPORT", root, listOf("Depth" to "0", "Content-Type" to "application/xml; charset=utf-8"), body, true, WebDavXml.MAX_BYTES)
                if (answer.status == 403 && token != null && !reset) { token = null; staged = linkedMapOf(); reset = true; continue }
                if (answer.status in setOf(403, 405, 501)) { reports = false; break }
                if (answer.status != 207) unconfirmed("The WebDAV server", answer.status)
                val result = WebDavXml.listing(answer.bytes, sync = true)
                val next = result.syncToken?.takeIf { it.isNotEmpty() } ?: outside("The WebDAV server")
                var more = false
                for (row in result.rows) {
                    val raw = Regex("(?i)^(https?://[^/?#]+)?(/[^?#]*)$").matchEntire(row.href) ?: outside("The WebDAV server")
                    if (raw.groupValues[1].isNotEmpty() && raw.groupValues[1].lowercase() != origin) outside("The WebDAV server")
                    val at = WebDavPaths.segments(raw.groupValues[2])
                    if (at.size < root.size || at.take(root.size) != root) outside("The WebDAV server")
                    row.parts = at
                    if (row.status == 507 && at == root) { more = true; continue }
                    if (row.status == 404) {
                        if (at == root) outside("The WebDAV server")
                        staged.keys.filter { it.take(at.size) == at }.forEach { staged.remove(it) }; continue
                    }
                    if (row.status !in 200..299 || row.collection == null) outside("The WebDAV server")
                    if (at.size == root.size + 1 && at[root.size] in setOf("attachments", "audio", ".rapier-settings") && row.collection == false) outside("The WebDAV server")
                    if (row.collection == false && inSyncArea(at, root)) file(row)
                    staged[at] = row
                }
                if (more) { if (next == token || !seen.add(next)) outside("The WebDAV server"); token = next; continue }
                http.check(); snapshot = staged; syncToken = next; return
            }
            if (reports) throw Refusal("CURSOR", "The WebDAV server did not finish listing the folder.")
        }
        val staged = linkedMapOf<List<String>, WebDavXml.Row>(); val tags = linkedMapOf<String, Pair<String?, List<WebDavXml.Row>>>()
        val root = parts("notes")
        val parent = propfind(root, 1) ?: outside("The WebDAV server")
        if (parent.none { it.parts == root && it.collection == true }) outside("The WebDAV server")
        for (row in parent) staged[row.parts] = row
        fun scanSub(area: String) {
            val at = parts(area); val before = fallback[area]
            val child = staged[at] ?: return
            if (child.collection != true) outside("The WebDAV server")
            val tag = child.ctag
            val rows = if (tag != null && tag == before?.first) before.second else propfind(at, 1)
            val complete = rows ?: emptyList()
            for (row in complete) staged[row.parts] = row
            tags[area] = complete.firstOrNull { it.parts == at }?.ctag to complete
        }
        for (area in listOf("attachments", "audio", ".rapier-settings")) scanSub(area)
        val rapierRoot = root + ".rapier"
        if (staged[rapierRoot] != null) {
            if (staged[rapierRoot]?.collection != true) outside("The WebDAV server")
            for (row in propfind(rapierRoot, 1) ?: emptyList()) staged[row.parts] = row
            for (area in listOf(".rapier/history", ".rapier/removed")) scanSub(area)
        }
        for (row in staged.values) {
            if (row.collection == null) outside("The WebDAV server")
            if (row.collection == false && inSyncArea(row.parts, root)) file(row)
        }
        http.check(); snapshot = staged; fallback = tags
    }
    override fun list(area: String): List<PlainFile> {
        http.check(); poll.read(); http.check()
        val at = parts(area)
        return snapshot.values.filter { it.parts.size == at.size + 1 && it.parts.take(at.size) == at && it.collection == false }.map { file(it) }
    }
    override fun get(area: String, name: String): PlainRead? = read(area, name)?.first
    private fun read(area: String, name: String): Pair<PlainRead, String?>? {
        val answer = send("GET", parts(area) + plainName(name, "The WebDAV server"), max = PlainVerbs.MAX_BYTES)
        if (answer.status == 404) return null
        if (answer.status != 200) unconfirmed("The WebDAV server", answer.status)
        val etag = answer.header("etag")?.trim()?.takeIf { strong.matches(it) } ?: throw Refusal("ETAG", "The WebDAV server gave no strong ETag for this file; it cannot be changed safely.")
        return PlainRead(answer.bytes, etag) to answer.header("last-modified")
    }
    override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String =
        putAndRead(area, name, bytes, condition, beforeWrite).first
    override fun putAndRead(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): Pair<String, PlainRead?> {
        connect(area)
        val precondition = when (condition) { PlainCondition.IfAbsent -> "If-None-Match" to "*"; is PlainCondition.IfRev -> if (strong.matches(condition.rev)) "If-Match" to condition.rev else conflict() }
        beforeWrite()
        val answer = send("PUT", parts(area) + plainName(name, "The WebDAV server"), listOf(precondition, "Content-Type" to "text/markdown; charset=utf-8"), bytes)
        if (answer.status == 412) conflict()
        if (answer.status !in setOf(200, 201, 204)) unconfirmed("The WebDAV server", answer.status)
        answer.header("etag")?.trim()?.takeIf { strong.matches(it) }?.let { return it to null }
        val back = get(area, name) ?: conflict()
        if (!back.bytes.contentEquals(bytes)) conflict()
        return back.rev to back
    }
    override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit): Boolean {
        if (!strong.matches(ifRev)) conflict()
        connect()
        beforeWrite()
        val answer = send("DELETE", parts(area) + plainName(name, "The WebDAV server"), listOf("If-Match" to ifRev))
        if (answer.status == 404) return false
        if (answer.status == 412) conflict()
        if (answer.status !in setOf(200, 204)) unconfirmed("The WebDAV server", answer.status)
        return true
    }
    companion object { const val CHECK = ".rapier-plain-check" }
}

class S3PlainStore(endpoint: String, private val bucket: String, private val region: String, private val folder: String,
    private val key: () -> S3Key, exchange: Exchange, private val clock: () -> Instant = { Instant.now() }) : PlainStore {
    private val http = PlainHttp(exchange, "The bucket")
    override fun pause() = http.pause()
    override fun resume() = http.resume()
    private val poll = PlainPoll { refresh() }
    override fun beginPoll() = poll.begin()
    override fun close() = http.close()
    override fun <T> withAdmission(admission: () -> Unit, action: () -> T): T = http.withAdmission(admission, action)
    private val base: URI = URI(endpoint.trimEnd('/')).also { if (it.scheme != "https" || it.host == null || it.rawUserInfo != null || !(it.rawPath.isNullOrEmpty())) throw Refusal("CONFIG", "Enter the bucket's endpoint, starting with https://.") }
    private val virtualHost = Regex("s3(?:[.-][a-z0-9-]+)*\\.amazonaws\\.com(?:\\.cn)?").matches(base.host.lowercase()) && '.' !in bucket
    private val host = (if (virtualHost) "$bucket." else "") + base.host.lowercase() + if (base.port == -1 || base.port == 443) "" else ":${base.port}"
    private val etag = Regex("\"[^\"\\x00-\\x1f]{1,200}\"")
    @Volatile private var ready = false
    init { if (!Regex("[a-z0-9.-]{3,63}").matches(bucket) || !Regex("[a-z0-9-]{1,63}").matches(region)) throw Refusal("CONFIG", "Enter the bucket and its region (auto for Cloudflare R2).") }
    private fun prefix(area: String) = areaParts(folder, area).joinToString("/") + "/"
    private fun send(method: String, objectKey: String?, query: List<Pair<String, String>> = emptyList(), body: ByteArray? = null, extra: List<Pair<String, String>> = emptyList(), max: Long = 65536): PlainHttp.Answer {
        val path = (if (virtualHost) "/" else "/$bucket/") + (objectKey ?: "")
        val canonical = S3Sign.canonicalQuery(query)
        val hash = if (body != null) S3Sign.sha256(body) else S3Sign.EMPTY_SHA256
        http.check()
        val credential = key()
        val headers = mutableListOf("host" to host, "x-amz-date" to S3Sign.date(clock()), "x-amz-content-sha256" to hash) + extra +
            (if (body != null) listOf("content-type" to "text/markdown; charset=utf-8") else emptyList()) +
            (credential.sessionToken?.let { listOf("x-amz-security-token" to it) } ?: emptyList())
        val authorization = S3Sign.authorization(method, path, query, headers, hash, region, credential)
        val answer = http.send(method, "https://$host" + S3Sign.encodePath(path) + if (canonical.isEmpty()) "" else "?$canonical",
            headers.filter { it.first != "host" } + ("authorization" to authorization), body, max)
        if (answer.status == 403) throw Refusal("PERMISSION", "The bucket refused this key; give it read and write access to the folder.")
        return answer
    }
    private fun tagOf(answer: PlainHttp.Answer) = answer.header("etag")?.trim()?.takeIf { etag.matches(it) } ?: throw Refusal("ETAG", "The bucket gave no ETag; the file cannot be changed safely.")
    override fun connect() {
        if (ready) return
        val probe = prefix("notes") + CHECK + "-" + Durable.random()
        val first = send("PUT", probe, body = ByteArray(0), extra = listOf("if-none-match" to "*"))
        if (first.status !in setOf(200, 201)) unconfirmed("The bucket", first.status)
        val before = tagOf(first)
        for (header in listOf("if-none-match" to "*", "if-match" to "\"rapier-check-${Durable.random()}\"")) {
            if (send("PUT", probe, body = ByteArray(0), extra = listOf(header)).status != 412) throw Refusal("CONDITIONAL", "This bucket cannot sync safely. Nothing was written.")
        }
        val refused = send("DELETE", probe, extra = listOf("if-match" to "\"rapier-check-${Durable.random()}\""))
        val after = send("HEAD", probe)
        if (refused.status != 412 || after.status != 200 || tagOf(after) != before) throw Refusal("CONDITIONAL", "This storage cannot sync safely. Nothing was approved.")
        val removed = send("DELETE", probe, extra = listOf("if-match" to before))
        if (removed.status !in setOf(200, 204)) unconfirmed("The bucket", removed.status)
        ready = true
    }
    private var snapshot = emptyList<Pair<String, PlainFile>>()
    private fun refresh() {
        val prefix = prefix("notes"); val out = mutableListOf<Pair<String, PlainFile>>(); val seen = HashSet<String>(); var cursor: String? = null
        for (pages in 0 until 1000) {
            val query = mutableListOf("list-type" to "2", "encoding-type" to "url", "max-keys" to "1000", "prefix" to prefix)
            cursor?.let { query += "continuation-token" to it }
            val answer = send("GET", null, query, max = 4L * 1024 * 1024)
            if (answer.status == 404) throw Refusal("BUCKET", "The bucket was not found.")
            if (answer.status != 200) unconfirmed("The bucket", answer.status)
            val xml = S3Xml.read(String(answer.bytes, Charsets.UTF_8))
            val encoded = xml.scalar("EncodingType") == "url"
            fun decode(value: String?): String = try { if (encoded) URLDecoder.decode(value ?: "", "UTF-8") else value ?: "" } catch (_: Exception) { throw Refusal("RESPONSE", "The bucket listing has invalid keys.") }
            if (xml.scalar("Name", true) != bucket || decode(xml.scalar("Prefix", true)) != prefix) outside("The bucket")
            for (row in xml.children.filter { it.name == "Contents" }) {
                val full = decode(row.scalar("Key", true))
                if (!full.startsWith(prefix)) outside("The bucket")
                val name = full.substring(prefix.length)
                if (name.isEmpty() || name.endsWith('/')) continue
                val pieces = name.split('/')
                if (pieces.any { it == "." || it == ".." || it.any { c -> c == '\\' || c < ' ' || c == '\u007f' } }) outside("The bucket")
                val hiddenPiece = pieces.size == 3 && pieces[0] == ".rapier" && pieces[1] in setOf("history", "removed")
                if (!hiddenPiece && (pieces.size > 2 || (pieces.size == 2 && pieces[0] !in setOf("attachments", "audio") && pieces[0] != ".rapier-settings")) || pieces.any { it.isEmpty() }) continue
                pieces.forEach { plainName(it, "The bucket") }
                if (pieces.last() == CHECK || Regex("${Regex.escape(CHECK)}-[a-f0-9]{32}").matches(pieces.last())) continue
                if (!seen.add(name)) throw Refusal("LISTING", "The listing names one file twice.")
                val tag = row.scalar("ETag", true) ?: ""
                if (!etag.matches(tag)) throw Refusal("RESPONSE", "The listing has no ETag for a file.")
                out += name to PlainFile(pieces.last(), tag, size(row.scalar("Size", true)?.toLongOrNull(), "The bucket"))
            }
            when (xml.scalar("IsTruncated", true)) {
                "false" -> { http.check(); snapshot = out; return }
                "true" -> { val next = xml.scalar("NextContinuationToken"); if (next.isNullOrEmpty() || next == cursor) throw Refusal("CURSOR", "The bucket did not supply an advancing listing."); cursor = next }
                else -> throw Refusal("CURSOR", "The bucket did not say whether the listing is complete.")
            }
        }
        throw Refusal("TOO_LARGE", "The folder has too many files to list in one sync.")
    }
    override fun list(area: String): List<PlainFile> {
        http.check(); poll.read(); http.check()
        val prefix = if (area == "notes") "" else if (area in SyncProtocol.AREAS) "$area/" else outside("The bucket")
        return snapshot.filter { (name, _) -> name.startsWith(prefix) && !name.substring(prefix.length).contains('/') }.map { it.second }
    }
    override fun get(area: String, name: String): PlainRead? {
        val answer = send("GET", prefix(area) + plainName(name, "The bucket"), max = PlainVerbs.MAX_BYTES)
        if (answer.status == 404) return null
        if (answer.status != 200) unconfirmed("The bucket", answer.status)
        return PlainRead(answer.bytes, tagOf(answer))
    }
    override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String {
        connect()
        val header = when (condition) { PlainCondition.IfAbsent -> "if-none-match" to "*"; is PlainCondition.IfRev -> if (etag.matches(condition.rev)) "if-match" to condition.rev else conflict() }
        beforeWrite()
        val answer = send("PUT", prefix(area) + plainName(name, "The bucket"), body = bytes, extra = listOf(header))
        if (answer.status in setOf(404, 409, 412)) conflict()
        if (answer.status !in setOf(200, 201)) unconfirmed("The bucket", answer.status)
        return tagOf(answer)
    }
    override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit): Boolean {
        if (!etag.matches(ifRev)) conflict()
        connect()
        val at = prefix(area) + plainName(name, "The bucket")
        val head = send("HEAD", at)
        if (head.status == 404) return false
        if (head.status != 200) unconfirmed("The bucket", head.status)
        if (tagOf(head) != ifRev) conflict()
        beforeWrite()
        val answer = send("DELETE", at, extra = listOf("if-match" to ifRev))
        if (answer.status in setOf(404, 409, 412)) conflict()
        if (answer.status !in setOf(200, 204)) unconfirmed("The bucket", answer.status)
        return true
    }
    companion object {
        const val CHECK = ".rapier-plain-check"
        fun r2Endpoint(account: String, jurisdiction: String): String {
            if (!Regex("[a-f0-9]{32}").matches(account) || jurisdiction !in setOf("default", "eu", "fedramp")) throw Refusal("CONFIG", "Enter the Cloudflare account id.")
            return "https://$account." + (if (jurisdiction == "default") "" else "$jurisdiction.") + "r2.cloudflarestorage.com"
        }
    }
}

class OneDrivePlainStore(private val folder: String, private val bearer: () -> String, exchange: Exchange, private val approvedFolderId: String? = null) : CaseRenameStore {
    private val http = PlainHttp(exchange, "OneDrive")
    override fun pause() = http.pause()
    override fun resume() = http.resume()
    private val poll = PlainPoll { refresh() }
    override fun beginPoll() = poll.begin()
    override fun close() = http.close()
    override fun <T> withAdmission(admission: () -> Unit, action: () -> T): T = http.withAdmission(admission, action)
    private val drive = "https://graph.microsoft.com/v1.0/me/drive"
    private val fields = "id,name,size,file,folder,parentReference,eTag,remoteItem,deleted"
    private val revision = Regex("\"[\\x21\\x23-\\x7e]{0,254}\"|[A-Za-z0-9+/=_.{}!~:-]{1,256}")
    private fun requireRevision(value: String) {
        if (!revision.matches(value)) throw Refusal("CONDITIONAL", "A OneDrive change needs the file's exact revision.")
    }
    private val folders = HashMap<String, String>()
    private var driveId: String? = null
    @Volatile private var markerReadIdentity: Pair<String, String>? = null
    private fun item(id: String) = "$drive/items/" + component(id)
    private fun send(method: String, url: String, headers: List<Pair<String, String>> = emptyList(), body: ByteArray? = null, max: Long = 4L * 1024 * 1024): PlainHttp.Answer {
        http.check()
        val token = bearer()
        if (token.isEmpty() || token.any { it <= ' ' || it > '~' }) throw Refusal("AUTH", "Sign in to OneDrive again in Rapier Sync.")
        val answer = http.send(method, url, listOf("Authorization" to "Bearer $token") + headers, body, max)
        if (answer.status == 403) throw Refusal("PERMISSION", "OneDrive did not allow this folder.")
        if (answer.status >= 400 && answer.status !in setOf(404, 409, 410, 412)) unconfirmed("OneDrive", answer.status)
        return answer
    }
    private fun fileUrl(raw: String): String {
        val url = try { URI(raw) } catch (_: Exception) { outside("OneDrive") }
        if (url.scheme != "https" || url.port != -1 || url.rawUserInfo != null || url.rawFragment != null || url.host == null ||
            !(Regex("(?:[a-z0-9-]+\\.)+files\\.1drv\\.com").matches(url.host) || Regex("[a-z0-9-]+\\.sharepoint\\.com").matches(url.host) ||
                Regex("[a-z0-9-]+\\.microsoftpersonalcontent\\.com").matches(url.host))) outside("OneDrive")
        return url.toString()
    }
    private fun fileSend(method: String, rawUrl: String, headers: List<Pair<String, String>> = emptyList(), body: ByteArray? = null, max: Long = 4L * 1024 * 1024): PlainHttp.Answer {
        val url = fileUrl(rawUrl)
        try {
            return http.send(method, url, headers, body, max)
        } catch (error: Refusal) {
            if (error.code != "AUTH") throw error
            http.check()
            val token = bearer()
            if (token.isEmpty() || token.any { it <= ' ' || it > '~' }) throw Refusal("AUTH", "Sign in to OneDrive again in Rapier Sync.")
            return http.send(method, url, listOf("Authorization" to "Bearer $token") + headers, body, max)
        }
    }
    private fun uploadSession(parent: String, name: String, bytes: ByteArray): PlainHttp.Answer {
        val init = send("POST", byName(parent, name) + ":/createUploadSession", listOf("Content-Type" to "application/json"),
            JSONObject().put("item", JSONObject().put("@microsoft.graph.conflictBehavior", "fail")).toString().toByteArray(Charsets.UTF_8))
        if (init.status == 409 || init.status == 412) conflict()
        if (init.status != 200) unconfirmed("OneDrive", init.status)
        val uploadUrl = fileUrl(init.json().optString("uploadUrl"))
        var offset = 0
        while (offset < bytes.size) {
            val end = minOf(offset + SESSION_CHUNK_BYTES, bytes.size)
            val step = fileSend("PUT", uploadUrl, listOf("Content-Range" to "bytes $offset-${end - 1}/${bytes.size}"), bytes.copyOfRange(offset, end))
            if (step.status == 202) {
                val range = step.json().optJSONArray("nextExpectedRanges")?.optString(0) ?: ""
                val dash = range.indexOf("-")
                val prefix = if (dash > 0) range.substring(0, dash) else ""
                val next = prefix.toIntOrNull() ?: end
                if (next <= offset || next > bytes.size) unconfirmed("OneDrive", step.status)
                offset = next
            } else if (step.status == 200 || step.status == 201) {
                return step
            } else if (step.status == 409 || step.status == 412) {
                conflict()
            } else {
                unconfirmed("OneDrive", step.status)
            }
        }
        unconfirmed("OneDrive", 202)
    }
    private fun id(value: Any?): String = (value as? String)?.takeIf { SyncProtocol.ONEDRIVE_ID.matches(it) && it != "." && it != ".." } ?: throw Refusal("RESPONSE", "OneDrive returned an unreadable id.")
    private fun folderId(area: String): String = synchronized(folders) {
        folders[area]?.let { return it }
        var answer = send("GET", if (approvedFolderId == null) "$drive/special/approot?\$select=$fields" else item(id(approvedFolderId)) + "?\$select=$fields")
        if (answer.status != 200) unconfirmed("OneDrive", answer.status)
        val root = answer.json()
        if (!root.has("folder") || root.has("remoteItem") || root.has("deleted") || approvedFolderId != null && root.optString("id") != approvedFolderId) outside("OneDrive")
        var parent = id(root.opt("id"))
        val rootDrive = root.optJSONObject("parentReference")?.optString("driveId")
        if (driveId != null && rootDrive != driveId) outside("OneDrive")
        driveId = rootDrive
        val parts = if (approvedFolderId == null) areaParts(folder, area) else if (area == "notes") emptyList() else if (area in SyncProtocol.AREAS) area.split('/') else outside("OneDrive")
        for (name in parts) {
            val address = item(parent) + ":/" + component(name) + "?\$select=$fields"
            answer = send("GET", address)
            if (answer.status == 404) {
                answer = send("POST", item(parent) + "/children", listOf("Content-Type" to "application/json"),
                    JSONObject().put("name", name).put("folder", JSONObject()).put("@microsoft.graph.conflictBehavior", "fail").toString().toByteArray(Charsets.UTF_8))
                if (answer.status == 409) answer = send("GET", address)
            }
            if (answer.status !in setOf(200, 201)) unconfirmed("OneDrive", answer.status)
            val row = answer.json()
            if (!row.has("folder") || row.has("remoteItem") || row.has("deleted") || row.optJSONObject("parentReference")?.optString("id") != parent || row.optString("name") != name) outside("OneDrive")
            if (driveId != null && row.optJSONObject("parentReference")?.optString("driveId") != driveId) outside("OneDrive")
            parent = id(row.opt("id"))
        }
        parent.also { folders[area] = it }
    }
    override fun connect() { folderId("notes") }
    fun place(): String = folderId("notes")
    private fun row(value: JSONObject, parent: String): PlainFile {
        val tag = value.opt("eTag") as? String ?: outside("OneDrive")
        if (!value.has("file") || value.has("folder") || value.has("remoteItem") || value.has("deleted") || value.optJSONObject("parentReference")?.optString("id") != parent ||
            driveId != null && value.optJSONObject("parentReference")?.optString("driveId") != driveId ||
            !revision.matches(tag)) outside("OneDrive")
        return PlainFile(caseFileName(value.optString("name"), "OneDrive"), tag, size(value.opt("size"), "OneDrive"), id(value.opt("id")))
    }
    private fun byName(parent: String, name: String) = item(parent) + ":/" + component(plainName(name, "OneDrive"))
    private var deltaLink: String? = null
    private var snapshot = linkedMapOf<String, JSONObject>()
    private fun refresh() {
        val root = folderId("notes"); val first = item(root) + "/delta?\$select=$fields"
        val graphDelta = Regex("/v1\\.0/(?:me/drive|drives/[A-Za-z0-9_.!:-]{1,256})(?:/root|/items/[A-Za-z0-9_.!:%-]{1,256})?/delta(?:\\([^/]*\\))?", RegexOption.IGNORE_CASE)
        fun link(value: String): String {
            val next = URI(value); val expected = URI(first)
            if (next.scheme != "https" || next.rawAuthority != expected.rawAuthority || !graphDelta.matches(next.rawPath ?: "") || next.rawFragment != null || next.rawUserInfo != null) throw Refusal("CURSOR", "OneDrive's next page left the sync folder.")
            return value
        }
        var reset = false
        while (true) {
            val staged = if (deltaLink == null) linkedMapOf() else LinkedHashMap(snapshot)
            var address = deltaLink ?: first; val seen = HashSet<String>(); var retry = false
            for (pages in 0 until 1000) {
                if (!seen.add(address)) outside("OneDrive")
                val answer = send("GET", address)
                if (answer.status == 410 && !reset) { deltaLink = null; reset = true; retry = true; break }
                if (answer.status != 200) unconfirmed("OneDrive", answer.status)
                val page = answer.json(); val rows = page.optJSONArray("value") ?: outside("OneDrive")
                for (i in 0 until rows.length()) {
                    val value = rows.getJSONObject(i); val key = id(value.opt("id"))
                    if (value.has("deleted")) { if (key == root) outside("OneDrive"); staged.remove(key); continue }
                    if (key == root) { if (!value.has("folder")) outside("OneDrive"); continue }
                    val parent = id(value.optJSONObject("parentReference")?.opt("id"))
                    if (value.has("remoteItem")) outside("OneDrive")
                    caseFileName(value.optString("name"), "OneDrive")
                    if (!value.has("folder")) row(value, parent)
                    staged[key] = value
                }
                val next = page.optString("@odata.nextLink"); val delta = page.optString("@odata.deltaLink")
                if (next.isEmpty() == delta.isEmpty()) outside("OneDrive")
                if (next.isNotEmpty()) { address = link(next); continue }
                val saved = link(delta); http.check(); snapshot = staged; deltaLink = saved
                folders.keys.filter { it != "notes" }.forEach { folders.remove(it) }
                return
            }
            if (!retry) throw Refusal("CURSOR", "OneDrive did not finish listing the folder.")
        }
    }
    override fun list(area: String): List<PlainFile> {
        http.check(); poll.read(); http.check()
        val root = folderId("notes")
        val parent = if (area == "notes") root else {
            if (area !in SyncProtocol.AREAS) outside("OneDrive")
            var current = root
            for (part in area.split('/')) {
                val found = snapshot.values.filter { it.has("folder") && it.optString("name").equals(part, ignoreCase = true) && it.optJSONObject("parentReference")?.optString("id") == current }
                if (found.size > 1) outside("OneDrive")
                current = found.singleOrNull()?.optString("id") ?: return emptyList()
            }
            current.also { folders[area] = it }
        }
        val out = snapshot.values.filter { !it.has("folder") && it.optJSONObject("parentReference")?.optString("id") == parent }.map { row(it, parent) }
        if (out.map { it.name.lowercase() }.toSet().size != out.size) outside("OneDrive")
        return out
    }
    override fun writeMarkerRows(): List<PlainFile> {
        val proved = markerReadIdentity ?: outside("OneDrive")
        val parent = synchronized(folders) { folders["notes"] } ?: outside("OneDrive")
        if (proved.first != parent) outside("OneDrive")
        val answer = send("GET", byName(parent, SyncProtocol.PLAIN_MARKER) + "?\$select=$fields")
        if (answer.status == 404) return emptyList()
        if (answer.status != 200) unconfirmed("OneDrive", answer.status)
        val meta = answer.json(); val file = row(meta, parent)
        if (id(meta.opt("id")) != proved.second || file.name != SyncProtocol.PLAIN_MARKER || file.size != 33L) outside("OneDrive")
        return listOf(file)
    }
    override fun get(area: String, name: String): PlainRead? {
        val parent = folderId(area)
        val answer = send("GET", byName(parent, name) + "?\$select=$fields,@microsoft.graph.downloadUrl")
        if (answer.status == 404) return null
        if (answer.status != 200) unconfirmed("OneDrive", answer.status)
        val meta = answer.json(); val file = row(meta, parent)
        if (!file.name.equals(name, ignoreCase = true) || file.size > PlainVerbs.MAX_BYTES) throw Refusal("RESPONSE", "OneDrive returned another file or one too large.")
        checkSpelling(name, file.name)
        val markerId = if (area == "notes" && name == SyncProtocol.PLAIN_MARKER) id(meta.opt("id")) else null
        val content = fileSend("GET", meta.optString("@microsoft.graph.downloadUrl"), emptyList(), null, PlainVerbs.MAX_BYTES)
        if (content.status != 200 || content.bytes.size.toLong() != file.size) throw Refusal("UNCONFIRMED", "OneDrive did not supply the whole file; the next sync asks again.")
        if (markerId != null) markerReadIdentity = parent to markerId
        return PlainRead(content.bytes, file.rev, file.name, file.id)
    }
    override fun locate(area: String, id: String): PlainFile? {
        val address = item(this.id(id))
        val parent = folderId(area)
        if (driveId.isNullOrEmpty()) outside("OneDrive")
        val answer = send("GET", address + "?\$select=$fields")
        if (answer.status == 404) return null
        if (answer.status != 200) unconfirmed("OneDrive", answer.status)
        return row(answer.json(), parent)
    }
    override fun move(area: String, id: String, to: String, ifRev: String): PlainFile {
        requireRevision(ifRev)
        val parent = folderId(area)
        val answer = send("PATCH", item(id), listOf("Content-Type" to "application/json", "If-Match" to ifRev),
            JSONObject().put("name", to).toString().toByteArray(Charsets.UTF_8))
        if (answer.status in setOf(404, 409, 412)) conflict()
        if (answer.status != 200) unconfirmed("OneDrive", answer.status)
        return row(answer.json(), parent)
    }
    override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String {
        if (condition is PlainCondition.IfRev) requireRevision(condition.rev)
        val parent = folderId(area)
        beforeWrite()
        val answer = when (condition) {
            PlainCondition.IfAbsent -> if (bytes.size > SIMPLE_UPLOAD_LIMIT) uploadSession(parent, name, bytes) else send("PUT", byName(parent, name) + ":/content?" + query("@microsoft.graph.conflictBehavior" to "fail"), listOf("Content-Type" to "text/markdown"), bytes)
            is PlainCondition.IfRev -> send("PUT", byName(parent, name) + ":/content", listOf("Content-Type" to "text/markdown", "If-Match" to condition.rev), bytes).also { if (it.status == 404) conflict() }
        }
        if (answer.status == 409 || answer.status == 412) conflict()
        if (answer.status !in setOf(200, 201)) unconfirmed("OneDrive", answer.status)
        val file = row(answer.json(), parent)
        if (file.name != name || file.size != bytes.size.toLong()) throw Refusal("RESPONSE", "OneDrive's receipt names another file or size.")
        return file.rev
    }
    override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit): Boolean {
        requireRevision(ifRev)
        val parent = folderId(area)
        beforeWrite()
        val answer = send("DELETE", byName(parent, name), listOf("If-Match" to ifRev))
        if (answer.status == 404) return false
        if (answer.status == 409 || answer.status == 412) conflict()
        if (answer.status !in setOf(200, 204)) unconfirmed("OneDrive", answer.status)
        return true
    }
    companion object {
        private const val SIMPLE_UPLOAD_LIMIT = 4 * 1024 * 1024
        private const val SESSION_CHUNK_BYTES = 25 * 320 * 1024
    }
}

class DrivePlainStore(private val folder: String, private val bearer: () -> String, exchange: Exchange, private val approvedFolderId: String? = null) : PlainStore {
    private val http = PlainHttp(exchange, "Google Drive")
    override fun pause() = http.pause()
    override fun resume() = http.resume()
    private val poll = PlainPoll { refresh() }
    override fun beginPoll() = poll.begin()
    override fun close() = http.close()
    override fun <T> withAdmission(admission: () -> Unit, action: () -> T): T = http.withAdmission(admission, action)
    private val createOperation = ThreadLocal<PlainCreateOperation?>()
    override fun <T> withCreateOperation(operation: PlainCreateOperation?, action: () -> T): T {
        val previous = createOperation.get()
        if (operation == null) createOperation.remove() else createOperation.set(operation)
        return try { action() } finally {
            if (previous == null) createOperation.remove() else createOperation.set(previous)
        }
    }
    private val api = "https://www.googleapis.com"
    private val files = "$api/drive/v3/files"
    private val upload = "$api/upload/drive/v3/files"
    private val conditionalFiles = "$api/drive/v2/files"
    private val conditionalUpload = "$api/upload/drive/v2/files"
    private val folderType = "application/vnd.google-apps.folder"
    private val fields = "id,name,mimeType,parents,size,trashed,headRevisionId,version,appProperties"
    private val conditionalFields = "id,title,mimeType,parents(id),fileSize,labels(trashed),headRevisionId,version,etag"
    private val strongEtag = Regex("\"[^\"\\x00-\\x20\\x7f]{1,512}\"")
    private val revisionPattern = Regex("(?=.{1,256}$)[A-Za-z0-9_-]{1,256}:(?:0|[1-9][0-9]{0,19})")
    private val capability = Any()
    private var conditionalChecked = false
    private val folders = HashMap<String, String>()
    private class Row(val id: String, val name: String, val rev: String, val size: Long, val etag: String = "")
    private fun quote(value: String) = "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"
    private fun send(method: String, url: String, headers: List<Pair<String, String>> = emptyList(), body: ByteArray? = null, max: Long = 4L * 1024 * 1024): PlainHttp.Answer {
        http.check()
        val token = bearer()
        if (token.isEmpty() || token.any { it <= ' ' || it > '~' }) throw Refusal("AUTH", "Sign in to Google Drive again in Rapier Sync.")
        val answer = http.send(method, url, listOf("Authorization" to "Bearer $token") + headers, body, max)
        if (answer.status == 403) {
            val rate = try { answer.json().optJSONObject("error")?.optJSONArray("errors")?.let { e -> (0 until e.length()).any { e.getJSONObject(it).optString("reason") in setOf("rateLimitExceeded", "userRateLimitExceeded") } } == true } catch (_: Refusal) { false }
            throw if (rate) Refusal("RATE", "Google Drive is limiting requests; the notes are kept.") else Refusal("PERMISSION", "Google Drive did not allow this folder.")
        }
        if (answer.status >= 400 && answer.status !in setOf(400, 404, 409, 410, 412)) unconfirmed("Google Drive", answer.status)
        return answer
    }
    private fun id(value: Any?): String = (value as? String)?.takeIf { Regex("[A-Za-z0-9_-]{1,256}").matches(it) } ?: throw Refusal("RESPONSE", "Google Drive returned an unreadable id.")
    private fun revision(value: JSONObject): String {
        val version = (value.opt("version") as? String)?.takeIf { Regex("(?:0|[1-9][0-9]{0,19})").matches(it) }
            ?: throw Refusal("RESPONSE", "Google Drive returned an unreadable revision.")
        return (id(value.opt("id")) + ":" + version).also {
            if (!SyncProtocol.PLAIN_REVISION.matches(it)) throw Refusal("RESPONSE", "Google Drive returned an unreadable revision.")
        }
    }
    private fun conditional(): Nothing = throw Refusal("CONDITIONAL", "This storage cannot sync safely. Nothing was approved.")
    private fun search(q: String): List<JSONObject> {
        val out = mutableListOf<JSONObject>(); var token: String? = null
        for (pages in 0..1000) {
            val pairs = mutableListOf("q" to q, "spaces" to "drive", "corpora" to "user", "pageSize" to "1000", "fields" to "nextPageToken,incompleteSearch,files($fields)")
            token?.let { pairs += "pageToken" to it }
            val answer = send("GET", "$files?" + query(*pairs.toTypedArray()))
            if (answer.status != 200) unconfirmed("Google Drive", answer.status)
            val page = answer.json(); val rows = page.optJSONArray("files")
            if (rows == null || page.optBoolean("incompleteSearch", false)) throw Refusal("LISTING", "Google Drive did not finish searching the folder.")
            for (i in 0 until rows.length()) out += rows.getJSONObject(i)
            val next = page.optString("nextPageToken").takeIf { it.isNotEmpty() } ?: return out
            if (next == token) throw Refusal("CURSOR", "Google Drive did not supply an advancing page.")
            token = next
        }
        throw Refusal("TOO_LARGE", "The folder has too many files to list in one sync.")
    }
    private fun newId(): String {
        val answer = send("GET", "$files/generateIds?count=1&space=drive&type=files")
        val ids = if (answer.status == 200) answer.json().optJSONArray("ids") else null
        if (ids == null || ids.length() != 1) throw Refusal("RESPONSE", "Google Drive did not allocate a file id.")
        return id(ids.get(0))
    }
    private fun pathFolderId(parts: List<String>, create: Boolean): String = synchronized(folders) {
        var parent = folderId("notes", create)
        for (name in parts) {
            val q = "name = ${quote(name)} and ${quote(parent)} in parents and appProperties has { key='rapierPlain' and value='1' } and mimeType = '$folderType' and trashed = false"
            var found = search(q)
            if (found.isEmpty()) {
                if (!create) throw Refusal("MISSING_ROOT", "Google Drive did not keep the sync folder.")
                val made = send("POST", "$files?fields=" + component(fields), listOf("Content-Type" to "application/json"),
                    JSONObject().put("id", newId()).put("name", name).put("mimeType", folderType).put("parents", JSONArray().put(parent))
                        .put("appProperties", JSONObject().put("rapierPlain", "1")).toString().toByteArray(Charsets.UTF_8))
                if (made.status !in setOf(200, 409)) unconfirmed("Google Drive", made.status)
                found = search(q)
            }
            parent = id(found.filter { it.optString("mimeType") == folderType && !it.optBoolean("trashed", false) }.minByOrNull { it.optString("id") }?.opt("id")
                ?: throw Refusal("MISSING_ROOT", "Google Drive did not keep the sync folder."))
        }
        parent
    }
    private fun folderId(area: String, create: Boolean = true): String = synchronized(folders) {
        if (area !in SyncProtocol.AREAS) outside("Google Drive")
        folders[area]?.let { return it }
        if (area != "notes") return pathFolderId(area.split('/'), create).also { folders[area] = it }
        var parent = approvedFolderId?.let { id(it) } ?: "root"
        if (approvedFolderId != null) {
            val answer = send("GET", "$files/" + component(parent) + "?fields=" + component(fields))
            if (answer.status != 200) outside("Google Drive")
            val root = answer.json()
            if (root.optString("id") != parent || root.optString("mimeType") != folderType || root.optBoolean("trashed", false)) outside("Google Drive")
        }
        val parts = if (approvedFolderId == null) plainFolder(folder) else emptyList()
        for (name in parts) {
            val q = "name = ${quote(name)} and ${quote(parent)} in parents and appProperties has { key='rapierPlain' and value='1' } and mimeType = '$folderType' and trashed = false"
            var found = search(q)
            if (found.isEmpty()) {
                if (!create) throw Refusal("MISSING_ROOT", "Google Drive did not keep the sync folder.")
                val made = send("POST", "$files?fields=" + component(fields), listOf("Content-Type" to "application/json"),
                    JSONObject().put("id", newId()).put("name", name).put("mimeType", folderType).put("parents", JSONArray().put(parent))
                        .put("appProperties", JSONObject().put("rapierPlain", "1")).toString().toByteArray(Charsets.UTF_8))
                if (made.status !in setOf(200, 409)) unconfirmed("Google Drive", made.status)
                found = search(q)
            }
            parent = id(found.filter { it.optString("mimeType") == folderType && !it.optBoolean("trashed", false) }.minByOrNull { it.optString("id") }?.opt("id")
                ?: throw Refusal("MISSING_ROOT", "Google Drive did not keep the sync folder."))
        }
        parent.also { folders[area] = it }
    }
    override fun connect() = synchronized(capability) {
        http.check()
        if (conditionalChecked) return@synchronized
        val parent = folderId("notes"); val id = newId(); val name = ".rapier-plain-check-" + java.util.UUID.randomUUID()
        val original = byteArrayOf(0, 13, 10); val changed = byteArrayOf(-1, 10, 0)
        val created = row(resumable(JSONObject().put("id", id).put("name", name).put("mimeType", "application/octet-stream").put("parents", JSONArray().put(parent)), original), parent)
        if (created == null || created.id != id || created.name != name || created.size != original.size.toLong()) conditional()
        val first = conditioned(created, parent); val second = replace(first, changed, parent)
        for ((url, body, type) in listOf(
            Triple("$conditionalUpload/" + component(id) + "?uploadType=media", original, "application/octet-stream"),
            Triple("$conditionalFiles/" + component(id), JSONObject().put("labels", JSONObject().put("trashed", true)).toString().toByteArray(Charsets.UTF_8), "application/json")
        )) {
            if (send("PUT", url, listOf("Content-Type" to type, "If-Match" to first.etag), body).status != 412) conditional()
        }
        val proof = conditioned(second, parent)
        val kept = send("GET", "$files/" + component(id) + "?alt=media", max = changed.size.toLong())
        if (proof.etag != second.etag || kept.status != 200 || !kept.bytes.contentEquals(changed)) conditional()
        trash(proof, parent)
        http.check(); conditionalChecked = true
    }
    fun place(): String = folderId("notes")
    private fun row(value: JSONObject, parent: String): Row? {
        val parents = value.optJSONArray("parents")
        if (value.optString("mimeType") == folderType || value.optBoolean("trashed", false) || parents == null || (0 until parents.length()).none { parents.optString(it) == parent }) outside("Google Drive")
        if (value.optString("headRevisionId").isEmpty()) return null
        return Row(id(value.opt("id")), plainName(value.optString("name"), "Google Drive"), revision(value), size(value.optString("size").toLongOrNull() ?: value.opt("size"), "Google Drive"))
    }
    private fun named(area: String, name: String, create: Boolean = true): Row? {
        val parent = folderId(area, create)
        val rows = search("${quote(parent)} in parents and trashed = false and name = ${quote(plainName(name, "Google Drive"))}").mapNotNull { row(it, parent) }.filter { it.name == name }
        if (rows.size > 1) throw Refusal("LISTING", "Google Drive has two files with this name; rename one to sync it.")
        return rows.firstOrNull()
    }
    private fun createTarget(area: String, name: String): Pair<PlainCreateOperation, DriveCreate>? {
        val operation = createOperation.get()?.takeIf { it.area == area && it.name == name } ?: return null
        val saved = operation.readDriveCreate()
        val parent = folderId(area, saved == null)
        val target = saved ?: operation.reserveDriveCreate(parent) { newId() }
        if (target.parent != parent) throw Refusal("AUTHORITY", "The connected storage changed. The original files are kept.")
        if (area != "notes") {
            val expectedParent = if (area.contains('/')) pathFolderId(area.split('/').dropLast(1), false) else folderId("notes", false)
            val answer = send("GET", "$files/" + component(parent) + "?fields=" + component(fields))
            if (answer.status != 200) outside("Google Drive")
            val value = answer.json(); val parents = value.optJSONArray("parents")
            if (value.optString("id") != parent || value.optString("mimeType") != folderType || value.optBoolean("trashed", false) ||
                parents == null || (0 until parents.length()).none { parents.optString(it) == expectedParent }) outside("Google Drive")
        }
        return operation to target
    }
    private fun getCreated(area: String, name: String, operation: PlainCreateOperation, target: DriveCreate): PlainRead? {
        fun siblings(): List<JSONObject> = search("${quote(target.parent)} in parents and trashed = false and name = ${quote(name)}")
        fun unique(rows: List<JSONObject>) {
            if (rows.size != 1 || rows.single().optString("id") != target.id || rows.single().optString("name") != name)
                throw Refusal("CONFLICT", "Google Drive has another file with this name; both originals are kept.")
        }
        repeat(3) {
            val before = siblings()
            val answer = send("GET", "$files/" + component(target.id) + "?fields=" + component(fields))
            if (answer.status == 404) {
                if (!operation.attempted && before.isNotEmpty()) throw Refusal("CONFLICT", "The file changed since it was read; nothing was replaced.")
                return null
            }
            if (answer.status != 200) unconfirmed("Google Drive", answer.status)
            val found = row(answer.json(), target.parent) ?: outside("Google Drive")
            if (found.id != target.id || found.name != name) outside("Google Drive")
            if (!operation.attempted) throw Refusal("CONFLICT", "The file changed since it was read; nothing was replaced.")
            unique(before)
            if (found.size > PlainVerbs.MAX_BYTES) throw Refusal("TOO_LARGE", "The file is larger than this sync reads.")
            val body = send("GET", "$files/" + component(target.id) + "?alt=media", max = PlainVerbs.MAX_BYTES)
            if (body.status != 404) {
                if (body.status != 200) unconfirmed("Google Drive", body.status)
                val after = send("GET", "$files/" + component(target.id) + "?fields=" + component(fields))
                if (after.status == 404) return null
                if (after.status != 200) unconfirmed("Google Drive", after.status)
                val current = row(after.json(), target.parent) ?: outside("Google Drive")
                if (current.id != target.id || current.name != name) outside("Google Drive")
                unique(siblings())
                if (current.rev == found.rev && current.size == found.size && body.bytes.size.toLong() == found.size)
                    return PlainRead(body.bytes, found.rev)
            }
        }
        throw Refusal("BUSY", "The file kept changing while it was read; the next sync reads it again.")
    }
    override fun markers(): List<PlainRead> {
        val parent = folderId("notes")
        val found = search("${quote(parent)} in parents and trashed = false and name = ${quote(SyncProtocol.PLAIN_MARKER)}")
            .map { row(it, parent) ?: outside("Google Drive") }
        if (found.map { it.id }.toSet().size != found.size || found.any { it.name != SyncProtocol.PLAIN_MARKER }) outside("Google Drive")
        return found.map { marker ->
            if (marker.size != 33L) outside("Google Drive")
            val body = send("GET", "$files/" + component(marker.id) + "?alt=media", max = 33)
            if (body.status != 200 || body.bytes.size != 33) outside("Google Drive")
            val after = send("GET", "$files/" + component(marker.id) + "?fields=" + component(fields))
            if (after.status != 200) outside("Google Drive")
            val current = row(after.json(), parent) ?: outside("Google Drive")
            if (current.id != marker.id || current.name != marker.name || current.rev != marker.rev || current.size != marker.size) outside("Google Drive")
            PlainRead(body.bytes, marker.rev)
        }
    }
    override fun writeMarkerRows(): List<PlainFile> {
        val parent = synchronized(folders) { folders["notes"] } ?: outside("Google Drive")
        val q = "${quote(parent)} in parents and trashed = false and name = ${quote(SyncProtocol.PLAIN_MARKER)}"
        val answer = send("GET", "$files?" + query("q" to q, "spaces" to "drive", "corpora" to "user",
            "pageSize" to "1000", "fields" to "nextPageToken,incompleteSearch,files($fields)"))
        if (answer.status != 200) unconfirmed("Google Drive", answer.status)
        val page = answer.json(); val values = page.optJSONArray("files") ?: outside("Google Drive")
        val next = if (page.has("nextPageToken")) page.opt("nextPageToken") as? String ?: outside("Google Drive") else ""
        if (next.isNotEmpty() || page.has("incompleteSearch") && page.opt("incompleteSearch") != false || values.length() > 1000) outside("Google Drive")
        val found = (0 until values.length()).map { row(values.optJSONObject(it) ?: outside("Google Drive"), parent) ?: outside("Google Drive") }
        if (found.map { it.id }.toSet().size != found.size || found.any { it.name != SyncProtocol.PLAIN_MARKER || it.size != 33L }) outside("Google Drive")
        return found.map { PlainFile(it.name, it.rev, it.size) }
    }
    override fun markerRows(): List<PlainFile> {
        http.check(); poll.read(); http.check()
        val parent = folders["notes"] ?: outside("Google Drive")
        return snapshot[parent].orEmpty().values.filter { it.optString("name") == SyncProtocol.PLAIN_MARKER }
            .map { row(it, parent) ?: outside("Google Drive") }
            .map { PlainFile(it.name, it.rev, it.size) }
    }
    private fun conditionalRow(value: JSONObject, parent: String, trashed: Boolean = false): Row {
        val parents = value.optJSONArray("parents")
        if (value.optString("mimeType") == folderType || value.optJSONObject("labels")?.opt("trashed") != trashed || parents == null ||
            (0 until parents.length()).none { parents.optJSONObject(it)?.optString("id") == parent } || value.optString("headRevisionId").isEmpty()) outside("Google Drive")
        val etag = (value.opt("etag") as? String)?.takeIf { strongEtag.matches(it) } ?: conditional()
        return Row(id(value.opt("id")), plainName(value.optString("title"), "Google Drive"), revision(value), size(value.optString("fileSize").toLongOrNull() ?: value.opt("fileSize"), "Google Drive"), etag)
    }
    private fun conditioned(found: Row, parent: String): Row {
        val answer = send("GET", "$conditionalFiles/" + component(found.id) + "?fields=" + component(conditionalFields))
        if (answer.status == 404) conflict()
        if (answer.status != 200) unconfirmed("Google Drive", answer.status)
        val current = conditionalRow(answer.json(), parent)
        if (current.id != found.id || current.name != found.name || current.rev != found.rev || current.size != found.size) conflict()
        return current
    }
    private fun replace(found: Row, bytes: ByteArray, parent: String): Row {
        val answer = send("PUT", "$conditionalUpload/" + component(found.id) + "?uploadType=media&fields=" + component(conditionalFields),
            listOf("Content-Type" to "application/octet-stream", "If-Match" to found.etag), bytes)
        if (answer.status in setOf(404, 409, 412)) conflict()
        if (answer.status != 200) unconfirmed("Google Drive", answer.status)
        val made = conditionalRow(answer.json(), parent)
        if (made.id != found.id || made.name != found.name || made.size != bytes.size.toLong() || made.rev == found.rev || made.etag == found.etag)
            throw Refusal("RESPONSE", "Google Drive's receipt names another file or size.")
        return made
    }
    private fun trash(found: Row, parent: String) {
        val answer = send("PUT", "$conditionalFiles/" + component(found.id) + "?fields=" + component(conditionalFields),
            listOf("Content-Type" to "application/json", "If-Match" to found.etag), JSONObject().put("labels", JSONObject().put("trashed", true)).toString().toByteArray(Charsets.UTF_8))
        if (answer.status in setOf(404, 409, 412)) conflict()
        if (answer.status != 200) unconfirmed("Google Drive", answer.status)
        val removed = conditionalRow(answer.json(), parent, true)
        if (removed.id != found.id || removed.name != found.name || removed.size != found.size || removed.rev == found.rev || removed.etag == found.etag)
            throw Refusal("RESPONSE", "Google Drive's receipt names another file or size.")
    }
    private fun resumable(entry: JSONObject, bytes: ByteArray): JSONObject {
        val type = entry.getString("mimeType")
        var answer = send("POST", "$upload?uploadType=resumable&fields=" + component(fields), listOf("Content-Type" to "application/json", "X-Upload-Content-Type" to type,
            "X-Upload-Content-Length" to bytes.size.toString()), entry.toString().toByteArray(Charsets.UTF_8))
        if (answer.status == 409) conflict()
        if (answer.status != 200) unconfirmed("Google Drive", answer.status)
        val session = URI(answer.header("location") ?: outside("Google Drive"))
        if (session.scheme != "https" || session.host != "www.googleapis.com" || session.port != -1 || !session.rawPath.startsWith("/upload/drive/v3/files") ||
            !(session.rawQuery ?: "").split('&').contains("uploadType=resumable") || !(session.rawQuery ?: "").contains("upload_id=")) outside("Google Drive")
        var offset = 0
        do {
            val end = minOf(offset + CHUNK, bytes.size)
            answer = send("PUT", session.toString(), listOf("Content-Type" to type,
                "Content-Range" to if (bytes.isEmpty()) "bytes */0" else "bytes $offset-${end - 1}/${bytes.size}"), bytes.copyOfRange(offset, end), 4L * 1024 * 1024)
            when (answer.status) {
                308 -> {
                    val next = Regex("bytes=0-(\\d+)").matchEntire(answer.header("range") ?: "")?.groupValues?.get(1)?.toInt()?.plus(1) ?: 0
                    if (next <= offset) throw Refusal("UNCONFIRMED", "Google Drive did not advance the upload; the note is kept.")
                    offset = next
                }
                200, 201 -> offset = bytes.size
                else -> throw Refusal("UNCONFIRMED", "Google Drive did not confirm the upload; the note is kept.")
            }
        } while (offset < bytes.size)
        if (answer.status !in setOf(200, 201)) throw Refusal("UNCONFIRMED", "Google Drive did not confirm the upload; the note is kept.")
        return answer.json()
    }
    private var changeToken: String? = null
    private var snapshot = linkedMapOf<String, LinkedHashMap<String, JSONObject>>()
    private fun children(parent: String) = LinkedHashMap(search("${quote(parent)} in parents and trashed = false").associateBy { id(it.opt("id")) })
    private fun plainChild(rows: Map<String, JSONObject>, name: String): String? =
        rows.values.filter { it.optString("mimeType") == folderType && it.optString("name") == name && it.optJSONObject("appProperties")?.optString("rapierPlain") == "1" }
            .minByOrNull { it.optString("id") }?.let { id(it.opt("id")) }
    private fun areas(root: String, rows: Map<String, JSONObject>): Map<String, String> = listOf("attachments", "audio", ".rapier-settings").mapNotNull { area ->
        plainChild(rows, area)?.let { area to it }
    }.toMap()
    private fun refresh() {
        val root = folderId("notes"); var reset = false
        while (true) {
            var token = changeToken
            val staged = LinkedHashMap<String, LinkedHashMap<String, JSONObject>>()
            if (token == null) {
                val answer = send("GET", "$api/drive/v3/changes/startPageToken")
                if (answer.status != 200) unconfirmed("Google Drive", answer.status)
                token = answer.json().optString("startPageToken").takeIf { it.isNotEmpty() } ?: outside("Google Drive")
                val identity = send("GET", "$files/" + component(root) + "?fields=id,mimeType,trashed")
                if (identity.status == 404) throw Refusal("MISSING_ROOT", "The connected Google Drive folder is missing.")
                if (identity.status != 200) unconfirmed("Google Drive", identity.status)
                val bound = identity.json()
                if (bound.optString("id") != root || bound.optString("mimeType") != folderType || bound.optBoolean("trashed", false)) outside("Google Drive")
                staged[root] = children(root)
                for (child in areas(root, staged.getValue(root)).values) staged[child] = children(child)
                plainChild(staged.getValue(root), ".rapier")?.let { rapierId ->
                    staged[rapierId] = children(rapierId)
                    for (sub in listOf("history", "removed")) plainChild(staged.getValue(rapierId), sub)?.let { staged[it] = children(it) }
                }
            } else snapshot.forEach { (parent, rows) -> staged[parent] = LinkedHashMap(rows) }
            val seen = HashSet<String>(); var retry = false
            for (pages in 0 until 1000) {
                if (!seen.add(token!!)) outside("Google Drive")
                val answer = send("GET", "$api/drive/v3/changes?" + query("pageToken" to token, "pageSize" to "1000", "includeRemoved" to "true", "fields" to "nextPageToken,newStartPageToken,changes(changeType,fileId,removed,file($fields))"))
                val invalid = answer.status == 410 || answer.status == 400 && run {
                    val errors = answer.json().optJSONObject("error")?.optJSONArray("errors")
                    errors != null && (0 until errors.length()).any { errors.getJSONObject(it).let { e -> e.optString("location") == "pageToken" && e.optString("reason") in setOf("invalid", "invalidPageToken") } }
                }
                if (invalid && !reset) { changeToken = null; reset = true; retry = true; break }
                if (answer.status != 200) unconfirmed("Google Drive", answer.status)
                val page = answer.json(); val changes = page.optJSONArray("changes") ?: outside("Google Drive")
                for (i in 0 until changes.length()) {
                    val change = changes.getJSONObject(i)
                    if (change.has("changeType") && change.optString("changeType") != "file") continue
                    val key = id(change.opt("fileId")); val removed = change.opt("removed") as? Boolean ?: outside("Google Drive")
                    if (removed) { if (key == root) outside("Google Drive"); staged.values.forEach { it.remove(key) }; continue }
                    val value = change.optJSONObject("file") ?: throw Refusal("LISTING", "Google Drive returned an incomplete change.")
                    if (id(value.opt("id")) != key) outside("Google Drive")
                    if (key == root && value.optBoolean("trashed", false)) outside("Google Drive")
                    val parents = value.optJSONArray("parents") ?: outside("Google Drive")
                    for ((parent, rows) in staged) {
                        rows.remove(key)
                        if (!value.optBoolean("trashed", false) && (0 until parents.length()).any { parents.optString(it) == parent }) rows[key] = value
                    }
                }
                val next = page.optString("nextPageToken"); val saved = page.optString("newStartPageToken")
                if (next.isNotEmpty()) { if (saved.isNotEmpty()) outside("Google Drive"); token = next; continue }
                if (saved.isEmpty()) outside("Google Drive")
                val selected = LinkedHashMap(areas(root, staged.getValue(root)))
                val rapierId = plainChild(staged.getValue(root), ".rapier")
                if (rapierId != null) {
                    if (!staged.containsKey(rapierId)) staged[rapierId] = children(rapierId)
                    for (sub in listOf("history", "removed")) plainChild(staged.getValue(rapierId), sub)?.let { selected[".rapier/$sub"] = it }
                }
                for (child in selected.values) if (!staged.containsKey(child)) staged[child] = children(child)
                val keepIds = HashSet(selected.values).apply { add(root); if (rapierId != null) add(rapierId) }
                staged.keys.filter { it !in keepIds }.forEach { staged.remove(it) }
                for ((parent, rows) in staged) for (value in rows.values) if (value.optString("mimeType") != folderType) row(value, parent)
                http.check(); snapshot = staged; changeToken = saved
                folders.keys.filter { it != "notes" }.forEach { folders.remove(it) }; folders.putAll(selected)
                return
            }
            if (!retry) throw Refusal("CURSOR", "Google Drive did not finish listing the folder.")
        }
    }
    override fun list(area: String): List<PlainFile> {
        http.check(); poll.read(); http.check()
        if (area !in SyncProtocol.AREAS) outside("Google Drive")
        val parent = folders[area] ?: return emptyList()
        val rows = snapshot[parent].orEmpty().values.filter { it.optString("mimeType") != folderType && it.optString("name") != SyncProtocol.PLAIN_MARKER }.mapNotNull { row(it, parent) }
        if (rows.map { it.name }.toSet().size != rows.size) throw Refusal("LISTING", "Google Drive listed one file twice.")
        return rows.map { PlainFile(it.name, it.rev, it.size) }
    }
    override fun get(area: String, name: String): PlainRead? {
        createTarget(area, name)?.let { (operation, target) -> return getCreated(area, name, operation, target) }
        repeat(3) {
            val found = named(area, name) ?: return null
            if (found.size > PlainVerbs.MAX_BYTES) throw Refusal("TOO_LARGE", "The file is larger than this sync reads.")
            val answer = send("GET", "$files/" + component(found.id) + "?alt=media", max = PlainVerbs.MAX_BYTES)
            if (answer.status != 404) {
                if (answer.status != 200) unconfirmed("Google Drive", answer.status)
                val after = named(area, name)
                if (after?.id == found.id && after.rev == found.rev && answer.bytes.size.toLong() == found.size) return PlainRead(answer.bytes, found.rev)
            }
        }
        throw Refusal("BUSY", "The file kept changing while it was read; the next sync reads it again.")
    }
    override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String {
        plainName(name, "Google Drive"); http.check()
        if (bytes.size > PlainVerbs.MAX_BYTES) throw Refusal("TOO_LARGE", "The file is larger than this sync reads.")
        when (condition) {
            PlainCondition.IfAbsent -> {
                connect()
                val parent = folderId(area); val target = createTarget(area, name)?.second; val found = named(area, name)
                if (found != null) conflict()
                val id = target?.id ?: newId()
                beforeWrite()
                val made = resumable(JSONObject().put("id", id).put("name", name).put("mimeType", "text/markdown").put("parents", JSONArray().put(parent)), bytes)
                val twins = search("${quote(parent)} in parents and trashed = false and name = ${quote(name)}").filter { it.optString("name") == name }
                if (twins.size > 1) conflict()
                if (twins.singleOrNull()?.optString("id") != id) throw Refusal("UNCONFIRMED", "Google Drive did not confirm the created file; the original is kept.")
                val mine = row(made, parent)
                if (mine == null || mine.id != id || mine.name != name || mine.size != bytes.size.toLong()) throw Refusal("RESPONSE", "Google Drive's receipt names another file or size.")
                return mine.rev
            }
            is PlainCondition.IfRev -> {
                if (!revisionPattern.matches(condition.rev)) conditional()
                val parent = folderId(area, false); val found = named(area, name, false)
                if (found == null || found.rev != condition.rev) conflict()
                connect(); http.check()
                val bound = conditioned(found, parent)
                beforeWrite()
                return replace(bound, bytes, parent).rev
            }
        }
    }
    override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit): Boolean {
        plainName(name, "Google Drive"); http.check()
        if (!revisionPattern.matches(ifRev)) conditional()
        val parent = folderId(area, false); val found = named(area, name, false) ?: return false
        if (found.rev != ifRev) conflict()
        connect(); http.check()
        val bound = conditioned(found, parent)
        beforeWrite()
        trash(bound, parent)
        return true
    }
    companion object { const val CHUNK = 8 * 1024 * 1024 }
}
