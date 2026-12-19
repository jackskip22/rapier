package app.rapier

import java.io.ByteArrayInputStream
import java.io.InputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Test

class ProviderIOTest {
    @Test fun aProviderIgnoringInterruptsCannotHoldTheIntakeQueueOrGrowThreads() {
        val release = CountDownLatch(1)
        ProviderIO(50, 1).use { provider ->
            val start = System.nanoTime()
            try { provider.call { while (release.count > 0) try { release.await() } catch (_: InterruptedException) {}; true }; fail() }
            catch (_: ProviderUnavailableException) {}
            assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start) < 2_000)
            try { provider.call { true }; fail() } catch (_: ProviderUnavailableException) {}
            release.countDown()
        }
    }
    @Test fun exactBytesAndLateOpenCleanup() {
        ProviderIO(50, 2).use { provider ->
            val bytes = ByteArray(100_003) { (it * 193).toByte() }
            assertArrayEquals(bytes, provider.input { ByteArrayInputStream(bytes) }!!.use { it.readBytes() })
            val release = CountDownLatch(1); val closed = CountDownLatch(1)
            try { provider.input {
                while (release.count > 0) try { release.await() } catch (_: InterruptedException) {}
                object : InputStream() { override fun read() = -1; override fun close() { closed.countDown() } }
            }; fail() } catch (_: ProviderUnavailableException) {}
            release.countDown(); assertTrue(closed.await(2, TimeUnit.SECONDS))
        }
    }
}
