package app.rapier.sync

import java.io.File
import org.json.JSONArray
import org.json.JSONObject

fun plainFilesCases(work: File): JSONObject {
    work.mkdirs()
    var checks = 0
    val cells = JSONObject()
    fun yes(value: Boolean, label: String) { check(value) { label }; checks++ }
    fun refuses(code: String, block: () -> Unit) { val got = try { block(); null } catch (error: Refusal) { error.code }; yes(got == code, "Expected $code, got $got") }
    fun cell(name: String, block: () -> Unit) { val before = checks; block(); cells.put(name, checks - before) }
    class Memory : PlainStore {
    override fun markers() = listOf(PlainRead(("a".repeat(32) + "\n").toByteArray(), "marker"))
    override fun markerRows() = listOf(PlainFile(SyncProtocol.PLAIN_MARKER, "marker", 33))

        val files = HashMap<String, Pair<ByteArray, String>>(); var counter = 0; var listing: List<PlainFile>? = null
        override fun list(area: String) = listing ?: files.filterKeys { it.startsWith("$area/") }.map { (k, v) -> PlainFile(k.substringAfter('/'), v.second, v.first.size.toLong()) }
        override fun get(area: String, name: String) = files["$area/$name"]?.let { PlainRead(it.first.copyOf(), it.second) }
        override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String {
            val now = files["$area/$name"]
            val ok = when (condition) { PlainCondition.IfAbsent -> now == null; is PlainCondition.IfRev -> now?.second == condition.rev }
            if (!ok) throw PlainConflict()
            beforeWrite()
            val rev = "r" + (++counter); files["$area/$name"] = bytes.copyOf() to rev; return rev
        }
        override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit): Boolean {
            val now = files["$area/$name"] ?: return false
            if (now.second != ifRev) throw PlainConflict()
            beforeWrite()
            files.remove("$area/$name"); return true
        }
    }
    val destinations = PlainDestinations(File(work, "plain"))
    val memory = Memory(); val opened = mutableListOf<PlainDestination>()
    val verbs = PlainVerbs(destinations) { opened.add(it); memory }
    val bytes = "# Note\n".toByteArray()
    val sha = SyncPolicy.digest(bytes)
    lateinit var id: String

    cell("durabilityInstanceIsolation") {
        val host = Durable.JVM
        val healthyRoot = File(work, "healthy-custody")
        val failedRoot = File(work, "failed-custody")
        val healthyCalls = mutableListOf<File>(); val failedCalls = mutableListOf<File>()
        val healthyBarrier = FileDurability { dir -> healthyCalls += dir; host.syncDirectory(dir) }
        val healthy = DestinationStore(healthyRoot, healthyBarrier)
        val failedBarrier = FileDurability { dir ->
            failedCalls += dir; host.syncDirectory(dir)
            throw Refusal("STORAGE", "This owner's directory barrier failed.")
        }
        val failed = DestinationStore(failedRoot, failedBarrier)
        fun approve(owner: DestinationStore, folder: String): String = owner.approve {
            DropboxDestination(it, "dbid:fixture", folder, "d".repeat(32))
        }
        val first = try { approve(healthy, "id:first") } catch (_: Exception) {
            error("AS604_DURABILITY_INSTANCE_ISOLATION")
        }
        yes(healthy.current().single().id == first && healthyCalls.size == 2 && failedCalls.isEmpty(), "AS604_DURABILITY_INSTANCE_ISOLATION")
        refuses("STORAGE") { approve(failed, "id:failed") }
        yes(failedCalls == listOf(failedRoot) && failed.current().isEmpty(), "An unconfirmed binding never publishes its custody pointer")
        val second = approve(healthy, "id:second")
        yes(healthy.current().single().id == second && (healthy.resolve(first) as DropboxDestination).folderId == "id:first", "Healthy custody remains writable and its prior binding stays exact")
        val later = DestinationStore(File(work, "later-custody"), FileDurability { dir -> host.syncDirectory(dir) })
        approve(later, "id:later")
        refuses("STORAGE") { approve(failed, "id:failed") }
        yes(failedCalls.size == 2 && healthyCalls.all { it == healthyRoot }, "AS604_DURABILITY_FAILURE_NOT_DISABLED")
        val plain = PlainDestinations(File(work, "healthy-plain"), healthyBarrier)
        val plainId = plain.approve("webdav", "fixture", "Notes", true, true, "a".repeat(32))
        yes(plain.resolve(plainId).folder == "Notes", "A separate plain destination uses its supplied backend")
        plain.forget(plainId)
        yes(plain.approved().isEmpty() && failedCalls.size == 2, "Forget syncs only the owner's own directory")
    }

    cell("plainApproval") {
        refuses("CONDITIONAL") { destinations.approve("webdav", "dav.example", "Rapier Notes", false, true, "a".repeat(32)) }
        refuses("CONSENT") { destinations.approve("webdav", "dav.example", "Rapier Notes", true, false, "a".repeat(32)) }
        refuses("AUTHORITY") { destinations.approve("ftp", "x", "Rapier Notes", true, true, "a".repeat(32)) }
        id = destinations.approve("webdav", "dav.example", "Rapier Notes", true, true, "a".repeat(32))
        yes(destinations.approve("webdav", "dav.example", "Rapier Notes", true, true, "a".repeat(32)) == id, "The same place keeps its id")
        yes(destinations.approve("webdav", "dav.example", "Elsewhere", true, true, "a".repeat(32)) != id, "Another folder is another id")
        refuses("NOT_CONFIGURED") { verbs.list("0".repeat(32), "notes") }
        refuses("AUTHORITY") { verbs.list("not-an-id", "notes") }
        yes(opened.isEmpty(), "No store opens before an approved id resolves")
    }
    cell("plainVerbs") {
        refuses("AUTHORITY") { verbs.list(id, "elsewhere") }
        refuses("AUTHORITY") { verbs.get(id, "notes", "../secret.md") }
        refuses("CONDITIONAL") { verbs.put(id, "notes", "A.md", bytes, bytes.size.toLong(), sha, true, "r1") }
        refuses("CONDITIONAL") { verbs.put(id, "notes", "A.md", bytes, bytes.size.toLong(), sha, false, null) }
        refuses("DIGEST") { verbs.put(id, "notes", "A.md", bytes, bytes.size.toLong(), "0".repeat(64), true, null) }
        refuses("DIGEST") { verbs.put(id, "notes", "A.md", bytes, bytes.size + 1L, sha, true, null) }
        val rev = verbs.put(id, "notes", "A.md", bytes, bytes.size.toLong(), sha, true, null)
        refuses("CONFLICT") { verbs.put(id, "notes", "A.md", bytes, bytes.size.toLong(), sha, true, null) }
        val got = verbs.get(id, "notes", "A.md")!!
        yes(got.bytes.contentEquals(bytes) && got.rev == rev && got.sha256 == sha, "A read returns the bytes, their revision and SHA-256")
        yes(verbs.get(id, "notes", "Missing.md") == null, "A missing file is null")
        val edited = "# Note\nedited\n".toByteArray()
        memory.files["notes/A.md"] = edited to "app-1"
        refuses("CONFLICT") { verbs.put(id, "notes", "A.md", bytes, bytes.size.toLong(), sha, false, rev) }
        yes(memory.files["notes/A.md"]!!.first.contentEquals(edited), "A stale write replaced another app's edit")
        refuses("CONFLICT") { verbs.remove(id, "notes", "A.md", rev) }
        yes(memory.files.containsKey("notes/A.md"), "A stale removal removed another app's edit")
        yes(verbs.remove(id, "notes", "A.md", "app-1"), "A removal at the revision last read goes")
        verbs.put(id, "attachments", "a.png", bytes, bytes.size.toLong(), sha, true, null)
        yes(verbs.list(id, "attachments").map { it.name } == listOf("a.png") && verbs.list(id, "notes").isEmpty(), "Each area lists only its own files")
        verbs.put(id, "audio", "Call.1.webm", bytes, bytes.size.toLong(), sha, true, null)
        yes(verbs.list(id, "audio").map { it.name } == listOf("Call.1.webm") && verbs.list(id, "attachments").map { it.name } == listOf("a.png"), "Recordings keep their own folder")
        refuses("AUTHORITY") { verbs.list(id, "thumbs") }
    }
    cell("plainListingChecked") {
        memory.listing = listOf(PlainFile("a/b.md", "r1", 1))
        refuses("AUTHORITY") { verbs.list(id, "notes") }
        memory.listing = listOf(PlainFile("A.md", "r1", 1), PlainFile("A.md", "r2", 1))
        refuses("AUTHORITY") { verbs.list(id, "notes") }
        memory.listing = listOf(PlainFile("A.md", "has space", 1))
        refuses("PROTOCOL") { verbs.list(id, "notes") }
        memory.listing = null
    }
    cell("keyDestinationBound") {
        val place = PlainDestination("0".repeat(32), "webdav", "https://dav.example/", "Notes")
        val sealed = PlainPlaces.keyRecord(place, mapOf("username" to "person", "password" to "fixture"))
        yes(PlainPlaces.webDavCredential(sealed, place).header().startsWith("Basic "), "The approved destination can read its key")
        for (other in listOf(place.copy(account = "https://evil.example/"), place.copy(folder = "Other"), place.copy(id = "1".repeat(32)), place.copy(service = "s3"))) {
            refuses("AUTH") { PlainPlaces.webDavCredential(sealed, other) }
        }
    }
    cell("abandonedDescriptorStaging") {
        for (name in listOf("pages", "downloads")) {
            val dir = File(work, name).apply { mkdirs() }
            File(dir, "plain-123.part").writeText("unpublished")
            File(dir, "published.md").writeText("kept")
            File(dir, "plain-directory.part").mkdir()
        }
        clearPlainStages(work)
        for (name in listOf("pages", "downloads")) {
            yes(!File(work, "$name/plain-123.part").exists(), "An abandoned descriptor stage remains")
            yes(File(work, "$name/published.md").readText() == "kept" && File(work, "$name/plain-directory.part").isDirectory, "Cleanup crossed its staging boundary")
        }
    }
    cell("plainRecordSealed") {
        val record = File(work, "plain/$id")
        record.writeText(record.readText().replace("dav.example", "evil.example"))
        refuses("STORAGE") { destinations.resolve(id) }
        refuses("STORAGE") { verbs.list(id, "notes") }
    }
    return JSONObject().put("checks", checks).put("cells", cells).put("androidExecuted", false)
}

