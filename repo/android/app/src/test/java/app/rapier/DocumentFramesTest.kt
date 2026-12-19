package app.rapier

import java.io.ByteArrayOutputStream
import java.io.File
import java.lang.management.ManagementFactory
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.Assume.assumeNotNull
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import android.app.Application

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class DocumentFramesTest {
    private val generation = NativeDocumentFrames.generation()
    private fun frame(bytes: ByteArray, sequence: Int = 0, binary: Boolean = true): NativeFrame {
        val header = JSONObject().put("v", 1).put("op", "transfer.chunk").put("requestId", "frame-test")
            .put("generation", generation).put("meta", JSONObject().put("requestId", "frame-test").put("sequence", sequence))
        return if (binary) {
            val wire = NativeTransport.frame(header.toString(), bytes)
            openNativeFrame(wire, null, NativeDocumentFrames.CHUNK)!!.also {
                assertSame("binary admission keeps a range of the original frame", wire, it.bytes)
            }
        } else openNativeFrame(null, header.put("bytes", NativeTransport.textForm(bytes)).toString(), NativeDocumentFrames.CHUNK)!!
    }
    private fun append(sink: DocumentTransferSink, frame: NativeFrame) =
        sink.append(frame.meta.getString("requestId"), frame.generation, frame.meta.getInt("sequence"), frame.bytes, frame.from, frame.to)

    @Test fun binaryAndFallbackPreserveSeveralChunksAndTheirDigest() {
        val bytes = ByteArray(NativeDocumentFrames.CHUNK * 2 + 17) { (it * 31).toByte() }
        for (binary in listOf(true, false)) {
            val output = ByteArrayOutputStream()
            val sink = DocumentTransferSink("frame-test", generation, bytes.size.toLong(), output)
            bytes.asList().chunked(NativeDocumentFrames.CHUNK).forEachIndexed { sequence, part ->
                append(sink, frame(part.toByteArray(), sequence, binary))
            }
            assertArrayEquals(bytes, output.toByteArray())
            assertEquals(MessageDigest.getInstance("SHA-256").digest(bytes).toHex(), sink.digestHex())
        }
    }

    @Test fun malformedBinaryAndTextFramesAreRejectedBeforeTheSink() {
        val valid = NativeTransport.frame("""{"v":1,"op":"transfer.chunk","requestId":"x"}""", byteArrayOf(1))
        for (size in 0..7) assertNull(openNativeFrame(valid.copyOf(size), null))
        assertNull(openNativeFrame(valid.copyOf(12), null))
        assertNull(openNativeFrame(valid.clone().also { it[0] = 0 }, null))
        assertNull(openNativeFrame(valid.clone().also { it[7] = 0x7f }, null))
        assertNull(openNativeFrame(valid.clone().also { it[8] = 0xff.toByte() }, null))
        assertNull(openNativeFrame(NativeTransport.frame("{broken", byteArrayOf()), null))
        assertNull(openNativeFrame(null, """{"v":1,"op":"transfer.chunk","bytes":"!"}"""))
        assertNull(openNativeFrame(null, """{"v":2,"op":"transfer.chunk","bytes":""}"""))
        assertNull(openNativeFrame(null, """{"v":1,"op":"transfer.chunk","bytes":"AQID"}""", 2))
    }

    @Test fun staleDuplicateAndOversizeChunksCannotChangeAcceptedBytes() {
        val output = ByteArrayOutputStream()
        val sink = DocumentTransferSink("frame-test", generation, 3, output)
        val first = frame(byteArrayOf(1, 2))
        append(sink, first)
        assertThrows(IllegalArgumentException::class.java) { append(sink, first) }
        assertThrows(NativeFrameRefused::class.java) {
            sink.append("frame-test", NativeDocumentFrames.generation(), 1, byteArrayOf(3), 0, 1)
        }
        assertThrows(IllegalArgumentException::class.java) { append(sink, frame(byteArrayOf(3, 4), 1)) }
        assertArrayEquals(byteArrayOf(1, 2), output.toByteArray())
        append(sink, frame(byteArrayOf(3), 1))
        assertArrayEquals(byteArrayOf(1, 2, 3), output.toByteArray())
    }

    @Test fun measuredBinaryAndFallbackTransferPreserveTheFixture() {
        val path = System.getenv("RAPIER_ANDROID_MEMORY_FIXTURE")
        assumeNotNull(path)
        val fixture = File(path!!)
        fun hash(file: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val bytes = ByteArray(8192)
                while (true) {
                    val count = input.read(bytes)
                    if (count < 0) break
                    digest.update(bytes, 0, count)
                }
            }
            return digest.digest().toHex()
        }
        val expected = hash(fixture)
        val allocator = ManagementFactory.getThreadMXBean() as com.sun.management.ThreadMXBean
        allocator.isThreadAllocatedMemoryEnabled = true
        val heap = ManagementFactory.getMemoryMXBean()
        val threadId = Thread.currentThread().id
        for (binary in listOf(true, false)) {
            val stage = Files.createTempFile("rapier-frames", ".part").toFile()
            try {
                val header = JSONObject().put("v", 1).put("op", "transfer.chunk").put("requestId", "frame-test")
                    .put("generation", generation).put("meta", JSONObject().put("requestId", "frame-test"))
                System.gc()
                val initial = heap.heapMemoryUsage.used
                val peak = AtomicLong(initial)
                val sampling = AtomicBoolean(true)
                val sampler = Thread {
                    while (sampling.get()) {
                        peak.accumulateAndGet(heap.heapMemoryUsage.used, ::maxOf)
                        Thread.sleep(1)
                    }
                }.apply { isDaemon = true; start() }
                val before = allocator.getThreadAllocatedBytes(threadId)
                var chunks = 0
                try {
                    stage.outputStream().buffered().use { output ->
                        val sink = DocumentTransferSink("frame-test", generation, fixture.length(), output)
                        fixture.inputStream().use { input ->
                            val bytes = ByteArray(NativeDocumentFrames.CHUNK)
                            while (true) {
                                val count = input.read(bytes)
                                if (count < 0) break
                                header.getJSONObject("meta").put("sequence", chunks++)
                                val frame = if (binary) openNativeFrame(NativeTransport.frame(header.toString(), bytes, 0, count), null, NativeDocumentFrames.CHUNK)
                                    else openNativeFrame(null, JSONObject(header.toString())
                                        .put("bytes", NativeTransport.textForm(bytes.copyOf(count))).toString(), NativeDocumentFrames.CHUNK)
                                append(sink, requireNotNull(frame))
                            }
                        }
                        assertEquals(expected, sink.digestHex())
                        assertEquals(fixture.length(), sink.received)
                    }
                } finally {
                    peak.accumulateAndGet(heap.heapMemoryUsage.used, ::maxOf)
                    sampling.set(false)
                    sampler.join()
                }
                val allocated = allocator.getThreadAllocatedBytes(threadId) - before
                assertEquals(expected, hash(stage))
                println("RAPIER_TRANSFER_MEMORY " + JSONObject().put("fixture", fixture.name)
                    .put("lane", if (binary) "binary" else "base64").put("sourceBytes", fixture.length())
                    .put("sourceSha256", expected).put("chunks", chunks).put("allocatedBytes", allocated)
                    .put("initialHeapBytes", initial).put("observedPeakHeapBytes", peak.get())
                    .put("observedHeapIncreaseBytes", peak.get() - initial))
            } finally {
                assertTrue(stage.delete())
            }
        }
    }
}
