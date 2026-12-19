package app.rapier

import android.app.Application
import android.os.Looper
import android.webkit.WebView
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.util.ReflectionHelpers
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class NativeSyncLifecycleTest {
    @Test fun closedTransfersCannotStartAnotherBinding() {
        val context = RuntimeEnvironment.getApplication()
        val transfers = RapierSyncClient.Transfers(context, RapierSyncEntitlement(context) { true })
        transfers.close()
        repeat(2) {
            val refused = assertThrows(RapierSyncSession.Refused::class.java) { transfers.session() }
            assertEquals("CANCELLED", refused.code)
        }
        transfers.close()
    }

    @Test fun pauseAnswersWhileTheDataWorkerIsBlocked() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).create()
        val activity = controller.get()
        val view = WebView(activity)
        val bridge = RapierBridge(activity, view, ReflectionHelpers.getField(activity, "documents"), ReflectionHelpers.getField(activity, "billing"))
        ReflectionHelpers.setField(activity, "webView", view)
        ReflectionHelpers.setField(activity, "bridge", bridge)
        val data = ReflectionHelpers.getField<ExecutorService>(bridge, "syncIo")
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val answer = AtomicReference<String?>(null)
        data.execute { entered.countDown(); release.await() }
        try {
            assertTrue("data worker did not enter", entered.await(5, TimeUnit.SECONDS))
            bridge.handleHostRequest(
                JSONObject().put("id", "pause-while-data-blocked").put("operation", "sync.pause").put("arguments", JSONObject()).toString(),
                { answer.set(it) },
                { throw AssertionError("pause answered on the byte-frame channel") },
            )
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (answer.get() == null && System.nanoTime() < deadline) {
                shadowOf(Looper.getMainLooper()).idle()
                Thread.sleep(1)
            }
            assertNotNull("pause waited behind the blocked data operation", answer.get())
            val reply = JSONObject(answer.get()!!)
            assertEquals("pause-while-data-blocked", reply.getString("id"))
            assertTrue("pause was refused: $reply", reply.getBoolean("ok"))
            assertEquals("the fixture released data before pause completed", 1L, release.count)
        } finally {
            release.countDown()
            bridge.destroy()
            assertTrue("data worker did not stop", data.awaitTermination(5, TimeUnit.SECONDS))
            controller.destroy()
            shadowOf(Looper.getMainLooper()).idle()
        }
    }
}
