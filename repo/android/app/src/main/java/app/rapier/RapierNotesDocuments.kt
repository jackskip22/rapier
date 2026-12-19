package app.rapier

import android.database.Cursor
import android.database.MatrixCursor
import android.os.CancellationSignal
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.DocumentsProvider
import android.webkit.MimeTypeMap
import java.io.File
import java.io.FileNotFoundException
import java.nio.file.Files

class RapierNotesDocuments : DocumentsProvider() {
    private val owners = NoteOwners.shared
    private val closer: Handler by lazy { Handler(HandlerThread("RapierNotesDocumentsClose").also { it.start() }.looper) }
    private var startup: NotesStartup? = null

    override fun onCreate(): Boolean {
        val ctx = context ?: return true
        startup = notesStartup(ctx)
        return true
    }

    private fun ready(): NotesStartup {
        val state = startup ?: throw IllegalStateException("The Notes provider has not started")
        state.awaitReady(Looper.myLooper() != Looper.getMainLooper())
        return state
    }

    private fun documentIdOf(file: File): String? = runCatching {
        documentId("", file.canonicalFile.relativeTo(root().canonicalFile).invariantSeparatorsPath)
    }.getOrNull()

    override fun queryRoots(projection: Array<out String>?): Cursor {
        val cols = projection ?: ROOT_COLUMNS
        val cursor = MatrixCursor(cols)
        val row = cursor.newRow()
        val flags = DocumentsContract.Root.FLAG_LOCAL_ONLY or
            DocumentsContract.Root.FLAG_SUPPORTS_CREATE or
            DocumentsContract.Root.FLAG_SUPPORTS_RECENTS or
            DocumentsContract.Root.FLAG_SUPPORTS_IS_CHILD
        for (column in cols) {
            when (column) {
                DocumentsContract.Root.COLUMN_ROOT_ID -> row.add(ROOT_ID)
                DocumentsContract.Root.COLUMN_DOCUMENT_ID -> row.add(ROOT_ID)
                DocumentsContract.Root.COLUMN_TITLE -> row.add(ROOT_TITLE)
                DocumentsContract.Root.COLUMN_FLAGS -> row.add(flags)
                DocumentsContract.Root.COLUMN_ICON -> row.add(R.mipmap.ic_launcher)
                DocumentsContract.Root.COLUMN_MIME_TYPES -> row.add("*/*")
                DocumentsContract.Root.COLUMN_AVAILABLE_BYTES -> row.add(null)
                else -> row.add(null)
            }
        }
        return cursor
    }

    override fun queryDocument(documentId: String, projection: Array<out String>?): Cursor {
        ready()
        val file = fileFor(documentId)
        val cols = projection ?: DOCUMENT_COLUMNS
        val cursor = MatrixCursor(cols)
        writeDocument(cursor, cols, documentId, file)
        return cursor
    }

    override fun queryRecentDocuments(rootId: String, projection: Array<out String>?): Cursor {
        ready()
        if (rootId != ROOT_ID) throw FileNotFoundException()
        val cols = projection ?: DOCUMENT_COLUMNS
        val cursor = MatrixCursor(cols)
        val base = root()
        val order = compareBy<File> { it.lastModified() }.thenByDescending { it.path }
        val recent = java.util.PriorityQueue(order)
        base.walkTopDown().onEnter { it == base || !it.name.startsWith('.') && !Files.isSymbolicLink(it.toPath()) &&
            (it.parentFile != base || it.name !in TOP_PRIVATE && it.name !in TOP_READ_ONLY) }
            .filter { it.isFile && !it.name.startsWith('.') &&
                !Files.isSymbolicLink(it.toPath()) && it.extension.lowercase() in setOf("md", "markdown", "txt") }
            .forEach { file ->
                recent.add(file)
                if (recent.size > 64) recent.remove()
            }
        recent.sortedWith(order.reversed()).forEach { file ->
            val id = documentId("", file.relativeTo(base).invariantSeparatorsPath)
            runCatching { fileFor(id) }.getOrNull()?.takeIf { it.isFile }?.let { writeDocument(cursor, cols, id, it) }
        }
        return cursor
    }

