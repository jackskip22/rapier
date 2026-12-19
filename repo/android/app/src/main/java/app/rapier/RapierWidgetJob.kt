package app.rapier

import android.annotation.SuppressLint
import android.app.job.JobParameters
import android.app.job.JobService
import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.ByteArrayInputStream

internal object WidgetAssets {
    const val DIRECTORY = "widget"

    fun subPath(path: String): String? {
        if (path.isEmpty() || path.startsWith('/')) return null
        val segments = path.split('/')
        if (segments.any { it.isEmpty() || it == "." || it == ".." || '\\' in it || '\u0000' in it }) return null
        return "$DIRECTORY/$path"
    }
}

@SuppressLint("SpecifyJobSchedulerIdRange")
class RapierWidgetJob : JobService() {
    private var running: JobParameters? = null
    private var engine: WidgetOwnerEngine? = null

    override fun onStartJob(params: JobParameters): Boolean {
        running = params
        next(params)
        return true
    }
    private fun next(params: JobParameters) {
        if (running !== params) return
        val work = params.dequeueWork()
        if (work == null) { running = null; return }
        val kind = work.intent.getStringExtra("kind")
        val request = runCatching {
            require(kind == "refresh" || kind == "tick")
            JSONObject().put("kind", kind).apply {
                if (kind == "tick") put("action", widgetTick(JSONObject(work.intent.getStringExtra("action") ?: "")).json())
            }
        }
        fun finish(error: String?, stale: Boolean) {
            if (running !== params) return
            engine?.close(); engine = null
            NotesWidgetState.workCompleted()
            if (kind == "refresh") NotesWidgetState.refreshCompleted()
            if (error != null) NotesWidgetState.error(this, error)
            params.completeWork(work)
            if (stale) NotesWidgetState.refresh(this)
            Handler(Looper.getMainLooper()).post { next(params) }
        }
        if (request.isFailure) { finish("This widget action is no longer valid. Tap refresh.", false); return }
        if (!NotesWidgetState.hasWidgets(this)) { finish(null, false); return }
        var epoch = NotesWidgetState.token(this)
        NotesWidgetState.workStarted()
        val worker = WidgetOwnerEngine(this, request.getOrThrow()) { snapshot, error ->
            if (running !== params) return@WidgetOwnerEngine
            if (snapshot != null && !NotesWidgetState.publish(this, epoch, snapshot)) {
                epoch = NotesWidgetState.token(this)
                engine?.refresh()
                return@WidgetOwnerEngine
            }
            finish(error, NotesWidgetState.token(this) != epoch)
        }
        engine = worker; worker.start()
    }
    override fun onStopJob(params: JobParameters): Boolean {
        if (running === params) {
            running = null; engine?.close(); engine = null
            NotesWidgetState.workCompleted()
            NotesWidgetState.refreshCompleted()
            NotesWidgetState.error(this, "Update paused by Android. Refresh to check the saved note.")
        }
        return NotesWidgetState.hasWidgets(this)
    }
    override fun onDestroy() {
        running = null; engine?.close(); engine = null
        NotesWidgetState.workCompleted()
        super.onDestroy()
    }
}

