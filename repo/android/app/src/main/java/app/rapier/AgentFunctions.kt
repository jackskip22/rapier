package app.rapier

import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

internal object AgentFunctions {
    @Volatile var operations: NativeOperations? = null

    private const val MAX_ARGUMENTS_CHARS = 1_000_000
    private const val MAX_REPLY_CHARS = 1_000_000

    fun listTools(): String {
        val tools = JSONArray()
        operations?.tools().orEmpty().forEach { tool ->
            tools.put(JSONObject().apply {
                for (key in KEYS) if (tool.has(key)) put(key, tool.get(key))
            })
        }
        return JSONObject().put("tools", tools).toString()
    }

    fun callTool(name: String, arguments: String, timeoutMs: Long = NativeOperations.TIMEOUT_MS): String {
        val live = operations ?: return failure("no_page")
        if (arguments.length > MAX_ARGUMENTS_CHARS) return failure("invalid_arguments")
        val parsed = try {
            if (arguments.isBlank()) JSONObject() else JSONObject(arguments)
        } catch (_: JSONException) {
            return failure("invalid_arguments")
        }
        return try {
            val reply = live.call(name, parsed, timeoutMs).get(timeoutMs + SLACK_MS, TimeUnit.MILLISECONDS).toString()
            if (reply.length > MAX_REPLY_CHARS) failure("too_large") else JSONObject().put("ok", true).put("result", JSONObject(reply)).toString()
        } catch (error: ExecutionException) {
            failure((error.cause as? NativeOperations.Refused)?.reason ?: "failed")
        } catch (_: java.util.concurrent.TimeoutException) {
            failure("timeout")
        }
    }

    const val PREFIX = "app.rapier.AgentFunctions#"
    const val LIST_TOOLS = PREFIX + "listTools"
    const val CALL_TOOL = PREFIX + "callTool"

    fun toolOf(functionId: String, tools: Set<String>): String? =
        functionId.removePrefix(PREFIX).takeIf { functionId.startsWith(PREFIX) && it in tools }

    fun execute(functionId: String, name: String?, arguments: String?): String? = when (functionId) {
        LIST_TOOLS -> listTools()
        CALL_TOOL -> callTool(requireNotNull(name?.takeIf { it.isNotBlank() }) { "callTool needs the tool's name" }, arguments.orEmpty())
        else -> null
    }

    sealed interface Outcome {
        data class Reply(val json: String) : Outcome
        data class Refusal(val code: Int, val message: String) : Outcome
    }

    fun outcome(functionId: String, name: String?, arguments: String?, tools: Set<String> = emptySet()): Outcome = try {
        (toolOf(functionId, tools)?.let { callTool(it, arguments.orEmpty()) } ?: execute(functionId, name, arguments))?.let { Outcome.Reply(it) }
            ?: Outcome.Refusal(android.app.appfunctions.AppFunctionException.ERROR_FUNCTION_NOT_FOUND, "Rapier has no function $functionId")
    } catch (error: IllegalArgumentException) {
        Outcome.Refusal(android.app.appfunctions.AppFunctionException.ERROR_INVALID_ARGUMENT, error.message ?: "invalid arguments")
    }

    private fun failure(reason: String) = JSONObject().put("ok", false).put("error", reason).toString()

    private const val SLACK_MS = 1_000L
    private val KEYS = listOf("name", "title", "description", "inputSchema", "annotations")
}
