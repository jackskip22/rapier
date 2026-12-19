package app.rapier

import android.app.Application
import android.content.ClipData
import android.content.ClipDescription
import android.net.Uri
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.webkit.WebView
import androidx.core.view.ContentInfoCompat
import androidx.core.view.ViewCompat
import androidx.core.view.inputmethod.InputConnectionCompat
import androidx.core.view.inputmethod.InputContentInfoCompat
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29, 34], application = Application::class)
class ContentReceiveTest {
    @Test fun imeCommitUsesReceiveContentAndUnconsumedItemsStayWithAndroid() {
        val view = WebView(RuntimeEnvironment.getApplication())
        var received: Uri? = null; var composingFinished = false; var release: (() -> Unit)? = null
        val listener = RapierContent { item, mime, plain, close ->
            assertEquals("image/gif", mime); assertFalse(plain)
            received = item.uri; release = close; true
        }
        ViewCompat.setOnReceiveContentListener(view, RapierContent.TYPES, listener)
        val info = EditorInfo()
        val base = object : BaseInputConnection(view, false) {
            override fun finishComposingText(): Boolean { composingFinished = true; return true }
        }
        val connection = RapierContent.connection(view, base, info)
        val uri = Uri.parse("content://keyboard/exact.gif")
        val content = InputContentInfoCompat(uri, ClipDescription("GIF", arrayOf("image/gif")), null)
        assertTrue(InputConnectionCompat.commitContent(connection, info, content, InputConnectionCompat.INPUT_CONTENT_GRANT_READ_URI_PERMISSION, null))
        assertTrue(composingFinished); assertEquals(uri, received); assertNotNull(release)
        release!!(); release!!()
        val clip = ClipData("pictures", arrayOf("image/gif"), ClipData.Item(uri))
        val second = Uri.parse("content://keyboard/another.gif"); clip.addItem(ClipData.Item(second))
        val remaining = listener.onReceiveContent(view, ContentInfoCompat.Builder(clip, ContentInfoCompat.SOURCE_CLIPBOARD).build())
        assertEquals(1, remaining!!.clip.itemCount); assertEquals(second, remaining.clip.getItemAt(0).uri)
        view.destroy()
    }

    @Test fun keyboardCutReachesWebViewUntouched() {
        val view = WebView(RuntimeEnvironment.getApplication())
        val actions = mutableListOf<Int>(); val keys = mutableListOf<Int>(); var composingFinished = false
        val base = object : BaseInputConnection(view, false) {
            override fun performContextMenuAction(id: Int): Boolean { actions += id; return true }
            override fun sendKeyEvent(event: android.view.KeyEvent): Boolean { keys += event.keyCode; return true }
            override fun finishComposingText(): Boolean { composingFinished = true; return true }
        }
        val connection = RapierContent.connection(view, base, EditorInfo())
        assertTrue(connection.performContextMenuAction(android.R.id.cut))
        assertTrue(connection.performContextMenuAction(android.R.id.copy))
        assertTrue(connection.sendKeyEvent(android.view.KeyEvent(0, 0, android.view.KeyEvent.ACTION_DOWN,
            android.view.KeyEvent.KEYCODE_X, 0, android.view.KeyEvent.META_CTRL_ON)))
        assertEquals(listOf(android.R.id.cut, android.R.id.copy), actions)
        assertEquals(listOf(android.view.KeyEvent.KEYCODE_X), keys)
        assertFalse(composingFinished)
        view.destroy()
    }
}
