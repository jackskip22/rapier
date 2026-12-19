package app.rapier.sync

import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.widget.Button
import android.widget.ImageView
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.io.File
import java.net.URI
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.util.Locale
import java.util.concurrent.Executors

internal class PlainSetupScreen(private val activity: ProviderSetupActivity, saved: Bundle?, private val durability: FileDurability = androidFileDurability) {
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val base: File = activity.applicationContext.noBackupFilesDir
    private val box by lazy { SecretBox(File(base, "providers"), durability) }
    private val google by lazy { googleDriveAuthorization(activity.applicationContext, box::slot) }
    private val github by lazy { GitHubSignIn(box::slot) }
    private val places by lazy { PlainDestinations(File(base, "plain"), durability) }
    private val look = CompanionLook(activity)
    private val column: LinearLayout
    private val recovery: LinearLayout
    private val chosen: LinearLayout
    private val form: LinearLayout
    private val status: TextView
    private var service: String? = saved?.getString("plainService")
    private val fields = linkedMapOf<String, EditText>()
    private var folder: EditText? = null
    private var busy = false
    private var closed = false
    private var setupAllowed = false
    private var activeDialog: AlertDialog? = null
    private var pendingCallback: Pair<String, String>? = null
    private var pendingDrive: String? = saved?.getString("driveCustody")
    private var pendingCloudflareAccountCustody: String? = saved?.getString("cloudflareAccountCustody")
    private val begun = mutableSetOf<String>()
    private var prefill: String? = saved?.getString("folderValue")
    private var prefillEndpoint: String? = saved?.getString("coord_endpoint")
    private var prefillMap: Map<String, String> = NON_SECRET_FIELDS.mapNotNull { key ->
        saved?.getString("coord_$key")?.let { key to it }
    }.toMap()
    private var replacingDestinationId: String? = saved?.getString("replacingDestinationId")
    private var cloudflareDevices: Pair<String, List<CloudflareSetup.DeviceRow>>? = null
    private var cloudflareStorage: Pair<String, CloudflareSetup.StorageStatus>? = null
    private var subformOpen = false
    private var r2StepOpen = false
    private var r2StepDismissed = false
    private var r2LimitConfirm = false
    internal var cloudflareExchange: () -> Exchange = { SocketExchange() }
    internal var cloudflareHttp: CloudflareTokenPost = CloudflareOAuthHttp()
    internal var cloudflareRegistration: () -> CloudflareRegistration? = { NativeCloudflare.registration }
    internal var cloudflareSlots: (String) -> CredentialSlot = { box.slot(it) }
    internal var plainExchange: () -> Exchange = { SocketExchange() }
    internal var plainSlots: (String) -> CredentialSlot = { box.slot(it) }
    internal fun resetR2DismissedForTest() { r2StepDismissed = false; r2StepOpen = false; r2LimitConfirm = false }
    private fun androidDeviceName(): String = Build.MODEL?.replace(Regex("[\\x00-\\x1f\\x7f-\\x9f]+"), " ")?.trim()?.take(64)?.ifEmpty { "Android phone" } ?: "Android phone"
    private fun storageWords(bytes: Long): String {
        val df = DecimalFormat("#.##", DecimalFormatSymbols(Locale.US))
        return when {
            bytes >= 1_000_000_000L -> "${df.format(bytes / 1_000_000_000.0)} GB"
            bytes >= 1_000_000L -> "${df.format(bytes / 1_000_000.0)} MB"
            else -> "${df.format(bytes / 1_000.0)} kB"
        }
    }
    companion object {
        const val DRIVE_AUTHORIZATION = 17490
        private val NON_SECRET_FIELDS = listOf("endpoint", "username", "bucket", "region", "accountId", "jurisdiction")
    }

