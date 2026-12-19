// SPDX-License-Identifier: AGPL-3.0-only
package app.rapier

import org.json.JSONObject

private object BuildConfig { const val APP_DISPLAY_NAME = "Rapier" }

/* PRODUCTION_CONSTANTS */

private data class Uri(private val value: String) {
    val scheme: String? get() = value.substringBefore(':').takeIf { ':' in value }
    override fun toString() = value
    companion object { fun parse(value: String) = Uri(value) }
}
private class ClipData(vararg val items: Item) {
    class Item(val uri: Uri? = null, val text: String? = null)
    val itemCount get() = items.size
    fun getItemAt(index: Int) = items[index]
}
private class Intent(val data: Uri? = null, val clipData: ClipData? = null, val flags: Int = 0, val type: String? = null, val results: ArrayList<String>? = null) {
    fun getStringArrayListExtra(name: String): ArrayList<String>? = if (name == RecognizerIntent.EXTRA_RESULTS) results else null
}
private object RecognizerIntent { const val EXTRA_RESULTS = "android.speech.extra.RESULTS" }
private fun interface ValueCallback<T> { fun onReceiveValue(value: T?) }
private open class Activity {
    var isFinishing = false
    var isDestroyed = false
    var finishes = 0
    fun finish() { finishes++; isFinishing = true }
    fun checkSelfPermission(name: String) = ContextCompat.permission
    open fun onBackPressed() {}
    var movedToBack = 0
    fun moveTaskToBack(nonRoot: Boolean): Boolean { movedToBack++; return true }
    open fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {}
    val launches = mutableListOf<Pair<Intent, Int>>()
    fun startActivityForResult(intent: Intent, requestCode: Int) { launches.add(intent to requestCode) }
    open fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {}
    companion object { const val RESULT_OK = -1; const val RESULT_CANCELED = 0 }
}
private class WebView {
    var evaluations = 0
    var reply: ((String) -> Unit)? = null
    fun evaluateJavascript(script: String, done: (String) -> Unit) { evaluations++; reply = done }
}
private class PermissionRequest {
    val grants = mutableListOf<List<String>>()
    var denials = 0
    fun grant(resources: Array<String>) { grants.add(resources.toList()) }
    fun deny() { denials++ }
    companion object { const val RESOURCE_AUDIO_CAPTURE = "audio" }
}
private object PackageManager { const val PERMISSION_GRANTED = 0 }
private object Manifest { object permission { const val RECORD_AUDIO = "android.permission.RECORD_AUDIO" } }
private object ContextCompat {
    var permission = PackageManager.PERMISSION_GRANTED
    fun checkSelfPermission(activity: Activity, name: String) = permission
}
private object Log { fun w(tag: String, message: String) {} }
private class AlertDialog {
    var shown = 0
    var dismissed = 0
    fun show() { shown++ }
    fun dismiss() { dismissed++ }
    class Builder(context: Any) {
        fun setTitle(title: String) = this
        fun setMessage(message: String) = this
        fun setPositiveButton(text: String, listener: (Any?, Int) -> Unit) = this
        fun setNegativeButton(text: String, listener: (Any?, Int) -> Unit) = this
        fun setOnCancelListener(listener: (Any?) -> Unit) = this
        fun create() = AlertDialog()
    }
}
private object RapierState { const val PENDING_SAVE_RESULT = "pending_save_result" }
private object LockedNotes {
    const val CREDENTIAL_REQUEST = 0x524c
    fun key(context: Any) = ByteArray(32)
}
private class Preferences {
    val values = mutableMapOf<String, String>()
    fun safeString(key: String): String? = values[key]
    fun edit() = Editor()
    inner class Editor {
        private val writes = mutableMapOf<String, String?>()
        fun putString(key: String, value: String) = apply { writes[key] = value }
        fun remove(key: String) = apply { writes[key] = null }
        fun commit(): Boolean {
            for ((key, value) in writes) if (value == null) values.remove(key) else values[key] = value
            return true
        }
    }
}
private class Documents(private val prefs: Preferences) {
    data class Intake(val uri: Uri, val flags: Int, val mime: String?)
    data class Save(val uri: Uri?, val flags: Int, val durableResult: String?)
    val intakes = mutableListOf<Intake>()
    val saves = mutableListOf<Save>()
    val saveConsumed = mutableListOf<() -> Unit>()
    fun queueUriIntake(uri: Uri, grantedFlags: Int, mimeHint: String?) { intakes.add(Intake(uri, grantedFlags, mimeHint)) }
    fun completePendingSave(uri: Uri?, flags: Int, consumed: () -> Unit) {
        saves.add(Save(uri, flags, prefs.safeString(RapierState.PENDING_SAVE_RESULT)))
        saveConsumed.add(consumed)
    }
}

