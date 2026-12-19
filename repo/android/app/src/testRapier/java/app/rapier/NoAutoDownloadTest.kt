package app.rapier

import android.app.Application
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.os.Looper
import android.webkit.WebView
import com.google.android.play.core.assetpacks.AssetPackManager
import com.google.android.gms.tasks.TaskCompletionSource
import com.google.android.play.core.assetpacks.AssetPackManagerFactory
import com.google.android.play.core.assetpacks.AssetPackStates
import com.google.android.play.core.assetpacks.model.AssetPackStatus
import java.io.File
import java.lang.reflect.Proxy
import java.nio.file.Files
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class NoAutoDownloadTest {
    @Implements(value = AssetPackManagerFactory::class, isInAndroidSdk = false)
    class NoPlayOnLaunch {
        companion object {
            var calls = 0

            @JvmStatic @Implementation
            fun getInstance(context: Context): AssetPackManager {
                calls++
                error("Launch touched Google Play")
            }
        }
    }

    private class PlayProbe {
        var factories = 0
        var locations = 0
        var listeners = 0
        val fetches = mutableListOf<List<String>>()
        val deliveries = mutableListOf<TaskCompletionSource<AssetPackStates>>()
        val confirmations = mutableListOf<TaskCompletionSource<Int>>()
        var refuseOnce: String? = null

        val factory: () -> AssetPackManager = {
            factories++
            Proxy.newProxyInstance(AssetPackManager::class.java.classLoader, arrayOf(AssetPackManager::class.java)) { _, method, args ->
                if (method.name == refuseOnce) {
                    refuseOnce = null
                    throw IllegalStateException("Play refused " + method.name)
                }
                when (method.name) {
                    "getPackLocation" -> { locations++; null }
                    "registerListener" -> { listeners++; null }
                    "unregisterListener" -> null
                    "fetch" -> {
                        @Suppress("UNCHECKED_CAST")
                        val names = (args?.firstOrNull() as? List<String>).orEmpty()
                        fetches += names
                        TaskCompletionSource<AssetPackStates>().also { deliveries += it }.task
                    }
                    "showConfirmationDialog" -> TaskCompletionSource<Int>().also { confirmations += it }.task
                    else -> error("Unexpected Play call: ${method.name}")
                }
            } as AssetPackManager
        }
    }

    private fun jsonStrings(array: JSONArray): List<String> = (0 until array.length()).map { array.getString(it) }

    @Test
    @Config(shadows = [NoPlayOnLaunch::class], instrumentedPackages = ["com.google.android.play.core.assetpacks"])
    fun coldStartPageReadyAndOrdinaryResumeNeverTouchGooglePlay() {
        NoPlayOnLaunch.calls = 0
        val controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        val activity = controller.get()
        var bridge: RapierBridge? = null
        try {
            val probe = PlayProbe()
            activity.pluginPack.destroy()
            activity.partPacks.destroy()
            activity.pluginPack = RapierPluginPack(activity, probe.factory)
            activity.partPacks = RapierPartPacks(
                activity,
                probe.factory,
                isCarried = { it.part in setOf("jxl") },
            )

            bridge = RapierBridge(
                activity,
                WebView(activity),
                ReflectionHelpers.getField(activity, "documents"),
                ReflectionHelpers.getField(activity, "billing"),
            )
            val state = ReflectionHelpers.callInstanceMethod<JSONObject>(bridge, "platformState")
            val advertisedParts = jsonStrings(state.getJSONArray("partPacks"))
            assertEquals(
                listOf("drawing", "notes", "document", "presets", "jxlcomplete", "jxlexample", "jxlclip", "jxlbig", "mediabunny", "jxlglitch", "jxlmax"),
                advertisedParts,
            )
            assertEquals(0, state.getJSONObject("resources").getJSONArray("packs").length())

            val inbox = NativeShareInbox(activity.noBackupFilesDir)
            val noteShareId = "00000000-0000-4000-8000-000000000011"
            inbox.stage(noteShareId, listOf(NativeShareInbox.Input("note.md", "text/markdown") { "hello".byteInputStream() }))
            activity.onRapierPageReady()
            controller.pause().resume()

            assertEquals("activity creation must not instantiate AssetPackManager", 0, NoPlayOnLaunch.calls)
            assertEquals("page-ready and resume must not instantiate AssetPackManager", 0, probe.factories)
            assertEquals(0, probe.locations)
            assertEquals(0, probe.listeners)
            assertTrue(probe.fetches.isEmpty())
        } finally {
            bridge?.destroy()
            controller.pause().stop().destroy()
        }
    }

    @Test fun carriedPartsResolveOfflineWithoutAskingGooglePlay() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).create()
        val activity = controller.get()
        try {
            val probe = PlayProbe()
            val carriedPacks = RapierPartPacks(activity, probe.factory, isCarried = { true })
            val settled = mutableListOf<String>()
            for (part in listOf("drawing", "notes", "document", "presets", "jxlcomplete", "mediabunny")) {
                carriedPacks.ensure(part) { result ->
                    settled += result.getOrThrow().getString("id") + ":" + result.getOrThrow().getString("status")
                }
                assertNull(carriedPacks.file("/assets/parts/rapier-$part.txt"))
            }
            assertEquals(
                listOf("drawing:ready", "notes:ready", "document:ready", "presets:ready", "jxlcomplete:ready", "mediabunny:ready"),
                settled,
            )
            assertEquals(0, probe.factories)
            assertTrue(probe.fetches.isEmpty())
            carriedPacks.destroy()
        } finally {
            controller.destroy()
        }
    }

    @Test fun completeMembersShareOneOnDemandFetchAndResolveEachFile() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).create()
        val activity = controller.get()
        val packDir = Files.createTempDirectory("rapier-complete-on-demand-").toFile()
        try {
            val probe = PlayProbe()
            var packInstalled = false
            val events = mutableListOf<Pair<String, JSONObject>>()
            val partPacks = RapierPartPacks(
                activity,
                probe.factory,
                isCarried = { false },
                packAssetsPath = { name -> if (packInstalled && name == "rapierjxlcomplete") packDir.path else null },
                eventSink = { name, detail -> events += name to detail },
            )

            assertEquals(0, probe.factories)
            assertTrue(probe.fetches.isEmpty())

            val results = mutableMapOf<String, Result<JSONObject>>()
            val members = listOf("jxlcomplete", "jxlexample", "jxlclip", "jxlbig", "mediabunny", "jxlglitch", "jxlmax")
            for (id in members) partPacks.ensure(id) { results[id] = it }

            assertEquals(1, probe.factories)
            assertEquals(1, probe.listeners)
            assertEquals(listOf(listOf("rapierjxlcomplete")), probe.fetches)
            assertTrue(results.isEmpty())

            assertEquals(listOf("jxlcomplete" to "waiting"),
                events.filter { it.first == "parts.changed" }.map { it.second.getString("id") to it.second.getString("phase") })
            partPacks.onPackState("rapierjxlcomplete", AssetPackStatus.DOWNLOADING, bytesDownloaded = 64L, totalBytesToDownload = 256L)
            assertEquals(
                members.map { it to 0.25 },
                events.filter { it.first == "parts.changed" && it.second.getString("phase") == "downloading" }
                    .map { it.second.getString("id") to it.second.getDouble("progress") },
            )

            val partsFolder = File(packDir, PartPacks.DIRECTORY).apply { mkdirs() }
            val files = members.associateWith { id ->
                File(partsFolder, "rapier-$id.txt").apply { writeText("$id-bytes") }
            }
            packInstalled = true
            partPacks.onPackState("rapierjxlcomplete", AssetPackStatus.COMPLETED)

            for (id in members) {
                val answer = results.getValue(id).getOrThrow()
                assertEquals(id, answer.getString("id"))
                assertEquals("ready", answer.getString("status"))
                assertEquals(files.getValue(id), partPacks.file("/assets/parts/rapier-$id.txt"))
                var offlineReady = false
                partPacks.ensure(id) { offlineReady = it.isSuccess }
                assertTrue("$id should now work from disk", offlineReady)
            }
            assertEquals(1, probe.fetches.size)

            packInstalled = false
            for (id in members) assertNull(partPacks.file("/assets/parts/rapier-$id.txt"))
            assertEquals("a local lookup after eviction must not fetch", 1, probe.fetches.size)

            results.clear()
            for (id in members) partPacks.ensure(id) { results[id] = it }
            assertEquals(List(2) { listOf("rapierjxlcomplete") }, probe.fetches)
            assertTrue(results.isEmpty())
            packInstalled = true
            partPacks.onPackState("rapierjxlcomplete", AssetPackStatus.COMPLETED)
            for (id in members) assertEquals(id, results.getValue(id).getOrThrow().getString("id"))
            partPacks.destroy()
        } finally {
            packDir.deleteRecursively()
            controller.destroy()
        }
    }

    @Test fun drawIsAPluginThatTheFirstTapAsksPlayForAndOpensOfflineAfter() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).create()
        val activity = controller.get()
        val packDir = Files.createTempDirectory("rapier-draw-notes-on-demand-").toFile()
        try {
            for ((id, packName) in listOf("drawing" to "rapierdrawing", "notes" to "rapiernotes")) {
                val pack = requireNotNull(PartPacks.forPart(id)) { "$id is not an on-demand plugin" }
                assertEquals(packName, pack.name)
                val probe = PlayProbe()
                var installed = false
                val partPacks = RapierPartPacks(activity, probe.factory, isCarried = { false },
                    packAssetsPath = { name -> if (installed && name == packName) packDir.path else null })
                var first: Result<JSONObject>? = null
                partPacks.ensure(id) { first = it }
                assertEquals("the first tap asks Google Play for $packName", listOf(listOf(packName)), probe.fetches)
                assertNull("the first tap waits for the pack, never answers absent", first)
                File(File(packDir, PartPacks.DIRECTORY).apply { mkdirs() }, "rapier-$id.txt").writeText("$id-bytes")
                installed = true
                partPacks.onPackState(packName, AssetPackStatus.COMPLETED)
                assertEquals("ready", first!!.getOrThrow().getString("status"))
                var second: Result<JSONObject>? = null
                partPacks.ensure(id) { second = it }
                assertEquals("ready", second!!.getOrThrow().getString("status"))
                assertEquals("a second tap opens at once, offline, without asking Play again", 1, probe.fetches.size)
                partPacks.destroy()
            }
        } finally {
            packDir.deleteRecursively()
            controller.destroy()
        }
    }

    @Test fun everyPackFetchFindsAssetDeliverysExtractionServiceWithItsDataSyncDeclaration() {
        val app = RuntimeEnvironment.getApplication()
        val pm = app.packageManager
        for (name in listOf("AssetPackExtractionService", "ExtractionForegroundService")) {
            val component = ComponentName(app.packageName, "com.google.android.play.core.assetpacks.$name")
            val info = runCatching { pm.getServiceInfo(component, PackageManager.MATCH_DISABLED_COMPONENTS) }.getOrNull()
            assertNotNull("$name must stay declared: asset-delivery enables it on every fetch", info)
            if (name == "ExtractionForegroundService") {
                assertEquals("dataSync foreground-service type", android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC, info!!.foregroundServiceType)
                assertFalse(info.exported)
            }
        }
        val requested = pm.getPackageInfo(app.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions.orEmpty().toSet()
        assertTrue("$requested", requested.containsAll(listOf("android.permission.FOREGROUND_SERVICE", "android.permission.FOREGROUND_SERVICE_DATA_SYNC")))
        assertTrue("$requested", requested.none { it == "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK" || it == "android.permission.FOREGROUND_SERVICE_MICROPHONE" })
    }

    @Test fun anOrdinaryStartAsksNotesForNothingUnlessAShareOrReminderActionWaits() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).create()
        val activity = controller.get()
        try {
            assertFalse("nothing waiting at an ordinary start", activity.notesWorkWaiting())
            val inbox = activity.shareInbox
            inbox.stage(NativeShareInbox.CONVERT + "00000000-0000-4000-8000-000000000021",
                listOf(NativeShareInbox.Input("photo.jxl", "image/jxl") { byteArrayOf(0xff.toByte(), 0x0a).inputStream() }))
            assertFalse("a converter share is the converter's, not Notes'", activity.notesWorkWaiting())
            inbox.stage("00000000-0000-4000-8000-000000000022",
                listOf(NativeShareInbox.Input("note.md", "text/markdown") { "hello".byteInputStream() }))
            assertTrue("a Notes share waits", activity.notesWorkWaiting())
        } finally {
            controller.destroy()
        }
    }

    @Test fun incompleteOnDemandPackSettlesMissingMemberWithClearFailure() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).create()
        val activity = controller.get()
        val packDir = Files.createTempDirectory("rapier-complete-partial-").toFile()
        try {
            val probe = PlayProbe()
            File(packDir, PartPacks.DIRECTORY).apply { mkdirs() }
                .let { File(it, "rapier-jxlcomplete.txt").writeText("complete-only") }
            var installed = false
            val partPacks = RapierPartPacks(
                activity,
                probe.factory,
                isCarried = { false },
                packAssetsPath = { if (installed && it == "rapierjxlcomplete") packDir.path else null },
            )
            var completeResult: Result<JSONObject>? = null
            var mediabunnyResult: Result<JSONObject>? = null
            partPacks.ensure("jxlcomplete") { completeResult = it }
            partPacks.ensure("mediabunny") { mediabunnyResult = it }
            installed = true
            partPacks.onPackState("rapierjxlcomplete", AssetPackStatus.COMPLETED)

            assertTrue(requireNotNull(completeResult).isSuccess)
            val failure = requireNotNull(mediabunnyResult).exceptionOrNull()
            assertNotNull(failure)
            assertEquals("Google Play's copy of JPEG XL Complete is incomplete. Try again.", failure?.message)
            partPacks.destroy()
        } finally {
            packDir.deleteRecursively()
            controller.destroy()
        }
    }

    @Test fun lateFetchAndConfirmationAnswersCannotSettleTheNextTap() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).create()
        val name = "rapierjxlcomplete"
        try {
            for (lateConfirmation in listOf(false, true)) {
                val probe = PlayProbe()
                val packs = RapierPartPacks(controller.get(), probe.factory, isCarried = { false }, packAssetsPath = { null })
                try {
                    var first: Result<JSONObject>? = null
                    packs.ensure("jxlcomplete") { first = it }
                    if (lateConfirmation) packs.onPackState(name, AssetPackStatus.WAITING_FOR_WIFI)
                    packs.onPackState(name, AssetPackStatus.CANCELED)
                    assertTrue(requireNotNull(first).isFailure)

                    var retry: Result<JSONObject>? = null
                    packs.ensure("mediabunny") { retry = it }
                    if (lateConfirmation) probe.confirmations.single().setResult(android.app.Activity.RESULT_CANCELED)
                    else probe.deliveries.first().setException(IllegalStateException("late delivery failure"))
                    shadowOf(Looper.getMainLooper()).idle()
                    assertNull("an earlier ask answered the retry", retry)
                    assertEquals(listOf(listOf(name), listOf(name)), probe.fetches)
                    packs.onPackState(name, AssetPackStatus.CANCELED)
                    assertTrue(requireNotNull(retry).isFailure)
                } finally { packs.destroy() }
            }
        } finally { controller.destroy() }
    }

    @Test fun aSynchronousPlayRefusalSettlesAndTheNextExplicitTapCanRetry() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).create()
        try {
            for (operation in listOf("registerListener", "fetch")) {
                val probe = PlayProbe().apply { refuseOnce = operation }
                val packs = RapierPartPacks(controller.get(), probe.factory, isCarried = { false }, packAssetsPath = { null })
                try {
                    var first: Result<JSONObject>? = null
                    packs.ensure("jxlcomplete") { first = it }
                    assertTrue(requireNotNull(first).isFailure)
                    var retry: Result<JSONObject>? = null
                    packs.ensure("mediabunny") { retry = it }
                    assertEquals(listOf(listOf("rapierjxlcomplete")), probe.fetches)
                    assertEquals(1, probe.listeners)
                    assertNull(retry)
                    packs.onPackState("rapierjxlcomplete", AssetPackStatus.CANCELED)
                    assertTrue(requireNotNull(retry).isFailure)
                } finally { packs.destroy() }
            }
        } finally { controller.destroy() }
    }

    @Test fun widgetAssetsStayConfinedToBaseAndWidgetJobNeverReferencesPlayPacks() {
        assertEquals("widget/widget.html", WidgetAssets.subPath("widget.html"))
        assertEquals("widget/notes/widget-runtime.mjs", WidgetAssets.subPath("notes/widget-runtime.mjs"))
        for (bad in listOf("", "/widget.html", "../rapier.html", "notes/../../rapier.html", "notes//a.mjs", "notes\\a.mjs", "notes/\u0000.mjs")) {
            assertNull("expected refusal for $bad", WidgetAssets.subPath(bad))
        }
        val engineClass = Class.forName("app.rapier.WidgetOwnerEngine")
        for (owner in listOf(RapierWidgetJob::class.java, engineClass)) {
            assertTrue(
                "${owner.name} must hold no Play Core AssetPack fields",
                owner.declaredFields.none { it.type.name.startsWith("com.google.android.play.core.assetpacks") },
            )
        }
    }

    @Test fun retainedExplicitJxlShareSurvivesRestartWithIntactCustodyAndNoHostAutoFetch() {
        val id = "00000000-0000-4000-8000-000000000042"
        val jxlBytes = byteArrayOf(0xff.toByte(), 0x0a, 0x10, 0x20, 0x30)

        val first = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        try {
            NativeShareInbox(first.get().noBackupFilesDir).stage(
                NativeShareInbox.CONVERT + id,
                listOf(NativeShareInbox.Input("camera.jxl", "image/jxl") { jxlBytes.inputStream() }),
            )
        } finally {
            first.pause().stop().destroy()
        }

        val restarted = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        try {
            val activity = restarted.get()
            val probe = PlayProbe()
            activity.pluginPack.destroy()
            activity.partPacks.destroy()
            activity.pluginPack = RapierPluginPack(activity, probe.factory)
            activity.partPacks = RapierPartPacks(activity, probe.factory, isCarried = { false })

            activity.onRapierPageReady()
            assertEquals(0, probe.factories)
            assertTrue(probe.fetches.isEmpty())

            val inbox = NativeShareInbox(activity.noBackupFilesDir)
            val entry = inbox.list().single { it.id.startsWith(NativeShareInbox.CONVERT) }
            assertEquals("jxl-$id:0", entry.id)
            assertArrayEquals(jxlBytes, inbox.read(entry.id, 0, jxlBytes.size))
            inbox.ack(entry.id, entry.digest)
            assertTrue(inbox.list().none { it.id.startsWith(NativeShareInbox.CONVERT) })
        } finally {
            restarted.pause().stop().destroy()
        }
    }

    @Test fun settingsAndAssetPackScriptsAllowNoAutomaticPacks() {
        val androidDir = generateSequence(File(".").canonicalFile) { it.parentFile }
            .firstOrNull { File(it, "settings.gradle.kts").isFile && File(it, "app").isDirectory }
        requireNotNull(androidDir) { "Could not locate android root directory" }
        val settings = File(androidDir, "settings.gradle.kts").readText(Charsets.UTF_8)
        assertTrue("settings.gradle.kts must state the boundary", "nothing downloads before a person's action, and a share or an opened Converter counts as one" in settings)
        assertTrue(":drawing must remain included as an on-demand pack", ":drawing" in settings)
        assertTrue(":notes must remain included as an on-demand pack", ":notes" in settings)
        assertFalse(":widget must not be included as a pack", Regex("""include\([^)]*:widget""").containsMatchIn(settings))
        assertTrue(":jxlcomplete must remain included as an on-demand pack", ":jxlcomplete" in settings)

        androidDir.listFiles().orEmpty().filter { it.isDirectory && it.name !in setOf("app", "sync", "buildSrc", "build", ".gradle") }.forEach { dir ->
            val script = File(dir, "build.gradle.kts")
            if (script.isFile) {
                val text = script.readText(Charsets.UTF_8)
                if ("com.android.asset-pack" in text) {
                    assertFalse("${script.path} must not use fast-follow or install-time", Regex("""fast-follow|install-time|fastFollow|installTime""").containsMatchIn(text))
                    assertTrue("${script.path} must declare on-demand delivery", "on-demand" in text)
                }
            }
        }
    }
}
