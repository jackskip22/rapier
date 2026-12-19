package app.rapier

import android.os.Bundle
import android.os.ParcelFileDescriptor
import app.rapier.sync.IRapierSync
import app.rapier.sync.IRapierPro
import app.rapier.sync.SyncProtocol
import app.rapier.sync.ProtocolRefusal
import java.io.File
import java.io.OutputStream
import java.security.MessageDigest

@Suppress("DEPRECATION")
internal fun Bundle.syncField(key: String): Any? = get(key)

internal class RapierSyncSession private constructor(private val peer: IRapierSync, val agreement: SyncProtocol.Agreement, private val entitlement: IRapierPro) {
    class Refused(val code: String) : Exception("Rapier Sync refused the transfer ($code)")

    companion object {
        const val MAX_PLAIN_BYTES = 150_000_000L
        const val MAX_PLAIN_PAGE_BYTES = 64L * 1024 * 1024
        fun negotiate(peer: IRapierSync, entitlement: IRapierPro): RapierSyncSession {
            val required = SyncProtocol.TRANSFER
            val reply = peer.negotiate(SyncProtocol.MAJOR, SyncProtocol.MINOR, required.toTypedArray())
            if (reply.syncField("ok") != true) throw refused(reply)
            exact(reply, setOf("ok", "protocolMajor", "protocolMinor", "capabilities"))
            val agreement = SyncProtocol.accept(reply.syncField("protocolMajor") as? Int ?: throw Refused("PROTOCOL"), reply.syncField("protocolMinor") as? Int ?: throw Refused("PROTOCOL"),
                reply.getStringArray("capabilities")?.toList() ?: throw Refused("PROTOCOL"), required)
            try { authorize(peer, agreement.major, entitlement) } catch (error: Refused) {
                if (error.code != "PRO_REQUIRED" || agreement.minor < 3 || SyncProtocol.PLAIN_OUTBOX !in agreement.capabilities) throw error
            }
            return RapierSyncSession(peer, agreement, entitlement)
        }
        fun authorize(peer: IRapierSync, major: Int, entitlement: IRapierPro) {
            val reply = peer.authorize(major, entitlement)
            if (reply.syncField("ok") != true) throw refused(reply)
            exact(reply, setOf("ok"))
        }
        private val CODE = Regex("[A-Z_]{1,32}")
        private fun exact(bundle: Bundle, expected: Set<String>) { if (bundle.keySet() != expected) throw Refused("PROTOCOL") }
        fun refused(bundle: Bundle): Refused {
            exact(bundle, setOf("ok", "code", "reason"))
            if (bundle.syncField("ok") != false || bundle.syncField("reason") !is String) return Refused("PROTOCOL")
            return Refused(bundle.getString("code")?.takeIf { it.matches(CODE) } ?: "PROTOCOL")
        }
    }

    data class PlainRow(val name: String, val rev: String, val size: Long, val id: String? = null)
    data class PlainRead(val rev: String, val sha256: String, val size: Long, val name: String?, val id: String?)
    private fun plainOffered() {
        if (SyncProtocol.PLAIN_FILES !in agreement.capabilities) throw Refused("CAPABILITY")
        authorize(peer, agreement.major, entitlement)
    }
    val outboxOffered: Boolean get() = agreement.minor >= 3 && SyncProtocol.PLAIN_OUTBOX in agreement.capabilities
    private fun requireOutbox() { if (!outboxOffered) throw Refused("CAPABILITY") }
    private val githubOffered: Boolean get() = outboxOffered && agreement.minor >= 5 &&
        SyncProtocol.PLAIN_BATCH_RETIRE in agreement.capabilities && SyncProtocol.PLAIN_GITHUB_BATCH in agreement.capabilities
    private fun requireGitHub() { if (!githubOffered) throw Refused("CAPABILITY") }
    private val githubSha = Regex("[a-f0-9]{40}")
    private fun githubPlace(destination: String, value: String): String {
        if (!Regex("[a-f0-9]{32}").matches(destination) || value.toByteArray(Charsets.UTF_8).size > 4096) throw Refused("PROTOCOL")
        val outer = try { org.json.JSONArray(value) } catch (_: Exception) { throw Refused("PROTOCOL") }
        val provider = outer.opt(3) as? org.json.JSONArray ?: throw Refused("PROTOCOL")
        val marker = outer.opt(2) as? String ?: throw Refused("PROTOCOL")
        val repository = provider.opt(1) as? String ?: throw Refused("PROTOCOL")
        val branch = provider.opt(2) as? String ?: throw Refused("PROTOCOL")
        val folder = provider.opt(3) as? String ?: throw Refused("PROTOCOL")
        if (outer.length() != 5 || outer.opt(0) != "companion" || outer.opt(1) != destination || outer.opt(4) != "notes" ||
            !Regex("[a-f0-9]{32}").matches(marker) || provider.length() != 5 || provider.opt(0) != "github" || provider.opt(4) != marker ||
            !Regex("[1-9][0-9]{0,15}").matches(repository) || repository.toLongOrNull()?.let { it <= 9_007_199_254_740_991L } != true ||
            branch.isEmpty() || branch.length > 250 || branch == "@" || Regex("[\\x00-\\x20\\x7f~^:?*\\[\\\\]").containsMatchIn(branch) ||
            branch.contains("..") || branch.contains("@{") || branch.endsWith('.') ||
            branch.split('/').any { it.isEmpty() || it.startsWith('.') || it.endsWith(".lock") } ||
            folder.isBlank() || folder.split('/').any { it.isEmpty() || it == "." || it == ".." || it.equals(".git", true) ||
                it.length > 255 || it.any { char -> char == '\\' || char < ' ' || char == '\u007f' } } ||
            SyncProtocol.gitHubPlace(destination, marker, repository, branch, folder) != value) throw Refused("PROTOCOL")
        return value
    }
    private fun plainName(area: String, name: String, listing: Boolean = false) = try { SyncProtocol.plainName(area, name, listing) } catch (_: ProtocolRefusal) { throw Refused("AUTHORITY") }
    private fun plainRev(value: Any?): String = (value as? String)?.takeIf { SyncProtocol.PLAIN_REVISION.matches(it) } ?: throw Refused("PROTOCOL")
    private fun itemId(value: Any?): String = (value as? String)?.takeIf { SyncProtocol.DROPBOX_ID.matches(it) || SyncProtocol.ONEDRIVE_ID.matches(it) } ?: throw Refused("PROTOCOL")