private class FolderReply {
    val results = mutableListOf<Pair<Int, Intent?>>()
    fun selected(code: Int, data: Intent?) { results.add(code to data) }
}
private class Bridge { val originalFolder = FolderReply() }
private class CallbackHost(val prefs: Preferences = Preferences()) : Activity() {
    private lateinit var bridge: Bridge
    lateinit var webView: WebView
    val documents = Documents(prefs)
    var activityDestroyed = false
    var activityResumed = true
    /* PRODUCTION_BACK_STATE */
    var pageReadyForNotes = true
    var webViewUpdateRequired = false
    var lockScreenNotesActive = false
    var lockedNoteMode = false
    var capturePreparing = false
    var unlocks = 0
    var unlockReply: ((Boolean) -> Unit)? = null
    var closeNegotiations = 0
    private var pendingAudioCapture: Pair<WebView, PermissionRequest>? = null
    private var lockedCredentialReply: ((Result<ByteArray>) -> Unit)? = null
    private var voiceDialogReply: ((JSONObject) -> Unit)? = null
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private var fileChooserPurpose = FILE_CHOOSER_PURPOSE_ATTACHMENT
    private var fileChooserActive = false
    private var fileChooserAllowsMultiple = false
    private var documentPickerReply: ((JSONObject) -> Unit)? = null
    /* PRODUCTION_SAVE_RESULT */
    private var pendingSaveResult: PendingSaveResult? = null
    private var savePickerActive = false
    val toasts = mutableListOf<String>()
    private fun showNativeToast(message: String) { toasts.add(message) }
    fun folderPickerActive() = fileChooserActive
    fun startFolderPicker() { fileChooserActive = true }
    private fun unlockNotes(done: (Boolean) -> Unit) { unlocks++; unlockReply = done }
    private fun requestCloseNegotiation() { closeNegotiations++ }
    private fun finishReminderPermission() {}

    fun choose(multiple: Boolean = false, purpose: String = FILE_CHOOSER_PURPOSE_ATTACHMENT): MutableList<List<Uri>?> {
        val received = mutableListOf<List<Uri>?>()
        fileChooserCallback = ValueCallback { received.add(it?.toList()) }
        fileChooserPurpose = purpose
        fileChooserActive = true
        fileChooserAllowsMultiple = multiple
        return received
    }
    fun pick(purpose: String, page: Boolean = true): MutableList<String> {
        val replies = mutableListOf<String>()
        fileChooserCallback = null
        fileChooserPurpose = purpose
        fileChooserActive = true
        fileChooserAllowsMultiple = false
        documentPickerReply = if (page) { reply -> replies.add(reply.toString()) } else null
        return replies
    }
    fun startSave(ready: Boolean) { savePickerActive = true; if (ready) bridge = Bridge() }
    fun saveActive() = savePickerActive
    fun retainedSave(): Pair<Uri?, Int>? = pendingSaveResult?.let { it.uri to it.grantFlags }
    fun restoredSave(): Pair<Uri?, Int>? = restorePendingSaveResult()?.let { it.uri to it.grantFlags }
    fun requestAudio(): PermissionRequest {
        webView = WebView()
        val request = PermissionRequest()
        pendingAudioCapture = webView to request
        return request
    }
    fun audioPending() = pendingAudioCapture != null

    /* PRODUCTION_CALLBACKS */
    /* PRODUCTION_AUDIO_RESULT */
}

