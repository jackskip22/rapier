// SPDX-License-Identifier: AGPL-3.0-only
package app.rapier.widgetwitness

import org.json.JSONObject
import org.json.JSONArray
import java.io.ByteArrayInputStream
import java.io.File
import app.rapier.NotesStartup
import app.rapier.NotesStartupOwner

internal annotation class SuppressLint(vararg val names: String)
internal object Clock {
    data class Event(val at: Long, val action: Runnable)
    var now = 0L
    val events = mutableListOf<Event>()
    fun advance(ms: Long) {
        val until = now + ms
        while (true) {
            val next = events.filter { it.at <= until }.minByOrNull { it.at } ?: break
            events.remove(next); now = next.at; next.action.run()
        }
        now = until
    }
    fun clear() { now = 0; events.clear() }
}
internal class Looper { companion object { fun getMainLooper() = Looper() } }
internal class Handler(looper: Looper) {
    fun post(action: Runnable) { Clock.events.add(Clock.Event(Clock.now, action)) }
    fun postDelayed(action: Runnable, ms: Long) { Clock.events.add(Clock.Event(Clock.now + ms, action)) }
    fun removeCallbacks(action: Runnable) { Clock.events.removeAll { it.action === action } }
}
internal open class Context {
    val applicationContext get() = this
    fun <T> getSystemService(type: Class<T>): T = type.cast(Platform.scheduler)
}
internal open class JobService : Context() {
    val finished = mutableListOf<Pair<JobParameters, Boolean>>()
    fun jobFinished(params: JobParameters, reschedule: Boolean) { finished.add(params to reschedule) }
    open fun onStartJob(params: JobParameters) = false
    open fun onStopJob(params: JobParameters) = false
    open fun onDestroy() {}
}
internal class Intent {
    private val values = mutableMapOf<String, String>()
    fun putExtra(name: String, value: String) = apply { values[name] = value }
    fun getStringExtra(name: String) = values[name]
}
internal class ComponentName(context: Context, type: Class<*>)
internal class JobInfo {
    class Builder(id: Int, name: ComponentName) {
        fun setOverrideDeadline(ms: Long) = this
        fun build() = JobInfo()
    }
}
internal class JobWorkItem(val intent: Intent)
internal class JobParameters(work: JobWorkItem) {
    val queue = ArrayDeque<JobWorkItem>().apply { add(work) }
    val completed = mutableListOf<JobWorkItem>()
    fun dequeueWork() = queue.removeFirstOrNull()
    fun completeWork(work: JobWorkItem) { check(work !in completed); completed.add(work) }
}
internal class JobScheduler {
    val queued = mutableListOf<JobWorkItem>()
    fun enqueue(job: JobInfo, work: JobWorkItem): Int { queued.add(work); return RESULT_SUCCESS }
    fun cancel(id: Int) { queued.clear() }
    companion object { const val RESULT_SUCCESS = 1 }
}
internal object Platform {
    val scheduler = JobScheduler()
    val views = mutableListOf<WebView>()
    val baseAssets = mapOf(
        "widget/widget.html" to "<!doctype html>".toByteArray(),
        "widget/notes/widget-runtime.mjs" to "export {};".toByteArray(),
        "rapier.html" to "<!doctype html>".toByteArray(),
    )
    val registeredPaths = mutableListOf<String>()
    val requestedAssets = mutableListOf<String>()
}
internal class AppWidgetManager {
    fun getAppWidgetIds(name: ComponentName) = intArrayOf(1)
    companion object { fun getInstance(context: Context) = AppWidgetManager() }
}
internal class RapierNotesWidget
internal object LockedNotes {
    fun projectionHidden(context: Context, id: String) = false
}
internal object WidgetChoices {
    fun selected(context: Context) = emptyList<String>()
}
internal class FileObserver { fun stopWatching() {} }
internal data class Uri(private val text: String) {
    private val parsed get() = java.net.URI(text)
    val scheme get() = parsed.scheme
    val host get() = parsed.host
    val port get() = parsed.port
    val encodedPath get() = parsed.rawPath
    override fun toString() = text
}
internal class Bitmap
internal class RenderProcessGoneDetail
internal class WebResourceError
internal class WebResourceRequest(val url: Uri, val isForMainFrame: Boolean)
internal class WebResourceResponse(var mimeType: String, var encoding: String, val statusCode: Int, val reasonPhrase: String,
    val responseHeaders: Map<String, String>, val data: ByteArrayInputStream)
