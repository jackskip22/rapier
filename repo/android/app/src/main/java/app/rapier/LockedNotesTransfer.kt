package app.rapier

import android.content.Context
import java.io.File
import java.util.Base64
import java.util.UUID
import org.json.JSONObject

internal class LockedNotesTransfer(private val context: Context, key: ByteArray, val size: Int, val digest: String) : AutoCloseable {
    var id: String = UUID.randomUUID().toString()
        private set
    var resuming = false
        private set
    private val key = key.copyOf()
    private val upload = WipingBytes()
    private var store: LockedNoteFiles? = null
    private var origin: JSONObject? = null
    @Synchronized fun append(offset: Int, value: String): Int {
        val bytes = Base64.getDecoder().decode(value)
        require(bytes.size in 1..NativeNotesStore.CHUNK && offset == upload.size() && bytes.size <= size - offset)
        try { upload.write(bytes); return upload.size() } finally { bytes.fill(0) }
    }
    @Synchronized fun stage(): String {
        check(store == null && upload.size() == size)
        val bytes = upload.toByteArray()
        try {
            check(LockedNoteFiles.hash(bytes) == digest) { "The note transfer is incomplete" }
            val packet = JSONObject(String(bytes, Charsets.UTF_8))
            require(packet.getInt("version") == 1)
            val file = packet.getString("file"); val noteId = packet.getString("id")
            require(file.length in 1..512 && !file.startsWith(".") && file != "notes.json" && file.none { it == '/' || it == '\\' || it == '\u0000' } && widgetNoteId(noteId))
            val entries = linkedMapOf<String, ByteArray>()
            val rows = packet.getJSONArray("files")
            for (i in 0 until rows.length()) {
                val row = rows.getJSONObject(i); val name = row.getString("name")
                require(name !in entries)
                val content = Base64.getDecoder().decode(row.getString("base64"))
                require(content.size == row.getInt("size") && LockedNoteFiles.hash(content) == row.getString("sha256"))
                entries[name] = content
            }
            require(entries.containsKey(file) && entries.containsKey("notes.json"))
            val ledger = JSONObject(String(entries.getValue("notes.json"), Charsets.UTF_8)).getJSONObject("notes").getJSONObject(file).getString("canonicalHistory")
            require(ledger.matches(Regex("[0-9a-f]{64}")))
            origin = JSONObject().put("file", file).put("id", noteId).put("digest", LockedNoteFiles.hash(entries.getValue(file))).put("ledger", ledger)
                .put("historyDigest", entries["history/manifests/" + noteId.replace(':', '!') + ".json"]?.let(LockedNoteFiles::hash) ?: JSONObject.NULL)
                .put("media", org.json.JSONArray().apply { entries.filterKeys { it.startsWith("attachments/") || it.startsWith("audio/") }.forEach { (name, data) ->
                    put(JSONObject().put("name", name).put("digest", LockedNoteFiles.hash(data)))
                } })
            entries[".rapier-lock-origin"] = origin.toString().toByteArray(Charsets.UTF_8)
            val target = File(LockedNotes.directory(context), "$id.locked")
            val held = LockedNoteFiles(target, key)
            store = held
            try { held.install(entries) }
            catch (error: Exception) { held.close(); store = null; throw error }
            finally { entries.values.forEach { it.fill(0) } }
            return id
        } finally { bytes.fill(0); upload.wipe() }
    }
    @Synchronized fun finish(): LockedNoteFiles {
        val held = store ?: error("The encrypted note has not been verified")
        val origin = origin ?: error("The note transfer has no identity")
        check(!File(notesDirectory(context), origin.getString("file")).exists()) { "The ordinary note still exists. Locking has not finished." }
        val manifest = "history/manifests/" + origin.getString("id").replace(':', '!') + ".json"
        check(!File(notesDirectory(context), manifest).exists()) { "The ordinary history still exists. Locking has not finished." }
        LockedNotes.hideProjection(context, id, origin.getString("id"))
        RapierReminders.forgetLocked(context, origin.getString("id"))
        NoteShortcuts.locked(context, origin.getString("id"))
        NotesWidgetState.error(context, "")
        java.io.FileOutputStream(File(LockedNotes.directory(context), "$id.ready")).use { it.fd.sync() }
        NoteFiles.syncDirectory(LockedNotes.directory(context))
        store = null; key.fill(0); return held
    }
    @Synchronized override fun close() { store?.close(); store = null; key.fill(0); upload.wipe() }
    @Synchronized fun pending(): JSONObject = JSONObject(origin.toString()).put("transfer", id)
    companion object {
        fun resume(context: Context, files: LockedNoteFiles): LockedNotesTransfer = LockedNotesTransfer(context, ByteArray(32), 0, "").also {
            it.id = files.identity; it.origin = files.origin(); it.store = files; it.resuming = true
        }
    }
}
