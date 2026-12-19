package app.rapier

import android.app.Application
import android.content.ActivityNotFoundException
import android.content.Intent
import android.util.AndroidRuntimeException
import android.webkit.WebView
import android.widget.Button
import android.widget.FrameLayout
import android.widget.TextView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import org.robolectric.shadows.ShadowApplication
import org.robolectric.shadows.ShadowLooper
import org.robolectric.util.ReflectionHelpers
import org.robolectric.util.ReflectionHelpers.ClassParameter

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33], application = Application::class)
@LooperMode(LooperMode.Mode.PAUSED)
class WebViewUpdateScreenTest {

    private fun runInitialWebViewCheck(activity: MainActivity) {
        ShadowLooper.idleMainLooper()
        val root = ReflectionHelpers.getField<FrameLayout>(activity, "rootView")
        if (root.findViewWithTag<Button>(WEBVIEW_UPDATE_BUTTON_TAG) == null) {
            ReflectionHelpers.callInstanceMethod<Unit>(
                activity,
                "initializeWebView",
                ClassParameter.from(Boolean::class.javaPrimitiveType, false),
            )
            ShadowLooper.idleMainLooper()
        }
    }

    @Test
    fun outdatedWebViewShowsUpdateButtonOpeningPlayMarketAndFallsBackToHttps() {
        val controller = Robolectric.buildActivity(MainActivity::class.java)
        val activity = controller.get()
        activity.webViewFeaturesReady = { false }
        controller.create().start().resume().visible()
        try {
            runInitialWebViewCheck(activity)
            assertFalse("Activity stays open on the update screen", activity.isFinishing)

            val root = ReflectionHelpers.getField<FrameLayout>(activity, "rootView")
            val message = checkNotNull(root.findViewWithTag<TextView>(WEBVIEW_UPDATE_MESSAGE_TAG)) {
                "Update message must be visible"
            }
            val button = checkNotNull(root.findViewWithTag<Button>(WEBVIEW_UPDATE_BUTTON_TAG)) {
                "Update button must be visible"
            }
            assertEquals(
                "Update Android System WebView in Google Play to use ${BuildConfig.APP_DISPLAY_NAME}.",
                message.text.toString(),
            )
            assertEquals("Update", button.text.toString())
            assertTrue("Update button must be large enough to tap", button.minHeight >= 48)

            button.performClick()
            val marketIntent = checkNotNull(shadowOf(activity).nextStartedActivity) {
                "Tapping Update must start Google Play"
            }
            assertEquals(Intent.ACTION_VIEW, marketIntent.action)
            assertEquals(WEBVIEW_MARKET_URL, marketIntent.dataString)

            activity.launchExternalIntent = { intent ->
                if (intent.data?.scheme == "market") throw ActivityNotFoundException("No Play Store app")
                activity.startActivity(intent)
            }
            button.performClick()
            val webIntent = checkNotNull(shadowOf(activity).nextStartedActivity) {
                "Fallback must open https Play page"
            }
            assertEquals(Intent.ACTION_VIEW, webIntent.action)
            assertEquals(WEBVIEW_PLAY_WEB_URL, webIntent.dataString)
            assertTrue(
                "Web fallback must carry CATEGORY_BROWSABLE",
                webIntent.hasCategory(Intent.CATEGORY_BROWSABLE),
            )
        } finally {
            controller.pause().stop().destroy()
        }
    }

