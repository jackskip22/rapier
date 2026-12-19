// SPDX-License-Identifier: AGPL-3.0-only
package app.rapier.sync

import java.net.URLEncoder
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

data class GitHubRepository(
    val repository: String, val repositoryId: Long, val repositoryNodeId: String,
    val branch: String, val installationId: Long, val accountId: Long,
) {
    companion object {
        private val OWNER = Regex("[A-Za-z0-9][A-Za-z0-9._-]{0,99}")
        private val REPO = Regex("(?!\\.\\.?$)(?!.*\\.git$)[A-Za-z0-9._-]{1,100}", RegexOption.IGNORE_CASE)
        internal val NODE = Regex("[A-Za-z0-9_=-]{1,256}")
        private val BAD_BRANCH = Regex("[\\x00-\\x20\\x7f~^:?*\\[\\\\]")
        internal fun id(value: Any?): Long? {
            val number = (value as? Number)?.toDouble() ?: return null
            return number.takeIf { it.isFinite() && it > 0 && it <= 9007199254740991.0 && it == it.toLong().toDouble() }?.toLong()
        }
        internal fun branch(value: String): Boolean = value.isNotEmpty() && value.length <= 250 && value != "@" &&
            !BAD_BRANCH.containsMatchIn(value) && !value.contains("..") && !value.contains("@{") &&
            !value.endsWith('.') && value.split('/').all { it.isNotEmpty() && !it.startsWith('.') && !it.endsWith(".lock") }
    }
    init {
        val parts = repository.split('/')
        if (parts.size != 2 || !OWNER.matches(parts[0]) || !REPO.matches(parts[1]) ||
            id(repositoryId) != repositoryId || id(installationId) != installationId || id(accountId) != accountId ||
            !NODE.matches(repositoryNodeId) || !branch(branch))
            throw Refusal("AUTHORITY", "Choose the initialized repository approved for this GitHub App.")
    }
}

data class GitHubDependency(val area: String, val name: String, val sha256: String, val size: Long)
data class GitHubJournalWrite(val id: String, val area: String, val name: String, val op: String,
    val bytes: ByteArray, val condition: PlainCondition, val dependencies: List<GitHubDependency> = emptyList())
data class GitHubBatchResult(val expectedHead: String, val commit: String, val tree: String, val revisions: Map<String, String?>)
internal class GitHubPreflightHeadChanged : PlainConflict()

