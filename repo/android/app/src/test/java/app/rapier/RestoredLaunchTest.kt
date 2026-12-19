package app.rapier

import android.app.Activity
import android.app.Application
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper
import org.robolectric.shadows.ShadowToast
import org.robolectric.util.ReflectionHelpers
import org.robolectric.util.ReflectionHelpers.ClassParameter

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class RestoredLaunchTest {
    private lateinit var controller: ActivityController<MainActivity>

    @After fun close() { controller.pause().stop().destroy() }

    @Test fun aRecreatedActivityDoesNotRepeatItsLaunch() {
        controller = Robolectric.buildActivity(MainActivity::class.java, Intent("app.rapier.action.NEW_NOTE")).create(Bundle()).start().resume()
        assertTrue(ReflectionHelpers.getField<java.util.ArrayDeque<*>>(controller.get(), "pendingWidgetNotes").isEmpty())
    }

    @Test fun folderResultBeforeTheBridgeExistsDoesNotCrash() {
        val saved = Bundle().apply { putBoolean("file_chooser_active", true) }
        controller = Robolectric.buildActivity(MainActivity::class.java).create(saved)
        val activity = controller.get()
        ReflectionHelpers.callInstanceMethod<Unit>(
            activity,
            "onActivityResult",
            ClassParameter.from(Int::class.javaPrimitiveType, 0x5248),
            ClassParameter.from(Int::class.javaPrimitiveType, Activity.RESULT_OK),
            ClassParameter.from(Intent::class.java, Intent().setData(Uri.parse("content://p/tree/1"))),
        )
        controller.start().resume()
        ShadowLooper.idleMainLooper()
        assertFalse(activity.isFinishing)
        assertFalse(ReflectionHelpers.getField<Boolean>(activity, "fileChooserActive"))
        assertEquals("Choose the folder again", ShadowToast.getTextOfLatestToast().toString())
    }

    @Test fun lockedMoveIntentBeforeTheBridgeExistsDoesNotCrash() {
        controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        controller.newIntent(Intent().putExtra(LockedNotes.RESUME, "stale-token"))
        ShadowLooper.idleMainLooper()
        assertFalse(controller.get().isFinishing)
    }
}
