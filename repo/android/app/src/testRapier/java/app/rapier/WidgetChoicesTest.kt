package app.rapier

import android.appwidget.AppWidgetManager
import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.app.job.JobWorkItem
import android.os.Bundle
import android.widget.FrameLayout
import android.content.Context
import android.content.Intent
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
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowJobScheduler

@Implements(className = "android.app.JobSchedulerImpl", isInAndroidSdk = false)
class WidgetJobs : ShadowJobScheduler.ShadowJobSchedulerImpl() {
    val work = mutableListOf<JobWorkItem>()
    @Implementation override fun enqueue(job: JobInfo, item: JobWorkItem): Int {
        work.add(item); return super.enqueue(job, item)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class, shadows = [WidgetJobs::class])
class WidgetChoicesTest {
    private val a = WidgetRow("A.md", "phone:1", "Shopping", "Saturday", "")
    private val check = a.copy(title = "Oat milk", tick = WidgetTick(a.file, a.id, 0, "a".repeat(64), "b".repeat(64)))
    private val b = WidgetRow("B.md", "phone:2", "Other note", "", "")
    @Test fun captureOpensANewNoteAndPinnedTapCarriesTheStableIdentity() {
        val app = RuntimeEnvironment.getApplication()
        app.getSharedPreferences(RapierState.STORE, 0).edit().putBoolean(RapierState.PRO_ENTITLED, true).commit()
        val id = shadowOf(AppWidgetManager.getInstance(app)).createWidget(RapierNotesWidget::class.java, R.layout.rapier_notes_widget)
        val view = NotesWidgetState.views(app, id, Bundle(), WidgetSnapshot(listOf(a)), WidgetChoice(WidgetMode.CAPTURE)).apply(app, FrameLayout(app))
        assertTrue(view.findViewById<android.view.View>(R.id.widget_capture).performClick())
        assertEquals("note", shadowOf(app).nextStartedActivity.getStringExtra("file"))
        RapierNotesWidget().onReceive(app, Intent(RapierNotesWidget.ACTION_ITEM).putExtra("kind", "open").putExtra("file", a.file).putExtra("id", a.id))
        val opened = shadowOf(app).nextStartedActivity
        assertEquals(a.id, opened.getStringExtra("id"))
        assertEquals(a.file, opened.getStringExtra("file"))
        NotesWidgetState.stop(app)
    }
    @Test fun aHomeScreenTickQueuesTheSourceProofForTheExistingNotesOwner() {
        val app = RuntimeEnvironment.getApplication()
        app.getSharedPreferences(RapierState.STORE, 0).edit().putBoolean(RapierState.PRO_ENTITLED, true).commit()
        shadowOf(AppWidgetManager.getInstance(app)).createWidget(RapierNotesWidget::class.java, R.layout.rapier_notes_widget)
        val queue = Shadow.extract<WidgetJobs>(app.getSystemService(JobScheduler::class.java))
        queue.work.clear()
        val tick = check.tick!!
        val press = Intent(RapierNotesWidget.ACTION_ITEM).putExtra("kind", "tick").putExtra("file", tick.file).putExtra("id", tick.id)
            .putExtra("check", tick.check).putExtra("digest", tick.digest).putExtra("after", tick.after)
        RapierNotesWidget().onReceive(app, press)
        val queued = queue.work.single().intent
        assertEquals("tick", queued.getStringExtra("kind"))
        assertEquals(tick, widgetTick(org.json.JSONObject(queued.getStringExtra("action"))))
        queue.work.clear()
        app.getSharedPreferences(RapierState.STORE, 0).edit().putBoolean(RapierState.PRO_ENTITLED, false).commit()
        RapierNotesWidget().onReceive(app, press)
        assertTrue(queue.work.isEmpty())
        NotesWidgetState.stop(app)
    }
    @Test fun selectionFollowsIdentityAndDoesNotExposeADifferentNoteAfterDeletion() {
        val renamed = a.copy(file = "Renamed.md")
        assertEquals(listOf(renamed), WidgetChoice(WidgetMode.PINNED, a.id).rows(WidgetSnapshot(listOf(b, renamed, check))))
        assertTrue(WidgetChoice(WidgetMode.PINNED, a.id).rows(WidgetSnapshot(listOf(b))).isEmpty())
        assertEquals(listOf(check), WidgetChoice(WidgetMode.CHECKLIST, a.id).rows(WidgetSnapshot(listOf(a, b, check))))
        assertTrue(WidgetChoice(WidgetMode.CAPTURE).rows(WidgetSnapshot(listOf(a))).isEmpty())
    }
    @Test fun choicesPersistIndependentlyAndDeletionRemovesOnlyThatWidget() {
        val app = RuntimeEnvironment.getApplication()
        WidgetChoices.write(app, 1, WidgetChoice(WidgetMode.PINNED, a.id))
        WidgetChoices.write(app, 2, WidgetChoice(WidgetMode.CAPTURE))
        assertEquals(WidgetChoice(WidgetMode.PINNED, a.id), WidgetChoices.read(app, 1))
        RapierNotesWidget().onDeleted(app, intArrayOf(1))
        assertEquals(WidgetChoice(), WidgetChoices.read(app, 1))
        assertEquals(WidgetChoice(WidgetMode.CAPTURE), WidgetChoices.read(app, 2))
    }
    @Test fun configurationWithoutProOpensTheExistingPurchaseDoor() {
        val app = RuntimeEnvironment.getApplication()
        app.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE).edit().putBoolean(RapierState.PRO_ENTITLED, false).commit()
        val controller = Robolectric.buildActivity(WidgetConfigurationActivity::class.java,
            Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, 42)).create()
        val activity = controller.get()
        assertTrue(activity.isFinishing)
        assertEquals(ProGate.ACTION_OPEN_PRO, shadowOf(activity).nextStartedActivity.action)
        controller.destroy()
    }
    @Test fun invalidatedProjectionCannotBringBackALockedNote() {
        val gate = WidgetProjectionGate<WidgetSnapshot>()
        val old = gate.token(); assertTrue(gate.publish(old, WidgetSnapshot(listOf(a))))
        gate.invalidate()
        assertFalse(gate.publish(old, WidgetSnapshot(listOf(a))))
        assertNull(gate.read())
    }
}
