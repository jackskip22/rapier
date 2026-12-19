package app.rapier.sync

import java.io.File
import java.net.URI
import java.net.URLDecoder
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject

private const val DRIVE_OPERATION = "dddddddddddddddddddddddddddddddd"
private val DRIVE_MARKER = "a".repeat(32)
private val DRIVE_BODY = "\ufeff# Kept Drive note\r\nExact α bytes.\r\n".toByteArray()

private class DriveCreateWorld(private val root: File) : Exchange {
    val requests = ArrayList<String>()
    var loseReply = false
    var crashAfterCreate = false
    var twinsAfterCreate = false
    var incompleteNoteSearch = false
    var beforeGenerate: (() -> Unit)? = null
    val posts: Int get() = File(root, "posts").takeIf { it.isFile }?.readText()?.toInt() ?: 0
    val generated: Int get() = File(root, "generated").takeIf { it.isFile }?.readText()?.toInt() ?: 0
    var assertPublication: (String) -> Unit = {}
    init {
        root.mkdirs()
        if (!File(root, "initialized").exists()) {
            put("folder", "Notes", "root", ByteArray(0), true)
            put("marker", SyncProtocol.PLAIN_MARKER, "folder", (DRIVE_MARKER + "\n").toByteArray())
            Durable.JVM.write(File(root, "initialized"), byteArrayOf(1))
        }
    }
    fun read(id: String): JSONObject? = File(root, id + ".json").takeIf { it.isFile }?.let { JSONObject(it.readText()) }
    fun bytes(id: String) = Base64.getDecoder().decode(read(id)!!.getString("bytes"))
    private fun changeFiles(): List<File> = File(root, "change-history").listFiles()?.filter { it.isFile }?.sortedBy { it.name.toLong() } ?: emptyList()
    private fun changeSequence(): Long = changeFiles().lastOrNull()?.name?.toLong() ?: 0L
    private fun recordChange(id: String, value: JSONObject?) {
        val history = File(root, "change-history")
        history.mkdirs()
        val change = JSONObject().put("changeType", "file").put("fileId", id).put("removed", value == null)
        if (value != null) change.put("file", metadata(value))
        Durable.JVM.write(File(history, (changeSequence() + 1L).toString()), change.toString().toByteArray())
    }
    fun save(value: JSONObject) {
        Durable.JVM.write(File(root, value.getString("id") + ".json"), value.toString().toByteArray())
        recordChange(value.getString("id"), value)
    }
    fun put(id: String, name: String, parent: String, bytes: ByteArray, folder: Boolean = false) {
        save(JSONObject().put("id", id).put("name", name).put("parents", JSONArray().put(parent))
            .put("mimeType", if (folder) "application/vnd.google-apps.folder" else "text/markdown")
            .put("version", 1).put("trashed", false).put("bytes", Base64.getEncoder().encodeToString(bytes)))
    }
    fun delete(id: String) { check(File(root, id + ".json").delete()); Durable.JVM.syncDirectory(root); recordChange(id, null) }
    fun move(id: String, parent: String) { save(read(id)!!.put("parents", JSONArray().put(parent))) }
    private fun all() = root.listFiles()!!.filter { it.name.endsWith(".json") }.map { JSONObject(it.readText()) }.sortedBy { it.getString("id") }
    private fun metadata(value: JSONObject, v2: Boolean = false): JSONObject {
        val body = Base64.getDecoder().decode(value.getString("bytes"))
        val result = JSONObject().put("id", value.getString("id")).put("mimeType", value.getString("mimeType"))
            .put("version", value.getInt("version").toString()).put("headRevisionId", "head-" + value.getInt("version"))
        if (v2) result.put("title", value.getString("name")).put("fileSize", body.size.toString())
            .put("labels", JSONObject().put("trashed", value.getBoolean("trashed")))
            .put("parents", JSONArray().also { parents -> val raw = value.getJSONArray("parents")
                for (i in 0 until raw.length()) parents.put(JSONObject().put("id", raw.getString(i))) })
            .put("etag", "\"" + value.getString("id") + "-" + value.getInt("version") + "\"")
        else result.put("name", value.getString("name")).put("size", body.size.toString())
            .put("parents", value.getJSONArray("parents")).put("trashed", value.getBoolean("trashed"))
            .put("appProperties", JSONObject().put("rapierPlain", "1"))
        return result
    }
    override fun abort() {}
    override fun send(request: Exchange.Request, sink: java.io.OutputStream, maxBytes: Long): Exchange.Response {
        request.admission?.invoke()
        val uri = URI(request.url)
        val query = (uri.rawQuery ?: "").split('&').filter { it.isNotEmpty() }.associate {
            URLDecoder.decode(it.substringBefore('='), "UTF-8") to URLDecoder.decode(it.substringAfter('=', ""), "UTF-8") }
        val path = uri.path; val method = request.method
        requests.add(method + " " + path + " " + (query["q"] ?: ""))
        fun answer(status: Int, bytes: ByteArray = ByteArray(0), headers: Map<String, String> = emptyMap()): Exchange.Response {
            check(bytes.size.toLong() <= maxBytes); sink.write(bytes)
            return Exchange.Response(status, headers, bytes.size.toLong())
        }
        fun json(value: JSONObject) = answer(200, value.toString().toByteArray())
        val body = request.bodyBytes ?: request.body?.readBytes() ?: ByteArray(0)
        if (method == "GET" && path.endsWith("/generateIds")) {
            beforeGenerate?.invoke()
            val n = generated + 1
            Durable.JVM.write(File(root, "generated"), n.toString().toByteArray())
            return json(JSONObject().put("ids", JSONArray().put("allocated-" + n)))
        }
        if (method == "GET" && path == "/drive/v3/changes/startPageToken") {
            return json(JSONObject().put("startPageToken", changeSequence().toString()))
        }
        if (method == "GET" && path == "/drive/v3/changes") {
            val since = query["pageToken"]?.toLongOrNull() ?: error("missing fixture change token")
            val until = changeSequence()
            check(since in 0L..until) { "invalid fixture change token" }
            val changes = JSONArray()
            for (entry in changeFiles()) if (entry.name.toLong() > since && entry.name.toLong() <= until) {
                changes.put(JSONObject(entry.readText()))
            }
            return json(JSONObject().put("changes", changes).put("newStartPageToken", until.toString()))
        }
        if (method == "GET" && path == "/drive/v3/files") {
            val q = query["q"] ?: error("missing fixture query")
            val parent = Regex("'([^']+)' in parents").find(q)?.groupValues?.get(1)
            val name = Regex("name = '([^']*)'").find(q)?.groupValues?.get(1)
            val matches = all().filter { value ->
                !value.getBoolean("trashed") && (parent == null || value.getJSONArray("parents").toList().contains(parent)) &&
                    (name == null || value.getString("name") == name) &&
                    (!q.contains("mimeType =") || value.getString("mimeType") == "application/vnd.google-apps.folder")
            }
            val offset = query["pageToken"]?.toInt() ?: 0
            val page = JSONObject().put("files", JSONArray().also { rows -> matches.drop(offset).take(1).forEach { rows.put(metadata(it)) } })
                .put("incompleteSearch", incompleteNoteSearch && name == "Note.md")
            if (offset + 1 < matches.size) page.put("nextPageToken", (offset + 1).toString())
            return json(page)
        }
        if (method == "POST" && path == "/upload/drive/v3/files") {
            val entry = JSONObject(String(body)); val id = entry.getString("id")
            if (read(id) != null) return answer(409)
            if (entry.getString("name") == "Note.md") {
                assertPublication(id)
                Durable.JVM.write(File(root, "posts"), (posts + 1).toString().toByteArray())
            }
            Durable.JVM.write(File(root, ".session-" + id), entry.toString().toByteArray())
            return answer(200, headers = mapOf("Location" to "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=" + id))
        }
        if (method == "PUT" && path == "/upload/drive/v3/files") {
            val id = query.getValue("upload_id")
            val entry = JSONObject(File(root, ".session-" + id).readText())
            put(id, entry.getString("name"), entry.getJSONArray("parents").getString(0), body)
            if (entry.getString("name") == "Note.md") {
                if (twinsAfterCreate) put("outside-twin", "Note.md", "folder", "A different original".toByteArray())
                if (crashAfterCreate) Runtime.getRuntime().halt(27)
                if (loseReply) throw java.io.IOException("fixture lost completed create reply")
            }
            return json(metadata(read(id)!!))
        }
        val v2 = path.startsWith("/drive/v2/files/") || path.startsWith("/upload/drive/v2/files/")
        if (path.startsWith("/drive/v3/files/") || v2) {
            val id = path.substringAfterLast('/'); val value = read(id) ?: return answer(404)
            if (method == "GET") return if (query["alt"] == "media") answer(200, bytes(id)) else json(metadata(value, v2))
            if (method == "PUT" && v2) {
                val tag = request.headers.firstOrNull { it.first.equals("If-Match", true) }?.second
                if (tag != metadata(value, true).getString("etag")) return answer(412)
                if (path.startsWith("/upload/")) value.put("bytes", Base64.getEncoder().encodeToString(body))
                else value.put("trashed", JSONObject(String(body)).getJSONObject("labels").getBoolean("trashed"))
                value.put("version", value.getInt("version") + 1); save(value)
                return json(metadata(value, true))
            }
        }
        error("Unexpected fixture request " + method + " " + uri)
    }
}