    fun resume(destination: String, controlId: String, generation: Long): Pair<Int, Int> {
        authorize(peer, agreement.major, entitlement)
        val reply = peer.resume(agreement.major, destination, controlId, generation)
        if (reply.syncField("ok") != true) throw refused(reply)
        exact(reply, setOf("ok", "verifiedObjects", "keptObjects"))
        val verified = reply.syncField("verifiedObjects") as? Int ?: throw Refused("PROTOCOL")
        val kept = reply.syncField("keptObjects") as? Int ?: throw Refused("PROTOCOL")
        if (verified < 0 || kept < 0) throw Refused("PROTOCOL")
        return verified to kept
    }
    fun pause(controlId: String, generation: Long) {
        val reply = peer.pause(agreement.major, controlId, generation)
        if (reply.syncField("ok") != true) throw refused(reply)
        exact(reply, setOf("ok"))
    }
    fun detach(controlId: String, generation: Long) {
        requireOutbox()
        val reply = peer.detach(agreement.major, controlId, generation)
        if (reply.syncField("ok") != true) throw refused(reply)
        exact(reply, setOf("ok"))
    }

    fun closeRenderer(controlId: String, generation: Long) {
        if (outboxOffered) detach(controlId, generation) else pause(controlId, generation)
    }

    fun plainDestinations(): List<Triple<String, String, String>> {
        plainOffered()
        val reply = peer.plainStatus(agreement.major)
        if (reply.syncField("ok") != true) throw refused(reply)
        exact(reply, setOf("ok", "destinations"))
        val pairs = (reply.getStringArray("destinations") ?: throw Refused("PROTOCOL")).map {
            SyncProtocol.PLAIN_DESTINATION.matchEntire(it)?.destructured?.let { (id, service, marker) -> Triple(id, service, marker) } ?: throw Refused("PROTOCOL")
        }
        if (pairs.map { it.first }.toSet().size != pairs.size) throw Refused("PROTOCOL")
        return pairs
    }

    fun plainList(destination: String, area: String): List<PlainRow> {
        plainOffered(); if (area !in SyncProtocol.AREAS) throw Refused("AUTHORITY")
        val reply = peer.plainList(agreement.major, destination, area)
        return (reply.syncField("page") as? ParcelFileDescriptor).use { fd ->
            if (reply.syncField("ok") != true) throw refused(reply)
            exact(reply, setOf("ok", "page", "size"))
            val size = reply.syncField("size") as? Long ?: throw Refused("PROTOCOL")
            if (fd == null || size !in 0..MAX_PLAIN_PAGE_BYTES) throw Refused("SIZE")
            val bytes = java.io.ByteArrayOutputStream()
            ParcelFileDescriptor.AutoCloseInputStream(fd).use { input ->
                val buffer = ByteArray(64 * 1024)
                while (true) { val n = input.read(buffer); if (n < 0) break; bytes.write(buffer, 0, n); if (bytes.size() > size) throw Refused("SIZE") }
            }
            if (bytes.size().toLong() != size) throw Refused("SIZE")
            val page = try { org.json.JSONObject(String(bytes.toByteArray(), Charsets.UTF_8)) } catch (_: Exception) { throw Refused("PROTOCOL") }
            if (page.keys().asSequence().toSet() != setOf("files")) throw Refused("PROTOCOL")
            val files = page.getJSONArray("files"); val seen = HashSet<String>()
            (0 until files.length()).map { i ->
                val row = files.getJSONObject(i)
                val id = if (row.has("id")) itemId(row.get("id")) else null
                if (row.keys().asSequence().toSet() != (if (id == null) setOf("name", "rev", "size") else setOf("name", "rev", "size", "id"))) throw Refused("PROTOCOL")
                val name = row.get("name") as? String ?: throw Refused("PROTOCOL")
                plainName(area, name, listing = true)
                val count = when (val value = row.get("size")) { is Int -> value.toLong(); is Long -> value; else -> throw Refused("PROTOCOL") }
                if (count < 0 || !seen.add(name)) throw Refused("AUTHORITY")
                PlainRow(name, plainRev(row.get("rev")), count, id)
            }
        }
    }

