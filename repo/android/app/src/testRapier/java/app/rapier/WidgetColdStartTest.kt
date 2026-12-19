package app.rapier

import android.app.job.JobScheduler
import android.appwidget.AppWidgetManager
import android.content.Context
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = RapierApplication::class)
class WidgetColdStartTest {
    @Test fun theWidgetWebViewWaitsForTheEditorPage() {
        val app = RuntimeEnvironment.getApplication() as RapierApplication
        shadowOf(AppWidgetManager.getInstance(app)).createWidget(RapierNotesWidget::class.java, R.layout.rapier_notes_widget)
        val jobs = app.getSystemService(JobScheduler::class.java)
        app.onCreate()
        assertEquals("no widget WebView beside the cold start", 0, jobs.allPendingJobs.size)
        NotesWidgetState.refresh(app)
        assertEquals("the catch-up runs once the editor's page is up", 1, jobs.allPendingJobs.size)
    }

    @Test fun aBackgroundStartLeavesTheHomeScreenWidgetAsItWas() {
        val app = RuntimeEnvironment.getApplication()
        val manager = shadowOf(AppWidgetManager.getInstance(app))
        val id = manager.createWidget(RapierNotesWidget::class.java, R.layout.rapier_notes_widget)
        app.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE).edit().putBoolean(RapierState.PRO_ENTITLED, true).commit()
        NotesWidgetState.stop(app)
        val shown = manager.getViewFor(id).findViewById<android.widget.TextView>(R.id.widget_empty)
        shown.text = "the launcher's last widget"
        NotesWidgetState.start(app, refresh = false)
        assertEquals("the launcher's last widget", manager.getViewFor(id).findViewById<android.widget.TextView>(R.id.widget_empty).text.toString())
    }
}
