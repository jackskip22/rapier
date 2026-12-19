package app.rapier

import android.media.AudioAttributes
import android.speech.tts.TextToSpeech
import android.speech.tts.Voice
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import android.webkit.WebView
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

internal class RapierBridge(
    private val activity: MainActivity,
    private val webView: WebView,
    private val documents: RapierDocuments,
    private val billing: RapierBilling,
) {
    private data class PendingTts(val text: String, val utteranceId: String, val rate: Double)

    private val activeHostRequestIds = ConcurrentHashMap<String, String>()
    private val nonCloseBlockingOperations = setOf(
        "parts.ensure", "resources.ensure", "resources.status", "storage.report",
        "window.checkpointCompleted", "window.backState", "window.theme", "window.gestureExclusion", "window.requestClose",
    )
    private fun hasCloseBlockingRequest(excludingId: String): Boolean =
        activeHostRequestIds.any { (id, op) -> id != excludingId && op !in nonCloseBlockingOperations }
    internal val operations = if (activity.isWatercolorApp) null else NativeOperations(
        send = { event, detail -> webView.post { if (!destroyed) activity.postHostEvent(event, detail) }; Unit },
        schedule = { ms, run -> webView.postDelayed({ run() }, ms); Unit },
    )
    private data class CloseBinding(val bound: Boolean, val authority: String, val generation: String)
    private data class CloseApproval(
        val token: Long,
        val requestId: String,
        val binding: CloseBinding,
        val reply: (org.json.JSONObject) -> Unit,
        var committed: Boolean = false,
    )
    private var closeHighWater = 0L
    private var closeApproval: CloseApproval? = null
    private var closeFinishCommitted = false
    private var closeRendererDisposed = false

    internal fun closeIsTerminal(): Boolean = closeFinishCommitted || closeRendererDisposed ||
        activity.closeRendererTerminal(this, webView)

    internal fun disposeCloseAuthority() {
        closeRendererDisposed = true
        closeApproval = null
    }

    private fun askForSigningNotices(result: org.json.JSONObject): org.json.JSONObject {
        if (result.optBoolean("ask")) runCatching {
            activity.startActivity(android.content.Intent().setClassName(RapierSyncLink.companionPackageFor(activity.packageName), "app.rapier.sync.SigningNoticeAskActivity"))
        }
        result.remove("ask")
        return result
    }
    private fun closeToken(args: org.json.JSONObject): Long {
        require(args.length() == 1) { "closeToken is required" }
        val value = args.opt("closeToken") as? Number ?: throw IllegalArgumentException("invalid closeToken")
        val number = value.toDouble()
        require(number.isFinite() && number >= 1.0 && number <= 9007199254740991.0 &&
            number == number.toLong().toDouble()) { "invalid closeToken" }
        return number.toLong()
    }

    private fun closeReceipt(token: Long, closing: Boolean): org.json.JSONObject {
        check(closing || !closeIsTerminal()) { "The renderer is closing" }
        return org.json.JSONObject().put("closeToken", token).put(if (closing) "closing" else "cancelled", true)
    }

    private fun closeBinding(): CloseBinding {
        val binding = documents.currentDocumentBinding()
        val bound = binding.getBoolean("currentFileBound")
        return CloseBinding(bound, if (bound) binding.getString("currentFileAuthority") else "",
            if (bound) binding.getString("currentFileGeneration") else "")
    }

    private fun closeBoundaryMatches(approval: CloseApproval): Boolean =
        !destroyed && !closeIsTerminal() && activity.ownsCloseRenderer(this, webView) &&
            !hasCloseBlockingRequest(approval.requestId) && !documents.storageBusy() &&
            documents.canCloseWithSettledSaveReceipts() && closeBinding() == approval.binding

    private fun retireClose(approval: CloseApproval) {
        if (closeApproval !== approval || closeIsTerminal()) return
        closeApproval = null
        val receipt = closeReceipt(approval.token, false)
        approval.reply(receipt)
        if (activity.ownsCloseRenderer(this, webView)) {
            activity.postHostEvent("window.closeCancelled", receipt)
        }
    }

    internal fun invalidateCloseApproval() {
        closeApproval?.let { retireClose(it) }
    }

    internal fun admitCloseMutation(): Boolean {
        if (closeIsTerminal()) return false
        val committing = closeApproval?.committed == true
        invalidateCloseApproval()
        return !committing && !closeIsTerminal() && closeApproval == null
    }

    private fun approveClose(token: Long, requestId: String, reply: (org.json.JSONObject) -> Unit) {
        val current = closeApproval
        if (closeIsTerminal()) {
            check(current != null && current.token == token && current.committed) { "The renderer is closing" }
            reply(closeReceipt(token, true)); return
        }
        if (current != null && current.token == token) {
            check(current.committed) { "close approval is already pending" }
            reply(closeReceipt(token, true))
            return
        }
        if (token <= closeHighWater) { reply(closeReceipt(token, false)); return }
        check(current == null) { "a close approval is already pending" }
        closeHighWater = token
        if (destroyed || !activity.ownsCloseRenderer(this, webView) ||
            hasCloseBlockingRequest(requestId) || documents.storageBusy() ||
            !documents.canCloseWithSettledSaveReceipts()) {
            if (!destroyed && activity.ownsCloseRenderer(this, webView) &&
                (documents.storageBusy() || !documents.canCloseWithSettledSaveReceipts())) {
                activity.onCloseApprovalRefused(webView)
            }
            reply(closeReceipt(token, false)); return
        }
        val approval = try { CloseApproval(token, requestId, closeBinding(), reply) }
        catch (_: Throwable) { reply(closeReceipt(token, false)); return }
        closeApproval = approval
        try {
            if (!webView.post { finishClose(approval) }) retireClose(approval)
        } catch (_: Throwable) { retireClose(approval) }
    }

    private fun cancelClose(token: Long): org.json.JSONObject {
        val current = closeApproval
        if (closeIsTerminal()) {
            check(current != null && current.token == token && current.committed) { "The renderer is closing" }
            return closeReceipt(token, true)
        }
        if (current != null && current.token == token && current.committed) return closeReceipt(token, true)
        closeHighWater = maxOf(closeHighWater, token)
        if (current != null && current.token == token) retireClose(current)
        return closeReceipt(token, false)
    }

    private fun finishClose(approval: CloseApproval) {
        if (closeApproval !== approval || closeIsTerminal()) return
        try {
            if (!closeBoundaryMatches(approval)) { retireClose(approval); return }
            approval.committed = true
            approval.reply(closeReceipt(approval.token, true))
            if (closeApproval !== approval) return
            if (!closeBoundaryMatches(approval) || !activity.approveClose(this, webView,
                    stillApproved = { closeApproval === approval && approval.committed && closeBoundaryMatches(approval) },
                    commitFinish = {
                        if (closeApproval !== approval || !approval.committed || !closeBoundaryMatches(approval)) false
                        else { closeFinishCommitted = true; true }
                    },
                )) retireClose(approval)
        } catch (_: Throwable) { retireClose(approval) }
    }

    private val notesStore = if (activity.isWatercolorApp) null else NativeNotesSession(notesDirectory(activity), startup = notesStartup(activity),
        store = activity.lockedNoteStore ?: NativeNotesStore(notesDirectory(activity)))
    private val rendererGeneration = notesStore?.generation ?: NativeDocumentFrames.generation()
    init {
        documents.recoveryRendererChanged(rendererGeneration)
        if (agentFunctions) AgentFunctions.operations = operations
    }
    private val agentFunctions: Boolean get() = !activity.isWatercolorApp && android.os.Build.VERSION.SDK_INT >= 36 && !activity.lockedNoteMode
    private var lockedTransfer: LockedNotesTransfer? = if (activity.isWatercolorApp) null else LockedNotes.take(activity.intent.getStringExtra(LockedNotes.RESUME))?.let { LockedNotesTransfer.resume(activity, it) }
    internal fun resumeLockedMove(token: String?) {
        check(!activity.isWatercolorApp) { "unsupported operation" }
        val files = LockedNotes.take(token) ?: return
        cancelLockedTransfer()
        lockedTransfer = LockedNotesTransfer.resume(activity, files)
        webView.evaluateJavascript("globalThis.rapierResumeLockedMove?.()", null)
    }
    internal fun cancelLockedTransfer() { lockedTransfer?.close(); lockedTransfer = null }
    internal fun keepLockedCheckpoint(encoded: String?, done: (Result<Unit>) -> Unit) {
        notesStore!!.execute({
            val record = decodeLockedCheckpoint(encoded)
            check(this is LockedNoteFiles) { "Unlock this note with your phone" }
            checkpoint(record)
        }) { result -> activity.runOnUiThread { done(result) } }
    }

    private fun decodeLockedCheckpoint(encoded: String?): Map<String, String> {
        val value = encoded?.let { org.json.JSONTokener(it).nextValue() } ?: error("The locked checkpoint was refused")
        val text = value as? String ?: error("The locked checkpoint was refused")
        val rows = org.json.JSONObject(text)
        val decoded = linkedMapOf<String, String>()
        val keys = rows.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            val field = rows.opt(key)
            if (field !is String) error("The locked checkpoint was refused")
            decoded[key] = field
        }
        return decoded
    }
    private val androidBackup = if (activity.isWatercolorApp) null else RapierAndroidBackup(activity)
    internal val originalFolder = if (activity.isWatercolorApp) null else RapierOriginalFolder(activity, documents)
    private val launcherIcon = if (activity.isWatercolorApp) null else RapierLauncherIcon(activity) { billing.entitled() }
    private val waterPro = RapierWaterPro(activity.filesDir) { billing.entitled() }
    private val syncTransfersLazy = lazy { RapierSyncClient.Transfers(activity, billing.syncEntitlement) }
    private val syncTransfers by syncTransfersLazy
    private val syncCourierLazy = lazy { RapierSyncCourier(activity.noBackupFilesDir, { RapierSyncLink.offer(activity) },
        pauseExisting = { id, generation -> if (syncTransfersLazy.isInitialized()) syncTransfers.pause(id, generation) },
        detachExisting = { id, generation -> if (syncTransfersLazy.isInitialized()) syncTransfers.detach(id, generation) }) { syncTransfers.session() } }
    private val syncCourier by syncCourierLazy
    private val storage = if (activity.isWatercolorApp) null else RapierStorage(activity, documents, notesStore!!, androidBackup!!, activity.shareInbox) {
        syncCourierLazy.isInitialized() && syncCourier.transfersOpen()
    }
    private val syncDispatch = RapierSyncDispatch()
    private val syncIo = syncDispatch.data
    private val syncControl = syncDispatch.control
    private var wordsShownAt = 0L
    private val voice = if (activity.isWatercolorApp) null else VoiceCapture(AndroidSpeechEngine(activity.applicationContext), { event ->
        activity.runOnUiThread {
            if (destroyed) return@runOnUiThread
            activity.postHostEvent("voice.event", event)
            val now = android.os.SystemClock.elapsedRealtime()
            if ((event.optString("type") == "partial" || event.optString("type") == "final") && now - wordsShownAt >= 1000) {
                wordsShownAt = now; VoiceCaptureService.words(activity.applicationContext, event.optString("text"))
            }
        }
    }, MainLater)
    private fun stopVoice() {
        if (activity.isWatercolorApp) return
        voice!!.release()
        VoiceCaptureHub.listener = null
        VoiceCaptureService.end(activity.applicationContext)
        activity.voiceCapturing(false)
    }
    private var reminderUpload: Pair<String, MutableList<ReminderRow>>? = null
    private var pageReady = false
    @Volatile private var destroyed = false
    private val remindersChanged: () -> Unit = { activity.runOnUiThread {
        if (!destroyed && pageReady) activity.postHostEvent("reminders.actionsChanged")
    } }

    @Volatile private var ttsInitComplete = false
    @Volatile private var ttsInitializing = false
    @Volatile private var ttsReady = false
    @Volatile private var ttsRefusal: String? = null
    private var ttsLanguage: String? = null
    private var tts: TextToSpeech? = null
    @Volatile private var pendingTts: PendingTts? = null
    @Volatile private var ttsLastPiece: String? = null
    private fun ttsPiece(id: String?): Pair<String, Int>? = id?.let {
        val at = it.lastIndexOf('#'); if (at < 0) it to 0 else it.substring(0, at) to (it.substring(at + 1).toIntOrNull() ?: 0)
    }

    fun handleHostFrame(binary: ByteArray?, text: String?, reply: (Any) -> Unit) {
        if ((binary?.size ?: 0) > HOST_FRAME_MAX_BYTES) return
        val frame = openNativeFrame(binary, text, NativeDocumentFrames.CHUNK) ?: return
        val id = frame.requestId
        if (destroyed || id.isBlank() || id.length > HOST_ID_MAX_CHARS || activeHostRequestIds.putIfAbsent(id, frame.op) != null) return
        val answered = { answer: Any -> activity.runOnUiThread { activeHostRequestIds.remove(id); reply(answer) } }
        if (!admitCloseMutation()) {
            answered(org.json.JSONObject().put("v", NativeTransport.VERSION).put("op", frame.op)
                .put("requestId", id).put("generation", rendererGeneration)
                .put("meta", org.json.JSONObject().put("ok", false).put("error", "The close approval was withdrawn")).toString())
            return
        }
        if (activity.isWatercolorApp && frame.op != NativeDocumentFrames.TRANSFER_CHUNK && !frame.op.startsWith("recovery.store.")) {
            answered(org.json.JSONObject().put("v", NativeTransport.VERSION).put("op", frame.op)
                .put("requestId", id).put("generation", rendererGeneration)
                .put("meta", org.json.JSONObject().put("ok", false).put("error", "unsupported operation")).toString())
            return
        }
        if (activity.lockedNoteMode && !frame.op.startsWith("notes.store.") || frame.op.startsWith("recovery.store.") && !activity.allowsBinaryRecovery) {
            answered(org.json.JSONObject().put("v", NativeTransport.VERSION).put("op", frame.op)
                .put("requestId", id).put("generation", rendererGeneration)
                .put("meta", org.json.JSONObject().put("ok", false).put("error", "Locked notes stay on this phone")).toString())
            return
        }
        if (frame.op == NativeDocumentFrames.TRANSFER_CHUNK) documents.answerTransferFrame(frame, answered)
        else if (frame.op.startsWith("recovery.store.")) documents.recoveryFrame(frame, answered)
        else if (frame.op == "shares.read.chunk") syncIo.execute { answerShareFrame(frame, answered) }
        else if (frame.op.startsWith("sync.")) syncDispatch.execute(frame.op) {
            if (!destroyed && frame.generation == rendererGeneration) syncCourier.answer(frame, documents.binaryTransport, answered)
            else answered(org.json.JSONObject().put("v", NativeTransport.VERSION).put("op", frame.op).put("requestId", id)
                .put("generation", rendererGeneration).put("meta", org.json.JSONObject().put("ok", false)
                    .put("error", "The sync transfer's page closed")).toString())
        }
        else if (frame.op == "notes.backup.read.chunk") notesStore!!.execute(
            { androidBackup!!.answer(frame, rendererGeneration, documents.binaryTransport) },
            { outcome -> outcome.onSuccess(answered).onFailure { error ->
                answered(org.json.JSONObject().put("v", NativeTransport.VERSION).put("op", frame.op)
                    .put("requestId", id).put("generation", rendererGeneration)
                    .put("meta", org.json.JSONObject().put("ok", false).put("error", hostError(error))).toString())
            } },
        )
        else notesStore!!.answer(frame, documents.binaryTransport, answered)
    }

    fun handleHostRequest(raw: String, reply: (String) -> Unit, replyFrame: (Any) -> Unit) {
        if (raw.length > HOST_CONTROL_MAX_CHARS) {
            replyHostError("", "request too large", reply)
            return
        }
        if (!NativeTransport.jsonBounded(raw, HOST_CONTROL_MAX_CHARS)) {
            replyHostError("", "invalid request", reply)
            return
        }
        val request = try { org.json.JSONObject(raw) } catch (_: Throwable) {
            replyHostError("", "invalid request", reply)
            return
        }
        if (request.optInt("v") == NativeTransport.VERSION && request.has("op")) {
            handleHostFrame(null, raw, replyFrame)
            return
        }
        val id = request.optString("id")
        val operation = request.optString("operation")
        val args = request.optJSONObject("arguments") ?: org.json.JSONObject()
        if (id.isBlank() || operation.isBlank() ||
            id.length > HOST_ID_MAX_CHARS || operation.length > HOST_OPERATION_MAX_CHARS) {
            replyHostError(if (id.length <= HOST_ID_MAX_CHARS) id else "", "invalid request envelope", reply)
            return
        }
        if (activeHostRequestIds.putIfAbsent(id, operation) != null) {
            replyHostError(id, "request id is already active", reply)
            return
        }
        val settled = AtomicBoolean(false)
        fun settle(message: String, failed: Boolean = false) {
            if (!settled.compareAndSet(false, true)) return
            activity.runOnUiThread {
                if (failed && operation != "window.closeApproved" && operation != "window.cancelClose" &&
                    operation !in nonCloseBlockingOperations) invalidateCloseApproval()
                activeHostRequestIds.remove(id)
                try { reply(message) }
                catch (error: Throwable) {
                    if (operation != "window.closeApproved" && operation != "window.cancelClose" ||
                        closeApproval?.requestId == id) invalidateCloseApproval()
                    Log.w("RapierBridge", "host response failed (${error.javaClass.simpleName})")
                }
            }
        }
        fun ok(value: Any? = org.json.JSONObject()) = settle(hostSuccessMessage(id, value))
        fun fail(message: String) = settle(hostErrorMessage(id, message), failed = true)

        try {
            if (operation !in setOf("window.closeApproved", "window.cancelClose", "document.dirty") &&
                operation !in nonCloseBlockingOperations && !admitCloseMutation()) {
                fail("The close approval was withdrawn"); return
            }
            if (activity.lockedNoteMode && !privateOperation(operation)) {
                fail("Locked notes stay on this phone"); return
            }
            if (activity.isWatercolorApp && !watercolorOperation(operation)) {
                fail("unsupported operation"); return
            }
            if (operation == "notes.store.draft.list") {
                notesStore!!.execute({ (this as? LockedNoteFiles ?: error("Not a locked note")).drafts() }) { result ->
                    activity.runOnUiThread { result.fold({ ok(org.json.JSONObject().put("files", org.json.JSONObject(it)).put("token", activity.lockedDraftToken)) }, { fail(hostError(it)) }) }
                }
                return
            }
            if (operation == "notes.store.seal.pending") { ok(lockedTransfer?.takeIf { it.resuming }?.pending()); return }
            if (operation == "notes.store.locked.list") {
                check(!destroyed && activity.canOpenLockedNote())
                require(args.length() == 0)
                notesStore!!.execute({ org.json.JSONArray(LockedNotes.list(activity)) }) { outcome ->
                    activity.runOnUiThread { outcome.fold({ if (!destroyed && activity.canOpenLockedNote()) ok(it) else fail("notes_locked") }, { fail(hostError(it)) }) }
                }
                return
            }
            if (operation == "notes.store.locked.open") {
                check(!destroyed && activity.canOpenLockedNote() && lockedTransfer == null)
                require(args.length() == 1)
                val identity = args.getString("id")
                require(identity.matches(Regex("[A-Za-z0-9-]{1,64}")))
                activity.authenticateLockedNotes { result -> result.fold({ key ->
                    notesStore!!.execute({
                        try {
                            check(!destroyed)
                            LockedNotes.open(activity, identity, key)
                        } finally { key.fill(0) }
                    }) { outcome -> key.fill(0); activity.runOnUiThread {
                        outcome.fold({ files ->
                            try {
                                check(!destroyed && activity.canOpenLockedNote())
                                if (LockedNotes.ready(activity, identity)) {
                                    LockedNotes.openEditor(activity, files)
                                    ok(org.json.JSONObject().put("opened", true))
                                } else {
                                    resumeLockedMove(LockedNotes.offer(files))
                                    ok(org.json.JSONObject().put("resuming", true))
                                }
                            } catch (error: Exception) { files.close(); fail(hostError(error)) }
                        }, { fail(hostError(it)) })
                    } }
                }, { fail(hostError(it)) }) }
                return
            }
            if (operation.startsWith("notes.store.seal.")) {
                check(!destroyed && !activity.lockedNoteMode)
                when (operation.removePrefix("notes.store.seal.")) {
                    "begin" -> {
                        ProGate.requireLock(billing.entitled())
                        val size = args.getLong("size"); val digest = args.getString("digest")
                        require(size in 1..Int.MAX_VALUE.toLong() && digest.matches(Regex("[0-9a-f]{64}")))
                        check(lockedTransfer == null) { "A note is already being locked" }
                        activity.authenticateLockedNotes { result -> result.fold({ key ->
                            try {
                                check(!destroyed && !activity.isFinishing) { "The note editor closed" }
                                val transfer = LockedNotesTransfer(activity, key, size.toInt(), digest)
                                lockedTransfer = transfer; ok(org.json.JSONObject().put("id", transfer.id))
                            } catch (error: Exception) { fail(hostError(error)) }
                            finally { key.fill(0) }
                        }, { fail(hostError(it)) }) }
                    }
                    "chunk", "stage", "commit" -> {
                        val transfer = lockedTransfer ?: error("Unlock the note again")
                        require(args.getString("id") == transfer.id)
                        notesStore!!.execute({
                            when (operation.removePrefix("notes.store.seal.")) {
                                "chunk" -> org.json.JSONObject().put("offset", transfer.append(args.getInt("offset"), args.getString("base64")))
                                "stage" -> org.json.JSONObject().put("sealed", transfer.stage())
                                else -> {
                                    val opened = transfer.finish()
                                    activity.runOnUiThread { lockedTransfer = null; LockedNotes.openEditor(activity, opened) }
                                    org.json.JSONObject().put("locked", true)
                                }
                            }
                        }) { outcome -> activity.runOnUiThread { outcome.fold({ ok(it) }, { fail(hostError(it)) }) } }
                    }
                    "cancel" -> { cancelLockedTransfer(); ok() }
                    else -> error("Unknown lock operation")
                }
                return
            }
            if (operation.startsWith("notes.backup.")) {
                check(!destroyed) { "The Notes renderer closed" }
                notesStore!!.execute({ androidBackup!!.request(operation.removePrefix("notes.backup."), args) }) { outcome ->
                    activity.runOnUiThread { outcome.fold({
                        if (operation == "notes.backup.complete") {
                            activity.postHostEvent("pro.changed", billing.state())
                            activity.restoreLauncherIcon()
                        }
                        ok(it)
                    }, { fail(hostError(it)) }) }
                }
                return
            }
            if (operation.startsWith("notes.store.")) {
                check(!destroyed) { "The Notes renderer closed" }
                notesStore!!.request(operation.removePrefix("notes.store."), args) { outcome ->
                    activity.runOnUiThread { outcome.fold({ ok(it) }, { fail(hostError(it)) }) }
                }
                return
            }
            if (operation.startsWith("sync.") && operation != "sync.open") {
                check(!destroyed) { "The Notes renderer closed" }
                syncDispatch.execute(operation) {
                    val outcome = runCatching { check(!destroyed) { "The Notes renderer closed" }; syncCourier.request(operation.removePrefix("sync."), args) }
                    activity.runOnUiThread { outcome.fold({ ok(if (operation == "sync.signing.put") askForSigningNotices(it) else it) }, { fail(hostError(it)) }) }
                }
                return
            }
            when (operation) {
                "platform.state" -> {
                    documents.execute({ check(!destroyed) { "The Notes renderer closed" }; platformState() }, { state ->
                        activity.runOnUiThread {
                            if (destroyed) fail("The Notes renderer closed")
                            else ok(state.put("pro", billing.state()).put("support", if (activity.isWatercolorApp) org.json.JSONObject.NULL else billing.supportState())
                                .put("windowInsets", activity.currentWindowInsets()))
                        }
                    }, { fail(hostError(it)) })
                }
                "page.ready" -> { notifyPageReady(); ok() }
                "operations.listed" -> { operations!!.listed(args); ok() }
                "operations.result" -> { operations!!.result(args); ok() }
                "resources.status" -> {
                    val resource = bounded(args.optString("id"), HOST_ID_MAX_CHARS, "resource id")
                    val snapshot = activity.pluginPack.snapshot()
                    documents.execute({ check(!destroyed) { "The resource renderer closed" }; activity.pluginPack.status(resource, snapshot) },
                        { ok(it) }, { fail(hostError(it)) })
                }
                "resources.ensure" -> activity.pluginPack.ensure(bounded(args.optString("id"), HOST_ID_MAX_CHARS, "resource id")) { result ->
                    result.fold({ ok(it) }, { fail(hostError(it)) })
                }
                "resources.remove" -> activity.pluginPack.remove(bounded(args.optString("id"), HOST_ID_MAX_CHARS, "resource id")) { result ->
                    result.fold({ ok(it) }, { fail(hostError(it)) })
                }
                "parts.ensure" -> {
                    val part = bounded(args.optString("id"), HOST_ID_MAX_CHARS, "part id")
                    require(!activity.isWatercolorApp || part == "drawing") { "unsupported part" }
                    activity.partPacks.ensure(part) { result -> result.fold({ ok(it) }, { fail(hostError(it)) }) }
                }
                "file.open" -> activity.openDocumentPicker(args.optString("purpose")) { ok(it) }
                "folder.choose" -> originalFolder!!.choose { result -> activity.runOnUiThread {
                    result.fold({ ok(it) }, { fail(hostError(it)) })
                } }
                "folder.call" -> documents.execute({
                    check(!destroyed && !activity.lockedNoteMode)
                    originalFolder!!.call(bounded(args.getString("token"), 64, "folder token"),
                        bounded(args.getString("method"), 32, "folder operation"), args.optJSONObject("args") ?: org.json.JSONObject())
                }, { ok(it) }, { fail(hostError(it)) })
                "folder.close" -> documents.execute({
                    originalFolder!!.release(bounded(args.getString("token"), 64, "folder token")); org.json.JSONObject()
                }, { ok(it) }, { fail(hostError(it)) })
                "pro.purchase" -> ok(billing.purchase())
                "pro.restore" -> ok(billing.restore())
                "pro.refresh" -> ok(billing.refresh())
                "support.state" -> ok(billing.supportState())
                "support.purchase" -> ok(billing.supportPurchase(bounded(args.optString("product"), HOST_ID_MAX_CHARS, "support product")))
                "review.saved" -> {
                    val identity = bounded(args.optString("identity"), 256, "saved note identity")
                    require(identity.startsWith("note:") && identity.length > 5) { "invalid saved note identity" }
                    ok(org.json.JSONObject().put("saved", activity.reviewPrompt.savedDocument(identity)))
                }
                "review.finished" -> {
                    val token = bounded(args.optString("token"), HOST_ID_MAX_CHARS, "review completion")
                    require(token.isNotBlank()) { "review completion is required" }
                    activity.reviewPrompt.finished(args.optString("kind"), token)
                    ok()
                }
                "review.launch" -> {
                    activity.reviewPrompt.launch(bounded(args.optString("token"), HOST_ID_MAX_CHARS, "review completion"))
                    ok()
                }
                "review.cancel" -> { activity.reviewPrompt.cancel(); ok() }
                "water.pro.state" -> ok(waterPro.state())
                "water.pro.authorize" -> ok(waterPro.authorize(bounded(args.getString("feature"), 32, "Water feature")))
                "water.palettes.read" -> documents.execute({ check(!destroyed) { "The Water renderer closed" }; waterPro.readPalettes() }, { ok(it) }, { fail(hostError(it)) })
                "water.palettes.write" -> documents.execute({
                    check(!destroyed) { "The Water renderer closed" }
                    waterPro.writePalettes(args)
                }, { ok(it) }, { fail(hostError(it)) })
                "launcherIcon.set" -> ok(launcherIcon!!.select(bounded(args.optString("color"), HOST_ID_MAX_CHARS, "icon color")))
                "pro.review" -> ok(
                    billing.redeemReview(
                        bounded(args.optString("code"), RapierReviewAccess.MAX_CODE_CHARS, "review code"),
                    )
                )
                "document.print" -> ok(
                    org.json.JSONObject().put(
                        "started",
                        activity.printCurrentDocument(
                            bounded(args.optString("name"), HOST_NAME_MAX_CHARS, "document name")
                                .trim().ifBlank { "document" },
                        ),
                    )
                )
                "document.acceptOpened" -> {
                    val path = bounded(args.optString("path"), HOST_PATH_MAX_CHARS, "opened path")
                    val authority = bounded(args.optString("documentAuthority"), HOST_AUTHORITY_MAX_CHARS, "document authority")
                    val fileGeneration = bounded(args.optString("fileGeneration"), HOST_FILE_GENERATION_MAX_CHARS, "file generation")
                    val nativeAuthority = bounded(args.optString("nativeDocumentAuthority"), HOST_AUTHORITY_MAX_CHARS, "native document authority")
                    val intakeId = args.optLong("intakeId", 0L)
                    ok(org.json.JSONObject().put("bound", documents.acceptOpenedIntake(intakeId, path, authority, fileGeneration, nativeAuthority)))
                }
                "document.detach" -> {
                    documents.detachCurrentDocument(bounded(args.optString("documentAuthority"), HOST_AUTHORITY_MAX_CHARS, "document authority"))
                    ok()
                }
                "file.checkExternal" -> {
                    val authority = bounded(args.optString("documentAuthority"), HOST_AUTHORITY_MAX_CHARS, "document authority")
                    documents.execute({ documents.inspectExternalChange(authority) }, { ok(it) }, { fail(hostError(it)) })
                }
                "file.readCurrent" -> {
                    val authority = bounded(args.optString("documentAuthority"), HOST_AUTHORITY_MAX_CHARS, "document authority")
                    ok(documents.queueBoundRead(authority))
                }
                "window.theme" -> {
                    activity.applyPublishedTheme(args.optBoolean("dark", true))
                    ok()
                }
                "document.ackSaveResult" -> {
                    val requestId = bounded(args.optString("requestId"), HOST_ID_MAX_CHARS, "save result request id")
                    if (requestId.isBlank()) throw IllegalArgumentException("save result request id is required")
                    val payloadDigest = args.optString("payloadDigest")
                    if (!payloadDigest.matches(SHA256_REGEX)) throw IllegalArgumentException("invalid save result digest")
                    ok(org.json.JSONObject().put("acknowledged", documents.acknowledgeSaveEvent(requestId, payloadDigest)))
                }
                "external.open" -> ok(
                    org.json.JSONObject().put(
                        "opened",
                        activity.openExternalUri(bounded(args.optString("url"), HOST_EXTERNAL_URL_MAX_CHARS, "external URL")),
                    )
                )
                "intake.clear" -> {
                    val intakeId = args.optLong("intakeId", 0L)
                    if (intakeId < 0L) throw IllegalArgumentException("invalid intake id")
                    documents.clearDocumentIntakePayload(intakeId)
                    ok()
                }
                "window.requestClose" -> { ok(); activity.requestCloseNegotiation() }
                "window.backState" -> { activity.publishBackState(args.getBoolean("consumes")); ok() }
                "window.gestureExclusion" -> { activity.publishGestureExclusion(args); ok() }
                "recovery.store.prepare", "recovery.store.list", "recovery.store.stat", "recovery.store.read.begin",
                "recovery.store.read.close", "recovery.store.write.begin", "recovery.store.write.commit",
                "recovery.store.write.abort", "recovery.store.remove" -> {
                    check(activity.allowsBinaryRecovery) { "Open Rapier to read or keep document recovery" }
                    documents.execute({ documents.recoveryRequest(operation.removePrefix("recovery.store."), args, rendererGeneration) }, { ok(it) }, { fail(hostError(it)) })
                }
                "window.checkpointCompleted" -> { activity.checkpointCompleted(args.optLong("checkpoint", 0L)); ok() }
                "notes.attachment.open" -> {
                    val name = bounded(args.getString("name"), HOST_NAME_MAX_CHARS, "attachment name")
                    activity.unlockNotes { unlocked ->
                        if (!unlocked) ok(org.json.JSONObject().put("opened", false))
                        else notesStore!!.execute({ check(!destroyed) { "The Notes renderer closed" }; attachmentFile(name) }) { result ->
                            result.fold({ source -> documents.execute(
                                { check(!destroyed) { "The Notes renderer closed" }; org.json.JSONObject().put("opened", documents.openAttachment(source)) },
                                { ok(it) }, { fail(hostError(it)) },
                            ) }, { fail(hostError(it)) })
                        }
                    }
                }
                "notes.unlock" -> activity.unlockNotes { unlocked -> ok(org.json.JSONObject().put("unlocked", unlocked)) }
                "shares.list" -> documents.execute({
                    val rows = org.json.JSONArray()
                    activity.shareInbox.list().forEach { row -> rows.put(org.json.JSONObject()
                        .put("id", row.id).put("name", row.name).put("mime", row.mime).put("size", row.size).put("digest", row.digest).put("caption", row.caption)) }
                    org.json.JSONObject().put("items", rows)
                }, { ok(it) }, { fail(hostError(it)) })
                "shares.ack" -> documents.execute({
                    activity.shareInbox.ack(args.getString("id"), args.getString("digest"))
                    org.json.JSONObject().put("acknowledged", true)
                }, { ok(it) }, { fail(hostError(it)) })
                "notes.captureReady" -> { activity.captureReady(args.getString("token"), args.getBoolean("ready")); ok() }
                "notes.requestRole" -> ok(activity.requestNotesRole())
                "notes.pinShortcut" -> ok(org.json.JSONObject().put("requested", NoteShortcuts.pin(activity,
                    bounded(args.getString("file"), 512, "note file"), bounded(args.getString("id"), 128, "note id"))))
                "notes.opened" -> { NoteShortcuts.opened(activity, bounded(args.getString("file"), 512, "note file"), bounded(args.getString("id"), 128, "note id")); ok() }
                "notes.gone" -> { NoteShortcuts.gone(activity, bounded(args.getString("id"), 128, "note id")); ok() }
                "voice.begin" -> {
                    val lang = bounded(args.optString("lang"), 35, "language")
                    activity.runOnUiThread {
                        try {
                            val microphone = androidx.core.content.ContextCompat.checkSelfPermission(activity, android.Manifest.permission.RECORD_AUDIO) ==
                                android.content.pm.PackageManager.PERMISSION_GRANTED
                            if (destroyed) { fail("The Notes renderer closed"); return@runOnUiThread }
                            if (microphone) {
                                VoiceCaptureHub.listener = { action -> if (!destroyed) activity.postHostEvent("voice.event", org.json.JSONObject().put("type", "action").put("action", action)) }
                                VoiceCaptureService.start(activity.applicationContext)
                                activity.voiceCapturing(true)
                            }
                            voice!!.begin(lang, microphone) { words ->
                                ok(org.json.JSONObject().put("words", if (words == Words.LIVE) "live" else "none").put("why", words.why))
                            }
                        } catch (error: Throwable) { fail(hostError(error)) }
                    }
                }
                "voice.dialog" -> {
                    val lang = bounded(args.optString("lang"), 35, "language")
                    activity.runOnUiThread {
                        try {
                            if (destroyed) { fail("The Notes renderer closed"); return@runOnUiThread }
                            activity.voiceDialog(lang) { ok(it) }
                        } catch (error: Throwable) { fail(hostError(error)) }
                    }
                }
                "voice.pcm" -> {
                    val pcm = android.util.Base64.decode(bounded(args.getString("data"), SpeechFeed.BYTES_PER_SECOND * 16, "voice pcm"), android.util.Base64.NO_WRAP)
                    activity.runOnUiThread {
                        try {
                            if (!destroyed) voice!!.pcm(pcm)
                            ok()
                        } catch (error: Throwable) { fail(hostError(error)) }
                    }
                }
                "voice.pause" -> {
                    val paused = args.optBoolean("paused", false)
                    activity.runOnUiThread {
                        try {
                            if (!destroyed) { voice!!.pause(paused); VoiceCaptureService.state(activity.applicationContext, paused) }
                            ok()
                        } catch (error: Throwable) { fail(hostError(error)) }
                    }
                }
                "voice.end" -> activity.runOnUiThread {
                    try {
                        if (!destroyed) { voice!!.end(); VoiceCaptureHub.listener = null; VoiceCaptureService.end(activity.applicationContext); activity.voiceCapturing(false) }
                        ok()
                    } catch (error: Throwable) { fail(hostError(error)) }
                }
                "media.playing" -> { activity.mediaPlaying(args.optBoolean("playing", false)); ok() }
                "media.prepare", "media.play", "media.pause", "media.seek", "media.speed", "media.stop", "media.state" ->
                    activity.playback(operation.removePrefix("media."), args) { result -> result.fold({ ok(it) }, { fail(hostError(it)) }) }
                "sync.open" -> {
                    require(!args.keys().hasNext())
                    activity.openSyncCompanion { result -> ok(result) }
                }
                "platform.microphoneSettings" -> ok(org.json.JSONObject().put("opened", activity.openMicrophoneSettings()))
                "storage.report" -> {
                    storage!!.report { result -> activity.runOnUiThread {
                        if (destroyed) return@runOnUiThread
                        result.fold({ ok(it) }, { fail(hostError(it)) })
                    } }
                    return
                }
                "storage.clearTemporary" -> {
                    storage!!.clear { result -> activity.runOnUiThread {
                        if (destroyed) return@runOnUiThread
                        result.fold({ ok(it) }, { fail(hostError(it)) })
                    } }
                    return
                }
                "storage.cancel" -> { storage!!.cancel(); ok() }
                "platform.appStorage" -> ok(org.json.JSONObject().put("opened", activity.openAppStorageSettings()).put("cleared", false))
                "reminders.state" -> documents.execute({ RapierReminders.status(activity.applicationContext) }, { ok(it) }, { fail(hostError(it)) })
                "reminders.actions" -> documents.execute({ RapierReminders.pendingActions(activity.applicationContext) }, { ok(it) }, { fail(hostError(it)) })
                "reminders.ack" -> documents.execute({
                    val tokens = args.getJSONArray("tokens")
                    RapierReminders.acknowledgeActions(activity.applicationContext, (0 until tokens.length()).map { tokens.getString(it) })
                }, { ok(it) }, { fail(hostError(it)) })
                "reminders.permission" -> activity.requestReminderPermission { result -> result.fold({ ok(it) }, { fail(hostError(it)) }) }
                "reminders.settings" -> ok(org.json.JSONObject().put("opened", activity.openReminderSettings(args.getString("kind"))))
                "reminders.begin" -> {
                    val uploadId = bounded(args.getString("id"), HOST_ID_MAX_CHARS, "reminder upload id")
                    require(uploadId.isNotBlank() && reminderUpload == null) { "A reminder upload is already active" }
                    reminderUpload = uploadId to mutableListOf(); ok()
                }
                "reminders.rows" -> {
                    val pending = reminderUpload?.takeIf { it.first == args.getString("id") } ?: error("Unknown reminder upload")
                    val rows = args.getJSONArray("rows"); require(rows.length() <= 64) { "Reminder batch too large" }
                    val parsed = (0 until rows.length()).map { RapierReminders.decodeRow(rows.getJSONObject(it), delivered = false) }
                    pending.second.addAll(parsed); ok()
                }
                "reminders.commit" -> {
                    val pending = reminderUpload?.takeIf { it.first == args.getString("id") } ?: error("Unknown reminder upload")
                    val rows = pending.second.toList(); reminderUpload = null
                    documents.execute({ activity.scheduleReminders(rows) }, { ok(it) }, { fail(hostError(it)) })
                }
                "reminders.cancel" -> { if (reminderUpload?.first == args.getString("id")) reminderUpload = null; ok() }
                "window.closeApproved" -> approveClose(closeToken(args), id) { ok(it) }
                "window.cancelClose" -> ok(cancelClose(closeToken(args)))
                "document.dirty" -> {
                    require(args.length() == 1 && args.opt("dirty") is Boolean) { "invalid dirty state" }
                    if (args.getBoolean("dirty")) invalidateCloseApproval()
                    ok()
                }
                "tts.speak" -> {
                    val accepted = ttsSpeak(
                        bounded(args.optString("text"), HOST_TTS_MAX_CHARS, "speech text"),
                        bounded(args.optString("utteranceId"), HOST_ID_MAX_CHARS, "utterance id"),
                        args.optDouble("rate", 1.0),
                    )
                    val answer = org.json.JSONObject().put("accepted", accepted)
                    if (!accepted) ttsRefusal?.let { answer.put("reason", it) }
                    ok(answer)
                }
                "tts.stop", "tts.pause" -> { ttsStop(); ok() }
                "tts.resume" -> ok()
                "recent.note" -> {
                    documents.noteRecent(
                        bounded(args.optString("name"), HOST_NAME_MAX_CHARS, "recent name"),
                        bounded(args.optString("path"), HOST_PATH_MAX_CHARS, "recent path"),
                        bounded(args.optString("documentAuthority"), HOST_AUTHORITY_MAX_CHARS, "document authority"),
                    )
                    ok()
                }
                "recent.open" -> {
                    val path = bounded(args.optString("path"), HOST_PATH_MAX_CHARS, "recent path")
                    activity.runOnUiThread { runCatching { documents.openRecentByPath(path) } }
                    ok()
                }
                "transfer.begin" -> documents.execute(
                    {
                        check(!activity.isWatercolorApp || billing.entitled()) { "${BuildConfig.PRO_PRODUCT_NAME} is required" }
                        documents.beginTransfer(args)
                    },
                    { ok(it) },
                    { fail(hostError(it)) },
                )
                "transfer.end" -> documents.execute(
                    { documents.finishTransfer(args) },
                    { ok(it) },
                    { fail(hostError(it)) },
                )
                "transfer.cancel" -> {
                    val requestId = bounded(args.optString("requestId"), HOST_ID_MAX_CHARS, "transfer request id")
                    syncControl.execute { runCatching { documents.cancelTransfer(requestId) }
                        .onSuccess { ok(it) }.onFailure { fail(hostError(it)) } }
                }
                else -> fail("unsupported operation")
            }
        } catch (error: Throwable) {
            fail(hostError(error))
        }
    }

    private fun platformState(): org.json.JSONObject =
        org.json.JSONObject()
            .put("platformId", "android")
            .put(
                "capabilities",
                org.json.JSONObject()
                    .put("saveAs", !activity.lockedNoteMode)
                    .put("artifactExport", !activity.lockedNoteMode)
                    .put("openedFileBinding", !activity.lockedNoteMode)
                    .put("saveInPlace", !activity.lockedNoteMode)
                    .put("fileDetach", !activity.lockedNoteMode)
                    .put("documentPicker", !activity.lockedNoteMode)
                    .put("originalFolder", !activity.isWatercolorApp && !activity.lockedNoteMode)
                    .put("exclusiveNewDestination", !activity.lockedNoteMode)
                    .put("print", !activity.lockedNoteMode)
                    .put("share", !activity.lockedNoteMode)
                    .put("nativeSpeech", !activity.isWatercolorApp && !activity.lockedNoteMode)
                    .put("support", !activity.isWatercolorApp)
                    .put("reviewPrompt", true)
                    .put("launcherIcon", !activity.isWatercolorApp)
                    .put("waterPro", true)
                    .put("ownsRecoveryWriterBoundary", true)
                    .put("recents", !activity.lockedNoteMode)
                    .put("externalOpen", !activity.lockedNoteMode)
                    .put("windowClose", true)
                    .put("backState", true)
                    .put("notesRole", !activity.isWatercolorApp && !activity.lockedNoteMode && activity.notesRoleAvailable())
                    .put("notesStore", !activity.isWatercolorApp)
                    .put("lockedNotes", activity.lockedNoteMode)
                    .put("notesBackup", !activity.isWatercolorApp && !activity.lockedNoteMode)
                    .put("shareInbox", !activity.isWatercolorApp && !activity.lockedNoteMode)
                    .put("notesAttachmentOpen", !activity.isWatercolorApp && !activity.lockedNoteMode)
                    .put("notesCapture", !activity.isWatercolorApp && !activity.lockedNoteMode)
                    .put("notesPin", !activity.isWatercolorApp && !activity.lockedNoteMode)
                    .put("reminders", !activity.isWatercolorApp && !activity.lockedNoteMode)
                    .put("microphoneSettings", !activity.isWatercolorApp)
                    .put("voiceCapture", !activity.isWatercolorApp && !activity.lockedNoteMode)
                    .put("voiceDialog", !activity.isWatercolorApp && !activity.lockedNoteMode)
                    .put("mediaPlaying", !activity.isWatercolorApp && !activity.lockedNoteMode)
                    .put("nativeMedia", !activity.isWatercolorApp && !activity.lockedNoteMode)
                    .put("sync", !activity.isWatercolorApp && !activity.lockedNoteMode)
                    .put("syncTransport", !activity.isWatercolorApp && !activity.lockedNoteMode)
                    .put("resources", !activity.isWatercolorApp)
                    .put("resourceRemove", !activity.isWatercolorApp)
                    .put("partPacks", true)
                    .put("binaryTransport", documents.binaryTransport)
                    .put("binaryRecovery", activity.allowsBinaryRecovery)
                    .put("currentDocumentRead", !activity.lockedNoteMode)
                    .put("windowTheme", true)
                    .put("gestureExclusion", !activity.lockedNoteMode && android.os.Build.VERSION.SDK_INT >= 29)
                    .put("storage", !activity.isWatercolorApp)
                    .put("operations", agentFunctions),
            )
            .put("resources", if (activity.isWatercolorApp) org.json.JSONObject().put("packs", org.json.JSONArray()) else activity.pluginPack.coldState())
            .put("partPacks", org.json.JSONArray(if (activity.isWatercolorApp) emptyList() else PartPacks.MEMBERS.map { it.part }))
            .put("notesStoreGeneration", rendererGeneration)
            .put("notesBackupSettings", if (activity.isWatercolorApp || activity.lockedNoteMode) org.json.JSONObject().put("values", org.json.JSONObject())
                else runCatching { org.json.JSONObject().put("values", androidBackup!!.values()) }.getOrElse {
                    Log.w("RapierBridge", "Android settings restore failed (${it.javaClass.simpleName})")
                    org.json.JSONObject.NULL
                })
            .put("waterPro", waterPro.state())
            .put("launcherIcon", if (activity.isWatercolorApp) org.json.JSONObject.NULL else launcherIcon!!.state())
            .put("recents", if (activity.lockedNoteMode) org.json.JSONArray() else documents.recentFiles())
            .put("pendingIntake", !activity.lockedNoteMode && documents.hasPendingDocumentIntake())
            .put("saveRecoveryPending", !activity.lockedNoteMode && documents.hasSaveRecovery())
            .put("recoveryAutoResume", !activity.lockedNoteMode && activity.restoredBySystem)
            .apply {
                val binding = if (activity.lockedNoteMode) org.json.JSONObject() else documents.currentDocumentBinding()
                val bound = !activity.lockedNoteMode && binding.optBoolean("currentFileBound")
                put("currentFileBound", bound)
                if (bound) {
                    put("currentFileAuthority", binding.getString("currentFileAuthority"))
                    put("currentFileGeneration", binding.getString("currentFileGeneration"))
                }
            }

    private fun hostSuccessMessage(id: String, result: Any?): String = org.json.JSONObject()
        .put("type", "response")
        .put("id", id)
        .put("ok", true)
        .put("result", result ?: org.json.JSONObject.NULL)
        .toString()

    private fun hostErrorMessage(id: String, error: String): String = org.json.JSONObject()
        .put("type", "response")
        .put("id", id)
        .put("ok", false)
        .put("error", error.take(HOST_ERROR_MAX_CHARS))
        .toString()

    private fun replyHostError(id: String, error: String, reply: (String) -> Unit) {
        reply(hostErrorMessage(id, error))
    }

    private fun answerShareFrame(frame: NativeFrame, reply: (Any) -> Unit) {
        fun header(meta: org.json.JSONObject) = org.json.JSONObject().put("v", NativeTransport.VERSION)
            .put("op", frame.op).put("requestId", frame.requestId).put("generation", rendererGeneration).put("meta", meta)
        try {
            check(!destroyed && frame.generation == rendererGeneration) { "The share reader's page closed" }
            val offset = frame.meta.getLong("offset"); val size = frame.meta.getInt("size")
            require(frame.meta.getDouble("offset") == offset.toDouble() && frame.meta.getDouble("size") == size.toDouble())
            val bytes = activity.shareInbox.read(frame.meta.getString("id"), offset, size)
            val head = header(org.json.JSONObject().put("ok", true).put("result", org.json.JSONObject().put("offset", offset)))
            if (documents.binaryTransport) reply(NativeTransport.frame(head.toString(), bytes.size) { out, at -> bytes.copyInto(out, at) })
            else reply(head.put("bytes", NativeTransport.textForm(bytes)).toString())
        } catch (error: Exception) {
            reply(header(org.json.JSONObject().put("ok", false).put("error", hostError(error))).toString())
        }
    }

    private fun hostError(error: Throwable): String =
        error.message?.takeIf { it.isNotBlank() } ?: "native operation failed"


    private fun notifyPageReady() {
        webView.post {
            if (destroyed || pageReady) return@post
            pageReady = true
            if (!activity.isWatercolorApp) RapierReminders.onActionsChanged = remindersChanged
            activity.onRapierPageReady()
            billing.onPageReady()
            if (!activity.isWatercolorApp) NotesWidgetState.refresh(activity.applicationContext)
        }
    }

    private fun ttsSpeak(text: String, utteranceId: String, rate: Double): Boolean {
        val body = text.takeIf { it.isNotBlank() } ?: return false
        if (!rate.isFinite()) return false
        if (ttsInitComplete && ttsLanguage != null &&
            (!ttsReady || ttsLanguage != activity.resources.configuration.locales[0].toLanguageTag())) {
            tts?.let { ttsReady = chooseOfflineVoice(it) }
        }
        if (ttsReady) return speakNow(body, utteranceId, rate)
        if (ttsInitComplete && !ttsReady) return false
        pendingTts = PendingTts(body, utteranceId, rate)
        activity.runOnUiThread { initializeTtsIfNeeded() }
        return true
    }

    private fun initializeTtsIfNeeded() {
        if (destroyed || tts != null || ttsInitializing || ttsInitComplete) return
        ttsInitializing = true
        val engine = try {
            TextToSpeech(activity.applicationContext) { status ->
                webView.post { completeTtsInitialization(status) }
            }
        } catch (error: Throwable) {
            Log.w("RapierBridge", "text-to-speech initialization failed (${error.javaClass.simpleName})")
            ttsInitializing = false
            ttsInitComplete = true
            pendingTts?.let { sendTtsEvent(it.utteranceId, "error") }
            pendingTts = null
            return
        }
        tts = engine
        if (destroyed) {
            try { engine.shutdown() } catch (_: Throwable) {}
            tts = null
            ttsInitializing = false
            pendingTts = null
            return
        }
        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {
                ttsPiece(utteranceId)?.let { (id, at) -> if (at == 0) sendTtsEvent(id, "start") }
            }

            override fun onDone(utteranceId: String?) {
                if (utteranceId == ttsLastPiece) sendTtsEvent(ttsPiece(utteranceId)?.first, "end")
            }

            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) {
                sendTtsEvent(ttsPiece(utteranceId)?.first, "error")
            }

            override fun onError(utteranceId: String?, errorCode: Int) {
                sendTtsEvent(ttsPiece(utteranceId)?.first, "error")
            }

            override fun onRangeStart(utteranceId: String?, start: Int, end: Int, frame: Int) {
                ttsPiece(utteranceId)?.let { (id, at) -> sendTtsEvent(id, "boundary", at + start) }
            }
        })
    }

    private fun completeTtsInitialization(status: Int) {
        if (destroyed) {
            try { tts?.shutdown() } catch (_: Throwable) {}
            tts = null
            ttsInitializing = false
            pendingTts = null
            return
        }
        if (ttsInitComplete) return
        val engine = tts ?: run {
            ttsInitializing = false
            pendingTts = null
            return
        }
        ttsInitializing = false
        ttsInitComplete = true
        ttsReady = status == TextToSpeech.SUCCESS
        if (ttsReady) {
            try {
                engine.setAudioAttributes(
                    AudioAttributes.Builder()
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .build()
                )
            } catch (_: Throwable) {}
            ttsReady = chooseOfflineVoice(engine)
            val queued = pendingTts
            pendingTts = null
            if (!ttsReady) {
                if (queued != null) sendTtsEvent(queued.utteranceId, "error", reason = "no-offline-voice")
                return
            }
            if (queued != null) speakNow(queued.text, queued.utteranceId, queued.rate)
        } else {
            val queued = pendingTts
            pendingTts = null
            if (queued != null) sendTtsEvent(queued.utteranceId, "error")
        }
    }

    private fun chooseOfflineVoice(engine: TextToSpeech): Boolean {
        val wanted = activity.resources.configuration.locales[0]
        ttsLanguage = wanted.toLanguageTag()
        val voices = try { engine.voices?.toList().orEmpty() } catch (_: Throwable) { emptyList() }
        val offline = voices.filter { voice ->
            !voice.isNetworkConnectionRequired &&
                !voice.features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED) &&
                voice.locale.language == wanted.language
        }
        val chosen = offline.maxWithOrNull(compareBy<Voice>({ it.locale.country == wanted.country }, { it.quality }, { -it.latency }))
        if (chosen == null) {
            Log.w("RapierBridge", "read-aloud refused: no offline voice for " + wanted.toLanguageTag())
            ttsRefusal = "no-offline-voice"
            return false
        }
        val set = try { engine.setVoice(chosen) == TextToSpeech.SUCCESS } catch (_: Throwable) { false }
        ttsRefusal = if (set) null else "no-offline-voice"
        return set
    }

    private fun speakNow(text: String, utteranceId: String, rate: Double): Boolean {
        val engine = tts ?: return false
        return try {
            engine.setSpeechRate(rate.coerceIn(0.25, 4.0).toFloat())
            val max = TextToSpeech.getMaxSpeechInputLength()
            val starts = generateSequence(0) { from ->
                if (text.length - from <= max) null else {
                    val space = text.lastIndexOf(' ', from + max - 1)
                    if (space > from) space + 1 else if (text[from + max - 1].isHighSurrogate()) from + max - 1 else from + max
                }
            }.toList()
            val ids = starts.map { if (it == 0) utteranceId else "$utteranceId#$it" }
            ttsLastPiece = ids.last()
            starts.indices.all { i ->
                val piece = text.substring(starts[i], starts.getOrElse(i + 1) { text.length })
                engine.speak(piece, if (i == 0) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD, null, ids[i]) == TextToSpeech.SUCCESS
            }
        } catch (t: Throwable) {
            Log.w("RapierBridge", "ttsSpeak failed (${t.javaClass.simpleName})")
            false
        }
    }

    private fun ttsStop() {
        pendingTts = null
        try { tts?.stop() } catch (_: Throwable) {}
    }

    private fun sendTtsEvent(utteranceId: String?, type: String, charIndex: Int? = null, reason: String? = null) {
        val id = utteranceId ?: return
        val detail = org.json.JSONObject().put("id", id).put("type", type)
        if (charIndex != null) detail.put("charIndex", charIndex)
        if (reason != null) detail.put("reason", reason)
        activity.postHostEvent("tts.event", detail)
    }


    internal fun watercolorOperation(operation: String): Boolean =
        operation.substringBefore('.') !in setOf("notes", "sync", "operations", "resources", "shares",
            "reminders", "voice", "media", "tts", "launcherIcon", "folder", "storage", "support") &&
            operation != "platform.microphoneSettings" && operation != "review.saved"

    internal fun privateOperation(operation: String): Boolean =
        operation.startsWith("notes.store.") && !operation.startsWith("notes.store.seal.") && operation != "notes.store.locked.open" ||
        operation in setOf("platform.state", "page.ready", "window.theme", "window.backState", "window.checkpointCompleted", "window.requestClose", "window.closeApproved", "window.cancelClose", "document.dirty",
            "pro.refresh", "water.pro.state", "water.pro.authorize", "resources.status", "resources.ensure", "parts.ensure", "tts.stop", "tts.pause")

    fun destroy() {
        disposeCloseAuthority()
        destroyed = true
        operations?.pageGone()
        documents.releaseRecoveryRenderer(rendererGeneration)
        stopVoice()
        storage?.close()
        originalFolder?.close()
        cancelLockedTransfer()
        if (AgentFunctions.operations === operations) AgentFunctions.operations = null
        if (RapierReminders.onActionsChanged === remindersChanged) RapierReminders.onActionsChanged = null
        notesStore?.close { androidBackup?.files?.close() }
        syncDispatch.close(detach = {
            if (syncCourierLazy.isInitialized()) try { syncCourier.request("detach", org.json.JSONObject()) } catch (_: Exception) {}
        }, cleanup = {
            if (syncCourierLazy.isInitialized()) try { syncCourier.close() } catch (_: Exception) {}
            if (syncTransfersLazy.isInitialized()) try { syncTransfers.close() } catch (_: Exception) {}
        })
        reminderUpload = null
        documents.discardRendererTransfer()
        activeHostRequestIds.clear()
        pendingTts = null
        try { tts?.stop() } catch (_: Throwable) {}
        try { tts?.shutdown() } catch (_: Throwable) {}
        tts = null
        ttsInitializing = false
        ttsInitComplete = false
        ttsReady = false
        ttsLanguage = null
    }

    fun restoreLauncherIcon() {
        if (destroyed || activity.isWatercolorApp) return
        runCatching { launcherIcon!!.restore() }.onSuccess { state ->
            if (state != null) activity.postHostEvent("launcherIcon.changed", state)
        }.onFailure { Log.w("RapierBridge", "Kept icon could not be applied (${it.javaClass.simpleName})") }
    }

    companion object {
        private const val HOST_CONTROL_MAX_CHARS = NativeTransport.CONTROL_LIMIT
        private const val HOST_FRAME_MAX_BYTES = 8 + NativeTransport.HEADER_LIMIT + NativeDocumentFrames.CHUNK
        private const val HOST_ID_MAX_CHARS = 160
        private const val HOST_OPERATION_MAX_CHARS = 96
        private const val HOST_ERROR_MAX_CHARS = 240
        private const val HOST_NAME_MAX_CHARS = 512
        private const val HOST_PATH_MAX_CHARS = 4096
        private const val HOST_EXTERNAL_URL_MAX_CHARS = 5120
        private const val HOST_AUTHORITY_MAX_CHARS = 256
        private const val HOST_FILE_GENERATION_MAX_CHARS = 96
        private const val HOST_TTS_MAX_CHARS = 500_000
    }
}
