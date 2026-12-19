package app.rapier


import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.app.KeyguardManager
import android.app.role.RoleManager
import android.content.ActivityNotFoundException
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.CancellationSignal
import android.os.Bundle
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintManager
import android.provider.Settings
import android.speech.RecognizerIntent
import kotlin.math.roundToInt
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

open class MainActivity : Activity() {
    internal val isWatercolorApp: Boolean get() = BuildConfig.NATIVE_APP == "watercolor"
    internal var lockedNoteStore: LockedNoteFiles? = null
        private set
    internal val lockedNoteMode: Boolean get() = this is LockedNoteEditorActivity
    internal val allowsBinaryRecovery: Boolean get() = !lockedNoteMode && !lockScreenNotesActive
    internal val lockedDraftToken: String = java.util.UUID.randomUUID().toString()
    private var lockedNoteClosing = false
    private var lockedCloseFinished = false
    private var lockedCheckpointAdmitted = false
    private var lockedCredentialReply: ((Result<ByteArray>) -> Unit)? = null
    private var lockedAuthentication: CancellationSignal? = null

    internal fun canOpenLockedNote(): Boolean = !isWatercolorApp && activityResumed && !lockScreenNotesActive &&
        !lockedNoteMode && !isFinishing && !isDestroyed

    internal fun authenticateLockedNotes(reply: (Result<ByteArray>) -> Unit) {
        check(!isWatercolorApp && activityResumed && !lockScreenNotesActive && !lockedNoteMode) { "Open Rapier to unlock notes" }
        check(lockedCredentialReply == null) { "Authentication is already open" }
        lockedAuthentication?.cancel()
        lockedAuthentication = LockedNotes.authenticate(this, { callback ->
            lockedCredentialReply = callback
            val intent = getSystemService(KeyguardManager::class.java).createConfirmDeviceCredentialIntent("Unlock notes", "Use your phone lock")
            startActivityForResult(intent, LockedNotes.CREDENTIAL_REQUEST)
        }, reply)
    }

    private fun finishLockedClose(view: WebView?) {
        if (lockedCloseFinished) return
        lockedCloseFinished = true
        if (::bridge.isInitialized) {
            try { bridge.destroy() } catch (_: Throwable) {}
        } else lockedNoteStore?.close()
        val target = view ?: if (::webView.isInitialized) webView else null
        if (target != null) disposeDeadWebView(target)
        if (!isFinishing) finish()
    }

    private fun closeLockedEditor() {
        if (lockedNoteClosing || lockedCloseFinished || lockedNoteStore == null) return
        lockedNoteClosing = true
        lockedNoteStore?.suspendReads()
        if (!::webView.isInitialized || !::bridge.isInitialized) {
            finishLockedClose(if (::webView.isInitialized) webView else null)
            return
        }
        val view = webView
        view.visibility = android.view.View.INVISIBLE
        view.evaluateJavascript("globalThis.rapierLockedCheckpoint ? JSON.stringify(globalThis.rapierLockedCheckpoint()) : null") { encoded ->
            if (lockedCloseFinished || lockedCheckpointAdmitted) return@evaluateJavascript
            lockedCheckpointAdmitted = true
            bridge.keepLockedCheckpoint(encoded) { _ ->
                if (!lockedCloseFinished) finishLockedClose(view)
            }
        }
    }


    private lateinit var rootView: FrameLayout
    private lateinit var webView: WebView
    private lateinit var bridge: RapierBridge
    private lateinit var documents: RapierDocuments
    internal val shareInbox by lazy { NativeShareInbox(noBackupFilesDir) }
    private var launchShareId: String? = null
    internal var restoredBySystem = false
        private set
    private lateinit var billing: RapierBilling
    internal lateinit var reviewPrompt: RapierReviewPrompt
    internal lateinit var pluginPack: RapierPluginPack
    internal lateinit var partPacks: RapierPartPacks
    private var activityDestroyed = false
    private var fullyDrawnReported = false
    private var rendererRecoveryInProgress = false
    private var rendererRecoveryCount = 0
    private var rendererRecoveryWindowStartedAt = 0L
    private var activityResumed = false
    private var mediaPlaying = false
    private val playbackLazy = lazy { RapierPlayback(this) }
    internal fun playback(operation: String, args: JSONObject, reply: (Result<JSONObject>) -> Unit) {
        if (isWatercolorApp || lockedNoteMode || lockScreenNotesActive) {
            reply(Result.failure(IllegalStateException("Open Rapier to play audio"))); return
        }
        playbackLazy.value.request(operation, args, reply)
    }
    private var voiceCapturing = false
    private var voiceDialogReply: ((JSONObject) -> Unit)? = null
    private var webViewPauseHeld = false
    private var pageBackConsumes = true
    private var pageBackCallback: OnBackInvokedCallback? = null
    private var pageBackRegistered = false
    private class BackAttempt(val view: WebView, var startedAt: Long) {
        var evaluating = false
        var closeRefused = false
    }
    private var backAttempt: BackAttempt? = null
    private var backWaitDialog: AlertDialog? = null
    private var lastOfflineResourceNoticeAt = -3_000L
    private val prefs by lazy {
        getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
    }

    private var pageReadyForNotes = false
    private var pendingNotesKind: String? = null
    private var pendingProFeature: String? = null
    private val pendingWidgetNotes = java.util.ArrayDeque<Pair<String, String?>>()
    private var lockScreenNotesActive = false
    private var captureToken: String? = null
    private var capturePreparing = false
    private val unlockWaiters = mutableListOf<(Boolean) -> Unit>()
    private val reminderPermissionReplies = mutableListOf<(Result<JSONObject>) -> Unit>()
    private var pendingAudioCapture: Pair<WebView, PermissionRequest>? = null

    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private var fileChooserPurpose: String = FILE_CHOOSER_PURPOSE_ATTACHMENT
    private var fileChooserActive = false
    private var fileChooserAllowsMultiple = false
    private var documentPickerReply: ((JSONObject) -> Unit)? = null

    private data class PendingSaveResult(val id: String, val uri: Uri?, val grantFlags: Int)

    private var pendingSaveResult: PendingSaveResult? = null
    private var savePickerActive = false

    private var lastInsetTopDp = 0f
    private var lastInsetBottomDp = 0f
    private var lastInsetLeftDp = 0f
    private var lastInsetRightDp = 0f
    private var lastImeBottomDp = 0f
    private var lastImeVisible = false
    private var lastWindowHeightDp = 0f

    @Volatile private var hostReplyProxy: JavaScriptReplyProxy? = null
    private val pauseHandler by lazy { android.os.Handler(android.os.Looper.getMainLooper()) }
    private val pauseCheckpoint = PauseCheckpoint({ pause, delay -> pauseHandler.postDelayed(pause, delay) }, { pauseHandler.removeCallbacks(it) })

