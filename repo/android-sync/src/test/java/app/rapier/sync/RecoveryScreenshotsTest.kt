package app.rapier.sync

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import android.view.View
import android.widget.LinearLayout
import java.io.File
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RecoveryScreenshotsTest {
    @Test @Config(qualifiers = "w390dp-h900dp-notnight-xhdpi") fun light() = shoot("light")
    @Test @Config(qualifiers = "w390dp-h900dp-night-xhdpi") fun dark() = shoot("dark")

    private fun shoot(theme: String) {
        val controller = Robolectric.buildActivity(FixtureProviderSetupActivity::class.java).setup()
        val activity = controller.get()
        Thread.sleep(1500); shadowOf(Looper.getMainLooper()).idle()
        val screen = ProviderSetupActivity::class.java.getDeclaredField("screen").apply { isAccessible = true }.get(activity)
        val type = PlainSetupScreen::class.java
        val rows = PlainRecovery.rows(listOf(
            Unfinished("dropbox", "custody-1", UnfinishedKind.SIGN_IN),
            Unfinished("drive", "custody-2", UnfinishedKind.FORGET, "Notes")))
        type.getDeclaredMethod("paintRecovery", List::class.java).apply { isAccessible = true }.invoke(screen, rows)
        val chosen = type.getDeclaredField("chosen").apply { isAccessible = true }.get(screen) as LinearLayout
        chosen.removeAllViews()
        type.getDeclaredMethod("choice", String::class.java, LinearLayout::class.java, Boolean::class.javaPrimitiveType, Function0::class.java)
            .apply { isAccessible = true }.invoke(screen, "${PlainPlaces.label("onedrive")} · Notes", chosen, false, {})
        shadowOf(Looper.getMainLooper()).idle()
        val root = activity.window.decorView
        val width = (390 * activity.resources.displayMetrics.density).toInt()
        root.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED))
        val content = (activity.findViewById<View>(android.R.id.content) as android.view.ViewGroup).getChildAt(0) as android.view.ViewGroup
        val column = content.getChildAt(0)
        column.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED))
        val height = column.measuredHeight
        root.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
        root.layout(0, 0, width, height)
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        root.draw(Canvas(bitmap))
        val output = File("build/reports/recovery").apply { mkdirs() }
        File(output, "recovery-real-$theme-390.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
        bitmap.recycle()
        controller.pause().stop().destroy()
        RuntimeEnvironment.getApplication()
    }
}
