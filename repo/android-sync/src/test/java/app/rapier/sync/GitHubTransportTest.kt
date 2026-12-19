package app.rapier.sync

import java.io.OutputStream
import java.net.URI
import java.security.MessageDigest
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], manifest = Config.NONE)
class GitHubTransportTest {
    private val selected = GitHubRepository("witness/notes", 12, "R_fixture", "main", 9, 7)
    private var requests = 0
    private val network = object : Exchange {
        override fun abort() {}
        override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
            requests++
            error("No provider request is authorized by this test")
        }
    }
    private fun approved() = GitHubPlainStore(selected, "Notes", { "ghu_fixture" }, network, "REF_fixture", "1".repeat(32))
    private fun refusal(code: String, action: () -> Unit) = assertEquals(code, assertThrows(Refusal::class.java, action).code)

    @Test fun anApprovedCourierNeedsTheImmutableCoreHeadBeforeAnyRequest() {
        approved().use { store ->
            refusal("CONDITIONAL") { store.put("notes", "Keep.md", "kept".toByteArray(), PlainCondition.IfAbsent) }
            refusal("CONDITIONAL") { store.remove("notes", "Keep.md", "b".repeat(40)) }
            refusal("CONDITIONAL") { store.commitBatch(emptyList()) }
        }
        assertEquals("AS611_GITHUB_NO_UNPINNED_REQUEST", 0, requests)
    }

    @Test fun courierScopeCannotRunSetupOrAdoptAnotherHeadAndAlwaysUnwinds() {
        approved().use { store ->
            refusal("CONDITIONAL") { store.withExpectedHead("main") {} }
            store.withExpectedHead("a".repeat(40)) {
                refusal("CONDITIONAL") { store.connect() }
                refusal("CONDITIONAL") { store.withExpectedHead("b".repeat(40)) {} }
            }
            assertThrows(IllegalStateException::class.java) {
                store.withExpectedHead("a".repeat(40)) { error("fixture interruption") }
            }
            refusal("CONDITIONAL") { store.put("notes", "Keep.md", byteArrayOf(1), PlainCondition.IfAbsent) }
        }
        assertEquals("AS611_GITHUB_SCOPE_CUSTODY", 0, requests)
    }

    @Test fun repositoryIdentityBelongsToPlaceAndBranchNamesAreValidated() {
        approved().use { assertEquals("[\"github\",\"12\",\"main\",\"Notes\"]", it.place()) }
        val recreated = GitHubPlainStore(selected.copy(repositoryId = 13), "Notes", { "ghu_fixture" }, network)
        recreated.use { assertEquals("[\"github\",\"13\",\"main\",\"Notes\"]", it.place()) }
        for (branch in listOf("../main", "heads//main", "main.lock", "main@{1}", "main\nother")) {
            refusal("AUTHORITY") { selected.copy(branch = branch) }
        }
        assertEquals(0, requests)
    }

    @Test fun reconstructedBindingCannotReplaceAnApprovedRepositoryOrBranch() {
        var saved: ByteArray? = null
        val slot = object : CredentialSlot {
            override val monitor = Any()
            override fun read() = saved?.copyOf()
            override fun write(bytes: ByteArray) { saved = bytes.copyOf() }
            override fun remove() { saved = null }
        }
        val custody = "f".repeat(32)
        val binding = GitHubPlainBinding(selected, "Notes", "REF_fixture")
        GitHubBindingSlot(custody, slot).seal(binding, false)
        val original = saved!!.copyOf()
        val restarted = GitHubBindingSlot(custody, slot)
        assertEquals(binding, restarted.read())
        refusal("AUTHORITY") { restarted.seal(binding.copy(repository = selected.copy(repositoryId = 13)), true) }
        refusal("AUTHORITY") { restarted.seal(binding.copy(branchNodeId = "REF_other"), true) }
        assertArrayEquals("AS611_GITHUB_BINDING_KEPT", original, saved)
        assertEquals(0, requests)
    }

    @Test fun bigRepositoryWalksOnlyChosenFolderAndVerifiesSpine() {
        val markerText = "1".repeat(32) + "\n"
        val outsideBytes = "export const outside = 1;\n".toByteArray()
        val guideBytes = "# Sibling Guide\n".toByteArray()
        val stayBytes = "# Stay\n".toByteArray()
        val oldBytes = "# Old\n".toByteArray()

        class FakeBigExchange : Exchange {
            val blobs = HashMap<String, ByteArray>()
            val trees = HashMap<String, List<GitHubPlainStore.TreeEntry>>()
            val dirTrees = HashMap<String, MutableSet<String>>()
            val commits = HashMap<String, Triple<Map<String, ByteArray>, String, Pair<String?, String>>>()
            val outsideTrees = HashSet<String>()
            val outsideBlobs = HashSet<String>()
            var head = ""
            var omitFolderEntry: String? = null
            var truncateFolder = false
            private var seq = 0

            fun gitId(kind: String, bytes: ByteArray): String {
                val md = MessageDigest.getInstance("SHA-1")
                md.update((kind + " " + bytes.size + "\u0000").toByteArray(Charsets.US_ASCII))
                return SyncPolicy.hex(md.digest(bytes))
            }

            fun save(files: Map<String, ByteArray>, parent: String?, message: String): String {
                val copy = files.mapValues { it.value.copyOf() }
                val dirs = sortedSetOf("")
                for (p in copy.keys) {
                    val parts = p.split('/')
                    for (len in 1 until parts.size) dirs += parts.take(len).joinToString("/")
                }
                val ids = HashMap<String, String>()
                for (dir in dirs.sortedByDescending { it.length }) {
                    val pref = if (dir.isEmpty()) "" else "$dir/"
                    val list = ArrayList<GitHubPlainStore.TreeEntry>()
                    for ((p, b) in copy) if (p.startsWith(pref)) {
                        val name = p.removePrefix(pref)
                        if (!name.contains('/')) {
                            val sha = gitId("blob", b)
                            blobs[sha] = b
                            if (!p.startsWith("docs/Notes/")) outsideBlobs += sha
                            list += GitHubPlainStore.TreeEntry(name, "blob", "100644", sha, b.size.toLong())
                        }
                    }
                    for (d in dirs) if (d.isNotEmpty() && d.startsWith(pref)) {
                        val name = d.removePrefix(pref)
                        if (!name.contains('/')) list += GitHubPlainStore.TreeEntry(name, "tree", "040000", ids.getValue(d))
                    }
                    val sha = GitHubPlainStore.treeSha(list)
                    ids[dir] = sha
                    trees[sha] = list
                    dirTrees.getOrPut(sha) { HashSet() } += dir
                    if (dir.isNotEmpty() && dir != "docs" && dir != "docs/Notes" && !dir.startsWith("docs/Notes/")) {
                        outsideTrees += sha
                    }
                }
                val rootTree = ids.getValue("")
                val rawCommit = ("tree $rootTree\n" + (parent?.let { "parent $it\n" } ?: "") +
                    "author Test <test@example.invalid> ${++seq} +0000\n" +
                    "committer Test <test@example.invalid> $seq +0000\n\n$message\n").toByteArray()
                val oid = gitId("commit", rawCommit)
                commits[oid] = Triple(copy, rootTree, parent to message)
                return oid
            }

            init {
                head = save(mapOf(
                    "monorepo/pkg-a/index.ts" to outsideBytes,
                    "docs/guide.md" to guideBytes,
                    "docs/Notes/.rapier-sync" to markerText.toByteArray(),
                    "docs/Notes/Stay.md" to stayBytes,
                    "docs/Notes/Old.md" to oldBytes,
                ), null, "initial")
            }

            override fun abort() {}

            override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
                val url = URI(request.url)
                fun reply(code: Int, json: JSONObject): Exchange.Response {
                    val b = json.toString().toByteArray(Charsets.UTF_8)
                    sink.write(b)
                    return Exchange.Response(code, emptyMap(), b.size.toLong())
                }
                if (url.path == "/graphql") {
                    val body = JSONObject(String(request.bodyBytes!!, Charsets.UTF_8))
                    val query = body.getString("query")
                    val vars = body.getJSONObject("variables")
                    if (!query.contains("createCommitOnBranch")) {
                        val target = JSONObject().put("oid", head).put("__typename", "Commit")
                        val node = JSONObject().put("id", "R_fixture")
                            .put("ref", JSONObject().put("id", "REF_fixture").put("target", target))
                        return reply(200, JSONObject().put("data", JSONObject().put("node", node)))
                    }
                    val input = vars.getJSONObject("input")
                    assertEquals(head, input.getString("expectedHeadOid"))
                    val nextFiles = commits.getValue(head).first.toMutableMap()
                    val changes = input.getJSONObject("fileChanges")
                    if (changes.has("additions")) {
                        val adds = changes.getJSONArray("additions")
                        for (i in 0 until adds.length()) {
                            val item = adds.getJSONObject(i)
                            val p = item.getString("path")
                            assertTrue("Write outside chosen folder: $p", p.startsWith("docs/Notes/"))
                            nextFiles[p] = Base64.getDecoder().decode(item.getString("contents"))
                        }
                    }
                    if (changes.has("deletions")) {
                        val dels = changes.getJSONArray("deletions")
                        for (i in 0 until dels.length()) {
                            val p = dels.getJSONObject(i).getString("path")
                            assertTrue("Delete outside chosen folder: $p", p.startsWith("docs/Notes/"))
                            nextFiles.remove(p)
                        }
                    }
                    val msgObj = input.getJSONObject("message")
                    val msg = msgObj.getString("headline") + if (msgObj.has("body")) "\n\n" + msgObj.getString("body") else ""
                    head = save(nextFiles, head, msg)
                    return reply(200, JSONObject().put("data", JSONObject().put("createCommitOnBranch", JSONObject().put("commit", JSONObject().put("oid", head)))))
                }
                val sub = url.path.removePrefix("/repos/witness/notes")
                if (sub.isEmpty()) {
                    return reply(200, JSONObject().put("id", 12L).put("node_id", "R_fixture").put("full_name", "witness/notes")
                        .put("owner", JSONObject().put("id", 7L)).put("permissions", JSONObject().put("push", true))
                        .put("archived", false).put("disabled", false))
                }
                if (sub.startsWith("/git/commits/")) {
                    val oid = sub.substringAfterLast('/')
                    val ( _, treeSha, meta) = commits.getValue(oid)
                    val parents = JSONArray().apply { meta.first?.let { put(JSONObject().put("sha", it)) } }
                    return reply(200, JSONObject().put("sha", oid).put("message", meta.second)
                        .put("tree", JSONObject().put("sha", treeSha)).put("parents", parents))
                }
                if (sub.startsWith("/git/trees/")) {
                    val oid = sub.substringAfterLast('/')
                    assertFalse("Outside subtree must never be read: $oid", oid in outsideTrees)
                    val rec = url.query == "recursive=1"
                    val isRoot = "" in dirTrees[oid].orEmpty()
                    if (rec && isRoot) {
                        return reply(200, JSONObject().put("sha", oid).put("truncated", true).put("tree", JSONArray()))
                    }
                    val arr = JSONArray()
                    fun walk(treeOid: String, pref: String) {
                        for (e in trees.getValue(treeOid)) {
                            val p = pref + e.path
                            if (p == omitFolderEntry) continue
                            val obj = JSONObject().put("path", p).put("type", e.type).put("mode", e.mode).put("sha", e.sha)
                            if (e.type == "blob") obj.put("size", e.size)
                            arr.put(obj)
                            if (rec && e.type == "tree") walk(e.sha, "$p/")
                        }
                    }
                    walk(oid, "")
                    return reply(200, JSONObject().put("sha", oid).put("truncated", rec && truncateFolder).put("tree", arr))
                }
                if (sub.startsWith("/git/blobs/")) {
                    val oid = sub.substringAfterLast('/')
                    assertFalse("Outside blob must never be read: $oid", oid in outsideBlobs)
                    val b = blobs.getValue(oid)
                    sink.write(b)
                    return Exchange.Response(200, emptyMap(), b.size.toLong())
                }
                error("Unexpected path: $sub")
            }
        }

        val fake = FakeBigExchange()
        fun openStore() = GitHubPlainStore(selected, "docs/Notes", { "ghu_fixture" }, fake, "REF_fixture", "1".repeat(32))

        openStore().use { store ->
            store.beginPoll()
            assertEquals(listOf("Old.md", "Stay.md"), store.list("notes").map { it.name }.sorted())
            val pin = store.observedHead()
            val pic = byteArrayOf(1, 2, 3, 4)
            val aud = byteArrayOf(5, 6, 7, 8)
            val note = "# Field\n![p](attachments/p.png)\n[a](audio/a.webm)\n".toByteArray()
            val writes = listOf(
                GitHubJournalWrite("1".repeat(32), "attachments", "p.png", "put", pic, PlainCondition.IfAbsent),
                GitHubJournalWrite("2".repeat(32), "audio", "a.webm", "put", aud, PlainCondition.IfAbsent),
                GitHubJournalWrite("3".repeat(32), "notes", "Field.md", "put", note, PlainCondition.IfAbsent),
                GitHubJournalWrite("4".repeat(32), "notes", "Old.md", "remove", oldBytes, PlainCondition.IfRev(GitHubPlainStore.blobSha(oldBytes))),
            )
            val batchRes = store.withExpectedHead(pin) { store.commitBatch(writes, "Rapier-Batch: unit") }
            val currentFiles = fake.commits.getValue(fake.head).first
            assertNull(currentFiles["docs/Notes/Old.md"])
            assertArrayEquals(note, currentFiles["docs/Notes/Field.md"])
            assertArrayEquals(pic, currentFiles["docs/Notes/attachments/p.png"])
            assertArrayEquals(aud, currentFiles["docs/Notes/audio/a.webm"])
            assertArrayEquals(outsideBytes, currentFiles["monorepo/pkg-a/index.ts"])

            fake.head = fake.save(currentFiles + ("docs/guide.md" to "# Updated Sibling\n".toByteArray()), fake.head, "outside")
            openStore().use { recovery ->
                val recovered = recovery.recoverBatch(fake.head, pin, "Rapier-Batch: unit", writes)
                assertNotNull(recovered)
                assertEquals(batchRes.commit, recovered!!.commit)
            }
        }

        fake.omitFolderEntry = "Stay.md"
        openStore().use { store ->
            refusal("RESPONSE") { store.get("notes", "Field.md") }
        }
        fake.omitFolderEntry = null

        fake.truncateFolder = true
        openStore().use { store ->
            refusal("RESPONSE") { store.get("notes", "Stay.md") }
        }
    }
}

