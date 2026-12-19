package app.rapier

import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.os.Parcelable
import android.provider.OpenableColumns
import java.io.ByteArrayInputStream

@Suppress("DEPRECATION")
internal fun sharedNoteInputs(
    intent: Intent,
    resolver: ContentResolver,
    queryName: (Uri) -> String? = { uri ->
        try {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst() && !cursor.isNull(0)) cursor.getString(0) else null
            }
        } catch (_: Exception) { null }
    },
    resolveType: (Uri) -> String? = { uri ->
        try { resolver.getType(uri) } catch (_: Exception) { null }
    },
    openStream: (Uri) -> java.io.InputStream? = { uri -> resolver.openInputStream(uri) },
): List<NativeShareInbox.Input> {
    if (intent.action == Intent.ACTION_PROCESS_TEXT) {
        val text = intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT)?.toString()
        if (text.isNullOrEmpty()) return emptyList()
        val bytes = NativeShareInbox.exactUtf8(text)
        require(bytes.size <= NativeShareInbox.MAX_BYTES)
        return listOf(NativeShareInbox.Input("shared.txt", "text/plain") { ByteArrayInputStream(bytes) })
    }
    require(intent.action == Intent.ACTION_SEND || intent.action == Intent.ACTION_SEND_MULTIPLE)
    val streams = if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
        val declared = intent.getParcelableArrayListExtra<Parcelable>(Intent.EXTRA_STREAM)
        require(!intent.hasExtra(Intent.EXTRA_STREAM) || declared != null) { "The shared stream list is unreadable" }
        declared?.map { require(it is Uri); it }.orEmpty()
    } else {
        val declared = intent.getParcelableExtra<Parcelable>(Intent.EXTRA_STREAM)
        require(!intent.hasExtra(Intent.EXTRA_STREAM) || declared != null) { "The shared stream is unreadable" }
        listOfNotNull(declared?.also { require(it is Uri) } as? Uri)
    }
    val clip = intent.clipData
    val uris = (streams + (0 until (clip?.itemCount ?: 0)).mapNotNull { clip?.getItemAt(it)?.uri }).distinct()
    require(intent.action == Intent.ACTION_SEND_MULTIPLE || uris.size <= 1) { "A single share contains several files" }
    require(uris.all { it.scheme == "content" }) { "Only shared content grants can enter Notes" }
    if (uris.isEmpty()) {
        val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
            ?: if (clip?.itemCount == 1) clip.getItemAt(0).text?.toString() else null
        if (text.isNullOrEmpty()) return emptyList()
        val mime = intent.type.orEmpty().lowercase(java.util.Locale.ROOT)
        require(mime.startsWith("text/")) { "Shared text has no text type" }
        val bytes = NativeShareInbox.exactUtf8(text)
        require(bytes.size <= NativeShareInbox.MAX_BYTES)
        val plain = mime.substringBefore(';').trim().equals("text/plain", ignoreCase = true)
        return listOf(NativeShareInbox.Input(if (plain) "shared.txt" else "shared.md", mime) { ByteArrayInputStream(bytes) })
    }
    val caption = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty()
    return uris.mapIndexed { index, uri ->
        val name = queryName(uri) ?: uri.lastPathSegment ?: "shared"
        val candidates = listOfNotNull(resolveType(uri), intent.type)
            .map { it.lowercase(java.util.Locale.ROOT) }
        val mime = candidates.firstOrNull(NativeShareInbox::supported)
            ?: if (isJpegXl(name, null) && (candidates.isEmpty() || candidates.any {
                    val base = it.substringBefore(';').trim()
                    base == "application/octet-stream" || base == "*/*"
                })) "image/jxl"
            else throw IllegalArgumentException("This shared file type is not supported")
        NativeShareInbox.Input(name, mime, if (index == 0) caption else "") { openStream(uri) ?: error("The shared file cannot be read") }
    }
}

internal const val CONVERT_PICTURES_ALIAS = "app.rapier.ConvertPictures"

internal fun isJpegXl(name: String?, mime: String?): Boolean =
    mime?.lowercase(java.util.Locale.ROOT)?.substringBefore(';')?.trim() == "image/jxl" ||
        name?.endsWith(".jxl", ignoreCase = true) == true

internal fun sharesToConverter(intent: Intent, inputs: List<NativeShareInbox.Input>): Boolean {
    if (intent.action == Intent.ACTION_PROCESS_TEXT || inputs.isEmpty()) return false
    if (intent.component?.className == CONVERT_PICTURES_ALIAS) {
        require(inputs.all { it.mime.startsWith("image/") }) { "The JPEG XL converter takes pictures only" }
        return true
    }
    return inputs.all { isJpegXl(it.name, it.mime) }
}

internal fun viewedJpegXlInput(
    uri: Uri,
    type: String?,
    resolver: ContentResolver,
    queryName: (Uri) -> String? = { target ->
        try {
            resolver.query(target, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst() && !cursor.isNull(0)) cursor.getString(0) else null
            }
        } catch (_: Exception) { null }
    },
    resolveType: (Uri) -> String? = { target ->
        try { resolver.getType(target) } catch (_: Exception) { null }
    },
    openStream: (Uri) -> java.io.InputStream? = { target -> resolver.openInputStream(target) },
): NativeShareInbox.Input? {
    if (uri.scheme != "content") return null
    val name = queryName(uri) ?: uri.lastPathSegment
    val provided = resolveType(uri)
    if (!isJpegXl(name, type) && !isJpegXl(name, provided)) return null
    return NativeShareInbox.Input(name?.takeIf { it.isNotBlank() } ?: "picture.jxl", "image/jxl") {
        openStream(uri) ?: error("The file cannot be read")
    }
}