    @Test
    fun returningInOnResumeStartsRapierInPlaceOnceWebViewIsReady() {
        val controller = Robolectric.buildActivity(MainActivity::class.java)
        val activity = controller.get()
        var installAttempts = 0
        var transportReady = false
        activity.webViewFeaturesReady = { transportReady }
        activity.hostTransportInstaller = { installAttempts++; transportReady }
        controller.create().start().resume().visible()
        try {
            runInitialWebViewCheck(activity)
            assertEquals(1, installAttempts)

            val root = ReflectionHelpers.getField<FrameLayout>(activity, "rootView")
            assertNotNull(root.findViewWithTag<Button>(WEBVIEW_UPDATE_BUTTON_TAG))

            controller.pause().resume()
            ShadowLooper.idleMainLooper()
            assertEquals(1, installAttempts)
            assertNotNull(root.findViewWithTag<Button>(WEBVIEW_UPDATE_BUTTON_TAG))

            transportReady = true
            controller.pause().resume()
            ShadowLooper.idleMainLooper()
            assertEquals(2, installAttempts)
            assertFalse("Activity starts in place without restarting or finishing", activity.isFinishing)
            assertNull(root.findViewWithTag<Button>(WEBVIEW_UPDATE_BUTTON_TAG))
            assertNull(root.findViewWithTag<TextView>(WEBVIEW_UPDATE_MESSAGE_TAG))

            val liveView = ReflectionHelpers.getField<WebView>(activity, "webView")
            assertSame("Fresh WebView is attached to rootView", root, liveView.parent)
            assertEquals("https://appassets.androidplatform.net/assets/rapier.html", shadowOf(liveView).lastLoadedUrl)

            controller.pause().resume()
            ShadowLooper.idleMainLooper()
            assertEquals(2, installAttempts)
            assertSame(liveView, ReflectionHelpers.getField<WebView>(activity, "webView"))
        } finally {
            controller.pause().stop().destroy()
        }
    }

    @Test
    fun backOnUpdateScreenLeavesCleanlyWithoutWaitingOnRenderer() {
        ShadowApplication.setEnableOnBackInvokedCallback(true)
        val controller = Robolectric.buildActivity(MainActivity::class.java)
        val activity = controller.get()
        activity.webViewFeaturesReady = { false }
        controller.create().start().resume().visible()
        try {
            runInitialWebViewCheck(activity)
            assertEquals(false, ReflectionHelpers.getField<Boolean>(activity, "pageBackRegistered"))
            @Suppress("DEPRECATION")
            activity.onBackPressed()
            ShadowLooper.idleMainLooper()
            assertTrue("Back on the update screen finishes cleanly", activity.isFinishing)
        } finally {
            controller.pause().stop().destroy()
        }
    }

    @Test
    fun missingWebViewProviderExceptionOnResumeKeepsUpdateScreenAndRecovers() {
        val controller = Robolectric.buildActivity(MainActivity::class.java)
        val activity = controller.get()
        var installAttempts = 0
        var transportReady = false
        activity.webViewFeaturesReady = {
            if (!transportReady) throw AndroidRuntimeException("Failed to load WebView provider: No WebView installed")
            true
        }
        activity.hostTransportInstaller = { installAttempts++; transportReady }
        controller.create().start().resume().visible()
        try {
            runInitialWebViewCheck(activity)
            assertEquals(1, installAttempts)
            val root = ReflectionHelpers.getField<FrameLayout>(activity, "rootView")
            assertNotNull(root.findViewWithTag<Button>(WEBVIEW_UPDATE_BUTTON_TAG))

            controller.pause().resume()
            ShadowLooper.idleMainLooper()
            assertFalse("Activity stays open on the update screen", activity.isFinishing)
            assertEquals(1, installAttempts)
            assertNotNull(root.findViewWithTag<Button>(WEBVIEW_UPDATE_BUTTON_TAG))

            transportReady = true
            controller.pause().resume()
            ShadowLooper.idleMainLooper()
            assertEquals(2, installAttempts)
            assertNull(root.findViewWithTag<Button>(WEBVIEW_UPDATE_BUTTON_TAG))
        } finally {
            controller.pause().stop().destroy()
        }
    }

