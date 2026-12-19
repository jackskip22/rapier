package app.rapier

import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject

internal class FolderRefused(val code: String) : Exception(code)
internal fun folderRequire(value: Boolean, code: String) { if (!value) throw FolderRefused(code) }
private const val FOLDER_MAX_BYTES = 64L * 1024 * 1024

internal data class OriginalFolderEntry(val identity: String, val name: String, val directory: Boolean,
    val size: Long = 0, val version: String = "", val writable: Boolean = false)

internal interface OriginalFolderFiles {
    val root: OriginalFolderEntry
    fun permission(write: Boolean = false)
    fun children(directory: OriginalFolderEntry): List<OriginalFolderEntry>
    fun input(file: OriginalFolderEntry): InputStream
    fun create(parent: OriginalFolderEntry, name: String): OriginalFolderEntry
    fun rename(file: OriginalFolderEntry, name: String): OriginalFolderEntry
    fun save(file: OriginalFolderEntry, stage: File, length: Long, digest: String, expected: String)
}

internal class OriginalFolderSession(private val files: OriginalFolderFiles, private val scratch: File) : AutoCloseable {
    private data class Pin(val entry: OriginalFolderEntry, val path: List<String>, val parents: List<String>)
    private data class Listing(val parent: Pin, val rows: List<OriginalFolderEntry>, var at: Int = 0)
    private data class Reading(val file: File, val size: Long, val version: String)
    private data class Writing(val pin: Pin, val file: File, val size: Long, val digest: String,
        val expected: JSONObject, var at: Long = 0, var result: JSONObject? = null, var finished: Boolean = false)
    private val pins = linkedMapOf<String, Pin>()
    private val listings = linkedMapOf<String, Listing>()
    private val reads = linkedMapOf<String, Reading>()
    private val writes = linkedMapOf<String, Writing>()
    private var serial = 0L
    private var active = true
    private var entries = 0L
    private var bodyReads = 0L
    private var bodyBytes = 0L
    private var writeCount = 0L
    private val rootId: String
    init {
        folderRequire(scratch.mkdirs() || scratch.isDirectory, "storage_unavailable")
        files.permission()
        rootId = pin(Pin(files.root, emptyList(), emptyList())).getString("id")
    }
    private fun next() = (++serial).toString()
    private fun parts(path: String): List<String> {
        folderRequire(path.length <= 8192 && !path.contains('\\') && path.none { it == '\u0000' }, "invalid_path")
        val values = if (path.isEmpty()) emptyList() else path.split('/')
        folderRequire(values.size <= 64 && values.all { validName(it) }, "invalid_path")
        return values
    }
    private fun validName(value: String): Boolean = value.isNotEmpty() && value != "." && value != ".." &&
        !value.startsWith('.') && value.toByteArray(Charsets.UTF_8).size <= 255 &&
        value.none { it == '/' || it == '\\' || it == '\u0000' } &&
        value.toByteArray(Charsets.UTF_8).toString(Charsets.UTF_8) == value
    private fun row(id: String, p: Pin) = JSONObject().put("id", id).put("name", p.entry.name)
        .put("kind", if (p.entry.directory) "directory" else "file").put("displayPath", p.path.joinToString("/"))
        .put("size", p.entry.size).put("version", p.entry.version)
    private fun pin(p: Pin): JSONObject {
        folderRequire(pins.size < 256, "pin_limit")
        val id = next(); pins[id] = p
        return row(id, p)
    }
    private fun held(id: String) = pins[id] ?: throw FolderRefused("stale_locator")
    private fun children(parent: OriginalFolderEntry): List<OriginalFolderEntry> {
        files.permission()
        folderRequire(parent.directory, "not_directory")
        val rows = files.children(parent)
        folderRequire(rows.size <= 100000, "listing_limit")
        return rows.filter { validName(it.name) }
    }
    private fun child(parent: OriginalFolderEntry, name: String): OriginalFolderEntry {
        val matches = children(parent).filter { it.name == name }
        folderRequire(matches.size <= 1, "ambiguous_name")
        return matches.singleOrNull() ?: throw FolderRefused("not_found")
    }
    private fun resolve(path: List<String>): Pin {
        var entry = files.root
        val parents = mutableListOf<String>()
        for (piece in path) { parents += entry.identity; entry = child(entry, piece) }
        return Pin(entry, path, parents)
    }
    private fun parent(p: Pin): OriginalFolderEntry {
        folderRequire(p.path.isNotEmpty(), "not_file")
        val now = resolve(p.path.dropLast(1))
        folderRequire(now.parents + now.entry.identity == p.parents, "stale_locator")
        return now.entry
    }
    private fun validate(p: Pin): Pin {
        val now = resolve(p.path)
        folderRequire(now.parents == p.parents && now.entry.identity == p.entry.identity &&
            now.entry.directory == p.entry.directory, "stale_locator")
        return now
    }
    private fun metadata(p: Pin) = JSONObject().put("size", p.entry.size).put("version", p.entry.version)
    private fun stage(entry: OriginalFolderEntry, maximum: Long): Pair<File, String> {
        folderRequire(!entry.directory && maximum in 0..FOLDER_MAX_BYTES, "not_file")
        val file = File.createTempFile("read-", ".part", scratch)
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            var size = 0L
            files.input(entry).buffered().use { input -> FileOutputStream(file).use { output ->
                val buffer = ByteArray(65536)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    if (count == 0) continue
                    size += count
                    folderRequire(size <= maximum, "too_large")
                    digest.update(buffer, 0, count); output.write(buffer, 0, count)
                }
                output.fd.sync()
            } }
            bodyReads++; bodyBytes += size
            return file to digest.digest().toHex()
        } catch (error: Throwable) { file.delete(); throw error }
    }
    private fun generation(p: Pin): String {
        val (file, digest) = stage(p.entry, FOLDER_MAX_BYTES)
        try {
            val after = validate(p)
            folderRequire(after.entry.version == p.entry.version && after.entry.size == p.entry.size &&
                file.length() == p.entry.size, "changed_during_read")
            return "sha256:$digest:${file.length()}"
        } finally { file.delete() }
    }
    private fun expected(p: Pin, want: JSONObject): Boolean {
        return try {
            val now = validate(p)
            now.entry.size == want.getLong("size") && now.entry.version == want.getString("version") &&
                generation(now) == "sha256:${want.getString("digest")}:${want.getLong("size")}"
        } catch (error: FolderRefused) {
            if (error.code in setOf("not_found", "stale_locator", "changed_during_read")) false else throw error
        }
    }
    private fun vacant(parent: OriginalFolderEntry, name: String) {
        folderRequire(children(parent).none { it.name == name }, "destination_exists")
    }
    private fun create(parent: OriginalFolderEntry, name: String): OriginalFolderEntry {
        folderRequire(validName(name) && name.endsWith(".md", true), "invalid_name")
        files.permission(true); vacant(parent, name)
        val created = files.create(parent, name)
        folderRequire(created.name == name && !created.directory && created.size == 0L, "create_unverified")
        val found = child(parent, name)
        folderRequire(found.identity == created.identity, "create_unverified")
        return found
    }
    private fun save(write: Writing): JSONObject {
        folderRequire(write.at == write.size && write.file.length() == write.size, "incomplete_write")
        val digest = MessageDigest.getInstance("SHA-256")
        write.file.inputStream().use { input -> val buffer = ByteArray(65536); while (true) {
            val count = input.read(buffer); if (count < 0) break; digest.update(buffer, 0, count)
        } }
        folderRequire(digest.digest().toHex() == write.digest, "digest_mismatch")
        files.permission(true)
        val parent = parent(write.pin)
        var matched = expected(write.pin, write.expected)
        folderRequire(matched || write.digest != write.expected.getString("digest") || write.size != write.expected.getLong("size"), "external_file_changed")
        if (matched && write.digest == write.expected.getString("digest") && write.size == write.expected.getLong("size"))
            return JSONObject().put("status", "unchanged").put("metadata", metadata(validate(write.pin)))
        var target = if (matched) validate(write.pin).entry else null
        if (matched) {
            try {
                files.save(target!!, write.file, write.size, write.digest,
                    "sha256:${write.expected.getString("digest")}:${write.expected.getLong("size")}")
            } catch (error: FolderRefused) { if (error.code == "external_file_changed") matched = false else throw error }
        }
        if (!matched) {
            val base = write.pin.entry.name.substringBeforeLast('.')
            val ext = write.pin.entry.name.substringAfterLast('.')
            val occupied = children(parent).mapTo(hashSetOf()) { it.name }
            val name = (1..999).asSequence().map { "$base (edited${if (it == 1) "" else " $it"}).$ext" }
                .firstOrNull { it !in occupied } ?: throw FolderRefused("copy_name_limit")
            target = create(parent, name)
            files.save(target, write.file, write.size, write.digest,
                "sha256:${MessageDigest.getInstance("SHA-256").digest().toHex()}:0")
        }
        writeCount++
        val current = child(parent(write.pin), target!!.name)
        folderRequire(current.identity == target.identity, "write_unverified")
        val fresh = Pin(current, write.pin.path.dropLast(1) + current.name, write.pin.parents)
        folderRequire(generation(fresh) == "sha256:${write.digest}:${write.size}", "write_unverified")
        return if (!matched) JSONObject().put("status", "kept-both").put("destinationName", current.name)
        else JSONObject().put("status", "saved").put("metadata", metadata(fresh)).put("destinationName", current.name)
    }
    fun hello() = JSONObject().put("root", row(rootId, held(rootId))).put("capabilities", JSONObject()
        .put("provider", "android").put("checkedSave", true).put("verifiedWriteBack", true)
        .put("conditionalCommit", false).put("pinnedIdentity", false).put("confinedRead", true)
        .put("coherentRead", false).put("parentAnchored", true).put("boundedEnumeration", false))
    fun call(method: String, args: JSONObject): Any {
        folderRequire(active, "revoked"); files.permission()
        return when (method) {
            "lookup" -> pin(resolve(parts(args.getString("path"))))
            "relative" -> { validate(held(args.getString("id"))); pin(resolve(parts(args.getString("path")))) }
            "retain" -> { val p = held(args.getString("id")); if (args.optBoolean("forSave")) { parent(p); pin(p) } else pin(validate(p)) }
            "release" -> { val ids = args.getJSONArray("ids"); folderRequire(ids.length() <= 256, "request_limit")
                for (i in 0 until ids.length()) ids.getString(i).takeIf { it != rootId }?.let { pins.remove(it) }; true }
            "validate" -> metadata(validate(held(args.getString("id"))))
            "listStart" -> { folderRequire(listings.size < 4, "cursor_limit"); val p = validate(held(args.getString("id")))
                val id = next(); listings[id] = Listing(p, children(p.entry)); id }
            "listNext" -> { val list = listings[args.getString("cursor")] ?: throw FolderRefused("stale_cursor")
                val limit = args.getInt("limit"); folderRequire(limit in 1..128, "invalid_limit")
                val rows = JSONArray(); val end = minOf(list.rows.size, list.at + limit)
                folderRequire(pins.size + end - list.at <= 256, "pin_limit")
                while (list.at < end) { val e = list.rows[list.at++]; rows.put(pin(Pin(e,
                    list.parent.path + e.name, list.parent.parents + list.parent.entry.identity))); entries++ }
                JSONObject().put("entries", rows).put("done", list.at == list.rows.size) }
            "listClose" -> { listings.remove(args.getString("cursor")); true }
            "readStart" -> { val p = validate(held(args.getString("id")))
                folderRequire(reads.size < 4 && p.entry.size in 0..FOLDER_MAX_BYTES &&
                    reads.values.sumOf { it.size } + p.entry.size <= FOLDER_MAX_BYTES, "read_limit")
                val (file, digest) = stage(p.entry, p.entry.size)
                try { val after = validate(p)
                    folderRequire(after.entry.version == p.entry.version && after.entry.size == file.length(), "changed_during_read")
                    val id = next(); val version = "sha256:$digest:${file.length()}"
                    reads[id] = Reading(file, file.length(), version)
                    JSONObject().put("read", id).put("size", file.length()).put("version", version)
                } catch (error: Throwable) { file.delete(); throw error } }
            "readChunk" -> { val r = reads[args.getString("read")] ?: throw FolderRefused("stale_read")
                val offset = args.getLong("offset"); val length = args.getInt("length")
                folderRequire(length in 0..65536 && offset >= 0 && offset <= r.size - length, "invalid_chunk")
                val bytes = ByteArray(length); RandomAccessFile(r.file, "r").use { it.seek(offset); it.readFully(bytes) }
                JSONObject().put("data", Base64.getEncoder().encodeToString(bytes)).put("version", r.version) }
            "readClose" -> { reads.remove(args.getString("read"))?.file?.delete(); true }
            "writeStart" -> { val p = held(args.getString("id")); parent(p); files.permission(true)
                val size = args.getLong("size"); val digest = args.getString("digest"); val want = args.getJSONObject("expected")
                folderRequire(writes.isEmpty() && size in 0..FOLDER_MAX_BYTES && digest.matches(Regex("[0-9a-f]{64}")) &&
                    want.getLong("size") in 0..FOLDER_MAX_BYTES && want.getString("digest").matches(Regex("[0-9a-f]{64}")), "write_limit")
                val id = next(); writes[id] = Writing(p, File.createTempFile("write-", ".part", scratch), size, digest, want); id }
            "writeChunk" -> { val w = writes[args.getString("write")] ?: throw FolderRefused("stale_write")
                folderRequire(!w.finished, "write_finished")
                val encoded = args.getString("data"); folderRequire(encoded.length <= 10924, "invalid_chunk")
                val bytes = try { Base64.getDecoder().decode(encoded) } catch (_: IllegalArgumentException) { throw FolderRefused("invalid_chunk") }
                folderRequire(bytes.size <= 8192 && args.getLong("offset") == w.at && w.at + bytes.size <= w.size, "invalid_chunk")
                FileOutputStream(w.file, true).use { it.write(bytes) }; w.at += bytes.size; true }
            "writeFinish" -> { val w = writes[args.getString("write")] ?: throw FolderRefused("stale_write")
                w.result ?: run {
                    folderRequire(!w.finished, "write_finished")
                    folderRequire(w.at == w.size, "incomplete_write")
                    w.finished = true
                    FileOutputStream(w.file, true).use { it.fd.sync() }
                    save(w).also { w.result = it }
                } }
            "writeClose" -> { writes.remove(args.getString("write"))?.file?.delete(); true }
            "create" -> { val p = validate(held(args.getString("id"))); val e = create(p.entry, args.getString("name"))
                pin(Pin(e, p.path + e.name, p.parents + p.entry.identity)) }
            "rename" -> { val p = validate(held(args.getString("id"))); val name = args.getString("name")
                folderRequire(validName(name) && name.endsWith(".md", true) && !p.entry.directory, "invalid_name")
                files.permission(true); folderRequire(expected(p, args.getJSONObject("expected")), "external_file_changed")
                val parent = parent(p); vacant(parent, name); val renamed = files.rename(p.entry, name)
                val now = child(parent, name); folderRequire(now.identity == renamed.identity && now.name == name, "rename_unverified")
                val fresh = Pin(now, p.path.dropLast(1) + name, p.parents)
                val want = args.getJSONObject("expected")
                folderRequire(generation(fresh) == "sha256:${want.getString("digest")}:${want.getLong("size")}", "rename_unverified")
                pin(fresh) }
            "stats" -> JSONObject().put("pins", pins.size).put("cursors", listings.size).put("entries", entries)
                .put("bodyReads", bodyReads).put("bodyBytes", bodyBytes).put("writes", writeCount)
                .put("pendingBodyBytes", reads.values.sumOf { it.size } + writes.values.sumOf { it.at })
            else -> throw FolderRefused("unknown_operation")
        }
    }
    override fun close() {
        active = false; pins.clear(); listings.clear()
        reads.values.forEach { it.file.delete() }; reads.clear()
        writes.values.forEach { it.file.delete() }; writes.clear()
        scratch.delete()
    }
}