    init {
        activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        look.window()
        column = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(look.dp(24), look.dp(16), look.dp(24), look.dp(24))
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
            isSaveEnabled = false
        }
        label("Sync", 30f, head = true)
        recovery = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; column.addView(this) }
        chosen = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; column.addView(this) }
        form = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; column.addView(this) }
        status = label("")
        activity.setContentView(ScrollView(activity).apply { isSaveEnabled = false; fitsSystemWindows = true; addView(column) })
        paintForm()
    }

    private fun label(text: String, size: Float = 16f, head: Boolean = false, into: LinearLayout = column) =
        look.text(TextView(activity).apply { this.text = text; into.addView(this) }, size, head)
    private fun choice(text: String, into: LinearLayout, inverted: Boolean = false, action: () -> Unit) =
        look.choice(Button(activity), inverted).apply { this.text = text; setOnClickListener { if (!busy) action() }; into.addView(this) }
    private fun field(name: String, hint: String, secret: Boolean = false, value: String = "") = look.field(EditText(activity)).apply {
        this.hint = hint; setSingleLine(true); isSaveEnabled = false; setText(value)
        inputType = InputType.TYPE_CLASS_TEXT or if (secret) InputType.TYPE_TEXT_VARIATION_PASSWORD else InputType.TYPE_TEXT_VARIATION_URI
        imeOptions = EditorInfo.IME_FLAG_NO_EXTRACT_UI or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        form.addView(this, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = look.dp(6) })
        fields[name] = this
    }

    private fun paintForm() {
        form.removeAllViews(); fields.clear(); folder = null
        fun signInReady(id: String?): Boolean = when (id) {
            CloudflareSetup.SERVICE -> NativeCloudflare.registration != null
            NativeICloud.SERVICE -> NativeICloud.registration != null
            "github" -> NativeOAuthStorage.githubRegistration != null
            "drive" -> BuildConfig.DRIVE_ANDROID_AUTH_READY
            "dropbox", "onedrive" -> OAuthServices.named(id)?.let { NativeOAuthStorage.registration(it) } != null
            else -> true
        }
        val chosenService = service.takeIf { setupAllowed && signInReady(it) }
        subformOpen = chosenService != null
        if (chosenService == null) {
            val offered = listOf(CloudflareSetup.SERVICE, NativeICloud.SERVICE, "onedrive", "dropbox", "drive", "github", "webdav", "s3", "r2") +
                if (BuildConfig.WORKSPACE_QUALIFIED) listOf(AccessProtocol.SERVICE) else emptyList()
            for (id in offered) {
                val ready = signInReady(id)
                val label = PlainPlaces.label(id)
                choice(if (ready) label else "$label · " + (if (id == CloudflareSetup.SERVICE) "Available soon" else "Coming soon"), form) { if (ready) chooseService(id) }.apply {
                    isEnabled = ready
                    alpha = if (ready && setupAllowed) 1f else .45f
                }
            }
            choice("Join from link", form) { openJoinLink() }.apply { alpha = if (setupAllowed) 1f else .45f }
            activity.syncBackState()
            return
        }
        label(PlainPlaces.label(chosenService), 24f, head = true, into = form)
        if (chosenService == AccessProtocol.SERVICE) {
            field("endpoint", "Workspace address (https://…)", value = prefillEndpoint.orEmpty()); prefillEndpoint = null
            choice("Sign in to your workspace", form, inverted = true) { signInWorkspace() }
            choice("Back", form) { clearRestoredPrefill(); service = null; status.text = ""; paintForm() }
            activity.syncBackState()
            return
        }
        if (chosenService == CloudflareSetup.SERVICE && pendingCloudflareAccountCustody != null) {
            val savedAccountId = prefillMap["accountId"].orEmpty()
            prefillMap = emptyMap()
            field("accountId", "Cloudflare account ID", value = savedAccountId)
            choice("Check and choose", form, inverted = true) { finishCloudflareAccountChoice() }
            choice("Back", form) { clearRestoredPrefill(); pendingCloudflareAccountCustody = null; service = null; status.text = ""; paintForm() }
            activity.syncBackState()
            return
        }
        folder = field("folder", "Folder name", value = prefill ?: "Rapier Notes"); prefill = null
        if (chosenService == "github") label("Choose a repository in GitHub.", into = form)
        val pf = prefillMap; prefillMap = emptyMap()
        if (replacingDestinationId != null) folder?.isEnabled = false
        when (chosenService) {
            "webdav" -> { field("endpoint", "WebDAV address (https://…)", value = pf["endpoint"].orEmpty()); field("username", "User name", value = pf["username"].orEmpty()); field("password", "App password", secret = true) }
            "s3" -> { field("endpoint", "Endpoint (https://…)", value = pf["endpoint"].orEmpty()); field("bucket", "Bucket", value = pf["bucket"].orEmpty()); field("region", "Region", value = pf["region"].orEmpty()); field("accessKeyId", "Access key ID"); field("secretAccessKey", "Secret access key", secret = true) }
            "r2" -> { field("accountId", "Cloudflare account ID", value = pf["accountId"].orEmpty()); field("bucket", "R2 bucket", value = pf["bucket"].orEmpty()); field("jurisdiction", "Jurisdiction", value = pf["jurisdiction"] ?: "default"); field("accessKeyId", "Access key ID"); field("secretAccessKey", "Secret access key", secret = true) }
        }
        if (replacingDestinationId != null) {
            for (locked in listOf("endpoint", "bucket", "region", "accountId", "jurisdiction")) fields[locked]?.isEnabled = false
        }
        val signsIn = chosenService == "github" || chosenService == CloudflareSetup.SERVICE || chosenService == NativeICloud.SERVICE || OAuthServices.named(chosenService) != null
        val submitLabel = if (replacingDestinationId != null) "Save storage settings" else if (signsIn) "Sign in to ${PlainPlaces.label(chosenService)}" else "Check and choose"
        choice(submitLabel, form, inverted = true) { if (signsIn) signIn(chosenService) else checkKey(chosenService) }
        choice("Back", form) { clearSecrets(); clearRestoredPrefill(); replacingDestinationId = null; service = null; status.text = ""; paintForm() }
        activity.syncBackState()
    }

    internal fun consumesBack(): Boolean = !closed && (subformOpen || r2LimitConfirm || r2StepOpen)

    internal fun handleBack(): Boolean {
        if (!consumesBack()) return false
        if (busy) return true
        if (r2LimitConfirm) {
            r2LimitConfirm = false
            activity.syncBackState()
            refresh()
            return true
        }
        if (r2StepOpen) {
            r2StepOpen = false
            r2StepDismissed = true
            activity.syncBackState()
            val cfPlace = try { places.approved().firstOrNull { it.service == CloudflareSetup.SERVICE } } catch (_: Exception) { null }
            if (cfPlace != null) cancelCloudflareR2(cfPlace) else refresh()
            return true
        }
        clearSecrets()
        clearRestoredPrefill()
        pendingCloudflareAccountCustody = null
        replacingDestinationId = null
        service = null
        status.text = ""
        paintForm()
        return true
    }

    private fun clearSecrets() { for (name in listOf("password", "secretAccessKey", "accessKeyId")) fields[name]?.text?.clear() }

    private fun clearRestoredPrefill() {
        prefill = null
        prefillEndpoint = null
        prefillMap = emptyMap()
    }

    private fun presentDialog(builder: AlertDialog.Builder) {
        if (closed || activity.isFinishing || activity.isDestroyed) return
        activeDialog?.dismiss()
        val shown = builder.create()
        shown.setOnDismissListener { if (activeDialog === shown) activeDialog = null }
        activeDialog = shown
        shown.show()
    }

    private fun proAllowed() = BackgroundEntitlement(activity.applicationContext).use { it.entitled() }

    private fun chooseService(id: String) {
        val choose: () -> Unit = { clearRestoredPrefill(); setupAllowed = true; pendingCloudflareAccountCustody = null; replacingDestinationId = null; service = id; status.text = ""; paintForm() }
        run("") { choose }
    }

    private fun openJoinLink() {
        val open: () -> Unit = { setupAllowed = true; promptJoinLink() }
        run("") { open }
    }

    private fun run(label: String, setup: Boolean = true, operation: () -> (() -> Unit)?) {
        if (busy || closed) return
        busy = true; status.text = label
        worker.execute {
            val result: (() -> Unit)? = try {
                if (setup) CredentialAdmission.withAdmission({
                    if (!proAllowed()) throw Refusal("PRO_REQUIRED", "Rapier Pro is required to sync your notes.")
                }) { operation() } else operation()
            } catch (error: Refusal) { {
                status.text = error.message?.takeIf { it.isNotEmpty() } ?: "That did not finish. Nothing was approved."
                if (error.code == "PRO_REQUIRED") {
                    clearSecrets(); clearRestoredPrefill(); setupAllowed = false; pendingCloudflareAccountCustody = null; replacingDestinationId = null; service = null; paintForm()
                    try { BackgroundEntitlement(activity.applicationContext).use { activity.startActivity(it.proIntent()) } }
                    catch (_: Exception) {   }
                }
            } }
                catch (_: Exception) { { status.text = "That did not finish. Nothing was approved." } }
            main.post { if (!closed) { busy = false; result?.invoke(); if (!dispatchCallback()) refresh() } }
        }
    }

    private fun showJoinQr(place: PlainDestination) {
        run("") {
            val coords = PlainPlaces.keyCoordinates(place, plainSlots(PlainPlaces.secretName(place.id)))
            val url = PlainJoinQr.encodeJoinUrl(place, coords)
            val bitmap = PlainJoinQr.renderBitmap(url)
            val show: () -> Unit = {
                val wrap = LinearLayout(activity).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(look.dp(24), look.dp(16), look.dp(24), look.dp(8))
                    addView(ImageView(activity).apply { setImageBitmap(bitmap); adjustViewBounds = true })
                    addView(TextView(activity).apply {
                        text = "Scan this code on your other device, then type your key there. Your key is never in this link."
                        setPadding(0, look.dp(12), 0, 0)
                    })
                }
                presentDialog(
                    AlertDialog.Builder(activity)
                        .setTitle("Connect another device")
                        .setView(wrap)
                        .setPositiveButton("Copy link") { _, _ ->
                            val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                            cm?.setPrimaryClip(ClipData.newPlainText("Rapier Sync join link", url))
                            status.text = "Join link copied without your key."
                        }
                        .setNegativeButton("Close", null),
                )
            }
            show
        }
    }

    private fun promptJoinLink() {
        val input = EditText(activity).apply {
            hint = "https://rapier.website/#join=…"
            setSingleLine(true)
        }
        presentDialog(
            AlertDialog.Builder(activity)
                .setTitle("Join from link")
                .setView(input)
                .setPositiveButton("Continue") { _, _ ->
                    val decoded = PlainJoinQr.decodeJoinUrl(input.text?.toString().orEmpty())
                    if (decoded == null) {
                        status.text = "That join link is not valid."
                    } else {
                        run("") {
                            val openJoined: () -> Unit = {
                                setupAllowed = true
                                replacingDestinationId = null
                                service = decoded.service
                                prefill = decoded.folder
                                prefillMap = decoded.fields
                                status.text = "Type your key to connect ${decoded.folder}."
                                paintForm()
                            }
                            openJoined
                        }
                    }
                }
                .setNegativeButton("Cancel", null),
        )
    }

    private fun beginReplaceKey(place: PlainDestination) {
        run("") {
            val coords = PlainPlaces.keyCoordinates(place, plainSlots(PlainPlaces.secretName(place.id)))
            val openReplace: () -> Unit = {
                setupAllowed = true
                replacingDestinationId = place.id
                service = place.service
                prefill = place.folder
                prefillMap = coords
                status.text = "Enter the new key or password for ${place.folder}."
                paintForm()
            }
            openReplace
        }
    }

    private fun checkKey(id: String) {
        val typed = fields.mapValues { it.value.text.toString() }; val name = folder?.text?.toString()?.trim().orEmpty()
        val replacingId = replacingDestinationId
        clearSecrets()
        run("Checking…") {
            val account = PlainPlaces.keyAccount(id, typed); val key = PlainPlaces.keyFields(id, typed)
            if (replacingId != null) {
                val existing = places.resolve(replacingId)
                val store = PlainPlaces.open(existing, { PlainPlaces.keyRecord(existing, key) }, { "" }, plainExchange())
                try { PlainPlaces.replaceKey(places, replacingId, account, key, store, plainSlots(PlainPlaces.secretName(replacingId))) }
                finally { store.close() }
                val done: () -> Unit = { replacingDestinationId = null; service = null; paintForm(); status.text = "Storage settings replaced for ${existing.folder}." }
                done
            } else {
                val probe = PlainDestination("0".repeat(32), id, account, name)
                val store = PlainPlaces.open(probe, { PlainPlaces.keyRecord(probe, key) }, { "" }, plainExchange())
                try { PlainPlaces.approve(places, id, account, name, true, store) { approved, alreadyApproved ->
                    PlainPlaces.sealKey(PlainDestination(approved, id, account, name), key, plainSlots(PlainPlaces.secretName(approved)), alreadyApproved)
                } }
                finally { store.close() }
                val done: () -> Unit = { service = null; paintForm(); status.text = "Open Sync in Rapier and choose ${PlainPlaces.label(id)}." }
                done
            }
        }
    }

    private fun signIn(id: String) {
        val name = folder?.text?.toString()?.trim().orEmpty()
        if (id == "drive") { signInGoogle(name); return }
        if (id == "github") { signInGitHub(name); return }
        if (id == CloudflareSetup.SERVICE) { signInCloudflare(name); return }
        if (id == NativeICloud.SERVICE) { signInICloud(name); return }
        val service = OAuthServices.named(id) ?: return
        val registration = NativeOAuthStorage.registration(service) ?: run { status.text = "${service.label} sign-in is not available in this version of Rapier Sync."; return }
        run("Opening ${service.label}…") {
            val (custody, uri) = plainSignIn(id, base, box::slot, durability).begin(name, registration, consent = true)
            synchronized(begun) { begun += custody }
            val launch: () -> Unit = { try {
                activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(uri.toASCIIString())).addCategory(Intent.CATEGORY_BROWSABLE))
            } catch (_: Exception) { status.text = "No browser could open ${service.label} sign-in." } }
            launch
        }
    }

    private fun signInGitHub(name: String) {
        val registration = NativeOAuthStorage.githubRegistration ?: run { status.text = "GitHub sign-in is not available in this version of Rapier Sync."; return }
        run("Opening GitHub…") {
            val waiting = github.pending()
            if (waiting != null) {
                synchronized(begun) { begun -= waiting.custody }
                if (waiting.folder != name) throw Refusal("OAUTH_CUSTODY", "Finish or cancel the saved GitHub sign-in before choosing another folder.")
                continueGitHub(github.resume(waiting.custody))
            } else continueGitHub(github.begin(name, registration, consent = true))
        }
    }

    private fun continueGitHub(step: GitHubSignIn.Step): () -> Unit {
        val uri = step.uri
        if (uri != null) {
            synchronized(begun) { begun += step.custody }
            return {
                try { activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(uri.toASCIIString())).addCategory(Intent.CATEGORY_BROWSABLE)) }
                catch (_: Exception) {
                    synchronized(begun) { begun -= step.custody }
                    status.text = "No browser could open GitHub sign-in."
                }
            }
        }
        synchronized(begun) { begun -= step.custody }
        NativeOAuthStorage.approveGitHub(places, github, step.custody, box::slot)
        val repository = github.selected(step.custody) ?: throw Refusal("CREDENTIAL", "The selected GitHub repository could not be read.")
        return {
            service = null; paintForm()
            status.text = "${repository.repository} · ${repository.branch}. Open Sync in Rapier and choose GitHub."
        }
    }

    private fun signInICloud(name: String) {
        val reg = NativeICloud.registration ?: run { status.text = "iCloud sign-in is not available in this version of Rapier Sync."; return }
        run("Opening iCloud…") {
            val (custody, uri) = NativeICloud.beginPlain(base, name, reg, consent = true, slot = plainSlots, exchange = plainExchange, durability = durability)
            synchronized(begun) { begun += custody }
            val launch: () -> Unit = { try {
                activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(uri.toASCIIString())).addCategory(Intent.CATEGORY_BROWSABLE))
            } catch (_: Exception) { status.text = "No browser could open iCloud sign-in." } }
            launch
        }
    }

    private fun signInCloudflare(name: String) {
        val registration = cloudflareRegistration() ?: run { status.text = "Cloudflare sign-in is not available in this version of Rapier Sync."; return }
        run("Opening Cloudflare…") {
            val (custody, uri) = NativeCloudflare.beginPlain(base, name, registration, consent = true, slot = cloudflareSlots, http = cloudflareHttp, durability = durability)
            synchronized(begun) { begun += custody }
            val launch: () -> Unit = { try {
                activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(uri.toASCIIString())).addCategory(Intent.CATEGORY_BROWSABLE))
            } catch (_: Exception) { status.text = "No browser could open Cloudflare sign-in." } }
            launch
        }
    }

    private fun finishCloudflareAccountChoice() {
        val custody = pendingCloudflareAccountCustody ?: return
        val accountId = fields["accountId"]?.text?.toString()?.trim()
        run("Checking…") {
            NativeCloudflare.approvePlain(base, custody, true, requestedAccountId = accountId, slot = cloudflareSlots, http = cloudflareHttp, exchange = cloudflareExchange, durability = durability, deviceName = androidDeviceName())
            val done: () -> Unit = { pendingCloudflareAccountCustody = null; service = null; paintForm(); status.text = "Open Sync in Rapier and choose Cloudflare." }
            done
        }
    }

    private fun signInWorkspace() {
        val address = fields["endpoint"]?.text?.toString()?.trim().orEmpty()
        run("Opening your workspace…") {
            val access = NativeAccess(base, box, durability = durability)
            access.selectWorkspace(address)
            val uri = access.signIn()
            synchronized(begun) { begun += NativeAccess.PLACE }
            val launch: () -> Unit = { try {
                activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(uri.toASCIIString())).addCategory(Intent.CATEGORY_BROWSABLE))
            } catch (_: Exception) { status.text = "No browser could open your workspace sign-in." } }
            launch
        }
    }

    private fun signInGoogle(name: String) {
        if (!BuildConfig.DRIVE_ANDROID_AUTH_READY) { status.text = "Google Drive sign-in is not available in this version of Rapier Sync."; return }
        run("Opening Google Drive…") {
            val step = google.begin(name, consent = true)
            val launch: () -> Unit = {
                pendingDrive = step.custody
                if (step.resolution == null) finishGoogle(step.custody)
                else try { activity.startIntentSenderForResult(step.resolution.intentSender, DRIVE_AUTHORIZATION, null, 0, 0, 0) }
                catch (_: Exception) { status.text = "Google Drive sign-in could not open. Try again." }
            }
            launch
        }
    }
    fun googleResult(resultCode: Int, data: Intent?) {
        val id = pendingDrive ?: return
        pendingDrive = null
        if (resultCode != android.app.Activity.RESULT_OK || data == null) {
            run("Checking…", setup = false) { google.cancel(id); null }
        } else finishGoogle(id, data)
    }
    private fun finishGoogle(id: String, data: Intent? = null) {
        run("Checking…") {
            if (data != null) google.complete(id, data)
            val name = google.folder(id)
            val probe = PlainDestination("0".repeat(32), "drive", id, name)
            val store = PlainPlaces.open(probe, { null }, { google.bearer(id) }, SocketExchange(), google.folderId(id))
            try { PlainPlaces.approve(places, "drive", id, name, true, store) } finally { store.close() }
            google.approved(id)
            val done: () -> Unit = { pendingDrive = null; service = null; paintForm(); status.text = "Open Sync in Rapier and choose Google Drive." }
            done
        }
    }

    fun complete(id: String, callback: String) {
        if (closed) return
        pendingCallback = id to callback
        dispatchCallback()
    }
    private fun dispatchCallback(): Boolean {
        if (busy || closed) return false
        val (id, callback) = pendingCallback ?: return false
        pendingCallback = null
        run("Checking…") {
            if (id == "github") {
                val waiting = github.pending()?.custody
                try { return@run continueGitHub(github.complete(URI(callback))) }
                catch (error: Exception) {
                    if (waiting != null) synchronized(begun) { begun -= waiting }
                    throw error
                }
            }
            if (id == AccessProtocol.SERVICE) {
                val access = NativeAccess(base, box, durability = durability)
                access.finishSignIn(callback); access.approve(true)
                val done: () -> Unit = { service = null; paintForm(); status.text = "Open Sync in Rapier and choose ${PlainPlaces.label(AccessProtocol.SERVICE)}." }
                return@run done
            }
            if (id == NativeICloud.SERVICE) {
                val reg = NativeICloud.registration ?: throw Refusal("NOT_CONFIGURED", "iCloud sign-in is not available in this version of Rapier Sync.")
                val (custody, name) = NativeICloud.completePlain(base, URI(callback), reg, slot = plainSlots, exchange = plainExchange, durability = durability)
                synchronized(begun) { begun -= custody }
                val probe = PlainDestination("0".repeat(32), NativeICloud.SERVICE, custody, name)
                val store = NativeICloud.openPlain(base, probe, slot = plainSlots, exchange = plainExchange(), durability = durability)
                try { PlainPlaces.approve(places, NativeICloud.SERVICE, custody, name, true, store) } finally { store.close() }
                val done: () -> Unit = { service = null; paintForm(); status.text = "Open Sync in Rapier and choose iCloud." }
                return@run done
            }
            if (id == CloudflareSetup.SERVICE) {
                val waitingCustody = NativeCloudflare.routed(base, cloudflareSlots, durability)
                if (NativeCloudflare.routedPurpose(base, cloudflareSlots, durability) == "r2") {
                    val nextStorage = NativeCloudflare.completeR2(
                        base,
                        URI(callback),
                        slot = cloudflareSlots,
                        http = cloudflareHttp,
                        exchange = cloudflareExchange,
                        durability = durability,
                        deviceName = androidDeviceName(),
                    )
                    val done: () -> Unit = {
                        if (waitingCustody != null) cloudflareStorage = waitingCustody to nextStorage
                        r2StepOpen = false
                        r2StepDismissed = false
                        r2LimitConfirm = false
                        status.text = "R2 storage is on."
                    }
                    return@run done
                }
                try {
                    NativeCloudflare.completePlain(base, URI(callback), true, slot = cloudflareSlots, http = cloudflareHttp, exchange = cloudflareExchange, durability = durability, deviceName = androidDeviceName())
                } catch (error: Refusal) {
                    if (error.code == "ACCOUNT_CHOICE" && waitingCustody != null) {
                        val choose: () -> Unit = {
                            pendingCloudflareAccountCustody = waitingCustody
                            service = CloudflareSetup.SERVICE
                            paintForm()
                            status.text = error.message ?: "Enter the Cloudflare account ID to use."
                        }
                        return@run choose
                    }
                    throw error
                }
                val done: () -> Unit = { pendingCloudflareAccountCustody = null; service = null; paintForm(); status.text = "Open Sync in Rapier and choose Cloudflare." }
                return@run done
            }
            val signIn = plainSignIn(id, base, box::slot, durability)
            val custody = signIn.complete(URI(callback)) ?: throw Refusal("OAUTH_STATE", "Start the sign-in again.")
            val record = box.read("$id-plain-folder-$custody") ?: throw Refusal("OAUTH_STATE", "Start the sign-in again.")
            val name = try { String(record, Charsets.UTF_8) } finally { record.fill(0) }
            val probe = PlainDestination("0".repeat(32), id, custody, name)
            val store = PlainPlaces.open(probe, { null }, { signIn.bearer(custody) }, SocketExchange(), signIn.folderId(custody))
            try { PlainPlaces.approve(places, id, custody, name, true, store) } finally { store.close() }
            val done: () -> Unit = { service = null; paintForm(); status.text = "Open Sync in Rapier and choose ${PlainPlaces.label(id)}." }
            done
        }
        return true
    }

    fun refresh() {
        if (closed) return
        worker.execute {
            val allowed = proAllowed()
            val list = try { places.approved() } catch (_: Exception) { null }
            val unfinished = if (list == null) emptyList() else try {
                NativeCloudflare.unfinishedPlain(base, list.filter { it.service == CloudflareSetup.SERVICE }.map { it.account }, cloudflareSlots, durability) +
                    NativeICloud.unfinishedPlain(base, list.filter { it.service == NativeICloud.SERVICE }.map { it.account }, plainSlots, durability) +
                    listOf("dropbox", "onedrive").flatMap { id -> plainSignIn(id, base, box::slot, durability).unfinished(list.filter { it.service == id }.map { it.account }) } +
                    google.unfinished(list.filter { it.service == "drive" }.map { it.account }) +
                    (if (BuildConfig.OUTBOX_ENABLED) github.unfinished(list.filter { it.service == "github" }.map { it.account }) else emptyList()) +
                    if (BuildConfig.WORKSPACE_QUALIFIED) NativeAccess(base, box, durability = durability).unfinished() else emptyList()
            } catch (_: Exception) { emptyList() }
            val rows = PlainRecovery.rows(unfinished, synchronized(begun) { begun.toSet() } + listOfNotNull(pendingDrive, pendingCloudflareAccountCustody))
            val cfPlace = list?.firstOrNull { it.service == CloudflareSetup.SERVICE }
            val fetchedStorage = if (cfPlace != null) {
                try {
                    cfPlace.account to NativeCloudflare.storageStatus(base, cfPlace.account, cloudflareSlots, cloudflareExchange, durability)
                } catch (_: Exception) { null }
            } else null
            main.post {
                if (closed) return@post
                if (setupAllowed != allowed) {
                    setupAllowed = allowed
                    if (!allowed) { clearSecrets(); clearRestoredPrefill(); pendingCloudflareAccountCustody = null; replacingDestinationId = null; service = null }
                    paintForm()
                }
                cloudflareStorage = fetchedStorage
                if (cfPlace == null) {
                    r2StepOpen = false
                    r2StepDismissed = false
                    r2LimitConfirm = false
                }
                paintRecovery(rows)
                chosen.removeAllViews()
                if (list == null) { label("Sync settings could not be read. Nothing was removed.", into = chosen); activity.syncBackState(); return@post }
                for (place in list.filter { it.service != "github" || BuildConfig.OUTBOX_ENABLED }) {
                    choice("${PlainPlaces.label(place.service)} · ${place.folder}", chosen) { confirmForget(place) }
                    if (place.service == CloudflareSetup.SERVICE) {
                        paintCloudflareStorage(place)
                        choice("Cloudflare devices", chosen) { openCloudflareDevices(place) }
                        val shown = cloudflareDevices?.takeIf { it.first == place.account }?.second
                        if (shown != null) {
                            for (device in shown) {
                                val rowWords = if (device.current) "${device.name} · Current · Remove" else "${device.name} · Remove"
                                choice(rowWords, chosen) { confirmRemoveCloudflareDevice(place, device) }
                            }
                        }
                    }
                    if (place.service in setOf("webdav", "s3", "r2")) {
                        choice("Connect another device", chosen) { showJoinQr(place) }
                        choice("Replace storage settings", chosen) { beginReplaceKey(place) }
                    }
                }
                activity.syncBackState()
            }
        }
    }

    private fun paintCloudflareStorage(place: PlainDestination) {
        val st = cloudflareStorage?.takeIf { it.first == place.account }?.second
        if (st != null) {
            label("${storageWords(st.doUsedBytes)} of 5 GB free Cloudflare storage.", into = chosen)
            if (st.r2Enabled) label("${storageWords(st.r2UsedBytes)} of 10 GB free R2 storage.", into = chosen)
        }
        if (st?.r2Enabled == true) {
            if (st.r2GuardOn) {
                choice("R2 limit on", chosen) { r2LimitConfirm = true; refresh() }
                if (r2LimitConfirm) {
                    label("Without the limit R2 can pass its free tier and Cloudflare can charge your card.", into = chosen)
                    label(CloudflareSetup.R2_NOTICE, into = chosen)
                    choice("Turn limit off", chosen, inverted = true) { configureCloudflareStorage(place, false) }
                    choice("Keep limit on", chosen) { r2LimitConfirm = false; refresh() }
                }
            } else {
                choice("R2 limit off", chosen) { configureCloudflareStorage(place, true) }
            }
            return
        }
        val near = st != null && st.doLimitBytes > 0L && st.doUsedBytes * 5L >= st.doLimitBytes * 4L
        if (!(r2StepOpen || (near && !r2StepDismissed))) {
            choice("More storage with R2", chosen) { r2StepOpen = true; r2StepDismissed = false; refresh() }
            return
        }
        label(CloudflareSetup.R2_NOTICE, into = chosen)
        choice("Turn on R2", chosen, inverted = true) { startCloudflareR2(place) }
        choice("Not now", chosen) {
            r2StepOpen = false
            r2StepDismissed = true
            cancelCloudflareR2(place)
        }
    }

    private fun startCloudflareR2(place: PlainDestination) {
        val registration = cloudflareRegistration() ?: run { status.text = "Cloudflare sign-in is not available in this version of Rapier Sync."; return }
        run("Opening Cloudflare…") {
            val uri = NativeCloudflare.beginR2(base, place.account, registration, consent = true, slot = cloudflareSlots, http = cloudflareHttp, durability = durability)
            val launch: () -> Unit = { try {
                activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(uri.toASCIIString())).addCategory(Intent.CATEGORY_BROWSABLE))
            } catch (_: Exception) { status.text = "No browser could open Cloudflare sign-in." } }
            launch
        }
    }

    private fun cancelCloudflareR2(place: PlainDestination) {
        run("", setup = false) {
            NativeCloudflare.cancelR2(base, place.account, cloudflareSlots, cloudflareHttp, durability)
            null
        }
    }

    private fun configureCloudflareStorage(place: PlainDestination, guardOn: Boolean) {
        run(if (guardOn) "Turning limit on…" else "Turning limit off…", setup = false) {
            val next = NativeCloudflare.configureStorage(base, place.account, guardOn, cloudflareSlots, cloudflareExchange, durability)
            val done: () -> Unit = {
                cloudflareStorage = place.account to next
                r2LimitConfirm = false
                status.text = if (guardOn) "R2 limit is on." else "R2 limit is off."
            }
            done
        }
    }

    private fun openCloudflareDevices(place: PlainDestination) {
        run("Loading devices…", setup = false) {
            val rows = NativeCloudflare.listDevices(base, place.account, cloudflareSlots, cloudflareExchange, durability = durability)
            val done: () -> Unit = {
                cloudflareDevices = place.account to rows
                status.text = if (rows.isEmpty()) "No devices yet." else ""
            }
            done
        }
    }

    private fun confirmRemoveCloudflareDevice(place: PlainDestination, device: CloudflareSetup.DeviceRow) {
        presentDialog(
            AlertDialog.Builder(activity).setTitle("Remove ${device.name}?")
                .setMessage("Sync stops for ${device.name}. Notes and files stay.")
                .setNegativeButton("KEEP", null).setPositiveButton("REMOVE") { _, _ ->
                    run("Removing…", setup = false) {
                        NativeCloudflare.removeDevice(base, place.account, device.id, cloudflareSlots, cloudflareExchange, durability = durability)
                        val next = if (device.current) null else try {
                            place.account to NativeCloudflare.listDevices(base, place.account, cloudflareSlots, cloudflareExchange, durability = durability)
                        } catch (_: Exception) { null }
                        val done: () -> Unit = {
                            cloudflareDevices = next
                            status.text = if (device.current) "sign in again to keep syncing. your notes are safe here." else "Removed ${device.name}."
                        }
                        done
                    }
                },
        )
    }

    private fun confirmForget(place: PlainDestination) {
        presentDialog(
            AlertDialog.Builder(activity).setTitle("Forget ${place.folder} on ${PlainPlaces.label(place.service)}?")
                .setMessage("Rapier stops syncing these files. The files stay where they are.")
                .setNegativeButton("KEEP", null).setPositiveButton("FORGET") { _, _ ->
                    run("Forgetting…", setup = false) {
                        forgetPlace(place)
                        val after = afterForget(place.service)
                        val done: () -> Unit = {
                            if (replacingDestinationId == place.id) { clearRestoredPrefill(); replacingDestinationId = null; service = null; paintForm() }
                            after?.invoke()
                        }
                        done
                    }
                },
        )
    }

    private fun forgetPlace(place: PlainDestination) {
        val others = places.approved().filter { it.id != place.id && it.service == place.service }
        val last = others.none { it.account == place.account }
        if (place.service == AccessProtocol.SERVICE) check(NativeAccess(base, box, durability = durability).signOut().localRemoved)
        else if (place.service == "github" && last) check(github.forget(place.account).localRemoved)
        else if (place.service == CloudflareSetup.SERVICE && last) check(NativeCloudflare.forgetPlain(base, place.account, box::slot, durability = durability).localRemoved)
        else if (place.service == NativeICloud.SERVICE && last) check(NativeICloud.forgetPlain(base, place.account, box::slot, durability = durability).localRemoved)
        else if (OAuthServices.named(place.service) != null && last) {
            check((if (place.service == "drive") google.forget(place.account, others.map { it.account })
                else plainSignIn(place.service, base, box::slot, durability).forget(place.account)).localRemoved)
        }
        box.remove(PlainPlaces.secretName(place.id))
        if (place.service == "github") box.remove(NativeOAuthStorage.githubBindingName(place.id))
        SyncService.forgetPlain(place.id, places)
    }

    private fun forgetCustody(item: Unfinished) {
        val others = places.approved().filter { it.service == item.service && it.account != item.custody }.map { it.account }
        val removed = when (item.service) {
            AccessProtocol.SERVICE -> NativeAccess(base, box, durability = durability).signOut().localRemoved
            CloudflareSetup.SERVICE -> NativeCloudflare.forgetPlain(base, item.custody, box::slot, durability = durability).localRemoved
            NativeICloud.SERVICE -> NativeICloud.forgetPlain(base, item.custody, box::slot, durability = durability).localRemoved
            "drive" -> google.forget(item.custody, others).localRemoved
            "github" -> github.forget(item.custody).localRemoved
            else -> plainSignIn(item.service, base, box::slot, durability).forget(item.custody).localRemoved
        }
        check(removed)
        synchronized(begun) { begun -= item.custody }
    }

    private fun afterForget(id: String): (() -> Unit)? = if (id != "github") null else ({
        status.text = "GitHub sign-in was removed from this device. Your files were kept."
        presentDialog(
            AlertDialog.Builder(activity).setTitle("Remove GitHub access")
                .setMessage("Remove Rapier Sync in GitHub's authorized apps settings too.")
                .setNegativeButton("DONE", null).setPositiveButton("OPEN GITHUB") { _, _ ->
                    try { activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://github.com/settings/apps/authorizations")).addCategory(Intent.CATEGORY_BROWSABLE)) }
                    catch (_: Exception) { status.text = "Remove Rapier Sync in GitHub's authorized apps settings." }
                },
        )
    })

    private fun paintRecovery(rows: List<RecoveryRow>) {
        recovery.removeAllViews()
        rows.forEachIndexed { index, row ->
            label(row.words, into = recovery).apply { setPadding(0, look.dp(if (index > 0) 20 else 8), 0, look.dp(8)) }
            row.actions.forEachIndexed { at, (action, words) -> choice(words, recovery, inverted = at == 0) { recover(row.item, action) } }
        }
        recovery.setPadding(0, 0, 0, if (rows.isEmpty()) 0 else look.dp(18))
    }

    private fun recover(item: Unfinished, action: RecoveryAction) = when (action) {
        RecoveryAction.CANCEL_SIGN_IN -> run("Canceling…", setup = false) { forgetCustody(item); afterForget(item.service) }
        RecoveryAction.FORGET_AGAIN -> run("Forgetting…", setup = false) {
            val place = places.approved().firstOrNull { it.service == item.service && it.account == item.custody }
            if (place != null) forgetPlace(place) else forgetCustody(item); afterForget(item.service)
        }
        RecoveryAction.FINISH_SIGN_IN -> run("Opening…") {
            if (item.service == "github") return@run continueGitHub(github.resume(item.custody))
            val workspaceAddress = if (item.service == AccessProtocol.SERVICE) NativeAccess(base, box, durability = durability).selectedAddressOrNull() else null
            val folderName = item.folder ?: when (item.service) {
                AccessProtocol.SERVICE, "drive" -> null
                CloudflareSetup.SERVICE -> NativeCloudflare.sealedFolder(base, item.custody, box::slot, durability)
                NativeICloud.SERVICE -> NativeICloud.sealedFolder(base, item.custody, box::slot, durability)
                else -> plainSignIn(item.service, base, box::slot, durability).sealedFolder(item.custody)
            }
            forgetCustody(item)
            val again: () -> Unit = {
                replacingDestinationId = null
                prefill = folderName
                prefillEndpoint = workspaceAddress
                service = item.service
                paintForm()
                status.text = "Sign in again to finish."
            }
            again
        }
    }

    fun save(out: Bundle) {
        service?.let { out.putString("plainService", it) }
        pendingDrive?.let { out.putString("driveCustody", it) }
        pendingCloudflareAccountCustody?.let { out.putString("cloudflareAccountCustody", it) }
        replacingDestinationId?.let { out.putString("replacingDestinationId", it) }
        if (service != null) {
            val savedFolder = folder?.text?.toString() ?: prefill
            if (!savedFolder.isNullOrEmpty()) out.putString("folderValue", savedFolder)
            for (key in NON_SECRET_FIELDS) {
                val value = fields[key]?.text?.toString()
                    ?: if (key == "endpoint" && prefillEndpoint != null) prefillEndpoint else prefillMap[key]
                if (!value.isNullOrEmpty()) out.putString("coord_$key", value)
            }
        }
    }

    fun close() {
        closed = true
        activeDialog?.dismiss()
        activeDialog = null
        pendingCallback = null
        clearSecrets()
        main.removeCallbacksAndMessages(null)
        worker.shutdown()
    }
}

