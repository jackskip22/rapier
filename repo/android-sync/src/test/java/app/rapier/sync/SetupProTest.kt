package app.rapier.sync

import android.app.Application
import android.content.Intent
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import java.io.File
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = Application::class)
class SetupProTest {
    private fun form(screen: PlainSetupScreen) = PlainSetupScreen::class.java.getDeclaredField("form")
        .apply { isAccessible = true }.get(screen) as LinearLayout
    private fun buttons(view: View): List<Button> = (if (view is Button) listOf(view) else emptyList()) +
        if (view is ViewGroup) (0 until view.childCount).flatMap { buttons(view.getChildAt(it)) } else emptyList()
    private fun edits(view: View): List<EditText> = (if (view is EditText) listOf(view) else emptyList()) +
        if (view is ViewGroup) (0 until view.childCount).flatMap { edits(view.getChildAt(it)) } else emptyList()
    private fun assertPro(intent: Intent?, peer: String) {
        assertNotNull("Setup must open the existing Pro sheet before asking for provider access", intent)
        assertEquals("app.rapier.action.PRO", intent!!.action)
        assertEquals(peer, intent.component!!.packageName)
        assertEquals("app.rapier.MainActivity", intent.component!!.className)
        assertEquals("sync", intent.getStringExtra("feature"))
    }

    @Test fun everyAvailableProviderAsksForProBeforeSetup() {
        val main = SetupProFixture()
        val controller = Robolectric.buildActivity(FixtureProviderSetupActivity::class.java).setup()
        val activity = controller.get(); val screen = setupScreen(activity)
        try {
            finishSetupWork(screen)
            val choices = buttons(form(screen)).filter { it.isEnabled }.map { it.text.toString() }
            assertTrue(choices.contains(PlainPlaces.label("r2")))
            for (name in choices) {
                buttons(form(screen)).single { it.text.toString() == name }.performClick()
                finishSetupWork(screen)
                assertPro(shadowOf(activity).nextStartedActivity, main.peer)
                assertTrue("A locked provider never exposes credential fields", edits(form(screen)).isEmpty())
                assertEquals(choices, buttons(form(screen)).filter { it.isEnabled }.map { it.text.toString() })
            }
        } finally { controller.pause().stop().destroy() }
    }

    @Test fun unregisteredSignInsStayVisibleAndDisabledWithOrWithoutPro() {
        val main = SetupProFixture()
        val registered = mapOf("cloudflare" to (NativeCloudflare.registration != null),
            "github" to (NativeOAuthStorage.githubRegistration != null),
            "drive" to BuildConfig.DRIVE_ANDROID_AUTH_READY,
            "dropbox" to (NativeOAuthStorage.registration(OAuthServices.DROPBOX) != null),
            "onedrive" to (NativeOAuthStorage.registration(OAuthServices.ONEDRIVE) != null))
        val controller = Robolectric.buildActivity(FixtureProviderSetupActivity::class.java).setup()
        val activity = controller.get(); val screen = setupScreen(activity)
        try {
            for (owned in listOf(false, true)) {
                controller.pause(); main.granted = owned; controller.resume(); finishSetupWork(screen)
                for ((id, ready) in registered) {
                    val label = PlainPlaces.label(id)
                    val row = buttons(form(screen)).singleOrNull { it.text.toString().substringBefore(" · ") == label }
                        ?: throw AssertionError("$label must remain visible in the provider chooser")
                    assertEquals("$label registration", ready, row.isEnabled)
                    if (!ready) {
                        assertEquals("$label shows its reason", "$label · " + (if (id == "cloudflare") "Available soon" else "Coming soon"), row.text.toString())
                        assertTrue("$label is visibly disabled", row.alpha < 1f)
                        row.performClick(); finishSetupWork(screen)
                        assertNull(shadowOf(activity).nextStartedActivity)
                        assertTrue(edits(form(screen)).isEmpty())
                    }
                }
                for (id in listOf("webdav", "s3", "r2")) {
                    assertTrue(buttons(form(screen)).single { it.text.toString() == PlainPlaces.label(id) }.isEnabled)
                }
            }
        } finally { controller.pause().stop().destroy() }
    }

