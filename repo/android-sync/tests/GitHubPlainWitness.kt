package app.rapier.sync

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import java.net.URI
import java.security.MessageDigest
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject

internal class GitHubApiDouble(initial: Map<String, Leaf> = mapOf("Notes/.rapier-sync" to Leaf(("1".repeat(32) + "\n").toByteArray()))) : Exchange {
    data class Leaf(val bytes: ByteArray, val mode: String = "100644")
    data class Entry(val name: String, val type: String, val mode: String, val sha: String, val size: Long = 0)
    data class Commit(val files: Map<String, Leaf>, val tree: String, val parent: String?, val message: String)
    val requests = ArrayList<Exchange.Request>()
    val commits = LinkedHashMap<String, Commit>()
    val blobs = HashMap<String, ByteArray>()
    val trees = HashMap<String, List<Entry>>()
    val dirTrees = HashMap<String, MutableSet<String>>()
    var repositoryId = 12L; var nodeId = "R_fixture"; var branchId = "REF_fixture"; var accountId = 7L
    var head = ""
    var published = 0
    var missingBranch = false
    var truncated = false
    var truncateRootRecursive = false
    var truncateFolderRecursive = false
    var omitPath: String? = null
    var protectedStatus = 0
    var protectedGraphQL = false
    var rateGraphQL = false
    var loseReply = false
    var corruptBlob = false
    var cutBlob = false
    var beforeMutation: (() -> Unit)? = null
    var afterMutation: (() -> Unit)? = null
    var beforeHead: (() -> Unit)? = null
    var onMutation: ((Int) -> Unit)? = null
    var mutationRequests = 0
    var onHead: ((Int) -> Unit)? = null
    var headRequests = 0
    var omitCommittedPath: String? = null
    private var sequence = 0
    init { head = save(initial, null) }
    override fun abort() {}

    companion object {
        fun objectId(kind: String, bytes: ByteArray): String {
            val hash = MessageDigest.getInstance("SHA-1")
            hash.update((kind + " " + bytes.size + "\u0000").toByteArray(Charsets.US_ASCII))
            val result = hash.digest(bytes); val hex = "0123456789abcdef"
            return String(CharArray(result.size * 2) { index ->
                val value = result[index / 2].toInt() and 255
                hex[if (index % 2 == 0) value ushr 4 else value and 15]
            })
        }
    }
    fun save(source: Map<String, Leaf>, parent: String?, message: String = "fixture"): String {
        val files = source.mapValues { (_, value) -> Leaf(value.bytes.copyOf(), value.mode) }
        val directories = sortedSetOf("")
        for (path in files.keys) {
            val parts = path.split('/')
            for (length in 1 until parts.size) directories += parts.take(length).joinToString("/")
        }
        val ids = HashMap<String, String>()
        for (directory in directories.sortedByDescending { it.length }) {
            val prefix = if (directory.isEmpty()) "" else directory + "/"
            val entries = ArrayList<Entry>()
            for ((path, file) in files) if (path.startsWith(prefix)) {
                val name = path.removePrefix(prefix)
                if (!name.contains('/')) {
                    val sha = objectId("blob", file.bytes); blobs[sha] = file.bytes.copyOf()
                    entries += Entry(name, "blob", file.mode, sha, file.bytes.size.toLong())
                }
            }
            for (path in directories) if (path.isNotEmpty() && path.startsWith(prefix)) {
                val name = path.removePrefix(prefix)
                if (!name.contains('/')) entries += Entry(name, "tree", "040000", ids.getValue(path))
            }
            val sorted = entries.sortedWith { left, right ->
                GitHubPlainStore.compareTreeKeys(
                    (left.name + if (left.type == "tree") "/" else "").toByteArray(Charsets.UTF_8),
                    (right.name + if (right.type == "tree") "/" else "").toByteArray(Charsets.UTF_8),
                )
            }
            val bytes = ByteArrayOutputStream()
            for (entry in sorted) {
                bytes.write(((if (entry.mode == "040000") "40000" else entry.mode) + " " + entry.name + "\u0000").toByteArray(Charsets.UTF_8))
                bytes.write(entry.sha.chunked(2).map { it.toInt(16).toByte() }.toByteArray())
            }
            val tree = objectId("tree", bytes.toByteArray()); ids[directory] = tree; trees[tree] = sorted
            dirTrees.getOrPut(tree) { HashSet() } += directory
        }
        val tree = ids.getValue("")
        val bytes = ("tree " + tree + "\n" + (parent?.let { "parent " + it + "\n" } ?: "") +
            "author Witness <witness@example.invalid> " + (++sequence) + " +0000\n" +
            "committer Witness <witness@example.invalid> " + sequence + " +0000\n\n" + message + "\n").toByteArray()
        val oid = objectId("commit", bytes); commits[oid] = Commit(files, tree, parent, message)
        return oid
    }
    fun file(name: String): ByteArray? = commits.getValue(head).files[name]?.bytes?.copyOf()
    fun inject(name: String, bytes: ByteArray, mode: String = "100644") {
        head = save(commits.getValue(head).files + (name to Leaf(bytes, mode)), head)
    }
    fun erase(name: String) { head = save(commits.getValue(head).files - name, head) }
    private fun jsonEntry(entry: Entry, name: String) = JSONObject().put("path", name).put("type", entry.type)
        .put("mode", entry.mode).put("sha", entry.sha).apply { if (entry.type == "blob") put("size", entry.size) }
    private fun tree(oid: String, recursive: Boolean): JSONArray {
        val out = JSONArray()
        fun append(id: String, prefix: String) {
            for (entry in trees.getValue(id)) {
                val path = prefix + entry.name; out.put(jsonEntry(entry, path))
                if (recursive && entry.type == "tree") append(entry.sha, path + "/")
            }
        }
        append(oid, ""); return out
    }
    override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
        request.admission?.invoke(); requests += request
        val url = URI(request.url)
        check(url.scheme == "https" && url.host == "api.github.com" && url.rawUserInfo == null && url.rawFragment == null)
        val headers = request.headers.toMap()
        check(headers["Authorization"] == "Bearer ghu_fixture" && headers["X-GitHub-Api-Version"] == "2026-03-10" &&
            headers["User-Agent"] == "Rapier-Sync") { "fixed API admission headers" }
        fun answer(code: Int, data: JSONObject): Exchange.Response {
            val bytes = data.toString().toByteArray(Charsets.UTF_8)
            check(bytes.size <= maxBytes); sink.write(bytes); return Exchange.Response(code, emptyMap(), bytes.size.toLong())
        }
        fun denied(type: String) = answer(200, JSONObject().put("errors", JSONArray().put(JSONObject().put("type", type))))
        if (url.path == "/graphql") {
            check(request.method == "POST")
            val body = JSONObject(String(request.bodyBytes!!, Charsets.UTF_8))
            check(body.keySet() == setOf("query", "variables"))
            val query = body.getString("query"); val variables = body.getJSONObject("variables")
            if (!query.contains("createCommitOnBranch")) {
                val markerProbe = query.contains("file(path:")
                check(variables.keySet() == if (markerProbe) setOf("repository", "branch", "path") else setOf("repository", "branch"))
                check(variables.getString("branch") == "refs/heads/main")
                headRequests++; onHead?.invoke(headRequests)
                beforeHead?.let { beforeHead = null; it() }
                val target = JSONObject().put("oid", head).put("__typename", "Commit")
                if (markerProbe) {
                    check(variables.getString("path") == "Notes/.rapier-sync")
                    val file = commits.getValue(head).files[variables.getString("path")]
                    target.put("file", file?.let { JSONObject().put("oid", objectId("blob", it.bytes)).put("type", "blob")
                        .put("mode", it.mode.toInt(8)).put("size", it.bytes.size) } ?: JSONObject.NULL)
                }
                val node = if (variables.getString("repository") != nodeId) JSONObject.NULL else JSONObject().put("id", nodeId)
                    .put("ref", if (missingBranch) JSONObject.NULL else JSONObject().put("id", branchId)
                        .put("target", target))
                return answer(200, JSONObject().put("data", JSONObject().put("node", node)))
            }
            check(variables.keySet() == setOf("input"))
            val input = variables.getJSONObject("input")
            if (input.keySet() != setOf("branch", "expectedHeadOid", "message", "fileChanges")) throw Refusal("WITNESS_SCHEMA", "AS604_GITHUB_EXACT_HEAD_INPUT")
            check(input.getJSONObject("branch").keySet() == setOf("id")) { "branch accepts its documented node ID only" }
            val expected = input.getString("expectedHeadOid")
            mutationRequests++; onMutation?.invoke(mutationRequests)
            beforeMutation?.let { beforeMutation = null; it() }
            if (protectedStatus != 0) return answer(protectedStatus, JSONObject().put("error", "fixture protection"))
            if (protectedGraphQL) return denied("FORBIDDEN")
            if (rateGraphQL) return denied("RATE_LIMITED")
            if (input.getJSONObject("branch").getString("id") != branchId) return denied("NOT_FOUND")
            if (expected != head) return denied("STALE_DATA")
            val changes = input.getJSONObject("fileChanges")
            check(changes.keySet() in setOf(setOf("additions"), setOf("deletions"), setOf("additions", "deletions")))
            val files = commits.getValue(head).files.toMutableMap()
            if (changes.has("additions")) {
                val additions = changes.getJSONArray("additions"); check(additions.length() > 0)
                for (i in 0 until additions.length()) {
                    val item = additions.getJSONObject(i); check(item.keySet() == setOf("path", "contents"))
                    files[item.getString("path")] = Leaf(Base64.getDecoder().decode(item.getString("contents")))
                }
            }
            if (changes.has("deletions")) {
                val deletions = changes.getJSONArray("deletions"); check(deletions.length() > 0)
                for (i in 0 until deletions.length()) {
                    val item = deletions.getJSONObject(i); check(item.keySet() == setOf("path"))
                    if (files.remove(item.getString("path")) == null) return denied("NOT_FOUND")
                }
            }
            val message = input.getJSONObject("message")
            val committed = save(files, head, message.getString("headline") + if (message.has("body")) "\n\n" + message.getString("body") else ""); head = committed; published++
            afterMutation?.let { afterMutation = null; it() }
            if (loseReply) { loseReply = false; throw IOException("fixture lost reply after commit") }
            return answer(200, JSONObject().put("data", JSONObject().put("createCommitOnBranch", JSONObject().put("commit", JSONObject().put("oid", committed)))))
        }
        check(request.method == "GET") { "no REST publication or ref update is available" }
        check(url.path.startsWith("/repos/witness/notes"))
        val path = url.path.removePrefix("/repos/witness/notes")
        if (path.isEmpty()) return answer(200, JSONObject().put("id", repositoryId).put("node_id", nodeId).put("full_name", "witness/notes")
            .put("owner", JSONObject().put("id", accountId)).put("permissions", JSONObject().put("push", true)).put("archived", false).put("disabled", false))
        if (path.startsWith("/git/commits/")) {
            val oid = path.substringAfterLast('/'); val commit = commits.getValue(oid)
            return answer(200, JSONObject().put("sha", oid).put("message", commit.message).put("tree", JSONObject().put("sha", commit.tree))
                .put("parents", JSONArray().apply { commit.parent?.let { put(JSONObject().put("sha", it)) } }))
        }
        if (path.startsWith("/git/trees/")) {
            val oid = path.substringAfterLast('/')
            val isRecursive = url.query == "recursive=1"
            val entries = tree(oid, isRecursive)
            val dirs = dirTrees[oid].orEmpty()
            val isRootTree = "" in dirs
            val visible = JSONArray()
            for (i in 0 until entries.length()) {
                val row = entries.getJSONObject(i)
                val rowPath = row.optString("path")
                val matchesPath = { target: String? ->
                    target != null && (rowPath == target || dirs.any { d -> (if (d.isEmpty()) rowPath else "$d/$rowPath") == target })
                }
                if (matchesPath(omitPath) || published > 0 && matchesPath(omitCommittedPath)) continue
                visible.put(row)
            }
            val isTruncated = truncated || (isRecursive && isRootTree && truncateRootRecursive) ||
                (isRecursive && !isRootTree && truncateFolderRecursive)
            return answer(200, JSONObject().put("sha", oid).put("truncated", isTruncated).put("tree", visible))
        }
        check(path.startsWith("/git/blobs/") && headers["Accept"] == "application/vnd.github.raw+json") { "raw fixed-origin blob read" }
        var bytes = blobs.getValue(path.substringAfterLast('/')).copyOf()
        if (cutBlob && bytes.isNotEmpty()) bytes = bytes.copyOf(bytes.size - 1)
        if (corruptBlob && bytes.isNotEmpty()) bytes[0] = (bytes[0].toInt() xor 1).toByte()
        check(bytes.size <= maxBytes)
        sink.write(bytes); return Exchange.Response(200, emptyMap(), bytes.size.toLong())
    }
}