    private fun caseOffered() {
        if (SyncProtocol.PLAIN_CASE_RENAME !in agreement.capabilities) throw Refused("CAPABILITY")
        plainOffered()
    }
    private fun caseRow(reply: Bundle, area: String, id: String, operationId: String?): PlainRow {
        if (reply.syncField("ok") != true) throw refused(reply)
        exact(reply, setOf("ok", "name", "rev", "id", "size"))
        val name = reply.getString("name") ?: throw Refused("PROTOCOL")
        plainName(area, name, listing = operationId != null && name == ".rapier-case-" + operationId && SyncProtocol.DROPBOX_ID.matches(id))
        val size = reply.syncField("size") as? Long ?: throw Refused("PROTOCOL")
        if (itemId(reply.syncField("id")) != id || size < 0) throw Refused("PROTOCOL")
        return PlainRow(name, plainRev(reply.syncField("rev")), size, id)
    }
    fun plainLocate(destination: String, area: String, id: String, operationId: String?): PlainRow? {
        caseOffered()
        val reply = peer.plainLocate(agreement.major, destination, area, itemId(id), operationId)
        if (reply.keySet() == setOf("ok", "missing") && reply.syncField("ok") == true && reply.syncField("missing") == true) return null
        return caseRow(reply, area, id, operationId)
    }
    fun plainMove(destination: String, area: String, from: String, to: String, id: String, ifRev: String, operationId: String): PlainRow {
        caseOffered()
        val reply = peer.plainMove(agreement.major, destination, area, from, to, itemId(id), plainRev(ifRev), operationId)
        return caseRow(reply, area, id, operationId).also { if (it.name != to) throw Refused("PROTOCOL") }
    }