private fun plainForgetCase(work: File): JSONObject {
    work.mkdirs()
    var checks = 0
    fun yes(value: Boolean, label: String) { check(value) { label }; checks++ }
    fun refuses(code: String, block: () -> Unit) {
        val got = try { block(); null } catch (error: Refusal) { error.code }
        yes(got == code, "Expected $code, got $got")
    }
    class TrackedExchange : Exchange {
        var requests = 0
        var markerReads = 0
        var markerPath = ""
        var aborts = 0
        override fun abort() { aborts++ }
        override fun send(request: Exchange.Request, sink: java.io.OutputStream, maxBytes: Long): Exchange.Response {
            request.admission?.invoke()
            if (request.method == "POST" && request.url == "https://content.dropboxapi.com/2/files/download") {
                val args = JSONObject(request.headers.first { it.first == "Dropbox-API-Arg" }.second)
                val path = args.getString("path")
                check(path.endsWith("/.rapier-sync")); markerReads++; markerPath = path.lowercase()
                val bytes = ("a".repeat(32) + "\n").toByteArray(); sink.write(bytes)
                val metadata = JSONObject().put(".tag", "file").put("id", "id:marker").put("name", ".rapier-sync").put("path_lower", path.lowercase()).put("rev", "a00000001").put("size", bytes.size)
                return Exchange.Response(200, mapOf("dropbox-api-result" to metadata.toString()), bytes.size.toLong())
            }
            check(request.method == "POST" && request.url in listOf("https://api.dropboxapi.com/2/files/list_folder", "https://api.dropboxapi.com/2/files/list_folder/continue"))
            check(markerReads > 0) { "AS604_MARKER_BODY_BEFORE_FIRST_LIST" }
            val marker = JSONObject().put(".tag", "file").put("id", "id:marker").put("name", ".rapier-sync").put("path_lower", markerPath).put("rev", "a00000001").put("size", 33)
            val bytes = JSONObject().put("entries", JSONArray().put(marker)).put("cursor", "fixture-cursor").put("has_more", false).toString().toByteArray()
            requests++; sink.write(bytes)
            return Exchange.Response(200, emptyMap(), bytes.size.toLong())
        }
    }
    val directory = File(work, "plain")
    val setup = PlainDestinations(directory)
    val forgotten = setup.approve("dropbox", "fixture", "Forgotten", true, true, "a".repeat(32))
    val retained = setup.approve("dropbox", "fixture", "Retained", true, true, "a".repeat(32))
    var opens = 0
    val opened = mutableMapOf<String, Pair<TrackedExchange, DropboxPlainStore>>()
    val verbs = PlainVerbs(PlainDestinations(directory)) { place ->
        val exchange = TrackedExchange()
        DropboxPlainStore(place.folder, { "fixture" }, exchange).also { opens++; opened[place.id] = exchange to it }
    }
    SyncService.installApproved(SyncService.Runtime(verbs, PlainSpool(File(work, "spool"))))
    try {
        verbs.list(forgotten, "notes"); verbs.list(retained, "notes")
        val first = opened.getValue(forgotten); val other = opened.getValue(retained)
        yes(opens == 2 && first.first.requests == 1 && other.first.requests == 1, "Both approved destinations opened real stores")
        yes(first.first.markerReads == 1 && other.first.markerReads == 1, "Both real stores checked their approved marker before listing")
        SyncService.forgetPlain(forgotten, setup)
        yes(first.first.aborts == 1 && other.first.aborts == 0, "Forget must close its store before returning and leave the other store open")
        refuses("PAUSED") { first.second.resume() }
        refuses("NOT_CONFIGURED") { verbs.list(forgotten, "notes") }
        verbs.resume()
        yes(verbs.list(retained, "notes").isEmpty() && opens == 2 && other.first.requests == 2 && other.first.aborts == 0,
            "The unrelated cached store remains usable after Forget and resume")
        yes(other.first.markerReads == 1, "AS604_MARKER_UNCHANGED_REVISION_REUSES_BODY")
        SyncService.disconnect()
        yes(first.first.aborts == 1 && other.first.aborts == 1, "The forgotten store was dropped from the cache and is not closed twice")
    } finally { SyncService.disconnect() }
    return JSONObject().put("cell", "forgottenDestinationReleasesStore").put("checks", checks)
        .put("markerCache", plainMarkerCases(File(work, "marker-cache"))).put("androidExecuted", false)
}