    @Test
    fun whenWebViewReadyStartsWebViewOnceWithoutRapierApplication() {
        val previousAutoStart = RapierApplication.autoStartOnWait
        val previousStarter = RapierApplication.webViewStarter
        RapierApplication.resetWebViewStartUpForTest()
        var starts = 0
        var startedContext: android.content.Context? = null
        var pendingFinish: ((Throwable?) -> Unit)? = null
        RapierApplication.autoStartOnWait = true
        RapierApplication.webViewStarter = { context, finish ->
            starts++
            startedContext = context
            pendingFinish = finish
        }
        val controller = Robolectric.buildActivity(MainActivity::class.java)
        val activity = controller.get()
        var transportInstalls = 0
        activity.hostTransportInstaller = { transportInstalls++; true }
        try {
            controller.create().start().resume().visible()
            assertEquals("MainActivity.onCreate must start WebView even when RapierApplication.onCreate never ran", 1, starts)
            assertSame(activity.applicationContext, startedContext)

            var secondCalled = false
            var secondError: Throwable? = IllegalStateException("unset")
            RapierApplication.whenWebViewReady(activity) { error ->
                secondCalled = true
                secondError = error
            }
            assertEquals("A second waiter must not start WebView a second time", 1, starts)

            checkNotNull(pendingFinish).invoke(null)
            ShadowLooper.idleMainLooper()
            assertTrue("Queued waiters must be notified when startup completes", secondCalled)
            assertNull(secondError)
            assertEquals("MainActivity must initialize WebView once startup finishes", 1, transportInstalls)
            assertFalse(activity.isFinishing)
        } finally {
            controller.pause().stop().destroy()
            RapierApplication.autoStartOnWait = previousAutoStart
            RapierApplication.webViewStarter = previousStarter
            RapierApplication.resetWebViewStartUpForTest()
        }
    }

    @Test
    fun webViewProviderPackageAcceptsValidPackageAndFallsBackOtherwise() {
        assertEquals("com.android.chrome", webViewProviderPackage("com.android.chrome"))
        assertEquals("com.google.android.webview", webViewProviderPackage(null))
        assertEquals("com.google.android.webview", webViewProviderPackage("a&b=c"))
        assertEquals("com.google.android.webview", webViewProviderPackage("com..chrome"))
    }

    @Test
    fun chromeWebViewProviderOpensChromePlayPageAndNamesChrome() {
        val controller = Robolectric.buildActivity(MainActivity::class.java)
        val activity = controller.get()
        activity.webViewFeaturesReady = { false }
        activity.currentWebViewPackage = {
            android.content.pm.PackageInfo().apply {
                packageName = "com.android.chrome"
                applicationInfo = android.content.pm.ApplicationInfo().apply {
                    packageName = "com.android.chrome"
                    nonLocalizedLabel = "Chrome"
                }
            }
        }
        controller.create().start().resume().visible()
        try {
            runInitialWebViewCheck(activity)
            val root = ReflectionHelpers.getField<FrameLayout>(activity, "rootView")
            val message = checkNotNull(root.findViewWithTag<TextView>(WEBVIEW_UPDATE_MESSAGE_TAG))
            val button = checkNotNull(root.findViewWithTag<Button>(WEBVIEW_UPDATE_BUTTON_TAG))
            assertEquals(
                "Update Chrome in Google Play to use ${BuildConfig.APP_DISPLAY_NAME}.",
                message.text.toString(),
            )

            button.performClick()
            val marketIntent = checkNotNull(shadowOf(activity).nextStartedActivity)
            assertEquals(Intent.ACTION_VIEW, marketIntent.action)
            assertEquals("market://details?id=com.android.chrome", marketIntent.dataString)

            activity.launchExternalIntent = { intent ->
                if (intent.data?.scheme == "market") throw ActivityNotFoundException("No Play Store app")
                activity.startActivity(intent)
            }
            button.performClick()
            val webIntent = checkNotNull(shadowOf(activity).nextStartedActivity)
            assertEquals(Intent.ACTION_VIEW, webIntent.action)
            assertEquals("https://play.google.com/store/apps/details?id=com.android.chrome", webIntent.dataString)
            assertTrue(webIntent.hasCategory(Intent.CATEGORY_BROWSABLE))
        } finally {
            controller.pause().stop().destroy()
        }
    }
}