internal open class WebViewClient {
    open fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? = null
    open fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = false
    open fun onPageStarted(view: WebView, url: String?, icon: Bitmap?) {}
    open fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {}
    open fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail) = false
}
internal class WebSettings {
    var javaScriptEnabled = false; var domStorageEnabled = false; var allowFileAccess = false
    var allowContentAccess = false; var blockNetworkLoads = false; var blockNetworkImage = false
    var mixedContentMode = 0; var javaScriptCanOpenWindowsAutomatically = false
    fun setSupportMultipleWindows(value: Boolean) {}
    companion object { const val MIXED_CONTENT_NEVER_ALLOW = 0 }
}
internal typealias Listener = (WebView, WebMessageCompat, Uri, Boolean, JavaScriptReplyProxy) -> Unit
internal class WebView(context: Context) {
    val settings = WebSettings()
    var webViewClient: WebViewClient? = null
    var url: String? = null
    var listener: Listener? = null
    val requests = mutableListOf<JSONObject>()
    var destroyed = 0
    private var serial = 0
    init { Platform.views.add(this) }
    fun loadUrl(value: String) { url = value; message("widget.ready", JSONObject()) }
    fun evaluateJavascript(script: String, done: ((String) -> Unit)?) {
        check(destroyed == 0)
        requests.add(JSONObject(script.substringAfter("rapierWidgetRun(").substringBeforeLast(");")))
    }
    fun stopLoading() {}
    fun destroy() { destroyed++ }
    fun message(op: String, args: JSONObject) {
        val envelope = JSONObject().put("id", (++serial).toString()).put("operation", op).put("arguments", args)
        listener?.invoke(this, WebMessageCompat(envelope.toString()), Uri("https://appassets.androidplatform.net"), true, JavaScriptReplyProxy())
    }
    fun complete(snapshot: JSONObject) = message("widget.complete", JSONObject().put("snapshot", snapshot))
}
internal class JavaScriptReplyProxy { fun postMessage(value: String) {}; fun postMessage(value: ByteArray) {} }
internal class WebMessageCompat(val data: String?) {
    val type = 0
    val arrayBuffer = ByteArray(0)
    companion object { const val TYPE_ARRAY_BUFFER = 1 }
}
internal object WebViewCompat {
    fun addWebMessageListener(view: WebView, name: String, origins: Set<String>, listener: Listener) { view.listener = listener }
    fun removeWebMessageListener(view: WebView, name: String) { view.listener = null }
}
internal object WebViewFeature {
    const val WEB_MESSAGE_LISTENER = "listener"; const val WEB_MESSAGE_ARRAY_BUFFER = "binary"
    fun isFeatureSupported(name: String) = true
}
internal class WebViewAssetLoader(private val handlers: List<Pair<String, PathHandler>>) {
    fun interface PathHandler { fun handle(path: String): WebResourceResponse? }
    class AssetsPathHandler(context: Context) : PathHandler {
        override fun handle(path: String): WebResourceResponse? {
            Platform.requestedAssets.add(path)
            val bytes = Platform.baseAssets[path] ?: return null
            val mime = if (path.endsWith(".html")) "text/html" else "application/octet-stream"
            return WebResourceResponse(mime, "UTF-8", 200, "OK", emptyMap(), ByteArrayInputStream(bytes))
        }
    }
    class Builder {
        private val handlers = mutableListOf<Pair<String, PathHandler>>()
        fun addPathHandler(path: String, handler: PathHandler) = apply {
            Platform.registeredPaths.add(path)
            handlers.add(path to handler)
        }
        fun build() = WebViewAssetLoader(handlers.toList())
    }
    fun shouldInterceptRequest(uri: Uri): WebResourceResponse? {
        if (uri.scheme != "https" || uri.host != "appassets.androidplatform.net" || uri.port != -1) return null
        val encoded = uri.encodedPath ?: return null
        val match = handlers.firstOrNull { (prefix, _) -> encoded.startsWith(prefix) } ?: return null
        return match.second.handle(encoded.removePrefix(match.first))
    }
}
internal object RapierApplication { fun whenWebViewReady(context: Context, done: (String?) -> Unit) = done(null) }
internal object NativeTransport { const val HEADER_LIMIT = 1024; const val VERSION = 1 }
internal object NativeNotesStore { const val CHUNK = 49152 }
internal class NativeNotesSession(root: File, startup: NotesStartup) {
    init { require(root.absoluteFile.toPath().normalize().toFile() == startup.root) }
    val generation = "session"
    fun close() {}
    fun request(op: String, args: JSONObject, answer: (Result<JSONObject>) -> Unit) {}
    fun answer(frame: Any, binary: Boolean, answer: (Any) -> Unit) {}
}
private val widgetNotesRoot = java.nio.file.Files.createTempDirectory("rapier-widget-job-notes-").toFile()
private val widgetStartupOwner = NotesStartupOwner()
internal fun notesDirectory(context: Context) = File(widgetNotesRoot, "notes")
internal fun notesStartup(context: Context): NotesStartup =
    widgetStartupOwner.ensure(notesDirectory(context), File(widgetNotesRoot, "provider-stage"))