private fun plainMarkerCases(work: File): JSONObject {
    var checks = 0
    fun yes(value: Boolean, label: String) { check(value) { label }; checks++ }
    val expected = "a".repeat(32)
    class Store : PlainStore {
        var remote: PlainRead? = PlainRead((expected + "\n").toByteArray(), "r1")
        var reads = 0; var lists = 0; var userReads = 0; var writes = 0
        var failListing = false
        var beforePut: () -> Unit = {}
        var writeMetadata: (() -> List<PlainFile>?)? = null
        var metadataReads = 0
        var afterMarkerRead: (() -> Unit)? = null
        var afterListing: (() -> Unit)? = null
        val order = ArrayList<String>()
        var rows = emptyList<PlainFile>()
        val poll = PlainPoll {
            lists++; order += "listing"
            if (failListing) throw Refusal("LISTING", "injected incomplete marker listing")
            rows = listOfNotNull(remote?.let { PlainFile(SyncProtocol.PLAIN_MARKER, it.rev, it.bytes.size.toLong()) }) + PlainFile("Note.md", "note1", 4)
            afterListing?.let { afterListing = null; it() }
        }
        override fun beginPoll() = poll.begin()
        override fun writeMarkerRows(): List<PlainFile>? = writeMetadata?.let { metadataReads++; it() }
        override fun list(area: String): List<PlainFile> { poll.read(); return if (area == "notes") rows else emptyList() }
        override fun get(area: String, name: String): PlainRead? = if (name == SyncProtocol.PLAIN_MARKER) {
            reads++; order += "marker"
            val found = remote; afterMarkerRead?.let { afterMarkerRead = null; it() }; found
        } else { userReads++; order += "body"; PlainRead("note".toByteArray(), "note1") }
        override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String {
            beforePut(); beforeWrite(); writes++; return "note2"
        }
        override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit): Boolean { beforeWrite(); writes++; return true }
    }
    val destinations = PlainDestinations(work)
    val id = destinations.approve("webdav", "https://marker.fixture/", "Notes", true, true, expected)
    val store = Store(); val verbs = PlainVerbs(destinations) { store }
    fun held(label: String, action: () -> Unit) {
        val error = runCatching(action).exceptionOrNull()
        yes(error is Refusal && error.code == "AUTHORITY", label)
    }
    yes(verbs.list(id, "notes").map { it.name } == listOf("Note.md"), "AS604_MARKER_PUBLIC_LIST_HIDES_IDENTITY")
    yes(store.order == listOf("marker", "listing") && store.reads == 1 && store.lists == 1, "AS604_MARKER_BODY_BEFORE_FIRST_LIST")
    verbs.resume(); val beforeIdle = store.lists
    for (area in listOf("notes", "attachments", "notes", "audio")) verbs.list(id, area)
    yes(store.lists == beforeIdle + 1 && store.reads == 1, "AS604_MARKER_QUIET_PASS_ONE_LISTING")
    verbs.get(id, "notes", "Note.md")
    yes(store.reads == 1 && store.userReads == 1, "unchanged listed authority permits the requested body without another marker download")

    store.remote = PlainRead(("b".repeat(32) + "\n").toByteArray(), "r2"); verbs.resume()
    val beforeChanged = store.userReads
    held("AS604_MARKER_CHANGED_BEFORE_BODY") { verbs.get(id, "notes", "Note.md") }
    yes(store.userReads == beforeChanged && store.reads == 2, "a changed marker is reread before any user body")
    store.remote = PlainRead((expected + "\n").toByteArray(), "r3"); verbs.resume()
    verbs.list(id, "notes"); val proved = store.reads
    verbs.list(id, "notes")
    yes(proved == 3 && store.reads == proved, "the same marker at a new revision is proved once and then reused")

    store.remote = null; verbs.resume()
    held("AS604_MARKER_MISSING_BEFORE_BODY") { verbs.get(id, "notes", "Note.md") }
    yes(store.userReads == beforeChanged, "a missing marker never permits a user body read")
    store.remote = PlainRead((expected + "\n").toByteArray(), "r4"); verbs.resume(); verbs.list(id, "notes")
    store.failListing = true; verbs.resume()
    val failed = runCatching { verbs.get(id, "notes", "Note.md") }.exceptionOrNull()
    yes(failed is Refusal && failed.code == "LISTING" && store.userReads == beforeChanged, "AS604_MARKER_INCOMPLETE_LISTING_HOLDS")
    store.failListing = false; verbs.list(id, "notes")
    store.beforePut = { store.remote = PlainRead(("b".repeat(32) + "\n").toByteArray(), "r5") }
    val bytes = "new".toByteArray()
    held("AS604_MARKER_BEFORE_MUTATION") { verbs.put(id, "notes", "New.md", bytes, bytes.size.toLong(), SyncPolicy.digest(bytes), true, null) }
    yes(store.writes == 0, "AS604_MARKER_BEFORE_MUTATION")
    verbs.close()
    val racing = Store().also { current ->
        current.afterMarkerRead = { current.remote = PlainRead((expected + "\n").toByteArray(), "r2") }
        current.afterListing = { current.remote = PlainRead((expected + "\n").toByteArray(), "r3") }
    }
    val coherent = PlainVerbs(PlainDestinations(work)) { racing }
    coherent.get(id, "notes", "Note.md")
    yes(racing.order == listOf("marker", "listing", "marker", "listing", "body"), "AS604_MARKER_LIST_BODY_COHERENCE")
    yes(racing.reads == 2 && racing.lists == 2 && racing.userReads == 1, "a newer same-identity body is matched to a refreshed listing before user I/O")
    coherent.close()
    val cold = Store().also { it.remote = PlainRead(("b".repeat(32) + "\n").toByteArray(), "r5") }
    val reopened = PlainVerbs(PlainDestinations(work)) { cold }
    held("AS604_MARKER_COLD_CHANGED_BEFORE_LIST") { reopened.list(id, "notes") }
    yes(cold.lists == 0 && cold.userReads == 0 && cold.writes == 0, "AS604_MARKER_COLD_CHANGED_BEFORE_LIST")
    reopened.close()

    fun put(target: PlainVerbs, name: String, beforeWrite: () -> Unit = {}) =
        target.put(id, "notes", name, bytes, bytes.size.toLong(), SyncPolicy.digest(bytes), true, null, beforeWrite)
    val writing = Store(); val writer = PlainVerbs(PlainDestinations(work)) { writing }
    writer.resume(); writer.list(id, "notes")
    val writingReads = writing.reads; val writingLists = writing.lists
    put(writer, "First.md"); put(writer, "Second.md"); writer.remove(id, "notes", "Old.md", "old")
    yes(writing.writes == 3 && writing.reads == writingReads + 1, "AS604_MARKER_WRITING_PASS_ONE_BODY")
    yes(writing.lists == writingLists, "AS604_MARKER_WRITING_PASS_NO_FRESH_LIST")
    writer.resume(); writer.list(id, "notes")
    val secondReads = writing.reads; val secondLists = writing.lists
    put(writer, "Third.md"); put(writer, "Fourth.md")
    yes(writing.reads == secondReads + 1 && writing.lists == secondLists, "AS604_MARKER_NEXT_PASS_RECHECKS_BODY")
    writer.beginPoll(); writer.list(id, "notes")
    val workerReads = writing.reads; val workerLists = writing.lists
    put(writer, "Fifth.md"); put(writer, "Sixth.md")
    yes(writing.reads == workerReads + 1 && writing.lists == workerLists, "AS604_MARKER_WORKER_PASS_RECHECKS_BODY")
    writer.pause()
    val stoppedPoll = runCatching { writer.beginPoll() }.exceptionOrNull()
    yes(stoppedPoll is Refusal && stoppedPoll.code == "PAUSED", "AS604_MARKER_POLL_CANNOT_RESUME_STOP")
    writer.close()
    val closedPoll = runCatching { writer.beginPoll() }.exceptionOrNull()
    yes(closedPoll is Refusal && closedPoll.code == "PAUSED", "AS604_MARKER_CLOSED_POLL_REFUSES")

    val sameRevision = Store(); val latched = PlainVerbs(PlainDestinations(work)) { sameRevision }
    latched.resume(); latched.list(id, "notes")
    sameRevision.beforePut = { sameRevision.remote = PlainRead(("b".repeat(32) + "\n").toByteArray(), "r1") }
    held("AS604_MARKER_FIRST_WRITE_RECHECKS_BODY") { put(latched, "Changed.md") }
    yes(sameRevision.writes == 0, "AS604_MARKER_FIRST_WRITE_RECHECKS_BODY")
    sameRevision.beforePut = {}; sameRevision.remote = PlainRead((expected + "\n").toByteArray(), "r1")
    val deniedReads = sameRevision.reads
    held("AS604_MARKER_FAILED_PASS_LATCH") { put(latched, "Later.md") }
    held("AS604_MARKER_FAILED_PASS_BLOCKS_READ") { latched.get(id, "notes", "Note.md") }
    yes(sameRevision.reads == deniedReads && sameRevision.writes == 0 && sameRevision.userReads == 0,
        "AS604_MARKER_FAILED_PASS_NO_MORE_IO")
    latched.beginPoll(); put(latched, "NextPass.md")
    yes(sameRevision.writes == 1 && sameRevision.reads == deniedReads + 1, "AS604_MARKER_FRESH_PASS_RELEASES_LATCH")
    latched.close()

    val dependency = Store(); val afterDependencies = PlainVerbs(PlainDestinations(work)) { dependency }
    afterDependencies.resume(); afterDependencies.list(id, "notes"); var attemptAdmitted = false
    held("AS604_MARKER_AFTER_DEPENDENCY_ADMISSION") {
        put(afterDependencies, "Dependency.md") {
            attemptAdmitted = true
            dependency.remote = PlainRead(("b".repeat(32) + "\n").toByteArray(), "r1")
        }
    }
    yes(attemptAdmitted && dependency.writes == 0, "AS604_MARKER_AFTER_DEPENDENCY_ADMISSION")
    afterDependencies.close()

    val revision = Store(); val pinnedPass = PlainVerbs(PlainDestinations(work)) { revision }
    pinnedPass.resume(); pinnedPass.list(id, "notes")
    revision.beforePut = { revision.remote = PlainRead((expected + "\n").toByteArray(), "r2") }
    held("AS604_MARKER_WRITE_REVISION_MUST_MATCH_PASS") { put(pinnedPass, "Revision.md") }
    revision.beforePut = {}; pinnedPass.beginPoll(); put(pinnedPass, "LaterRevision.md")
    yes(revision.writes == 1, "AS604_MARKER_CHANGED_REVISION_WAITED_FOR_NEXT_PASS")
    pinnedPass.close()

    val advancing = Store(); val generation = PlainVerbs(PlainDestinations(work)) { advancing }
    generation.resume(); generation.list(id, "notes"); val generationReads = advancing.reads
    advancing.afterMarkerRead = { generation.beginPoll() }
    val stalePass = runCatching { put(generation, "OldPass.md") }.exceptionOrNull()
    yes(stalePass is Refusal && stalePass.code == "PAUSED" && advancing.writes == 0, "AS604_MARKER_PASS_CHANGED_DURING_PROBE")
    put(generation, "NewPass.md")
    yes(advancing.writes == 1 && advancing.reads == generationReads + 2, "AS604_MARKER_NEW_PASS_REPROVES_AFTER_STALE_PROBE")
    generation.close()

    val standalone = Store(); val oneAtATime = PlainVerbs(PlainDestinations(work)) { standalone }
    put(oneAtATime, "One.md")
    standalone.beforePut = { standalone.remote = PlainRead(("b".repeat(32) + "\n").toByteArray(), "r1") }
    held("AS604_MARKER_STANDALONE_NEW_PASS") { put(oneAtATime, "Two.md") }
    yes(standalone.writes == 1, "AS604_MARKER_STANDALONE_NEW_PASS")
    oneAtATime.close()

    val targeted = Store(); val targetedWriter = PlainVerbs(PlainDestinations(work)) { targeted }
    targeted.writeMetadata = { listOf(PlainFile(SyncProtocol.PLAIN_MARKER, "r1", 33)) }
    targetedWriter.resume(); targetedWriter.list(id, "notes")
    val targetedBodies = targeted.reads; val targetedLists = targeted.lists
    put(targetedWriter, "TargetedOne.md"); put(targetedWriter, "TargetedTwo.md")
    yes(targeted.metadataReads == 1 && targeted.reads == targetedBodies && targeted.lists == targetedLists && targeted.writes == 2,
        "AS604_MARKER_TARGETED_WRITE_ONE_REQUEST")
    targetedWriter.close()
    for (variant in listOf("missing", "changed", "wrongName")) {
        val denied = Store(); val deniedWriter = PlainVerbs(PlainDestinations(work)) { denied }
        deniedWriter.resume(); deniedWriter.list(id, "notes")
        denied.writeMetadata = { when (variant) {
            "missing" -> emptyList()
            "changed" -> listOf(PlainFile(SyncProtocol.PLAIN_MARKER, "r2", 33))
            else -> listOf(PlainFile("Note.md", "r1", 33))
        } }
        val bodies = denied.reads; val listings = denied.lists
        held("AS604_MARKER_TARGETED_HOLD_" + variant) { put(deniedWriter, "Denied.md") }
        denied.writeMetadata = { listOf(PlainFile(SyncProtocol.PLAIN_MARKER, "r1", 33)) }
        held("AS604_MARKER_TARGETED_LATCH_" + variant) { put(deniedWriter, "StillDenied.md") }
        yes(denied.metadataReads == 1 && denied.reads == bodies && denied.lists == listings && denied.writes == 0,
            "AS604_MARKER_TARGETED_NO_FALLBACK_" + variant)
        deniedWriter.close()
    }
    val targetedRace = Store(); val targetedGeneration = PlainVerbs(PlainDestinations(work)) { targetedRace }
    targetedGeneration.resume(); targetedGeneration.list(id, "notes")
    targetedRace.writeMetadata = { targetedGeneration.beginPoll(); listOf(PlainFile(SyncProtocol.PLAIN_MARKER, "r1", 33)) }
    val staleMetadata = runCatching { put(targetedGeneration, "StaleMetadata.md") }.exceptionOrNull()
    yes(staleMetadata is Refusal && staleMetadata.code == "PAUSED" && targetedRace.writes == 0,
        "AS604_MARKER_TARGETED_PASS_CHANGED_DURING_PROBE")
    targetedGeneration.close()
    return JSONObject().put("checks", checks).put("firstBody", true).put("idleListingOnly", true).put("changedMissingAndWriteHeld", true)
        .put("oneBodyPerWritingPass", true).put("failedPassLatched", true).put("stalePassFenced", true).put("targetedRevisionProof", true)
}

