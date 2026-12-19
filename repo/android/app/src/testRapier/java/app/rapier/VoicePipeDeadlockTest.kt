package app.rapier

import java.io.IOException
import java.io.OutputStream
import java.nio.channels.Channels
import java.nio.channels.Pipe
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VoicePipeDeadlockTest {
    @Test fun closingStalledKernelPipeUnblocksSharedWriterForNextSession() {
        val stalled = Pipe.open()
        try {
            val first = AndroidSpeechEngine.PipeSink(Channels.newOutputStream(stalled.sink()))
            val chunk = ByteArray(32_768)
            repeat(8) { assertTrue(first.write(chunk, 0, chunk.size)) }
            Thread.sleep(80)

            first.close()

            val nextWrote = CountDownLatch(1)
            val second = AndroidSpeechEngine.PipeSink(object : OutputStream() {
                override fun write(b: Int) = Unit
                override fun write(b: ByteArray, off: Int, len: Int) { nextWrote.countDown() }
            })
            assertTrue(second.write(ByteArray(640), 0, 640))
            assertTrue("later PipeSink session must write without blocking on stalled pipe", nextWrote.await(1, TimeUnit.SECONDS))
            second.close()
        } finally {
            try { stalled.source().close() } catch (_: IOException) {}
            try { stalled.sink().close() } catch (_: IOException) {}
        }
    }

    @Test fun voiceCaptureRecoversCleanlyWhenEngineStartReportsClientFailure() {
        val events = mutableListOf<JSONObject>()
        val scheduled = ArrayDeque<Runnable>()
        val later = object : Later {
            override fun after(milliseconds: Long, job: Runnable): () -> Unit {
                scheduled.addLast(job)
                return { scheduled.remove(job) }
            }
        }
        var attempts = 0
        val engine = object : SpeechEngine {
            override fun check(language: String, answer: (Words) -> Unit) = answer(Words.LIVE)
            override fun start(language: String, feed: SpeechFeed, callback: SpeechCallback): SpeechSession {
                attempts++
                if (attempts == 1) {
                    scheduled.addLast(Runnable { callback.finished(5) })
                    return object : SpeechSession {
                        override fun stop() = Unit
                        override fun cancel() = Unit
                    }
                }
                feed.attach(object : SpeechFeed.Sink {
                    override fun write(bytes: ByteArray, offset: Int, length: Int) = true
                    override fun close() = Unit
                })
                return object : SpeechSession {
                    override fun stop() = callback.finished(null)
                    override fun cancel() = Unit
                }
            }
        }

        val feed = SpeechFeed()
        val capture = VoiceCapture(engine, { events.add(it) }, later, feed)
        var outcome: Words? = null
        capture.begin("en-US", microphone = true) { outcome = it }
        assertEquals(Words.LIVE, outcome)
        assertFalse(feed.attached)

        while (scheduled.isNotEmpty()) scheduled.removeFirst().run()
        assertEquals(2, attempts)
        assertTrue(feed.attached)
        capture.end(silent = true)
        assertFalse(feed.attached)
    }
}
