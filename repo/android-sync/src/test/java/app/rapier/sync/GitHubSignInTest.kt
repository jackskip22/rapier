package app.rapier.sync

import android.app.Application
import android.content.Intent
import android.net.Uri
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = Application::class)
class GitHubSignInTest {
    private fun buttons(view: View): List<Button> = (if (view is Button) listOf(view) else emptyList()) +
        if (view is ViewGroup) (0 until view.childCount).flatMap { buttons(view.getChildAt(it)) } else emptyList()
    private fun form(screen: PlainSetupScreen) = PlainSetupScreen::class.java.getDeclaredField("form")
        .apply { isAccessible = true }.get(screen) as LinearLayout
    class Callback : OAuthCallbackActivity() {
        override val provider = "github"
        override val registered = GitHubRegistration.REDIRECT
    }
    private fun deliver(raw: String, action: String = Intent.ACTION_VIEW): Intent? {
        val controller = Robolectric.buildActivity(Callback::class.java, Intent(action, Uri.parse(raw))).create()
        return try {
            val activity = controller.get()
            assertTrue(activity.isFinishing)
            assertNull(activity.intent.data)
            shadowOf(activity).nextStartedActivity
        } finally { controller.destroy() }
    }
    @Test fun sealedSignInAndRefreshSurviveOwnerRecreation() {
        assertTrue(GitHubSignInCases.run().getInt("checks") > 0)
    }
    @Test fun onlyTheExactGitHubAppLinkReachesSetup() {
        val good = "https://rapier.website/sync/github?code=fixture&state=fixture"
        val forwarded = deliver(good) ?: error("Expected exact callback")
        assertEquals(ProviderSetupActivity::class.java.name, forwarded.component?.className)
        assertEquals("github", forwarded.getStringExtra("provider"))
        assertEquals(good, forwarded.dataString)
        listOf(good.replace("https:", "http:"), good.replace("rapier.website", "example.com"),
            good.replace("rapier.website", "rapier.website:443"), good.replace("rapier.website", "user@rapier.website"),
            good.replace("/sync/github?", "/sync/github/?"), good.replace("/sync/github?", "/sync/%67ithub?"), good + "#fragment").forEach {
            assertNull(deliver(it))
        }
        assertNull(deliver(good, Intent.ACTION_SEND))
        assertNull(deliver("https://rapier.website/sync/github?code=" + "x".repeat(OAuthCallbackActivity.MAX_CALLBACK)))
    }
    @Test fun actualGitHubDoorRespectsBuildAdmission() {
        val callback = "https://rapier.website/sync/github?code=fixture&state=fixture"
        val controller = Robolectric.buildActivity(GitHubCallbackActivity::class.java, Intent(Intent.ACTION_VIEW, Uri.parse(callback))).create()
        try {
            val activity = controller.get()
            assertTrue(activity.isFinishing)
            assertNull(activity.intent.data)
            val forwarded = shadowOf(activity).nextStartedActivity
            if (BuildConfig.OUTBOX_ENABLED && NativeOAuthStorage.githubRegistration != null) assertEquals(callback, forwarded?.dataString)
            else assertNull(forwarded)
        } finally { controller.destroy() }
    }
    @Test fun githubChoiceAndCallbackRequireTheExistingSetupGate() {
        val main = SetupProFixture()
        val controller = Robolectric.buildActivity(FixtureProviderSetupActivity::class.java).setup()
        val activity = controller.get(); val screen = setupScreen(activity)
        try {
            finishSetupWork(screen)
            val label = PlainPlaces.label("github")
            val offered = buttons(form(screen)).single { it.text.toString().substringBefore(" · ") == label }
            assertEquals(NativeOAuthStorage.githubRegistration != null, offered.isEnabled)
            if (offered.isEnabled) {
                offered.performClick(); finishSetupWork(screen)
                assertEquals("app.rapier.action.PRO", shadowOf(activity).nextStartedActivity?.action)
                assertTrue((0 until form(screen).childCount).none { form(screen).getChildAt(it) is EditText })
            }
            if (BuildConfig.OUTBOX_ENABLED) {
                screen.complete("github", "https://rapier.website/sync/github?code=fixture&state=fixture")
                finishSetupWork(screen)
                assertEquals("app.rapier.action.PRO", shadowOf(activity).nextStartedActivity?.action)
                controller.pause(); main.granted = true; controller.resume(); finishSetupWork(screen)
                if (NativeOAuthStorage.githubRegistration != null) {
                    buttons(form(screen)).single { it.text.toString() == label }.performClick(); finishSetupWork(screen)
                    assertNull(shadowOf(activity).nextStartedActivity)
                    assertTrue((0 until form(screen).childCount).any { form(screen).getChildAt(it) is EditText })
                    assertTrue(buttons(form(screen)).any { it.text.toString() == "Sign in to GitHub" })
                }
            }
        } finally { controller.pause().stop().destroy() }
    }
}
