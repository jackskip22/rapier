package app.rapier

import android.app.Application
import com.google.android.play.core.assetpacks.model.AssetPackErrorCode
import com.google.android.play.core.assetpacks.model.AssetPackStatus
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class PartPackPhaseTest {
    private fun event(status: Int, downloaded: Long = 0, total: Long = 0) = PartPacks.event("notes", status, downloaded, total)

    @Test fun everyWaitingStateIsToldAsWhatThePersonSees() {
        for (status in listOf(AssetPackStatus.UNKNOWN, AssetPackStatus.NOT_INSTALLED, AssetPackStatus.PENDING))
            assertEquals("status $status", "waiting", event(status)!!.getString("phase"))
        val downloading = event(AssetPackStatus.DOWNLOADING, 1_200_000, 3_400_000)!!
        assertEquals("downloading", downloading.getString("phase"))
        assertEquals(1_200_000L, downloading.getLong("downloaded"))
        assertEquals(3_400_000L, downloading.getLong("total"))
        assertEquals(1_200_000.0 / 3_400_000, downloading.getDouble("progress"), 1e-9)
        assertEquals("installing", event(AssetPackStatus.TRANSFERRING)!!.getString("phase"))
        for (status in listOf(AssetPackStatus.WAITING_FOR_WIFI, AssetPackStatus.REQUIRES_USER_CONFIRMATION))
            assertEquals("status $status", "confirming", event(status)!!.getString("phase"))
        assertEquals("notes", event(AssetPackStatus.PENDING)!!.getString("id"))
    }

    @Test fun anEndIsNoPhase() {
        for (status in listOf(AssetPackStatus.COMPLETED, AssetPackStatus.FAILED, AssetPackStatus.CANCELED))
            assertNull("status $status", event(status))
        assertNotEquals(AssetPackErrorCode.NO_ERROR, AssetPackErrorCode.NETWORK_ERROR)
    }
}
