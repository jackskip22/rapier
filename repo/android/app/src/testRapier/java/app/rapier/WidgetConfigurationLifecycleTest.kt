package app.rapier

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import android.window.OnBackInvokedCallback
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class, shadows = [WidgetJobs::class])
class WidgetConfigurationLifecycleTest {

    private fun allViews(view: View): List<View> =
        listOf(view) + if (view is ViewGroup) (0 until view.childCount).flatMap { allViews(view.getChildAt(it)) } else emptyList()

    private fun rowByText(activity: Activity, label: String): TextView? =
        allViews(activity.findViewById(android.R.id.content)).filterIsInstance<TextView>().firstOrNull { it.text?.toString().equals(label, ignoreCase = true) }

    private fun topBackCallback(activity: Activity): OnBackInvokedCallback? {
        val proxy = activity.onBackInvokedDispatcher
        val pending = runCatching { ReflectionHelpers.getField<List<*>>(proxy, "mCallbacks") }.getOrNull().orEmpty()
            .mapNotNull { (it as? android.util.Pair<*, *>)?.first as? OnBackInvokedCallback }
        val actual = runCatching { ReflectionHelpers.getField<Any?>(proxy, "mActualDispatcher") }.getOrNull()
        val registered = if (actual == null) emptyList() else
            runCatching { ReflectionHelpers.getField<Map<*, *>>(actual, "mAllCallbacks").keys.filterIsInstance<OnBackInvokedCallback>() }.getOrDefault(emptyList())
        return (pending + registered).firstOrNull { it.javaClass.name.startsWith("app.rapier.") }
    }

    private fun backDiagnostics(activity: Activity): String {
        val proxy = activity.onBackInvokedDispatcher
        val actual = runCatching { ReflectionHelpers.getField<Any?>(proxy, "mActualDispatcher") }.getOrNull()
        val flags = runCatching { ReflectionHelpers.getField<Int>(activity.applicationInfo, "privateFlagsExt") }.getOrNull()
        return "dispatcher=${proxy.javaClass.name} actual=${actual?.javaClass?.name} privateFlagsExt=$flags"
    }

    private fun enablePredictiveBack(app: Context) {
        val info = app.applicationInfo
        val flags = ReflectionHelpers.getField<Int>(info, "privateFlagsExt")
        ReflectionHelpers.setField(info, "privateFlagsExt", flags or (1 shl 3))
    }

    @Test
    fun notePickerModeSurvivesRecreationAndSystemBackReturnsToRootBeforeCanceling() {
        val app = RuntimeEnvironment.getApplication()
        app.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(RapierState.PRO_ENTITLED, true)
            .commit()

        enablePredictiveBack(app)
        val launch = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, 77)
        val controllerA = Robolectric.buildActivity(WidgetConfigurationActivity::class.java, launch).setup()
        val activityA = controllerA.get()

        checkNotNull(rowByText(activityA, "Pinned note")).performClick()
        assertNotNull("Sub-screen must render Back row", rowByText(activityA, "Back"))

        val savedState = Bundle()
        controllerA.pause().stop().saveInstanceState(savedState).destroy()

        val controllerB = Robolectric.buildActivity(WidgetConfigurationActivity::class.java, launch)
            .create(savedState)
            .start()
            .resume()
            .visible()
        val activityB = controllerB.get()
        try {
            assertNotNull("Recreated WidgetConfigurationActivity must stay in note-picking sub-screen", rowByText(activityB, "Back"))

            val predictiveCallback = checkNotNull(topBackCallback(activityB)) {
                "OnBackInvokedCallback must be registered while choosing a note (${backDiagnostics(activityB)})"
            }
            predictiveCallback.onBackInvoked()
            org.robolectric.shadows.ShadowLooper.idleMainLooper()
            assertFalse("Predictive Back from note picker must not cancel widget configuration", activityB.isFinishing)
            assertNotNull("Predictive Back must return to root WIDGET menu (rows: ${allViews(activityB.findViewById(android.R.id.content)).filterIsInstance<TextView>().map { it.text }}, finishing=${activityB.isFinishing})", rowByText(activityB, "WIDGET"))

            checkNotNull(rowByText(activityB, "Checklist")).performClick()
            assertNotNull(rowByText(activityB, "Back"))

            @Suppress("DEPRECATION")
            activityB.onBackPressed()
            assertFalse("Legacy Back from Checklist picker must not finish WidgetConfigurationActivity", activityB.isFinishing)
            assertNotNull(rowByText(activityB, "WIDGET"))

            @Suppress("DEPRECATION")
            activityB.onBackPressed()
            assertTrue("Back on root WIDGET menu must finish WidgetConfigurationActivity", activityB.isFinishing)
            assertEquals(Activity.RESULT_CANCELED, shadowOf(activityB).resultCode)
        } finally {
            NotesWidgetState.stop(app)
            controllerB.pause().stop().destroy()
        }
    }
}