    @Test fun returnFromProAdmitsSetupAndLaterRefreshPreservesTypedFields() {
        org.junit.Assume.assumeTrue(BuildConfig.OUTBOX_ENABLED)
        val main = SetupProFixture()
        val controller = Robolectric.buildActivity(FixtureProviderSetupActivity::class.java).setup()
        val activity = controller.get(); val screen = setupScreen(activity)
        try {
            finishSetupWork(screen)
            buttons(form(screen)).single { it.text.toString() == PlainPlaces.label("webdav") }.performClick()
            finishSetupWork(screen)
            assertPro(shadowOf(activity).nextStartedActivity, main.peer)
            controller.pause()
            main.granted = true
            controller.resume()
            finishSetupWork(screen)
            buttons(form(screen)).single { it.text.toString() == PlainPlaces.label("webdav") }.performClick()
            finishSetupWork(screen)
            assertNull(shadowOf(activity).nextStartedActivity)
            val fields = edits(form(screen))
            val address = fields.single { it.hint.toString() == "WebDAV address (https://…)" }
            val password = fields.single { it.hint.toString() == "App password" }
            address.setText("https://fixture.invalid/notes/")
            password.setText("fixture-local-only")
            controller.pause().resume()
            finishSetupWork(screen)
            assertSame("An unchanged entitlement must preserve the active form", address,
                edits(form(screen)).single { it.hint.toString() == "WebDAV address (https://…)" })
            assertEquals("https://fixture.invalid/notes/", address.text.toString())
            assertEquals("fixture-local-only", password.text.toString())
            assertNull(shadowOf(activity).nextStartedActivity)
        } finally { controller.pause().stop().destroy() }
    }

    @Test fun grantedSetupRechecksProBeforeUsingTypedCredentials() {
        val main = SetupProFixture().apply { granted = true }
        val controller = Robolectric.buildActivity(FixtureProviderSetupActivity::class.java).setup()
        val activity = controller.get(); val screen = setupScreen(activity)
        try {
            finishSetupWork(screen)
            buttons(form(screen)).single { it.text.toString() == PlainPlaces.label("webdav") }.performClick()
            finishSetupWork(screen)
            val fields = edits(form(screen))
            assertTrue(fields.isNotEmpty())
            fields.single { it.hint.toString() == "WebDAV address (https://…)" }.setText("http://not-admitted.invalid/")
            fields.single { it.hint.toString() == "User name" }.setText("fixture")
            fields.single { it.hint.toString() == "App password" }.setText("fixture-local-only")
            main.granted = false
            buttons(form(screen)).single { it.text.toString() == "Check and choose" }.performClick()
            finishSetupWork(screen)
            if (BuildConfig.OUTBOX_ENABLED) {
                assertPro(shadowOf(activity).nextStartedActivity, main.peer)
                assertTrue(edits(form(screen)).isEmpty())
            } else assertNull(shadowOf(activity).nextStartedActivity)
            assertTrue(PlainDestinations(File(activity.noBackupFilesDir, "plain")).approved().isEmpty())
        } finally { controller.pause().stop().destroy() }
    }

    @Test fun providerReturnsCannotSkipProAndForgetRemainsAvailable() {
        val main = SetupProFixture()
        val places = PlainDestinations(File(main.app.noBackupFilesDir, "plain"))
        val id = places.approve("webdav", "https://fixture.invalid/", "Notes", true, true, "a".repeat(32))
        val controller = Robolectric.buildActivity(FixtureProviderSetupActivity::class.java).setup()
        val activity = controller.get(); val screen = setupScreen(activity)
        try {
            finishSetupWork(screen)
            if (BuildConfig.OUTBOX_ENABLED) for (service in listOf("cloudflare", "dropbox", "onedrive", "workspace")) {
                screen.complete(service, "https://example.test/sync/$service?code=fixture&state=fixture")
                finishSetupWork(screen)
                assertPro(shadowOf(activity).nextStartedActivity, main.peer)
                assertEquals(listOf(id), places.approved().map { it.id })
            }
            buttons(activity.window.decorView).single { it.text.toString().contains(" · Notes") }.performClick()
            org.robolectric.shadows.ShadowAlertDialog.getLatestAlertDialog().getButton(android.app.AlertDialog.BUTTON_POSITIVE).performClick()
            finishSetupWork(screen)
            assertTrue(places.approved().isEmpty())
            assertNull(shadowOf(activity).nextStartedActivity)
        } finally { controller.pause().stop().destroy() }
    }