internal fun openNativeFrame(bytes: ByteArray?, text: String?): Any? = null

/* PRODUCTION_WIDGET_MODEL */
/* PRODUCTION_WIDGET_VALUES */
/* PRODUCTION_WIDGET_STATE */
/* PRODUCTION_WIDGET_JOB */

fun main() {
    var checks = 0
    fun witness(ok: Boolean, reason: String) { check(ok) { reason }; checks++ }
    fun reset() {
        NotesWidgetState.stop(Context()); Clock.clear(); Platform.views.clear(); Platform.scheduler.queued.clear()
        Platform.registeredPaths.clear(); Platform.requestedAssets.clear()
    }
    fun request() = JobWorkItem(Intent().putExtra("kind", "tick").putExtra("action", JSONObject()
        .put("file", "One.md").put("id", "device:1").put("check", 0)
        .put("digest", "a".repeat(64)).put("after", "b".repeat(64)).toString()))
    fun snapshot(id: String) = JSONObject().put("schema", 1).put("notes", JSONArray().put(JSONObject()
        .put("file", "One.md").put("id", id).put("title", "").put("body", "").put("checks", JSONArray())))

    for (fireDebounce in listOf(false, true)) {
        reset(); val job = RapierWidgetJob(); val params = JobParameters(request())
        witness(job.onStartJob(params), "tick was not retained as asynchronous work")
        val view = Platform.views.single()
        witness(view.requests.single().getString("kind") == "tick", "tick was not dispatched")
        NotesWidgetState.changedForWitness(job)
        if (fireDebounce) Clock.advance(180)
        view.complete(snapshot("device:1")); Clock.advance(0)
        witness(view.destroyed == 0 && Platform.views.size == 1, "tick invalidation destroyed its WebView before its fresh projection")
        witness(params.completed.isEmpty(), "stale projection completed the work item")
        witness(NotesWidgetState.snapshot(job) == null, "stale projection was admitted")
        witness(Platform.scheduler.queued.isEmpty(), "the active tick scheduled a second worker")
        witness(view.requests.last().getString("kind") == "refresh", "stale tick was replayed instead of reread")
        NotesWidgetState.changedForWitness(job)
        view.complete(snapshot("device:2")); Clock.advance(0)
        witness(NotesWidgetState.snapshot(job) == null && params.completed.isEmpty(), "foreign invalidation was bypassed")
        view.complete(snapshot("device:3")); Clock.advance(1000)
        witness(NotesWidgetState.snapshot(job)?.rows?.single()?.id == "device:3", "current projection did not land")
        witness(params.completed.size == 1 && view.destroyed == 1, "accepted work did not retire exactly once")
        witness(Platform.views.size == 1 && Platform.scheduler.queued.isEmpty(), "a completed debounce reopened the WebView")
    }
    reset(); val stopped = RapierWidgetJob(); val interrupted = JobParameters(request())
    stopped.onStartJob(interrupted); val stoppedView = Platform.views.single()
    witness(stopped.onStopJob(interrupted), "a stopped tick must remain redeliverable")
    stoppedView.complete(snapshot("device:4")); Clock.advance(1000)
    witness(interrupted.completed.isEmpty() && stoppedView.destroyed == 1, "stopped tick was acknowledged or kept its renderer")
    reset(); val failed = RapierWidgetJob(); val failedWork = JobParameters(request())
    failed.onStartJob(failedWork); val failedView = Platform.views.single()
    failedView.message("widget.complete", JSONObject().put("error", JSONObject().put("code", "changed").put("message", "refused")))
    Clock.advance(1000)
    witness(failedWork.completed.size == 1 && failedView.destroyed == 1, "refused tick did not release its work item and renderer")
    witness(failedView.requests.size == 1 && Platform.scheduler.queued.isEmpty(), "refused tick was silently replayed")
    reset(); val unread = RapierWidgetJob(); val unreadWork = JobParameters(request())
    unread.onStartJob(unreadWork); val unreadView = Platform.views.single()
    unreadView.complete(JSONObject()); Clock.advance(1000)
    witness(unreadWork.completed.size == 1 && unreadView.destroyed == 1, "an unreadable projection held its renderer to the timeout")
    reset(); val timed = RapierWidgetJob(); val timeoutWork = JobParameters(request())
    timed.onStartJob(timeoutWork); val timedView = Platform.views.single()
    NotesWidgetState.changedForWitness(timed); timedView.complete(snapshot("device:5")); Clock.advance(29_999)
    witness(timedView.destroyed == 0, "worker ended before its existing bound")
    NotesWidgetState.changedForWitness(timed); timedView.complete(snapshot("device:6")); Clock.advance(1)
    witness(timedView.destroyed == 1 && timeoutWork.completed.size == 1, "refresh retries escaped the original 30-second bound")
    witness(NotesWidgetState.snapshot(timed) == null, "unconfirmed timeout retained a projection")
    reset(); val baseJob = RapierWidgetJob(); val baseWork = JobParameters(request())
    witness(baseJob.onStartJob(baseWork) && baseJob.finished.isEmpty(), "widget job did not run directly from base assets")
    witness(Platform.registeredPaths == listOf("/assets/"), "widget asset loader did not mount /assets/")
    val baseView = Platform.views.single()
    val client = checkNotNull(baseView.webViewClient)
    val pageResp = checkNotNull(client.shouldInterceptRequest(baseView, WebResourceRequest(Uri("https://appassets.androidplatform.net/assets/widget.html"), true)))
    witness(pageResp.statusCode == 200, "widget.html was not served from base widget assets")
    val mjsResp = checkNotNull(client.shouldInterceptRequest(baseView, WebResourceRequest(Uri("https://appassets.androidplatform.net/assets/notes/widget-runtime.mjs"), false)))
    witness(mjsResp.statusCode == 200 && mjsResp.mimeType == "text/javascript" && mjsResp.encoding == "UTF-8", "widget .mjs module did not receive text/javascript UTF-8")
    witness(Platform.requestedAssets == listOf("widget/widget.html", "widget/notes/widget-runtime.mjs"), "widget asset handler did not map strictly under assets/widget/")
    for (blockedUrl in listOf(
        "https://appassets.androidplatform.net/assets/rapier.html",
        "https://appassets.androidplatform.net/assets/../rapier.html",
        "https://appassets.androidplatform.net/assets//widget.html",
        "http://appassets.androidplatform.net/assets/widget.html",
        "https://example.com/assets/widget.html",
    )) {
        val blocked = checkNotNull(client.shouldInterceptRequest(baseView, WebResourceRequest(Uri(blockedUrl), false)))
        witness(blocked.statusCode == 403, "widget WebView did not block $blockedUrl")
    }
    reset()
    notesStartup(Context()).awaitReady(true)
    widgetNotesRoot.deleteRecursively()
    println("{\"widgetJobChecks\":$checks}")
}
