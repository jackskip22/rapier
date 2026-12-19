package app.rapier

import android.content.Context
import android.os.SystemClock
import com.google.android.play.core.review.ReviewManager
import com.google.android.play.core.review.ReviewManagerFactory
import com.google.android.play.core.review.ReviewRequest
import java.io.File
import java.io.FileOutputStream
import java.util.Properties
import org.json.JSONObject

private const val DAY = 86_400_000L
private const val STATE_KEY = "play_review_prompt"
internal object RapierState { const val STORE = "rapier" }

internal class ReviewPreferences(val file: File) {
    var failWrites = false
    private fun readAll() = Properties().apply { if (file.exists()) file.inputStream().use { load(it) } }
    fun getString(key: String, fallback: String?): String? = readAll().getProperty(key) ?: fallback
    fun edit() = Editor()
    inner class Editor {
        private val changes = mutableMapOf<String, String>()
        fun putString(key: String, value: String): Editor { changes[key] = value; return this }
        fun commit(): Boolean {
            if (failWrites) return false
            val all = readAll().apply { changes.forEach { (key, value) -> setProperty(key, value) } }
            FileOutputStream(file).use { all.store(it, null); it.fd.sync() }
            return true
        }
    }
}

internal class MainActivity(private val prefs: ReviewPreferences) {
    val applicationContext = Context()
    var idle = true
    val events = mutableListOf<Pair<String, JSONObject>>()
    fun getSharedPreferences(name: String, mode: Int): ReviewPreferences = prefs
    fun canOfferReview(): Boolean = idle
    fun postHostEvent(name: String, detail: JSONObject) { events += name to detail }
}

private fun storage(prefs: ReviewPreferences) = object : ReviewEligibility.Store {
    override fun read(): String? = prefs.getString(STATE_KEY, null)
    override fun write(value: String): Boolean = prefs.edit().putString(STATE_KEY, value).commit()
}

private fun seedHistory(prefs: ReviewPreferences) {
    var wall = System.currentTimeMillis() - 31L * DAY
    val policy = ReviewEligibility(storage(prefs), { wall }, { 1_000L })
    repeat(15) { day ->
        check(policy.startSession())
        if (day == 0) repeat(10) { check(policy.recordSavedDocument("content://documents/$it")) }
        policy.endSession()
        wall += DAY
    }
}

private fun unclaimed(prefs: ReviewPreferences): Boolean {
    var elapsed = 0L
    val policy = ReviewEligibility(storage(ReviewPreferences(prefs.file)), elapsedMillis = { elapsed })
    policy.startSession()
    elapsed = 60_000L
    return policy.canPrompt(ReviewEligibility.Completion.DRAWING_DONE, true)
}

private class Session(file: File) {
    val prefs = ReviewPreferences(file).also { seedHistory(it) }
    val activity = MainActivity(prefs)
    val manager = ReviewManager().also { ReviewManagerFactory.current = it }
    val controller = RapierReviewPrompt(activity)
    init {
        SystemClock.elapsed = 1_000L
        controller.resume()
        SystemClock.elapsed += 60_000L
    }
    fun finish(token: String): ReviewRequest {
        val before = manager.requests.size
        controller.finished("drawing-done", token)
        check(manager.requests.size == before + 1) { "The eligible completion did not prepare a Play request" }
        return manager.requests.last()
    }
}