    @Test fun entitlementAndProHandoffRejectChangedIdentityAndMalformedAnswers() {
        val main = SetupProFixture().apply { granted = true }
        BackgroundEntitlement(main.app).use { client ->
            assertTrue(client.entitled())
            main.malformed = true
            assertFalse(client.entitled())
            main.malformed = false; main.granted = false
            assertFalse(client.entitled())
            assertPro(client.proIntent(), main.peer)
            main.changeSigner()
            assertFalse(client.entitled())
            assertThrows(SecurityException::class.java) { client.proIntent() }
        }
    }
    @Test fun plainFilesSayNotPrivateOnceAndTheTapIsTheConsent() {
        val main = SetupProFixture().apply { granted = true }
        val controller = Robolectric.buildActivity(FixtureProviderSetupActivity::class.java).setup()
        val activity = controller.get(); val screen = setupScreen(activity)
        fun views(view: View): List<View> = listOf(view) + if (view is ViewGroup) (0 until view.childCount).flatMap { views(view.getChildAt(it)) } else emptyList()
        try {
            finishSetupWork(screen)
            val allBefore = views(activity.window.decorView)
            assertTrue("screen heading says sync", allBefore.any { it is TextView && it !is Button && it.text.toString() == "sync" })
            buttons(form(screen)).single { it.text.toString() == PlainPlaces.label("webdav") }.performClick()
            finishSetupWork(screen)
            val shown = views(activity.window.decorView)
            assertTrue("sync setup must draw no checkbox", shown.none { it is CheckBox })
            assertTrue("sync setup must draw no not-private or plain words", shown.none {
                it is TextView && (it.text.toString().contains("not private", ignoreCase = true) || it.text.toString().contains("plain", ignoreCase = true))
            })
            val fields = edits(form(screen))
            fields.single { it.hint.toString() == "WebDAV address (https://…)" }.setText("http://not-admitted.invalid/")
            fields.single { it.hint.toString() == "User name" }.setText("fixture")
            fields.single { it.hint.toString() == "App password" }.setText("fixture-local-only")
            buttons(form(screen)).single { it.text.toString() == "Check and choose" }.performClick()
            finishSetupWork(screen)
            val status = PlainSetupScreen::class.java.getDeclaredField("status").apply { isAccessible = true }.get(screen) as TextView
            assertFalse("the tap is the consent: " + status.text, status.text.toString().contains("Confirm"))
            assertTrue(PlainDestinations(File(activity.noBackupFilesDir, "plain")).approved().isEmpty())
        } finally { controller.pause().stop().destroy() }
    }

    @Test fun noUserVisibleStringInAndroidSyncSaysPlainOrNotPrivate() {
        val root = sequenceOf(
            File("src/main"),
            File("../android-sync/src/main"),
            File("../../android-sync/src/main"),
            File("repo/android-sync/src/main"),
        ).firstOrNull { it.isDirectory } ?: throw AssertionError("android-sync/src/main not found from ${File(".").absolutePath}")

        fun stripWorkerSource(source: String): String {
            val prefix = Regex("val WORKER_SOURCE:\\s*String\\s*=\\s*\"")
            val out = StringBuilder(source.length)
            var pos = 0
            while (pos < source.length) {
                val match = prefix.find(source, pos) ?: break
                out.append(source, pos, match.range.first)
                out.append("val WORKER_SOURCE: String = \"\"")
                var j = match.range.last + 1
                while (j < source.length && source[j] != '"') {
                    j += if (source[j] == '\\' && j + 1 < source.length) 2 else 1
                }
                pos = if (j < source.length) j + 1 else source.length
            }
            out.append(source, pos, source.length)
            return out.toString()
        }

        fun kotlinStrings(source: String): List<String> {
            val cleaned = stripWorkerSource(source)
            val out = mutableListOf<String>()
            val n = cleaned.length
            fun skipChar(start: Int): Int {
                var j = start + 1
                while (j < n && cleaned[j] != '\'') {
                    j += if (cleaned[j] == '\\' && j + 1 < n) 2 else 1
                }
                return if (j < n) j + 1 else n
            }
            var skipInterpolation: (Int) -> Int = { it }
            fun readRaw(start: Int): Int {
                var j = start + 3
                val buf = StringBuilder()
                while (j < n && !cleaned.startsWith("\"\"\"", j)) {
                    if (cleaned[j] == '$' && j + 1 < n && cleaned[j + 1] == '{') {
                        j = skipInterpolation(j + 2)
                        buf.append('_')
                    } else {
                        buf.append(cleaned[j])
                        j++
                    }
                }
                out += buf.toString()
                return if (j < n) j + 3 else n
            }
            fun readQuoted(start: Int): Int {
                var j = start + 1
                val buf = StringBuilder()
                while (j < n && cleaned[j] != '"') {
                    if (cleaned[j] == '\\' && j + 1 < n) {
                        buf.append(cleaned[j]).append(cleaned[j + 1])
                        j += 2
                    } else if (cleaned[j] == '$' && j + 1 < n && cleaned[j + 1] == '{') {
                        j = skipInterpolation(j + 2)
                        buf.append('_')
                    } else {
                        buf.append(cleaned[j])
                        j++
                    }
                }
                out += buf.toString()
                return if (j < n) j + 1 else n
            }
            skipInterpolation = { start ->
                var j = start
                var depth = 1
                while (j < n && depth > 0) {
                    when {
                        cleaned.startsWith("//", j) -> { val nl = cleaned.indexOf('\n', j); j = if (nl < 0) n else nl + 1 }
                        cleaned.startsWith("/*", j) -> { val end = cleaned.indexOf("*/", j + 2); j = if (end < 0) n else end + 2 }
                        cleaned.startsWith("\"\"\"", j) -> j = readRaw(j)
                        cleaned[j] == '"' -> j = readQuoted(j)
                        cleaned[j] == '\'' -> j = skipChar(j)
                        cleaned[j] == '{' -> { depth++; j++ }
                        cleaned[j] == '}' -> { depth--; j++ }
                        else -> j++
                    }
                }
                j
            }
            var i = 0
            while (i < n) {
                when {
                    cleaned.startsWith("//", i) -> { val nl = cleaned.indexOf('\n', i); i = if (nl < 0) n else nl + 1 }
                    cleaned.startsWith("/*", i) -> { val end = cleaned.indexOf("*/", i + 2); i = if (end < 0) n else end + 2 }
                    cleaned.startsWith("\"\"\"", i) -> i = readRaw(i)
                    cleaned[i] == '"' -> i = readQuoted(i)
                    cleaned[i] == '\'' -> i = skipChar(i)
                    else -> i++
                }
            }
            return out
        }

        val offenders = mutableListOf<String>()
        root.walkTopDown().filter { it.isFile && (it.extension == "kt" || it.name == "strings.xml") }.forEach { file ->
            val text = file.readText()
            val candidates = if (file.extension == "kt") kotlinStrings(text)
            else Regex("""<string[^>]*>([^<]+)</string>""").findAll(text).map { it.groupValues[1] }.toList()
            for (s in candidates) {
                if (s.startsWith("text/plain;") || s.contains("rapier-plain-destination") || s.contains("not-private acknowledged") || s.contains("appProperties has")) continue
                if (!s.trim().contains(Regex("\\s")) || !s.contains(Regex("[A-Za-z]"))) continue
                if (Regex("""plain|not private""", RegexOption.IGNORE_CASE).containsMatchIn(s)) {
                    offenders += "${file.name}: \"$s\""
                }
            }
        }
        assertEquals("No user-visible string in android-sync may say plain or not private", emptyList<String>(), offenders)
    }

