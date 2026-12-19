package app.rapier.sync

import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.net.URI
import java.net.URLDecoder
import java.nio.file.Files
import org.json.JSONArray
import org.json.JSONObject

private const val CF_RESOURCE = "https://rapier-sync.witness.workers.dev"
private const val CF_WORKSPACE = "12345678-1234-1234-1234-123456789abc"
private val CF_MARKER = "a".repeat(32)
private val CF_DESTINATION = "b".repeat(32)
private fun deltaYes(value: Boolean, message: String) { if (!value) throw AssertionError(message) }
private fun deltaRefusal(code: String, message: String, action: () -> Unit): Refusal {
    val error = runCatching(action).exceptionOrNull()
    deltaYes(error is Refusal && error.code == code, message + ": expected " + code + ", got " + error)
    return error as Refusal
}
private fun deltaQuery(url: String): Map<String, String> = (URI(url).rawQuery ?: "").split('&').filter { it.isNotEmpty() }.associate {
    val parts = it.split('=', limit = 2)
    URLDecoder.decode(parts[0], "UTF-8") to URLDecoder.decode(parts.getOrElse(1) { "" }, "UTF-8")
}
private data class DeltaAnswer(val status: Int, val bytes: ByteArray = ByteArray(0), val headers: Map<String, String> = emptyMap())
private class DeltaRemote : Exchange {
    data class FileRow(val bytes: ByteArray, val size: Long, val tag: String)
    val files = LinkedHashMap<String, FileRow>()
    val changes = ArrayList<Pair<Long, JSONObject>>()
    val requests = ArrayList<Exchange.Request>()
    val answers = ArrayList<DeltaAnswer>()
    var seq = 0L
    var pageSize = 1000
    var expiredBefore = 0L
    var responseWorkspace = CF_WORKSPACE
    var includeWorkspaceHeader = true
    var rejectPut: String? = null
    var listOverride: ((Map<String, String>) -> DeltaAnswer?)? = null
    var listCalls = 0
    init { put("Notes/.rapier-sync", (CF_MARKER + "\n").toByteArray()) }
    fun put(path: String, bytes: ByteArray, size: Long = bytes.size.toLong()) {
        val row = FileRow(bytes.copyOf(), size, "r" + ++seq)
        files[path] = row; changes += seq to upsert(path, row)
    }
    fun remove(path: String) {
        if (files.remove(path) != null) changes += ++seq to JSONObject().put("path", path).put("deleted", true)
    }
    private fun upsert(path: String, row: FileRow) = JSONObject().put("path", path).put("bytes", row.size).put("etag", row.tag)
    fun page(rows: List<JSONObject>, complete: Boolean, sequence: Long = seq, cursor: String? = null): DeltaAnswer =
        DeltaAnswer(200, JSONObject().put("files", JSONArray(rows)).put("complete", complete).put("seq", sequence)
            .also { if (cursor != null) it.put("cursor", cursor) }.toString().toByteArray())
    fun unchanged(sequence: Long = seq, body: ByteArray = ByteArray(0)) = DeltaAnswer(204, body, mapOf("X-Rapier-Sequence" to sequence.toString()))
    private fun list(fields: Map<String, String>): DeltaAnswer {
        listCalls++
        listOverride?.invoke(fields)?.let { return it }
        val prefix = fields.getValue("prefix")
        val since = fields["since"]?.toLong()
        if (since != null && since > seq) return DeltaAnswer(400, "{\"error\":\"invalid_sequence\"}".toByteArray())
        if (since != null && since < expiredBefore) return DeltaAnswer(410)
        val rows = if (since == null) files.entries.filter { it.key.startsWith(prefix) }.sortedBy { it.key }.map { upsert(it.key, it.value) }
            else changes.filter { it.first > since && it.second.getString("path").startsWith(prefix) }.map { it.second }
        var offset = 0
        fields["cursor"]?.let {
            val value = JSONArray(it)
            if (value.getString(0) != prefix || value.getLong(1) != (since ?: -1L) || value.getLong(3) != seq) return DeltaAnswer(409)
            offset = value.getInt(2)
        }
        if (since != null && rows.isEmpty()) return unchanged()
        val selected = rows.drop(offset).take(pageSize)
        val complete = offset + selected.size == rows.size
        val cursor = if (complete) null else JSONArray().put(prefix).put(since ?: -1L).put(offset + selected.size).put(seq).toString()
        return page(selected, complete, cursor = cursor)
    }
    override fun abort() {}
    override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
        requests += request
        val uri = URI(request.url)
        deltaYes(uri.scheme + "://" + uri.authority == CF_RESOURCE, "AS604_CF_FIXED_ENDPOINT")
        deltaYes(request.headers.toMap()["Authorization"] == "Bearer fixture", "AS604_CF_NATIVE_BEARER")
        val fields = deltaQuery(request.url)
        val answer = if (uri.path == "/health") DeltaAnswer(200, JSONObject().put("ok", true).put("service", "rapier-cloudflare-sync")
            .put("version", "3").put("storage", "sqlite").put("workspaceId", responseWorkspace).toString().toByteArray())
        else {
            deltaYes(uri.path == "/workspace/files" && request.headers.toMap()["X-Rapier-Workspace"] == CF_WORKSPACE, "AS604_CF_WORKSPACE_HEADER")
            if (fields.containsKey("prefix")) list(fields) else {
                val path = fields.getValue("path")
                val old = files[path]
                when (request.method) {
                    "GET" -> if (old == null) DeltaAnswer(404) else if (request.headers.toMap()["If-Match"]?.let { it != "\"" + old.tag + "\"" } == true)
                        DeltaAnswer(412) else DeltaAnswer(200, old.bytes, mapOf("ETag" to "\"" + old.tag + "\""))
                    "PUT" -> {
                        val body = request.bodyBytes!!
                        if (path == rejectPut) DeltaAnswer(413)
                        else if (request.headers.toMap()["If-None-Match"] == "*" && old != null ||
                            request.headers.toMap()["If-Match"]?.let { old == null || it != "\"" + old.tag + "\"" } == true) DeltaAnswer(412)
                        else { put(path, body); DeltaAnswer(200, headers = mapOf("ETag" to "\"" + files.getValue(path).tag + "\"")) }
                    }
                    "DELETE" -> if (old == null) DeltaAnswer(404) else if (request.headers.toMap()["If-Match"] != "\"" + old.tag + "\"") DeltaAnswer(412)
                        else { remove(path); DeltaAnswer(204) }
                    else -> error("unexpected request")
                }
            }
        }
        answers += answer
        if (answer.bytes.size > maxBytes) throw Refusal("SIZE", "fixture response exceeded admitted bytes")
        sink.write(answer.bytes)
        val identity = if (includeWorkspaceHeader) mapOf("X-Rapier-Workspace" to responseWorkspace) else emptyMap()
        return Exchange.Response(answer.status, answer.headers + identity, answer.bytes.size.toLong())
    }
}

