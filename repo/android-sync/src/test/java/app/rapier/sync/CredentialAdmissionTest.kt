package app.rapier.sync

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import org.junit.Assert.*
import org.junit.Test

class CredentialAdmissionTest {
    private fun blocked(factory: (CredentialSlot, AtomicInteger) -> (() -> Unit)) {
        val entitled = AtomicBoolean(true); val entered = CountDownLatch(1)
        val reads = AtomicInteger(); val writes = AtomicInteger(); val requests = AtomicInteger()
        val slot = object : CredentialSlot {
            override val monitor = Any()
            override fun read(): ByteArray? { reads.incrementAndGet(); return null }
            override fun write(bytes: ByteArray) { writes.incrementAndGet() }
            override fun remove() { error("No cleanup is needed before a grant is read") }
        }
        val action = factory(slot, requests)
        val failure = AtomicReference<Throwable?>()
        val worker = Thread {
            try {
                CredentialAdmission.withAdmission({
                    if (!entitled.get()) throw Refusal("PRO_REQUIRED", "fixture revoked")
                    entered.countDown()
                }, action)
            } catch (error: Throwable) { failure.set(error) }
        }
        synchronized(slot.monitor) {
            worker.start()
            assertTrue(entered.await(5, TimeUnit.SECONDS))
            entitled.set(false)
        }
        worker.join(5000)
        assertFalse(worker.isAlive)
        assertEquals("PRO_REQUIRED", (failure.get() as? Refusal)?.code)
        assertEquals(0, reads.get()); assertEquals(0, writes.get()); assertEquals(0, requests.get())
    }

    @Test fun providerAccountRechecksAfterItsSlotLock() = blocked { slot, requests ->
        val owner = DropboxAccount("1".repeat(32), slot, object : ProviderOAuth {
            override fun token(form: String): ByteArray { requests.incrementAndGet(); error("unexpected refresh") }
            override fun revoke(access: String) { error("unexpected revocation") }
        })
        val action: () -> Unit = { owner.bearer(DropboxDestination("2".repeat(32), "dbid:fixture", "id:folder", "1".repeat(32))); Unit }
        action
    }

    @Test fun cloudflareAccountRechecksAfterItsSlotLock() = blocked { slot, requests ->
        val owner = CloudflareAccount(slot, CloudflareTokenPost { _, _ -> requests.incrementAndGet(); error("unexpected refresh") })
        val action: () -> Unit = { owner.bearer(R2Destination("2".repeat(32), "3".repeat(32), "bucket", "1".repeat(32))); Unit }
        action
    }

    @Test fun workspaceAccountRechecksAfterItsSlotLock() = blocked { slot, requests ->
        val exchange = object : Exchange {
            override fun abort() {}
            override fun send(request: Exchange.Request, sink: java.io.OutputStream, maxBytes: Long): Exchange.Response {
                requests.incrementAndGet(); error("unexpected refresh")
            }
        }
        val owner = AccessAccount(slot, exchange, AccessProtocol.REDIRECT, qualified = true)
        val action: () -> Unit = { owner.bearer("https://fixture.workers.dev"); Unit }
        action
    }
}
