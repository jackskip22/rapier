package app.rapier.sync

import java.io.OutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CloudflarePlainStoreTest {
    private val workspace = "11111111-2222-3333-4444-555555555555"

    private class Fake(val workspace: String, val reply: (Exchange.Request) -> Triple<Int, Map<String, String>, ByteArray>) : Exchange {
        val sent = mutableListOf<Exchange.Request>()
        override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
            sent += request
            val (status, headers, body) = reply(request)
            sink.write(body)
            return Exchange.Response(status, mapOf("X-Rapier-Workspace" to workspace) + headers, body.size.toLong())
        }
        override fun abort() {}
    }

    private val resource = "https://rapier-sync.test-${System.nanoTime()}.workers.dev"
    private fun store(exchange: Exchange) = CloudflarePlainStore(resource, "Notes", workspace, { "token" }, exchange)

    @Test fun theDailyAllowanceIsHeldUntilItResetsWithoutAskingAgain() {
        val exchange = Fake(workspace) { Triple(429, mapOf("Retry-After" to "3600"), """{"error":"daily_allowance_reached"}""".toByteArray()) }
        val store = store(exchange)
        val first = try { store.get("notes", "A.md"); null } catch (error: Refusal) { error }
        assertEquals("DAILY_LIMIT", first?.code)
        val asked = exchange.sent.size
        val second = try { store.get("notes", "B.md"); null } catch (error: Refusal) { error }
        assertEquals("DAILY_LIMIT", second?.code)
        assertEquals("a held allowance sends nothing", asked, exchange.sent.size)
    }

    @Test fun cloudflaresOwnDailyLimitIsTheSameHold() {
        val exchange = Fake(workspace) { Triple(429, emptyMap(), "error code: 1027".toByteArray()) }
        val error = try { store(exchange).get("notes", "A.md"); null } catch (error: Refusal) { error }
        assertEquals("DAILY_LIMIT", error?.code)
    }

    @Test fun aBusyAnswerIsNotTheDailyLimit() {
        val exchange = Fake(workspace) { Triple(429, emptyMap(), "{}".toByteArray()) }
        val store = store(exchange)
        assertEquals("RATE", (try { store.get("notes", "A.md"); null } catch (error: Refusal) { error })?.code)
        assertEquals("a busy answer holds nothing", 2, run { try { store.get("notes", "B.md") } catch (_: Refusal) {}; exchange.sent.size })
    }

    @Test fun aCodeFileMayBeAsLargeAsTheWorkerKeepsIt() {
        val big = ByteArray(3 * 1024 * 1024) { 'x'.code.toByte() }
        val exchange = Fake(workspace) { Triple(200, mapOf("ETag" to "\"abc\""), big) }
        val read = store(exchange).get("notes", "Script.js")
        assertEquals(big.size, read?.bytes?.size)
        val note = try { store(Fake(workspace) { Triple(200, mapOf("ETag" to "\"abc\""), big) }).get("notes", "Big.md"); null } catch (error: Refusal) { error }
        assertTrue("a Markdown note keeps the 2 MiB cap", note != null)
    }

    @Test fun workersDevIsToldWhoAsks() {
        val exchange = Fake(workspace) { Triple(404, emptyMap(), ByteArray(0)) }
        store(exchange).get("notes", "A.md")
        val agent = exchange.sent.single().headers.firstOrNull { it.first.equals("User-Agent", true) }?.second
        assertTrue("User-Agent was $agent", agent?.startsWith("Rapier-Sync-Android/") == true)
        assertFalse(agent!!.contains(" "))
    }
}
