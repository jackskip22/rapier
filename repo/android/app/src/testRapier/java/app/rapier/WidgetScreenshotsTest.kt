package app.rapier

import android.app.Application
import android.appwidget.AppWidgetManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.widget.BaseAdapter
import android.widget.FrameLayout
import android.widget.ListView
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class WidgetScreenshotsTest {
    @Test fun nativeRemoteViewsAtThreeSizesBothThemesAndTwoFontScales() {
        val app = RuntimeEnvironment.getApplication()
        val note = WidgetRow("Weekend.md", "phone:1", "Weekend", "A little time outside.\nBring a notebook.", "")
        val list = WidgetRow("Garden.md", "phone:2", "Garden", "Before the afternoon sun", "")
        val checks = listOf("Water the herbs", "Pick tomatoes", "Plant spring onions").mapIndexed { n, text ->
            list.copy(title = text, body = "", tick = WidgetTick(list.file, list.id, n, "a".repeat(64), "b".repeat(64)))
        }
        val snapshot = WidgetSnapshot(listOf(note, list) + checks)
        val output = File("build/reports/widgets").apply { mkdirs() }
        for (dark in listOf(false, true)) for (scale in listOf(1f, 2f)) {
            val configuration = Configuration(app.resources.configuration).apply {
                uiMode = Configuration.UI_MODE_TYPE_NORMAL or if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                fontScale = scale; densityDpi = 160
            }
            val context = app.createConfigurationContext(configuration)
            for ((label, width, height) in listOf(Triple("2x1", 180, 90), Triple("3x2", 270, 180), Triple("4x4", 360, 360))) {
                for (mode in WidgetMode.entries) {
                    val choice = WidgetChoice(mode, if (mode == WidgetMode.CHECKLIST) list.id else note.id)
                    val options = Bundle().apply {
                        putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, width)
                        putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, height)
                    }
                    val parent = FrameLayout(context)
                    val root = NotesWidgetState.views(context, 42, options, snapshot, choice).apply(context, parent)
                    parent.addView(root, FrameLayout.LayoutParams(width, height))
                    val rows = choice.rows(snapshot, height < 110)
                    root.findViewById<ListView>(R.id.widget_list).adapter = object : BaseAdapter() {
                        override fun getCount() = rows.size
                        override fun getItem(position: Int) = rows[position]
                        override fun getItemId(position: Int) = position.toLong()
                        override fun getView(position: Int, convertView: View?, parent: ViewGroup): View =
                            widgetRowViews(context, rows[position], height < 110, height, rows.getOrNull(position + 1)?.id != rows[position].id).apply(context, parent)
                    }
                    parent.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
                    parent.layout(0, 0, width, height)
                    val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                    parent.draw(Canvas(bitmap))
                    File(output, "${mode.name.lowercase()}-$label-${if (dark) "dark" else "light"}-${(scale * 100).toInt()}.png").outputStream().use {
                        check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it))
                    }
                    bitmap.recycle()
                }
            }
        }
    }
}