    internal fun checkpointCompleted(number: Long) { pauseCheckpoint.completed(number) }
    private var webViewLoadFailureHandled = false
    private var webViewUpdateRequired = false
    private var webViewUpdateView: View? = null
    private var webViewUpdateMessage: TextView? = null
    private var webViewUpdateButton: Button? = null
    private var webViewUpdateInsets = intArrayOf(0, 0, 0, 0)
    internal var webViewFeaturesReady: () -> Boolean = {
        webViewMeetsFloor(currentWebViewPackage()?.versionName) &&
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
            (!isWatercolorApp || WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT))
    }
    internal var hostTransportInstaller: ((WebView) -> Boolean)? = null
    internal var launchExternalIntent: (Intent) -> Unit = { startActivity(it) }
    internal var currentWebViewPackage: () -> android.content.pm.PackageInfo? = {
        runCatching { WebView.getCurrentWebViewPackage() }.getOrNull()
    }

    @Volatile
    private var nativePrintActive = false
    private val printFallback = Runnable { finishNativePrint() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (isWatercolorApp && lockedNoteMode) { finish(); return }
        if (lockedNoteMode) {
            lockedNoteStore = LockedNotes.take(intent.getStringExtra(LockedNotes.TOKEN))
            if (lockedNoteStore == null) { finish(); return }
            window.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(false)
            setTurnScreenOn(false)
        }
        val openingDark = publishedDark()
        paintWindowTheme(openingDark)
        savePickerActive = savedInstanceState?.getBoolean(SAVE_PICKER_ACTIVE_KEY) == true
        fileChooserPurpose = savedInstanceState?.getString(FILE_CHOOSER_PURPOSE_KEY)
            ?.takeIf { it.isNotBlank() } ?: FILE_CHOOSER_PURPOSE_ATTACHMENT
        fileChooserActive = savedInstanceState?.getBoolean(FILE_CHOOSER_ACTIVE_KEY) == true
        fileChooserAllowsMultiple = savedInstanceState?.getBoolean(FILE_CHOOSER_MULTIPLE_KEY) == true
        launchShareId = savedInstanceState?.getString("sharedNoteLaunch")
        restoredBySystem = savedInstanceState != null

        WindowCompat.setDecorFitsSystemWindows(window, false)
        rootView = FrameLayout(this).apply {
            setBackgroundColor(windowColor(openingDark))
        }
        setContentView(rootView)
        installWindowInsetsProjection()

        documents = RapierDocuments(this)
        billing = RapierBilling(this)
        reviewPrompt = RapierReviewPrompt(this)
        if (!isWatercolorApp) pluginPack = RapierPluginPack(this)
        partPacks = RapierPartPacks(this)
        pendingSaveResult = if (lockedNoteMode) null else restorePendingSaveResult()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pageBackCallback = OnBackInvokedCallback { handleBack() }
            updateBackCallback()
        }

        if (savedInstanceState == null || intent?.action in SHARE_ACTIONS) handleLaunchIntent(intent)

        RapierApplication.whenWebViewReady(this) { startupError ->
            if (activityDestroyed || isFinishing || isDestroyed) return@whenWebViewReady
            if (startupError != null) {
                Log.e("RapierWV", "asynchronous WebView startup failed (${startupError.javaClass.simpleName})")
                webViewUpdateRequired = true
                updateBackCallback()
                showWebViewUpdateScreen()
                return@whenWebViewReady
            }
            initializeWebView()
        }
    }

    private fun initializeWebView(replacingDeadRenderer: Boolean = false) {
        if (activityDestroyed) return
        if (::webView.isInitialized && webView.parent != null && !replacingDeadRenderer) return

        if (replacingDeadRenderer && lockScreenNotesActive) {
            captureToken = null; capturePreparing = true
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) { setShowWhenLocked(false); setTurnScreenOn(false) }
        }
        try {
            webView = RapierWebView(this).apply {
                layoutParams = android.view.ViewGroup.LayoutParams(
                    android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                    android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                )
                setBackgroundColor(windowColor(publishedDark()))
            }
            ViewCompat.setOnReceiveContentListener(webView, RapierContent.TYPES, RapierContent { item, mime, plain, release ->
                if (isWatercolorApp || !pageReadyForNotes || hostReplyProxy == null || lockedNoteMode || lockScreenNotesActive) false
                else {
                    val token = java.util.UUID.randomUUID().toString()
                    postHostEvent("clipboard.capture", JSONObject().put("pasteToken", token))
                    documents.queueClipboardIntake(item, mime, plain, token, release)
                }
            })
        } catch (error: Throwable) {
            Log.e("RapierWV", "WebView construction failed (${error.javaClass.simpleName})")
            webViewUpdateRequired = true
            updateBackCallback()
            showWebViewUpdateScreen()
            return
        }
        configureWebView(webView)
        val transportInstalled = hostTransportInstaller?.invoke(webView) ?: installHostTransport(webView)
        if (!transportInstalled) {
            disposeDeadWebView(webView)
            webViewUpdateRequired = true
            updateBackCallback()
            showWebViewUpdateScreen()
            return
        }
        webViewUpdateRequired = false
        clearWebViewUpdateScreen()
        updateBackCallback()
        if (capturePreparing) webView.visibility = View.INVISIBLE
        if (lockedNoteMode) {
            webView.addJavascriptInterface(LockedDraftsPort(lockedNoteStore!!, lockedDraftToken), "RapierLockedDrafts")
            webView.isSaveEnabled = false
            webView.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
            if (Build.VERSION.SDK_INT >= 29) webView.importantForContentCapture = View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS
        }
        rootView.addView(webView)
        webViewLoadFailureHandled = false

        bridge = RapierBridge(this, webView, documents, billing)
        if (activityResumed && !lockedNoteMode) documents.retryRetainedSaveRecoveries()
        val restoredResult = pendingSaveResult
        if (restoredResult != null) {
            pendingSaveResult = null
            documents.completePendingSave(restoredResult.uri, restoredResult.grantFlags) { clearPendingSaveResult(restoredResult.id) }
        } else {
            if (!replacingDeadRenderer && !lockedNoteMode) {
                documents.resumeRestoredPendingSave(
                    resumeWrite = true,
                    relaunchPicker = activityResumed && !savePickerActive,
                )
            }
        }
        installNativeIntakeTransport(webView)
        webView.loadUrl(RAPIER_ASSET_URL + if (lockedNoteMode) "#v/notes" else "")
    }

    internal fun canOfferReview(): Boolean = activityResumed && !activityDestroyed && !isFinishing &&
        hasWindowFocus() && !lockScreenNotesActive && !capturePreparing && !savePickerActive &&
        !fileChooserActive && !nativePrintActive && !webViewUpdateRequired &&
        (getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager)?.isKeyguardLocked != true &&
        ViewCompat.getRootWindowInsets(rootView)?.isVisible(WindowInsetsCompat.Type.ime()) != true

    override fun dispatchTouchEvent(event: android.view.MotionEvent): Boolean {
        if (event.actionMasked == android.view.MotionEvent.ACTION_DOWN && ::reviewPrompt.isInitialized) reviewPrompt.interaction()
        return super.dispatchTouchEvent(event)
    }

    override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean {
        if (event.action == android.view.KeyEvent.ACTION_DOWN && ::reviewPrompt.isInitialized) reviewPrompt.interaction()
        return super.dispatchKeyEvent(event)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (::billing.isInitialized) billing.onHostStateChanged(activityResumed, hasFocus)
        if (!hasFocus && ::reviewPrompt.isInitialized) reviewPrompt.cancel()
    }

    override fun onStop() { if (!isWatercolorApp) LockedNotes.revokePending(); super.onStop() }

    override fun onPause() {
        if (lockedNoteMode) closeLockedEditor()
        else if (::bridge.isInitialized) bridge.cancelLockedTransfer()
        clearBackAttempt()
        activityResumed = false
        if (::billing.isInitialized) billing.onHostStateChanged(false, false)
        if (::reviewPrompt.isInitialized) reviewPrompt.pause()
        if (lockScreenNotesActive && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(false)
            setTurnScreenOn(false)
        }
        if (!webViewUpdateRequired && ::webView.isInitialized) {
            pauseCheckpoint.request(::bridge.isInitialized && hostReplyProxy != null,
                { number -> postHostEvent("window.checkpointRequested", JSONObject().put("checkpoint", number)) },
                { if (mediaPlaying || voiceCapturing) webViewPauseHeld = true else try { webView.onPause() } catch (_: Throwable) {} })
        }
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        activityResumed = true
        if (webViewUpdateRequired) {
            val ready = runCatching { webViewFeaturesReady() }.getOrDefault(false)
            if (ready) initializeWebView()
            else showWebViewUpdateScreen()
            if (webViewUpdateRequired) return
        }
        if (::billing.isInitialized) billing.onHostStateChanged(true, hasWindowFocus())
        if (::reviewPrompt.isInitialized) reviewPrompt.resume()
        if (!isWatercolorApp && ::documents.isInitialized) documents.execute({ RapierReminders.refresh(applicationContext) }, {}, { Log.w("RapierReminders", "Reminder refresh failed (${it.javaClass.simpleName})") })
        webViewPauseHeld = false
        if (::webView.isInitialized && !pauseCheckpoint.resumed()) {
            try { webView.onResume() } catch (_: Throwable) {}
        }
        if (!lockedNoteMode && ::bridge.isInitialized && pendingSaveResult == null && !savePickerActive) {
            documents.resumeRestoredPendingSave(resumeWrite = false, relaunchPicker = true)
        }
        if (nativePrintActive && ::webView.isInitialized) {
            webView.removeCallbacks(printFallback)
            webView.postDelayed(printFallback, 1200)
        }
        if (::bridge.isInitialized) {
            if (!lockedNoteMode) documents.retryRetainedSaveRecoveries()
            billing.refresh()
        }
        if (!lockedNoteMode && ::documents.isInitialized) documents.watchBoundDocument()
        if (::bridge.isInitialized) postHostEvent("file.check")
        if (::bridge.isInitialized) postHostEvent("storage.returned")
        if (!isWatercolorApp && ::bridge.isInitialized && reminderActionsWaiting()) postHostEvent("reminders.actionsChanged")
        reconcileLockScreenCapture()
        if (!lockedNoteMode) offerSharedNotes()
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND && ::bridge.isInitialized) postHostEvent("window.memoryTrimmed")
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (::webView.isInitialized) {
            webView.settings.textZoom = 100
            webView.requestLayout()
            webView.invalidate()
        }
        if (webViewUpdateRequired) paintWindowTheme(publishedDark())
        if (::rootView.isInitialized) ViewCompat.requestApplyInsets(rootView)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString("sharedNoteLaunch", launchShareId)
        outState.putBoolean(SAVE_PICKER_ACTIVE_KEY, savePickerActive)
        outState.putString(FILE_CHOOSER_PURPOSE_KEY, fileChooserPurpose)
        outState.putBoolean(FILE_CHOOSER_ACTIVE_KEY, fileChooserActive)
        outState.putBoolean(FILE_CHOOSER_MULTIPLE_KEY, fileChooserAllowsMultiple)
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        clearBackAttempt()
        clearWebViewUpdateScreen()
        pauseCheckpoint.resumed()
        activityDestroyed = true
        window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        lockedAuthentication?.cancel()
        val lockedCleanupAlreadyDone = lockedNoteMode && lockedCloseFinished
        if (lockedNoteMode && !lockedCloseFinished) {
            lockedCloseFinished = true
            if (!::bridge.isInitialized) lockedNoteStore?.close()
        }
        if (Build.VERSION.SDK_INT >= 33 && pageBackRegistered) {
            pageBackCallback?.let { onBackInvokedDispatcher.unregisterOnBackInvokedCallback(it) }
            pageBackRegistered = false
        }
        if (::reviewPrompt.isInitialized) reviewPrompt.pause()
        val reminderReplies = reminderPermissionReplies.toList()
        reminderPermissionReplies.clear()
        reminderReplies.forEach { it(Result.failure(IllegalStateException("Rapier closed before the permission choice finished"))) }
        finishNativePrint()
        if (playbackLazy.isInitialized()) playbackLazy.value.close()
        if (::bridge.isInitialized && !lockedCleanupAlreadyDone) {
            try { bridge.destroy() } catch (_: Throwable) {}
        }
        if (::documents.isInitialized) {
            try { documents.destroy() } catch (_: Throwable) {}
        }
        if (::billing.isInitialized) {
            try { billing.destroy() } catch (_: Throwable) {}
        }
        if (::pluginPack.isInitialized) {
            try { pluginPack.destroy() } catch (_: Throwable) {}
        }
        if (::partPacks.isInitialized) {
            try { partPacks.destroy() } catch (_: Throwable) {}
        }
        if (::webView.isInitialized && !lockedCleanupAlreadyDone && !webViewUpdateRequired) {
            abandonAudioCapture(webView)
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                try { WebViewCompat.removeWebMessageListener(webView, NATIVE_INTAKE_OBJECT) }
                catch (_: Throwable) {}
                try { WebViewCompat.removeWebMessageListener(webView, NATIVE_HOST_OBJECT) }
                catch (_: Throwable) {}
            }
            try { webView.stopLoading() } catch (_: Throwable) {}
            try { webView.loadUrl("about:blank") } catch (_: Throwable) {}
            try { webView.clearHistory() } catch (_: Throwable) {}
            try { webView.removeAllViews() } catch (_: Throwable) {}
            try { webView.destroy() } catch (_: Throwable) {}
        }
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        if (activityDestroyed || isFinishing || isDestroyed ||
            ::bridge.isInitialized && !bridge.admitCloseMutation()) {
            Log.w("RapierWV", "new intent refused while the renderer is closing")
            return
        }
        super.onNewIntent(intent)
        setIntent(intent)
        launchShareId = null
        if (!isWatercolorApp && intent.hasExtra(LockedNotes.RESUME)) {
            if (::bridge.isInitialized) bridge.resumeLockedMove(intent.getStringExtra(LockedNotes.RESUME))
            return
        }
        handleLaunchIntent(intent)
    }

    internal fun openDocumentPicker(purpose: String, reply: (JSONObject) -> Unit) {
        if (activityDestroyed || lockScreenNotesActive) { reply(JSONObject().put("started", false)); return }
        if (fileChooserActive && (fileChooserCallback != null || documentPickerReply != null)) {
            showNativeToast("A file picker is already open. Finish or cancel it first.")
            reply(JSONObject().put("started", false))
            return
        }
        val compare = purpose == FILE_CHOOSER_PURPOSE_COMPARE
        val picker = { action: String, editable: Boolean -> Intent(action).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            if (editable) addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, false)
        } }
        fileChooserCallback = null
        fileChooserPurpose = if (compare) FILE_CHOOSER_PURPOSE_COMPARE else FILE_CHOOSER_PURPOSE_OPEN
        fileChooserActive = true
        fileChooserAllowsMultiple = false
        documentPickerReply = reply
        val launched = (if (compare) listOf(picker(Intent.ACTION_GET_CONTENT, false))
            else listOf(picker(Intent.ACTION_OPEN_DOCUMENT, true), picker(Intent.ACTION_GET_CONTENT, false)))
            .any { intent -> try { startActivityForResult(intent, REQUEST_FILE_CHOOSER); true } catch (_: Throwable) { false } }
        if (!launched) {
            documentPickerReply = null
            fileChooserPurpose = FILE_CHOOSER_PURPOSE_ATTACHMENT
            fileChooserActive = false
            showNativeToast("No app on this device can choose a file")
            reply(JSONObject().put("started", false))
        }
    }


    private fun configureWebView(wv: WebView) {
        WebView.setWebContentsDebuggingEnabled(isDebuggableApp())
        val s: WebSettings = wv.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = !lockedNoteMode
        if (lockedNoteMode) s.disabledActionModeMenuItems = WebSettings.MENU_ITEM_SHARE or
            WebSettings.MENU_ITEM_WEB_SEARCH or WebSettings.MENU_ITEM_PROCESS_TEXT
        s.cacheMode = WebSettings.LOAD_NO_CACHE
        s.allowFileAccess = false
        s.allowContentAccess = false
        s.mediaPlaybackRequiresUserGesture = true
        s.setSupportZoom(false)
        s.builtInZoomControls = false
        s.textZoom = 100

        s.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        s.setGeolocationEnabled(false)
        s.javaScriptCanOpenWindowsAutomatically = false
        s.setSupportMultipleWindows(false)
        s.blockNetworkLoads = true
        s.safeBrowsingEnabled = false

        CookieManager.getInstance().apply {
            setAcceptCookie(false)
            setAcceptThirdPartyCookies(wv, false)
        }

        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain(RAPIER_HOST)
            .setHttpAllowed(false)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        wv.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse? {
                val response = interceptOfflineResource(view, request, assetLoader) ?: return null
                if (isRapierOrigin(request.url) && request.url.path?.endsWith(".html") == true) {
                    val headers = HashMap(response.responseHeaders ?: emptyMap())
                    headers["Cache-Control"] = "no-store"
                    headers["Content-Security-Policy"] = PAGE_CSP
                    headers["X-Content-Type-Options"] = "nosniff"
                    headers["Referrer-Policy"] = "no-referrer"
                    response.responseHeaders = headers
                }
                return response
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                applyInsetsToPage()
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
            ) {
                super.onReceivedError(view, request, error)
                if (request.isForMainFrame) {
                    handleMainFrameLoadFailure(view, request.url, error.errorCode)
                } else {
                    notifyOfflineResource(view, request.url)
                }
            }

            override fun onReceivedHttpError(
                view: WebView,
                request: WebResourceRequest,
                errorResponse: WebResourceResponse,
            ) {
                super.onReceivedHttpError(view, request, errorResponse)
                if (request.isForMainFrame) {
                    handleMainFrameLoadFailure(
                        view,
                        request.url,
                        errorResponse.statusCode,
                    )
                }
            }

            override fun onRenderProcessGone(
                view: WebView,
                detail: RenderProcessGoneDetail,
            ): Boolean {
                if (::webView.isInitialized && view === webView) {
                    recoverFromRendererLoss(view, detail.didCrash())
                } else {
                    disposeDeadWebView(view)
                }
                return true
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest,
            ): Boolean {
                val u = request.url ?: return true
                val scheme = u.scheme?.lowercase() ?: return true
                if (isRapierAssetUrl(u)) return !request.isForMainFrame
                if (!request.isForMainFrame && u.toString() == "about:srcdoc") return false
                if (scheme in BLOCKED_NAVIGATION_SCHEMES) return true
                if (scheme !in EXTERNAL_LINK_SCHEMES) return true
                if (request.isForMainFrame && request.hasGesture()) {
                    postHostEvent("external.requested", org.json.JSONObject().put("url", u.toString()))
                }
                return true
            }
        }

        wv.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                requestAudioCapture(wv, request)
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest) {
                if (pendingAudioCapture?.second === request) pendingAudioCapture = null
            }

            override fun onConsoleMessage(cm: ConsoleMessage): Boolean {
                if (this@MainActivity.isDebuggableApp()) {
                    Log.d(
                        "RapierWV",
                        "page console event: level=${cm.messageLevel()} line=${cm.lineNumber()}",
                    )
                }
                return true
            }

            override fun onShowFileChooser(
                webView: WebView,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams,
            ): Boolean {
                if (activityDestroyed || webView !== this@MainActivity.webView) return false
                val purpose = FILE_CHOOSER_PURPOSE_ATTACHMENT
                if (fileChooserActive && (fileChooserCallback != null || documentPickerReply != null)) {
                    filePathCallback.onReceiveValue(null)
                    showNativeToast("A file picker is already open. Finish or cancel it first.")
                    return true
                }
                fileChooserCallback = filePathCallback
                fileChooserPurpose = purpose
                fileChooserActive = true
                fileChooserAllowsMultiple = fileChooserParams.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE

                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, fileChooserAllowsMultiple)
                }
                return try {
                    startActivityForResult(intent, REQUEST_FILE_CHOOSER)
                    true
                } catch (_: Throwable) {
                    fileChooserCallback = null
                    fileChooserPurpose = FILE_CHOOSER_PURPOSE_ATTACHMENT
                    fileChooserActive = false
                    fileChooserAllowsMultiple = false
                    false
                }
            }
        }

        wv.setDownloadListener { url, _, _, _, _ ->
            if (lockedNoteMode) return@setDownloadListener
            val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return@setDownloadListener
            if (uri.scheme?.lowercase() !in DOWNLOAD_SCHEMES) return@setDownloadListener
            postHostEvent("external.requested", org.json.JSONObject().put("url", uri.toString()))
        }
    }

    private fun handleMainFrameLoadFailure(view: WebView, url: Uri, code: Int) {
        if (activityDestroyed || webViewLoadFailureHandled ||
            !::webView.isInitialized || view !== webView || !isRapierAssetUrl(url)
        ) return
        webViewLoadFailureHandled = true
        Log.e("RapierWV", "canonical page failed to load: code=$code")
        showNativeToast("${BuildConfig.APP_DISPLAY_NAME} couldn't load the editor")
        finish()
    }

    private fun requestAudioCapture(view: WebView, request: PermissionRequest) {
        if (isWatercolorApp || activityDestroyed || !::webView.isInitialized || view !== webView ||
            !isRapierOrigin(request.origin) || PermissionRequest.RESOURCE_AUDIO_CAPTURE !in request.resources) {
            request.deny(); return
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)); return
        }
        if (pendingAudioCapture != null) { request.deny(); return }
        pendingAudioCapture = view to request
        try { requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST_MICROPHONE) }
        catch (_: Throwable) { pendingAudioCapture = null; request.deny() }
    }

    private fun finishAudioCapturePermission(granted: Boolean) {
        val (view, request) = pendingAudioCapture ?: return
        pendingAudioCapture = null
        if (granted && !activityDestroyed && ::webView.isInitialized && view === webView &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        } else request.deny()
    }

    private fun abandonAudioCapture(view: WebView) {
        val pending = pendingAudioCapture ?: return
        if (pending.first !== view) return
        pendingAudioCapture = null
        try { pending.second.deny() } catch (_: Throwable) {}
    }

    private fun interceptOfflineResource(
        view: WebView,
        request: WebResourceRequest,
        assetLoader: WebViewAssetLoader,
    ): WebResourceResponse? {
        val url = request.url
        val scheme = url.scheme?.lowercase()
        if (!request.isForMainFrame && scheme in setOf("data", "blob")) return null
        if (isRapierOrigin(url) && url.userInfo == null && !request.isForMainFrame &&
            (url.path?.startsWith("/audio/") == true || url.path?.startsWith("/attachments/") == true)) {
            return audioResponse(request)
        }
        if (isRapierOrigin(url) && url.userInfo == null && !request.isForMainFrame &&
            request.method.equals("GET", ignoreCase = true) && ::partPacks.isInitialized &&
            (!isWatercolorApp || PartPacks.forPath(url.path)?.part == "drawing")) {
            partPacks.file(url.path)?.let { file ->
                return WebResourceResponse(
                    "text/plain", "UTF-8", 200, "OK",
                    mapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff"),
                    java.io.FileInputStream(file),
                )
            }
        }
        if (isRapierOrigin(url) && url.userInfo == null && url.path?.startsWith("/assets/") == true &&
            (!request.isForMainFrame || isRapierAssetUrl(url))) {
            assetLoader.shouldInterceptRequest(url)?.let { return it }
        }
        if (isRapierOrigin(url) && url.userInfo == null && !request.isForMainFrame && request.method.equals("GET", ignoreCase = true)) {
            PluginPack.idForPath(url.path)?.let { id ->
                if (::pluginPack.isInitialized) pluginPack.file(id)?.let { file ->
                    return WebResourceResponse(
                        "application/octet-stream", null, 200, "OK",
                        mapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff"),
                        java.io.FileInputStream(file),
                    )
                }
            }
        }
        notifyOfflineResource(view, url)
        return WebResourceResponse(
            "text/plain", "UTF-8", 403, "Offline resource refused",
            mapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff"),
            "${BuildConfig.APP_DISPLAY_NAME} is offline. This resource was not loaded.".byteInputStream(Charsets.UTF_8),
        )
    }

    internal fun audioResponse(request: WebResourceRequest): WebResourceResponse {
        val headers = linkedMapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff", "Accept-Ranges" to "bytes")
        fun refused(code: Int, reason: String) = WebResourceResponse("text/plain", "UTF-8", code, reason, headers, ByteArray(0).inputStream())
        if (isWatercolorApp || lockedNoteMode || lockScreenNotesActive) return refused(403, "Audio unavailable")
        if (request.method !in setOf("GET", "HEAD")) return refused(405, "Method not allowed")
        return try {
            val opened = NativeAudio(notesDirectory(this)).open(request.url.path.orEmpty().removePrefix("/"),
                request.requestHeaders.entries.firstOrNull { it.key.equals("Range", true) }?.value)
            val slice = opened.slice
            headers["Content-Length"] = slice.length.toString()
            if (slice.partial) headers["Content-Range"] = "bytes ${slice.start}-${slice.start + slice.length - 1}/${opened.size}"
            val body = if (request.method == "HEAD") { opened.stream.close(); ByteArray(0).inputStream() } else opened.stream
            WebResourceResponse(opened.mime, null, if (slice.partial) 206 else 200, if (slice.partial) "Partial Content" else "OK", headers, body)
        } catch (error: NativeAudio.Unsatisfiable) {
            headers["Content-Range"] = "bytes */${error.size}"
            refused(416, "Range not satisfiable")
        } catch (_: Exception) { refused(404, "Audio unavailable") }
    }

    private fun notifyOfflineResource(view: WebView, url: Uri) {
        if (url.scheme?.lowercase() !in setOf("http", "https", "ws", "wss") || isRapierOrigin(url)) return
        view.post {
            if (activityDestroyed || !::webView.isInitialized || view !== webView) return@post
            val now = android.os.SystemClock.elapsedRealtime()
            if (now - lastOfflineResourceNoticeAt < 3_000L) return@post
            lastOfflineResourceNoticeAt = now
            showNativeToast("${BuildConfig.APP_DISPLAY_NAME} is offline. Online images and media were not loaded. Add a file from this device instead.")
        }
    }

    private fun isRapierOrigin(url: Uri): Boolean =
        url.scheme.equals("https", ignoreCase = true) &&
            url.host.equals(RAPIER_HOST, ignoreCase = true) &&
            url.port == -1

    private fun isRapierAssetUrl(url: Uri): Boolean =
        isRapierOrigin(url) && url.path == RAPIER_ASSET_PATH

    private fun installWindowInsetsProjection() {
        ViewCompat.setOnApplyWindowInsetsListener(rootView) { _, windowInsets ->
            val bars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val imeVisible = windowInsets.isVisible(WindowInsetsCompat.Type.ime())
            val ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
            val density = resources.displayMetrics.density
            webViewUpdateInsets = intArrayOf(bars.left, bars.top, bars.right, bars.bottom)
            applyWebViewUpdatePadding()
            lastInsetTopDp = bars.top / density
            lastInsetBottomDp = bars.bottom / density
            lastInsetLeftDp = bars.left / density
            lastInsetRightDp = bars.right / density
            lastImeVisible = imeVisible
            lastImeBottomDp = if (imeVisible) ime.bottom / density else 0f
            lastWindowHeightDp = currentWindowHeightPx() / density
            applyInsetsToPage()
            windowInsets
        }
        ViewCompat.requestApplyInsets(rootView)
    }

    private fun applyInsetsToPage() {
        postHostEvent("windowInsets.changed", currentWindowInsets())
    }

    private fun currentWindowHeightPx(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            windowManager.currentWindowMetrics.bounds.height()
        } else {
            @Suppress("DEPRECATION")
            resources.displayMetrics.heightPixels
        }

    internal fun currentWindowInsets(): JSONObject = JSONObject()
        .put("top", lastInsetTopDp.toDouble())
        .put("bottom", lastInsetBottomDp.toDouble())
        .put("left", lastInsetLeftDp.toDouble())
        .put("right", lastInsetRightDp.toDouble())
        .put("imeVisible", lastImeVisible)
        .put("imeBottom", lastImeBottomDp.toDouble())
        .put("windowHeight", lastWindowHeightDp.toDouble())

    internal fun openExternalUri(raw: String): Boolean {
        if (lockedNoteMode) return false
        val uri = runCatching { Uri.parse(raw.trim()) }.getOrNull() ?: return false
        if (uri.scheme?.lowercase() !in EXTERNAL_LINK_SCHEMES) return false
        return try {
            startActivity(
                Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)
            )
            true
        } catch (_: Throwable) { false }
    }

    internal fun onCloseApprovalRefused(view: WebView) {
        val attempt = backAttempt ?: return
        if (attempt.view === view) attempt.closeRefused = true
    }

    internal fun requestCloseNegotiation() {
        if (activityDestroyed || isFinishing || isDestroyed) return
        if (lockedNoteMode) {
            clearBackAttempt()
            closeLockedEditor()
            return
        }
        if (!pageReadyForNotes || hostReplyProxy == null) {
            finish()
            return
        }
        if (::webView.isInitialized && backAttempt == null) {
            backAttempt = BackAttempt(webView, android.os.SystemClock.elapsedRealtime())
        }
        postHostEvent("window.closeRequested")
    }

    internal fun closeRendererTerminal(owner: RapierBridge, view: WebView): Boolean =
        activityDestroyed || isFinishing || isDestroyed || lockedNoteClosing || rendererRecoveryInProgress ||
            !::bridge.isInitialized || bridge !== owner || !::webView.isInitialized || webView !== view

    internal fun ownsCloseRenderer(owner: RapierBridge, view: WebView): Boolean =
        !closeRendererTerminal(owner, view) && pageReadyForNotes && hostReplyProxy != null

    internal fun approveClose(owner: RapierBridge, view: WebView,
        stillApproved: () -> Boolean, commitFinish: () -> Boolean): Boolean {
        if (!ownsCloseRenderer(owner, view) || !stillApproved()) return false
        clearBackAttempt()
        if (!ownsCloseRenderer(owner, view) || !stillApproved()) return false
        if (!commitFinish()) return false
        finish()
        return isFinishing
    }

    internal fun publishBackState(consumes: Boolean) {
        if (activityDestroyed || isFinishing || isDestroyed) return
        pageBackConsumes = consumes
        if (!consumes) clearBackAttempt()
        updateBackCallback()
    }

    internal fun publishGestureExclusion(args: JSONObject) {
        if (Build.VERSION.SDK_INT < 29 || !::webView.isInitialized) return
        val rect = args.optJSONObject("rect")
        val cssWidth = args.optDouble("width", 0.0)
        if (rect == null || cssWidth <= 0 || !cssWidth.isFinite() || lockedNoteMode || lockScreenNotesActive) {
            webView.systemGestureExclusionRects = emptyList(); return
        }
        val scale = webView.width / cssWidth
        fun coordinate(name: String, bound: Int): Int {
            val value = rect.getDouble(name)
            require(value.isFinite())
            return (value * scale).toInt().coerceIn(0, bound)
        }
        val bounds = android.graphics.Rect(coordinate("left", webView.width), coordinate("top", webView.height),
            coordinate("right", webView.width), coordinate("bottom", webView.height))
        webView.systemGestureExclusionRects = if (bounds.isEmpty) emptyList() else listOf(bounds)
    }

    private fun updateBackCallback() {
        if (Build.VERSION.SDK_INT < 33 || activityDestroyed) return
        val callback = pageBackCallback ?: return
        val consume = !webViewUpdateRequired && (pageBackConsumes || !pageReadyForNotes || rendererRecoveryInProgress || lockedNoteMode || lockScreenNotesActive || capturePreparing)
        if (consume == pageBackRegistered) return
        if (consume) onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback)
        else onBackInvokedDispatcher.unregisterOnBackInvokedCallback(callback)
        pageBackRegistered = consume
    }


    private fun installHostTransport(wv: WebView): Boolean {
        return try {
            if (!webViewMeetsFloor(currentWebViewPackage()?.versionName)) return false
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                return false
            }
            if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                @Suppress("DEPRECATION")
                val updated = runCatching { packageManager.getPackageInfo(packageName, 0).let { it.lastUpdateTime > it.firstInstallTime } }.getOrDefault(false)
                WebViewCompat.addDocumentStartJavaScript(
                    wv,
                    "if (window === window.top) {" +
                        (if (isWatercolorApp) " globalThis.__RAPIER_NATIVE_APP = " + JSONObject.quote(BuildConfig.NATIVE_APP) + ";" else "") +
                        " globalThis.__RAPIER_ANDROID_UPDATED = " + updated + "; }",
                    RAPIER_MESSAGE_ORIGINS,
                )
            } else if (isWatercolorApp) return false
            WebViewCompat.addWebMessageListener(
                wv,
                NATIVE_HOST_OBJECT,
                RAPIER_MESSAGE_ORIGINS,
                rapierMessageListener(
                    onBytes = { bytes, replyProxy -> bridge.handleHostFrame(bytes, null) { frame -> postHostFrame(replyProxy, frame) } },
                ) { raw, replyProxy ->
                    hostReplyProxy = replyProxy
                    bridge.handleHostRequest(raw, { response -> postHostMessage(replyProxy, response) }, { frame -> postHostFrame(replyProxy, frame) })
                    if (!isSaveEventAcknowledgement(raw)) {
                        flushPendingSaveEvents(replyProxy)
                    }
                },
            )
            true
        } catch (error: Throwable) {
            Log.e("RapierWV", "typed host messaging unavailable (${error.javaClass.simpleName})")
            false
        }
    }

    private fun rapierMessageListener(
        onBytes: ((ByteArray, JavaScriptReplyProxy) -> Unit)? = null,
        onMessage: (String, JavaScriptReplyProxy) -> Unit,
    ): WebViewCompat.WebMessageListener = object : WebViewCompat.WebMessageListener {
        @SuppressLint("RequiresFeature")
        override fun onPostMessage(
            view: WebView,
            message: WebMessageCompat,
            sourceOrigin: Uri,
            isMainFrame: Boolean,
            replyProxy: JavaScriptReplyProxy,
        ) {
            if (activityDestroyed || !::webView.isInitialized || view !== webView) return
            if (!isMainFrame || !isRapierOrigin(sourceOrigin)) return
            if (message.type == WebMessageCompat.TYPE_ARRAY_BUFFER) {
                if (onBytes == null || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)) return
                val bytes = try { message.arrayBuffer } catch (_: Throwable) { null } ?: return
                onBytes(bytes, replyProxy)
                return
            }
            val raw = try { message.data } catch (_: Throwable) { null } ?: return
            onMessage(raw, replyProxy)
        }
    }

    @SuppressLint("RequiresFeature")
    private fun postHostFrame(proxy: JavaScriptReplyProxy, frame: Any) {
        runOnUiThread {
            try {
                if (activityDestroyed) return@runOnUiThread
                when (frame) {
                    is ByteArray -> proxy.postMessage(frame)
                    is String -> proxy.postMessage(frame)
                }
            } catch (error: Throwable) {
                Log.w("RapierWV", "host frame failed (${error.javaClass.simpleName})")
            }
        }
    }

    @SuppressLint("RequiresFeature")
    private fun postHostMessage(proxy: JavaScriptReplyProxy, message: String) {
        runOnUiThread {
            try {
                if (!activityDestroyed) proxy.postMessage(message)
            } catch (error: Throwable) {
                Log.w("RapierWV", "host response failed (${error.javaClass.simpleName})")
            }
        }
    }

    private fun isSaveEventAcknowledgement(raw: String): Boolean = runCatching {
        NativeTransport.jsonBounded(raw, NativeTransport.CONTROL_LIMIT) && JSONObject(raw).optString("operation") == "document.ackSaveResult"
    }.getOrDefault(false)

    internal fun postHostEvent(name: String, detail: JSONObject = JSONObject()) {
        val message = JSONObject()
            .put("type", "event")
            .put("event", name)
            .put("detail", detail)
            .toString()
        postHostEventMessage(message)
    }

    internal fun postHostEventMessage(message: String) {
        val proxy = hostReplyProxy ?: return
        postHostMessage(proxy, message)
    }

    @SuppressLint("RequiresFeature")
    private fun flushPendingSaveEvents(proxy: JavaScriptReplyProxy) {
        val queued = documents.pendingSaveEventMessages()
        if (queued.isEmpty()) return
        runOnUiThread {
            for (message in queued) {
                if (activityDestroyed || hostReplyProxy !== proxy) return@runOnUiThread
                try {
                    proxy.postMessage(message)
                } catch (error: Throwable) {
                    Log.w("RapierWV", "queued save result delivery failed (${error.javaClass.simpleName})")
                    return@runOnUiThread
                }
            }
        }
    }


    private fun handleNativeIntakeMessage(raw: String, proxy: JavaScriptReplyProxy) {
        if (::bridge.isInitialized && bridge.admitCloseMutation()) documents.onNativeIntakeMessage(raw, proxy)
        else postHostMessage(proxy, JSONObject().put("type", "error")
            .put("message", "The renderer is closing").toString())
    }

    @SuppressLint("RequiresFeature")
    private fun installNativeIntakeTransport(wv: WebView) {
        try {
            WebViewCompat.addWebMessageListener(
                wv,
                NATIVE_INTAKE_OBJECT,
                RAPIER_MESSAGE_ORIGINS,
                rapierMessageListener(onMessage = ::handleNativeIntakeMessage),
            )
            documents.setNativeIntakeMessagingSupported(true)
        } catch (error: Throwable) {
            Log.w("RapierWV", "native intake messaging unavailable (${error.javaClass.simpleName})")
            documents.setNativeIntakeMessagingSupported(false)
        }
    }


    private fun recoverFromRendererLoss(deadView: WebView, didCrash: Boolean) {
        if (::webView.isInitialized && deadView === webView && ::bridge.isInitialized) bridge.disposeCloseAuthority()
        clearBackAttempt()
        if (lockedNoteMode) {
            if (!lockedCloseFinished) {
                lockedNoteStore?.suspendReads()
                showNativeToast("Unlock the note again with your phone")
                finishLockedClose(deadView)
            }
            return
        }
        if (activityDestroyed || isFinishing || isDestroyed) {
            disposeDeadWebView(deadView)
            return
        }

        if (didCrash) {
            val now = android.os.SystemClock.elapsedRealtime()
            if (rendererRecoveryWindowStartedAt == 0L ||
                now - rendererRecoveryWindowStartedAt > RENDERER_RECOVERY_WINDOW_MS) {
                rendererRecoveryWindowStartedAt = now
                rendererRecoveryCount = 0
            }
            rendererRecoveryCount += 1
            if (rendererRecoveryCount > MAX_RENDERER_RECOVERIES) {
                Log.e("RapierWV", "renderer repeatedly crashed; closing safely")
                disposeDeadWebView(deadView)
                showNativeToast("${BuildConfig.APP_DISPLAY_NAME} couldn't restore the editor")
                finish()
                return
            }
        }

        rendererRecoveryInProgress = true
        Log.w(
            "RapierWV",
            if (didCrash) "WebView renderer crashed; recreating" else
                "WebView renderer was reclaimed; recreating",
        )

        fileChooserCallback?.onReceiveValue(null)
        fileChooserCallback = null
        documentPickerReply = null
        nativePrintActive = false
        documents.detachRendererIntake()
        hostReplyProxy = null
        pageReadyForNotes = false
        pageBackConsumes = true
        updateBackCallback()

        val retiredBridge = if (::bridge.isInitialized) bridge else null
        if (retiredBridge != null) {
            try { retiredBridge.destroy() } catch (_: Throwable) {}
        }
        disposeDeadWebView(deadView)
        initializeWebView(replacingDeadRenderer = true)
    }

    private fun disposeDeadWebView(view: WebView) {
        abandonAudioCapture(view)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            try { WebViewCompat.removeWebMessageListener(view, NATIVE_INTAKE_OBJECT) }
            catch (_: Throwable) {}
            try { WebViewCompat.removeWebMessageListener(view, NATIVE_HOST_OBJECT) }
            catch (_: Throwable) {}
        }
        try { rootView.removeView(view) } catch (_: Throwable) {}
        try { view.stopLoading() } catch (_: Throwable) {}
        try { view.removeAllViews() } catch (_: Throwable) {}
        try { view.destroy() } catch (_: Throwable) {}
    }


    @Synchronized
    internal fun printCurrentDocument(documentName: String): Boolean {
        if (nativePrintActive) return false
        val manager = getSystemService(Context.PRINT_SERVICE) as? PrintManager ?: return false
        nativePrintActive = true
        webView.post {
            val safeName = documentName.trim().ifBlank { "document" }
                .replace(PRINT_CONTROL_REGEX, " ")
                .take(120)
            try {
                val delegate = webView.createPrintDocumentAdapter(safeName)
                val adapter = object : PrintDocumentAdapter() {
                    override fun onStart() = delegate.onStart()

                    override fun onLayout(
                        oldAttributes: PrintAttributes?,
                        newAttributes: PrintAttributes,
                        cancellationSignal: CancellationSignal,
                        callback: LayoutResultCallback,
                        extras: Bundle?,
                    ) = delegate.onLayout(
                        oldAttributes,
                        newAttributes,
                        cancellationSignal,
                        callback,
                        extras,
                    )

                    override fun onWrite(
                        pages: Array<out PageRange>,
                        destination: ParcelFileDescriptor,
                        cancellationSignal: CancellationSignal,
                        callback: WriteResultCallback,
                    ) = delegate.onWrite(
                        pages,
                        destination,
                        cancellationSignal,
                        callback,
                    )

                    override fun onFinish() {
                        try {
                            delegate.onFinish()
                        } finally {
                            finishNativePrint()
                        }
                    }
                }

                manager.print(
                    safeName,
                    adapter,
                    PrintAttributes.Builder().build(),
                )
            } catch (t: Throwable) {
                Log.w("RapierWV", "print job creation failed (${t.javaClass.simpleName})")
                nativePrintActive = false
                postHostEvent("document.printFailed")
            }
        }
        return true
    }

    private fun finishNativePrint() {
        if (!nativePrintActive) return
        nativePrintActive = false
        if (!::webView.isInitialized) return
        webView.removeCallbacks(printFallback)
        webView.post { postHostEvent("document.printFinished") }
    }

    internal fun onRapierPageReady() {
        if (!::webView.isInitialized || activityDestroyed) return
        rendererRecoveryInProgress = false
        pageReadyForNotes = true
        updateBackCallback()
        if (!isWatercolorApp && reminderActionsWaiting()) postHostEvent("reminders.actionsChanged")
        if (lockScreenNotesActive && captureToken == null) {
            unlockNotes { unlocked -> if (!unlocked && !moveTaskToBack(true)) finish() }
        }
        pendingNotesKind?.let { kind -> pendingNotesKind = null; sendOrQueueNotesStart(kind) }
        pendingProFeature?.let { feature -> pendingProFeature = null; sendOrQueueProOpen(feature) }
        if (!lockedNoteMode) offerSharedNotes()
        while (pendingWidgetNotes.isNotEmpty()) pendingWidgetNotes.removeFirst().let { (file, id) -> sendOrQueueWidgetOpen(file, id) }
        val readyView = webView
        readyView.postDelayed({
            if (!activityDestroyed && ::webView.isInitialized && webView === readyView) {
                rendererRecoveryCount = 0
                rendererRecoveryWindowStartedAt = 0L
            }
        }, RENDERER_STABLE_RESET_MS)
        if (!fullyDrawnReported) {
            fullyDrawnReported = true
            reportFullyDrawn()
        }
    }


    @SuppressLint("GestureBackNavigation")
    @Deprecated("The system calls this below API 33; from 33 the registered back-invoked callback runs.")
    override fun onBackPressed() { handleBack() }

    private fun currentBackAttempt(attempt: BackAttempt): Boolean =
        backAttempt === attempt && !activityDestroyed && !isFinishing && !isDestroyed &&
            ::webView.isInitialized && attempt.view === webView

    private fun clearBackAttempt() {
        backAttempt = null
        val dialog = backWaitDialog
        backWaitDialog = null
        dialog?.dismiss()
    }

    private fun offerBackWaitChoice(attempt: BackAttempt) {
        if (!currentBackAttempt(attempt) || !activityResumed || backWaitDialog != null) return
        var choice: AlertDialog? = null
        fun currentChoice() = currentBackAttempt(attempt) && backWaitDialog === choice
        fun keepWaiting() {
            if (!currentChoice()) return
            attempt.startedAt = android.os.SystemClock.elapsedRealtime()
            attempt.closeRefused = false
            backWaitDialog = null
        }
        choice = AlertDialog.Builder(this)
            .setTitle("Still waiting for ${BuildConfig.APP_DISPLAY_NAME}")
            .setMessage("Your latest changes may still be saving. Keep waiting, or move ${BuildConfig.APP_DISPLAY_NAME} to the background? Android may stop background apps before saving finishes.")
            .setPositiveButton("Keep waiting") { _, _ -> keepWaiting() }
            .setNegativeButton("Go to background") { _, _ ->
                if (currentChoice()) {
                    clearBackAttempt()
                    if (!moveTaskToBack(true)) finish()
                }
            }
            .setOnCancelListener { keepWaiting() }
            .create()
        backWaitDialog = choice
        choice.show()
    }

    private fun handleBack() {
        if (activityDestroyed || isFinishing || isDestroyed) return
        if (webViewUpdateRequired) {
            clearBackAttempt()
            finish()
            return
        }
        if (lockScreenNotesActive && capturePreparing) { if (!moveTaskToBack(true)) finish(); return }
        if (!::webView.isInitialized || !pageReadyForNotes) {
            clearBackAttempt()
            requestCloseNegotiation()
            return
        }
        val view = webView
        if (backAttempt?.view !== view) clearBackAttempt()
        val attempt = backAttempt ?: BackAttempt(view, android.os.SystemClock.elapsedRealtime()).also { backAttempt = it }
        if (attempt.closeRefused || android.os.SystemClock.elapsedRealtime() - attempt.startedAt >= 5_000L) {
            offerBackWaitChoice(attempt)
            return
        }
        if (attempt.evaluating || backWaitDialog != null) return
        attempt.evaluating = true
        try {
            view.evaluateJavascript(
                "Boolean(window.Rapier && Rapier.shell && Rapier.shell.handleBack && Rapier.shell.handleBack())"
            ) { result ->
                if (!currentBackAttempt(attempt)) return@evaluateJavascript
                attempt.evaluating = false
                if (result == "true") { clearBackAttempt(); return@evaluateJavascript }
                requestCloseNegotiation()
            }
        } catch (error: Throwable) {
            if (!currentBackAttempt(attempt)) return
            attempt.evaluating = false
            Log.w("RapierWV", "back handling failed (${error.javaClass.simpleName})")
            requestCloseNegotiation()
        }
    }

    internal fun launchOriginalFolderPicker(intent: Intent) {
        check(!lockedNoteMode && !fileChooserActive && !savePickerActive)
        fileChooserActive = true
        try { startActivityForResult(intent, REQUEST_ORIGINAL_FOLDER) }
        catch (error: Exception) { fileChooserActive = false; throw error }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == LockedNotes.CREDENTIAL_REQUEST) {
            val reply = lockedCredentialReply; lockedCredentialReply = null
            reply?.invoke(if (resultCode == RESULT_OK) runCatching { LockedNotes.key(this) } else Result.failure(IllegalStateException("Unlock canceled")))
            return
        }
        when (requestCode) {
            REQUEST_ORIGINAL_FOLDER -> {
                fileChooserActive = false
                if (::bridge.isInitialized) bridge.originalFolder?.selected(resultCode, data)
                else if (resultCode == RESULT_OK) showNativeToast("Choose the folder again")
            }
            REQUEST_VOICE_DIALOG -> {
                val reply = voiceDialogReply; voiceDialogReply = null
                val text = if (resultCode == RESULT_OK) data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.trim().orEmpty() else ""
                reply?.invoke(JSONObject().put("text", text))
            }
            REQUEST_FILE_CHOOSER -> finishFileChooser(resultCode, data)
            REQUEST_SAVE_AS -> finishSaveAs(resultCode, data)
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
        when (requestCode) {
            REQUEST_MICROPHONE -> finishAudioCapturePermission(granted)
            REQUEST_NOTIFICATIONS -> finishReminderPermission()
        }
    }

    private fun finishFileChooser(resultCode: Int, data: Intent?) {
        if (!fileChooserActive) return
        fileChooserActive = false
        val allowMultiple = fileChooserAllowsMultiple
        fileChooserAllowsMultiple = false
        val cb = fileChooserCallback
        fileChooserCallback = null
        val purpose = fileChooserPurpose
        fileChooserPurpose = FILE_CHOOSER_PURPOSE_ATTACHMENT
        val reply = documentPickerReply
        documentPickerReply = null
        val document = purpose == FILE_CHOOSER_PURPOSE_OPEN || purpose == FILE_CHOOSER_PURPOSE_COMPARE
        val selected: List<Uri?>? = if (resultCode == Activity.RESULT_OK) {
            val clip = data?.clipData
            val directUri = data?.data
            when {
                clip != null -> if (!allowMultiple && clip.itemCount > 1) null
                    else List(clip.itemCount) { i -> clip.getItemAt(i).uri }
                directUri != null -> listOf(directUri)
                else -> null
            }
        } else null
        if (resultCode == Activity.RESULT_OK &&
            (selected.isNullOrEmpty() || selected.any { it?.scheme?.lowercase() != "content" })
        ) {
            cb?.onReceiveValue(null)
            reply?.invoke(JSONObject().put("cancelled", true))
            showNativeToast("The picker returned an invalid file selection. Choose the files again.")
            return
        }
        val uris = selected?.filterNotNull()?.toTypedArray()
        val firstUri = uris?.firstOrNull()
        if (document) {
            cb?.onReceiveValue(null)
            if (firstUri == null || purpose == FILE_CHOOSER_PURPOSE_COMPARE && reply == null) {
                reply?.invoke(JSONObject().put("cancelled", true))
                if (firstUri != null) showNativeToast("Choose the file to compare again")
                return
            }
            documents.queueUriIntake(firstUri, grantedFlags = data?.flags ?: 0, mimeHint = data?.type)
            reply?.invoke(JSONObject().put("started", true))
            return
        }
        if (firstUri != null) {
            if (cb == null) {
                showNativeToast("Choose the file again")
                return
            }
        }
        cb?.onReceiveValue(uris)
    }

    private fun finishSaveAs(resultCode: Int, data: Intent?) {
        savePickerActive = false
        val uri = if (resultCode == Activity.RESULT_OK) data?.data else null
        val result = PendingSaveResult(java.util.UUID.randomUUID().toString(), uri, data?.flags ?: 0)
        persistPendingSaveResult(result)
        if (::bridge.isInitialized) {
            documents.completePendingSave(result.uri, result.grantFlags) { clearPendingSaveResult(result.id) }
        } else {
            pendingSaveResult = result
        }
    }

    private fun persistPendingSaveResult(result: PendingSaveResult): Unit = synchronized(savePickerResultLock) {
        val record = JSONObject()
            .put("version", 1)
            .put("id", result.id)
            .put("uri", result.uri?.toString() ?: JSONObject.NULL)
            .put("grantFlags", result.grantFlags)
        prefs.edit()
            .putString(RapierState.PENDING_SAVE_RESULT, record.toString())
            .commit()
    }

    private fun restorePendingSaveResult(): PendingSaveResult? = synchronized(savePickerResultLock) {
        val raw = prefs.safeString(RapierState.PENDING_SAVE_RESULT) ?: return@synchronized null
        val result = runCatching {
            val record = JSONObject(raw)
            require(record.optInt("version") == 1)
            val id = record.getString("id")
            require(java.util.UUID.fromString(id).toString() == id)
            val rawUri = if (record.isNull("uri")) null else record.getString("uri")
            PendingSaveResult(id, rawUri?.let(Uri::parse), record.optInt("grantFlags"))
        }.getOrNull()
        if (result == null) clearPendingSaveResult()
        result
    }

    private fun clearPendingSaveResult(id: String? = null): Unit = synchronized(savePickerResultLock) {
        if (id != null && runCatching { JSONObject(prefs.safeString(RapierState.PENDING_SAVE_RESULT) ?: "")
                .optString("id") }.getOrNull() != id) return@synchronized
        prefs.edit().remove(RapierState.PENDING_SAVE_RESULT).commit()
    }

    internal fun launchSaveAs(intent: Intent) {
        check(!savePickerActive) { "save picker is already active" }
        savePickerActive = true
        try {
            startActivityForResult(intent, REQUEST_SAVE_AS)
        } catch (error: Throwable) {
            savePickerActive = false
            throw error
        }
    }


    private fun handleLaunchIntent(intent: Intent?) {
        if (intent == null) return
        if (isWatercolorApp) {
            if (intent.action == Intent.ACTION_VIEW) {
                val data = intent.data ?: return
                if (data.scheme?.lowercase() == "content")
                    documents.queueUriIntake(data, grantedFlags = intent.flags, mimeHint = intent.type)
            }
            return
        }
        val capture = intent.action == Intent.ACTION_CREATE_NOTE || intent.action == RapierLaunchActivity.ACTION_LOCK_NOTE
        if (lockScreenNotesActive && !(capture && (getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager)?.isKeyguardLocked == true)) {
            unlockNotes { unlocked -> if (unlocked) handleLaunchIntent(intent) }
            return
        }
        when (intent.action) {
            in SHARE_ACTIONS -> {
                val id = launchShareId ?: java.util.UUID.randomUUID().toString().also { launchShareId = it }
                documents.execute({
                    if (!shareInbox.contains(id) && !shareInbox.contains(NativeShareInbox.CONVERT + id)) {
                        val inputs = documents.sharedInputsFromIntent(intent)
                        shareInbox.stage(if (sharesToConverter(intent, inputs)) NativeShareInbox.CONVERT + id else id, inputs)
                    }
                    JSONObject()
                },
                    { runOnUiThread { offerSharedNotes() } },
                    { runOnUiThread { showNativeToast("The shared files could not be kept. Share them again from the source app.") } })
            }
            "app.rapier.action.NEW_NOTE" -> sendOrQueueWidgetOpen("note", null)
            "app.rapier.action.NEW_DRAWING" -> sendOrQueueNotesStart("draw")
            VOICE_NOTE_ACTION -> if ((getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager)?.isKeyguardLocked != true) sendOrQueueNotesStart("voice")
            ProGate.ACTION_OPEN_PRO -> sendOrQueueProOpen(
                intent.getStringExtra(ProGate.EXTRA_FEATURE)?.takeIf { it == ProGate.WIDGET || it == RapierProducts.FEATURE_SYNC } ?: ProGate.WIDGET)
            Intent.ACTION_VIEW -> {
                val data = intent.data ?: run { documents.intakeTrace("VIEW arrived with no data"); return }
                documents.intakeTrace("VIEW arrived: ${data.scheme ?: "no scheme"}, ${intent.type ?: "no type"}, page ${if (pageReadyForNotes) "up" else "not up yet"}")
                if (data.scheme?.lowercase() == "web+rapier") {
                    admitProtocolUrl(data)
                } else if (data.scheme?.lowercase() == "content" && mayBeJpegXl(data, intent.type)) {
                    val id = launchShareId ?: java.util.UUID.randomUUID().toString().also { launchShareId = it }
                    val flags = intent.flags; val type = intent.type
                    documents.execute({
                        val batch = NativeShareInbox.CONVERT + id
                        if (shareInbox.contains(batch)) JSONObject().put("converter", true)
                        else documents.viewedJpegXlFromUri(data, type)?.let { input ->
                            shareInbox.stage(batch, listOf(input)); JSONObject().put("converter", true)
                        } ?: JSONObject().put("converter", false)
                    },
                        { result -> runOnUiThread {
                            if (result.optBoolean("converter")) offerSharedNotes()
                            else if (!activityDestroyed) documents.queueUriIntake(data, grantedFlags = flags, mimeHint = type)
                        } },
                        { runOnUiThread { showNativeToast("The file could not be opened. Open it again from the source app.") } })
                } else if (data.scheme?.lowercase() == "content") {
                    documents.queueUriIntake(data, grantedFlags = intent.flags, mimeHint = intent.type)
                } else {
                    showNativeToast("Rapier can only open a file another app hands over as a document")
                }
            }
            RapierLaunchActivity.ACTION_LOCK_NOTE -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                val locked = (getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager)?.isKeyguardLocked() == true
                if (!locked) return
                lockScreenNotesActive = true
                captureToken = java.util.UUID.randomUUID().toString()
                capturePreparing = true
                if (::webView.isInitialized) webView.visibility = android.view.View.INVISIBLE
                setShowWhenLocked(true)
                setTurnScreenOn(true)
                sendOrQueueNotesStart("voice")
            }
            Intent.ACTION_CREATE_NOTE -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val locked = (getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager)
                    ?.isKeyguardLocked() == true
                val launch = ProGate.createNote(locked)
                if (launch == ProGate.CreateNote.CAPTURE_OVER_LOCK) {
                    lockScreenNotesActive = true
                    captureToken = java.util.UUID.randomUUID().toString()
                    capturePreparing = true
                    if (::webView.isInitialized) webView.visibility = android.view.View.INVISIBLE
                    setShowWhenLocked(true)
                    setTurnScreenOn(true)
                }
                val stylus = intent.getBooleanExtra(Intent.EXTRA_USE_STYLUS_MODE, false)
                sendOrQueueNotesStart(if (stylus) "draw" else if (launch == ProGate.CreateNote.CAPTURE_OVER_LOCK) "voice" else "note")
            }
            RapierNotesWidget.ACTION_OPEN -> {
                val file = intent.getStringExtra("file") ?: ""
                val id = intent.getStringExtra("id")
                if ((file in setOf("", "note") && id == null) || (widgetNoteName(file) && id != null && widgetNoteId(id)))
                    sendOrQueueWidgetOpen(file, id)
            }
            RapierReminders.ACTION_OPEN_REMINDER -> {
                val file = intent.getStringExtra(RapierReminders.EXTRA_FILE)
                val id = intent.getStringExtra(RapierReminders.EXTRA_ID)
                if (file != null && widgetNoteName(file) && id != null && widgetNoteId(id))
                    sendOrQueueWidgetOpen(file, id)
            }
        }
        updateBackCallback()
    }

    private fun sendOrQueueNotesStart(kind: String) {
        if (activityDestroyed || !pageReadyForNotes || !::webView.isInitialized) {
            pendingNotesKind = kind
            return
        }
        webView.evaluateJavascript(
            "Boolean(window.rapierNotesStart && (window.rapierNotesStart(" +
                JSONObject.quote(kind) + "," + (captureToken?.let { JSONObject.quote(it) } ?: "null") + "), true))",
            null,
        )
    }

    private fun sendOrQueueProOpen(feature: String) {
        if (activityDestroyed || !pageReadyForNotes || !::webView.isInitialized) {
            pendingProFeature = feature; return
        }
        webView.evaluateJavascript("window.rapierProOpen && window.rapierProOpen(" + JSONObject.quote(feature) + ");", null)
    }

    private fun sendOrQueueWidgetOpen(file: String, id: String?) {
        if (activityDestroyed || !pageReadyForNotes || !::webView.isInitialized) {
            pendingWidgetNotes.addLast(file to id); return
        }
        webView.evaluateJavascript(
            "window.rapierNotesWidgetOpen && window.rapierNotesWidgetOpen(" +
                JSONObject.quote(file) + "," + (id?.let { JSONObject.quote(it) } ?: "null") + ");", null,
        )
    }

    private fun offerSharedNotes() {
        if (isWatercolorApp || activityDestroyed || !pageReadyForNotes || !::webView.isInitialized || lockScreenNotesActive) return
        val shares = shareInbox.list()
        val notes = if (shares.any { !it.id.startsWith(NativeShareInbox.CONVERT) }) "window.rapierNotesReceiveShares && window.rapierNotesReceiveShares();" else ""
        val converter = if (shares.any { it.id.startsWith(NativeShareInbox.CONVERT) }) "window.rapierJxlReceiveShares && window.rapierJxlReceiveShares();" else ""
        if (notes.isNotEmpty() || converter.isNotEmpty()) webView.evaluateJavascript(notes + converter, null)
    }

    internal fun notesWorkWaiting(): Boolean =
        shareInbox.list().any { !it.id.startsWith(NativeShareInbox.CONVERT) } || reminderActionsWaiting()

    private fun reminderActionsWaiting(): Boolean =
        runCatching { RapierReminders.pendingActions(applicationContext).getJSONArray("actions").length() > 0 }.getOrDefault(false)

    internal fun captureReady(token: String, ready: Boolean) {
        if (token != captureToken || !capturePreparing) return
        if (!ready) {
            capturePreparing = false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) { setShowWhenLocked(false); setTurnScreenOn(false) }
            showNativeToast("The capture could not be opened; your existing work was kept")
            unlockNotes { unlocked -> if (!unlocked && !moveTaskToBack(true)) finish() }
            return
        }
        val view = webView
        view.postVisualStateCallback(0, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) {
                if (captureToken != token || activityDestroyed || webView !== view) return
                capturePreparing = false
                if (unlockWaiters.isEmpty()) view.visibility = android.view.View.VISIBLE
            }
        })
    }

    internal fun unlockNotes(done: (Boolean) -> Unit) = unlockNotesKeyguard(done)

    private fun reconcileLockScreenCapture() {
        if (!lockScreenNotesActive || activityDestroyed) return
        val keyguard = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager ?: return
        if (!keyguard.isKeyguardLocked && !keyguard.isDeviceLocked) unlockNotes {}
    }

    private fun endLockScreenCapture() {
        val token = captureToken
        lockScreenNotesActive = false; captureToken = null; capturePreparing = false
        if (token != null && !activityDestroyed && pageReadyForNotes && ::webView.isInitialized) webView.evaluateJavascript(
            "window.rapierNotesUnlocked && window.rapierNotesUnlocked(" + JSONObject.quote(token) + ");", null)
    }

    private fun unlockNotesKeyguard(done: (Boolean) -> Unit) {
        runOnUiThread {
            if (activityDestroyed || isFinishing) { done(false); return@runOnUiThread }
            val keyguard = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
            if (!keyguard.isKeyguardLocked && !keyguard.isDeviceLocked) {
                endLockScreenCapture()
                updateBackCallback()
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) { setShowWhenLocked(false); setTurnScreenOn(false) }
                if (::webView.isInitialized) webView.visibility = android.view.View.VISIBLE
                done(true); return@runOnUiThread
            }
            unlockWaiters.add(done)
            if (unlockWaiters.size > 1) return@runOnUiThread
            if (::webView.isInitialized) webView.visibility = android.view.View.INVISIBLE
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) { setShowWhenLocked(false); setTurnScreenOn(false) }
            fun settle(succeeded: Boolean) {
                val allowed = succeeded && !keyguard.isDeviceLocked && !keyguard.isKeyguardLocked && !activityDestroyed
                if (allowed) endLockScreenCapture()
                updateBackCallback()
                if (::webView.isInitialized && !capturePreparing) webView.visibility = android.view.View.VISIBLE
                if (!allowed && lockScreenNotesActive && !capturePreparing && !activityDestroyed &&
                    Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) setShowWhenLocked(true)
                val waiting = unlockWaiters.toList(); unlockWaiters.clear(); waiting.forEach { it(allowed) }
            }
            try {
                keyguard.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
                    override fun onDismissSucceeded() = settle(true)
                    override fun onDismissCancelled() = settle(false)
                    override fun onDismissError() = settle(false)
                })
            } catch (_: Throwable) { settle(false) }
        }
    }

    internal fun showNativeToast(message: String) {
        runOnUiThread {
            if (!activityDestroyed) {
                Toast.makeText(applicationContext, message, Toast.LENGTH_LONG).show()
            }
        }
    }

    internal fun notifySaveRecoveryPending() {
        showNativeToast(
            "${BuildConfig.APP_DISPLAY_NAME} kept the previous file's recovery copy and will retry safely when you return; use Save As to protect current edits"
        )
    }

    internal fun notifySaveRecoveryResolved(restoredCount: Int) {
        val message = when (restoredCount) {
            0 -> "${BuildConfig.APP_DISPLAY_NAME} verified the interrupted save"
            1 -> "${BuildConfig.APP_DISPLAY_NAME} restored the previous file after the interrupted save"
            else -> "${BuildConfig.APP_DISPLAY_NAME} restored $restoredCount previous files after interrupted saves"
        }
        showNativeToast(message)
    }

    private fun admitProtocolUrl(data: Uri) {
        val target = data.toString().replaceFirst(
            RAPIER_PROTOCOL_PREFIX_REGEX,
            "",
        )
        val scheme = runCatching { Uri.parse(target).scheme?.lowercase() }.getOrNull()
        if (target.isBlank() || target.length > MAX_PROTOCOL_URL_CHARS ||
            !RAPIER_AUTOLINK_REGEX.matches(target) ||
            scheme !in EXTERNAL_LINK_SCHEMES
        ) {
            showNativeToast("Shared URL is not supported")
            return
        }
        documents.queueTextIntake("<$target>\n", "shared-url.md", transient = true)
    }

    private fun notesRoleManager(): RoleManager? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            getSystemService(RoleManager::class.java)
        } else null

    internal fun notesRoleAvailable(): Boolean =
        if (!isWatercolorApp && Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            try { notesRoleManager()?.isRoleAvailable(RoleManager.ROLE_NOTES) == true }
            catch (_: Throwable) { false }
        } else false

    internal fun requestNotesRole(): JSONObject {
        if (isWatercolorApp || Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            return JSONObject().put("available", false).put("held", false)
        }
        val roleManager = notesRoleManager()
        val held = try { roleManager?.isRoleHeld(RoleManager.ROLE_NOTES) == true } catch (_: Throwable) { false }
        val available = try { roleManager?.isRoleAvailable(RoleManager.ROLE_NOTES) == true } catch (_: Throwable) { false }
        var opened = false
        if (roleManager != null && available && !held) {
            opened = try { startActivity(Intent(android.provider.Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS)); true }
            catch (_: Throwable) { false }
        }
        return JSONObject().put("available", available).put("held", held).put("settings", opened)
    }

    internal fun openSyncCompanion(reply: (JSONObject) -> Unit) {
        check(!isWatercolorApp) { "unsupported operation" }
        RapierSyncClient.query(this, billing.syncEntitlement) { status ->
            if (isFinishing || isDestroyed) {
                reply(JSONObject().put("state", "ready").put("opened", false).put("protocolCompatible", false)
                    .put("configured", false).put("code", "CANCELLED").put("reason", "Rapier closed before the sync check finished. No note was sent."))
                return@query
            }
            val result = if (status.ok || status.state != "ready") RapierSyncLink.open(this) else RapierSyncLink.Opened(status.state, false)
            if (!status.ok && status.reason.isNotEmpty() && !isFinishing && !isDestroyed) {
                android.widget.Toast.makeText(this, status.reason, android.widget.Toast.LENGTH_LONG).show()
            }
            reply(JSONObject().put("state", result.state).put("opened", result.opened).put("listing", result.listing)
                .put("protocolCompatible", status.ok).put("configured", status.configured)
                .put("code", status.code).put("reason", status.reason))
        }
    }

    internal fun scheduleReminders(rows: List<ReminderRow>): JSONObject = RapierReminders.sync(applicationContext, rows)

    internal fun requestReminderPermission(reply: (Result<JSONObject>) -> Unit) {
        runOnUiThread {
            if (activityDestroyed) { reply(Result.failure(IllegalStateException("Rapier is closing"))); return@runOnUiThread }
            reminderPermissionReplies.add(reply)
            if (reminderPermissionReplies.size > 1) return@runOnUiThread
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
                ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED ||
                prefs.getBoolean("reminder_notification_permission_asked", false)
            ) { finishReminderPermission(); return@runOnUiThread }
            try {
                check(prefs.edit().putBoolean("reminder_notification_permission_asked", true).commit()) { "The reminder permission choice could not be stored" }
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATIONS)
            } catch (error: Throwable) {
                prefs.edit().remove("reminder_notification_permission_asked").commit()
                val replies = reminderPermissionReplies.toList(); reminderPermissionReplies.clear()
                replies.forEach { it(Result.failure(error)) }
            }
        }
    }

    private fun finishReminderPermission() {
        val replies = reminderPermissionReplies.toList(); reminderPermissionReplies.clear()
        documents.execute({ RapierReminders.refresh(applicationContext) },
            { result -> replies.forEach { it(Result.success(result)) } },
            { error -> replies.forEach { it(Result.failure(error)) }; Log.w("RapierReminders", "Reminder permission refresh failed (${error.javaClass.simpleName})") })
    }

    internal fun mediaPlaying(playing: Boolean) {
        mediaPlaying = playing
        releaseWebViewHold()
    }

    internal fun voiceDialog(language: String, reply: (JSONObject) -> Unit) {
        voiceDialogReply?.invoke(JSONObject().put("text", ""))
        voiceDialogReply = reply
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language.ifBlank { "en-US" })
            .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
        try { startActivityForResult(intent, REQUEST_VOICE_DIALOG) }
        catch (_: Throwable) { voiceDialogReply = null; reply(JSONObject().put("text", "").put("unavailable", true)) }
    }

    internal fun voiceCapturing(on: Boolean) {
        val apply = {
            voiceCapturing = on
            if (on && !activityDestroyed) {
                window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } else {
                window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
            releaseWebViewHold()
        }
        if (Looper.myLooper() == Looper.getMainLooper()) apply() else runOnUiThread(apply)
    }

    private fun releaseWebViewHold() {
        if (!mediaPlaying && !voiceCapturing && webViewPauseHeld && !activityResumed && ::webView.isInitialized) {
            webViewPauseHeld = false
            try { webView.onPause() } catch (_: Throwable) {}
        }
    }

    internal fun openMicrophoneSettings(): Boolean = openSettings(
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))

    internal fun openAppStorageSettings(): String {
        val target = Uri.parse(RapierStorageAccount.appStorageTarget(packageName))
        val storage = Intent("android.settings.APP_STORAGE_SETTINGS").apply {
            data = target
            putExtra("android.provider.extra.APP_PACKAGE", packageName)
        }
        if (openSettings(storage)) return "storage"
        if (openSettings(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, target))) return "app-info"
        return "unavailable"
    }

    internal fun openReminderSettings(kind: String): Boolean = when (kind) {
        "notifications" -> openSettings(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
        "exact" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
            openSettings(Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:$packageName"))) else false
        else -> throw IllegalArgumentException("Unknown reminder setting")
    }

    private fun openSettings(intent: Intent): Boolean = try {
        check(!activityDestroyed) { "Rapier is closing" }
        startActivity(intent)
        true
    } catch (_: android.content.ActivityNotFoundException) { false }
      catch (_: SecurityException) { false }

    private fun publishedDark(): Boolean {
        val saved = getSharedPreferences(RapierState.STORE, MODE_PRIVATE).safeString(RapierState.WINDOW_THEME)
        if (saved == "dark") return true
        if (saved == "light") return false
        return resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK != Configuration.UI_MODE_NIGHT_NO
    }

    private fun windowColor(dark: Boolean): Int = if (dark) 0xFF000000.toInt() else 0xFFFFFFFF.toInt()

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).roundToInt()

    private fun applyWebViewUpdatePadding() {
        val container = webViewUpdateView ?: return
        container.setPadding(
            webViewUpdateInsets[0] + dp(28),
            webViewUpdateInsets[1] + dp(32),
            webViewUpdateInsets[2] + dp(28),
            webViewUpdateInsets[3] + dp(32),
        )
    }

    private fun styleWebViewUpdateScreen(dark: Boolean) {
        val container = webViewUpdateView ?: return
        container.setBackgroundColor(windowColor(dark))
        webViewUpdateMessage?.setTextColor(if (dark) 0xFFFFFFFF.toInt() else 0xFF111111.toInt())
        webViewUpdateButton?.apply {
            setTextColor(if (dark) 0xFF000000.toInt() else 0xFFFFFFFF.toInt())
            background = GradientDrawable().apply {
                cornerRadius = dp(12).toFloat()
                setColor(if (dark) 0xFFFFFFFF.toInt() else 0xFF111111.toInt())
            }
        }
    }

    private fun webViewProviderName(): String = runCatching {
        currentWebViewPackage()?.applicationInfo?.loadLabel(packageManager)?.toString()
    }.getOrNull()?.takeIf { it.isNotBlank() } ?: "Android System WebView"

    private fun openWebViewUpdatePage() {
        val provider = webViewProviderPackage(currentWebViewPackage()?.packageName)
        val market = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$provider"))
        try {
            launchExternalIntent(market)
        } catch (_: ActivityNotFoundException) {
            runCatching {
                launchExternalIntent(
                    Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=$provider"))
                        .addCategory(Intent.CATEGORY_BROWSABLE),
                )
            }
        }
    }

    private fun showWebViewUpdateScreen() {
        val updateText = "Update ${webViewProviderName()} in Google Play to use ${BuildConfig.APP_DISPLAY_NAME}."
        if (webViewUpdateView != null) {
            webViewUpdateMessage?.text = updateText
            styleWebViewUpdateScreen(publishedDark())
            applyWebViewUpdatePadding()
            return
        }
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
        }
        val message = TextView(this).apply {
            tag = WEBVIEW_UPDATE_MESSAGE_TAG
            text = updateText
            textSize = 17f
            gravity = Gravity.CENTER_HORIZONTAL
            setLineSpacing(0f, 1.35f)
            maxWidth = dp(360)
        }
        val updateButton = Button(this).apply {
            tag = WEBVIEW_UPDATE_BUTTON_TAG
            text = "Update"
            isAllCaps = false
            textSize = 16f
            typeface = Typeface.DEFAULT_BOLD
            minHeight = dp(52)
            minimumHeight = dp(52)
            minWidth = dp(168)
            minimumWidth = dp(168)
            setPadding(dp(28), dp(14), dp(28), dp(14))
            setOnClickListener { openWebViewUpdatePage() }
        }
        container.addView(
            message,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT),
        )
        container.addView(
            updateButton,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                topMargin = dp(24)
            },
        )
        webViewUpdateView = container
        webViewUpdateMessage = message
        webViewUpdateButton = updateButton
        styleWebViewUpdateScreen(publishedDark())
        applyWebViewUpdatePadding()
        rootView.addView(
            container,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
        )
    }

    private fun clearWebViewUpdateScreen() {
        webViewUpdateView?.let { if (::rootView.isInitialized) rootView.removeView(it) }
        webViewUpdateView = null
        webViewUpdateMessage = null
        webViewUpdateButton = null
    }

    internal fun paintWindowTheme(dark: Boolean) {
        val color = windowColor(dark)
        window.decorView.setBackgroundColor(color)
        if (::rootView.isInitialized) rootView.setBackgroundColor(color)
        if (!webViewUpdateRequired && ::webView.isInitialized) webView.setBackgroundColor(color)
        styleWebViewUpdateScreen(dark)
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    internal fun applyPublishedTheme(dark: Boolean) {
        getSharedPreferences(RapierState.STORE, MODE_PRIVATE).edit()
            .putString(RapierState.WINDOW_THEME, if (dark) "dark" else "light")
            .apply()
        paintWindowTheme(dark)
    }

    internal fun restoreLauncherIcon() {
        if (::bridge.isInitialized) bridge.restoreLauncherIcon()
    }

}