    override fun queryChildDocuments(
        parentDocumentId: String,
        projection: Array<out String>?,
        sortOrder: String?,
    ): Cursor {
        ready()
        val parent = fileFor(parentDocumentId)
        if (!parent.isDirectory) throw FileNotFoundException()
        val cols = projection ?: DOCUMENT_COLUMNS
        val cursor = MatrixCursor(cols)
        val children = parent.listFiles() ?: return cursor
        children.sortedBy { it.name.lowercase() }.forEach { child ->
            if (hidden(parentDocumentId == ROOT_ID, child.name) || Files.isSymbolicLink(child.toPath())) return@forEach
            val id = documentId(relativeOf(parentDocumentId), child.name)
            writeDocument(cursor, cols, id, child)
        }
        return cursor
    }

    override fun openDocument(
        documentId: String,
        mode: String,
        signal: CancellationSignal?,
    ): ParcelFileDescriptor {
        val state = ready()
        val file = fileFor(documentId)
        if (!file.isFile) throw FileNotFoundException()
        val parsed = ParcelFileDescriptor.parseMode(mode)
        if (!mode.contains('w')) return ParcelFileDescriptor.open(file, parsed)
        if (readOnly(documentId)) throw FileNotFoundException()
        val stager = state.staging
        val open = try { stager.open(file, mode) } catch (_: java.io.IOException) { throw FileNotFoundException() } catch (_: IllegalStateException) { throw FileNotFoundException() }
        return try {
            ParcelFileDescriptor.open(open.stage, parsed, closer) { error ->
                try {
                    val outcome = stager.close(open, error != null)
                    if (outcome is ProviderStaging.Outcome.Kept) documentIdOf(outcome.copy)?.let(::notify)
                    if (outcome is ProviderStaging.Outcome.Committed) documentIdOf(open.live)?.let(::notify)
                } catch (_: Exception) {   }
            }
        } catch (error: Throwable) { open.stage.delete(); open.meta.delete(); throw error }
    }

    override fun createDocument(parentDocumentId: String, mimeType: String, displayName: String): String {
        ready()
        val parent = fileFor(parentDocumentId)
        if (parentDocumentId != ROOT_ID || mimeType == DocumentsContract.Document.MIME_TYPE_DIR) throw FileNotFoundException()
        if (!parent.isDirectory) throw FileNotFoundException()
        val typedExt = displayName.substringAfterLast('.', "").lowercase(java.util.Locale.ROOT)
        val wanted = noteName(sanitizeName(true, displayName), if (mimeType == "text/plain") "txt" else "md",
            keepTyped = (mimeType.isNotEmpty() && !mimeType.startsWith("text/")) ||
                (typedExt.isNotEmpty() && typedExt !in setOf("md", "markdown", "txt") && AndroidBackupFiles.allowed( "x.$typedExt")))
        var name = ""
        for (attempt in 0 until 5) {
            name = freshName(parent, wanted)
            val created = File(parent, name)
            if (Files.isSymbolicLink(created.toPath())) throw FileNotFoundException()
            val ok = owners.locked(created) {
                created.createNewFile().also { if (it) owners.bump(created) }
            }
            if (ok) break
            if (attempt == 4) throw FileNotFoundException()
        }
        val id = documentId(relativeOf(parentDocumentId), name)
        notify(id)
        return id
    }

    override fun deleteDocument(documentId: String) {
        ready()
        if (documentId == ROOT_ID || readOnly(documentId)) throw FileNotFoundException()
        val target = fileFor(documentId)
        NoteFiles.delete(owners, target) { deleteConfined(target) }
        notify(documentId)
    }