class GitHubPlainStore(
    private val selected: GitHubRepository,
    folder: String,
    private val bearer: () -> String,
    exchange: Exchange,
    approvedBranchId: String? = null,
    approvedMarker: String? = null,
) : PlainStore {
    internal data class TreeEntry(val path: String, val type: String, val mode: String, val sha: String, val size: Long = 0)
    companion object {
        const val MAX_BYTES = 100_000_000L
        const val MAX_BATCH_OPERATIONS = 512
        const val MAX_BATCH_BYTES = 8L * 1024 * 1024
        private val SHA = Regex("[a-f0-9]{40}")
        private val PROBE = Regex("\\.rapier-plain-check-[a-f0-9-]{36}")
        private const val HISTORY_LIMIT = 128
        private const val HEAD = "query(\$repository:ID!,\$branch:String!){node(id:\$repository){id ... on Repository{ref(qualifiedName:\$branch){id target{oid __typename}}}}}"
        private const val WRITE_MARKER = "query(\$repository:ID!,\$branch:String!,\$path:String!){node(id:\$repository){id ... on Repository{ref(qualifiedName:\$branch){id target{oid __typename ... on Commit{file(path:\$path){oid type mode size}}}}}}}"
        private const val COMMIT = "mutation(\$input:CreateCommitOnBranchInput!){createCommitOnBranch(input:\$input){commit{oid}}}"
        internal fun blobSha(bytes: ByteArray): String {
            val hash = MessageDigest.getInstance("SHA-1")
            hash.update(("blob " + bytes.size + "\u0000").toByteArray(Charsets.US_ASCII))
            return SyncPolicy.hex(hash.digest(bytes))
        }
        internal fun compareTreeKeys(left: ByteArray, right: ByteArray): Int {
            val limit = minOf(left.size, right.size)
            for (index in 0 until limit) {
                val diff = (left[index].toInt() and 0xff) - (right[index].toInt() and 0xff)
                if (diff != 0) return diff
            }
            return left.size - right.size
        }
        private fun hexToBytes(sha: String): ByteArray =
            ByteArray(20) { index -> sha.substring(index * 2, index * 2 + 2).toInt(16).toByte() }
        internal fun treeSha(entries: Collection<TreeEntry>): String {
            class Prepared(val sort: ByteArray, val header: ByteArray, val shaBytes: ByteArray)
            val prepared = entries.map { entry ->
                val slash = entry.path.lastIndexOf('/')
                val name = if (slash < 0) entry.path else entry.path.substring(slash + 1)
                val directory = entry.type == "tree"
                Prepared(
                    (name + if (directory) "/" else "").toByteArray(Charsets.UTF_8),
                    ((if (directory) "40000" else entry.mode) + " " + name + "\u0000").toByteArray(Charsets.UTF_8),
                    hexToBytes(entry.sha),
                )
            }.sortedWith { left, right -> compareTreeKeys(left.sort, right.sort) }
            val bodySize = prepared.sumOf { it.header.size + 20 }
            val hash = MessageDigest.getInstance("SHA-1")
            hash.update(("tree " + bodySize + "\u0000").toByteArray(Charsets.US_ASCII))
            for (item in prepared) {
                hash.update(item.header)
                hash.update(item.shaBytes)
            }
            return SyncPolicy.hex(hash.digest())
        }
        private fun component(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20")
    }
    private val http = PlainHttp(exchange, "GitHub")
    private val route = selected.repository.split('/').joinToString("/", "/repos/") { component(it) }
    private val folderParts = plainFolder(folder).also {
        if (it.any { part -> part.equals(".git", true) }) throw Refusal("CONFIG", "Choose a folder outside .git.")
    }
    private val prefix = folderParts.joinToString("/") + "/"
    private var branchNodeId = approvedBranchId
    private var connected = false
    private var observed: String? = null
    private val expected = ThreadLocal<Pair<String, (String) -> Unit>?>()
    private data class SpineLevel(val sha: String, val part: String, val entries: List<TreeEntry>)
    private data class WalkedFolder(val rootTree: String, val spine: List<SpineLevel>, val folderSha: String?)
    private data class Row(val path: String, val type: String, val mode: String, val sha: String, val size: Long)
    private data class Snapshot(
        val commit: String,
        val tree: String,
        val rows: Map<String, Row>,
        val spine: List<SpineLevel> = emptyList(),
        val folderSha: String? = null,
        val folderEntries: Map<String, TreeEntry> = emptyMap(),
    )
    private data class Proposed(val view: Snapshot, val sha: String?, val input: JSONObject)
    private data class Published(val commit: String, val tree: String)
    private data class History(val publication: Published, val parents: List<String>, val message: String)
    private fun headline(size: Int) = "Rapier: " + size + " files updated"
    private fun sameMessage(actual: String, expected: String) = actual == expected || actual == expected + "\n"
    private inner class MarkerGuard(private val expectedRevision: String?) {
        fun checkRevision(revision: String?) { if (revision != expectedRevision) outside() }
        fun checkMarker(found: PlainRead?) = checkRevision(found?.rev)
        fun current() {
            val current = marker()
            if (current != null && (current.bytes.size != 33 || !Regex("[a-f0-9]{32}\n").matches(String(current.bytes, Charsets.UTF_8)))) outside()
            checkMarker(current)
        }
        fun check(view: Snapshot) = checkRows(view.rows)
        fun checkRows(rows: Map<String, Row>) {
            val entry = rows[prefix + SyncProtocol.PLAIN_MARKER]
            if (expectedRevision == null) { if (entry != null) outside(); return }
            if (entry == null || entry.sha != expectedRevision || raw(entry, 33).rev != expectedRevision) outside()
        }
    }
    private val approvedAuthority = approvedMarker?.let { MarkerGuard(blobSha((it + "\n").toByteArray(Charsets.UTF_8))) }
    private var setupAuthority: MarkerGuard? = null
    private var cached: Snapshot? = null
    private val verifiedBytes = HashMap<String, PlainRead>()
    private var listing: Snapshot? = null
    private var markerBytes: PlainRead? = null
    private var polling = false
    private val poll = PlainPoll { listing = snapshot(quietPoll = true) }
    init {
        if (approvedBranchId != null && !GitHubRepository.NODE.matches(approvedBranchId))
            throw Refusal("AUTHORITY", "The approved GitHub branch identity is unreadable.")
        if (approvedMarker != null && !SyncPolicy.opaqueId.matches(approvedMarker) || approvedBranchId != null && approvedMarker == null)
            throw Refusal("AUTHORITY", "The approved GitHub destination marker is required.")
    }

    override fun pause() = http.pause()
    override fun resume() = http.resume()
    override fun close() { http.close(); dropProofs(); markerBytes?.bytes?.fill(0); markerBytes = null }
    override fun beginPoll() { polling = true; poll.begin() }
    override fun <T> withAdmission(admission: () -> Unit, action: () -> T): T = http.withAdmission(admission, action)

    fun <T> withExpectedHead(expectedHead: String, onVerified: (String) -> Unit = {}, action: () -> T): T {
        if (!SHA.matches(expectedHead)) throw Refusal("CONDITIONAL", "The queued GitHub operation needs its observed head.")
        val previous = expected.get()
        if (previous != null && previous.first != expectedHead) throw Refusal("CONDITIONAL", "The queued GitHub head cannot change.")
        expected.set(expectedHead to onVerified)
        return try { action() } finally { if (previous == null) expected.remove() else expected.set(previous) }
    }
    fun observedHead(): String = observed ?: throw Refusal("CONDITIONAL", "Read the GitHub folder before queuing a change.")
    fun place(): String = JSONArray().put("github").put(selected.repositoryId.toString()).put(selected.branch)
        .put(folderParts.joinToString("/")).toString()

    private fun outside(): Nothing = throw Refusal("AUTHORITY", "The approved GitHub repository, branch or folder changed.")
    private fun response(): Nothing = throw Refusal("RESPONSE", "GitHub did not confirm the exact repository data.")
    private fun incomplete(): Nothing = throw Refusal("RESPONSE", "GitHub did not return a complete file tree.")
    private fun conditional(): Nothing = throw Refusal("CONDITIONAL", "GitHub did not preserve the conditional setup proof.")
    private fun missing(): Nothing = throw Refusal("AUTHORITY", "The approved GitHub repository or branch is unavailable.")

    private fun request(method: String, path: String, body: JSONObject? = null, max: Long = 8L * 1024 * 1024,
        accept: String = "application/vnd.github+json"): PlainHttp.Answer {
        http.check()
        val token = bearer()
        if (!Regex("ghu_[A-Za-z0-9_]{1,4092}").matches(token))
            throw Refusal("AUTH", "Sign in to the GitHub App again in Rapier Sync.")
        val headers = mutableListOf("Authorization" to ("Bearer " + token), "Accept" to accept,
            "X-GitHub-Api-Version" to "2026-03-10", "User-Agent" to "Rapier-Sync")
        if (body != null) headers += "Content-Type" to "application/json"
        val answer = http.send(method, "https://api.github.com" + if (path == "/graphql") path else route + path,
            headers, body?.toString()?.toByteArray(Charsets.UTF_8), max)
        if (answer.status in 300..399) throw Refusal("REDIRECT", "GitHub redirected; no credentials were sent there.")
        if (answer.status == 403 && (answer.header("Retry-After") != null || answer.header("X-RateLimit-Remaining") == "0"))
            throw Refusal("RATE", "GitHub is limiting requests; the local files are kept.")
        if (answer.status == 403) throw Refusal("PERMISSION", "GitHub refused access to this repository.")
        if (answer.status >= 500) throw Refusal("SERVER", "GitHub could not complete the request.")
        if (answer.bytes.size.toLong() > max) response()
        return answer
    }
    private fun confirmed(answer: PlainHttp.Answer): JSONObject {
        if (answer.status != 200) throw Refusal("HTTP", "GitHub did not confirm the request.")
        return answer.json()
    }
    private fun identity() {
        val answer = request("GET", "")
        if (answer.status == 404) missing()
        val data = confirmed(answer)
        if (GitHubRepository.id(data.opt("id")) != selected.repositoryId ||
            data.opt("node_id") != selected.repositoryNodeId ||
            (data.opt("full_name") as? String)?.equals(selected.repository, true) != true ||
            GitHubRepository.id(data.optJSONObject("owner")?.opt("id")) != selected.accountId) outside()
        if (data.optJSONObject("permissions")?.opt("push") == false || data.opt("archived") == true || data.opt("disabled") == true)
            throw Refusal("PERMISSION", "The approved GitHub repository does not accept writes.")
    }
    private fun errors(data: JSONObject): List<JSONObject> {
        if (!data.has("errors")) return emptyList()
        val errors = data.optJSONArray("errors") ?: response()
        val rows = (0 until errors.length()).map { errors.optJSONObject(it) ?: response() }
        if (rows.any { it.opt("type") == "RATE_LIMITED" }) throw Refusal("RATE", "GitHub is limiting requests. The local files are kept.")
        return rows
    }
    private fun head(): String {
        val variables = JSONObject().put("repository", selected.repositoryNodeId).put("branch", "refs/heads/" + selected.branch)
        val data = confirmed(request("POST", "/graphql", JSONObject().put("query", HEAD).put("variables", variables)))
        return decodedHead(data)
    }
    private fun decodedHead(data: JSONObject): String {
        val errors = errors(data)
        if (errors.any { it.opt("type") == "FORBIDDEN" }) throw Refusal("PERMISSION", "GitHub refused access to this branch.")
        if (errors.any { it.opt("type") != "NOT_FOUND" }) throw Refusal("PROVIDER", "GitHub could not read the approved branch.")
        val repository = data.optJSONObject("data")?.optJSONObject("node") ?: missing()
        val ref = repository.optJSONObject("ref") ?: missing()
        val id = ref.opt("id") as? String ?: outside()
        if (repository.opt("id") != selected.repositoryNodeId || !GitHubRepository.NODE.matches(id) ||
            branchNodeId != null && branchNodeId != id) outside()
        val target = ref.optJSONObject("target") ?: response()
        val oid = target.opt("oid") as? String ?: response()
        if (target.opt("__typename") != "Commit" || !SHA.matches(oid)) response()
        branchNodeId = id
        return oid
    }
    private fun commitTree(commit: String): String {
        val data = confirmed(request("GET", "/git/commits/" + commit))
        val tree = data.optJSONObject("tree")?.opt("sha") as? String ?: response()
        if (data.opt("sha") != commit || !SHA.matches(tree)) response()
        return tree
    }
    private fun treeRows(tree: String, recursive: Boolean): JSONArray {
        val data = confirmed(request("GET", "/git/trees/" + tree + if (recursive) "?recursive=1" else "", max = 32L * 1024 * 1024))
        if (data.opt("sha") != tree || data.opt("truncated") != false) incomplete()
        return data.optJSONArray("tree") ?: incomplete()
    }
    private fun parseGitEntry(value: JSONObject, allowNestedPath: Boolean): TreeEntry {
        val path = value.opt("path") as? String ?: incomplete()
        val type = value.opt("type") as? String ?: incomplete()
        val mode = value.opt("mode") as? String ?: incomplete()
        val sha = value.opt("sha") as? String ?: incomplete()
        if (path.isEmpty() || path.contains('\u0000') || !SHA.matches(sha)) incomplete()
        if (!allowNestedPath) {
            if (path == "." || path == ".." || path.any { it == '/' || it == '\\' || it.code < 32 || it.code == 127 }) incomplete()
        } else {
            if (path.split('/').any { it.isEmpty() || it == "." || it == ".." }) incomplete()
        }
        val size = when (type) {
            "tree" -> {
                if (mode != "040000") incomplete()
                0L
            }
            "blob" -> {
                if (mode !in setOf("100644", "100755", "120000")) incomplete()
                val raw = (value.opt("size") as? Number)?.toString()?.toLongOrNull() ?: incomplete()
                if (raw < 0) incomplete()
                raw
            }
            "commit" -> {
                if (mode != "160000") incomplete()
                0L
            }
            else -> incomplete()
        }
        return TreeEntry(path, type, mode, sha, size)
    }
    private fun syncRow(entry: TreeEntry, path: String): Row {
        if (entry.type == "tree" && entry.mode == "040000") return Row(path, entry.type, entry.mode, entry.sha, 0)
        if (entry.type != "blob" || entry.mode !in setOf("100644", "100755")) outside()
        if (entry.size !in 0..MAX_BYTES) throw Refusal("TOO_LARGE", "The GitHub file exceeds the sync allowance.")
        return Row(path, entry.type, entry.mode, entry.sha, entry.size)
    }
    private fun directTree(tree: String): List<TreeEntry> {
        val source = treeRows(tree, false)
        val names = HashSet<String>()
        val entries = ArrayList<TreeEntry>(source.length())
        for (i in 0 until source.length()) {
            val value = source.optJSONObject(i) ?: incomplete()
            val entry = parseGitEntry(value, allowNestedPath = false)
            if (!names.add(entry.path)) incomplete()
            entries += entry
        }
        if (treeSha(entries) != tree) incomplete()
        return entries
    }
    private fun walkToFolder(rootTree: String): WalkedFolder {
        var sha = rootTree
        val spine = ArrayList<SpineLevel>(folderParts.size)
        for (part in folderParts) {
            val entries = directTree(sha)
            spine += SpineLevel(sha, part, entries)
            val found = entries.firstOrNull { it.path == part } ?: return WalkedFolder(rootTree, spine, null)
            if (found.type != "tree" || found.mode != "040000") outside()
            sha = found.sha
        }
        return WalkedFolder(rootTree, spine, sha)
    }
    private fun rebuildRootFromSpine(spine: List<SpineLevel>, nextFolderSha: String?): WalkedFolder {
        var childSha = nextFolderSha
        val nextSpine = arrayOfNulls<SpineLevel>(folderParts.size)
        for (index in folderParts.lastIndex downTo spine.size) {
            val entries = if (childSha != null) listOf(TreeEntry(folderParts[index], "tree", "040000", childSha)) else emptyList()
            val sha = if (entries.isNotEmpty()) treeSha(entries) else null
            nextSpine[index] = SpineLevel(sha ?: "", folderParts[index], entries)
            childSha = sha
        }
        for (index in spine.lastIndex downTo 0) {
            val level = spine[index]
            val entries = level.entries.filter { it.path != level.part }.toMutableList()
            if (childSha != null) entries += TreeEntry(level.part, "tree", "040000", childSha)
            val sha = if (entries.isNotEmpty() || index == 0) treeSha(entries) else null
            nextSpine[index] = SpineLevel(sha ?: "", level.part, entries)
            childSha = sha
        }
        val validSpine = ArrayList<SpineLevel>(folderParts.size)
        for (level in nextSpine) {
            if (level == null || level.sha.isEmpty()) break
            validSpine += level
        }
        return WalkedFolder(childSha ?: response(), validSpine, nextFolderSha)
    }
    private fun predictCommitted(spine: List<SpineLevel>, folderEntries: Map<String, TreeEntry>, values: Map<String, ByteArray?>): WalkedFolder {
        val leaves = LinkedHashMap<String, TreeEntry>()
        for ((fullPath, entry) in folderEntries) {
            if (entry.type != "tree") {
                val rel = fullPath.removePrefix(prefix)
                leaves[rel] = entry
            }
        }
        for ((fullPath, bytes) in values) {
            val rel = fullPath.removePrefix(prefix)
            if (bytes == null) leaves.remove(rel)
            else leaves[rel] = TreeEntry(rel.substringAfterLast('/'), "blob", "100644", blobSha(bytes), bytes.size.toLong())
        }
        val folderSha = if (leaves.isEmpty()) null else {
            val dirs = LinkedHashMap<String, MutableList<TreeEntry>>()
            dirs[""] = ArrayList()
            fun ensureDir(dir: String) {
                if (dir in dirs) return
                dirs[dir] = ArrayList()
                ensureDir(dir.substringBeforeLast('/', ""))
            }
            for ((rel, leaf) in leaves) {
                val parent = rel.substringBeforeLast('/', "")
                val name = rel.substringAfterLast('/')
                ensureDir(parent)
                dirs.getValue(parent) += TreeEntry(name, leaf.type, leaf.mode, leaf.sha, leaf.size)
            }
            val shas = HashMap<String, String>()
            val order = dirs.keys.sortedWith(
                compareByDescending<String> { dir -> dir.count { it == '/' } }.thenByDescending { it.length }
            )
            for (dir in order) {
                val entries = ArrayList(dirs.getValue(dir))
                for ((childDir, childSha) in shas) {
                    if (childDir.isEmpty()) continue
                    if (childDir.substringBeforeLast('/', "") == dir) {
                        entries += TreeEntry(childDir.substringAfterLast('/'), "tree", "040000", childSha)
                    }
                }
                shas[dir] = treeSha(entries)
            }
            shas.getValue("")
        }
        return rebuildRootFromSpine(spine, folderSha)
    }
    private fun snapshot(quietPoll: Boolean = false): Snapshot {
        val reuseIdentity = quietPoll && cached != null
        if (!reuseIdentity) identity()
        val commit = head()
        cached?.let { if (it.commit == commit) return it }
        if (reuseIdentity) identity()
        val tree = commitTree(commit)
        return snapshotTree(commit, tree).also { cached = it }
    }
    private fun snapshotTree(commit: String, tree: String): Snapshot {
        val walked = walkToFolder(tree)
        val reuseFolder = walked.folderSha != null && cached?.folderSha == walked.folderSha
        approvedAuthority?.let {
            if (reuseFolder) it.checkRows(cached!!.rows) else it.checkMarker(markerInFolder(walked.folderSha))
        }
        val (folderEntries, rows) = if (reuseFolder) cached!!.folderEntries to cached!!.rows
            else completeFolderTree(walked.folderSha)
        verifiedBytes.keys.filter { rows[it]?.sha != verifiedBytes.getValue(it).rev }.forEach { verifiedBytes.remove(it)?.bytes?.fill(0) }
        return Snapshot(commit, tree, rows, walked.spine, walked.folderSha, folderEntries)
    }
    private fun completeFolderTree(folderSha: String?, beforeHashCheck: ((Map<String, Row>) -> Unit)? = null): Pair<Map<String, TreeEntry>, Map<String, Row>> {
        if (folderSha == null) {
            val empty = emptyMap<String, Row>()
            beforeHashCheck?.invoke(empty)
            return emptyMap<String, TreeEntry>() to empty
        }
        val source = treeRows(folderSha, true)
        val relativeEntries = LinkedHashMap<String, TreeEntry>()
        val folderEntries = LinkedHashMap<String, TreeEntry>()
        val children = LinkedHashMap<String, MutableList<TreeEntry>>()
        children[""] = ArrayList()
        val rows = LinkedHashMap<String, Row>()
        for (i in 0 until source.length()) {
            val value = source.optJSONObject(i) ?: incomplete()
            val entry = parseGitEntry(value, allowNestedPath = true)
            val relative = entry.path
            if (relativeEntries.put(relative, entry) != null) incomplete()
            val fullPath = prefix + relative
            folderEntries[fullPath] = entry
            if (entry.type == "tree") children[relative] = ArrayList()
            val slash = relative.indexOf('/')
            val hiddenOk = relative == ".rapier/history" || relative == ".rapier/removed" ||
                Regex("\\.rapier/(?:history|removed)/[^/]+").matches(relative)
            if (slash != -1 && !hiddenOk && ((relative.substring(0, slash) !in setOf("attachments", "audio") && relative.substring(0, slash) != ".rapier-settings") || relative.indexOf('/', slash + 1) != -1)) continue
            if (relative != SyncProtocol.PLAIN_MARKER) for (part in relative.split('/')) {
                try { SyncProtocol.plainName("notes", part) } catch (_: ProtocolRefusal) { outside() }
            }
            if (rows.containsKey(fullPath)) incomplete()
            rows[fullPath] = syncRow(entry, fullPath)
        }
        beforeHashCheck?.invoke(rows)
        for (entry in relativeEntries.values) {
            val parent = entry.path.substringBeforeLast('/', "")
            val bucket = children[parent] ?: incomplete()
            bucket += entry
        }
        val order = children.keys.sortedWith(
            compareByDescending<String> { dir -> dir.count { it == '/' } }.thenByDescending { it.length }
        )
        for (dir in order) {
            val expectedSha = if (dir.isEmpty()) folderSha else relativeEntries.getValue(dir).sha
            if (treeSha(children.getValue(dir)) != expectedSha) incomplete()
        }
        return folderEntries to rows
    }
    private fun raw(row: Row, max: Long = row.size): PlainRead {
        if (row.type != "blob") outside()
        if (row.size > max) outside()
        val isMarker = row.path == SyncProtocol.PLAIN_MARKER || row.path == prefix + SyncProtocol.PLAIN_MARKER
        if (isMarker) markerBytes?.let { if (it.rev == row.sha && it.bytes.size.toLong() == row.size)
            return PlainRead(it.bytes.copyOf(), it.rev) }
        val answer = request("GET", "/git/blobs/" + row.sha, max = max, accept = "application/vnd.github.raw+json")
        if (answer.status != 200 || answer.bytes.size.toLong() != row.size || blobSha(answer.bytes) != row.sha) response()
        if (isMarker) markerBytes = PlainRead(answer.bytes.copyOf(), row.sha)
        return PlainRead(answer.bytes, row.sha)
    }
    private fun read(path: String, view: Snapshot? = null): PlainRead? {
        val row = (view ?: snapshot()).rows[path] ?: return null
        verifiedBytes[path]?.let { if (it.rev == row.sha && it.bytes.size.toLong() == row.size)
            return PlainRead(it.bytes.copyOf(), it.rev) }
        return raw(row)
    }

    private fun marker(): PlainRead? {
        identity()
        return markerAt(commitTree(head()))
    }
    private fun markerAt(rootTree: String): PlainRead? = markerInFolder(walkToFolder(rootTree).folderSha)
    private fun markerInFolder(folderSha: String?): PlainRead? {
        if (folderSha == null) return null
        val found = directTree(folderSha).firstOrNull { it.path == SyncProtocol.PLAIN_MARKER } ?: return null
        val entry = syncRow(found, prefix + SyncProtocol.PLAIN_MARKER)
        if (entry.type != "blob" || entry.size != 33L) outside()
        return raw(entry, 33)
    }
    private fun observeMarker(): PlainRead? = marker().also { found ->
        if (approvedAuthority == null && setupAuthority == null) setupAuthority = MarkerGuard(found?.rev)
    }
    override fun markers(): List<PlainRead> {
        if (polling && cached != null && expected.get() == null && approvedAuthority != null) {
            poll.read()
            val view = listing ?: response()
            approvedAuthority.check(view)
            return listOfNotNull(read(prefix + SyncProtocol.PLAIN_MARKER, view))
        }
        return listOfNotNull(observeMarker())
    }
    override fun markerRows(): List<PlainFile> {
        poll.read(); http.check()
        val view = listing ?: response()
        approvedAuthority?.check(view)
        val entry = view.rows[prefix + SyncProtocol.PLAIN_MARKER] ?: return emptyList()
        if (entry.type != "blob") outside()
        return listOf(PlainFile(SyncProtocol.PLAIN_MARKER, entry.sha, entry.size))
    }
    override fun writeMarkerRows(): List<PlainFile>? {
        val pin = expected.get()?.first ?: throw Refusal("CONDITIONAL", "The queued GitHub operation needs its observed head.")
        val authority = approvedAuthority ?: outside()
        if (cached?.commit != pin) throw Refusal("CONDITIONAL", "Read the exact queued GitHub snapshot before its write fence.")
        val variables = JSONObject().put("repository", selected.repositoryNodeId).put("branch", "refs/heads/" + selected.branch)
            .put("path", prefix + SyncProtocol.PLAIN_MARKER)
        val data = confirmed(request("POST", "/graphql", JSONObject().put("query", WRITE_MARKER).put("variables", variables)))
        val current = decodedHead(data)
        val entry = data.optJSONObject("data")?.optJSONObject("node")?.optJSONObject("ref")?.optJSONObject("target")?.optJSONObject("file")
            ?: outside()
        val revision = entry.opt("oid") as? String ?: response()
        val size = (entry.opt("size") as? Number)?.toString()?.toLongOrNull() ?: response()
        val mode = (entry.opt("mode") as? Number)?.toString()?.toIntOrNull() ?: response()
        if (entry.opt("type") != "blob" || mode !in setOf("100644".toInt(8), "100755".toInt(8)) || size != 33L || !SHA.matches(revision)) outside()
        authority.checkRevision(revision)
        if (current != pin) throw Refusal("CONFLICT", "The original GitHub head changed before the batch was sent.").initCause(GitHubPreflightHeadChanged())
        return listOf(PlainFile(SyncProtocol.PLAIN_MARKER, revision, size))
    }

    private fun prepare(view: Snapshot, path: String, bytes: ByteArray?): Proposed {
        val changes = if (bytes == null) JSONObject().put("deletions", JSONArray().put(JSONObject().put("path", path)))
            else JSONObject().put("additions", JSONArray().put(JSONObject().put("path", path).put("contents", Base64.getEncoder().encodeToString(bytes))))
        val branch = branchNodeId ?: outside()
        return Proposed(view, bytes?.let(::blobSha), JSONObject().put("branch", JSONObject().put("id", branch))
            .put("expectedHeadOid", view.commit).put("message", JSONObject().put("headline", "Rapier: 1 file updated")).put("fileChanges", changes))
    }
    private fun publish(proposed: Proposed, beforeWrite: () -> Unit = {}, authority: MarkerGuard? = approvedAuthority ?: setupAuthority): Published {
        val body = JSONObject().put("query", COMMIT).put("variables", JSONObject().put("input", proposed.input))
        http.check()
        authority?.check(proposed.view)
        beforeWrite()
        val data = confirmed(request("POST", "/graphql", body))
        val errors = errors(data)
        if (errors.isNotEmpty()) {
            if (head() != proposed.view.commit) {
                authority?.current()
                throw PlainConflict()
            }
            throw Refusal(if (errors.any { it.opt("type") == "FORBIDDEN" }) "PERMISSION" else "PROVIDER", "GitHub refused the conditional commit.")
        }
        val oid = data.optJSONObject("data")?.optJSONObject("createCommitOnBranch")?.optJSONObject("commit")?.opt("oid") as? String ?: response()
        if (!SHA.matches(oid)) response()
        val commit = confirmed(request("GET", "/git/commits/" + oid))
        val message = proposed.input.getJSONObject("message")
        if (message.has("body") && !sameMessage(commit.optString("message"), message.getString("headline") + "\n\n" + message.getString("body"))) response()
        val parents = commit.optJSONArray("parents") ?: response()
        if (commit.opt("sha") != oid || parents.length() != 1 || parents.optJSONObject(0)?.opt("sha") != proposed.view.commit) response()
        val tree = commit.optJSONObject("tree")?.opt("sha") as? String ?: response()
        if (!SHA.matches(tree)) response()
        cached = null
        return Published(oid, tree)
    }
    private fun verify(base: Snapshot, publication: Published, values: Map<String, ByteArray?>, authority: MarkerGuard?): Snapshot {
        val predicted = predictCommitted(base.spine, base.folderEntries, values)
        val walked = if (predicted.rootTree == publication.tree) predicted else walkToFolder(publication.tree)
        val (folderEntries, rows) = completeFolderTree(walked.folderSha) { returnedRows ->
            authority?.checkRows(returnedRows)
            for ((path, bytes) in values) {
                val row = returnedRows[path]
                if (bytes == null) { if (row != null) throw PlainConflict() }
                else if (row == null || row.type != "blob" || row.sha != blobSha(bytes) || row.size != bytes.size.toLong()) throw PlainConflict()
            }
        }
        if (rebuildRootFromSpine(base.spine, walked.folderSha).rootTree != publication.tree) response()
        dropProofs()
        for ((path, bytes) in values) {
            if (bytes != null) verifiedBytes[path] = PlainRead(bytes.copyOf(), blobSha(bytes))
        }
        val view = Snapshot(publication.commit, publication.tree, rows, walked.spine, walked.folderSha, folderEntries)
        cached = view
        return view
    }
    private fun dropProofs() { verifiedBytes.values.forEach { it.bytes.fill(0) }; verifiedBytes.clear() }
    private fun mutate(path: String, bytes: ByteArray?, condition: PlainCondition, beforeWrite: () -> Unit = {}, authority: MarkerGuard? = approvedAuthority ?: setupAuthority,
        pinnedHead: String? = null, onVerified: (String) -> Unit = {}): Pair<Boolean, String?> {
        if (condition is PlainCondition.IfRev && !SHA.matches(condition.rev) || bytes == null && condition is PlainCondition.IfAbsent)
            throw Refusal("CONDITIONAL", "Use exactly the revision last read from GitHub.")
        val view = snapshot(); val prior = view.rows[path]
        if (pinnedHead != null && view.commit != pinnedHead) throw PlainConflict()
        if (prior != null && prior.type != "blob") throw PlainConflict()
        when (condition) {
            PlainCondition.IfAbsent -> if (prior != null) throw PlainConflict()
            is PlainCondition.IfRev -> {
                if (prior != null && prior.sha != condition.rev) throw PlainConflict()
                if (prior == null) {
                    if (bytes == null) return false to null
                    throw PlainConflict()
                }
            }
        }
        if (view.rows.values.any { path.startsWith(it.path + "/") && it.type != "tree" }) throw PlainConflict()
        val proposed = prepare(view, path, bytes)
        val publication = publish(proposed, beforeWrite, authority)
        val firstMarker = path == prefix + SyncProtocol.PLAIN_MARKER && approvedAuthority == null && condition is PlainCondition.IfAbsent
        verify(view, publication, mapOf(path to bytes), if (firstMarker) null else authority)
        http.check()
        onVerified(publication.commit)
        if (firstMarker) setupAuthority = MarkerGuard(proposed.sha ?: response())
        if (expected.get() == null) observed = publication.commit
        return true to proposed.sha
    }
    fun commitBatch(writes: List<GitHubJournalWrite>, batchMessage: String? = null, beforeWrite: () -> Unit = {}): GitHubBatchResult {
        if (writes.size > MAX_BATCH_OPERATIONS || writes.sumOf { it.bytes.size.toLong() } > MAX_BATCH_BYTES)
            throw Refusal("TOO_LARGE", "The GitHub batch exceeds its upload allowance.")
        return commitDeclared(writes, batchMessage, beforeWrite)
    }
    fun commitSingle(write: GitHubJournalWrite, batchMessage: String? = null, beforeWrite: () -> Unit = {}): GitHubBatchResult =
        commitDeclared(listOf(write), batchMessage, beforeWrite)

    private fun commitDeclared(writes: List<GitHubJournalWrite>, batchMessage: String?, beforeWrite: () -> Unit): GitHubBatchResult {
        val pin = expected.get() ?: throw Refusal("CONDITIONAL", "The queued GitHub batch needs its observed head.")
        if (approvedAuthority == null || branchNodeId == null) outside()
        if (writes.isEmpty() || writes.size > MAX_BATCH_OPERATIONS) throw Refusal("PROTOCOL", "The GitHub batch has no admitted operations.")
        if (writes.any { it.bytes.size.toLong() > MAX_BYTES }) throw Refusal("TOO_LARGE", "The GitHub file exceeds the sync allowance.")
        if (writes.any { it.dependencies.size > 64 }) throw Refusal("PROTOCOL", "The GitHub dependency declaration is too large.")
        val exact = writes.map { it.copy(bytes = it.bytes.copyOf(), dependencies = it.dependencies.map { dependency -> dependency.copy() }) }
        val ids = HashSet<String>(); val paths = HashSet<String>()
        val values = LinkedHashMap<String, ByteArray?>()
        val dependencies = LinkedHashMap<String, GitHubDependency>()
        val additions = JSONArray(); val deletions = JSONArray()
        for (write in exact) {
            val at = path(write.area, write.name)
            if (!SyncPolicy.opaqueId.matches(write.id) || !ids.add(write.id) || !paths.add(at) ||
                write.name == SyncProtocol.PLAIN_MARKER || write.op !in setOf("put", "remove") ||
                write.op == "remove" && write.condition !is PlainCondition.IfRev)
                throw Refusal("PROTOCOL", "The GitHub batch needs distinct admitted operations.")
            values[at] = if (write.op == "put") write.bytes else null
            val names = HashSet<String>()
            for (dependency in write.dependencies) {
                val path = path(dependency.area, dependency.name)
                if (dependency.area !in setOf("attachments", "audio", ".rapier-settings") || !Regex("[a-f0-9]{64}").matches(dependency.sha256) ||
                    dependency.size !in 0..MAX_BYTES || !names.add(path))
                    throw Refusal("PROTOCOL", "The GitHub dependency declaration is unreadable.")
                if (dependencies[path] != null && dependencies[path] != dependency) dependencyChanged()
                dependencies[path] = dependency
            }
            if (write.op == "put") additions.put(JSONObject().put("path", at).put("contents", Base64.getEncoder().encodeToString(write.bytes)))
            else deletions.put(JSONObject().put("path", at))
        }
        val view = snapshot()
        if (view.commit != pin.first) throw GitHubPreflightHeadChanged()
        for (write in exact) {
            val at = path(write.area, write.name); val prior = view.rows[at]
            if (prior != null && prior.type != "blob" || view.rows.values.any { at.startsWith(it.path + "/") && it.type != "tree" }) throw PlainConflict()
            when (val condition = write.condition) {
                PlainCondition.IfAbsent -> if (prior != null) throw PlainConflict()
                is PlainCondition.IfRev -> if (!SHA.matches(condition.rev) || prior?.sha != condition.rev) throw PlainConflict()
            }
            if (write.op == "remove" && (prior == null || prior.sha != blobSha(write.bytes) || prior.size != write.bytes.size.toLong())) throw PlainConflict()
        }
        checkBatchDependencies(view, values, dependencies)
        val changes = JSONObject()
        if (additions.length() > 0) changes.put("additions", additions)
        if (deletions.length() > 0) changes.put("deletions", deletions)
        val input = JSONObject().put("branch", JSONObject().put("id", branchNodeId)).put("expectedHeadOid", pin.first)
            .put("message", JSONObject().put("headline", headline(exact.size)).apply { batchMessage?.let { put("body", it) } }).put("fileChanges", changes)
        val publication = publish(Proposed(view, null, input), beforeWrite, approvedAuthority)
        verify(view, publication, values, approvedAuthority)
        http.check()
        pin.second(publication.commit)
        return GitHubBatchResult(pin.first, publication.commit, publication.tree,
            exact.associate { it.id to if (it.op == "put") blobSha(it.bytes) else null })
    }
    private fun checkBatchDependencies(view: Snapshot, values: Map<String, ByteArray?>, dependencies: Map<String, GitHubDependency>) {
        for ((at, dependency) in dependencies) {
            val bytes = if (values.containsKey(at)) values[at] ?: dependencyChanged()
                else {
                    val row = view.rows[at] ?: dependencyChanged()
                    if (row.type != "blob" || row.size != dependency.size) dependencyChanged()
                    read(at, view)?.bytes ?: dependencyChanged()
                }
            if (bytes.size.toLong() != dependency.size || SyncPolicy.digest(bytes) != dependency.sha256) dependencyChanged()
        }
    }

    private fun history(oid: String): History {
        val value = confirmed(request("GET", "/git/commits/" + oid, max = 1024 * 1024))
        val tree = value.optJSONObject("tree")?.opt("sha") as? String ?: response()
        val message = value.opt("message") as? String ?: response()
        val parents = value.optJSONArray("parents") ?: response()
        if (value.opt("sha") != oid || !SHA.matches(tree) || parents.length() > HISTORY_LIMIT) response()
        val ids = List(parents.length()) { parents.optJSONObject(it)?.opt("sha") as? String ?: response() }
        if (ids.any { !SHA.matches(it) || it == oid } || ids.distinct().size != ids.size) response()
        return History(Published(oid, tree), ids, message)
    }

    internal fun recoverBatch(current: String, original: String, tag: String, writes: List<GitHubJournalWrite>): GitHubBatchResult? {
        val authority = approvedAuthority ?: outside()
        if (!SHA.matches(current) || !SHA.matches(original) || branchNodeId == null) outside()
        if (current == original) return null
        val message = headline(writes.size) + "\n\n" + tag
        val seen = HashMap<String, History>(); val pending = ArrayDeque<String>(); pending.add(current)
        var found: Published? = null
        while (pending.isNotEmpty()) {
            val oid = pending.removeFirst()
            if (oid == original || oid in seen) continue
            if (seen.size == HISTORY_LIMIT) return null
            val item = history(oid); seen[oid] = item
            if (sameMessage(item.message, message)) {
                if (found != null || item.parents != listOf(original)) return null
                found = item.publication
            }
            pending.addAll(item.parents)
        }
        val proof = found ?: return null
        val checked = HashSet<String>(); val visiting = HashSet<String>()
        fun acyclic(id: String): Boolean {
            if (id == original || id in checked) return true
            if (!visiting.add(id) || !seen.getValue(id).parents.all(::acyclic)) return false
            visiting.remove(id); checked.add(id); return true
        }
        if (!acyclic(current)) return null
        val previous = history(original).publication
        val beforeWalk = walkToFolder(previous.tree)
        val afterWalk = walkToFolder(proof.tree)
        authority.checkMarker(markerInFolder(beforeWalk.folderSha))
        authority.checkMarker(markerInFolder(afterWalk.folderSha))
        val (beforeEntries, beforeRows) = completeFolderTree(beforeWalk.folderSha)
        val (afterEntries, _) = completeFolderTree(afterWalk.folderSha)
        if (rebuildRootFromSpine(beforeWalk.spine, afterWalk.folderSha).rootTree != proof.tree) return null
        val declarations = writes.associateBy { path(it.area, it.name) }
        if (declarations.size != writes.size) response()
        val values = declarations.mapValues { (_, write) -> if (write.op == "put") write.bytes else null }
        val dependencies = LinkedHashMap<String, GitHubDependency>()
        for (write in writes) for (dep in write.dependencies) {
            val name = path(dep.area, dep.name); val previousDependency = dependencies.put(name, dep)
            if (previousDependency != null && previousDependency != dep) dependencyChanged()
        }
        checkBatchDependencies(Snapshot(original, previous.tree, beforeRows, beforeWalk.spine, beforeWalk.folderSha, beforeEntries), values, dependencies)
        val directories = HashSet<String>()
        for (name in declarations.keys) {
            var parent = name.substringBeforeLast('/', "")
            while (parent.startsWith(prefix)) { directories.add(parent); parent = parent.substringBeforeLast('/', "") }
        }
        for (name in beforeEntries.keys + afterEntries.keys) {
            val old = beforeEntries[name]; val now = afterEntries[name]; val write = declarations[name]
            if (write != null) {
                when (val condition = write.condition) {
                    PlainCondition.IfAbsent -> if (old != null || write.op != "put") return null
                    is PlainCondition.IfRev -> if (old?.type != "blob" || old.mode !in setOf("100644", "100755") || old.sha != condition.rev) return null
                }
                if (write.op == "remove") {
                    if (now != null || old?.sha != blobSha(write.bytes)) return null
                } else if (now?.type != "blob" || now.mode !in setOf("100644", "100755") ||
                    now.sha != blobSha(write.bytes) || now.size != write.bytes.size.toLong()) return null
            } else if (name in directories) {
                if (old != null && old.type != "tree" || now != null && now.type != "tree") return null
            } else if (old != now) return null
        }
        if (declarations.keys.any { it !in beforeEntries && it !in afterEntries }) return null
        return GitHubBatchResult(original, proof.commit, proof.tree, writes.associate { it.id to if (it.op == "put") blobSha(it.bytes) else null })
    }
    private fun dependencyChanged(): Nothing = throw Refusal("DEPENDENCY", "A declared media file changed. The queued originals are kept.")

    override fun connect() {
        http.check()
        if (expected.get() != null) throw Refusal("CONDITIONAL", "A queued GitHub operation cannot run setup probes.")
        if (connected) return
        val authority = (approvedAuthority ?: setupAuthority)?.also { it.current() } ?: run {
            PlainMarkers.current(this)
            setupAuthority ?: response()
        }
        val path = prefix + ".rapier-plain-check-" + UUID.randomUUID()
        val first = byteArrayOf(1, 2, 3); val second = byteArrayOf(3, 2, 1)
        mutate(path, first, PlainCondition.IfAbsent, authority = authority)
        val view = snapshot()
        if (view.rows[path]?.sha != blobSha(first)) conditional()
        val update = prepare(view, path, second)
        publish(update, authority = authority)
        val updated = update.sha ?: response()
        try { publish(prepare(view, path, null), authority = authority); conditional() } catch (_: PlainConflict) {}
        val actual = read(path)
        if (actual == null || actual.rev != updated || !actual.bytes.contentEquals(second)) conditional()
        mutate(path, null, PlainCondition.IfRev(updated), authority = authority)
        connected = true
    }
    fun provedBranchId(): String {
        if (!connected) throw Refusal("CONDITIONAL", "Connect the GitHub repository before approving it.")
        return branchNodeId ?: outside()
    }
    private fun areaPrefix(area: String): String = when (area) {
        "notes" -> prefix
        "attachments", "audio", ".rapier-settings", ".rapier/history", ".rapier/removed" -> prefix + area + "/"
        else -> outside()
    }
    private fun path(area: String, name: String): String {
        if (area == "notes" && name == SyncProtocol.PLAIN_MARKER) return prefix + name
        try { SyncProtocol.plainName(area, name) } catch (_: ProtocolRefusal) { outside() }
        return areaPrefix(area) + name
    }
    override fun list(area: String): List<PlainFile> {
        val at = areaPrefix(area)
        poll.read(); http.check()
        val view = listing ?: response()
        approvedAuthority?.check(view)
        if (expected.get() == null) observed = view.commit
        return view.rows.values.filter {
            val name = it.path.removePrefix(at)
            it.type == "blob" && it.path.startsWith(at) && !name.contains('/') && name != SyncProtocol.PLAIN_MARKER && !PROBE.matches(name)
        }.map { PlainFile(it.path.removePrefix(at), it.sha, it.size) }
    }
    override fun get(area: String, name: String): PlainRead? {
        val path = path(area, name)
        if (area == "notes" && name == SyncProtocol.PLAIN_MARKER) return observeMarker()
        val view = snapshot()
        approvedAuthority?.check(view)
        return read(path, view)
    }
    override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String {
        val path = path(area, name)
        if (bytes.size > MAX_BYTES) throw Refusal("TOO_LARGE", "The GitHub file exceeds the sync allowance.")
        val exact = bytes.copyOf()
        val hidden = area in setOf(".rapier/history", ".rapier/removed")
        val pin = expected.get()
        if (pin == null && approvedAuthority != null && !hidden) throw Refusal("CONDITIONAL", "The queued GitHub operation needs its observed head.")
        if (pin == null) connect()
        else if (approvedAuthority == null || branchNodeId == null) outside()
        return mutate(path, exact, condition, beforeWrite, pinnedHead = if (hidden && pin == null) null else pin?.first ?: observedHead(),
            onVerified = pin?.second ?: {}).second ?: response()
    }
    override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit): Boolean {
        val path = path(area, name)
        val hidden = area in setOf(".rapier/history", ".rapier/removed")
        val pin = expected.get()
        if (pin == null && approvedAuthority != null && !hidden) throw Refusal("CONDITIONAL", "The queued GitHub operation needs its observed head.")
        if (pin == null) connect()
        else if (approvedAuthority == null || branchNodeId == null) outside()
        return mutate(path, null, PlainCondition.IfRev(ifRev), beforeWrite, pinnedHead = if (hidden && pin == null) null else pin?.first ?: observedHead(),
            onVerified = pin?.second ?: {}).first
    }
}

