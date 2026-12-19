package app.rapier

import android.content.Context
import android.provider.DocumentsContract
import java.io.File

internal fun notesDirectory(context: Context): File = File(context.filesDir, "notes")

private val notesStartupOwner = NotesStartupOwner()

internal fun notesStartup(context: Context): NotesStartup {
    val app = context.applicationContext ?: context
    val root = notesDirectory(app)
    return notesStartupOwner.ensure(root, File(app.noBackupFilesDir, "provider-stage")) { copies ->
        copies.forEach { copy ->
            val id = "notes/" + copy.relativeTo(root.absoluteFile).invariantSeparatorsPath
            val uri = DocumentsContract.buildDocumentUri(app.packageName + ".documents", id)
            runCatching { app.contentResolver.notifyChange(uri, null) }
        }
    }
}