private class DriveCreateFixture(val work: File) : AutoCloseable {
    val world = DriveCreateWorld(File(work, "remote"))
    val places = PlainDestinations(File(work, "places"))
    val destination = places.approve("drive", "fixture-account", "Notes", true, true, DRIVE_MARKER)
    val spool = PlainSpool(File(work, "spool"))
    val job = spool.stageNamed(destination, "notes", "Note.md", DRIVE_BODY.size.toLong(), SyncPolicy.digest(DRIVE_BODY),
        true, null, DRIVE_BODY.inputStream(), DRIVE_OPERATION, "put")
    val verbs = PlainVerbs(places) { DrivePlainStore("Notes", { "fixture-bearer" }, world, "folder") }
    val record: File get() = File(job.body.parentFile, "drive-create")
    val attempt: File get() = File(job.body.parentFile, "attempt")
    init {
        world.assertPublication = { id ->
            if (!record.isFile || !record.readBytes().toString(Charsets.ISO_8859_1).contains(id)) throw AssertionError("AS604_DRIVE_DURABLE_BEFORE_CREATE")
            if (!attempt.isFile) throw AssertionError("AS604_DRIVE_ATTEMPT_BEFORE_CREATE")
        }
    }
    fun targetId(): String = java.io.DataInputStream(record.inputStream()).use { input ->
        check(input.readInt() == 1)
        repeat(6) { input.readUTF() }
        input.readUTF()
    }
    fun transfer(beforeMutation: () -> Unit = {}) = spool.transferRetained(job, verbs, beforeMutation = beforeMutation)
    override fun close() = verbs.close()
}

