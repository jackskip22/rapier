package app.rapier

import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import org.json.JSONObject

internal class NativeOperations(
    private val send: (event: String, detail: JSONObject) -> Unit,
    private val schedule: (delayMs: Long, run: () -> Unit) -> Unit,
    private val mintId: () -> String = { "op-" + UUID.randomUUID().toString().replace("-", "") },
) {
    class Refused(val reason: String) : Exception(reason)

    @Volatile private var listed: List<JSONObject> = emptyList()
    private val pending = ConcurrentHashMap<String, CompletableFuture<JSONObject>>()

    fun tools(): List<JSONObject> = listed

    fun listed(args: JSONObject) {
        val list = args.optJSONArray("tools") ?: throw IllegalArgumentException("operations.listed needs tools")
        require(list.length() <= MAX_TOOLS) { "too many tools" }
        listed = (0 until list.length()).mapNotNull { list.optJSONObject(it) }.filter { NAME.matches(it.optString("name")) }
    }

    fun call(name: String, arguments: JSONObject, timeoutMs: Long = TIMEOUT_MS): CompletableFuture<JSONObject> {
        val result = CompletableFuture<JSONObject>()
        if (listed.none { it.optString("name") == name }) {
            result.completeExceptionally(Refused("unknown_tool"))
            return result
        }
        val id = mintId()
        pending[id] = result
        schedule(timeoutMs) { pending.remove(id)?.completeExceptionally(Refused("timeout")) }
        try {
            send("operations.call", JSONObject().put("callId", id).put("name", name).put("arguments", arguments))
        } catch (error: Throwable) {
            pending.remove(id)
            result.completeExceptionally(error)
        }
        return result
    }

    fun result(args: JSONObject): Boolean {
        val waiting = pending.remove(args.optString("callId")) ?: return false
        if (args.optBoolean("ok")) waiting.complete(args.optJSONObject("result") ?: JSONObject())
        else waiting.completeExceptionally(Refused(args.optString("error", "operation failed").take(500)))
        return true
    }

    fun pageGone() {
        listed = emptyList()
        for (id in pending.keys.toList()) pending.remove(id)?.completeExceptionally(Refused("page_gone"))
    }

    fun waiting(): Int = pending.size

    companion object {
        const val TIMEOUT_MS = 60_000L
        private const val MAX_TOOLS = 64
        private val NAME = Regex("^[a-z][a-z0-9_.]{0,63}$")
    }
}