internal const val WEBVIEW_MARKET_URL = "market://details?id=com.google.android.webview"
internal const val WEBVIEW_PLAY_WEB_URL = "https://play.google.com/store/apps/details?id=com.google.android.webview"
internal const val WEBVIEW_UPDATE_MESSAGE_TAG = "webview_update_message"
internal const val WEBVIEW_UPDATE_BUTTON_TAG = "webview_update_button"
internal const val WEBVIEW_FLOOR_MAJOR = 140
internal fun webViewMeetsFloor(versionName: String?): Boolean {
    val major = versionName?.substringBefore('.')?.trim()?.toIntOrNull() ?: return true
    return major >= WEBVIEW_FLOOR_MAJOR
}
internal fun webViewProviderPackage(current: String?): String =
    current?.takeIf { it.length in 3..255 && WEBVIEW_PROVIDER_PACKAGE_REGEX.matches(it) } ?: "com.google.android.webview"
private val WEBVIEW_PROVIDER_PACKAGE_REGEX = Regex("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z0-9_]+)+")
private const val RAPIER_HOST = "appassets.androidplatform.net"
private const val PAGE_CSP = "default-src 'none'; frame-src 'self'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob:; font-src data:; connect-src 'self'; worker-src 'self' blob:; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
private const val RAPIER_ORIGIN = "https://$RAPIER_HOST"
private const val RAPIER_ASSET_PATH = "/assets/rapier.html"
private const val RAPIER_ASSET_URL = "$RAPIER_ORIGIN$RAPIER_ASSET_PATH"
private fun mayBeJpegXl(uri: Uri, type: String?): Boolean {
    val mime = type?.lowercase()?.substringBefore(';')?.trim().orEmpty()
    return mime == "image/jxl" || mime == "application/octet-stream" || mime.isEmpty() ||
        uri.lastPathSegment?.endsWith(".jxl", ignoreCase = true) == true
}

