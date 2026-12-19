package app.rapier.sync

import android.app.Application
import android.content.ServiceConnection
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = Application::class)
class BackgroundEntitlementReconnectTest {
    @Test fun reconnectsCleanlyAfterPeerProcessDisconnectDuringOutboxDrain() {
        val fixture = SetupProFixture().apply { granted = true }
        BackgroundEntitlement(fixture.app).use { grant ->
            assertTrue(grant.entitled())
            val firstConnection = checkNotNull(
                ReflectionHelpers.getField<ServiceConnection?>(grant, "activeConnection"),
            )
            firstConnection.onServiceDisconnected(fixture.component)
            assertTrue("Dead connection must unbind immediately", shadowOf(fixture.app).unboundServiceConnections.contains(firstConnection))
            assertTrue("Subsequent file in same worker run must rebind and observe Pro entitlement", grant.entitled())
            fixture.granted = false
            assertFalse(grant.entitled())
        }
    }
}
