package com.google.android.play.core.review

import android.content.Context
import app.rapier.MainActivity

internal class ReviewInfo

internal class ReviewRequest {
    private var complete: ((ReviewRequest) -> Unit)? = null
    var isSuccessful = false
        private set
    val result: ReviewInfo get() = if (isSuccessful) ReviewInfo() else error("request failed")
    fun addOnCompleteListener(activity: MainActivity, listener: (ReviewRequest) -> Unit): ReviewRequest {
        complete = listener
        return this
    }
    fun finish(success: Boolean = true) { isSuccessful = success; complete?.invoke(this) }
}

internal class ReviewManager {
    val requests = mutableListOf<ReviewRequest>()
    var failRequest = false
    var failLaunch = false
    var launchAttempts = 0
    var beforeLaunch: () -> Unit = {}
    fun requestReviewFlow(): ReviewRequest {
        if (failRequest) throw IllegalStateException("Play unavailable")
        return ReviewRequest().also { requests += it }
    }
    fun launchReviewFlow(activity: MainActivity, info: ReviewInfo) {
        launchAttempts++
        beforeLaunch()
        if (failLaunch) throw IllegalStateException("Play interrupted")
    }
}

internal object ReviewManagerFactory {
    lateinit var current: ReviewManager
    fun create(context: Context): ReviewManager = current
}
