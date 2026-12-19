package app.rapier.sync

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import android.view.ViewGroup
import java.io.File
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SetupProScreenshotsTest {
    @Test @Config(qualifiers = "w390dp-h900dp-notnight-xhdpi") fun phoneLight() = shoot("light", 390)
    @Test @Config(qualifiers = "w390dp-h900dp-night-xhdpi") fun phoneDark() = shoot("dark", 390)
    @Test @Config(qualifiers = "w960dp-h900dp-notnight-xhdpi") fun wideLight() = shoot("light", 960)
    @Test @Config(qualifiers = "w960dp-h900dp-night-xhdpi") fun wideDark() = shoot("dark", 960)

    private fun shoot(theme: String, widthDp: Int) {
        val main = SetupProFixture()
        val controller = Robolectric.buildActivity(FixtureProviderSetupActivity::class.java).setup()
        val activity = controller.get(); val screen = setupScreen(activity)
        try {
            finishSetupWork(screen)
            capture(activity, "locked", theme, widthDp)
            controller.pause()
            main.granted = true
            controller.resume()
            finishSetupWork(screen)
            capture(activity, "returned", theme, widthDp)
        } finally { controller.pause().stop().destroy() }

        val owned = Robolectric.buildActivity(FixtureProviderSetupActivity::class.java).setup()
        try {
            finishSetupWork(setupScreen(owned.get()))
            capture(owned.get(), "owned", theme, widthDp)
        } finally { owned.pause().stop().destroy() }
    }

    private fun capture(activity: ProviderSetupActivity, access: String, theme: String, widthDp: Int) {
        val root = activity.window.decorView
        val width = (widthDp * activity.resources.displayMetrics.density).toInt()
        val content = (activity.findViewById<View>(android.R.id.content) as ViewGroup).getChildAt(0) as ViewGroup
        val column = content.getChildAt(0)
        column.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED))
        val height = column.measuredHeight
        root.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
        root.layout(0, 0, width, height)
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        root.draw(Canvas(bitmap))
        val output = File("build/reports/pro-setup").apply { mkdirs() }
        val phase = if (BuildConfig.OUTBOX_ENABLED) "after" else "before"
        File(output, "$phase-$access-$theme-$widthDp.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
        bitmap.recycle()
    }
}
