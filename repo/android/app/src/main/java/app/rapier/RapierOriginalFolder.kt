package app.rapier

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import java.io.File
import java.util.UUID
import org.json.JSONObject

internal class RapierOriginalFolder(private val activity: MainActivity, private val documents: RapierDocuments) : AutoCloseable {
    private var pending: ((Result<JSONObject>) -> Unit)? = null
    private val sessions = linkedMapOf<String, OriginalFolderSession>()
    @Volatile private var closed = false
    fun choose(reply: (Result<JSONObject>) -> Unit) {
        if (closed || activity.lockedNoteMode || pending != null) { reply(Result.failure(FolderRefused("unavailable"))); return }
        pending = reply
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or
            Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION)
        activity.getSharedPreferences("original-folder", 0).getString("tree", null)?.let {
            intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI, Uri.parse(it))
        }
        try { activity.launchOriginalFolderPicker(intent) }
        catch (error: Exception) { pending = null; reply(Result.failure(error)) }
    }
    fun selected(resultCode: Int, data: Intent?) {
        val reply = pending; pending = null
        if (closed || activity.lockedNoteMode) return
        val uri = data?.data
        if (resultCode != Activity.RESULT_OK || uri == null) { reply?.invoke(Result.success(JSONObject().put("cancelled", true))); return }
        val modes = (data.flags and (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION))
        documents.execute({
            folderRequire(uri.scheme == "content" && DocumentsContract.isTreeUri(uri) && modes and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0, "invalid_tree")
            activity.contentResolver.takePersistableUriPermission(uri, modes)
            folderRequire(activity.getSharedPreferences("original-folder", 0).edit().putString("tree", uri.toString()).commit(), "storage_unavailable")
            if (reply == null) JSONObject().put("cancelled", true) else open(uri)
        }, { if (!closed) reply?.invoke(Result.success(it)) }, { if (!closed) reply?.invoke(Result.failure(it)) })
    }
    private fun open(tree: Uri): JSONObject {
        folderRequire(!closed && sessions.size < 2, "folder_limit")
        val resolver = activity.contentResolver
        val rootIdentity = DocumentsContract.getTreeDocumentId(tree)
        fun uri(entry: OriginalFolderEntry) = DocumentsContract.buildDocumentUriUsingTree(tree, entry.identity)
        val projection = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE,
            Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED, Document.COLUMN_FLAGS)
        fun query(address: Uri): List<OriginalFolderEntry> {
            val result = ArrayList<OriginalFolderEntry>()
            resolver.query(address, projection, null, null, null)?.use { cursor ->
                folderRequire(!cursor.extras.getBoolean(DocumentsContract.EXTRA_LOADING, false), "provider_loading")
                while (cursor.moveToNext()) {
                    folderRequire(result.size < 100000, "listing_limit")
                    val directory = cursor.getString(2) == Document.MIME_TYPE_DIR
                    val size = if (directory) 0L else if (cursor.isNull(3)) -1 else cursor.getLong(3)
                    val flags = cursor.getLong(5)
                    if (flags and Document.FLAG_VIRTUAL_DOCUMENT.toLong() != 0L) continue
                    result += OriginalFolderEntry(cursor.getString(0), cursor.getString(1), directory, size,
                        "$size:${if (cursor.isNull(4)) 0 else cursor.getLong(4)}", flags and Document.FLAG_SUPPORTS_WRITE.toLong() != 0L)
                }
            } ?: throw FolderRefused("provider_unavailable")
            return result
        }
        val root = query(DocumentsContract.buildDocumentUriUsingTree(tree, rootIdentity)).singleOrNull()
            ?: throw FolderRefused("not_directory")
        folderRequire(root.directory, "not_directory")
        val backend = object : OriginalFolderFiles {
            override val root = root
            override fun permission(write: Boolean) {
                folderRequire(!closed && !activity.lockedNoteMode, "revoked")
                folderRequire(resolver.persistedUriPermissions.any { it.uri == tree && it.isReadPermission && (!write || it.isWritePermission) }, "permission_revoked")
            }
            override fun children(directory: OriginalFolderEntry) = query(DocumentsContract.buildChildDocumentsUriUsingTree(tree, directory.identity))
            override fun input(file: OriginalFolderEntry) = resolver.openInputStream(uri(file)) ?: throw FolderRefused("unreadable")
            override fun create(parent: OriginalFolderEntry, name: String): OriginalFolderEntry {
                val created = DocumentsContract.createDocument(resolver, uri(parent), "text/markdown", name) ?: throw FolderRefused("create_failed")
                return query(created).single()
            }
            override fun rename(file: OriginalFolderEntry, name: String): OriginalFolderEntry {
                val renamed = DocumentsContract.renameDocument(resolver, uri(file), name) ?: throw FolderRefused("rename_failed")
                return query(renamed).single()
            }
            override fun save(file: OriginalFolderEntry, stage: File, length: Long, digest: String, expected: String) {
                folderRequire(file.writable, "read_only")
                documents.saveOriginalFolderFile(uri(file), file.name, stage, length, digest, expected)
            }
        }
        val token = UUID.randomUUID().toString()
        val session = OriginalFolderSession(backend, File(activity.cacheDir, "original-folder/$token"))
        sessions[token] = session
        documents.setActiveOriginalFolderUri(DocumentsContract.buildDocumentUriUsingTree(tree, rootIdentity))
        return session.hello().put("token", token)
    }
    fun call(token: String, method: String, args: JSONObject): JSONObject {
        folderRequire(!closed, "revoked")
        return try { JSONObject().put("value", (sessions[token] ?: throw FolderRefused("revoked")).call(method, args)) }
        catch (error: FolderRefused) { JSONObject().put("error", error.code) }
        catch (_: SecurityException) { JSONObject().put("error", "permission_revoked") }
    }
    fun release(token: String) {
        sessions.remove(token)?.close()
        if (sessions.isEmpty()) documents.setActiveOriginalFolderUri(null)
    }
    override fun close() {
        closed = true; pending?.invoke(Result.failure(FolderRefused("revoked"))); pending = null
        documents.setActiveOriginalFolderUri(null)
        documents.execute({ sessions.values.forEach { it.close() }; sessions.clear(); JSONObject() }, {}, {})
    }
}
