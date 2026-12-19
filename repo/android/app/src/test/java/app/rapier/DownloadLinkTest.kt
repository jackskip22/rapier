package app.rapier

import android.app.Application
import android.content.Intent
import android.webkit.WebView
import androidx.webkit.JavaScriptExecutionException
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewOutcomeReceiver
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import org.robolectric.shadows.ShadowLooper
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
@LooperMode(LooperMode.Mode.PAUSED)
class DownloadLinkTest {
    @Test fun aDownloadOpensOnlyBrowsableApps() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume().visible()
        val activity = controller.get()
        try {
            val events = mutableListOf<JSONObject>()
            ReflectionHelpers.setField(activity, "hostReplyProxy", object : JavaScriptReplyProxy() {
                override fun postMessage(message: String) { events.add(JSONObject(message)) }
                override fun postMessage(arrayBuffer: ByteArray) { error("Unexpected binary host event") }
                override fun executeJavaScript(
                    script: String,
                    receiver: WebViewOutcomeReceiver<String, JavaScriptExecutionException>?,
                ) { error("Unexpected frame script") }
            })
            val view = WebView(activity)
            ReflectionHelpers.callInstanceMethod<Unit>(activity, "configureWebView", ReflectionHelpers.ClassParameter.from(WebView::class.java, view))
            val listener = shadowOf(view).downloadListener
            assertNotNull("the page's WebView carries the download listener", listener)

            listener!!.onDownloadStart("file:///etc/hosts", "", "", "application/octet-stream", 1L)
            ShadowLooper.idleMainLooper()
            assertTrue("non-HTTP(S) downloads are ignored", events.isEmpty())
            assertNull("non-HTTP(S) downloads start no activity", shadowOf(activity).nextStartedActivity)

            val url = "https://example.com/file.zip"
            listener.onDownloadStart(url, "", "", "application/zip", 1L)
            ShadowLooper.idleMainLooper()
            assertNull("a download must go through the page's grown-ups gate before startActivity", shadowOf(activity).nextStartedActivity)
            val request = events.singleOrNull { it.optString("type") == "event" && it.optString("event") == "external.requested" }
            assertNotNull("a download emits external.requested to the page", request)
            val requestedUrl = request!!.getJSONObject("detail").getString("url")
            assertEquals(url, requestedUrl)

            assertTrue("openExternalUri opens the admitted download URL", activity.openExternalUri(requestedUrl))
            val started: Intent? = shadowOf(activity).nextStartedActivity
            assertNotNull("admitted download launches an activity", started)
            assertEquals(Intent.ACTION_VIEW, started!!.action)
            assertEquals(url, started.data?.toString())
            assertTrue("a download asks for a browsable app", started.categories?.contains(Intent.CATEGORY_BROWSABLE) == true)
        } finally {
            controller.pause().stop().destroy()
        }
    }
}
