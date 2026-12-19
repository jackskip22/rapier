package app.rapier

import android.content.Context
import android.os.SystemClock
import com.google.android.play.core.review.ReviewInfo
import com.google.android.play.core.review.ReviewManagerFactory
import org.json.JSONObject

internal class RapierReviewPrompt(private val activity: MainActivity) {
    private val prefs = activity.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
    private val eligibility = ReviewEligibility(object : ReviewEligibility.Store {
        override fun read(): String? = prefs.getString("play_review_prompt", null)
        override fun write(value: String): Boolean = prefs.edit().putString("play_review_prompt", value).commit()
    }, elapsedMillis = SystemClock::elapsedRealtime)
    private val manager by lazy { ReviewManagerFactory.create(activity.applicationContext) }
    private var generation = 0L
    private var pending: Pending? = null
    private data class Pending(
        val token: String,
        val completion: ReviewEligibility.Completion,
        val at: Long,
        val generation: Long,
        var info: ReviewInfo? = null,
    )

    fun resume() { eligibility.startSession() }
    fun pause() { cancel(); eligibility.endSession() }
    fun interaction() { cancel(); eligibility.recordUse() }
    fun savedDocument(identity: String): Boolean = eligibility.recordSavedDocument(identity)

    fun cancel() { generation++; pending = null }

    fun finished(kind: String, token: String) {
        cancel()
        val completion = when (kind) {
            "drawing-done" -> ReviewEligibility.Completion.DRAWING_DONE
            "saved-document-left" -> ReviewEligibility.Completion.SAVED_DOCUMENT_LEFT
            else -> return
        }
        if (!eligibility.canPrompt(completion, activity.canOfferReview())) return
        val request = Pending(token, completion, SystemClock.elapsedRealtime(), generation)
        pending = request
        try {
            manager.requestReviewFlow().addOnCompleteListener(activity) { task ->
                if (!current(request)) return@addOnCompleteListener
                if (!task.isSuccessful) { cancel(); return@addOnCompleteListener }
                request.info = task.result
                activity.postHostEvent("review.ready", JSONObject().put("token", token))
            }
        } catch (_: Exception) { if (pending === request) cancel() }
    }

    fun launch(token: String) {
        val request = pending ?: return
        if (request.token != token) return
        val info = request.info ?: return
        if (!current(request)) { cancel(); return }
        if (!eligibility.claimPrompt(request.completion, activity.canOfferReview())) { cancel(); return }
        cancel()
        try { manager.launchReviewFlow(activity, info) } catch (_: Exception) {}
    }

    private fun current(request: Pending): Boolean = pending === request &&
        request.generation == generation && SystemClock.elapsedRealtime() - request.at in 0L..5_000L &&
        activity.canOfferReview()
}