private fun githubStoreCases(selectedCells: Set<String> = emptySet()): JSONObject {
    var checks = 0
    val cells = JSONObject()
    val measurements = JSONObject()
    fun yes(value: Boolean, why: String) { check(value) { why }; checks++ }
    fun refuses(code: String, why: String, action: () -> Unit) {
        val error = runCatching(action).exceptionOrNull()
        yes(error is Refusal && error.code == code, why + ": expected " + code + ", got " + (error as? Refusal)?.code + " / " + error?.javaClass?.simpleName)
    }
    fun conflict(why: String, action: () -> Unit) { yes(runCatching(action).exceptionOrNull() is PlainConflict, why) }
    fun cell(name: String, action: () -> Unit) {
        if (selectedCells.isNotEmpty() && name !in selectedCells) return
        val before = checks; action(); cells.put(name, checks - before)
    }
    val selected = GitHubRepository("witness/notes", 12, "R_fixture", "main", 9, 7)
    fun store(remote: GitHubApiDouble, bound: String? = null) = GitHubPlainStore(selected, "Notes", { "ghu_fixture" }, remote, bound,
        if (bound == null) null else "1".repeat(32))
    val marker = "Notes/.rapier-sync"
    val markerBytes = ("1".repeat(32) + "\n").toByteArray()

    cell("setupAndExactBytes") {
        val remote = GitHubApiDouble(); val store = store(remote)
        store.connect()
        yes(store.provedBranchId() == "REF_fixture" && remote.published == 3, "setup proves create, replace, stale-head refusal and cleanup")
        yes(remote.commits.getValue(remote.head).files.keys == setOf(marker), "setup leaves no probe or user-file change")
        val exact = byteArrayOf(0, 1, -1, 13, 10, 0)
        val revision = store.put("attachments", "Exact.bin", exact, PlainCondition.IfAbsent)
        yes(revision == GitHubApiDouble.objectId("blob", exact), "a receipt is the exact Git blob SHA")
        yes(store.get("attachments", "Exact.bin")!!.bytes.contentEquals(exact), "binary bytes arrive unchanged")
        yes(store.put("notes", "Empty.md", ByteArray(0), PlainCondition.IfAbsent) == GitHubApiDouble.objectId("blob", ByteArray(0)), "empty file keeps its real revision")
        yes(store.list("notes").map { it.name } == listOf("Empty.md"), "public listing hides marker and probes")
        yes(store.remove("attachments", "Exact.bin", revision) && store.get("attachments", "Exact.bin") == null, "conditional deletion confirms absence")
        store.close()
    }
    cell("staleAndAbsent") {
        val remote = GitHubApiDouble(); val store = store(remote); store.connect()
        val first = "first".toByteArray(); val revision = store.put("notes", "Keep.md", first, PlainCondition.IfAbsent)
        val before = remote.published
        conflict("existing file refuses ifAbsent") { store.put("notes", "Keep.md", "second".toByteArray(), PlainCondition.IfAbsent) }
        conflict("stale replacement refuses") { store.put("notes", "Keep.md", "second".toByteArray(), PlainCondition.IfRev("0".repeat(40))) }
        conflict("stale removal refuses") { store.remove("notes", "Keep.md", "0".repeat(40)) }
        yes(!store.remove("notes", "Missing.md", revision), "confirmed absent removal makes no commit")
        yes(remote.published == before && remote.file("Notes/Keep.md")!!.contentEquals(first), "refused conditions preserve the old bytes and head")
        store.close()
    }
    cell("ancestorRewind") {
        val remote = GitHubApiDouble(); val store = store(remote); store.connect()
        val rev = store.put("notes", "Keep.md", "one".toByteArray(), PlainCondition.IfAbsent)
        store.put("notes", "Keep.md", "two".toByteArray(), PlainCondition.IfRev(rev))
        val head = remote.head; val current = remote.file("Notes/Keep.md")!!
        val before = remote.published
        remote.beforeMutation = { remote.head = remote.commits.getValue(head).parent!! }
        conflict("AS604_GITHUB_ANCESTOR_REWIND") {
            store.put("notes", "Keep.md", "three".toByteArray(), PlainCondition.IfRev(GitHubApiDouble.objectId("blob", current)))
        }
        yes(remote.published == before && String(remote.file("Notes/Keep.md")!!) == "one", "old-head child is never published after a rewind")
        store.close()
    }
    cell("forwardMovement") {
        val remote = GitHubApiDouble(); val store = store(remote); store.connect()
        val rev = store.put("notes", "Keep.md", "one".toByteArray(), PlainCondition.IfAbsent)
        val before = remote.published
        remote.beforeMutation = { remote.inject("Notes/Other.md", "other".toByteArray()) }
        conflict("forward branch movement refuses exact-head publication") { store.put("notes", "Keep.md", "two".toByteArray(), PlainCondition.IfRev(rev)) }
        yes(remote.published == before && String(remote.file("Notes/Other.md")!!) == "other" && String(remote.file("Notes/Keep.md")!!) == "one", "both files survive the rejected stale commit")
        store.close()
    }
    cell("coreObservedHeadIsNotRefreshed") {
        for (kind in listOf("create", "replace", "remove", "marker-read", "file-read")) {
            val remote = GitHubApiDouble(); val store = store(remote); store.connect()
            val first = "first".toByteArray()
            val revision = store.put("notes", "Keep.md", first, PlainCondition.IfAbsent)
            store.list("notes")
            remote.inject("Notes/Elsewhere.md", "another writer".toByteArray())
            if (kind == "marker-read") PlainMarkers.check(store, "1".repeat(32))
            if (kind == "file-read") store.get("notes", "Keep.md")
            val before = remote.published; var attempts = 0
            conflict("AS611_GITHUB_CORE_HEAD_" + kind) {
                when (kind) {
                    "replace" -> store.put("notes", "Keep.md", "next".toByteArray(), PlainCondition.IfRev(revision)) { attempts++ }
                    "remove" -> store.remove("notes", "Keep.md", revision) { attempts++ }
                    else -> store.put("notes", "New.md", "new".toByteArray(), PlainCondition.IfAbsent) { attempts++ }
                }
            }
            yes(remote.published == before && attempts == 0 && remote.file("Notes/Keep.md")!!.contentEquals(first) &&
                remote.file("Notes/New.md") == null, "the original core head refuses before any user write attempt")
            yes(String(remote.file("Notes/Elsewhere.md")!!) == "another writer", "the intervening writer remains intact")
            store.close()
        }
    }
    cell("courierPinsAndVerifiedSuccessors") {
        val remote = GitHubApiDouble(); val store = store(remote, "REF_fixture")
        val first = remote.head; var attempts = 0
        refuses("CONDITIONAL", "AS611_GITHUB_COURIER_MISSING_HEAD") {
            store.put("notes", "Keep.md", "one".toByteArray(), PlainCondition.IfAbsent) { attempts++ }
        }
        yes(remote.requests.isEmpty() && attempts == 0, "missing core head sends no provider request")
        val verified = ArrayList<String>()
        val one = store.withExpectedHead(first, { verified += it }) {
            store.put("notes", "Keep.md", "one".toByteArray(), PlainCondition.IfAbsent) { attempts++ }
        }
        yes(verified == listOf(remote.head) && remote.published == 1 && attempts == 1,
            "AS611_GITHUB_COURIER_VERIFIED_SUCCESSOR")
        yes(remote.commits.getValue(verified.single()).parent == first, "successor head has exactly the pinned parent")
        yes(remote.commits.getValue(remote.head).files.keys == setOf(marker, "Notes/Keep.md"),
            "a queued operation publishes only its one file and performs no setup probe")
        val second = verified.single()
        conflict("the same pinned head cannot authorize a second commit") {
            store.withExpectedHead(first) { store.put("notes", "Next.md", "two".toByteArray(), PlainCondition.IfAbsent) }
        }
        yes(remote.published == 1 && remote.file("Notes/Next.md") == null, "the first condition is never rebased")
        store.withExpectedHead(second, { verified += it }) {
            store.put("notes", "Next.md", "two".toByteArray(), PlainCondition.IfAbsent)
        }
        yes(verified.size == 2 && remote.commits.getValue(verified.last()).parent == second && remote.published == 2,
            "the declared verified predecessor can authorize the next operation")
        val before = remote.requests.size
        refuses("CONDITIONAL", "invalid head is rejected") { store.withExpectedHead("main") { error("unreachable") } }
        refuses("CONDITIONAL", "an operation cannot replace its own pinned head") {
            store.withExpectedHead(first) { store.withExpectedHead(second) { error("unreachable") } }
        }
        refuses("CONDITIONAL", "a queued operation cannot run capability probes") {
            store.withExpectedHead(second) { store.connect() }
        }
        yes(remote.requests.size == before, "invalid scope and queued setup send no request")
        yes(one == GitHubApiDouble.objectId("blob", "one".toByteArray()), "courier revisions match the website blob revisions")
        store.close()
    }
    cell("courierLostReplyNeverInventsAHead") {
        val remote = GitHubApiDouble(); val store = store(remote, "REF_fixture")
        val pin = remote.head; val verified = ArrayList<String>()
        remote.loseReply = true
        refuses("NETWORK", "publication lost its receipt") {
            store.withExpectedHead(pin, { verified += it }) { store.put("notes", "Keep.md", "kept".toByteArray(), PlainCondition.IfAbsent) }
        }
        yes(remote.published == 1 && verified.isEmpty(), "an uncertain mutation grants no successor authority")
        store.withExpectedHead(pin, { verified += it }) {
            yes(String(store.get("notes", "Keep.md")!!.bytes) == "kept", "uncertain readback can find the exact bytes")
        }
        yes(verified.isEmpty() && remote.published == 1, "readback never relabels an arbitrary current head as our verified commit")
        store.close()
    }
    cell("repositoryPlaceBindsIdentity") {
        val remote = GitHubApiDouble(); val store = store(remote)
        yes(store.place() == "[\"github\",\"12\",\"main\",\"Notes\"]", "place matches the website repository identity")
        val replacement = GitHubPlainStore(selected.copy(repositoryId = 13), "Notes", { "ghu_fixture" }, remote)
        yes(store.place() != replacement.place(), "a recreated repository is another destination even under the same name")
        yes(remote.requests.isEmpty(), "place contains only public already-validated destination facts")
        store.close(); replacement.close()
    }
    cell("quietPollUsesOneHeadRequest") {
        val remote = GitHubApiDouble(); val store = store(remote, "REF_fixture")
        store.connect()
        val guard = PlainMarkers.Guard("1".repeat(32))
        fun poll() {
            store.beginPoll()
            for (area in listOf("notes", "attachments", "audio")) {
                guard.check(store)
                store.list(area)
            }
        }
        poll(); remote.requests.clear(); poll()
        yes(remote.requests.size == 1, "AS611_GITHUB_QUIET_TOTAL_ONE_REQUEST")
        val request = remote.requests.single()
        yes(URI(request.url).path == "/graphql" && !String(request.bodyBytes!!).contains("createCommitOnBranch"),
            "one pinned branch-node query proves the immutable tree and marker unchanged")
        remote.inject(marker, ("2".repeat(32) + "\n").toByteArray())
        remote.requests.clear()
        refuses("AUTHORITY", "a changed quiet-pass marker holds the connection") { poll() }
        yes(remote.requests.none { URI(it.url).query == "recursive=1" }, "AS611_GITHUB_CHANGED_MARKER_BEFORE_RECURSIVE_TREE")
        store.close()
    }
    cell("targetedWriteMarkerUsesOneRequest") {
        val remote = GitHubApiDouble(); val initial = store(remote, "REF_fixture")
        val guard = PlainMarkers.Guard("1".repeat(32))
        initial.beginPoll(); guard.beginPass(); guard.check(initial); initial.list("notes")
        val pin = initial.observedHead(); remote.requests.clear()
        initial.withExpectedHead(pin) { guard.beforeWrite(initial); guard.beforeWrite(initial) }
        yes(remote.requests.size == 1 && JSONObject(String(remote.requests.single().bodyBytes!!)).getString("query").contains("file(path:"),
            "AS611_GITHUB_TARGETED_WRITE_MARKER_ONE_REQUEST")
        yes(initial.observedHead() == pin && remote.mutationRequests == 0, "a marker metadata proof changes no core observation or file")
        initial.close()
        for (kind in listOf("changed", "missing", "symlink", "head")) {
            val api = GitHubApiDouble(); val target = store(api, "REF_fixture"); val owner = PlainMarkers.Guard("1".repeat(32))
            target.beginPoll(); owner.beginPass(); owner.check(target); target.list("notes")
            val original = target.observedHead()
            when (kind) {
                "changed" -> api.inject(marker, ("2".repeat(32) + "\n").toByteArray())
                "missing" -> api.erase(marker)
                "symlink" -> api.inject(marker, markerBytes, "120000")
                else -> api.inject("Notes/Outside.md", "outside".toByteArray())
            }
            api.requests.clear()
            target.withExpectedHead(original) {
                repeat(2) { refuses(if (kind == "head") "CONFLICT" else "AUTHORITY", "a refused writing pass stays held") { owner.beforeWrite(target) } }
            }
            yes(api.requests.size == 1 && api.mutationRequests == 0 && target.observedHead() == original,
                "AS611_GITHUB_WRITE_MARKER_HOLDS_" + kind)
            target.close()
        }
    }
    cell("atomicJournalBatch") {
        val old = "remove this exact version".toByteArray()
        val remote = GitHubApiDouble(mapOf(marker to GitHubApiDouble.Leaf(markerBytes), "Notes/Old.md" to GitHubApiDouble.Leaf(old)))
        val store = store(remote, "REF_fixture"); val pin = remote.head
        val picture = byteArrayOf(0, -1, 2, 13, 10, 0)
        val note = "# Kept\n![picture](attachments/picture.bin)\n".toByteArray()
        val writes = listOf(
            GitHubJournalWrite("a".repeat(32), "attachments", "picture.bin", "put", picture, PlainCondition.IfAbsent),
            GitHubJournalWrite("b".repeat(32), "notes", "Note.md", "put", note, PlainCondition.IfAbsent,
                listOf(GitHubDependency("attachments", "picture.bin", SyncPolicy.digest(picture), picture.size.toLong()))),
            GitHubJournalWrite("c".repeat(32), "notes", "Old.md", "remove", old, PlainCondition.IfRev(GitHubApiDouble.objectId("blob", old))),
        )
        val verified = ArrayList<String>(); var attempts = 0
        val result = store.withExpectedHead(pin, { verified += it }) { store.commitBatch(writes) { attempts++ } }
        yes(remote.published == 1 && remote.mutationRequests == 1 && attempts == 1, "AS611_GITHUB_ONE_ATOMIC_BATCH_COMMIT")
        yes(verified == listOf(remote.head) && remote.commits.getValue(remote.head).parent == pin,
            "one returned commit proves every operation's common observed parent")
        yes(result.revisions == mapOf(writes[0].id to GitHubApiDouble.objectId("blob", picture), writes[1].id to GitHubApiDouble.objectId("blob", note), writes[2].id to null),
            "the batch returns exact per-operation revisions and absence")
        yes(result.expectedHead == pin && result.commit == verified.single() && result.tree == remote.commits.getValue(result.commit).tree,
            "AS611_GITHUB_BATCH_RETURNED_PUBLICATION_PROOF")
        yes(remote.file("Notes/Old.md") == null && remote.file("Notes/Note.md")!!.contentEquals(note) && remote.file("Notes/attachments/picture.bin")!!.contentEquals(picture),
            "the picture and referring note become visible together with the conditional deletion")
        val userBlobs = setOf(GitHubApiDouble.objectId("blob", picture), GitHubApiDouble.objectId("blob", note))
        yes(remote.requests.none { URI(it.url).path.substringAfterLast('/') in userBlobs }, "AS611_GITHUB_EXACT_COMMIT_TREE_IS_READBACK")
        yes(store.get("attachments", "picture.bin")!!.bytes.contentEquals(picture), "verified bytes satisfy the next exact read")
        yes(remote.requests.none { URI(it.url).path.substringAfterLast('/') in userBlobs }, "a verified tree proof does not redownload the submitted body")
        store.close()
    }
    cell("dependenciesBelongToThePinnedSnapshot") {
        val picture = "declared media".toByteArray()
        val declaration = GitHubDependency("attachments", "picture.bin", SyncPolicy.digest(picture), picture.size.toLong())
        val note = GitHubJournalWrite("a".repeat(32), "notes", "Note.md", "put", "![picture](attachments/picture.bin)".toByteArray(),
            PlainCondition.IfAbsent, listOf(declaration))
        val valid = GitHubApiDouble(mapOf(marker to GitHubApiDouble.Leaf(markerBytes), "Notes/attachments/picture.bin" to GitHubApiDouble.Leaf(picture)))
        val validStore = store(valid, "REF_fixture")
        val receipt = validStore.withExpectedHead(valid.head) { validStore.commitBatch(listOf(note)) }
        yes(receipt.revisions.size == 1 && valid.published == 1, "a dependency from the exact pinned tree authorizes its referring note")
        yes(valid.requests.count { URI(it.url).path.endsWith("/git/blobs/" + GitHubApiDouble.objectId("blob", picture)) } == 1,
            "an external dependency body is verified from its immutable pinned blob")
        validStore.close()
        for (kind in listOf("missing", "wrong-size", "wrong-hash", "removed", "conflicting", "staged-mismatch", "rewind")) {
            val source = if (kind == "missing") emptyMap() else mapOf("Notes/attachments/picture.bin" to GitHubApiDouble.Leaf(
                if (kind == "rewind") "outside original".toByteArray() else picture))
            val remote = GitHubApiDouble(source + (marker to GitHubApiDouble.Leaf(markerBytes)))
            val store = store(remote, "REF_fixture"); val pin = remote.head
            val changed = when (kind) {
                "wrong-size" -> declaration.copy(size = picture.size + 1L)
                "wrong-hash" -> declaration.copy(sha256 = "0".repeat(64))
                else -> declaration
            }
            val writes = mutableListOf(note.copy(dependencies = listOf(changed)))
            if (kind == "removed") writes += GitHubJournalWrite("b".repeat(32), "attachments", "picture.bin", "remove", picture,
                PlainCondition.IfRev(GitHubApiDouble.objectId("blob", picture)))
            if (kind == "conflicting") writes += note.copy(id = "b".repeat(32), name = "Other.md",
                dependencies = listOf(declaration.copy(sha256 = "0".repeat(64))))
            if (kind == "staged-mismatch") writes += GitHubJournalWrite("b".repeat(32), "attachments", "picture.bin", "put", "different".toByteArray(),
                PlainCondition.IfRev(GitHubApiDouble.objectId("blob", picture)))
            if (kind == "rewind") {
                remote.inject("Notes/attachments/picture.bin", picture)
                yes(store.get("attachments", "picture.bin")!!.bytes.contentEquals(picture), "an unrelated newer read once matched the declaration")
                remote.head = pin
            }
            var attempted = false
            val error = runCatching { store.withExpectedHead(pin) { store.commitBatch(writes) { attempted = true } } }.exceptionOrNull()
            yes(!attempted && remote.published == 0, "AS611_GITHUB_DEPENDENCY_BEFORE_ATTEMPT_" + kind)
            yes(error is Refusal && error.code == "DEPENDENCY", "a wrong dependency holds the complete declaration")
            store.close()
        }
    }
    cell("packingBoundsDoNotBecomeAFileLimit") {
        val remote = GitHubApiDouble(); val store = store(remote, "REF_fixture")
        val small = GitHubJournalWrite("a".repeat(32), "notes", "Note.md", "put", byteArrayOf(1), PlainCondition.IfAbsent)
        store.withExpectedHead(remote.head) {
            refuses("TOO_LARGE", "513 operations need separate declared cohorts") { store.commitBatch(List(513) { small }) }
            val bytes = ByteArray(GitHubPlainStore.MAX_BATCH_BYTES.toInt() + 1) { (it % 251).toByte() }
            val large = small.copy(area = "attachments", name = "Large.bin", bytes = bytes)
            refuses("TOO_LARGE", "a large individual body does not fit the cohort budget") { store.commitBatch(listOf(large)) }
            yes(remote.requests.isEmpty(), "packing refusals happen before any provider request")
            val result = store.commitSingle(large)
            yes(result.revisions[large.id] == GitHubApiDouble.objectId("blob", bytes) && remote.published == 1,
                "AS611_GITHUB_LARGE_SINGLE_FILE_RETAINS_SUPPORT")
        }
        store.close()
    }
    cell("batchConditionsRefuseAllBeforeAttempt") {
        for (kind in listOf("existing", "stale", "wrong-retained", "duplicate-id", "duplicate-path", "advanced-head")) {
            val old = "kept".toByteArray()
            val remote = GitHubApiDouble(mapOf(marker to GitHubApiDouble.Leaf(markerBytes), "Notes/Keep.md" to GitHubApiDouble.Leaf(old)))
            val store = store(remote, "REF_fixture"); val pin = remote.head
            val first = GitHubJournalWrite("a".repeat(32), "notes", "New.md", "put", "new".toByteArray(), PlainCondition.IfAbsent)
            val second = when (kind) {
                "existing" -> first.copy(id = "b".repeat(32), name = "Keep.md")
                "stale" -> first.copy(id = "b".repeat(32), name = "Keep.md", condition = PlainCondition.IfRev("0".repeat(40)))
                "wrong-retained" -> first.copy(id = "b".repeat(32), name = "Keep.md", op = "remove", condition = PlainCondition.IfRev(GitHubApiDouble.objectId("blob", old)))
                "duplicate-id" -> first.copy(name = "Other.md")
                "advanced-head" -> first.copy(id = "b".repeat(32), name = "Other.md")
                else -> first.copy(id = "b".repeat(32))
            }
            if (kind == "advanced-head") remote.inject("Notes/Elsewhere.md", "outside".toByteArray())
            var attempted = false
            val run = { store.withExpectedHead(pin) { store.commitBatch(listOf(first, second)) { attempted = true } }; Unit }
            val error = runCatching(run).exceptionOrNull()
            yes(!attempted && remote.published == 0 && remote.file("Notes/New.md") == null && remote.file("Notes/Keep.md")!!.contentEquals(old),
                "AS611_GITHUB_BATCH_ALL_OR_NONE_" + kind)
            if (kind.startsWith("duplicate")) yes(error is Refusal && error.code == "PROTOCOL", "ambiguous batch is refused")
            else yes(error is PlainConflict, "one failed original condition rejects the whole batch")
            store.close()
        }
    }
    cell("batchReadbackMustNameTheReturnedCommit") {
        val remote = GitHubApiDouble(); val store = store(remote, "REF_fixture")
        val write = GitHubJournalWrite("a".repeat(32), "notes", "Keep.md", "put", "submitted".toByteArray(), PlainCondition.IfAbsent)
        val pin = remote.head; val receipts = ArrayList<String>()
        remote.afterMutation = { remote.inject("Notes/Keep.md", "outside edit".toByteArray()) }
        val result = store.withExpectedHead(pin, { receipts += it }) { store.commitBatch(listOf(write)) }
        yes(receipts.size == 1 && receipts.single() != remote.head && result.revisions[write.id] == GitHubApiDouble.objectId("blob", write.bytes),
            "the exact returned immutable commit proves the submitted bytes even after an outside edit")
        yes(String(store.get("notes", "Keep.md")!!.bytes) == "outside edit", "AS611_GITHUB_OUTSIDE_CHANGE_INVALIDATES_PROOF")
        yes(String(remote.file("Notes/Keep.md")!!) == "outside edit" && remote.published == 1, "no cached proof overwrites the later edit")
        store.close()
        val missing = GitHubApiDouble(); val unconfirmed = store(missing, "REF_fixture")
        missing.omitCommittedPath = "Notes/Keep.md"; val claims = ArrayList<String>()
        conflict("a missing returned tree row is never verified") {
            unconfirmed.withExpectedHead(missing.head, { claims += it }) { unconfirmed.commitBatch(listOf(write)) }
        }
        yes(missing.published == 1 && claims.isEmpty(), "AS611_GITHUB_MISSING_RETURNED_ROW_HOLDS")
        unconfirmed.close()
    }
    cell("receiptCacheIsBoundedToOnePublication") {
        val remote = GitHubApiDouble(); val store = store(remote, "REF_fixture")
        val first = "first exact body".toByteArray()
        store.withExpectedHead(remote.head) { store.put("notes", "First.md", first, PlainCondition.IfAbsent) }
        store.withExpectedHead(remote.head) { store.put("notes", "Second.md", "next exact body".toByteArray(), PlainCondition.IfAbsent) }
        val firstSha = GitHubApiDouble.objectId("blob", first)
        val before = remote.requests.count { URI(it.url).path.endsWith("/git/blobs/" + firstSha) }
        yes(store.get("notes", "First.md")!!.bytes.contentEquals(first), "an older file still reads its exact provider bytes")
        val after = remote.requests.count { URI(it.url).path.endsWith("/git/blobs/" + firstSha) }
        yes(after == before + 1, "AS611_GITHUB_RECEIPT_CACHE_ONE_PUBLICATION")
        store.close()
    }
    cell("fiveThousandNotesUseDeclaredCohorts") {
        val remote = GitHubApiDouble(); val store = store(remote, "REF_fixture")
        val writes = (1..5000).map { index -> GitHubJournalWrite(index.toString(16).padStart(32, '0'), "notes", "Note-" + index + ".md", "put",
            ("# Note " + index + "\nExact first sync\n").toByteArray(), PlainCondition.IfAbsent) }
        val cohorts = writes.chunked(GitHubPlainStore.MAX_BATCH_OPERATIONS)
        var pin = remote.head; val result = LinkedHashMap<String, String?>()
        for (cohort in cohorts) {
            val publication = store.withExpectedHead(pin) { store.commitBatch(cohort) }
            yes(publication.expectedHead == pin && remote.commits.getValue(publication.commit).parent == pin,
                "each declared successor uses only its verified predecessor")
            result.putAll(publication.revisions); pin = publication.commit
        }
        val rawReads = remote.requests.count { URI(it.url).path.contains("/git/blobs/") }
        val graphql = remote.requests.count { URI(it.url).path == "/graphql" }
        yes(result.size == 5000 && cohorts.size == 10 && remote.published == 10 && remote.mutationRequests == 10,
            "AS611_GITHUB_5000_TEN_DECLARED_COHORTS")
        yes(rawReads == 1, "only the destination marker is downloaded in the cold 5000-note batch")
        measurements.put("firstSync5000", JSONObject().put("notes", writes.size).put("cohorts", cohorts.size)
            .put("maxOperationsPerCohort", cohorts.maxOf { it.size }).put("maxBatchBytes", GitHubPlainStore.MAX_BATCH_BYTES)
            .put("providerRequests", remote.requests.size)
            .put("graphqlRequests", graphql).put("graphqlMutations", remote.mutationRequests).put("restRequests", remote.requests.size - graphql)
            .put("rawNoteDownloads", rawReads - 1).put("sentNoteBytes", writes.sumOf { it.bytes.size.toLong() }))
        store.close()
    }
    cell("repositoryAndBranchIdentity") {
        for (kind in listOf("numeric", "node", "account", "head-node", "mutation-node", "branch")) {
            val remote = GitHubApiDouble(); val store = store(remote); store.connect()
            val before = remote.published
            when (kind) {
                "numeric" -> remote.repositoryId = 13
                "node" -> remote.nodeId = "R_replacement"
                "account" -> remote.accountId = 8
                "head-node" -> remote.beforeHead = { remote.nodeId = "R_replacement"; remote.branchId = "REF_replacement" }
                "mutation-node" -> remote.beforeMutation = { remote.nodeId = "R_replacement"; remote.branchId = "REF_replacement" }
                "branch" -> remote.branchId = "REF_replacement"
            }
            refuses("AUTHORITY", "AS604_GITHUB_IDENTITY_" + kind) { store.put("notes", "Keep.md", byteArrayOf(1), PlainCondition.IfAbsent) }
            yes(remote.published == before && remote.file("Notes/Keep.md") == null, "replaced authority receives no publication")
            store.close()
        }
        val remote = GitHubApiDouble(); remote.missingBranch = true
        refuses("AUTHORITY", "a missing branch is not an empty repository") { store(remote).get("notes", "Keep.md") }
    }
    cell("markerBeforeOtherWork") {
        val remote = GitHubApiDouble(mapOf(marker to GitHubApiDouble.Leaf(markerBytes), "Notes/Keep.md" to GitHubApiDouble.Leaf("keep".toByteArray())))
        val store = store(remote)
        PlainMarkers.check(store, "1".repeat(32))
        yes(remote.requests.none { URI(it.url).query == "recursive=1" || JSONObjectOrNull(it.bodyBytes)?.optString("query")?.contains("createCommitOnBranch") == true },
            "AS604_GITHUB_MARKER_BEFORE_LIST_OR_WRITE")
        val raw = remote.requests.filter { URI(it.url).path.contains("/git/blobs/") }
        yes(raw.size == 1 && raw.single().url.endsWith(GitHubApiDouble.objectId("blob", markerBytes)), "only the marker body is read")
        store.close()
        val vault = GitHubApiDouble(mapOf(
            marker to GitHubApiDouble.Leaf(markerBytes),
            "Notes/Keep.md" to GitHubApiDouble.Leaf("keep".toByteArray()),
            "Notes/.obsidian/snippets/theme.css" to GitHubApiDouble.Leaf("../../shared.css".toByteArray(), "120000"),
            "Notes/backup/.rapier-sync" to GitHubApiDouble.Leaf(markerBytes),
        ))
        val vaultStore = store(vault, "REF_fixture")
        vaultStore.beginPoll()
        yes(vaultStore.list("notes").map { it.name } == listOf("Keep.md"), "non-sync subdirectories never wedge Android GitHub sync")
        vaultStore.close()
        for ((label, files) in listOf(
            "missing" to mapOf("Notes/Keep.md" to GitHubApiDouble.Leaf("keep".toByteArray())),
            "changed" to mapOf(marker to GitHubApiDouble.Leaf(("2".repeat(32) + "\n").toByteArray())),
            "malformed" to mapOf(marker to GitHubApiDouble.Leaf(("X".repeat(32) + "\n").toByteArray())),
            "link" to mapOf(marker to GitHubApiDouble.Leaf(markerBytes, "120000")),
            "parent-file" to mapOf("Notes" to GitHubApiDouble.Leaf("not a directory".toByteArray())),
        )) {
            val r = GitHubApiDouble(files); val s = store(r)
            refuses("AUTHORITY", "bound " + label + " marker holds") { PlainMarkers.check(s, "1".repeat(32)) }
            yes(r.published == 0 && r.requests.none { URI(it.url).query == "recursive=1" }, "marker refusal makes no probe or recursive listing")
            s.close()
        }
    }
    cell("firstMarkerConditional") {
        val remote = GitHubApiDouble(emptyMap()); val store = store(remote)
        val bound = PlainMarkers.bind(store, null)
        yes(Regex("[a-f0-9]{32}").matches(bound) && String(remote.file(marker)!!) == bound + "\n", "explicit first connection commits the exact marker")
        val before = remote.published
        yes(PlainMarkers.bind(store, bound) == bound && remote.published == before, "the same connection never recreates its marker")
        store.close()
    }
    cell("probeSnapshotAuthority") {
        for (missingInitially in listOf(false, true)) {
            val remote = if (missingInitially) GitHubApiDouble(emptyMap()) else GitHubApiDouble()
            val store = store(remote, if (missingInitially) null else "REF_fixture")
            var attempts = 0
            remote.onHead = { count -> if (count == 2) remote.inject(marker, ("2".repeat(32) + "\n").toByteArray()) }
            refuses("AUTHORITY", "a probe cannot adopt a marker changed after its initial check") {
                store.connect()
            }
            yes(remote.published == 0 && remote.mutationRequests == 0 && attempts == 0,
                "AS604_GITHUB_PROBE_SNAPSHOT_AUTHORITY")
            yes(remote.file("Notes/Queued.md") == null, "unattempted user bytes stay unpublished")
            store.close()
        }
    }
    cell("eachProbeRaceKeepsUserUnattempted") {
        val phases = listOf("create", "replace", "stale-proof", "delete")
        for ((index, phase) in phases.withIndex()) for (change in listOf("changed", "missing")) {
            val remote = GitHubApiDouble(); val store = store(remote, "REF_fixture")
            var attempts = 0
            remote.onMutation = { count -> if (count == index + 1) {
                if (change == "missing") remote.erase(marker)
                else remote.inject(marker, ("2".repeat(32) + "\n").toByteArray())
            } }
            refuses("AUTHORITY", "AS604_GITHUB_PROBE_AUTHORITY_" + phase + "_" + change) {
                store.connect()
            }
            yes(remote.published == listOf(0, 1, 2, 2)[index] && attempts == 0 && remote.file("Notes/Queued.md") == null,
                "a raced " + phase + " probe neither commits nor marks the queued file attempted")
            yes(remote.mutationRequests == index + 1, "authority refusal performs no cleanup write into the changed destination")
            store.close()
        }
    }
    cell("approvedMarkerIsRequiredAndRecheckedBeforeProbes") {
        val remote = GitHubApiDouble()
        refuses("AUTHORITY", "an approved branch requires its persisted destination marker") {
            GitHubPlainStore(selected, "Notes", { "ghu_fixture" }, remote, "REF_fixture")
        }
        yes(remote.requests.isEmpty(), "missing approved authority makes no provider request")
        for (branch in listOf(null, "REF_fixture")) {
            val beforeSetup = GitHubApiDouble(); val store = store(beforeSetup, branch)
            PlainMarkers.check(store, "1".repeat(32))
            beforeSetup.inject(marker, ("2".repeat(32) + "\n").toByteArray())
            val before = beforeSetup.requests.size; var attempts = 0
            refuses("AUTHORITY", "an outer marker check cannot authorize a later replacement") {
                store.connect()
            }
            yes(beforeSetup.published == 0 && attempts == 0 && beforeSetup.requests.drop(before).none { URI(it.url).query == "recursive=1" },
                "changed approved or first-setup marker is refused before probe listings or mutations")
            store.close()
        }
        val healthy = GitHubApiDouble(); val cold = store(healthy, "REF_fixture")
        var userAttempts = 0
        cold.withExpectedHead(healthy.head) { cold.put("notes", "Queued.md", byteArrayOf(1), PlainCondition.IfAbsent) { userAttempts++ } }
        yes(healthy.published == 1 && userAttempts == 1, "AS611_GITHUB_COURIER_DOES_NOT_PROBE")
        cold.close()
    }
    cell("protection") {
        for (status in listOf(403, 422)) {
            val remote = GitHubApiDouble(); val store = store(remote); store.connect(); val before = remote.published
            remote.protectedStatus = status
            refuses(if (status == 403) "PERMISSION" else "HTTP", "protected branch refuses") { store.put("notes", "Keep.md", byteArrayOf(1), PlainCondition.IfAbsent) }
            yes(remote.published == before, "protection changes no head"); store.close()
        }
        val remote = GitHubApiDouble(); val store = store(remote); store.connect(); val before = remote.published
        remote.protectedGraphQL = true
        refuses("PERMISSION", "GraphQL protection is not a false receipt") { store.put("notes", "Keep.md", byteArrayOf(1), PlainCondition.IfAbsent) }
        yes(remote.published == before, "GraphQL refusal changes no head"); store.close()
    }
    cell("graphqlRateLimitStopsWithoutAnotherRequest") {
        val remote = GitHubApiDouble(); val store = store(remote, "REF_fixture")
        remote.rateGraphQL = true
        refuses("RATE", "HTTP 200 GraphQL rate limits remain rate refusals") {
            store.withExpectedHead(remote.head) { store.put("notes", "Keep.md", "kept".toByteArray(), PlainCondition.IfAbsent) }
        }
        yes(remote.headRequests == 1 && remote.mutationRequests == 1 && remote.published == 0,
            "AS611_GITHUB_RATE_LIMIT_NO_FOLLOWUP")
        store.close()
    }
    cell("lostPublicationReply") {
        val remote = GitHubApiDouble(); val store = store(remote); store.connect(); val before = remote.published
        val exact = "one publication".toByteArray(); remote.loseReply = true
        refuses("NETWORK", "lost reply remains unconfirmed") { store.put("notes", "Keep.md", exact, PlainCondition.IfAbsent) }
        yes(remote.published == before + 1, "the uncertain mutation is not replayed")
        store.close()
        val cold = store(remote, "REF_fixture")
        yes(cold.get("notes", "Keep.md")!!.bytes.contentEquals(exact) && remote.published == before + 1, "cold read can confirm bytes without another commit")
        cold.close()
    }
    cell("rawIntegrityAndCompleteTree") {
        for (kind in listOf("cut", "corrupt", "truncated")) {
            val remote = GitHubApiDouble(mapOf(marker to GitHubApiDouble.Leaf(markerBytes), "Notes/Keep.md" to GitHubApiDouble.Leaf("exact".toByteArray())))
            val store = store(remote)
            if (kind == "cut") remote.cutBlob = true
            if (kind == "corrupt") remote.corruptBlob = true
            if (kind == "truncated") remote.truncated = true
            refuses("RESPONSE", "AS604_GITHUB_INTEGRITY_" + kind) { store.get("notes", "Keep.md") }
            yes(remote.published == 0, "unreadable remote data cannot cause publication")
            store.close()
        }
    }
    cell("copyAndWriteFence") {
        val remote = GitHubApiDouble(); val store = store(remote); store.connect()
        val bytes = ByteArray(3 * 1024 * 1024) { (it % 251).toByte() }; val exact = bytes.copyOf(); var fenced = 0
        val revision = store.put("attachments", "Large.bin", bytes, PlainCondition.IfAbsent) {
            fenced++; bytes.fill(0)
        }
        yes(fenced == 1 && revision == GitHubApiDouble.objectId("blob", exact) && remote.file("Notes/attachments/Large.bin")!!.contentEquals(exact),
            "caller mutation after the write fence cannot change captured bytes")
        val before = remote.published
        refuses("PAUSED", "revocation at the write fence prevents publication") {
            store.put("notes", "Stopped.md", byteArrayOf(1), PlainCondition.IfAbsent) { store.pause() }
        }
        yes(remote.published == before && remote.file("Notes/Stopped.md") == null, "beforeWrite runs immediately before the admitted mutation")
        store.close()
    }
    cell("sealedBindingCannotRetarget") {
        var bytes: ByteArray? = null; var dropWrite = false
        val slot = object : CredentialSlot {
            override val monitor = Any()
            override fun read() = bytes?.copyOf()
            override fun write(value: ByteArray) { if (!dropWrite) bytes = value.copyOf() }
            override fun remove() { bytes = null }
        }
        val custody = "a".repeat(32)
        val owner = GitHubBindingSlot(custody, slot)
        val original = GitHubPlainBinding(selected, "Notes", "REF_fixture")
        refuses("CREDENTIAL", "published GitHub IDs cannot acquire a missing binding") { owner.seal(original, true) }
        yes(bytes == null, "missing published binding is kept missing")
        owner.seal(original, false); val saved = bytes!!.copyOf()
        yes(GitHubBindingSlot(custody, slot).read() == original, "a reconstructed owner reads the exact sealed identity")
        owner.seal(original, true)
        for (changed in listOf(
            original.copy(folder = "Other"),
            original.copy(branchNodeId = "REF_other"),
            original.copy(repository = selected.copy(repositoryId = 13)),
            original.copy(repository = selected.copy(repositoryNodeId = "R_other")),
            original.copy(repository = selected.copy(branch = "other")),
            original.copy(repository = selected.copy(accountId = 8)),
            original.copy(repository = selected.copy(installationId = 10)),
        )) {
            refuses("AUTHORITY", "AS604_GITHUB_BINDING_RETARGET") { owner.seal(changed, true) }
            yes(bytes!!.contentEquals(saved), "authority refusal leaves existing jobs' binding unchanged")
        }
        bytes = "damaged fixture".toByteArray()
        refuses("CREDENTIAL", "corrupt binding is not overwritten") { owner.seal(original, true) }
        yes(String(bytes!!) == "damaged fixture", "unreadable binding remains available for recovery")
        bytes = null; dropWrite = true
        refuses("STORAGE", "a dropped sealed write cannot approve a public ID") { owner.seal(original, false) }
        yes(bytes == null, "failed binding commit cannot fabricate an identity")
    }
    cell("invalidInputs") {
        val remote = GitHubApiDouble(); val store = store(remote)
        for (name in listOf("../outside", "a/b", "a\\b")) refuses("AUTHORITY", "path cannot escape") { store.get("notes", name) }
        refuses("AUTHORITY", "area cannot escape") { store.get("other", "Keep.md") }
        refuses("AUTHORITY", "marker is private to root notes") { store.get("attachments", SyncProtocol.PLAIN_MARKER) }
        yes(remote.requests.isEmpty(), "invalid paths make no request")
        store.pause()
        refuses("PAUSED", "pause preserves admission") { store.get("notes", "Keep.md") }
        store.close()
    }
    cell("httpRateLimitStopsWithoutAnotherRequest") {
        val remote = GitHubApiDouble(); val store = store(remote, "REF_fixture")
        remote.protectedStatus = 429
        refuses("RATE", "HTTP429 is an explicit rate refusal") {
            store.withExpectedHead(remote.head) { store.put("notes", "Keep.md", "keep".toByteArray(), PlainCondition.IfAbsent) }
        }
        yes(remote.headRequests == 1 && remote.mutationRequests == 1 && remote.published == 0,
            "AS611_GITHUB_429_STOPS_WITHOUT_FOLLOWUP")
        store.close()
    }
    cell("bigRepositoryScopedFolderAndMedia") {
        val outsideCode = "export const monorepo = true;\n".toByteArray()
        val outsideGuide = "# Docs Guide\n".toByteArray()
        val oldNote = "# Old\n".toByteArray()
        val stayNote = "# Stay\n".toByteArray()
        val remote = GitHubApiDouble(mapOf(
            "README.md" to GitHubApiDouble.Leaf("# Monorepo\n".toByteArray()),
            "monorepo/pkg-0001/index.ts" to GitHubApiDouble.Leaf(outsideCode),
            "docs/guide.md" to GitHubApiDouble.Leaf(outsideGuide),
            "docs/Notes/.rapier-sync" to GitHubApiDouble.Leaf(markerBytes),
            "docs/Notes/Old.md" to GitHubApiDouble.Leaf(oldNote),
            "docs/Notes/Stay.md" to GitHubApiDouble.Leaf(stayNote),
        ))
        remote.truncateRootRecursive = true
        fun nestedStore(bound: String? = "REF_fixture") = GitHubPlainStore(selected, "docs/Notes", { "ghu_fixture" }, remote, bound,
            if (bound == null) null else "1".repeat(32))
        val outsideBlobs = setOf(
            GitHubApiDouble.objectId("blob", "# Monorepo\n".toByteArray()),
            GitHubApiDouble.objectId("blob", outsideCode),
            GitHubApiDouble.objectId("blob", outsideGuide),
        )
        val outsideTrees = remote.dirTrees.filterValues { dirs -> dirs.all { it == "monorepo" || it.startsWith("monorepo/") } }.keys.toSet()

        val s = nestedStore()
        s.beginPoll()
        yes(s.list("notes").map { it.name }.sorted() == listOf("Old.md", "Stay.md"), "lists nested folder when root recursive tree is truncated")
        val pin = s.observedHead()
        val picture = byteArrayOf(137.toByte(), 80, 78, 71, 1, 2, 3)
        val recording = byteArrayOf(26, 69, 223.toByte(), 163.toByte(), 4, 5)
        val newNote = "# Field\n![p](attachments/sketch.png)\n[a](audio/clip.webm)\n".toByteArray()
        val batch = listOf(
            GitHubJournalWrite("1".repeat(32), "attachments", "sketch.png", "put", picture, PlainCondition.IfAbsent),
            GitHubJournalWrite("2".repeat(32), "audio", "clip.webm", "put", recording, PlainCondition.IfAbsent),
            GitHubJournalWrite("3".repeat(32), "notes", "Field.md", "put", newNote, PlainCondition.IfAbsent, listOf(
                GitHubDependency("attachments", "sketch.png", SyncPolicy.digest(picture), picture.size.toLong()),
                GitHubDependency("audio", "clip.webm", SyncPolicy.digest(recording), recording.size.toLong()),
            )),
            GitHubJournalWrite("4".repeat(32), "notes", "Old.md", "remove", oldNote, PlainCondition.IfRev(GitHubApiDouble.objectId("blob", oldNote))),
        )
        val committed = s.withExpectedHead(pin) { s.commitBatch(batch, "Rapier-Batch: big") }
        yes(remote.file("docs/Notes/Old.md") == null && remote.file("docs/Notes/Field.md")!!.contentEquals(newNote) &&
            remote.file("docs/Notes/attachments/sketch.png")!!.contentEquals(picture) &&
            remote.file("docs/Notes/audio/clip.webm")!!.contentEquals(recording), "notes, attachments and audio sync inside truncated root repo")
        yes(remote.file("monorepo/pkg-0001/index.ts")!!.contentEquals(outsideCode) &&
            remote.file("docs/guide.md")!!.contentEquals(outsideGuide), "outside files are untouched")

        remote.omitPath = "docs/Notes/Stay.md"
        val omittedProbe = nestedStore()
        refuses("RESPONSE", "omitted row fails folder tree SHA-1 check") { omittedProbe.get("notes", "Stay.md") }
        omittedProbe.close()
        remote.omitPath = null

        remote.truncateFolderRecursive = true
        val truncatedProbe = nestedStore()
        refuses("RESPONSE", "truncated chosen folder listing is refused") { truncatedProbe.get("notes", "Stay.md") }
        truncatedProbe.close()
        remote.truncateFolderRecursive = false

        remote.inject("docs/guide.md", "# Updated Docs Guide\n".toByteArray())
        val recoveryStore = nestedStore()
        val recovered = recoveryStore.recoverBatch(remote.head, pin, "Rapier-Batch: big", batch)
        yes(recovered != null && recovered.commit == committed.commit && recovered.tree == committed.tree,
            "recoverBatch proves Spine across truncated root after outside commit")
        recoveryStore.close()
        s.close()

        yes(remote.requests.none { URI(it.url).path.substringAfterLast('/') in outsideTrees || URI(it.url).path.substringAfterLast('/') in outsideBlobs },
            "no subtree or blob outside the chosen folder path is ever read")
    }
    check(selectedCells.all { cells.has(it) }) { "The requested GitHub fixture cell does not exist" }
    return JSONObject().put("checks", checks).put("counts", cells).put("cells", JSONArray(cells.keySet().sorted())).put("measurements", measurements)
}

private fun JSONObjectOrNull(bytes: ByteArray?): JSONObject? = try { bytes?.let { JSONObject(String(it, Charsets.UTF_8)) } } catch (_: Exception) { null }

fun main(args: Array<String>) { println(githubStoreCases(args.toSet())) }