private val SHARE_ACTIONS = setOf(Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE, Intent.ACTION_PROCESS_TEXT)
private const val NATIVE_HOST_OBJECT = "RapierHost"
private const val NATIVE_INTAKE_OBJECT = "RapierIntake"
private val RAPIER_MESSAGE_ORIGINS = setOf(RAPIER_ORIGIN)
private const val MAX_PROTOCOL_URL_CHARS = 8192
private const val MAX_RENDERER_RECOVERIES = 2
private const val RENDERER_RECOVERY_WINDOW_MS = 60_000L
private const val RENDERER_STABLE_RESET_MS = 20_000L

private const val REQUEST_ORIGINAL_FOLDER = 0x5248
private const val REQUEST_FILE_CHOOSER = 0x5241
private const val REQUEST_SAVE_AS = 0x5242
private const val REQUEST_MICROPHONE = 0x5244
private const val REQUEST_NOTIFICATIONS = 0x5245
private const val REQUEST_VOICE_DIALOG = 0x5246
private const val SAVE_PICKER_ACTIVE_KEY = "save_picker_active"
private val savePickerResultLock = Any()
private const val FILE_CHOOSER_PURPOSE_KEY = "file_chooser_purpose"
private const val FILE_CHOOSER_ACTIVE_KEY = "file_chooser_active"
private const val FILE_CHOOSER_MULTIPLE_KEY = "file_chooser_multiple"
private const val FILE_CHOOSER_PURPOSE_OPEN = "open"
private const val FILE_CHOOSER_PURPOSE_COMPARE = "compare"
private const val FILE_CHOOSER_PURPOSE_ATTACHMENT = "attachment"

