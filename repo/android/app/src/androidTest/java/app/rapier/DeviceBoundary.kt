package app.rapier

import android.app.Activity
import android.app.Application
import android.app.Instrumentation
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import java.io.File
import java.io.FileInputStream
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicReference

class DeviceBoundary(private val instrumentation: Instrumentation) {
    private val targetContext: Context get() = instrumentation.targetContext
    private fun startActivitySync(intent: Intent) = instrumentation.startActivitySync(intent)
    private fun waitForIdleSync() = instrumentation.waitForIdleSync()
    private fun runOnMainSync(action: () -> Unit) = instrumentation.runOnMainSync { action() }
    private fun sendKeyDownUpSync(key: Int) = instrumentation.sendKeyDownUpSync(key)

    fun run(mode: String): Int = when (mode) {
        "symlink" -> symlink()
        "back" -> back()
        else -> error("Unknown test mode: $mode")
    }

    private fun symlink(): Int {
        val context = targetContext
        val activity = startActivitySync(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        waitForIdleSync()
        val field = MainActivity::class.java.getDeclaredField("documents").apply { isAccessible = true }
        val documents = field.get(activity)
        val check = documents.javaClass.getDeclaredMethod("verifyExternalInputStream", Uri::class.java, java.io.InputStream::class.java)
            .apply { isAccessible = true }
        val outside = checkNotNull(context.getExternalFilesDir(null)) { "no app-specific external storage" }
        val folder = File(outside, "boundary-" + System.nanoTime()).apply { mkdirs() }
        val links = File(context.cacheDir, "boundary-links-" + System.nanoTime()).apply { mkdirs() }
        var checks = 0
        try {
            val secret = File(context.noBackupFilesDir, "locked-secret.md").apply {
                parentFile?.mkdirs()
                writeText("top-secret-locked-note")
            }
            val alias = File(links, "leaked.md")
            Files.createSymbolicLink(alias.toPath(), secret.toPath())
            val external = File(folder, "outside.md").apply { writeText("# External\n") }
            val uri = Uri.parse("content://app.rapier.test.boundary/leaked.md")

            var refused = false
            FileInputStream(alias).use { stream ->
                try { check.invoke(documents, uri, stream) }
                catch (error: java.lang.reflect.InvocationTargetException) { refused = error.targetException is SecurityException }
            }
            check(refused) { "a symlink into private app storage was not refused" }
            checks++

            var allowed = true
            FileInputStream(external).use { stream ->
                try { check.invoke(documents, Uri.parse("content://app.rapier.test.boundary/outside.md"), stream) }
                catch (_: java.lang.reflect.InvocationTargetException) { allowed = false }
            }
            check(allowed) { "an ordinary outside file was refused" }
            checks++
        } finally {
            folder.deleteRecursively()
            links.deleteRecursively()
            runOnMainSync { activity.finish() }
        }
        return checks
    }

    private fun allViews(view: View): List<View> =
        listOf(view) + if (view is ViewGroup) (0 until view.childCount).flatMap { allViews(view.getChildAt(it)) } else emptyList()

    private fun row(activity: Activity, label: String): TextView? {
        val found = AtomicReference<TextView?>()
        runOnMainSync {
            found.set(allViews(activity.findViewById(android.R.id.content)).filterIsInstance<TextView>()
                .firstOrNull { it.text?.toString().equals(label, ignoreCase = true) })
        }
        return found.get()
    }

    private fun waitForRow(current: () -> Activity?, label: String, present: Boolean = true): Boolean {
        val deadline = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < deadline) {
            val activity = current()
            if (activity != null && (row(activity, label) != null) == present) return true
            Thread.sleep(100)
        }
        return false
    }

    private fun back(): Int {
        val context = targetContext
        context.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE).edit().putBoolean(RapierState.PRO_ENTITLED, true).commit()
        val latest = AtomicReference<Activity?>()
        val callbacks = object : Application.ActivityLifecycleCallbacks {
            override fun onActivityCreated(activity: Activity, state: Bundle?) { if (activity is WidgetConfigurationActivity) latest.set(activity) }
            override fun onActivityStarted(activity: Activity) {}
            override fun onActivityResumed(activity: Activity) { if (activity is WidgetConfigurationActivity) latest.set(activity) }
            override fun onActivityPaused(activity: Activity) {}
            override fun onActivityStopped(activity: Activity) {}
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
            override fun onActivityDestroyed(activity: Activity) {}
        }
        val application = context.applicationContext as Application
        application.registerActivityLifecycleCallbacks(callbacks)
        var checks = 0
        fun insist(label: String, value: Boolean) { check(value) { label }; checks++ }
        try {
            val launch = Intent(context, WidgetConfigurationActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(android.appwidget.AppWidgetManager.EXTRA_APPWIDGET_ID, 77)
            startActivitySync(launch)
            insist("the mode list opens", waitForRow({ latest.get() }, "Pinned note"))
            val pinned = row(latest.get()!!, "Pinned note")!!
            runOnMainSync { pinned.performClick() }
            insist("choosing a pinned note shows Back", waitForRow({ latest.get() }, "Back"))

            val first = latest.get()!!
            runOnMainSync { first.recreate() }
            val deadline = System.currentTimeMillis() + 10_000
            while (System.currentTimeMillis() < deadline && (latest.get() === first || latest.get()?.isFinishing == true)) Thread.sleep(100)
            insist("recreation made a new window", latest.get() !== first)
            insist("recreated screen stays in the note picker", waitForRow({ latest.get() }, "Back"))

            sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
            insist("system Back returns to the mode list", waitForRow({ latest.get() }, "Widget") && latest.get()?.isFinishing == false)

            val checklist = row(latest.get()!!, "Checklist")!!
            runOnMainSync { checklist.performClick() }
            insist("checklist picker shows Back", waitForRow({ latest.get() }, "Back"))
            sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
            insist("Back from the checklist picker returns to the mode list", waitForRow({ latest.get() }, "Widget") && latest.get()?.isFinishing == false)

            sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
            val end = System.currentTimeMillis() + 10_000
            while (System.currentTimeMillis() < end && latest.get()?.isFinishing == false) Thread.sleep(100)
            insist("Back on the mode list finishes the screen", latest.get()?.isFinishing == true)
        } finally {
            application.unregisterActivityLifecycleCallbacks(callbacks)
        }
        return checks
    }
}