    override fun renameDocument(documentId: String, displayName: String): String {
        ready()
        if (documentId == ROOT_ID || readOnly(documentId)) throw FileNotFoundException()
        val file = fileFor(documentId)
        val parent = file.parentFile ?: throw FileNotFoundException()
        val top = '/' !in relativeOf(documentId)
        var wanted = sanitizeName(top, displayName)
        if (top && file.isFile && AndroidBackupFiles.allowed(file.name)) wanted = noteName(wanted, file.name.substringAfterLast('.'), keepTyped = true)
        if (wanted == file.name) return documentId
        val name = freshName(parent, wanted, file.isDirectory, file.name)
        val target = File(parent, name)
        if (Files.isSymbolicLink(target.toPath())) throw FileNotFoundException()
        try { NoteFiles.rename(owners, file, target) } catch (_: java.io.IOException) { throw FileNotFoundException() }
        val parentRelative = relativeOf(documentId).substringBeforeLast('/', "")
        val id = documentId(parentRelative, name)
        notify(id)
        return id
    }

    override fun isChildDocument(parentDocumentId: String, documentId: String): Boolean {
        ready()
        if (parentDocumentId == documentId) return false
        val parent = runCatching { fileFor(parentDocumentId).canonicalFile }.getOrNull() ?: return false
        val child = runCatching { fileFor(documentId).canonicalFile }.getOrNull() ?: return false
        val parentPath = parent.path.trimEnd('/')
        return child.path.startsWith("$parentPath/")
    }

    private fun writeDocument(cursor: MatrixCursor, cols: Array<out String>, documentId: String, file: File) {
        val row = cursor.newRow()
        val directory = file.isDirectory
        var flags = DocumentsContract.Document.FLAG_SUPPORTS_DELETE or
            DocumentsContract.Document.FLAG_SUPPORTS_RENAME
        if (!directory) flags = flags or DocumentsContract.Document.FLAG_SUPPORTS_WRITE
        if (documentId == ROOT_ID) flags = DocumentsContract.Document.FLAG_DIR_SUPPORTS_CREATE
        else if (readOnly(documentId)) flags = 0
        for (column in cols) {
            when (column) {
                DocumentsContract.Document.COLUMN_DOCUMENT_ID -> row.add(documentId)
                DocumentsContract.Document.COLUMN_DISPLAY_NAME -> row.add(if (documentId == ROOT_ID) ROOT_TITLE else file.name)
                DocumentsContract.Document.COLUMN_MIME_TYPE -> row.add(
                    if (directory) DocumentsContract.Document.MIME_TYPE_DIR else mimeOf(file.name),
                )
                DocumentsContract.Document.COLUMN_FLAGS -> row.add(flags)
                DocumentsContract.Document.COLUMN_SIZE -> row.add(if (directory) 0L else file.length())
                DocumentsContract.Document.COLUMN_LAST_MODIFIED -> row.add(file.lastModified())
                else -> row.add(null)
            }
        }
    }

    private fun root(): File {
        val ctx = context ?: throw FileNotFoundException()
        val dir = notesDirectory(ctx)
        if (!dir.isDirectory && !dir.mkdirs()) throw FileNotFoundException()
        if (Files.isSymbolicLink(dir.toPath())) throw FileNotFoundException()
        return dir
    }

    private fun fileFor(documentId: String): File {
        val base = root().canonicalFile
        if (Files.isSymbolicLink(base.toPath())) throw FileNotFoundException()
        val relative = relativeOf(documentId)
        var current = base
        if (relative.isNotEmpty()) {
            for ((i, part) in relative.split('/').withIndex()) {
                if (part.isEmpty() || part == "." || part == ".." || part.contains('\\') || part.contains('\u0000')) {
                    throw FileNotFoundException()
                }
                if (hidden(i == 0, part)) throw FileNotFoundException()
                current = File(current, part)
                if (Files.isSymbolicLink(current.toPath())) throw FileNotFoundException()
            }
        }
        val path = current.canonicalFile.path
        val basePath = base.path.trimEnd('/')
        if (path != basePath && !path.startsWith("$basePath/")) throw FileNotFoundException()
        return current
    }

    private fun relativeOf(documentId: String): String {
        if (documentId == ROOT_ID) return ""
        if (!documentId.startsWith("$ROOT_ID/")) throw FileNotFoundException()
        return documentId.removePrefix("$ROOT_ID/")
    }

    private fun documentId(parentRelative: String, name: String): String {
        val relative = if (parentRelative.isEmpty()) name else "$parentRelative/$name"
        return "$ROOT_ID/$relative"
    }