private fun driveCreateCases(work: File): JSONObject {
    work.mkdirs()
    var checks = 0
    fun yes(value: Boolean, label: String) { check(value) { label }; checks++ }
    fun refuses(code: String, label: String, action: () -> Unit) {
        val error = runCatching(action).exceptionOrNull()
        yes(error is Refusal && error.code == code, label + ": expected " + code + ", got " + error)
    }
    DriveCreateFixture(File(work, "offline")).use { f ->
        yes(f.world.requests.isEmpty() && !f.record.exists(), "AS604_DRIVE_OFFLINE_ADMISSION")
        val rev = f.transfer()
        yes(rev == f.targetId() + ":1" && f.world.posts == 1 && f.world.bytes(f.targetId()).contentEquals(DRIVE_BODY), "AS604_DRIVE_EXACT_CREATE")
    }
    val retry = File(work, "presend")
    lateinit var keptId: String
    DriveCreateFixture(retry).use { f ->
        refuses("PAUSED", "fixture before-send pause") { f.transfer { throw Refusal("PAUSED", "fixture pause") } }
        keptId = f.targetId()
        yes(!f.attempt.exists() && f.world.posts == 0, "AS604_DRIVE_PRESEND_NO_MUTATION")
    }
    DriveCreateFixture(retry).use { f ->
        yes(f.transfer() == keptId + ":1" && f.targetId() == keptId && f.world.posts == 1 && f.world.generated == 3, "AS604_DRIVE_REUSE_ALLOCATION")
    }
    DriveCreateFixture(File(work, "preexisting")).use { f ->
        f.world.put("impostor", "Note.md", "folder", DRIVE_BODY)
        refuses("CONFLICT", "AS604_DRIVE_PREEXISTING_IMPOSTOR") { f.transfer() }
        yes(f.world.posts == 0 && f.world.bytes("impostor").contentEquals(DRIVE_BODY), "same-name original is untouched")
    }
    fun lose(root: File): String {
        DriveCreateFixture(root).use { f ->
            f.world.loseReply = true
            refuses("NETWORK", "fixture lost completed reply") { f.transfer() }
            yes(f.world.posts == 1 && f.record.isFile && f.attempt.isFile, "lost reply retains the exact allocation and attempt")
            return f.targetId()
        }
    }
    val unknown = File(work, "unknown"); val exact = lose(unknown)
    DriveCreateFixture(unknown).use { f ->
        yes(f.transfer() == exact + ":1" && f.world.posts == 1 && f.world.generated == 2, "AS604_DRIVE_UNKNOWN_EXACT_ID")
        yes(f.world.requests.any { it.startsWith("GET /drive/v3/files/" + exact + " ") }, "unknown receipt reads its persisted exact id")
    }
    val impostor = File(work, "unknown-impostor"); val lost = lose(impostor)
    DriveCreateFixture(impostor).use { f ->
        f.world.delete(lost); f.world.put("impostor", "Note.md", "folder", DRIVE_BODY)
        refuses("UNCONFIRMED", "AS604_DRIVE_UNKNOWN_IMPOSTOR") { f.transfer() }
        yes(f.world.posts == 1 && f.job.body.readBytes().contentEquals(DRIVE_BODY), "unknown absent create keeps its original without recreating")
    }
    for ((damage, label) in listOf("missing" to "AS604_DRIVE_IDENTITY_INTEGRITY_missing",
        "corrupt" to "AS604_DRIVE_IDENTITY_INTEGRITY_corrupt", "attempt" to "AS604_DRIVE_IDENTITY_INTEGRITY_attempt")) {
        val root = File(work, damage); lose(root)
        DriveCreateFixture(root).use { f ->
            if (damage == "missing") check(f.record.delete())
            else if (damage == "corrupt") Durable.JVM.write(f.record, "damaged".toByteArray())
            else Durable.JVM.write(f.attempt, "damaged".toByteArray())
            refuses("STORAGE", label) { f.transfer() }
            yes(f.world.requests.isEmpty(), "damaged create identity refuses before a remote read can settle")
        }
    }
    val moved = File(work, "moved"); val movedId = lose(moved)
    DriveCreateFixture(moved).use { f ->
        f.world.move(movedId, "another-parent")
        refuses("AUTHORITY", "AS604_DRIVE_PARENT_HELD") { f.transfer() }
        yes(f.world.posts == 1, "a moved exact id is never recreated or adopted elsewhere")
    }
    val twins = File(work, "twins")
    DriveCreateFixture(twins).use { f ->
        f.world.twinsAfterCreate = true
        refuses("CONFLICT", "AS604_DRIVE_PAGINATED_TWINS") { f.transfer() }
        yes(f.world.bytes(f.targetId()).contentEquals(DRIVE_BODY) && String(f.world.bytes("outside-twin")) == "A different original",
            "AS604_DRIVE_TWINS_KEEP_BOTH")
    }
    DriveCreateFixture(twins).use { f -> refuses("CONFLICT", "AS604_DRIVE_TWINS_READBACK") { f.transfer() } }
    DriveCreateFixture(File(work, "incomplete-first")).use { f ->
        f.world.incompleteNoteSearch = true
        refuses("LISTING", "AS604_DRIVE_INCOMPLETE_BEFORE_CREATE") { f.transfer() }
        yes(f.world.posts == 0 && !f.attempt.exists(), "incomplete listing never authorizes a create")
    }
    val incomplete = File(work, "incomplete-readback"); lose(incomplete)
    DriveCreateFixture(incomplete).use { f ->
        f.world.incompleteNoteSearch = true
        refuses("LISTING", "AS604_DRIVE_INCOMPLETE_READBACK") { f.transfer() }
        yes(f.world.posts == 1, "incomplete listing never proves synced or recreates a file")
    }
    val marker = File(work, "marker"); lose(marker)
    DriveCreateFixture(marker).use { f ->
        f.world.put("marker", SyncProtocol.PLAIN_MARKER, "folder", ("b".repeat(32) + "\n").toByteArray())
        refuses("AUTHORITY", "AS604_DRIVE_MARKER_HELD") { f.transfer() }
        yes(f.world.posts == 1 && f.world.requests.none { it.contains(f.targetId()) }, "a changed marker prevents exact-id settlement")
    }
    DriveCreateFixture(File(work, "allocation-blocked")).use { f ->
        val entered = java.util.concurrent.CountDownLatch(1); val release = java.util.concurrent.CountDownLatch(1)
        var error: Throwable? = null
        f.world.beforeGenerate = { entered.countDown(); check(release.await(5, java.util.concurrent.TimeUnit.SECONDS)) }
        val worker = Thread { try { f.transfer() } catch (e: Throwable) { error = e } }
        worker.start(); check(entered.await(5, java.util.concurrent.TimeUnit.SECONDS))
        try {
            val second = f.spool.stageNamed(f.destination, "notes", "Second.md", DRIVE_BODY.size.toLong(), SyncPolicy.digest(DRIVE_BODY),
                true, null, DRIVE_BODY.inputStream(), "c".repeat(32), "put")
            yes(second.name == "Second.md", "AS604_DRIVE_ALLOCATION_NONBLOCKING")
        } finally { release.countDown() }
        worker.join(5000)
        yes(!worker.isAlive && error == null, "blocked allocation resumes its original operation")
    }
    return JSONObject().put("checks", checks)
}