private class WidgetOwnerEngine(
    private val context: Context,
    private val request: JSONObject,
    private val done: (WidgetSnapshot?, String?) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private val session = NativeNotesSession(notesDirectory(context), startup = notesStartup(context))
    private var view: WebView? = null
    private var closed = false
    private var invoked = false
    private val timeout = Runnable { finish(null, "The widget update was not confirmed. Tap refresh to check the saved note.") }

    fun start() {
        request.put("selected", org.json.JSONArray(WidgetChoices.selected(context)))
        main.postDelayed(timeout, 30_000)
        RapierApplication.whenWebViewReady(context) { error ->
            if (closed) return@whenWebViewReady
            if (error != null) { finish(null, "Android could not start Notes. Open Rapier and try again."); return@whenWebViewReady }
            try { open() } catch (_: Exception) { finish(null, "This Android WebView cannot update Notes. Open Rapier to continue.") }
        }
    }
    fun refresh() {
        if (closed) return
        require(invoked)
        view?.evaluateJavascript("globalThis.rapierWidgetRun(${JSONObject().put("kind", "refresh").put("selected", org.json.JSONArray(WidgetChoices.selected(context)))});", null)
    }
    @Suppress("SetJavaScriptEnabled")
    @SuppressLint("RequiresFeature")
    private fun open() {
        require(WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER))
        val baseAssets = WebViewAssetLoader.AssetsPathHandler(context)
        val assets = WebViewAssetLoader.Builder().addPathHandler("/assets/", WebViewAssetLoader.PathHandler { path ->
            WidgetAssets.subPath(path)?.let(baseAssets::handle)
        }).build()
        val web = WebView(context); view = web
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = false
            allowFileAccess = false
            allowContentAccess = false
            blockNetworkLoads = true
            blockNetworkImage = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                val uri = request.url
                return if (uri.scheme == "https" && uri.host == HOST && uri.port == -1 && uri.encodedPath?.startsWith("/assets/") == true)
                    assets.shouldInterceptRequest(uri)?.apply {
                        if (uri.encodedPath?.endsWith(".mjs") == true) { mimeType = "text/javascript"; encoding = "UTF-8" }
                    } ?: denied()
                else denied()
            }
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = true
            override fun onPageStarted(view: WebView, url: String?, icon: Bitmap?) {
                if (url != PAGE) finish(null, "The widget page could not be opened safely.")
            }
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) finish(null, "The packaged widget could not be loaded. Open Rapier to continue.")
            }
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                finish(null, "The widget update was interrupted. Tap refresh to check the saved note.")
                return true
            }
        }
        val binary = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)
        WebViewCompat.addWebMessageListener(web, "RapierWidgetHost", setOf(ORIGIN)) { source, message, origin, mainFrame, reply ->
            if (closed || source !== view || !mainFrame || origin.toString() != ORIGIN || source.url != PAGE) return@addWebMessageListener
            fun frame(bytes: ByteArray?, text: String?) {
                val opened = openNativeFrame(bytes, text) ?: return
                session.answer(opened, binary) { answer ->
                    main.post {
                        if (closed || source !== view) return@post
                        postFrame(reply, answer)
                    }
                }
            }
            if (message.type == WebMessageCompat.TYPE_ARRAY_BUFFER) {
                val bytes = if (binary) arrayBufferOf(message) else null
                if (bytes != null && bytes.size <= 8 + NativeTransport.HEADER_LIMIT + NativeNotesStore.CHUNK) frame(bytes, null)
                return@addWebMessageListener
            }
            val text = message.data ?: return@addWebMessageListener
            if (text.length > 4 * 1024 * 1024) { finish(null, "The widget response was too large. Open Notes in Rapier."); return@addWebMessageListener }
            if (runCatching { JSONObject(text).optInt("v") == NativeTransport.VERSION }.getOrDefault(false)) { frame(null, text); return@addWebMessageListener }
            var id = ""
            fun answer(result: Result<JSONObject>) {
                main.post {
                    if (closed || source !== view) return@post
                    val envelope = result.fold(
                        { JSONObject().put("id", id).put("ok", true).put("value", it) },
                        { JSONObject().put("id", id).put("ok", false).put("error", JSONObject().put("code", "storage").put("message", "The native Notes folder could not complete this operation. Open Notes in Rapier.")) },
                    )
                    reply.postMessage(envelope.toString())
                }
            }
            try {
                val envelope = JSONObject(text)
                id = envelope.getString("id"); require(id.matches(Regex("[1-9][0-9]{0,12}")))
                val op = envelope.getString("operation"); val args = envelope.getJSONObject("arguments")
                when {
                    op.startsWith("notes.store.") -> session.request(op.removePrefix("notes.store."), args, ::answer)
                    op == "widget.ready" -> {
                        require(!invoked); invoked = true
                        answer(Result.success(JSONObject().put("binaryTransport", binary).put("notesStoreGeneration", session.generation)))
                        web.evaluateJavascript("globalThis.rapierWidgetRun(${request});", null)
                    }
                    op == "widget.complete" -> {
                        require(invoked)
                        if (args.has("error")) {
                            val failure = args.getJSONObject("error")
                            finish(null, failure.optString("message", "The note could not be changed. Open Notes in Rapier.").take(240))
                        } else {
                            val snapshot = try { widgetSnapshot(args.getJSONObject("snapshot")) }
                                catch (error: Exception) { timeout.run(); throw error }
                            answer(Result.success(JSONObject()))
                            finish(snapshot, null)
                        }
                    }
                    else -> error("Unknown widget host operation")
                }
            } catch (_: Exception) { answer(Result.failure(IllegalArgumentException("Widget request refused"))) }
        }
        web.loadUrl(PAGE)
    }
    @SuppressLint("RequiresFeature")
    private fun arrayBufferOf(message: WebMessageCompat): ByteArray? = try { message.arrayBuffer } catch (_: Throwable) { null }
    @SuppressLint("RequiresFeature")
    private fun postFrame(reply: JavaScriptReplyProxy, answer: Any) { if (answer is ByteArray) reply.postMessage(answer) else reply.postMessage(answer as String) }

    private fun finish(snapshot: WidgetSnapshot?, error: String?) {
        if (closed) return
        if (snapshot == null) close()
        done(snapshot, error)
    }
    @SuppressLint("RequiresFeature")
    fun close() {
        if (closed) return
        closed = true; main.removeCallbacks(timeout)
        session.close()
        view?.let { web ->
            WebViewCompat.removeWebMessageListener(web, "RapierWidgetHost")
            web.stopLoading(); web.destroy()
        }
        view = null
    }
    companion object {
        private const val HOST = "appassets.androidplatform.net"
        private const val ORIGIN = "https://$HOST"
        private const val PAGE = "$ORIGIN/assets/widget.html"
        private fun denied() = WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))
    }
}