    private fun hidden(top: Boolean, name: String): Boolean = name.startsWith('.') || top && name in TOP_PRIVATE

    private fun readOnly(documentId: String): Boolean = relativeOf(documentId).substringBefore('/') in TOP_READ_ONLY

    private fun sanitizeName(top: Boolean, displayName: String): String {
        val cleaned = java.text.Normalizer.normalize(displayName.trim(), java.text.Normalizer.Form.NFC).replace('\\', '_').replace('/', '_')
            .replace("\u0000", "").take(240)
        if (cleaned.isEmpty() || cleaned == "." || cleaned == ".." || hidden(top, cleaned) || top && cleaned in TOP_READ_ONLY) {
            throw FileNotFoundException()
        }
        return cleaned
    }

    private fun noteName(name: String, extension: String, keepTyped: Boolean): String {
        if (AndroidBackupFiles.allowed(name)) return name
        val typed = name.substringAfterLast('.', "").let { it.isNotEmpty() && it.all(Char::isLetterOrDigit) }
        return if (keepTyped && typed) name else "${name.take(240 - extension.length - 1)}.$extension"
    }

    private fun freshName(parent: File, name: String, directory: Boolean = false, self: String? = null): String {
        fun key(value: String) = java.text.Normalizer.normalize(value, java.text.Normalizer.Form.NFC).lowercase(java.util.Locale.ROOT)
        val taken = parent.list().orEmpty().filter { it != self }.map(::key).toSet()
        fun free(candidate: String) = key(candidate) !in taken && (candidate == self || !File(parent, candidate).exists())
        if (free(name)) return name
        val dot = name.lastIndexOf('.').takeIf { it > 0 && !directory } ?: name.length
        val stem = name.substring(0, dot)
        val suffix = name.substring(dot)
        for (n in 2..99) {
            val candidate = "${stem.take((240 - suffix.length - 5).coerceAtLeast(1))} ($n)$suffix"
            if (free(candidate)) return candidate
        }
        throw FileNotFoundException()
    }

    private fun mimeOf(name: String): String {
        val ext = name.substringAfterLast('.', "").lowercase()
        if (ext == "md" || ext == "markdown") return "text/markdown"
        if (ext == "txt") return "text/plain"
        return MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
    }

    private fun deleteConfined(file: File) {
        val base = root().canonicalFile.path.trimEnd('/')
        fun confined(current: File) {
            if (Files.isSymbolicLink(current.toPath())) throw FileNotFoundException()
            val path = current.canonicalFile.path
            if (path != base && !path.startsWith("$base/")) throw FileNotFoundException()
            if (current.isDirectory) current.listFiles()?.forEach(::confined)
        }
        fun remove(current: File) {
            if (current.isDirectory && !Files.isSymbolicLink(current.toPath())) {
                current.listFiles()?.forEach(::remove)
            }
            if (!current.delete() && current.exists()) throw FileNotFoundException()
        }
        confined(file)
        remove(file)
    }

    private fun notify(documentId: String) {
        val ctx = context ?: return
        val uri = DocumentsContract.buildDocumentUri(ctx.packageName + ".documents", documentId)
        ctx.contentResolver.notifyChange(uri, null)
    }

    private companion object {
        const val ROOT_ID = "notes"
        const val ROOT_TITLE = "Rapier notes"
        val TOP_PRIVATE = setOf("notes.json", "rapier-backup.json", "history", "thumbs", "imports")
        val TOP_READ_ONLY = setOf("attachments", "audio")
        val ROOT_COLUMNS = arrayOf(
            DocumentsContract.Root.COLUMN_ROOT_ID,
            DocumentsContract.Root.COLUMN_DOCUMENT_ID,
            DocumentsContract.Root.COLUMN_TITLE,
            DocumentsContract.Root.COLUMN_FLAGS,
            DocumentsContract.Root.COLUMN_ICON,
            DocumentsContract.Root.COLUMN_MIME_TYPES,
            DocumentsContract.Root.COLUMN_AVAILABLE_BYTES,
        )
        val DOCUMENT_COLUMNS = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_FLAGS,
            DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,
        )
    }
}