fun main() {
    var checks = 0
    fun witness(ok: Boolean, reason: String) { check(ok) { reason }; checks++ }
    val first = Uri.parse("content://documents/first.md")
    val second = Uri.parse("content://documents/second.md")

    val invalid = listOf(
        "text-only ClipData" to Intent(clipData = ClipData(ClipData.Item(text = "not a file"))),
        "several files for a single selection" to Intent(clipData = ClipData(ClipData.Item(first), ClipData.Item(second))),
        "non-content URI" to Intent(data = Uri.parse("file:///private/document.md")),
    )
    for ((name, data) in invalid) for (purpose in listOf(FILE_CHOOSER_PURPOSE_ATTACHMENT, FILE_CHOOSER_PURPOSE_OPEN)) {
        val host = CallbackHost()
        val received = host.choose(purpose = purpose)
        host.onActivityResult(REQUEST_FILE_CHOOSER, Activity.RESULT_OK, data)
        witness(received == listOf(null) && host.documents.intakes.isEmpty(), "$name reached $purpose instead of refusing the selection")
        host.onActivityResult(REQUEST_FILE_CHOOSER, Activity.RESULT_OK, Intent(data = first))
        witness(received == listOf(null) && host.documents.intakes.isEmpty(), "$name left a consumed picker able to deliver again")
    }
    run {
        val host = CallbackHost()
        val received = host.choose(multiple = true)
        host.onActivityResult(REQUEST_FILE_CHOOSER, Activity.RESULT_OK, Intent(clipData = ClipData(ClipData.Item(first), ClipData.Item(text = "not a file"))))
        witness(received == listOf(null) && host.documents.intakes.isEmpty(), "mixed ClipData silently dropped the invalid item")
    }
    run {
        val host = CallbackHost()
        val received = host.choose(multiple = true)
        host.onActivityResult(REQUEST_FILE_CHOOSER, Activity.RESULT_OK, Intent(clipData = ClipData(ClipData.Item(first), ClipData.Item(second))))
        witness(received == listOf(listOf(first, second)) && host.documents.intakes.isEmpty(), "a valid multiple attachment selection was changed or diverted")
    }
    run {
        val host = CallbackHost()
        val received = host.choose(purpose = FILE_CHOOSER_PURPOSE_OPEN)
        host.onActivityResult(REQUEST_FILE_CHOOSER, Activity.RESULT_OK, Intent(data = first, flags = 65, type = "text/markdown"))
        witness(received == listOf(null) && host.documents.intakes == listOf(Documents.Intake(first, 65, "text/markdown")), "document Open lost its URI grant or bypassed acknowledged intake")
    }

    run {
        val host = CallbackHost()
        val replies = host.pick(FILE_CHOOSER_PURPOSE_OPEN)
        host.onActivityResult(REQUEST_FILE_CHOOSER, Activity.RESULT_OK, Intent(data = first, flags = 67, type = "text/markdown"))
        witness(replies == listOf("{\"started\":true}") && host.documents.intakes == listOf(Documents.Intake(first, 67, "text/markdown")), "file.open lost its file, its grant or its answer")
        host.onActivityResult(REQUEST_FILE_CHOOSER, Activity.RESULT_OK, Intent(data = second))
        witness(replies.size == 1 && host.documents.intakes.size == 1, "a consumed file.open picker delivered again")
    }
    for (purpose in listOf(FILE_CHOOSER_PURPOSE_OPEN, FILE_CHOOSER_PURPOSE_COMPARE)) {
        val host = CallbackHost()
        val replies = host.pick(purpose)
        host.onActivityResult(REQUEST_FILE_CHOOSER, Activity.RESULT_CANCELED, null)
        witness(replies == listOf("{\"cancelled\":true}") && host.documents.intakes.isEmpty(), "a cancelled $purpose picker did not say so")
    }
    run {
        val host = CallbackHost()
        host.pick(FILE_CHOOSER_PURPOSE_COMPARE, page = false)
        host.onActivityResult(REQUEST_FILE_CHOOSER, Activity.RESULT_OK, Intent(data = first))
        witness(host.documents.intakes.isEmpty(), "a Compare file whose page is gone opened as a document")
        val reopened = CallbackHost()
        reopened.pick(FILE_CHOOSER_PURPOSE_OPEN, page = false)
        reopened.onActivityResult(REQUEST_FILE_CHOOSER, Activity.RESULT_OK, Intent(data = first, flags = 67))
        witness(reopened.documents.intakes.size == 1, "an Open picked after the page was recreated was lost")
    }

    run {
        val host = CallbackHost()
        host.startFolderPicker()
        host.onActivityResult(REQUEST_ORIGINAL_FOLDER, Activity.RESULT_OK, Intent(data = first))
        witness(!host.folderPickerActive() && host.toasts == listOf("Choose the folder again"),
            "a folder result before bridge startup crashed, kept the picker locked, or omitted the retry notice")
        val canceled = CallbackHost()
        canceled.startFolderPicker()
        canceled.onActivityResult(REQUEST_ORIGINAL_FOLDER, Activity.RESULT_CANCELED, null)
        witness(!canceled.folderPickerActive() && canceled.toasts.isEmpty(),
            "a canceled folder result before bridge startup stayed active or showed a retry notice")
    }

    for (ready in listOf(false, true)) for (cancelled in listOf(false, true)) {
        val host = CallbackHost()
        host.startSave(ready)
        host.onActivityResult(REQUEST_SAVE_AS, if (cancelled) Activity.RESULT_CANCELED else Activity.RESULT_OK, Intent(data = first, flags = 67))
        val expected = (if (cancelled) null else first) to 67
        witness(!host.saveActive(), "the save result did not release its picker")
        if (ready) {
            val saved = host.documents.saves.singleOrNull()
            witness(saved != null && (saved.uri to saved.flags) == expected, "the live bridge lost or changed its save result")
            val durable = saved?.durableResult?.let { CallbackHost(Preferences().apply { values[RapierState.PENDING_SAVE_RESULT] = it }).restoredSave() }
            witness(durable == expected && CallbackHost(host.prefs).restoredSave() == expected && host.retainedSave() == null,
                "the durable result was cleared while native completion was still queued")
            host.documents.saveConsumed.single().invoke()
            witness(host.prefs.values.isEmpty(), "native consumption did not release the durable picker result")
        } else {
            witness(host.documents.saves.isEmpty() && host.retainedSave() == expected, "save completion ran before the bridge or lost its pending result")
            witness(CallbackHost(host.prefs).restoredSave() == expected, "the save result did not survive an activity restart")
        }
    }

    run {
        val prefs = Preferences()
        val previous = CallbackHost(prefs)
        previous.startSave(true)
        previous.onActivityResult(REQUEST_SAVE_AS, Activity.RESULT_OK, Intent(data = first, flags = 67))
        val next = CallbackHost(prefs)
        next.startSave(true)
        next.onActivityResult(REQUEST_SAVE_AS, Activity.RESULT_OK, Intent(data = first, flags = 67))
        val retained = prefs.safeString(RapierState.PENDING_SAVE_RESULT)
        witness(retained != previous.documents.saves.single().durableResult, "repeated picker destinations reused their result identity")
        previous.documents.saveConsumed.single().invoke()
        witness(prefs.safeString(RapierState.PENDING_SAVE_RESULT) == retained,
            "a previous Activity's completion erased the next picker's durable result")
        next.documents.saveConsumed.single().invoke()
        witness(prefs.values.isEmpty(), "the new picker result could not release its own custody")
    }

    run {
        val host = CallbackHost()
        val request = host.requestAudio()
        host.onRequestPermissionsResult(REQUEST_MICROPHONE, emptyArray(), intArrayOf())
        witness(request.denials == 1 && request.grants.isEmpty() && !host.audioPending(), "an empty permission result granted audio or retained the request")
    }
    run {
        val host = CallbackHost()
        val request = host.requestAudio()
        host.onRequestPermissionsResult(REQUEST_MICROPHONE, arrayOf(Manifest.permission.RECORD_AUDIO), intArrayOf(PackageManager.PERMISSION_GRANTED))
        witness(request.denials == 0 && request.grants == listOf(listOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)), "a live authorized audio request was refused")
    }
    run {
        val host = CallbackHost()
        val request = host.requestAudio()
        host.webView = WebView()
        host.onRequestPermissionsResult(REQUEST_MICROPHONE, arrayOf(Manifest.permission.RECORD_AUDIO), intArrayOf(PackageManager.PERMISSION_GRANTED))
        witness(request.denials == 1 && request.grants.isEmpty(), "a replaced renderer inherited microphone authority")
    }

    run {
        val host = CallbackHost()
        host.webView = WebView()
        host.lockScreenNotesActive = true
        host.onBackPressed()
        host.webView.reply?.invoke("true")
        witness(host.unlocks == 0 && host.webView.evaluations == 1 && host.lockScreenNotesActive && host.closeNegotiations == 0 && host.finishes == 0, "consumed back unlocked a capture or bypassed its page owner")
        host.lockScreenNotesActive = false
        host.onBackPressed()
        host.webView.reply?.invoke("true")
        witness(host.closeNegotiations == 0 && host.finishes == 0, "back ignored the editor's refusal to depart")
        host.onBackPressed()
        host.webView.reply?.invoke("false")
        witness(host.closeNegotiations == 1 && host.finishes == 0, "back bypassed the document owner's close negotiation")
    }
    println(JSONObject().put("callbackChecks", checks).put("dexChecks", rapier.build.dexWitness()).toString())
}
