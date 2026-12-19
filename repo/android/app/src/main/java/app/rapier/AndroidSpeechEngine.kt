package app.rapier

import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import java.io.OutputStream
import java.util.Locale
import java.util.concurrent.Executor
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

internal class AndroidSpeechEngine(private val context: Context) : SpeechEngine {
    private val main = Handler(Looper.getMainLooper())

    private fun sameLanguage(a: String, b: String): Boolean {
        val x = Locale.forLanguageTag(a)
        val y = Locale.forLanguageTag(b)
        return x.language == y.language && (x.country.isEmpty() || y.country.isEmpty() || x.country == y.country)
    }

    override fun check(language: String, answer: (Words) -> Unit) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) { answer(Words.OLD_ANDROID); return }
        if (!SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) { answer(Words.NO_RECOGNIZER); return }
        val recognizer = try { SpeechRecognizer.createOnDeviceSpeechRecognizer(context) } catch (_: Throwable) { answer(Words.NO_RECOGNIZER); return }
        val done = java.util.concurrent.atomic.AtomicBoolean(false)
        var timeout: Runnable? = null
        fun finish(words: Words) {
            if (done.compareAndSet(false, true)) {
                timeout?.let(main::removeCallbacks)
                try { recognizer.destroy() } catch (_: Throwable) {}
                answer(words)
            }
        }
        val scheduled = Runnable { finish(Words.NO_RECOGNIZER) }
        timeout = scheduled
        main.postDelayed(scheduled, CHECK_MS)
        try {
            recognizer.checkRecognitionSupport(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(RecognizerIntent.EXTRA_LANGUAGE, language),
                Executor { job -> main.post(job) }, object : RecognitionSupportCallback {
                    override fun onSupportResult(support: RecognitionSupport) {
                        finish(if (support.installedOnDeviceLanguages.any { sameLanguage(it, language) }) Words.LIVE else Words.NO_PACK)
                    }
                    override fun onError(error: Int) = finish(Words.NO_RECOGNIZER)
                })
        } catch (_: Throwable) { finish(Words.NO_RECOGNIZER) }
    }

    override fun start(language: String, feed: SpeechFeed, callback: SpeechCallback): SpeechSession {
        var recognizer: SpeechRecognizer? = null
        var pipe: Array<ParcelFileDescriptor>? = null
        var sink: PipeSink? = null
        val over = AtomicBoolean(false)
        fun cleanup() {
            try { recognizer?.destroy() } catch (_: Throwable) {}
            try { pipe?.getOrNull(0)?.close() } catch (_: Throwable) {}
            try { pipe?.getOrNull(1)?.close() } catch (_: Throwable) {}
            sink?.close()
        }
        fun end(error: Int?) {
            if (!over.compareAndSet(false, true)) return
            feed.detach()
            cleanup()
            callback.finished(error)
        }
        return try {
            val rec = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
            recognizer = rec
            val fds = ParcelFileDescriptor.createPipe()
            pipe = fds
            val pipeSink = PipeSink(ParcelFileDescriptor.AutoCloseOutputStream(fds[1]))
            sink = pipeSink
            fun words(results: Bundle?) = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()
            rec.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
                override fun onPartialResults(partialResults: Bundle?) { words(partialResults).let { if (it.isNotEmpty()) callback.partial(it) } }
                override fun onSegmentResults(segmentResults: Bundle) { words(segmentResults).let { if (it.isNotEmpty()) callback.settled(it) } }
                override fun onEndOfSegmentedSession() = end(null)
                override fun onResults(results: Bundle?) { words(results).let { if (it.isNotEmpty()) callback.settled(it) }; end(null) }
                override fun onError(error: Int) = end(error)
            })
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                .putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, true)
                .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, fds[0])
                .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
                .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
                .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, SpeechFeed.SAMPLE_RATE)
            feed.attach(pipeSink)
            rec.startListening(intent)
            object : SpeechSession {
                override fun stop() { try { rec.stopListening() } catch (_: Throwable) {} }
                override fun cancel() {
                    try { rec.cancel() } catch (_: Throwable) {}
                    if (over.compareAndSet(false, true)) {
                        feed.detach()
                        cleanup()
                    }
                }
            }
        } catch (_: Throwable) {
            over.set(true)
            feed.detach()
            cleanup()
            main.post { callback.finished(SpeechRecognizer.ERROR_CLIENT) }
            object : SpeechSession {
                override fun stop() {}
                override fun cancel() {}
            }
        }
    }

    internal class PipeSink(private val out: OutputStream) : SpeechFeed.Sink {
        private val queued = AtomicInteger()
        private val closed = AtomicBoolean(false)
        private val queue = LinkedBlockingQueue<ByteArray>()
        private val worker = Thread({
            try {
                while (!closed.get()) {
                    val copy = queue.take()
                    try {
                        if (!closed.get()) out.write(copy)
                    } finally {
                        queued.addAndGet(-copy.size)
                    }
                }
            } catch (_: Throwable) {
            } finally {
                closed.set(true)
                queue.clear()
                queued.set(0)
                try { out.close() } catch (_: Throwable) {}
            }
        }, "RapierVoicePipe").apply { isDaemon = true; start() }

        override fun write(bytes: ByteArray, offset: Int, length: Int): Boolean {
            if (closed.get()) return false
            if (queued.get() > SpeechFeed.BYTES_PER_SECOND * 10) return true
            val copy = bytes.copyOfRange(offset, offset + length)
            queued.addAndGet(length)
            if (closed.get() || !queue.offer(copy)) {
                queued.addAndGet(-length)
                return false
            }
            return true
        }

        override fun close() {
            if (!closed.compareAndSet(false, true)) return
            queue.clear()
            queued.set(0)
            worker.interrupt()
            try { out.close() } catch (_: Throwable) {}
        }
    }

    private companion object {
        const val CHECK_MS = 4000L
    }
}

internal object MainLater : Later {
    private val main = Handler(Looper.getMainLooper())
    override fun after(milliseconds: Long, job: Runnable): () -> Unit { main.postDelayed(job, milliseconds); return { main.removeCallbacks(job) } }
}