    @Test fun joinFromLinkRequiresProWithoutDialogAndLosingProClearsReplaceState() {
        val main = SetupProFixture()
        val places = PlainDestinations(File(main.app.noBackupFilesDir, "plain"))
        val id = places.approve("webdav", "https://fixture.invalid/", "Notes", true, true, "a".repeat(32))
        val controller = Robolectric.buildActivity(FixtureProviderSetupActivity::class.java).setup()
        val activity = controller.get(); val screen = setupScreen(activity)
        try {
            finishSetupWork(screen)
            buttons(form(screen)).single { it.text.toString() == "Join from link" }.performClick()
            finishSetupWork(screen)
            assertPro(shadowOf(activity).nextStartedActivity, main.peer)
            assertNull("Join from link must not open a dialog before Pro admission",
                org.robolectric.shadows.ShadowAlertDialog.getLatestAlertDialog())

            controller.pause(); main.granted = true; controller.resume(); finishSetupWork(screen)
            val chosen = PlainSetupScreen::class.java.getDeclaredField("chosen").apply { isAccessible = true }.get(screen) as LinearLayout
            buttons(chosen).single { it.text.toString() == "Replace storage settings" }.performClick()
            finishSetupWork(screen)
            assertTrue(buttons(form(screen)).any { it.text.toString() == "Save storage settings" })
            assertEquals(id, PlainSetupScreen::class.java.getDeclaredField("replacingDestinationId").apply { isAccessible = true }.get(screen))

            controller.pause(); main.granted = false; controller.resume(); finishSetupWork(screen)
            assertNull("Losing Pro must clear replacingDestinationId",
                PlainSetupScreen::class.java.getDeclaredField("replacingDestinationId").apply { isAccessible = true }.get(screen))

            controller.pause(); main.granted = true; controller.resume(); finishSetupWork(screen)
            buttons(form(screen)).single { it.text.toString() == PlainPlaces.label("webdav") }.performClick()
            finishSetupWork(screen)
            assertTrue(buttons(form(screen)).any { it.text.toString() == "Check and choose" })
            assertTrue(edits(form(screen)).single { it.hint.toString() == "Folder name" }.isEnabled)
        } finally { controller.pause().stop().destroy() }
    }
}
