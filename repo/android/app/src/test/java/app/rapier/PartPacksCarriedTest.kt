package app.rapier

import android.app.Application
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class PartPacksCarriedTest {
    @Test fun theDebugBuildCarriesExactlyItsProductsPackedParts() {
        val assets = RuntimeEnvironment.getApplication().assets
        for (pack in PartPacks.MEMBERS) assertTrue(pack.part, PartPacks.carried(assets, pack))
        assertFalse(PartPacks.carried(assets, PartPacks.Pack("absent", "rapierabsent", "nothing")))
    }

    @Test fun baseAssetsCarryTheBaseParts() {
        val assets = RuntimeEnvironment.getApplication().assets
        val watercolor = BuildConfig.NATIVE_APP == "watercolor"
        for (basePart in if (watercolor) listOf("drawing") else listOf("jxl")) {
            assertTrue(basePart, PartPacks.carried(assets, PartPacks.Pack(basePart, "base", basePart)))
        }
        if (!watercolor) assertTrue("widget/widget.html", assets.open("widget/widget.html").use { it.read() >= 0 })
    }
}
