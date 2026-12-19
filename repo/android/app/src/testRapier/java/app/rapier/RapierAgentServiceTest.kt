package app.rapier

import android.app.Application
import android.app.appfunctions.AppFunctionException
import android.app.appfunctions.ExecuteAppFunctionResponse
import android.app.appsearch.GenericDocument
import android.os.OutcomeReceiver
import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

@RunWith(Java21Robolectric::class)
@Config(sdk = [36], application = Application::class)
class RapierAgentServiceTest {
    private class Answer : OutcomeReceiver<ExecuteAppFunctionResponse, AppFunctionException> {
        var result: String? = null; var error: AppFunctionException? = null
        override fun onResult(response: ExecuteAppFunctionResponse) {
            result = response.resultDocument.getPropertyString(ExecuteAppFunctionResponse.PROPERTY_RETURN_VALUE)
        }
        override fun onError(error: AppFunctionException) { this.error = error }
    }

    private val shapes = JSONObject(File("src/rapier/assets/${RapierAgentService.SHAPES}").readText())
    private fun doc() = GenericDocument.Builder<GenericDocument.Builder<*>>("", "", "")
    private fun answer(id: String, parameters: GenericDocument) = Answer().also { RapierAgentService.answer(id, parameters, shapes, it) }

    @After fun clear() { AgentFunctions.operations = null }

    @Test fun repliesAndRefusalsCrossAsThePlatformExpects() {
        val closed = answer(AgentFunctions.CALL_TOOL, doc().setPropertyString("name", "read").build())
        assertNull(closed.error); assertEquals("no_page", JSONObject(closed.result!!).getString("error"))

        val sent = mutableListOf<JSONObject>()
        val operations = NativeOperations(send = { _, detail -> sent += detail }, schedule = { _, _ -> }, mintId = { "call-1" })
        operations.listed(JSONObject().put("tools", JSONArray().put(JSONObject().put("name", "read"))))
        AgentFunctions.operations = operations
        assertEquals("read", JSONObject(answer(AgentFunctions.LIST_TOOLS, doc().build()).result!!).getJSONArray("tools").getJSONObject(0).getString("name"))
        Thread { Thread.sleep(100); operations.result(JSONObject().put("callId", "call-1").put("ok", true).put("result", JSONObject())) }.start()
        val read = answer(AgentFunctions.PREFIX + "read", doc().setPropertyLong("lines", 3, 9).setPropertyString("as", "outline").build())
        assertTrue(JSONObject(read.result!!).getBoolean("ok"))
        val arguments = sent.single().getJSONObject("arguments")
        assertEquals("[3,9]", arguments.getJSONArray("lines").toString()); assertEquals("outline", arguments.getString("as"))

        assertEquals(AppFunctionException.ERROR_FUNCTION_NOT_FOUND, answer("app.rapier.Other#run", doc().build()).error!!.errorCode)
        assertEquals(AppFunctionException.ERROR_INVALID_ARGUMENT, answer(AgentFunctions.CALL_TOOL, doc().build()).error!!.errorCode)
    }
}