fun main(args: Array<String>) {
    val directory = File(args[0]).also { it.mkdirs() }
    var checks = 0
    fun expect(value: Boolean, message: String) { check(value) { message }; checks++ }
    fun session(name: String) = Session(File(directory, "$name.properties"))

    for (afterReply in listOf(false, true)) for (pause in listOf(false, true)) {
        val state = session("cancel-$afterReply-$pause")
        val task = state.finish("old")
        if (afterReply) task.finish()
        if (pause) state.controller.pause() else state.controller.interaction()
        if (!afterReply) task.finish()
        state.controller.launch("old")
        expect(state.manager.launchAttempts == 0 && unclaimed(state.prefs), "A ${if (pause) "pause" else "new interaction"} cancels the completion without consuming the lifetime claim")
    }

    val replacement = session("replacement")
    val old = replacement.finish("old")
    val current = replacement.finish("new")
    old.finish()
    replacement.controller.launch("old")
    expect(replacement.manager.launchAttempts == 0 && replacement.activity.events.isEmpty(), "An old Play reply cannot authorize a replacement completion")
    current.finish()
    replacement.controller.launch("old")
    expect(replacement.manager.launchAttempts == 0, "The current reply does not authorize a different token")
    replacement.controller.launch("new")
    expect(replacement.manager.launchAttempts == 1, "Only the matching current completion can launch")

    for (afterReply in listOf(false, true)) {
        val expired = session("expired-$afterReply")
        val task = expired.finish("old")
        if (afterReply) task.finish()
        SystemClock.elapsed += 5_001L
        if (!afterReply) task.finish()
        expired.controller.launch("old")
        expect(expired.manager.launchAttempts == 0 && unclaimed(expired.prefs), "A completion older than five seconds cannot launch")
    }

    val focus = session("focus")
    focus.finish("ready").finish()
    focus.activity.idle = false
    focus.controller.launch("ready")
    expect(focus.manager.launchAttempts == 0 && unclaimed(focus.prefs), "Losing foreground permission after the page reply refuses launch")

    val early = session("no-info")
    val task = early.finish("ready")
    early.controller.launch("ready")
    expect(early.manager.launchAttempts == 0 && unclaimed(early.prefs), "Preparing a request gives no launch permission or lifetime claim")
    task.finish()
    expect(early.manager.launchAttempts == 0 && unclaimed(early.prefs), "A Play reply still waits for the page's fresh idle confirmation")

    val failure = session("request-failure")
    failure.manager.failRequest = true
    failure.controller.finished("drawing-done", "throw")
    expect(failure.manager.launchAttempts == 0 && unclaimed(failure.prefs), "A thrown Play request does not spend the lifetime claim")
    failure.manager.failRequest = false
    failure.finish("failed").finish(false)
    failure.controller.launch("failed")
    expect(failure.manager.launchAttempts == 0 && unclaimed(failure.prefs), "An unsuccessful asynchronous request does not spend the lifetime claim")
    failure.finish("retry").finish()
    failure.controller.launch("retry")
    expect(failure.manager.launchAttempts == 1, "A later explicit completion can retry a failed request")

    val failedCommit = session("commit-failure")
    failedCommit.finish("failed").finish()
    failedCommit.prefs.failWrites = true
    failedCommit.controller.launch("failed")
    expect(failedCommit.manager.launchAttempts == 0 && unclaimed(failedCommit.prefs), "A failed durable claim cannot enter Play's launch boundary")
    failedCommit.prefs.failWrites = false
    failedCommit.finish("retry").finish()
    failedCommit.controller.launch("retry")
    expect(failedCommit.manager.launchAttempts == 1, "A new completion can proceed once durable storage recovers")

    val launch = session("launch-failure")
    var committedBeforeLaunch = false
    launch.manager.beforeLaunch = { committedBeforeLaunch = !unclaimed(launch.prefs) }
    launch.manager.failLaunch = true
    launch.finish("once").finish()
    launch.controller.launch("once")
    expect(committedBeforeLaunch && launch.manager.launchAttempts == 1, "Reopened disk state forbids another prompt before Play is called")
    launch.controller.launch("once")
    launch.controller.finished("drawing-done", "again")
    expect(launch.manager.launchAttempts == 1 && !unclaimed(launch.prefs), "A launch exception cannot retry the spent invitation")
    val nextManager = ReviewManager().also { ReviewManagerFactory.current = it }
    val next = RapierReviewPrompt(MainActivity(ReviewPreferences(launch.prefs.file)))
    next.resume()
    SystemClock.elapsed += 60_000L
    next.finished("saved-document-left", "replacement-app")
    next.launch("replacement-app")
    expect(nextManager.requests.isEmpty() && nextManager.launchAttempts == 0, "Replacing the controller after launch failure cannot reset the durable claim")

    println("{\"reviewLaunchChecks\":$checks}")
}