fun cloudflareDeltaCases(work: File): JSONObject {
    work.mkdirs()
    val cells = JSONArray()
    fun cell(name: String, action: (File) -> Unit) {
        val root = File(work, name).apply { mkdirs() }
        action(root); cells.put(name)
    }
    fun store(remote: DeltaRemote, file: File, durability: FileDurability = Durable.JVM) = CloudflarePlainStore(
        CF_RESOURCE, "Notes", CF_WORKSPACE, { "fixture" }, remote, cache = CloudflarePlainStore.Cache(file, CF_DESTINATION, CF_MARKER, durability))
    fun list(store: CloudflarePlainStore) = store.list("notes").map { it.name }.toSet()
    cell("fullPagesThenDurableQuietSequence") { root ->
        val remote = DeltaRemote().apply {
            pageSize = 2; put("Notes/One.md", byteArrayOf(1)); put("Notes/Two.md", byteArrayOf(2))
            put("Notes/attachments/pic.png", byteArrayOf(3))
        }
        val cache = File(root, "cache")
        val first = store(remote, cache)
        first.beginPoll()
        PlainMarkers.Guard(CF_MARKER).check(first)
        deltaYes(list(first) == setOf("One.md", "Two.md") && first.list("attachments").single().name == "pic.png", "AS604_CF_COMPLETE_ROWS")
        deltaYes(remote.listCalls == 2 && cache.isFile, "AS604_CF_COMPLETE_CACHE")
        first.close()
        remote.requests.clear(); remote.answers.clear(); remote.listCalls = 0
        val reopened = store(remote, cache); val marker = PlainMarkers.Guard(CF_MARKER)
        reopened.beginPoll(); marker.check(reopened)
        deltaYes(list(reopened) == setOf("One.md", "Two.md") && reopened.list("audio").isEmpty(), "AS604_CF_REOPEN_ROWS")
        deltaYes(remote.requests.size == 2 && deltaQuery(remote.requests[0].url)["path"] == "Notes/.rapier-sync" &&
            deltaQuery(remote.requests[1].url)["since"] == remote.seq.toString(), "AS604_CF_COLD_MARKER_BEFORE_CACHED_DELTA")
        remote.requests.clear(); remote.answers.clear()
        reopened.beginPoll(); marker.check(reopened)
        list(reopened); reopened.list("attachments"); reopened.list("audio")
        deltaYes(remote.requests.size == 1 && remote.answers.single().status == 204 && remote.answers.single().bytes.isEmpty(), "AS604_CF_QUIET_ONE_EMPTY_REQUEST")
        reopened.close()
    }
    cell("orderedChangesAndMarkerRevision") { root ->
        val remote = DeltaRemote().apply { put("Notes/Old.md", byteArrayOf(1)); put("Notes/Gone.md", byteArrayOf(9)) }
        val target = store(remote, File(root, "cache")); val guard = PlainMarkers.Guard(CF_MARKER)
        target.beginPoll(); guard.check(target); list(target)
        remote.pageSize = 1; remote.remove("Notes/Gone.md")
        remote.put("Notes/Old.md", byteArrayOf(2)); remote.remove("Notes/Old.md"); remote.put("Notes/Old.md", byteArrayOf(3, 4))
        remote.put("Notes/.rapier-sync", (CF_MARKER + "\n").toByteArray())
        remote.requests.clear()
        target.beginPoll(); guard.check(target)
        deltaYes(target.list("notes").single().let { it.name == "Old.md" && it.size == 2L }, "AS604_CF_ORDERED_CHANGE_ROWS")
        val calls = remote.requests
        deltaYes(calls.count { deltaQuery(it.url).containsKey("prefix") } == 5 &&
            calls.last().let { deltaQuery(it.url)["path"] == "Notes/.rapier-sync" }, "AS604_CF_CHANGED_MARKER_BODY")
        target.close()
    }
    cell("markerChangeAndDeletionHoldBeforeUserReads") { root ->
        for (missing in listOf(false, true)) {
            val remote = DeltaRemote().apply { put("Notes/Old.md", byteArrayOf(1)) }
            val target = store(remote, File(root, if (missing) "missing" else "changed")); val guard = PlainMarkers.Guard(CF_MARKER)
            target.beginPoll(); guard.check(target); list(target)
            if (missing) remote.remove("Notes/.rapier-sync") else remote.put("Notes/.rapier-sync", ("c".repeat(32) + "\n").toByteArray())
            remote.requests.clear(); target.beginPoll()
            deltaRefusal("AUTHORITY", "AS604_CF_MARKER_DELTA_HOLDS") { guard.check(target) }
            deltaYes(remote.requests.all { deltaQuery(it.url).let { fields -> fields.containsKey("prefix") || fields["path"] == "Notes/.rapier-sync" } },
                "AS604_CF_MARKER_DELTA_BEFORE_USER_READ")
            target.close()
        }
    }
    cell("latePageMarkerNeverPublishesOrDispatches") { root ->
        for (missing in listOf(false, true)) {
            val home = File(root, if (missing) "missing" else "replaced").apply { mkdirs() }
            val remote = DeltaRemote().apply { put("Notes/Old.md", byteArrayOf(1)) }
            val places = PlainDestinations(File(home, "places"))
            val destination = places.approve("cloudflare", "c".repeat(32), "Notes", true, true, CF_MARKER)
            val cache = File(home, "cache")
            val target = CloudflarePlainStore(CF_RESOURCE, "Notes", CF_WORKSPACE, { "fixture" }, remote,
                cache = CloudflarePlainStore.Cache(cache, destination, CF_MARKER))
            val verbs = PlainVerbs(places) { target }
            verbs.resume()
            deltaYes(verbs.list(destination, "notes").map { it.name } == listOf("Old.md"), "AS604_CF_LATE_MARKER_INITIAL_ROWS")
            val original = cache.readBytes(); val before = remote.seq
            val beforeFiles = LinkedHashMap(remote.files)
            val body = "# Kept local\n".toByteArray()
            val box = PlainOutbox(File(home, "outbox")); val id = "e".repeat(32); val batch = "d".repeat(32)
            box.stage(id, destination, "notes", "Queued.md", "put", body.size.toLong(), SyncPolicy.digest(body), true, null,
                batch, 0, 1, emptyList(), ByteArrayInputStream(body)) {}
            box.commitBatch(destination, batch, listOf(id))
            remote.pageSize = 1
            remote.put("Notes/New.md", byteArrayOf(2))
            if (missing) remote.remove("Notes/.rapier-sync")
            else remote.put("Notes/.rapier-sync", ("c".repeat(32) + "\n").toByteArray())
            remote.requests.clear(); remote.answers.clear(); verbs.resume()
            deltaRefusal("AUTHORITY", "AS604_CF_LATE_MARKER_REFUSES") { verbs.list(destination, "notes") }
            val pages = remote.answers.filter { it.status == 200 && runCatching { JSONObject(String(it.bytes)).has("files") }.getOrDefault(false) }
            deltaYes(pages.size == 2 && !JSONObject(String(pages[0].bytes)).getBoolean("complete") &&
                JSONObject(String(pages[0].bytes)).getJSONArray("files").getJSONObject(0).getString("path") == "Notes/New.md" &&
                JSONObject(String(pages[1].bytes)).getJSONArray("files").getJSONObject(0).getString("path") == "Notes/.rapier-sync",
                "AS604_CF_MARKER_FAILURE_IS_LATER_PAGE")
            deltaYes(cache.readBytes().contentEquals(original), "AS604_CF_LATE_MARKER_CACHE_UNCHANGED")
            val result = box.drain(verbs, { true })
            deltaYes(result.verified == 0 && result.held == 1 && box.rows(destination).single().let { it.state == "held" && it.code == "AUTHORITY" },
                "AS604_CF_LATE_MARKER_HOLDS_COURIER")
            deltaYes(remote.requests.none { it.method in setOf("PUT", "DELETE") } &&
                remote.requests.all { deltaQuery(it.url).let { fields -> fields.containsKey("prefix") || fields["path"] == "Notes/.rapier-sync" } },
                "AS604_CF_LATE_MARKER_NO_USER_IO")
            deltaYes(box.readBody(destination, id).body.readBytes().contentEquals(body) && cache.readBytes().contentEquals(original),
                "AS604_CF_LATE_MARKER_EXACT_ORIGINALS")
            remote.files.clear(); remote.files.putAll(beforeFiles); remote.seq = before
            remote.changes.removeAll { it.first > before }; remote.requests.clear(); verbs.resume()
            deltaYes(verbs.list(destination, "notes").map { it.name } == listOf("Old.md") &&
                remote.requests.filter { deltaQuery(it.url).containsKey("prefix") }.single().let { deltaQuery(it.url)["since"] == before.toString() } &&
                cache.readBytes().contentEquals(original), "AS604_CF_LATE_MARKER_ROWS_AND_SEQUENCE_UNCHANGED")
            verbs.close()
        }
    }
    cell("bodyless204RequiresWorkspaceAndSequence") { root ->
        for (variant in listOf("missingWorkspace", "wrongWorkspace", "missingSequence", "backwardSequence")) {
            val remote = DeltaRemote().apply { put("Notes/Old.md", byteArrayOf(1)) }
            val cache = File(root, variant); val target = store(remote, cache); val guard = PlainMarkers.Guard(CF_MARKER)
            target.beginPoll(); guard.check(target); list(target)
            val original = cache.readBytes(); val before = remote.seq
            remote.requests.clear(); remote.answers.clear()
            when (variant) {
                "missingWorkspace" -> remote.includeWorkspaceHeader = false
                "wrongWorkspace" -> remote.responseWorkspace = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
                "missingSequence" -> remote.listOverride = { DeltaAnswer(204) }
                "backwardSequence" -> remote.listOverride = { remote.unchanged(before - 1) }
            }
            target.beginPoll()
            val identity = variant.endsWith("Workspace")
            deltaRefusal(if (identity) "AUTHORITY" else "RESPONSE",
                if (identity) "AS604_CF_204_WORKSPACE_REQUIRED_" + variant else "AS604_CF_204_SEQUENCE_REQUIRED_" + variant) { guard.check(target) }
            deltaYes(remote.requests.size == 1 && remote.answers.single().let { it.status == 204 && it.bytes.isEmpty() } &&
                cache.readBytes().contentEquals(original), "AS604_CF_204_REJECTED_CACHE_UNCHANGED_" + variant)
            remote.includeWorkspaceHeader = true; remote.responseWorkspace = CF_WORKSPACE; remote.listOverride = null
            remote.requests.clear(); target.beginPoll(); guard.beginPass(); guard.check(target)
            deltaYes(list(target) == setOf("Old.md") && remote.requests.single().let { deltaQuery(it.url)["since"] == before.toString() } &&
                cache.readBytes().contentEquals(original), "AS604_CF_204_REJECTED_ROWS_SEQUENCE_UNCHANGED_" + variant)
            target.close()
        }
    }
    cell("invalidatedPartialPassKeepsAcceptedCache") { root ->
        val remote = DeltaRemote().apply { put("Notes/Old.md", byteArrayOf(1)) }
        val cache = File(root, "cache"); val target = store(remote, cache)
        target.beginPoll(); list(target)
        val original = cache.readBytes(); val before = remote.seq
        remote.put("Notes/New.md", byteArrayOf(2)); remote.pageSize = 1
        remote.listOverride = { fields -> if (fields["cursor"] == null)
            remote.page(listOf(JSONObject().put("path", "Notes/Old.md").put("deleted", true)), false, cursor = "invalidated")
            else DeltaAnswer(409) }
        target.beginPoll()
        deltaRefusal("RESPONSE", "AS604_CF_PARTIAL_PASS_REFUSES") { list(target) }
        deltaYes(cache.readBytes().contentEquals(original), "AS604_CF_PARTIAL_PASS_RETAINS_CACHE")
        remote.listOverride = null; remote.requests.clear()
        target.beginPoll()
        deltaYes(list(target) == setOf("Old.md", "New.md") && deltaQuery(remote.requests.first().url)["since"] == before.toString(), "AS604_CF_PARTIAL_PASS_RETAINS_SEQUENCE")
        target.close()
    }
    cell("expiredSequenceRescansFutureSequenceHolds") { root ->
        val remote = DeltaRemote().apply { put("Notes/Old.md", byteArrayOf(1)) }
        val cache = File(root, "cache"); val target = store(remote, cache)
        target.beginPoll(); list(target)
        val before = remote.seq
        remote.put("Notes/New.md", byteArrayOf(2)); remote.expiredBefore = before + 1; remote.pageSize = 1; remote.requests.clear()
        target.beginPoll()
        deltaYes(list(target) == setOf("Old.md", "New.md"), "AS604_CF_EXPIRED_FULL_ROWS")
        val queries = remote.requests.map { deltaQuery(it.url) }
        deltaYes(queries.first()["since"] == before.toString() && queries.drop(1).all { !it.containsKey("since") }, "AS604_CF_EXPIRED_FULL_RESCAN")
        val original = cache.readBytes(); remote.requests.clear()
        remote.listOverride = { DeltaAnswer(400, "{\"error\":\"invalid_sequence\"}".toByteArray()) }
        target.beginPoll()
        deltaRefusal("AUTHORITY", "AS604_CF_FUTURE_HOLDS") { list(target) }
        deltaYes(remote.requests.size == 1 && cache.readBytes().contentEquals(original), "AS604_CF_FUTURE_NO_FALLBACK")
        target.close()
    }
    cell("malformedPagesNeverPublish") { root ->
        val variants = listOf<Pair<String, (DeltaRemote, Map<String, String>) -> DeltaAnswer>>(
            "body204" to { remote, _ -> remote.unchanged(body = byteArrayOf(1)) },
            "missingSequence204" to { _, _ -> DeltaAnswer(204) },
            "backwardSequence204" to { remote, _ -> remote.unchanged(remote.seq - 1) },
            "missingSequence200" to { _, _ -> DeltaAnswer(200, "{\"files\":[],\"complete\":true}".toByteArray()) },
            "oversizedPage" to { remote, _ -> remote.page(List(1001) { JSONObject().put("path", "Notes/N" + it + ".md").put("bytes", 0).put("etag", "e" + it) }, true) },
            "repeatedCursor" to { remote, _ -> remote.page(listOf(JSONObject().put("path", "Notes/Old.md").put("bytes", 1).put("etag", "other")), false, cursor = "same") },
            "changedPageSequence" to { remote, fields -> remote.page(listOf(JSONObject().put("path", "Notes/Old.md").put("bytes", 1).put("etag", "other")),
                fields["cursor"] != null, remote.seq + if (fields["cursor"] == null) 0 else 1, if (fields["cursor"] == null) "next" else null) }
        )
        for ((name, answer) in variants) {
            val remote = DeltaRemote().apply { put("Notes/Old.md", byteArrayOf(1)) }
            val cache = File(root, name); val target = store(remote, cache)
            target.beginPoll(); list(target); val original = cache.readBytes()
            remote.listOverride = { answer(remote, it) }; target.beginPoll()
            deltaRefusal("RESPONSE", "AS604_CF_MALFORMED_" + name) { list(target) }
            deltaYes(cache.readBytes().contentEquals(original), "AS604_CF_MALFORMED_RETAINS_" + name)
            target.close()
        }
    }
    cell("cacheBindingBeforeCredentialOrNetwork") { root ->
        val remote = DeltaRemote().apply { put("Notes/Old.md", byteArrayOf(1)) }
        val cache = File(root, "cache"); val target = store(remote, cache)
        target.beginPoll(); list(target); target.close()
        val original = cache.readBytes(); val calls = remote.requests.size; var credentials = 0
        data class Binding(val endpoint: String = CF_RESOURCE, val folder: String = "Notes", val workspace: String = CF_WORKSPACE,
            val destination: String = CF_DESTINATION, val marker: String = CF_MARKER)
        for (binding in listOf(Binding(endpoint = "https://other.example"), Binding(folder = "Other"),
            Binding(workspace = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"), Binding(destination = "c".repeat(32)), Binding(marker = "d".repeat(32)))) {
            deltaRefusal("AUTHORITY", "AS604_CF_CACHE_AUTHORITY") {
                CloudflarePlainStore(binding.endpoint, binding.folder, binding.workspace, { credentials++; "fixture" }, remote,
                    cache = CloudflarePlainStore.Cache(cache, binding.destination, binding.marker))
            }
        }
        deltaYes(credentials == 0 && remote.requests.size == calls && cache.readBytes().contentEquals(original), "AS604_CF_CACHE_AUTHORITY_BEFORE_NETWORK")
        cache.writeBytes(original.also { it[it.lastIndex] = (it.last().toInt() xor 1).toByte() })
        deltaRefusal("STORAGE", "AS604_CF_CACHE_CHECKSUM") { store(remote, cache) }
    }
    cell("failedDurableCacheCannotAdvanceMemory") { root ->
        val remote = DeltaRemote().apply { put("Notes/Old.md", byteArrayOf(1)) }
        val cache = File(root, "cache"); val first = store(remote, cache)
        first.beginPoll(); list(first); first.close()
        val original = cache.readBytes(); val before = remote.seq
        remote.put("Notes/New.md", byteArrayOf(2))
        var drop = true
        val durability = FileDurability { directory ->
            if (drop && directory == cache.parentFile) Durable.JVM.write(cache, original)
            Durable.JVM.syncDirectory(directory)
        }
        val target = store(remote, cache, durability)
        target.beginPoll()
        deltaRefusal("STORAGE", "AS604_CF_CACHE_READBACK") { list(target) }
        deltaYes(cache.readBytes().contentEquals(original), "AS604_CF_CACHE_READBACK_RETAINS")
        drop = false; remote.requests.clear(); target.beginPoll()
        deltaYes(list(target) == setOf("Old.md", "New.md") && deltaQuery(remote.requests.first().url)["since"] == before.toString(), "AS604_CF_CACHE_NOT_ADVANCED_ON_DROP")
        target.close()
        val failed = store(remote, cache, FileDurability { throw IOException("fixture cache directory barrier") })
        remote.put("Notes/Third.md", byteArrayOf(3)); failed.beginPoll()
        deltaRefusal("STORAGE", "AS604_CF_CACHE_BARRIER") { list(failed) }
        failed.close()
    }
    cell("explicitForgetClearsOnlyThisCustodyCache") { root ->
        val custody = "c".repeat(32)
        val file = File(root, "cloudflare-plain-cache-" + custody + "-" + CF_DESTINATION)
        val remote = DeltaRemote(); val target = store(remote, file)
        target.beginPoll(); list(target); target.close()
        val other = File(root, "cloudflare-plain-cache-" + "d".repeat(32) + "-" + CF_DESTINATION)
        other.writeBytes(file.readBytes())
        val slots = HashMap<String, CredentialSlot>()
        fun slot(name: String): CredentialSlot = slots.getOrPut(name) { object : CredentialSlot {
            override val monitor = Any()
            override fun read(): ByteArray? = null
            override fun write(bytes: ByteArray) { throw AssertionError("unexpected issuance") }
            override fun remove() {}
        } }
        var providerCalls = 0
        val token = object : CloudflareTokenPost {
            override fun post(endpoint: String, form: String): ByteArray { providerCalls++; throw AssertionError("unexpected credential request") }
        }
        val outcome = NativeCloudflare.forgetPlain(root, custody, ::slot, token, Durable.JVM)
        deltaYes(outcome.localRemoved && !file.exists() && other.isFile && providerCalls == 0, "AS604_CF_FORGET_CLEARS_CACHE")
    }
    cell("workspaceReplacementNeverUsesRetainedRows") { root ->
        val remote = DeltaRemote().apply { put("Notes/Old.md", byteArrayOf(1)) }
        val cache = File(root, "cache"); val target = store(remote, cache)
        target.beginPoll(); list(target); target.close()
        val original = cache.readBytes()
        remote.responseWorkspace = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"; remote.requests.clear()
        val reopened = store(remote, cache); reopened.beginPoll()
        deltaRefusal("AUTHORITY", "AS604_CF_REPLACED_WORKSPACE") { PlainMarkers.Guard(CF_MARKER).check(reopened) }
        deltaYes(remote.requests.size == 1 && deltaQuery(remote.requests.single().url)["path"] == "Notes/.rapier-sync" &&
            cache.readBytes().contentEquals(original), "AS604_CF_REPLACED_WORKSPACE_BEFORE_LIST")
        reopened.close()
    }
    cell("limitsNeverDropListedNames") { root ->
        for ((name, size) in listOf("Large.md" to CloudflarePlainStore.SOURCE_BYTES + 1, "attachments/Large.png" to CloudflarePlainStore.FILE_BYTES + 1)) {
            val remote = DeltaRemote().apply { put("Notes/Old.md", byteArrayOf(1)) }
            val cache = File(root, name.replace('/', '_')); val target = store(remote, cache)
            target.beginPoll(); list(target); val original = cache.readBytes()
            remote.put("Notes/" + name, byteArrayOf(4), size); target.beginPoll()
            val error = deltaRefusal("TOO_LARGE", "AS604_CF_LIST_SIZE_HOLD") { list(target) }
            deltaYes(error.message!!.contains(name) && cache.readBytes().contentEquals(original), "AS604_CF_LIST_SIZE_NAMED_RETAINED")
            target.close()
        }
        val remote = DeltaRemote()
        repeat(CloudflarePlainStore.FILES - 1) { remote.put("Notes/N" + it.toString().padStart(5, '0') + ".md", ByteArray(0)) }
        val cache = File(root, "count"); val target = store(remote, cache)
        target.beginPoll()
        deltaYes(target.list("notes").size == CloudflarePlainStore.FILES - 1 && remote.listCalls == 10, "AS604_CF_TEN_THOUSAND_LIVE_FILES")
        val original = cache.readBytes(); remote.put("Notes/Overflow.md", ByteArray(0)); target.beginPoll()
        val error = deltaRefusal("TOO_LARGE", "AS604_CF_FILE_COUNT_HOLD") { list(target) }
        deltaYes(error.message!!.contains("Overflow.md") && cache.readBytes().contentEquals(original), "AS604_CF_FILE_COUNT_NAMED_RETAINED")
        target.close()
    }
    for ((label, area, name, size, server413) in listOf(
        listOf("source", "notes", "Large.md", (CloudflarePlainStore.SOURCE_BYTES + 1).toString(), "false"),
        listOf("media", "attachments", "Large.png", (CloudflarePlainStore.FILE_BYTES + 1).toString(), "false"),
        listOf("http413", "attachments", "Large.png", "11", "true")
    ).map { Parts(it[0], it[1], it[2], it[3].toInt(), it[4].toBoolean()) }) cell("courierSizeHold_" + label) { root ->
        val remote = DeltaRemote()
        if (server413) remote.rejectPut = "Notes/" + area + "/" + name
        val places = PlainDestinations(File(root, "places"))
        val destination = places.approve("cloudflare", "c".repeat(32), "Notes", true, true, CF_MARKER)
        val cache = File(root, "cache")
        val target = CloudflarePlainStore(CF_RESOURCE, "Notes", CF_WORKSPACE, { "fixture" }, remote,
            cache = CloudflarePlainStore.Cache(cache, destination, CF_MARKER))
        val verbs = PlainVerbs(places) { target }
        val body = ByteArray(size) { (it % 251).toByte() }
        val note = ("# Kept\n![large](attachments/" + name + ")\n").toByteArray()
        val box = PlainOutbox(File(root, "outbox"))
        val batch = "d".repeat(32); val first = "e".repeat(32); val second = "f".repeat(32)
        box.stage(first, destination, area, name, "put", body.size.toLong(), SyncPolicy.digest(body), true, null, batch, 0, 2,
            emptyList(), ByteArrayInputStream(body)) {}
        val dependencies = if (area == "attachments") listOf(PlainOutbox.Dependency(area, name, SyncPolicy.digest(body), body.size.toLong())) else emptyList()
        box.stage(second, destination, "notes", "After.md", "put", note.size.toLong(), SyncPolicy.digest(note), true, null, batch, 1, 2,
            dependencies, ByteArrayInputStream(note)) {}
        box.commitBatch(destination, batch, listOf(first, second))
        val before = remote.seq; val result = box.drain(verbs, { true })
        val rows = box.rows(destination)
        deltaYes(result.verified == 0 && result.held == 1 && rows.first { it.operationId == first }.let { it.state == "held" && it.code == "TOO_LARGE" && it.name == name },
            "AS604_CF_COURIER_SIZE_TERMINAL")
        deltaYes(rows.first { it.operationId == second }.state == "queued" && remote.files["Notes/After.md"] == null, "AS604_CF_SIZE_BLOCKS_LINKED_NOTE")
        deltaYes(box.readBody(destination, first).body.readBytes().contentEquals(body) && box.readBody(destination, second).body.readBytes().contentEquals(note),
            "AS604_CF_SIZE_EXACT_LOCAL_BYTES")
        val puts = remote.requests.count { it.method == "PUT" }
        deltaYes(puts == if (server413) 1 else 0, "AS604_CF_SIZE_BEFORE_MUTATION_OR_TYPED_413")
        box.drain(verbs, { true })
        deltaYes(remote.requests.count { it.method == "PUT" } == puts, "AS604_CF_SIZE_NEVER_RETRIES")
        remote.requests.clear(); remote.answers.clear(); target.beginPoll(); target.list("notes")
        deltaYes(remote.seq == before && remote.requests.size == 1 && deltaQuery(remote.requests.single().url)["since"] == before.toString() &&
            remote.answers.single().status == 204 && remote.answers.single().bytes.isEmpty(), "AS604_CF_SIZE_NO_SEQUENCE_OR_DELETION")
        verbs.close()
    }
    return JSONObject().put("checks", cells.length()).put("cells", cells).put("androidExecuted", false)
}
private data class Parts(val label: String, val area: String, val name: String, val size: Int, val server413: Boolean)
fun main(args: Array<String>) {
    val work = Files.createTempDirectory("rapier-cloudflare-delta-").toFile()
    try { println(cloudflareDeltaCases(work)) } finally { work.deleteRecursively() }
}
