package app.rapier

import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class AgentFunctionsTest {
    private val sent = mutableListOf<JSONObject>()
    private val operations = NativeOperations(
        send = { _, detail -> sent += detail },
        schedule = { _, _ -> },
        mintId = { "call-1" },
    )

    @After fun clear() { AgentFunctions.operations = null }

    private fun list() = operations.listed(JSONObject().put("tools", JSONArray().put(
        JSONObject().put("name", "read").put("title", "Read").put("description", "d")
            .put("inputSchema", JSONObject().put("type", "object")).put("secret", "left out"))))

    @Test fun noPageMeansNoToolsAndANamedError() {
        assertEquals(0, JSONObject(AgentFunctions.listTools()).getJSONArray("tools").length())
        val reply = JSONObject(AgentFunctions.callTool("read", "{}"))
        assertFalse(reply.getBoolean("ok")); assertEquals("no_page", reply.getString("error"))
    }

    @Test fun theListIsThePagesListWithOnlyTheDeclaredKeys() {
        list(); AgentFunctions.operations = operations
        val tool = JSONObject(AgentFunctions.listTools()).getJSONArray("tools").getJSONObject(0)
        assertEquals("read", tool.getString("name"))
        assertTrue(tool.has("inputSchema")); assertFalse(tool.has("secret"))
    }

    @Test fun aCallReturnsThePagesAnswer() {
        list(); AgentFunctions.operations = operations
        val done = Thread { Thread.sleep(100); operations.result(JSONObject().put("callId", "call-1").put("ok", true).put("result", JSONObject().put("text", "hi"))) }
        done.start()
        val reply = JSONObject(AgentFunctions.callTool("read", """{"lines":[1,2]}""", 5_000))
        assertTrue(reply.getBoolean("ok")); assertEquals("hi", reply.getJSONObject("result").getString("text"))
        assertEquals("[1,2]", sent.single().getJSONObject("arguments").getJSONArray("lines").toString())
    }

    @Test fun badInputAndRefusalsAreNamed() {
        list(); AgentFunctions.operations = operations
        assertEquals("invalid_arguments", JSONObject(AgentFunctions.callTool("read", "[1")).getString("error"))
        assertEquals("unknown_tool", JSONObject(AgentFunctions.callTool("delete_all", "{}")).getString("error"))
        assertTrue("neither reached the page", sent.isEmpty())
        val done = Thread { Thread.sleep(100); operations.result(JSONObject().put("callId", "call-1").put("ok", false).put("error", "revision_moved")) }
        done.start()
        assertEquals("revision_moved", JSONObject(AgentFunctions.callTool("read", "{}", 5_000)).getString("error"))
    }

    @Test fun aGonePageEndsAWaitingCall() {
        list(); AgentFunctions.operations = operations
        Thread { Thread.sleep(100); operations.pageGone() }.start()
        assertEquals("page_gone", JSONObject(AgentFunctions.callTool("read", "{}", 5_000)).getString("error"))
    }

    @Test fun theTwoFunctionsAndNoOther() {
        list(); AgentFunctions.operations = operations
        assertEquals("read", JSONObject(AgentFunctions.execute(AgentFunctions.LIST_TOOLS, null, null)!!).getJSONArray("tools").getJSONObject(0).getString("name"))
        assertEquals(null, AgentFunctions.execute("app.rapier.AgentFunctions#deleteAll", "read", "{}"))
        for (name in listOf(null, "", " ")) try {
            AgentFunctions.execute(AgentFunctions.CALL_TOOL, name, "{}"); throw AssertionError("a call without a tool name ran")
        } catch (_: IllegalArgumentException) {}
        assertTrue("nothing reached the page", sent.isEmpty())
    }

    @Test fun theOutcomeCarriesThePlatformsErrorCodes() {
        val closed = AgentFunctions.outcome(AgentFunctions.CALL_TOOL, "read", "{}") as AgentFunctions.Outcome.Reply
        assertEquals("no_page", JSONObject(closed.json).getString("error"))
        list(); AgentFunctions.operations = operations
        assertTrue(AgentFunctions.outcome(AgentFunctions.LIST_TOOLS, null, null) is AgentFunctions.Outcome.Reply)
        assertEquals(android.app.appfunctions.AppFunctionException.ERROR_FUNCTION_NOT_FOUND,
            (AgentFunctions.outcome("app.rapier.Other#run", null, null) as AgentFunctions.Outcome.Refusal).code)
        assertEquals(android.app.appfunctions.AppFunctionException.ERROR_INVALID_ARGUMENT,
            (AgentFunctions.outcome(AgentFunctions.CALL_TOOL, null, "{}") as AgentFunctions.Outcome.Refusal).code)
        assertTrue("nothing reached the page", sent.isEmpty())
    }

    @Test fun aToolsOwnFunctionCallsThatTool() {
        val tools = setOf("read", "edit")
        assertEquals("read", AgentFunctions.toolOf(AgentFunctions.PREFIX + "read", tools))
        assertEquals(null, AgentFunctions.toolOf(AgentFunctions.PREFIX + "convert", tools))
        assertEquals(null, AgentFunctions.toolOf("other.Class#read", tools))
        list(); AgentFunctions.operations = operations
        Thread { Thread.sleep(100); operations.result(JSONObject().put("callId", "call-1").put("ok", true).put("result", JSONObject().put("text", "hi"))) }.start()
        val reply = AgentFunctions.outcome(AgentFunctions.PREFIX + "read", null, """{"lines":[1,2]}""", tools) as AgentFunctions.Outcome.Reply
        assertTrue(JSONObject(reply.json).getBoolean("ok"))
        assertEquals("read", sent.single().getString("name"))
        assertEquals(android.app.appfunctions.AppFunctionException.ERROR_FUNCTION_NOT_FOUND,
            (AgentFunctions.outcome(AgentFunctions.PREFIX + "convert", null, "{}", tools) as AgentFunctions.Outcome.Refusal).code)
    }
}
