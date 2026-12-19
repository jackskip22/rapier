package app.rapier

import android.app.Application
import android.content.Intent
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = Application::class)
class RapierSyncProIntentTest {
    @Test fun syncIntentKeepsItsFeatureUntilThePageCanOpenPro() {
        val activity = Robolectric.buildActivity(MainActivity::class.java).get()
        val receive = MainActivity::class.java.getDeclaredMethod("handleLaunchIntent", Intent::class.java).apply { isAccessible = true }
        val pending = MainActivity::class.java.getDeclaredField("pendingProFeature").apply { isAccessible = true }
        for ((requested, expected) in listOf("sync" to "sync", ProGate.WIDGET to ProGate.WIDGET, "unrecognized" to ProGate.WIDGET)) {
            receive.invoke(activity, Intent(ProGate.ACTION_OPEN_PRO).putExtra(ProGate.EXTRA_FEATURE, requested))
            assertEquals(expected, pending.get(activity))
        }
    }
}