fun main(args: Array<String>) {
    if (args.size == 2 && args[0] == "forget") { println(plainForgetCase(File(args[1]))); return }
    val work = File(args.single())
    println(JSONObject().put("plain", plainFilesCases(File(work, "plain"))).put("spool", plainSpoolCases(File(work, "spool")))
        .put("stores", plainStoreSafetyCases(File(work, "stores"))).put("androidExecuted", false))
}

internal class PlainMemoryStore : PlainStore {
    override fun markers() = listOf(PlainRead(("a".repeat(32) + "\n").toByteArray(), "marker"))
    override fun markerRows() = listOf(PlainFile(SyncProtocol.PLAIN_MARKER, "marker", 33))

    val files = HashMap<String, Pair<ByteArray, String>>()
    var puts = 0
    var commitThenThrow = false
    var afterPut: () -> Unit = {}
    override fun list(area: String) = files.filterKeys { it.startsWith("$area/") }.map { (k, v) -> PlainFile(k.substringAfter('/'), v.second, v.first.size.toLong()) }
    override fun get(area: String, name: String) = files["$area/$name"]?.let { PlainRead(it.first.copyOf(), it.second) }
    override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String {
        val old = files["$area/$name"]
        if (when (condition) { PlainCondition.IfAbsent -> old != null; is PlainCondition.IfRev -> old?.second != condition.rev }) throw PlainConflict()
        beforeWrite()
        val rev = "r${++puts}"; files["$area/$name"] = bytes.copyOf() to rev
        afterPut()
        if (commitThenThrow) { commitThenThrow = false; throw Refusal("NETWORK", "synthetic unconfirmed response") }
        return rev
    }
    override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit): Boolean {
        val old = files["$area/$name"] ?: return false
        if (old.second != ifRev) throw PlainConflict()
        beforeWrite()
        files.remove("$area/$name"); return true
    }
}

