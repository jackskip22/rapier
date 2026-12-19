package app.rapier

import org.json.JSONObject

internal interface SpeechSession {
    fun stop()
    fun cancel()
}

internal interface SpeechCallback {
    fun partial(text: String)
    fun settled(text: String)
    fun finished(error: Int?)
}

internal interface SpeechEngine {
    fun check(language: String, answer: (Words) -> Unit)
    fun start(language: String, feed: SpeechFeed, callback: SpeechCallback): SpeechSession
}

internal enum class Words(val why: String) {
    LIVE(""), OLD_ANDROID("android"), NO_RECOGNIZER("recognizer"), NO_PACK("language"), NO_MICROPHONE("permission")
}

internal interface Later { fun after(milliseconds: Long, job: Runnable): () -> Unit }

internal class VoiceCapture(
    private val engine: SpeechEngine,
    private val tell: (JSONObject) -> Unit,
    private val later: Later,
    private val feed: SpeechFeed = SpeechFeed(),
) {
    private var language = ""
    private var active = false
    private var paused = false
    private var ending = false
    private var current: Any? = null
    private var session: SpeechSession? = null
    private var cancelRestart: (() -> Unit)? = null
    private var cancelSettle: (() -> Unit)? = null
    private var failures = 0
    private var generation = 0

    val running: Boolean get() = active

    fun begin(lang: String, microphone: Boolean, answer: (Words) -> Unit) {
        end(silent = true)
        if (!microphone) { answer(Words.NO_MICROPHONE); return }
        language = lang.ifBlank { "en-US" }
        val mine = ++generation
        engine.check(language) { words ->
            if (mine != generation) return@check
            if (words == Words.LIVE) { active = true; paused = false; ending = false; failures = 0; open() }
            answer(words)
        }
    }

    fun pcm(bytes: ByteArray) {
        if (active && !paused) feed.push(bytes)
    }

    fun pause(on: Boolean) {
        if (!active || paused == on) return
        paused = on
        if (on) { cancelRestart?.invoke(); cancelRestart = null; feed.detach(); session?.stop() }
        else if (session == null) open()
    }

    fun end(silent: Boolean = false) {
        generation++
        cancelRestart?.invoke(); cancelRestart = null
        val open = session
        val wasActive = active
        active = false; paused = false
        if (!wasActive || open == null || silent) {
            current = null; session = null; ending = false
            cancelSettle?.invoke(); cancelSettle = null
            open?.cancel(); feed.detach()
            if (!silent) tell(ended())
            return
        }
        ending = true
        feed.detach()
        open.stop()
        cancelSettle = later.after(SETTLE_MS) { cancelSettle = null; if (session === open) conclude() }
    }

    private fun conclude() {
        val open = session
        current = null; session = null; ending = false
        open?.cancel()
        tell(ended())
    }

    private fun open() {
        if (!active || paused || session != null) return
        val token = Any()
        current = token
        val started = generation
        val callback = object : SpeechCallback {
            private fun time() = maxOf(0L, feed.clockMs - LEAD_MS)
            override fun partial(text: String) {
                if (current !== token) return
                tell(JSONObject().put("type", "partial").put("text", text).put("ms", time()))
            }
            override fun settled(text: String) {
                if (current !== token) return
                failures = 0
                tell(JSONObject().put("type", "final").put("text", text).put("ms", time()))
            }
            override fun finished(error: Int?) {
                if (current !== token) return
                current = null; session = null
                if (ending) { cancelSettle?.invoke(); cancelSettle = null; ending = false; tell(ended()); return }
                if (started != generation || !active) return
                if (error != null && error !in QUIET) failures++
                if (error != null && error in FATAL || failures > MAX_FAILURES) {
                    active = false; feed.detach()
                    tell(JSONObject().put("type", "stopped").put("why", when (error) {
                        9 -> Words.NO_MICROPHONE.why
                        12, 13 -> Words.NO_PACK.why
                        else -> "recognizer"
                    }))
                    return
                }
                if (!paused) cancelRestart = later.after(if (error == 8 || error == 10) BUSY_MS else AGAIN_MS) { cancelRestart = null; open() }
            }
        }
        session = engine.start(language, feed, callback)
    }

    private fun ended() = JSONObject().put("type", "ended")

    fun release() = end(silent = true)

    companion object {
        private val QUIET = setOf(6, 7)
        private val FATAL = setOf(9, 12, 13)
        private const val MAX_FAILURES = 6
        private const val AGAIN_MS = 120L
        private const val BUSY_MS = 700L
        private const val SETTLE_MS = 2500L
        private const val LEAD_MS = 1000L
    }
}
