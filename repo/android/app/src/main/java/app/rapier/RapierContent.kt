package app.rapier

import android.content.ClipData
import android.content.Context
import android.os.Bundle
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.webkit.WebView
import androidx.core.view.ContentInfoCompat
import androidx.core.view.OnReceiveContentListener
import androidx.core.view.ViewCompat
import androidx.core.view.inputmethod.EditorInfoCompat
import androidx.core.view.inputmethod.InputConnectionCompat

internal class RapierContent(private val receive: (ClipData.Item, String, Boolean, () -> Unit) -> Boolean) : OnReceiveContentListener {
    override fun onReceiveContent(view: View, payload: ContentInfoCompat): ContentInfoCompat? {
        var accepted = false
        val clip = payload.clip
        val mime = (0 until clip.description.mimeTypeCount).map(clip.description::getMimeType)
            .firstOrNull { it.startsWith("image/") || it == "text/html" || it == "text/plain" } ?: return payload
        val release = payload.extras?.getBinder(RELEASE) as? Grant
        val parts = payload.partition { item ->
            if (accepted || item.uri == null && item.text == null && item.htmlText == null) false
            else receive(item, mime, payload.flags and ContentInfoCompat.FLAG_CONVERT_TO_PLAIN_TEXT != 0) { release?.release() }
                .also { accepted = it }
        }
        return parts.second
    }
    private class Grant(private val close: () -> Unit) : android.os.Binder() {
        private val closed = java.util.concurrent.atomic.AtomicBoolean()
        fun release() { if (closed.compareAndSet(false, true)) close() }
    }
    companion object {
        val TYPES = arrayOf("image/*", "text/plain", "text/html")
        private const val RELEASE = "app.rapier.content.grant"
        fun connection(view: WebView, base: InputConnection, info: EditorInfo): InputConnection {
            EditorInfoCompat.setContentMimeTypes(info, TYPES)
            @Suppress("DEPRECATION")
            return InputConnectionCompat.createWrapper(base, info) { content, flags, _ ->
                val granted = flags and InputConnectionCompat.INPUT_CONTENT_GRANT_READ_URI_PERMISSION != 0
                try { if (granted) content.requestPermission() } catch (_: Exception) { return@createWrapper false }
                val grant = Grant { if (granted) runCatching { content.releasePermission() } }
                val extras = Bundle().apply { putBinder(RELEASE, grant) }
                val payload = ContentInfoCompat.Builder(ClipData(content.description, ClipData.Item(content.contentUri)), ContentInfoCompat.SOURCE_INPUT_METHOD)
                    .setLinkUri(content.linkUri).setExtras(extras).build()
                try {
                    base.finishComposingText()
                    val remaining = ViewCompat.performReceiveContent(view, payload)
                    if (remaining != null) grant.release()
                    remaining == null
                } catch (_: Exception) { grant.release(); false }
            }
        }
    }
}

internal class RapierWebView(context: Context) : WebView(context) {
    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? =
        super.onCreateInputConnection(outAttrs)?.let { RapierContent.connection(this, it, outAttrs) }

}
