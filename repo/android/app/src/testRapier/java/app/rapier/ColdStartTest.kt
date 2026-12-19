package app.rapier

import android.app.Application
import android.os.Looper
import com.google.android.play.core.assetpacks.AssetPackManager
import com.google.android.play.core.assetpacks.AssetPackManagerFactory
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.util.ReflectionHelpers
import java.lang.reflect.Proxy
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class ColdStartTest {
    @Test fun platformStateDoesNotInventoryPacksOrQueryLauncherAliases() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        val activity = controller.get()
        val io = Executors.newSingleThreadExecutor()
        try {
            var factories = 0; var locations = 0; var mainLocations = 0
            val factory = {
                factories++
                val real = AssetPackManagerFactory.getInstance(activity.applicationContext)
                Proxy.newProxyInstance(AssetPackManager::class.java.classLoader, arrayOf(AssetPackManager::class.java)) { _, method, args ->
                    if (method.name == "getPackLocation") { locations++; if (Looper.myLooper() == Looper.getMainLooper()) mainLocations++ }
                    method.invoke(real, *(args ?: emptyArray()))
                } as AssetPackManager
            }
            val before = RapierPluginPack(activity, factory)
            val oldSnapshot = before.snapshot()
            val beforeNs = io.submit<Long> {
                val start = System.nanoTime()
                PluginPack.PACKS.forEach { pack -> before.status(pack.files.keys.first(), oldSnapshot) }
                System.nanoTime() - start
            }.get(10, TimeUnit.SECONDS)
            assertEquals(1, factories); assertEquals(8, locations); assertEquals(0, mainLocations)
            factories = 0; locations = 0
            val after = RapierPluginPack(activity, factory)
            val start = System.nanoTime(); assertEquals(0, after.coldState().getJSONArray("packs").length())
            val afterNs = System.nanoTime() - start
            assertEquals(0, factories); assertEquals(0, locations)
            val snap = after.snapshot()
            val requested = io.submit<JSONObject> { after.status(PluginPack.FILES.keys.first(), snap) }.get(10, TimeUnit.SECONDS)
            assertTrue(requested.has("status")); assertTrue(requested.getJSONObject("words").has("prompt"))
            assertEquals(1, factories); assertEquals(1, locations); assertEquals(0, mainLocations)
            var queries = 0
            val components = object : LauncherSwitch {
                override fun enabled(colour: String): Boolean { queries++; return colour == "black" }
                override fun set(colour: String, on: Boolean) = Unit
            }
            val oldIcon = LauncherIcon(components) { true }
            val iconStart = System.nanoTime(); assertEquals("black", oldIcon.state()); val oldIconNs = System.nanoTime() - iconStart
            assertEquals(9, queries); queries = 0
            val icon = RapierLauncherIcon(activity) { true }
            ReflectionHelpers.setField(icon, "owner", oldIcon)
            val keptStart = System.nanoTime(); assertEquals("black", icon.state().getString("color")); val keptNs = System.nanoTime() - keptStart
            assertEquals(0, queries)
            println("ANDROID_COLD_START " + JSONObject().put("packBaselineNs", beforeNs).put("packAfterNs", afterNs)
                .put("packFactoriesBefore", 1).put("packFactoriesAfter", 0).put("packLocationQueriesBefore", 8).put("packLocationQueriesAfter", 0)
                .put("packQueriesOnMainBefore", 0).put("packQueriesOnMainAfter", 0)
                .put("historicalLauncherNs", oldIconNs).put("cachedLauncherNs", keptNs)
                .put("historicalLauncherQueries", 9).put("rootAndAfterLauncherQueries", 0))
            before.destroy(); after.destroy()
        } finally { io.shutdownNow(); controller.pause().stop().destroy() }
    }
}