fun main(args: Array<String>) {
    val mode = args[0]; val work = File(args[1])
    if (mode == "cases") { println(driveCreateCases(work)); return }
    DriveCreateFixture(work).use { f ->
        when (mode) {
            "stage" -> check(f.world.requests.isEmpty() && !f.record.exists()) { "AS604_DRIVE_OFFLINE_ADMISSION" }
            "create-crash" -> { f.world.crashAfterCreate = true; f.transfer(); error("fixture must halt after the create") }
            "recover" -> {
                check(f.transfer() == f.targetId() + ":1" && f.world.posts == 1 && f.world.generated == 2) { "AS604_DRIVE_PROCESS_EXACT_ID" }
                check(f.world.requests.any { it.startsWith("GET /drive/v3/files/" + f.targetId() + " ") })
            }
            "impostor" -> {
                f.world.delete(f.targetId()); f.world.put("impostor", "Note.md", "folder", DRIVE_BODY)
                val error = runCatching { f.transfer() }.exceptionOrNull()
                check(error is Refusal && error.code == "UNCONFIRMED" && f.world.posts == 1) { "AS604_DRIVE_PROCESS_IMPOSTOR" }
            }
            "presend-crash" -> { f.transfer { Runtime.getRuntime().halt(28) }; error("fixture must halt before send") }
            "presend-recover" -> {
                val id = f.targetId()
                check(f.transfer() == id + ":1" && f.targetId() == id && f.world.posts == 1 && f.world.generated == 3) { "AS604_DRIVE_PROCESS_REUSE_ID" }
            }
            else -> error("unknown Drive create mode")
        }
        println(JSONObject().put("mode", mode).put("ok", true))
    }
}