fun plainSpoolCases(work: File): JSONObject {
    work.mkdirs()
    var checks = 0
    val cells = JSONObject()
    fun yes(value: Boolean, label: String) { check(value) { label }; checks++ }
    fun refuses(code: String, operation: () -> Unit) { val got = try { operation(); null } catch (error: Refusal) { error.code }; yes(got == code, "Expected $code, got $got") }
    fun cell(name: String, operation: () -> Unit) { val before = checks; operation(); cells.put(name, checks - before) }
    val destinations = PlainDestinations(File(work, "places"))
    val id = destinations.approve("webdav", "https://fixture.invalid/", "Notes", true, true, "a".repeat(32))
    val other = destinations.approve("webdav", "https://fixture.invalid/", "Elsewhere", true, true, "a".repeat(32))
    val memory = PlainMemoryStore(); var opens = 0
    val verbs = PlainVerbs(destinations) { opens++; memory }
    val root = File(work, "spool")
    val queue = PlainSpool(root, 4096)
    val bytes = "# Note\r\n\uFEFFexact\n".toByteArray(); val hash = SyncPolicy.digest(bytes)
    fun stage(name: String, rev: String? = null, destination: String = id) = queue.stage(destination, "notes", name, bytes.size.toLong(), hash, rev == null, rev, bytes.inputStream())
    cell("completeAndDurable") {
        refuses("DIGEST") { queue.stage(id, "notes", "Bad.md", bytes.size + 1L, hash, true, null, bytes.inputStream()) }
        refuses("DIGEST") { queue.stage(id, "notes", "Bad.md", bytes.size.toLong(), "0".repeat(64), true, null, bytes.inputStream()) }
        yes(queue.jobs().isEmpty(), "failed complete-stream checks publish nothing")
        val job = stage("A.md")
        val duplicateInput = object : java.io.ByteArrayInputStream(bytes) {
            override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                yes(root.listFiles().orEmpty().none { it.name.endsWith(".pending") }, "a duplicate is checked without staging a second body")
                return super.read(buffer, offset, length)
            }
        }
        yes(queue.stage(id, "notes", "A.md", bytes.size.toLong(), hash, true, null, duplicateInput) == job && queue.jobs().size == 1, "an exact retry does not duplicate retained work")
        yes(PlainSpool(root).jobs() == listOf(job) && job.body.readBytes().contentEquals(bytes), "restart keeps body and original precondition together")
        val abandoned = File(root, ".${"e".repeat(32)}.pending").apply { mkdirs(); File(this, "body").writeText("partial") }
        yes(PlainSpool(root).recovered == 1 && !abandoned.exists() && queue.jobs() == listOf(job), "only unpublished abandoned staging is removed")
        refuses("STORAGE") { PlainSpool(File(work, "small"), 1).stage(id, "notes", "A.md", bytes.size.toLong(), hash, true, null, bytes.inputStream()) }
    }
    cell("unknownCommitReadback") {
        val job = queue.jobs().single()
        memory.commitThenThrow = true
        refuses("NETWORK") { queue.transfer(job, verbs) }
        yes(queue.jobs() == listOf(job) && memory.puts == 1, "unknown committed outcome retains upload")
        val restarted = PlainSpool(root)
        yes(restarted.transfer(job, verbs) == "r1" && memory.puts == 1 && restarted.jobs().isEmpty(), "retry reads back exact bytes without a second PUT")
    }
    cell("staleConditionNeverOverwrites") {
        val job = stage("A.md", "r1")
        val foreign = "another app's newer words".toByteArray()
        memory.files["notes/A.md"] = foreign to "r2"
        refuses("CONFLICT") { queue.transfer(job, verbs) }
        yes(memory.files.getValue("notes/A.md").first.contentEquals(foreign) && queue.jobs().contains(job), "stale replay preserves both newer remote words and queued original")
        val unapproved = stage("Elsewhere.md", destination = other)
        destinations.forget(other)
        val before = opens
        refuses("NOT_CONFIGURED") { queue.transfer(unapproved, verbs) }
        yes(opens == before && queue.jobs().contains(unapproved), "forgotten binding cannot be redirected or discarded")
    }
    cell("retirementRestart") {
        val retiredRoot = File(work, "retirement"); val retired = PlainSpool(retiredRoot)
        val job = retired.stage(id, "notes", "Retired.md", bytes.size.toLong(), hash, true, null, bytes.inputStream())
        memory.files["notes/Retired.md"] = bytes to "retired-r1"
        val failedBarrier = FileDurability { dir ->
            if (dir == retiredRoot) throw Refusal("STORAGE", "injected retirement barrier")
            Durable.JVM.syncDirectory(dir)
        }
        refuses("STORAGE") { PlainSpool(retiredRoot, durability = failedBarrier).transfer(job, verbs) }
        val completed = File(retiredRoot, ".${job.id}.complete")
        yes(completed.isDirectory && !File(retiredRoot, job.id).exists(), "retirement failure leaves a whole completed directory, never a partial published job")
        var barriers = 0
        val recoveryBarrier = FileDurability { dir ->
            if (dir == retiredRoot && barriers++ == 0) yes(File(completed, "body").isFile, "recovery syncs retirement before deleting its bytes")
            Durable.JVM.syncDirectory(dir)
        }
        yes(PlainSpool(retiredRoot, durability = recoveryBarrier).jobs().isEmpty() && !completed.exists(), "restart completes retired cleanup without blocking the queue")
    }
    cell("pauseDuringStagingAndCommit") {
        val before = queue.jobs()
        val admitted = verbs.admission()
        val input = object : java.io.ByteArrayInputStream(bytes) {
            override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                val n = super.read(buffer, offset, length)
                verbs.pause()
                return n
            }
        }
        refuses("PAUSED") { queue.stage(id, "notes", "Interrupted.md", bytes.size.toLong(), hash, true, null, input, admitted) }
        yes(queue.jobs() == before, "pause in the stream leaves no published partial job")
        verbs.resume()
        val committed = stage("PausedCommit.md")
        memory.afterPut = { verbs.pause() }; memory.commitThenThrow = true
        refuses("NETWORK") { queue.transfer(committed, verbs, verbs.admission()) }
        yes(queue.jobs().contains(committed), "pause after an unknown committed PUT retains the original")
        memory.afterPut = {}; verbs.resume()
        val puts = memory.puts
        queue.transfer(committed, verbs, verbs.admission())
        yes(memory.puts == puts && !queue.jobs().contains(committed), "explicit resume verifies the committed bytes without repeating the write")
    }
    cell("receiptIntegrity") {
        val sealedRoot = File(work, "sealed-receipt"); val sealed = PlainSpool(sealedRoot)
        val job = sealed.stage(id, "notes", "A.md", bytes.size.toLong(), hash, true, null, bytes.inputStream())
        val receipt = File(job.body.parentFile, "receipt")
        val record = receipt.readBytes()
        val marker = "A.md".toByteArray()
        val at = (0..record.size - marker.size).first { index -> record.copyOfRange(index, index + marker.size).contentEquals(marker) }
        record[at] = 'B'.code.toByte(); receipt.writeBytes(record)
        refuses("STORAGE") { PlainSpool(sealedRoot).jobs() }
        yes(job.body.isFile && receipt.isFile, "valid-grammar metadata corruption is retained and cannot redirect an upload")
    }
    cell("pauseAndCorruption") {
        val admission = verbs.admission()
        verbs.pause(); verbs.resume()
        refuses("PAUSED") { admission() }
        val before = queue.jobs()
        refuses("PAUSED") { queue.stage(id, "notes", "Canceled.md", bytes.size.toLong(), hash, true, null, bytes.inputStream(), admission) }
        yes(queue.jobs() == before, "canceled pre-admission stream publishes nothing")
        val corrupt = stage("Corrupt.md")
        corrupt.body.writeBytes(ByteArray(bytes.size))
        refuses("STORAGE") { PlainSpool(root).jobs() }
        yes(corrupt.body.exists(), "damaged committed upload is retained")
    }
    cell("pausedHttpCannotRevive") {
        lateinit var http: PlainHttp
        var sends = 0
        val exchange = object : Exchange {
            override fun abort() {}
            override fun send(request: Exchange.Request, sink: java.io.OutputStream, maxBytes: Long): Exchange.Response {
                http.pause(); http.resume()
                request.admission?.invoke()
                sends++
                return Exchange.Response(200, emptyMap(), 0)
            }
        }
        http = PlainHttp(exchange, "fixture")
        refuses("PAUSED") { http.send("PUT", "https://fixture.invalid/A.md", emptyList(), bytes) }
        yes(sends == 0, "pause followed by resume cannot admit an older HTTP request")
    }
    cell("pauseBetweenStoreRequests") {
        val destinations = PlainDestinations(File(work, "multi-request-destinations"))
        val destination = destinations.approve("dropbox", "fixture", "Notes", true, true, "a".repeat(32))
        lateinit var verbs: PlainVerbs
        var requests = 0; var tokens = 0
        val exchange = object : Exchange {
            override fun abort() {}
            override fun send(request: Exchange.Request, sink: java.io.OutputStream, maxBytes: Long): Exchange.Response {
                request.admission?.invoke(); requests++
                val body = "{\"id\":\"id:enrolled\",\".tag\":\"folder\",\"path_lower\":\"/notes\"}".toByteArray()
                sink.write(body); return Exchange.Response(200, emptyMap(), body.size.toLong())
            }
        }
        val store = DropboxPlainStore("Notes", {
            if (++tokens == 2) { verbs.pause(); verbs.resume() }
            "fixture-token"
        }, exchange, "id:enrolled")
        verbs = PlainVerbs(destinations) { store }
        refuses("PAUSED") { verbs.put(destination, "notes", "Note.md", bytes, bytes.size.toLong(), hash, true, null) }
        yes(requests == 1, "pause after folder validation prevents the old operation's upload even after resume")
    }
    cell("pauseWhileSocketOpens") {
        lateinit var http: PlainHttp
        val sent = java.io.ByteArrayOutputStream(); var closed = false
        val socket = object : java.net.Socket() {
            override fun setSoTimeout(timeout: Int) {}
            override fun getOutputStream(): java.io.OutputStream = sent
            override fun getInputStream(): java.io.InputStream = "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n".byteInputStream()
            override fun close() { closed = true }
        }
        http = PlainHttp(SocketExchange { _, _ -> http.pause(); http.resume(); socket }, "fixture")
        refuses("PAUSED") { http.send("PUT", "https://fixture.invalid/A.md", emptyList(), bytes) }
        yes(sent.size() == 0 && closed, "a socket opened across pause is closed before headers, bearer or body are sent")
    }
    return JSONObject().put("checks", checks).put("cells", cells).put("androidExecuted", false)
}