    fun plainGet(destination: String, area: String, name: String, output: OutputStream): PlainRead? {
        plainOffered(); plainName(area, name)
        val reply = peer.plainGet(agreement.major, destination, area, name)
        return (reply.syncField("file") as? ParcelFileDescriptor).use { fd ->
            if (reply.syncField("ok") != true) throw refused(reply)
            if (reply.keySet() == setOf("ok", "missing")) { if (reply.syncField("missing") != true) throw Refused("PROTOCOL"); return@use null }
            val fields = setOf("ok", "file", "size", "rev", "sha256")
            val id = if ("id" in reply.keySet()) itemId(reply.syncField("id")) else null
            exact(reply, if (id == null) fields else fields + setOf("id", "name"))
            val canonical = reply.getString("name")
            if (id != null && canonical != name) throw Refused("PROTOCOL")
            val size = reply.syncField("size") as? Long ?: throw Refused("PROTOCOL")
            val sha256 = reply.getString("sha256")?.takeIf { Regex("[a-f0-9]{64}").matches(it) } ?: throw Refused("PROTOCOL")
            val rev = plainRev(reply.syncField("rev"))
            if (fd == null || size !in 0..MAX_PLAIN_BYTES) throw Refused("SIZE")
            val digest = MessageDigest.getInstance("SHA-256"); var total = 0L
            ParcelFileDescriptor.AutoCloseInputStream(fd).use { input ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val n = input.read(buffer); if (n < 0) break
                    total += n; if (total > size) throw Refused("SIZE")
                    digest.update(buffer, 0, n); output.write(buffer, 0, n)
                }
            }
            if (total != size || digest.digest().toHex() != sha256) throw Refused("DIGEST")
            PlainRead(rev, sha256, size, canonical, id)
        }
    }

    fun plainPut(destination: String, area: String, name: String, file: File, count: Long, sha256: String, ifAbsent: Boolean, ifRev: String?): String {
        plainOffered(); plainName(area, name)
        require(ifAbsent == (ifRev == null) && (ifRev == null || SyncProtocol.PLAIN_REVISION.matches(ifRev))) { "A plain file is written only as new or over the revision last read" }
        val fd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        val reply = try { peer.plainPut(agreement.major, destination, area, name, fd, count, sha256, ifAbsent, ifRev) } finally { try { fd.close() } catch (_: Exception) {} }
        if (reply.syncField("ok") != true) throw refused(reply)
        exact(reply, setOf("ok", "rev", "sha256", "size"))
        if (reply.getString("sha256") != sha256 || reply.syncField("size") != count) throw Refused("DIGEST")
        return plainRev(reply.syncField("rev"))
    }

    fun plainRemove(destination: String, area: String, name: String, ifRev: String): Boolean {
        plainOffered(); plainName(area, name); plainRev(ifRev)
        val reply = peer.plainRemove(agreement.major, destination, area, name, ifRev)
        if (reply.syncField("ok") != true) throw refused(reply)
        exact(reply, setOf("ok", "removed"))
        return reply.syncField("removed") as? Boolean ?: throw Refused("PROTOCOL")
    }

    fun plainEnqueue(destination: String, area: String, name: String, file: File, count: Long, sha256: String,
        ifAbsent: Boolean, ifRev: String?, operationId: String, op: String, batchId: String, batchIndex: Int, batchSize: Int, dependencies: String): org.json.JSONObject {
        requireOutbox(); plainName(area, name)
        authorize(peer, agreement.major, entitlement)
        if (!Regex("[a-f0-9]{32}").matches(operationId) || ifAbsent == (ifRev != null) || op !in setOf("put", "remove") || op == "remove" && ifAbsent) throw Refused("PROTOCOL")
        validateBatchPosition(batchId, batchIndex, batchSize); validateDependencies(dependencies)
        val fd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        val reply = try { peer.plainEnqueue(agreement.major, destination, area, name, fd, count, sha256, ifAbsent, ifRev, operationId, op, batchId, batchIndex, batchSize, dependencies) }
            finally { try { fd.close() } catch (_: Exception) {} }
        if (reply.syncField("ok") != true) throw refused(reply)
        val fields = setOf("ok", "queued", "operationId", "op", "state", "sha256", "size", "batchId", "batchIndex", "batchSize") +
            (if (reply.containsKey("rev")) setOf("rev") else emptySet()) + (if (reply.containsKey("code")) setOf("code") else emptySet())
        exact(reply, fields)
        if (reply.syncField("operationId") != operationId || reply.syncField("sha256") != sha256 || reply.syncField("size") != count || reply.syncField("op") != op) throw Refused("DIGEST")
        if (reply.syncField("batchId") != batchId || reply.syncField("batchIndex") != batchIndex || reply.syncField("batchSize") != batchSize) throw Refused("PROTOCOL")
        val state = reply.getString("state") ?: throw Refused("PROTOCOL")
        if (state !in OUTBOX_STATES || reply.syncField("queued") != (state == "queued")) throw Refused("PROTOCOL")
        validateTerminal(state, reply.syncField("rev"), reply.syncField("code"), op, reply.containsKey("rev"))
        return org.json.JSONObject().put("queued", state == "queued").put("operationId", operationId).put("state", state)
            .put("sha256", sha256).put("size", count).put("op", op)
            .put("batchId", batchId).put("batchIndex", batchIndex).put("batchSize", batchSize).apply {
                reply.getString("rev")?.let { put("rev", it) }; reply.getString("code")?.let { put("code", it) }
                if (state == "verified" && op == "remove") put("rev", org.json.JSONObject.NULL)
            }
    }
    private val OUTBOX_STATES = setOf("staged", "queued", "held", "verified", "retired", "acknowledged")
    private fun validateBatchPosition(batchId: String, index: Int, count: Int) {
        if (!Regex("[a-f0-9]{32}").matches(batchId) || count !in 1..512 || index !in 0 until count) throw Refused("PROTOCOL")
    }
    internal fun validateDependencies(text: String): org.json.JSONArray {
        if (text.toByteArray(Charsets.UTF_8).size > 32768) throw Refused("SIZE")
        val values = try { org.json.JSONArray(text) } catch (_: Exception) { throw Refused("PROTOCOL") }
        if (values.length() > 64) throw Refused("SIZE")
        val seen = HashSet<Pair<String, String>>()
        for (at in 0 until values.length()) {
            val row = values.optJSONObject(at) ?: throw Refused("PROTOCOL")
            if (row.keys().asSequence().toSet() != setOf("area", "name", "sha256", "size")) throw Refused("PROTOCOL")
            val area = row.opt("area") as? String ?: throw Refused("PROTOCOL")
            val name = row.opt("name") as? String ?: throw Refused("PROTOCOL")
            if (area !in setOf("attachments", "audio", ".rapier-settings") || !seen.add(area to name)) throw Refused("PROTOCOL")
            plainName(area, name)
            if (!Regex("[a-f0-9]{64}").matches(row.opt("sha256") as? String ?: "")) throw Refused("PROTOCOL")
            val count = when (val value = row.opt("size")) { is Int -> value.toLong(); is Long -> value; else -> throw Refused("PROTOCOL") }
            if (count !in 0..MAX_PLAIN_BYTES) throw Refused("SIZE")
        }
        return values
    }
    fun plainBatchCommit(destination: String, batchId: String, operationIds: List<String>): org.json.JSONObject {
        requireOutbox(); authorize(peer, agreement.major, entitlement)
        validateBatchPosition(batchId, 0, operationIds.size)
        if (operationIds.toSet().size != operationIds.size || operationIds.any { !Regex("[a-f0-9]{32}").matches(it) }) throw Refused("PROTOCOL")
        val reply = peer.plainBatchCommit(agreement.major, destination, batchId, operationIds.toTypedArray())
        if (reply.syncField("ok") != true) throw refused(reply)
        exact(reply, setOf("ok", "committed", "batchId", "count"))
        if (reply.syncField("committed") != true || reply.syncField("batchId") != batchId || reply.syncField("count") != operationIds.size) throw Refused("PROTOCOL")
        return org.json.JSONObject().put("committed", true).put("batchId", batchId).put("count", operationIds.size)
    }
    fun plainGitHubBatchCommit(destination: String, batchId: String, operationIds: List<String>, place: String, expectedHead: String): org.json.JSONObject {
        requireGitHub()
        validateBatchPosition(batchId, 0, operationIds.size)
        if (operationIds.toSet().size != operationIds.size || operationIds.any { !Regex("[a-f0-9]{32}").matches(it) } ||
            !githubSha.matches(expectedHead)) throw Refused("PROTOCOL")
        githubPlace(destination, place)
        authorize(peer, agreement.major, entitlement)
        val reply = peer.plainGitHubBatchCommit(agreement.major, destination, batchId, operationIds.toTypedArray(), place, expectedHead)
        if (reply.syncField("ok") != true) throw refused(reply)
        exact(reply, setOf("ok", "committed", "batchId", "count"))
        if (reply.syncField("committed") != true || reply.syncField("batchId") != batchId || reply.syncField("count") != operationIds.size) throw Refused("PROTOCOL")
        return org.json.JSONObject().put("committed", true).put("batchId", batchId).put("count", operationIds.size)
    }
    fun plainGitHubCensus(destination: String): org.json.JSONObject {
        requireGitHub()
        if (!Regex("[a-f0-9]{32}").matches(destination)) throw Refused("PROTOCOL")
        authorize(peer, agreement.major, entitlement)
        val reply = peer.plainGitHubCensus(agreement.major, destination)
        return (reply.syncField("page") as? ParcelFileDescriptor).use { fd ->
            if (reply.syncField("ok") != true) throw refused(reply)
            exact(reply, setOf("ok", "page", "size"))
            val size = reply.syncField("size") as? Long ?: throw Refused("PROTOCOL")
            if (fd == null || size !in 0..MAX_PLAIN_PAGE_BYTES) throw Refused("SIZE")
            val bytes = java.io.ByteArrayOutputStream()
            ParcelFileDescriptor.AutoCloseInputStream(fd).use { input ->
                val buffer = ByteArray(65536)
                while (true) { val n = input.read(buffer); if (n < 0) break; bytes.write(buffer, 0, n); if (bytes.size() > size) throw Refused("SIZE") }
            }
            if (bytes.size().toLong() != size) throw Refused("SIZE")
            val page = try { org.json.JSONObject(Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(bytes.toByteArray())).toString()) }
                catch (_: Exception) { throw Refused("PROTOCOL") }
            if (page.keys().asSequence().toSet() != setOf("place", "expectedHead", "areas")) throw Refused("PROTOCOL")
            githubPlace(destination, page.opt("place") as? String ?: throw Refused("PROTOCOL"))
            if (!githubSha.matches(page.opt("expectedHead") as? String ?: "")) throw Refused("PROTOCOL")
            val areas = page.opt("areas") as? org.json.JSONObject ?: throw Refused("PROTOCOL")
            val areaKeys = areas.keys().asSequence().toSet()
            if (areaKeys != SyncProtocol.CENSUS_AREAS && areaKeys != SyncProtocol.CENSUS_AREAS + ".rapier-settings") throw Refused("PROTOCOL")
            for (area in areaKeys) {
                val rows = areas.opt(area) as? org.json.JSONArray ?: throw Refused("PROTOCOL")
                if (rows.length() > 100_000) throw Refused("SIZE")
                val seen = HashSet<String>()
                for (at in 0 until rows.length()) {
                    val row = rows.opt(at) as? org.json.JSONObject ?: throw Refused("PROTOCOL")
                    if (row.keys().asSequence().toSet() != setOf("name", "rev", "size")) throw Refused("PROTOCOL")
                    val name = row.opt("name") as? String ?: throw Refused("PROTOCOL")
                    plainName(area, name)
                    val count = when (val n = row.opt("size")) { is Int -> n.toLong(); is Long -> n; else -> throw Refused("PROTOCOL") }
                    if (count < 0 || !seen.add(name) || !githubSha.matches(row.opt("rev") as? String ?: "")) throw Refused("PROTOCOL")
                }
            }
            page
        }
    }
    fun plainBatchRetire(destination: String, batchId: String, operationIds: List<String>, sha256s: List<String>): org.json.JSONObject {
        requireOutbox()
        if (agreement.minor < 4 || SyncProtocol.PLAIN_BATCH_RETIRE !in agreement.capabilities) throw Refused("CAPABILITY")
        val ids = operationIds.toList(); val hashes = sha256s.toList()
        validateBatchPosition(batchId, 0, ids.size)
        if (!Regex("[a-f0-9]{32}").matches(destination) || ids.size != hashes.size || ids.toSet().size != ids.size ||
            ids.any { !Regex("[a-f0-9]{32}").matches(it) } || hashes.any { !Regex("[a-f0-9]{64}").matches(it) }) throw Refused("PROTOCOL")
        val reply = peer.plainBatchRetire(agreement.major, destination, batchId, ids.toTypedArray(), hashes.toTypedArray())
        if (reply.syncField("ok") != true) throw refused(reply)
        exact(reply, setOf("ok", "retired", "batchId", "count"))
        val retired = reply.syncField("retired") as? Boolean ?: throw Refused("PROTOCOL")
        if (reply.syncField("batchId") != batchId || reply.syncField("count") !is Int || reply.syncField("count") != ids.size) throw Refused("PROTOCOL")
        return org.json.JSONObject().put("retired", retired).put("batchId", batchId).put("count", ids.size)
    }
    private fun validateTerminal(state: String, rev: Any?, code: Any?, op: String, hasRevision: Boolean) {
        if (rev != null) plainRev(rev)
        if (op !in setOf("put", "remove") || op == "remove" && rev != null ||
            state == "verified" && (!hasRevision || (op == "put") != (rev != null)) || state in setOf("staged", "queued", "held") && hasRevision ||
            state == "held" && code !in setOf("CONFLICT", "NOT_CONFIGURED", "UNCONFIRMED", "AUTHORITY", "DEPENDENCY", "TOO_LARGE") || state != "held" && code != null) throw Refused("PROTOCOL")
    }
    fun plainOutbox(destination: String): org.json.JSONArray = plainOutboxPage(destination).getJSONArray("jobs")
    fun plainOutboxPage(destination: String): org.json.JSONObject {
        requireOutbox()
        if (agreement.minor < 4 || SyncProtocol.PLAIN_BATCH_RETIRE !in agreement.capabilities) throw Refused("CAPABILITY")
        val reply = peer.plainOutbox(agreement.major, destination)
        return (reply.syncField("page") as? ParcelFileDescriptor).use { fd ->
            if (reply.syncField("ok") != true) throw refused(reply)
            exact(reply, setOf("ok", "page", "size"))
            val size = reply.syncField("size") as? Long ?: throw Refused("PROTOCOL")
            if (fd == null || size !in 0..MAX_PLAIN_PAGE_BYTES) throw Refused("SIZE")
            val bytes = java.io.ByteArrayOutputStream()
            ParcelFileDescriptor.AutoCloseInputStream(fd).use { input ->
                val buffer = ByteArray(65536)
                while (true) { val n = input.read(buffer); if (n < 0) break; bytes.write(buffer, 0, n); if (bytes.size() > size) throw Refused("SIZE") }
            }
            if (bytes.size().toLong() != size) throw Refused("SIZE")
            val page = try { org.json.JSONObject(bytes.toString("UTF-8")) } catch (_: Exception) { throw Refused("PROTOCOL") }
            val hasPublications = page.has("publications")
            val githubFields = setOf("publications", "refusals").filter { page.has(it) }
            if (githubFields.isNotEmpty() && !githubOffered || page.keys().asSequence().toSet() != setOf("jobs", "retirements") + githubFields)
                throw Refused("PROTOCOL")
            val rows = page.getJSONArray("jobs"); val seen = HashSet<String>(); val jobsById = HashMap<String, org.json.JSONObject>()
            if (rows.length() > 100_000) throw Refused("SIZE")
            for (i in 0 until rows.length()) {
                val row = rows.getJSONObject(i)
                val optional = setOf("ifRev", "rev", "code").filter { row.has(it) }.toSet()
                if (row.keys().asSequence().toSet() != setOf("operationId", "op", "area", "name", "size", "sha256", "ifAbsent", "state", "batchId", "batchIndex", "batchSize", "dependencies") + optional) throw Refused("PROTOCOL")
                val operationId = row.get("operationId") as? String ?: throw Refused("PROTOCOL")
                if (!Regex("[a-f0-9]{32}").matches(operationId) || !seen.add(operationId)) throw Refused("PROTOCOL")
                plainName(row.get("area") as? String ?: throw Refused("PROTOCOL"), row.get("name") as? String ?: throw Refused("PROTOCOL"))
                validateBatchPosition(row.opt("batchId") as? String ?: throw Refused("PROTOCOL"),
                    row.opt("batchIndex") as? Int ?: throw Refused("PROTOCOL"), row.opt("batchSize") as? Int ?: throw Refused("PROTOCOL"))
                validateDependencies((row.opt("dependencies") as? org.json.JSONArray ?: throw Refused("PROTOCOL")).toString())
                val count = when (val value = row.get("size")) { is Int -> value.toLong(); is Long -> value; else -> throw Refused("PROTOCOL") }
                if (count !in 0..MAX_PLAIN_BYTES || !(row.get("sha256") as? String).orEmpty().matches(Regex("[a-f0-9]{64}"))) throw Refused("PROTOCOL")
                val absent = row.get("ifAbsent") as? Boolean ?: throw Refused("PROTOCOL")
                if (absent == row.has("ifRev")) throw Refused("PROTOCOL")
                val op = row.get("op") as? String ?: throw Refused("PROTOCOL")
                if (op == "remove" && absent) throw Refused("PROTOCOL")
                if (row.has("ifRev")) plainRev(row.get("ifRev"))
                val state = row.get("state") as? String ?: throw Refused("PROTOCOL")
                if (state !in OUTBOX_STATES) throw Refused("PROTOCOL")
                validateTerminal(state, if (row.has("rev") && !row.isNull("rev")) row.get("rev") else null, if (row.has("code")) row.get("code") else null, op, row.has("rev"))
                jobsById[operationId] = row
            }
            val retirements = page.opt("retirements") as? org.json.JSONArray ?: throw Refused("PROTOCOL")
            if (retirements.length() > 100_000) throw Refused("SIZE")
            val batches = HashSet<String>(); val proofMembers = HashSet<String>()
            for (at in 0 until retirements.length()) {
                val batch = retirements.opt(at) as? org.json.JSONObject ?: throw Refused("PROTOCOL")
                if (batch.keys().asSequence().toSet() != setOf("batchId", "operations", "reason") || batch.opt("reason") != "never_dispatched") throw Refused("PROTOCOL")
                val batchId = batch.opt("batchId") as? String ?: throw Refused("PROTOCOL")
                if (!Regex("[a-f0-9]{32}").matches(batchId) || !batches.add(batchId)) throw Refused("PROTOCOL")
                val members = batch.opt("operations") as? org.json.JSONArray ?: throw Refused("PROTOCOL")
                if (members.length() !in 1..512) throw Refused("SIZE")
                for (index in 0 until members.length()) {
                    val member = members.opt(index) as? org.json.JSONObject ?: throw Refused("PROTOCOL")
                    if (member.keys().asSequence().toSet() != setOf("id", "sha256")) throw Refused("PROTOCOL")
                    val id = member.opt("id") as? String ?: throw Refused("PROTOCOL")
                    val hash = member.opt("sha256") as? String ?: throw Refused("PROTOCOL")
                    if (!Regex("[a-f0-9]{32}").matches(id) || !Regex("[a-f0-9]{64}").matches(hash) || !seen.add(id)) throw Refused("PROTOCOL")
                    proofMembers.add(id)
                    if (seen.size > 100_000) throw Refused("SIZE")
                }
            }
            if (hasPublications) {
                val publications = page.opt("publications") as? org.json.JSONArray ?: throw Refused("PROTOCOL")
                if (publications.length() !in 1..100_000) throw Refused("PROTOCOL")
                for (at in 0 until publications.length()) {
                    val publication = publications.opt(at) as? org.json.JSONObject ?: throw Refused("PROTOCOL")
                    if (publication.keys().asSequence().toSet() != setOf("id", "place", "expectedHead", "commit", "tree", "receipts")) throw Refused("PROTOCOL")
                    val id = publication.opt("id") as? String ?: throw Refused("PROTOCOL")
                    if (!Regex("[a-f0-9]{32}").matches(id) || !batches.add(id)) throw Refused("PROTOCOL")
                    githubPlace(destination, publication.opt("place") as? String ?: throw Refused("PROTOCOL"))
                    for (key in listOf("expectedHead", "commit", "tree")) if (!githubSha.matches(publication.opt(key) as? String ?: "")) throw Refused("PROTOCOL")
                    val members = publication.opt("receipts") as? org.json.JSONArray ?: throw Refused("PROTOCOL")
                    if (members.length() !in 1..512) throw Refused("PROTOCOL")
                    for (index in 0 until members.length()) {
                        val receipt = members.opt(index) as? org.json.JSONObject ?: throw Refused("PROTOCOL")
                        if (receipt.keys().asSequence().toSet() != setOf("id", "rev", "sha256")) throw Refused("PROTOCOL")
                        val operation = receipt.opt("id") as? String ?: throw Refused("PROTOCOL")
                        if (!Regex("[a-f0-9]{32}").matches(operation) || !proofMembers.add(operation) || proofMembers.size > 100_000) throw Refused("PROTOCOL")
                        if (receipt.isNull("rev") != receipt.isNull("sha256")) throw Refused("PROTOCOL")
                        if (!receipt.isNull("rev") && (!githubSha.matches(receipt.opt("rev") as? String ?: "") ||
                            !Regex("[a-f0-9]{64}").matches(receipt.opt("sha256") as? String ?: ""))) throw Refused("PROTOCOL")
                        jobsById[operation]?.let { job ->
                            if (job.opt("state") != "verified" || job.opt("batchId") != id || receipt.opt("rev") != job.opt("rev") ||
                                receipt.opt("sha256") != (if (job.opt("op") == "remove") org.json.JSONObject.NULL else job.opt("sha256")))
                                throw Refused("PROTOCOL")
                        }
                    }
                }
            }
            if (page.has("refusals")) {
                val refusals = page.optJSONArray("refusals") ?: throw Refused("PROTOCOL")
                if (refusals.length() !in 1..100_000) throw Refused("PROTOCOL")
                for (at in 0 until refusals.length()) {
                    val proof = refusals.optJSONObject(at) ?: throw Refused("PROTOCOL")
                    val batch = proof.opt("id") as? String ?: throw Refused("PROTOCOL")
                    if (proof.keys().asSequence().toSet() != setOf("id", "place", "expectedHead", "reason", "evidence", "operations") ||
                        !Regex("[a-f0-9]{32}").matches(batch) || !batches.add(batch) || proof.opt("reason") != "head_changed" ||
                        proof.opt("evidence") != "preflight" || !githubSha.matches(proof.opt("expectedHead") as? String ?: "")) throw Refused("PROTOCOL")
                    githubPlace(destination, proof.opt("place") as? String ?: throw Refused("PROTOCOL"))
                    val members = proof.optJSONArray("operations") ?: throw Refused("PROTOCOL")
                    if (members.length() !in 1..512) throw Refused("PROTOCOL")
                    var hasHeldMember = false
                    for (index in 0 until members.length()) {
                        val member = members.optJSONObject(index) ?: throw Refused("PROTOCOL")
                        val id = member.opt("id") as? String ?: throw Refused("PROTOCOL")
                        val hash = member.opt("sha256") as? String ?: throw Refused("PROTOCOL")
                        if (member.keys().asSequence().toSet() != setOf("id", "sha256") || !Regex("[a-f0-9]{32}").matches(id) ||
                            !Regex("[a-f0-9]{64}").matches(hash) || !proofMembers.add(id) || proofMembers.size > 100_000) throw Refused("PROTOCOL")
                        jobsById[id]?.let { job ->
                            if (job.opt("state") != "held" || job.opt("code") != "CONFLICT" || job.opt("sha256") != hash ||
                                job.opt("batchId") != batch || job.opt("batchIndex") != index || job.opt("batchSize") != members.length()) throw Refused("PROTOCOL")
                            hasHeldMember = true
                        }
                    }
                    if (!hasHeldMember) throw Refused("PROTOCOL")
                }
            }
            page
        }
    }
    data class OutboxRead(val operationId: String, val size: Long, val sha256: String)
    fun plainOutboxGet(destination: String, operationId: String, output: OutputStream): OutboxRead {
        requireOutbox()
        val reply = peer.plainOutboxGet(agreement.major, destination, operationId)
        return (reply.syncField("file") as? ParcelFileDescriptor).use { fd ->
            if (reply.syncField("ok") != true) throw refused(reply)
            exact(reply, setOf("ok", "file", "operationId", "size", "sha256"))
            val size = reply.syncField("size") as? Long ?: throw Refused("PROTOCOL")
            val hash = reply.getString("sha256")?.takeIf { Regex("[a-f0-9]{64}").matches(it) } ?: throw Refused("PROTOCOL")
            if (fd == null || reply.syncField("operationId") != operationId || size !in 0..MAX_PLAIN_BYTES) throw Refused("PROTOCOL")
            val digest = MessageDigest.getInstance("SHA-256"); var total = 0L
            ParcelFileDescriptor.AutoCloseInputStream(fd).use { input ->
                val buffer = ByteArray(65536)
                while (true) { val n = input.read(buffer); if (n < 0) break; total += n; if (total > size) throw Refused("SIZE"); digest.update(buffer, 0, n); output.write(buffer, 0, n) }
            }
            if (total != size || digest.digest().toHex() != hash) throw Refused("DIGEST")
            OutboxRead(operationId, size, hash)
        }
    }
    fun plainOutboxAcknowledge(destination: String, operationId: String, sha256: String, disposition: String) {
        requireOutbox()
        val reply = peer.plainOutboxAcknowledge(agreement.major, destination, operationId, sha256, disposition)
        if (reply.syncField("ok") != true) throw refused(reply)
        exact(reply, setOf("ok", "acknowledged", "operationId", "sha256"))
        if (reply.syncField("acknowledged") != true || reply.syncField("operationId") != operationId || reply.syncField("sha256") != sha256) throw Refused("PROTOCOL")
    }
    private val signingOffered: Boolean get() = agreement.minor >= 6 && SyncProtocol.SIGNING_PENDING in agreement.capabilities
    fun signingPut(id: String, provider: String, origin: String, statusToken: String, filename: String, expiresAt: Long): Boolean {
        if (!signingOffered) throw Refused("CAPABILITY")
        authorize(peer, agreement.major, entitlement)
        val reply = peer.signingPut(agreement.major, id, provider, origin, statusToken, filename, expiresAt)
        if (reply.syncField("ok") != true) throw refused(reply)
        exact(reply, setOf("ok", "id", "ask"))
        if (reply.syncField("id") != id) throw Refused("PROTOCOL")
        return reply.syncField("ask") as? Boolean ?: throw Refused("PROTOCOL")
    }
    fun signingRemove(id: String) {
        if (!signingOffered) throw Refused("CAPABILITY")
        val reply = peer.signingRemove(agreement.major, id)
        if (reply.syncField("ok") != true) throw refused(reply)
        exact(reply, setOf("ok", "id"))
        if (reply.syncField("id") != id) throw Refused("PROTOCOL")
    }
    fun plainOutboxRetire(destination: String, operationId: String, sha256: String) {
        requireOutbox()
        val reply = peer.plainOutboxRetire(agreement.major, destination, operationId, sha256)
        if (reply.syncField("ok") != true) throw refused(reply)
        exact(reply, setOf("ok", "retired", "operationId", "sha256"))
        if (reply.syncField("retired") != true || reply.syncField("operationId") != operationId || reply.syncField("sha256") != sha256) throw Refused("PROTOCOL")
    }

}
