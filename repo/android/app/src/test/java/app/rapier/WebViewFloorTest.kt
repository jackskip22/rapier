package app.rapier

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WebViewFloorTest {
    @Test fun aWebViewBelowChrome140IsBelowTheFloor() {
        assertFalse(webViewMeetsFloor("138.0.7204.63"))
        assertFalse(webViewMeetsFloor("139.0.0.0"))
    }

    @Test fun chrome140AndLaterMeetTheFloor() {
        assertTrue(webViewMeetsFloor("140.0.7339.0"))
        assertTrue(webViewMeetsFloor("155.0.8059.39"))
    }

    @Test fun anUnreadableVersionIsNotRefused() {
        assertTrue(webViewMeetsFloor(null))
        assertTrue(webViewMeetsFloor(""))
        assertTrue(webViewMeetsFloor("beta"))
    }
}