internal object RapierState {
    const val STORE = "rapier_state"
    const val PENDING_SAVE = "pending_save"
    const val PENDING_SAVE_RECOVERY = "pending_save_recovery"
    const val PENDING_SAVE_RESULT = "pending_save_result"
    const val PENDING_SAVE_EVENTS = "pending_save_events"
    const val PENDING_INTAKE = "pending_intake"
    const val CURRENT_AUTHORITY = "current_authority"
    const val RECENTS = "recent_files"
    const val PRO_ENTITLED = "pro_lifetime_entitled"
    const val PRO_PENDING = "pro_lifetime_pending"
    const val PRO_PENDING_TOKEN = "pro_lifetime_pending_token"
    const val PRO_ACK_PENDING_TOKEN = "pro_lifetime_ack_pending_token"
    const val PRO_ACKNOWLEDGED_TOKEN = "pro_lifetime_acknowledged_token"
    const val REVIEW_ACCESS = "play_review_access"
    const val WINDOW_THEME = "window_theme"
    const val LAUNCHER_ICON = "launcher_icon"
    const val RECENTS_CAP = 24
}
internal val SHA256_REGEX = Regex("[0-9a-f]{64}")
private val RAPIER_PROTOCOL_PREFIX_REGEX = Regex("^web\\+rapier:", RegexOption.IGNORE_CASE)
private val RAPIER_AUTOLINK_REGEX = Regex("^[A-Za-z][A-Za-z0-9+.\\-]{1,31}:[^\\u0000-\\u0020<>\\u007f]*$")
private val PRINT_CONTROL_REGEX = Regex("[\r\n\t]+")

private val EXTERNAL_LINK_SCHEMES = setOf("http", "https", "mailto")
private val DOWNLOAD_SCHEMES = setOf("http", "https")
private val BLOCKED_NAVIGATION_SCHEMES = setOf("javascript", "data", "file", "content", "about")

private fun Context.isDebuggableApp(): Boolean =
    applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0

internal fun SharedPreferences.safeString(key: String): String? {
    return try {
        getString(key, null)
    } catch (_: ClassCastException) {
        edit().remove(key).commit()
        null
    }
}

internal fun SharedPreferences.safeBoolean(key: String): Boolean {
    return try {
        getBoolean(key, false)
    } catch (_: ClassCastException) {
        edit().remove(key).commit()
        false
    }
}
