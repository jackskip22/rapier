package app.rapier

import java.util.concurrent.ExecutionException
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NativeOperationsTest {
    private val sent = mutableListOf<Pair<String, JSONObject>>()
    private val timers = mutableListOf<Pair<Long, () -> Unit>>()
    private var next = 0
    private val operations = NativeOperations(
        send = { event, detail -> sent += event to detail },
        schedule = { ms, run -> timers += ms to run },
        mintId = { "call-" + (++next) },
    )

    private fun list(vararg names: String) = operations.listed(JSONObject().put("tools",
        JSONArray(names.map { JSONObject().put("name", it).put("title", it).put("inputSchema", JSONObject().put("type", "object")) })))

    private fun refusal(future: java.util.concurrent.CompletableFuture<JSONObject>): String = try {
        future.get(); fail("expected a refusal"); ""
    } catch (error: ExecutionException) { (error.cause as NativeOperations.Refused).reason }

    @Test fun aListedToolRunsOnceAndAnswersByItsId() {
        list("read", "edit")
        val reply = operations.call("read", JSONObject().put("lines", JSONArray(listOf(1, 3))))
        assertEquals("operations.call", sent.single().first)
        val call = sent.single().second
        assertEquals(listOf("call-1", "read"), listOf(call.getString("callId"), call.getString("name")))
        assertEquals("[1,3]", call.getJSONObject("arguments").getJSONArray("lines").toString())
        assertTrue(operations.result(JSONObject().put("callId", "call-1").put("ok", true).put("result", JSONObject().put("text", "# Notes"))))
        assertEquals("# Notes", reply.get().getString("text"))
        assertFalse("a repeated answer finds nothing waiting", operations.result(JSONObject().put("callId", "call-1").put("ok", true)))
        assertEquals(0, operations.waiting())
    }

    @Test fun refusalsAreNamed() {
        list("read")
        assertEquals("unknown_tool", refusal(operations.call("delete_everything", JSONObject())))
        assertTrue("an unknown tool never reaches the page", sent.isEmpty())
        val reply = operations.call("read", JSONObject())
        operations.result(JSONObject().put("callId", "call-1").put("ok", false).put("error", "invalid_arguments"))
        assertEquals("invalid_arguments", refusal(reply))
        assertFalse(operations.result(JSONObject().put("callId", "never-minted").put("ok", true)))
    }

    @Test fun aTimeoutOrAGonePageEndsWhatIsWaiting() {
        list("read", "show")
        val slow = operations.call("read", JSONObject(), timeoutMs = 5000)
        assertEquals(5000L, timers.single().first)
        timers.single().second()
        assertEquals("timeout", refusal(slow))
        assertFalse("a late answer finds nothing waiting", operations.result(JSONObject().put("callId", "call-1").put("ok", true)))
        val first = operations.call("read", JSONObject())
        val second = operations.call("show", JSONObject())
        operations.pageGone()
        assertEquals(listOf("page_gone", "page_gone"), listOf(refusal(first), refusal(second)))
        assertTrue("a reloaded page lists its tools again", operations.tools().isEmpty())
        assertEquals("unknown_tool", refusal(operations.call("read", JSONObject())))
    }

    @Test fun onlyPlainNamesAreListed() {
        operations.listed(JSONObject().put("tools", JSONArray(listOf(JSONObject().put("name", "read"), JSONObject().put("name", "Read Me"),
            JSONObject().put("name", ""), "not a tool"))))
        assertEquals(listOf("read"), operations.tools().map { it.getString("name") })
    }
}
