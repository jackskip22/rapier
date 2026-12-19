package app.rapier.sync

import java.io.ByteArrayOutputStream
import java.net.URLEncoder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class AccessPlainStore(private val resource: String, private val account: AccessAccount, private val exchange: Exchange) : PlainStore {
    companion object {
        const val FILE_BYTES = 16L * 1024 * 1024
        const val SOURCE_BYTES = 2L * 1024 * 1024
        const val FILES = 4096
        private const val PAGES = 1000
        private val ETAG = Regex("\"[^\"\\x00-\\x1f]{1,200}\"")
    }
    private val lifecycle = Any()
    private var epoch = 0L; private var paused = false; private var closed = false
    private val parent = ThreadLocal<(() -> Unit)?>()
    private val poll = PlainPoll { rows = scan() }
    @Volatile private var rows: List<Pair<String, PlainFile>> = emptyList()
    init { require(AccessProtocol.origin(resource) == resource) }

    override fun pause() { synchronized(lifecycle) { paused = true; epoch++ }; exchange.abort(); account.pause() }
    override fun resume() = synchronized(lifecycle) { if (closed) stopped(); account.resume(); paused = false }
    override fun close() { synchronized(lifecycle) { closed = true }; pause() }
    override fun beginPoll() = poll.begin()
    override fun <T> withAdmission(admission: () -> Unit, action: () -> T): T {
        val previous = parent.get(); val check = { previous?.invoke(); admission() }; check(); parent.set(check)
        return try { action().also { check() } } finally { if (previous == null) parent.remove() else parent.set(previous) }
    }
    private fun stopped(): Nothing = throw Refusal("PAUSED", "Workspace Sync is paused.")
    private fun protocol(): Nothing = throw Refusal("RESPONSE", "The complete workspace answer was not confirmed.")
    private fun admitted(): () -> Unit = synchronized(lifecycle) {
        val at = epoch; val outer = parent.get(); val credential = account.admission()
        val check = { outer?.invoke(); credential(); synchronized(lifecycle) { if (closed || paused || at != epoch) stopped() } }
        check(); check
    }

    private class Answer(val status: Int, val headers: Map<String, String>, val bytes: ByteArray) {
        fun header(name: String): String? = headers.entries.firstOrNull { it.key.equals(name, true) }?.value
    }
    private fun <T> run(action: (String, () -> Unit) -> T): T {
        val check = admitted()
        val token = account.bearer(resource); check()
        val drained = CountDownLatch(1)
        val removeDrain = account.onDrain { if (!drained.await(60, TimeUnit.SECONDS)) throw Refusal("CREDENTIAL", "Workspace requests have not drained; revocation has not started.") }
        val cancel = account.onPause { exchange.abort() }
        try { return action(token, check).also { check() } } finally { cancel(); drained.countDown(); removeDrain() }
    }
    private fun request(token: String, check: () -> Unit, method: String, query: String, headers: List<Pair<String, String>> = emptyList(),
        body: ByteArray? = null, max: Long = FILE_BYTES): Answer {
        check()
        if (token.isEmpty() || token.length > 16384 || token.any { it <= ' ' || it > '~' } || method !in setOf("GET", "HEAD", "PUT", "DELETE") ||
            headers.any { it.first !in setOf("Content-Type", "If-Match", "If-None-Match") })
            throw Refusal("AUTHORITY", "The workspace request is outside the sync contract.")
        val timer = Executors.newSingleThreadScheduledExecutor(); val deadline = timer.schedule({ exchange.abort() }, 30, TimeUnit.SECONDS)
        try {
            val sink = ByteArrayOutputStream()
            val response = try { exchange.send(Exchange.Request(method, "$resource/workspace/files?$query", listOf("Authorization" to "Bearer $token") + headers, null, body, check), sink, max) }
            catch (e: Refusal) { throw e } catch (_: Exception) { throw Refusal("NETWORK", "The workspace did not confirm the request; files are kept.") }
            val answer = Answer(response.status, response.headers, sink.toByteArray())
            if (answer.status in 300..399) throw Refusal("REDIRECT", "The workspace address changed; no redirect was followed.")
            if (answer.header("Content-Encoding")?.let { it != "identity" } == true || answer.header("Content-Range") != null || answer.bytes.size > max) protocol()
            if (answer.status == 401) throw Refusal("AUTH", "Sign in to your workspace again.")
            if (answer.status == 403) throw Refusal("AUTH", "Your workspace refused this sign-in.")
            if (answer.status == 429) throw Refusal("HTTP", "Your workspace reached today's allowance; notes are kept.")
            if (answer.status >= 500) throw Refusal("HTTP", "Your workspace is not answering for now; notes are kept.")
            return answer
        } finally { deadline.cancel(false); timer.shutdownNow() }
    }
    private fun prefix(area: String) = when (area) {
        "notes" -> "notes/"; "attachments" -> "notes/attachments/"; "audio" -> "notes/audio/"
        ".rapier-settings" -> "notes/.rapier-settings/"
        ".rapier/history" -> "notes/.rapier/history/"; ".rapier/removed" -> "notes/.rapier/removed/"
        else -> throw Refusal("AUTHORITY", "This folder is outside workspace notes.")
    }
    private fun path(area: String, name: String): String {
        if (area == "notes" && name == SyncProtocol.PLAIN_MARKER) return prefix(area) + name
        try { SyncProtocol.plainName(area, name) } catch (_: ProtocolRefusal) { throw Refusal("AUTHORITY", "Choose a valid note, attachment or recording name.") }
        if (name.startsWith('.') && !(area == "notes" && name == ".rapier-settings.json")) throw Refusal("AUTHORITY", "This file is outside workspace notes.")
        return prefix(area) + name
    }
    private fun query(vararg pairs: Pair<String, String>) = pairs.joinToString("&") { (k, v) -> k + "=" + URLEncoder.encode(v, "UTF-8") }
    private fun etag(value: String?): String = value?.trim()?.takeIf { ETAG.matches(it) } ?: throw Refusal("RESPONSE", "Your workspace gave no ETag; the file cannot be changed safely.")
    private fun unconfirmed(status: Int): Nothing = throw Refusal("HTTP", "Your workspace did not confirm the change (HTTP $status); the note is kept.")

    private fun scan(): List<Pair<String, PlainFile>> = run { token, check ->
        val out = ArrayList<Pair<String, PlainFile>>(); val seen = HashSet<String>(); var cursor: String? = null; var userFiles = 0
        for (pages in 0 until PAGES) {
            val answer = request(token, check, "GET", query("prefix" to "notes/", *listOfNotNull(cursor?.let { "cursor" to it }).toTypedArray()), max = 4L * 1024 * 1024)
            if (answer.status != 200) unconfirmed(answer.status)
            val page = AccessProtocol.json(answer.bytes, 4L * 1024 * 1024); val files = page.optJSONArray("files") ?: protocol()
            for (i in 0 until files.length()) {
                val row = files.optJSONObject(i) ?: protocol(); val full = row.opt("path") as? String ?: protocol()
                if (!full.startsWith("notes/")) throw Refusal("AUTHORITY", "The listing names a file outside notes.")
                val relative = full.removePrefix("notes/")
                if (!seen.add(relative)) throw Refusal("RESPONSE", "The listing names one file twice.")
                val size = (row.opt("bytes") as? Number)?.toString()?.toLongOrNull() ?: protocol()
                val tag = row.opt("etag") as? String ?: protocol()
                if (size !in 0..FILE_BYTES) protocol()
                val area = when {
                    relative.startsWith("attachments/") -> "attachments"; relative.startsWith("audio/") -> "audio"
                    relative.startsWith(".rapier-settings/") -> ".rapier-settings"
                    relative.startsWith(".rapier/history/") -> ".rapier/history"; relative.startsWith(".rapier/removed/") -> ".rapier/removed"
                    else -> "notes"
                }
                val name = if (area == "notes") relative else relative.removePrefix("$area/")
                if (name.isEmpty() || name.contains('/')) continue
                if (!(area == "notes" && name == SyncProtocol.PLAIN_MARKER)) {
                    if (name.startsWith('.') && !(area == "notes" && name == ".rapier-settings.json")) continue
                    try { SyncProtocol.plainName(area, name) } catch (_: ProtocolRefusal) { continue }
                }
                out += area to PlainFile(name, etag("\"$tag\""), size)
                if (name != SyncProtocol.PLAIN_MARKER && ++userFiles > FILES) throw Refusal("TOO_LARGE", "The folder has too many files to list in one sync.")
            }
            if (page.opt("complete") == true) return@run out
            val next = page.opt("cursor") as? String
            if (next.isNullOrEmpty() || next == cursor || next.length > 4096) throw Refusal("RESPONSE", "Your workspace did not supply an advancing listing.")
            cursor = next
        }
        throw Refusal("TOO_LARGE", "The folder has too many files to list in one sync.")
    }

    override fun connect() { poll.begin(); poll.read() }
    override fun list(area: String): List<PlainFile> { prefix(area); poll.read(); return rows.filter { it.first == area && it.second.name != SyncProtocol.PLAIN_MARKER }.map { it.second } }
    override fun markerRows(): List<PlainFile> { poll.read(); return rows.filter { it.first == "notes" && it.second.name == SyncProtocol.PLAIN_MARKER }.map { it.second } }

    override fun get(area: String, name: String): PlainRead? {
        val path = path(area, name); val max = if (area == "notes") SOURCE_BYTES else FILE_BYTES
        return run { token, check ->
            val answer = request(token, check, "GET", query("path" to path), max = max)
            if (answer.status == 404) null else {
                if (answer.status != 200) unconfirmed(answer.status)
                PlainRead(answer.bytes, etag(answer.header("ETag")))
            }
        }
    }

    override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String =
        putAndRead(area, name, bytes, condition, beforeWrite).first

    override fun putAndRead(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): Pair<String, PlainRead?> {
        val path = path(area, name); val max = if (area == "notes") SOURCE_BYTES else FILE_BYTES; val exact = bytes.copyOf()
        if (exact.size > max) throw Refusal("TOO_LARGE", "The file exceeds the workspace allowance.")
        val written = when (condition) { PlainCondition.IfAbsent -> "If-None-Match" to "*"; is PlainCondition.IfRev -> "If-Match" to etag(condition.rev) }
        return run { token, check ->
            val type = "Content-Type" to if (area == "notes") "text/markdown; charset=utf-8" else "application/octet-stream"
            beforeWrite()
            val answer = request(token, check, "PUT", query("path" to path), listOf(type, written), exact, 4096)
            if (answer.status == 409 || answer.status == 412) throw PlainConflict()
            if (answer.status != 200) unconfirmed(answer.status)
            val revision = etag(answer.header("ETag"))
            val readback = request(token, check, "GET", query("path" to path), listOf("If-Match" to revision), max = max)
            if (readback.status != 200 || etag(readback.header("ETag")) != revision || !readback.bytes.contentEquals(exact))
                throw Refusal("VERIFY", "The workspace readback did not match; local files are kept.")
            revision to PlainRead(readback.bytes, revision)
        }
    }

    override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit): Boolean {
        val path = path(area, name)
        if (area !in setOf("notes", ".rapier-settings", ".rapier/history", ".rapier/removed")) throw Refusal("DELETE_UNAVAILABLE", "Your workspace keeps attachments and audio; remove them in your account.")
        val expected = etag(ifRev)
        return run { token, check ->
            beforeWrite()
            val answer = request(token, check, "DELETE", query("path" to path), listOf("If-Match" to expected), max = 4096)
            when (answer.status) {
                204 -> true
                404 -> false
                412 -> throw PlainConflict()
                else -> unconfirmed(answer.status)
            }
        }
    }
}