fun plainStoreSafetyCases(work: File): JSONObject {
    work.mkdirs()
    var checks = 0
    val cells = JSONObject()
    fun yes(value: Boolean, label: String) { check(value) { label }; checks++ }
    fun refuses(code: String, operation: () -> Unit) { val got = try { operation(); null } catch (e: Refusal) { e.code }; yes(got == code, "Expected $code, got $got") }
    fun cell(name: String, operation: () -> Unit) { val before = checks; operation(); cells.put(name, checks - before) }
    class Answer(val status: Int, val bytes: ByteArray = ByteArray(0), val headers: Map<String, String> = emptyMap())
    fun exchange(answer: (Exchange.Request) -> Answer) = object : Exchange {
        override fun abort() {}
        override fun send(request: Exchange.Request, sink: java.io.OutputStream, maxBytes: Long): Exchange.Response {
            request.admission?.invoke()
            val value = answer(request); check(value.bytes.size <= maxBytes); sink.write(value.bytes)
            return Exchange.Response(value.status, value.headers, value.bytes.size.toLong())
        }
    }
    fun json(value: JSONObject) = value.toString().toByteArray()
    val note = "# Approved folder\n".toByteArray()
    for (contentBound in listOf(true, false)) cell(if (contentBound) "webDavContentTagWithClock" else "webDavClockOnlyTagRefused") {
        class Revision(val bytes: ByteArray, val etag: String, val seconds: Long)
        val root = "/dav/Notes/"
        val original = Revision(note.copyOf(), "\"original-note\"", 1796299200)
        val files = hashMapOf(root + "Original.md" to original)
        val writes = mutableListOf<Revision>()
        var nonProbeMutations = 0
        val store = WebDavPlainStore("https://dav.fixture.invalid/dav/", "Notes", { WebDavCredential.of("person", "fixture") }, exchange { request ->
            val path = java.net.URI(request.url).path
            val headers = request.headers.associate { it.first.lowercase() to it.second }
            if (request.method in listOf("PUT", "DELETE") && !path.startsWith(root + WebDavPlainStore.CHECK + "-")) nonProbeMutations++
            val old = files[path]
            when (request.method) {
                "PROPFIND" -> {
                    check(path == root.trimEnd('/'))
                    Answer(207, ("<d:multistatus xmlns:d=\"DAV:\"><d:response><d:href>$root</d:href><d:propstat>" +
                        "<d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status>" +
                        "</d:propstat></d:response></d:multistatus>").toByteArray())
                }
                "PUT" -> if (headers["if-none-match"] == "*" && old != null || headers["if-match"] != null && headers["if-match"] != old?.etag) Answer(412)
                    else {
                        val body = request.bodyBytes!!.copyOf()
                        val seconds = original.seconds + writes.size
                        val identity = if (contentBound) SyncPolicy.digest(body) else "fixed-file-identity"
                        val next = Revision(body, "\"$identity-$seconds-${body.size}\"", seconds)
                        files[path] = next; writes += next
                        Answer(if (old == null) 201 else 204, headers = mapOf("ETag" to next.etag))
                    }
                "GET" -> if (old == null) Answer(404) else Answer(200, old.bytes, mapOf("ETag" to old.etag,
                    "Last-Modified" to java.time.format.DateTimeFormatter.RFC_1123_DATE_TIME.format(java.time.Instant.ofEpochSecond(old.seconds).atZone(java.time.ZoneOffset.UTC))))
                "DELETE" -> if (old == null) Answer(404) else if (headers["if-match"] != old.etag) Answer(412)
                    else { files.remove(path); Answer(204) }
                else -> error("Unexpected WebDAV request ${request.method}")
            }
        })
        try {
            val result = runCatching { store.connect() }
            yes(writes.size == 3 && writes[1].bytes.size == writes[2].bytes.size && writes[1].seconds + 1 == writes[2].seconds,
                "the equal-size probe revisions cross one whole-second boundary")
            yes(nonProbeMutations == 0 && files[root + "Original.md"] === original && original.bytes.contentEquals(note),
                "setup keeps the existing note's exact bytes and version")
            if (contentBound) {
                result.getOrThrow()
                yes(files.keys == setOf(root + "Original.md"), "a content-bound tag with time and size stays valid and cleans its own probe")
            } else {
                val refusal = result.exceptionOrNull()
                yes(refusal is Refusal && refusal.code == "CONDITIONAL", "AS644_WEBDAV_CLOCK_ONLY_REVISION_ADMITTED")
                yes(files.values.any { it === writes.last() }, "the refused server grants no cleanup authority")
            }
        } finally { store.close() }
    }
    cell("s3RequiresConditionalDelete") {
        for (honors in listOf(false, true)) {
            val files = hashMapOf("/bucket/Notes/Original.md" to note)
            var noteRequests = 0
            val store = S3PlainStore("https://s3.fixture.invalid", "bucket", "us-east-1", "Notes", { S3Key("fixture-access", "fixture-secret") }, exchange { request ->
                val name = java.net.URI(request.url).path
                if (name.endsWith("Original.md")) noteRequests++
                val old = files[name]
                val tag = old?.let { "\"${SyncPolicy.digest(it)}\"" }
                val headers = request.headers.associate { it.first.lowercase() to it.second }
                when (request.method) {
                    "PUT" -> if (headers["if-none-match"] == "*" && old != null || headers["if-match"] != null && headers["if-match"] != tag) Answer(412)
                        else { val body = request.bodyBytes ?: ByteArray(0); files[name] = body; Answer(200, headers = mapOf("etag" to "\"${SyncPolicy.digest(body)}\"")) }
                    "HEAD" -> if (tag == null) Answer(404) else Answer(200, headers = mapOf("etag" to tag))
                    "DELETE" -> if (honors && headers["if-match"] != tag) Answer(412) else { files.remove(name); Answer(204) }
                    else -> error("Unexpected request ${request.method}")
                }
            })
            if (honors) { store.connect(); yes(files.keys == setOf("/bucket/Notes/Original.md"), "successful checks clean only their own diagnostic") }
            else refuses("CONDITIONAL") { store.connect() }
            yes(noteRequests == 0 && files["/bucket/Notes/Original.md"]!!.contentEquals(note), "a broken DELETE condition never reaches an existing note")
            store.close()
        }
    }
    cell("dropboxUsesEnrolledFolderId") {
        val calls = mutableListOf<String>()
        val store = DropboxPlainStore("Old name", { "fixture-bearer" }, exchange { request ->
            val operation = java.net.URI(request.url).path.substringAfterLast('/')
            val args = if (operation == "download") JSONObject(request.headers.single { it.first == "Dropbox-API-Arg" }.second)
                else JSONObject(String(request.bodyBytes!!))
            calls += args.getString("path")
            when (operation) {
                "get_metadata" -> Answer(200, json(JSONObject().put(".tag", "folder").put("id", "id:approved").put("path_lower", "/renamed")))
                "download" -> Answer(200, note, mapOf("dropbox-api-result" to JSONObject().put(".tag", "file").put("id", "id:note").put("name", "Note.md").put("path_lower", "/renamed/note.md").put("rev", "abcdef123456").put("size", note.size).toString()))
                else -> error("Unexpected Dropbox operation")
            }
        }, "id:approved")
        yes(store.get("notes", "Note.md")!!.bytes.contentEquals(note), "renaming the approved folder keeps its exact bytes reachable")
        yes(calls == listOf("id:approved", "id:approved/Note.md"), "replacing the old display path cannot redirect transfer")
        store.close()
    }
    cell("dropboxMoveNeverLooksEmpty") {
        val store = DropboxPlainStore("Old name", { "fixture-bearer" }, exchange { request ->
            val operation = java.net.URI(request.url).path.substringAfterLast('/')
            if (operation == "get_metadata") Answer(200, json(JSONObject().put(".tag", "folder").put("id", "id:approved").put("path_lower", "/old")))
            else Answer(200, json(JSONObject().put("cursor", "fixture").put("has_more", false).put("entries", org.json.JSONArray().put(JSONObject().put(".tag", "file")
                .put("name", "Note.md").put("path_lower", "/new/deeper/note.md").put("rev", "abcdef123456").put("size", note.size)))))
        }, "id:approved")
        refuses("AUTHORITY") { store.list("notes") }
        store.close()
    }
    cell("oneDriveRequiresSingleObservedTag") {
        val realTag = "\"{01234567-89ab-cdef-0123-456789abcdef},1\""
        var returned = realTag
        val sent = mutableListOf<Pair<String, String>>()
        val store = OneDrivePlainStore("Notes", { "fixture-bearer" }, exchange { request ->
            val path = java.net.URI(request.url).path
            if (path.endsWith("/items/approved")) {
                Answer(200, json(JSONObject().put("id", "approved").put("folder", JSONObject())
                    .put("parentReference", JSONObject().put("driveId", "drive"))))
            } else {
                val row = JSONObject().put("id", "note-id").put("name", "Note.md").put("size", note.size)
                    .put("parentReference", JSONObject().put("id", "approved").put("driveId", "drive"))
                    .put("file", JSONObject()).put("eTag", returned)
                if (request.method != "GET") sent += request.method to request.headers.single { it.first == "If-Match" }.second
                Answer(200, json(row))
            }
        }, "approved")
        store.connect()
        val observed = store.locate("notes", "note-id")!!.rev
        yes(observed == realTag, "OneDrive preserves its quoted comma-containing tag")
        for (invalid in listOf("*", "\"one\",\"two\"", "W/\"weak\"")) {
            returned = invalid
            refuses("AUTHORITY") { store.locate("notes", "note-id") }
            refuses("CONDITIONAL") { store.put("notes", "Note.md", note, PlainCondition.IfRev(invalid)) }
            refuses("CONDITIONAL") { store.remove("notes", "Note.md", invalid) }
            refuses("CONDITIONAL") { store.move("notes", "note-id", "Note.md", invalid) }
        }
        yes(sent.isEmpty(), "no invalid revision was sent to OneDrive")
        returned = realTag
        yes(store.put("notes", "Note.md", note, PlainCondition.IfRev(observed)) == realTag, "a valid edit returns its receipt")
        yes(sent == listOf("PUT" to realTag), "the edit used the exact revision read")
        store.close()
    }
    cell("oneDriveUsesEnrolledFolderId") {
        val calls = mutableListOf<String>()
        val store = OneDrivePlainStore("Old name", { "fixture-bearer" }, exchange { request ->
            val uri = java.net.URI(request.url); calls += uri.path
            when {
                uri.path.endsWith("/items/approved") -> Answer(200, json(JSONObject().put("id", "approved").put("name", "Renamed").put("folder", JSONObject())))
                uri.path.endsWith("/items/approved/delta") -> Answer(200, json(JSONObject().put("value", org.json.JSONArray()).put("@odata.deltaLink", "https://graph.microsoft.com/v1.0/me/drive/items/approved/delta?token=fixture")))
                else -> error("Folder path was re-resolved: ${uri.path}")
            }
        }, "approved")
        yes(store.list("notes").isEmpty(), "the approved folder is readable by its stable ID")
        yes(calls == listOf("/v1.0/me/drive/items/approved", "/v1.0/me/drive/items/approved/delta"), "no named-path replacement or new folder is visited")
        store.close()
    }
    cell("oneDriveTempauthBearerOn401") {
        var retired = false
        var denyBearer = false
        var downloadUrl = "https://contoso.sharepoint.com/personal/file"
        var uploadUrl = "https://my.microsoftpersonalcontent.com/upload/session1"
        val fileAuth = mutableListOf<String?>()
        val big = ByteArray(5 * 1024 * 1024 + 11) { (it * 13).toByte() }
        val store = OneDrivePlainStore("Notes", { "fixture-bearer" }, exchange { request ->
            val uri = java.net.URI(request.url)
            val auth = request.headers.firstOrNull { it.first.equals("Authorization", ignoreCase = true) }?.second
            if (uri.host != "graph.microsoft.com") {
                fileAuth += auth
                if (retired && auth == null) return@exchange Answer(401)
                if (!retired && auth != null) error("Unexpected bearer on bare tempauth host")
                if (retired && (denyBearer || auth != "Bearer fixture-bearer")) return@exchange Answer(401)
                return@exchange if (request.method == "GET") Answer(200, note)
                    else Answer(201, json(JSONObject().put("id", "big-id").put("name", "Big.bin").put("size", big.size)
                        .put("parentReference", JSONObject().put("id", "approved").put("driveId", "drive"))
                        .put("file", JSONObject()).put("eTag", "aTagBig")))
            }
            when {
                uri.path.endsWith("/items/approved") -> Answer(200, json(JSONObject().put("id", "approved").put("folder", JSONObject())
                    .put("parentReference", JSONObject().put("driveId", "drive"))))
                uri.path.endsWith(":/Note.md") -> Answer(200, json(JSONObject().put("id", "note-id").put("name", "Note.md").put("size", note.size)
                    .put("parentReference", JSONObject().put("id", "approved").put("driveId", "drive"))
                    .put("file", JSONObject()).put("eTag", "aTag1").put("@microsoft.graph.downloadUrl", downloadUrl)))
                uri.path.endsWith(":/createUploadSession") -> Answer(200, json(JSONObject().put("uploadUrl", uploadUrl)))
                else -> error("Unexpected Graph path: ${uri.path}")
            }
        }, "approved")
        yes(store.get("notes", "Note.md")!!.bytes.contentEquals(note) && fileAuth == listOf<String?>(null), "bare download sends no bearer")
        fileAuth.clear()
        yes(store.put("notes", "Big.bin", big, PlainCondition.IfAbsent) == "aTagBig" && fileAuth == listOf<String?>(null), "bare upload session sends no bearer")
        retired = true; fileAuth.clear()
        yes(store.get("notes", "Note.md")!!.bytes.contentEquals(note) && fileAuth == listOf(null, "Bearer fixture-bearer"), "401 download retries once with bearer")
        fileAuth.clear()
        yes(store.put("notes", "Big.bin", big, PlainCondition.IfAbsent) == "aTagBig" && fileAuth == listOf(null, "Bearer fixture-bearer"), "401 upload session PUT retries once with bearer")
        denyBearer = true; fileAuth.clear()
        refuses("AUTH") { store.get("notes", "Note.md") }
        yes(fileAuth == listOf(null, "Bearer fixture-bearer"), "second 401 triggers AUTH sign-in-again path")
        denyBearer = false; fileAuth.clear()
        for (bad in listOf("https://evil.example/file", "http://contoso.sharepoint.com/file", "https://contoso.sharepoint.com:8443/file", "https://user@contoso.sharepoint.com/file", "https://contoso.sharepoint.com/file#f")) {
            downloadUrl = bad; refuses("AUTHORITY") { store.get("notes", "Note.md") }
            uploadUrl = bad; refuses("AUTHORITY") { store.put("notes", "Big.bin", big, PlainCondition.IfAbsent) }
        }
        yes(fileAuth.isEmpty(), "no request or bearer ever reaches a disallowed host")
        store.close()
    }
    cell("driveRequiresStrongEtagBeforeApproval") {
        val calls = mutableListOf<String>()
        var probeName = ""
        fun probe(v2: Boolean): JSONObject = JSONObject().put("id", "probe-id").put(if (v2) "title" else "name", probeName)
            .put("mimeType", "application/octet-stream").put("parents", org.json.JSONArray().put(if (v2) JSONObject().put("id", "approved") else "approved"))
            .put("headRevisionId", "probe-head").put("version", "1").put(if (v2) "fileSize" else "size", "3")
            .also { if (v2) it.put("labels", JSONObject().put("trashed", false)) else it.put("trashed", false) }
        val store = DrivePlainStore("Old name", { "fixture-bearer" }, exchange { request ->
            val uri = java.net.URI(request.url); calls += request.method + " " + uri.path
            when {
                request.method == "GET" && uri.path == "/drive/v3/files/approved" -> Answer(200, json(JSONObject().put("id", "approved").put("name", "Renamed").put("mimeType", "application/vnd.google-apps.folder")))
                request.method == "GET" && uri.path.endsWith("/generateIds") -> Answer(200, json(JSONObject().put("ids", org.json.JSONArray().put("probe-id"))))
                request.method == "POST" && uri.path == "/upload/drive/v3/files" -> {
                    probeName = JSONObject(String(request.bodyBytes!!)).getString("name")
                    yes(probeName.startsWith(".rapier-plain-check-"), "capability checking creates only a disposable file")
                    Answer(200, headers = mapOf("Location" to "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=probe"))
                }
                request.method == "PUT" && uri.path == "/upload/drive/v3/files" -> {
                    yes(request.bodyBytes!!.contentEquals(byteArrayOf(0, 13, 10)), "only known disposable bytes are uploaded before proof")
                    Answer(200, json(probe(false)))
                }
                request.method == "GET" && uri.path == "/drive/v2/files/probe-id" -> Answer(200, json(probe(true)))
                else -> error("Unexpected request before capability proof: ${request.method} $uri")
            }
        }, "approved")
        refuses("CONDITIONAL") { store.connect() }
        val afterCheck = calls.size
        refuses("CONDITIONAL") { store.put("notes", "Note.md", note, PlainCondition.IfRev("r1")) }
        refuses("CONDITIONAL") { store.remove("notes", "Note.md", "r1") }
        yes(calls.size == afterCheck, "an unbound revision never reaches a provider or resolves a path")
        yes(calls.none { it.startsWith("PUT /drive/v2") || it.startsWith("PUT /upload/drive/v2") || it.startsWith("DELETE ") }, "no conditional mutation is attempted without a strong ETag")
        store.close()
    }
    return JSONObject().put("checks", checks).put("cells", cells).put("androidExecuted", false)
}
