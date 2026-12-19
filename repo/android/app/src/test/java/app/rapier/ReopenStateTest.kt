package app.rapier

import android.app.Application
import android.os.Bundle
import android.webkit.WebView
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper
import org.robolectric.util.ReflectionHelpers
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class ReopenStateTest {
    private lateinit var controller: ActivityController<MainActivity>

    @After fun close() { controller.pause().stop().destroy() }

    private fun autoResume(saved: Bundle?): Boolean {
        controller = Robolectric.buildActivity(MainActivity::class.java).create(saved).start().resume()
        val activity = controller.get()
        val documents = ReflectionHelpers.getField<RapierDocuments>(activity, "documents")
        val view = WebView(activity)
        ReflectionHelpers.setField(activity, "webView", view)
        val bridge = RapierBridge(activity, view, documents,
            ReflectionHelpers.getField(activity, "billing"))
        ReflectionHelpers.setField(activity, "bridge", bridge)
        val replies = mutableListOf<JSONObject>()
        bridge.handleHostRequest("""{"id":"s1","operation":"platform.state","arguments":{}}""", { replies += JSONObject(it) }, {})
        ReflectionHelpers.getField<ExecutorService>(documents, "ioExecutor").submit {}.get(10, TimeUnit.SECONDS)
        ShadowLooper.idleMainLooper()
        return replies.single().getJSONObject("result").getBoolean("recoveryAutoResume")
    }

    @Test fun aFreshStartAsksBeforeResuming() = assertEquals(false, autoResume(null))

    @Test fun aRestoreAfterTheSystemClosedRapierResumes() = assertEquals(true, autoResume(Bundle()))
}
