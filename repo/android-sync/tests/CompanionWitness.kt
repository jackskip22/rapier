package app.rapier.sync

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.Signature
import android.os.Binder
import android.os.Bundle
import android.os.ParcelFileDescriptor
import app.rapier.RapierSyncCourier
import app.rapier.RapierSyncLink
import app.rapier.RapierSyncSession
import app.rapier.RapierSyncEntitlement
import app.rapier.openNativeFrame
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.File
import java.io.OutputStream
import java.io.PrintStream
import java.net.URI
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger


private val OURS = Signature("fixture signing certificate A".toByteArray())
private val THEIRS = Signature("fixture signing certificate B".toByteArray())
private fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }

private fun trustedService(noBackup: File): SyncService {
    BuildConfig.APPLICATION_ID = SyncPolicy.COMPANION_PACKAGE; Binder.uid = 12001
    return SyncService().apply {
        noBackupFilesDir = noBackup
        packageManager.uidPackages = arrayOf(SyncPolicy.MAIN_PACKAGE)
        packageManager.installed[SyncPolicy.MAIN_PACKAGE] = PackageInfo(arrayOf(OURS))
        packageManager.installed[SyncPolicy.COMPANION_PACKAGE] = PackageInfo(arrayOf(OURS))
    }
}

private fun installedPair() = Context().apply {
    packageName = SyncPolicy.MAIN_PACKAGE
    packageManager.installed[SyncPolicy.MAIN_PACKAGE] = PackageInfo(arrayOf(OURS))
    packageManager.installed[SyncPolicy.COMPANION_PACKAGE] = PackageInfo(arrayOf(OURS))
}

private class EntitlementPeer(private val answer: (Int) -> Bundle) : IRapierPro.Stub() {
    var live = true
    var descriptor = SyncProtocol.ENTITLEMENT_DESCRIPTOR
    override val isBinderAlive: Boolean get() = live
    override val interfaceDescriptor: String get() = descriptor
    override fun hasProEntitlement(major: Int): Bundle {
        check(live) { "dead Binder" }
        val previous = Binder.uid
        Binder.uid = 12002
        return try { answer(major) } finally { Binder.uid = previous }
    }
}
private fun entitledPeer(entitled: () -> Boolean = { true }): IRapierPro {
    val context = installedPair().apply { packageManager.uidPackages = arrayOf(SyncPolicy.COMPANION_PACKAGE) }
    return EntitlementPeer(RapierSyncEntitlement(context, entitled)::hasProEntitlement)
}

private class FileSlot(private val file: File) : PkceCustody.Slot, CredentialSlot {
    companion object { private val lock = Any() }
    override val monitor: Any get() = lock
    override fun read(): ByteArray? = if (file.isFile) file.readBytes() else null
    override fun write(bytes: ByteArray) = Durable.JVM.write(file, bytes)
    override fun remove() { file.delete() }
}

private fun cases(work: File): JSONObject {
    var checks = 0
    fun yes(value: Boolean, label: String) { check(value) { label }; checks++ }
    fun refuses(code: String, label: String, block: () -> Unit) {
        val got = try { block(); null } catch (e: Refusal) { e.code } catch (e: ProtocolRefusal) { e.code }
        yes(got == code, "$label: expected $code, received $got")
    }
    val plain = plainFilesCases(File(work, "plain"))
    val queue = plainSpoolCases(File(work, "queue"))
    val stores = plainStoreSafetyCases(File(work, "stores"))
    val concurrent = concurrentServiceCases(File(work, "concurrent"))
    val service = trustedService(File(work, "service").apply { mkdirs() })
    val destinations = PlainDestinations(File(service.noBackupFilesDir, "plain"))
    val id = destinations.approve("webdav", "https://fixture.invalid/", "Notes", true, true, "a".repeat(32))
    var opened = 0
    val memory = PlainMemoryStore()
    val verbs = PlainVerbs(destinations) { opened++; memory }
    SyncService.installApproved(SyncService.Runtime(verbs, PlainSpool(File(service.noBackupFilesDir, "spool"))))
    val ipc = service.onBind(null) as IRapierSync
    val beforeNegotiation = TestEffects.privileged
    yes(ipc.negotiate(1, 2, SyncProtocol.TRANSFER.toTypedArray()).get("code") == "PROTOCOL",
        "the legacy main app is refused before operational calls")
    yes(ipc.plainStatus(1).get("code") == "PROTOCOL" && TestEffects.privileged == beforeNegotiation,
        "an old-major direct call reads no destination or descriptor")
    yes(ipc.negotiate(SyncProtocol.MAJOR, SyncProtocol.MINOR, SyncProtocol.TRANSFER.toTypedArray()).get("ok") == true,
        "the current main app negotiates the plain-only contract")
    val staleEntitlement = entitledPeer().hasProEntitlement(1)
    yes(staleEntitlement.get("protocolMajor") == SyncProtocol.MAJOR && staleEntitlement.get("entitled") == false,
        "the Pro callback refuses an old-major entitlement query")
    val oldCallback = EntitlementPeer { Bundle().apply { putInt("protocolMajor", 1); putBoolean("entitled", true) } }
    yes(ipc.authorize(SyncProtocol.MAJOR, oldCallback).get("code") == "PRO_REQUIRED",
        "the companion refuses an old-major entitlement answer")
    val data = "# Plain note\n".toByteArray(); val hash = sha(data)
    val file = File(work, "upload").apply { writeBytes(data) }
    fun upload(mode: Int = ParcelFileDescriptor.MODE_READ_ONLY): Bundle {
        val fd = ParcelFileDescriptor.open(file, mode)
        return ipc.plainPut(SyncProtocol.MAJOR, id, "notes", "Note.md", fd, data.size.toLong(), hash, true, null).also { yes(fd.closes > 0, "incoming descriptor closes on every outcome") }
    }
    yes(ipc.plainStatus(SyncProtocol.MAJOR).get("code") == "PRO_REQUIRED", "plain status needs current entitlement")
    val before = TestEffects.privileged
    yes(upload().get("code") == "PRO_REQUIRED" && opened == 0 && TestEffects.privileged == before + 1, "refusal precedes descriptor read or store open")
    var proUnlocked = false
    val gatedPeer = entitledPeer { proUnlocked }
    val lockedAnswer = gatedPeer.hasProEntitlement(SyncProtocol.MAJOR)
    yes(lockedAnswer.get("protocolMajor") == SyncProtocol.MAJOR && lockedAnswer.get("entitled") == false,
        "Rapier Sync reports not entitled until Pro is unlocked")
    yes(ipc.authorize(SyncProtocol.MAJOR, gatedPeer).get("code") == "PRO_REQUIRED",
        "the companion refuses authorization while Pro is locked")
    yes(ipc.plainStatus(SyncProtocol.MAJOR).get("code") == "PRO_REQUIRED",
        "plain status stays refused while Pro is locked")
    proUnlocked = true
    val unlockedAnswer = gatedPeer.hasProEntitlement(SyncProtocol.MAJOR)
    yes(unlockedAnswer.get("protocolMajor") == SyncProtocol.MAJOR && unlockedAnswer.get("entitled") == true,
        "Rapier Sync reports entitled once Pro is unlocked")
    yes(ipc.authorize(SyncProtocol.MAJOR, gatedPeer).get("ok") == true, "entitlement admitted")
    for (sdk in listOf(26, 29, 30)) {
        android.os.Build.VERSION.SDK_INT = sdk
        yes(upload(ParcelFileDescriptor.MODE_READ_WRITE).get("code") == "DESCRIPTOR", "writable descriptor refused on API $sdk")
        yes(upload().get("ok") == true, "complete read-only bytes admitted on API $sdk")
    }
    yes(memory.files.getValue("notes/Note.md").first.contentEquals(data), "plain IPC preserves exact bytes")
    val read = ipc.plainGet(SyncProtocol.MAJOR, id, "notes", "Note.md")
    val descriptor = read.getParcelable<ParcelFileDescriptor>("file")!!
    yes(ParcelFileDescriptor.AutoCloseInputStream(descriptor).use { it.readBytes() }.contentEquals(data), "plain download preserves complete bytes")
    val otherId = destinations.approve("webdav", "https://fixture.invalid/", "Other", true, true, "a".repeat(32))
    val spool = checkNotNull(SyncService.runtime).spool
    val selected = spool.stage(id, "notes", "Selected.md", data.size.toLong(), hash, true, null, data.inputStream())
    val other = spool.stage(otherId, "notes", "Other.md", data.size.toLong(), hash, true, null, data.inputStream())
    yes(ipc.resume(SyncProtocol.MAJOR, id, "a".repeat(32), 1).get("verifiedObjects") == 1, "explicit resume verifies the selected destination's job")
    yes(!spool.jobs().contains(selected) && spool.jobs().contains(other) && !memory.files.containsKey("notes/Other.md"),
        "resume leaves another approved destination's retained original untouched")
    val old = verbs.admission()
    yes(ipc.pause(SyncProtocol.MAJOR, "a".repeat(32), 1).get("ok") == true, "pause is admitted")
    yes(upload().get("code") == "PAUSED", "paused work reaches no descriptor or network")
    val untouched = spool.jobs()
    yes(ipc.resume(SyncProtocol.MAJOR, id, "a".repeat(32), 0).get("code") == "PAUSED" && spool.jobs() == untouched,
        "a resume delayed until after confirmed pause cannot reopen or replay the old generation")
    yes(ipc.resume(SyncProtocol.MAJOR, id, "a".repeat(32), 1).get("ok") == true, "resume reopens plain stores")
    refuses("PAUSED", "resume never revives an older operation") { old() }
    service.packageManager.uidPackages = arrayOf("third.party")
    yes(runCatching { ipc.plainStatus(SyncProtocol.MAJOR) }.exceptionOrNull() is SecurityException, "same process cannot claim another caller")
    service.packageManager.uidPackages = arrayOf(SyncPolicy.MAIN_PACKAGE, "third.party")
    yes(runCatching { ipc.plainStatus(SyncProtocol.MAJOR) }.exceptionOrNull() is SecurityException, "shared UID refused")
    service.packageManager.uidPackages = arrayOf(SyncPolicy.MAIN_PACKAGE)
    service.packageManager.installed[SyncPolicy.MAIN_PACKAGE] = PackageInfo(arrayOf(THEIRS))
    yes(runCatching { ipc.plainStatus(SyncProtocol.MAJOR) }.exceptionOrNull() is SecurityException, "wrong certificate refused")
    SyncService.disconnect()
    val slot = FileSlot(File(work, "oauth-pending"))
    val redirect = URI("https://rapier.website/sync/oauth")
    fun query(uri: URI) = uri.rawQuery.split('&').associate { it.substringBefore('=') to URLDecoder.decode(it.substringAfter('='), "UTF-8") }
    val authorize = PkceCustody(slot).begin("fixture-public-client", redirect, listOf("fixture.scope"), 1_000)
    val state = query(authorize)["state"]!!
    yes(slot.read() != null, "the transaction is kept before the authorize address is handed out")
    refuses("OAUTH_STATE", "a callback for another sign-in") { PkceCustody(slot).accept(URI("$redirect?state=${"x".repeat(43)}&code=abc"), 2_000) }
    val form = PkceCustody(slot).accept(URI("$redirect?state=$state&code=abc"), 2_000)
    val verifier = form.split('&').first { it.startsWith("code_verifier=") }.substringAfter('=')
    val challenge = Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()))
    yes(challenge == query(authorize)["code_challenge"] && query(authorize)["code_challenge_method"] == "S256" && !authorize.toString().contains(verifier),
        "the verifier kept across the restart is the one the S256 challenge was made from, and never left in the address")
    yes(!form.contains("client_secret") && form.contains("code=abc"), "the token form carries the code and the verifier, and no client secret")
    refuses("OAUTH_STATE", "the same callback after another restart") { PkceCustody(slot).accept(URI("$redirect?state=$state&code=abc"), 3_000) }
    val late = query(PkceCustody(slot).begin("fixture-public-client", redirect, listOf("fixture.scope"), 10_000))["state"]!!
    refuses("OAUTH_STATE", "a callback after the ten minutes") { PkceCustody(slot).accept(URI("$redirect?state=$late&code=abc"), 10_000 + 600_001) }
    yes(slot.read() == null, "an expired transaction is removed")
    val denied = query(PkceCustody(slot).begin("fixture-public-client", redirect, listOf("fixture.scope"), 20_000))["state"]!!
    refuses("OAUTH_DENIED", "a refused sign-in") { PkceCustody(slot).accept(URI("$redirect?state=$denied&error=access_denied"), 21_000) }
    yes(slot.read() == null, "a refused sign-in spends its transaction")

    yes(RapierSyncLink.action("ready", SyncPolicy.COMPANION_PACKAGE, true, true) == RapierSyncLink.Action(SyncPolicy.COMPANION_PACKAGE, null), "the checked companion opens")
    for (verdict in listOf("absent", "impostor", "unsigned")) {
        yes(RapierSyncLink.action(verdict, SyncPolicy.COMPANION_PACKAGE, false, true) == RapierSyncLink.Action(null, null), "$verdict: nothing opens until the listing is live")
        yes(RapierSyncLink.action(verdict, SyncPolicy.COMPANION_PACKAGE, true, true) == RapierSyncLink.Action(null, "market://details?id=app.rapier.sync"), "$verdict: the listing, in Google Play")
        yes(RapierSyncLink.action(verdict, SyncPolicy.COMPANION_PACKAGE, true, false) == RapierSyncLink.Action(null, "https://play.google.com/store/apps/details?id=app.rapier.sync"), "$verdict: the listing's web page without Google Play")
        yes(RapierSyncLink.action(verdict, "${SyncPolicy.COMPANION_PACKAGE}.debug", true, true) == RapierSyncLink.Action(null, null), "$verdict: a debug companion has no listing")
    }
    for (live in listOf(false, true)) {
        val context = Context().apply { packageName = SyncPolicy.MAIN_PACKAGE }
        context.packageManager.installed[SyncPolicy.MAIN_PACKAGE] = PackageInfo(arrayOf(OURS))
        context.packageManager.installed[SyncPolicy.COMPANION_PACKAGE] = PackageInfo(arrayOf(THEIRS))
        context.packageManager.installed[RapierSyncLink.PLAY_PACKAGE] = PackageInfo(arrayOf(THEIRS))
        val opened = RapierSyncLink.open(context, live)
        yes(opened == RapierSyncLink.Opened("impostor", false, live) && context.launches.none { it.target == SyncPolicy.COMPANION_PACKAGE },
            "an app holding the companion's name with another certificate is never opened (listing live: $live)")
        yes(context.launches.size == (if (live) 1 else 0) && context.launches.all { it.action == Intent.ACTION_VIEW && it.target == RapierSyncLink.PLAY_PACKAGE &&
            it.data.toString() == "market://details?id=app.rapier.sync" && it.extras.isEmpty() }, "only the store's page opens, and nothing crosses with it")
    }
    return JSONObject().put("checks", checks).put("plain", plain).put("spool", queue).put("stores", stores).put("concurrent", concurrent).put("androidExecuted", false)
}

private fun concurrentServiceCases(work: File): JSONObject {
    for (revoke in listOf(false, true)) {
        val service = trustedService(File(work, revoke.toString()).apply { mkdirs() })
        val destinations = PlainDestinations(File(service.noBackupFilesDir, "plain"))
        val id = destinations.approve("webdav", "https://fixture.invalid/", "Notes", true, true, "a".repeat(32))
        val entered = java.util.concurrent.CountDownLatch(1); val release = java.util.concurrent.CountDownLatch(1)
        val queued = java.util.concurrent.CountDownLatch(1); val calls = AtomicInteger()
        val pro = java.util.concurrent.atomic.AtomicBoolean(true)
        val memory = PlainMemoryStore()
        val store = object : PlainStore by memory {
            override fun list(area: String): List<PlainFile> {
                if (calls.incrementAndGet() == 1) { entered.countDown(); check(release.await(5, TimeUnit.SECONDS)) }
                return emptyList()
            }
        }
        SyncService.installApproved(SyncService.Runtime(PlainVerbs(destinations) { store }, PlainSpool(File(service.noBackupFilesDir, "spool"))))
        val ipc = service.onBind(null) as IRapierSync
        val callback = object : IRapierPro.Stub() {
            override fun hasProEntitlement(major: Int): Bundle {
                if (Thread.currentThread().name == "queued-sync") queued.countDown()
                return Bundle().apply { putInt("protocolMajor", SyncProtocol.MAJOR); putBoolean("entitled", pro.get()) }
            }
        }
        check(ipc.authorize(SyncProtocol.MAJOR, callback).get("ok") == true)
        fun call(name: String): CompletableFuture<Bundle> {
            val result = CompletableFuture<Bundle>()
            Thread({ try { result.complete(ipc.plainList(SyncProtocol.MAJOR, id, "notes")) } catch (e: Throwable) { result.completeExceptionally(e) } }, name).start()
            return result
        }
        val first = call("first-sync"); check(entered.await(5, TimeUnit.SECONDS)); val second = call("queued-sync")
        try {
            check(queued.await(5, TimeUnit.SECONDS))
            val early = try { second.get(100, TimeUnit.MILLISECONDS) } catch (_: java.util.concurrent.TimeoutException) { null }
            check(early == null) { "Concurrent Binder work must wait, not return ${early?.get("code")}" }
            if (revoke) pro.set(false)
        } finally { release.countDown() }
        val one = first.get(5, TimeUnit.SECONDS); one.getParcelable<ParcelFileDescriptor>("file")?.close()
        val two = second.get(5, TimeUnit.SECONDS); two.getParcelable<ParcelFileDescriptor>("file")?.close()
        check(if (revoke) two.get("code") == "PRO_REQUIRED" && calls.get() == 1 else two.get("ok") == true && calls.get() == 2)
        SyncService.disconnect()
    }
    return JSONObject().put("serialized", true).put("recheckedEntitlement", true).put("androidExecuted", false)
}

private class Wire(private val output: OutputStream) {
    @Synchronized fun send(header: JSONObject, body: ByteArray = ByteArray(0)) {
        val head = header.toString().toByteArray()
        val prefix = java.nio.ByteBuffer.allocate(8).order(java.nio.ByteOrder.LITTLE_ENDIAN).putInt(4 + head.size + body.size).putInt(head.size).array()
        output.write(prefix); output.write(head); output.write(body); output.flush()
    }
}

private fun phone(work: File, wire: Wire, input: DataInputStream) {
    val pending = ConcurrentHashMap<Int, CompletableFuture<Pair<JSONObject, ByteArray>>>()
    val work0 = LinkedBlockingQueue<Pair<JSONObject, ByteArray>>()
    val ids = AtomicInteger()
    val tally = JSONObject().put("host", 0).put("frames", 0).put("http", JSONObject())
    var liveHttps = false
    val https = UrlExchange()
    fun count(name: String) = tally.put(name, tally.getInt(name) + 1)
    fun readMessage(): Pair<JSONObject, ByteArray>? {
        val prefix = ByteArray(8)
        try { input.readFully(prefix) } catch (_: java.io.EOFException) { return null }
        val buffer = java.nio.ByteBuffer.wrap(prefix).order(java.nio.ByteOrder.LITTLE_ENDIAN)
        val total = buffer.int; val headLength = buffer.int
        val all = ByteArray(total - 4); input.readFully(all)
        return JSONObject(String(all, 0, headLength)) to all.copyOfRange(headLength, all.size)
    }
    val exchange = object : Exchange {
        override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
            request.admission?.invoke()
            val http = tally.getJSONObject("http"); http.put(request.method, http.optInt(request.method) + 1)
            if (liveHttps) return https.send(request, sink, maxBytes)
            val id = ids.incrementAndGet(); val future = CompletableFuture<Pair<JSONObject, ByteArray>>()
            pending[id] = future
            wire.send(JSONObject().put("t", "http").put("id", id).put("method", request.method).put("url", request.url)
                .put("headers", JSONArray(request.headers.map { JSONArray().put(it.first).put(it.second) })), request.body?.readBytes() ?: request.bodyBytes ?: ByteArray(0))
            val (head, body) = future.get(120, TimeUnit.SECONDS)
            if (body.size > maxBytes) throw Refusal("TOO_LARGE", "The complete response exceeds its admitted budget.")
            sink.write(body)
            val headers = head.getJSONObject("headers").let { h -> h.keys().asSequence().associateWith { h.getString(it) } }
            return Exchange.Response(head.getInt("status"), headers, body.size.toLong())
        }
        override fun abort() {
            if (liveHttps) https.abort()
            for (future in pending.values) future.completeExceptionally(Refusal("PAUSED", "Sync is paused."))
            pending.clear()
        }
    }
    val courier = java.util.concurrent.atomic.AtomicReference<RapierSyncCourier?>(null)
    var recovered = JSONObject()
    var bearer = ""
    var outboxEnabled = false
    var cloudflareEndpoint = ""
    var cloudflareWorkspace = ""
    fun fixtureStore(place: PlainDestination, secret: (String) -> ByteArray?): PlainStore =
        if (place.service == CloudflareSetup.SERVICE) CloudflarePlainStore(cloudflareEndpoint, place.folder, cloudflareWorkspace, { bearer }, exchange)
        else PlainPlaces.open(place, secret, { bearer }, exchange)
    fun configureBuild() {
        BuildConfig.OUTBOX_ENABLED = outboxEnabled
        BuildConfig.GITHUB_CLIENT_ID = "Iv1.fixturepublicclient"
        BuildConfig.GITHUB_APP_SLUG = "rapier-fixture"
        BuildConfig.GITHUB_APP_ID = 73L
    }
    fun slots(dir: File): (String) -> CredentialSlot {
        val secrets = File(dir, "plain-secrets").apply { mkdirs() }
        return { name -> FileSlot(File(secrets, name)) }
    }
    fun approveGitHub(dir: File, account: String, folder: String, consent: Boolean): String {
        val slot = slots(dir)
        val github = GitHubSignIn(slot, exchange)
        val registration = NativeOAuthStorage.githubRegistration ?: throw Refusal("NOT_CONFIGURED", "GitHub is unavailable.")
        fun state(step: GitHubSignIn.Step) = requireNotNull(step.uri).rawQuery.split('&').single { it.startsWith("state=") }.substringAfter('=')
        val install = github.begin(folder, registration, consent)
        val authorize = github.complete(URI("${GitHubRegistration.REDIRECT}?installation_id=45&setup_action=install&state=${state(install)}"))
        val signedIn = github.complete(URI("${GitHubRegistration.REDIRECT}?code=fixture-code&state=${state(authorize)}"))
        github.select(signedIn.custody, account.toLong())
        return NativeOAuthStorage.approveGitHub(PlainDestinations(File(dir, "plain")), github, signedIn.custody, slot, exchange)
    }
    fun start(companionDir: File, appDir: File, page: Boolean = true) {
        configureBuild()
        TestAssembly.assemble = { service ->
            SyncService.Runtime(PlainVerbs(PlainDestinations(File(service.noBackupFilesDir, "plain"))) { place ->
                val slot = slots(service.noBackupFilesDir)
                if (place.service == "github") NativeOAuthStorage.openGitHub(place, slot, exchange)
                else fixtureStore(place) { name -> slot(name).read() }
            }, PlainSpool(File(service.noBackupFilesDir, "plain-spool")).also { recovered.put("spool", it.recovered) },
                if (outboxEnabled) PlainOutbox(File(service.noBackupFilesDir, "plain-outbox")) else null)
        }
        val service = trustedService(companionDir).also { it.onCreate() }
        if (!page) { courier.set(null); return }
        val session = RapierSyncSession.negotiate(service.onBind(null) as IRapierSync, entitledPeer())
        courier.set(RapierSyncCourier(appDir, { RapierSyncLink.offer(installedPair()) }) { session }.also { recovered.put("staging", it.recovered) })
    }
    val companionDir = File(work, "companion"); val appDir = File(work, "app")
    Thread { while (true) { val message = readMessage() ?: break
        if (message.first.getString("t") == "http") pending.remove(message.first.getInt("id"))?.complete(message)
        else {
            val request = if (message.first.getString("t") == "host") JSONObject(String(message.second)) else null
            if (request?.optString("operation") == "sync.pause") {
                val answer = try { JSONObject().put("id", request.getString("id")).put("ok", true)
                    .put("result", courier.get()!!.request("pause", request.getJSONObject("arguments"))) }
                    catch (error: Exception) { JSONObject().put("id", request.getString("id")).put("ok", false).put("error", error.message) }
                wire.send(JSONObject().put("t", "host"), answer.toString().toByteArray())
            } else work0.put(message)
        } }
        work0.put(JSONObject().put("t", "end") to ByteArray(0))
    }.apply { isDaemon = true }.start()
    while (true) {
        val (head, body) = work0.take()
        if (head.getString("t") == "end") { wire.send(JSONObject().put("t", "done").put("tally", tally)); return }
        try { when (head.getString("t")) {
            "setup-plain" -> {
                val service = head.getString("service"); val account = head.getString("account"); val folder = head.getString("folder")
                outboxEnabled = head.optBoolean("outbox", false)
                configureBuild()
                if (head.has("token")) bearer = head.getString("token")
                cloudflareEndpoint = head.optString("endpoint"); cloudflareWorkspace = head.optString("workspaceId")
                val consent = head.optBoolean("acknowledged", true)
                val id = if (service == "github") approveGitHub(companionDir, account, folder, consent) else {
                    val key = head.optJSONObject("key")?.let { k -> k.keys().asSequence().associateWith { k.getString(it) } } ?: emptyMap()
                    val probe = PlainDestination("0".repeat(32), service, account, folder)
                    val store = fixtureStore(probe) { PlainPlaces.keyRecord(probe, key) }
                    val slot = slots(companionDir)
                    PlainPlaces.approve(PlainDestinations(File(companionDir, "plain")), service, account, folder, consent, store) { approved, alreadyApproved ->
                        if (key.isNotEmpty()) PlainPlaces.sealKey(PlainDestination(approved, service, account, folder), key,
                            slot(PlainPlaces.secretName(approved)), alreadyApproved)
                    }
                }
                if (courier.get() == null) start(companionDir, appDir)
                wire.send(JSONObject().put("t", "ready").put("destination", id).put("marker", PlainDestinations(File(companionDir, "plain")).resolve(id).marker))
            }
            "native-open", "page-open" -> {
                check(courier.get() == null)
                outboxEnabled = head.optBoolean("outbox", false)
                if (head.has("token")) bearer = head.getString("token")
                cloudflareEndpoint = head.optString("endpoint"); cloudflareWorkspace = head.optString("workspaceId")
                start(companionDir, appDir, head.getString("t") == "page-open")
                val place = PlainDestinations(File(companionDir, "plain")).approved().single()
                wire.send(JSONObject().put("t", "opened").put("page", courier.get() != null)
                    .put("destination", place.id).put("marker", place.marker))
            }
            "native-drain" -> {
                check(courier.get() == null) { "closed-page drain must have no main-app courier" }
                val runtime = SyncService.runtime ?: error("native runtime is unavailable")
                val queue = runtime.outbox ?: error("native outbox is not enabled")
                val outcome = queue.drain(runtime.plain, { head.optBoolean("entitled", true) }, head.optInt("maxFiles", Int.MAX_VALUE))
                val rows = queue.destination()?.let { queue.rows(it) }.orEmpty()
                wire.send(JSONObject().put("t", "drained").put("verified", outcome.verified).put("held", outcome.held).put("retry", outcome.retry)
                    .put("rows", JSONArray(rows.map { row -> JSONObject().put("id", row.operationId).put("state", row.state)
                        .put("area", row.area).put("name", row.name).put("code", row.code ?: JSONObject.NULL) })))
            }
            "host", "frame" -> {
                val text = if (head.getString("t") == "host") String(body) else null
                val request = text?.let { JSONObject(it) }
                if (request == null || request.optInt("v") == 1 && request.has("op")) {
                    count("frames")
                    val frame = openNativeFrame(if (text == null) body else null, text, RapierSyncCourier.CHUNK) ?: throw AssertionError("a page frame did not open")
                    courier.get()!!.answer(frame, true) { answer ->
                        wire.send(JSONObject().put("t", "frame").put("text", answer is String), if (answer is String) answer.toByteArray() else answer as ByteArray)
                    }
                } else {
                    count("host")
                    val id = request.getString("id")
                    val answer = try {
                        JSONObject().put("type", "response").put("id", id).put("ok", true).put("result", courier.get()!!.request(request.getString("operation").removePrefix("sync."), request.getJSONObject("arguments")))
                    } catch (error: Exception) {
                        JSONObject().put("type", "response").put("id", id).put("ok", false).put("error", (error.message ?: "native operation failed").take(240))
                    }
                    wire.send(JSONObject().put("t", "host"), answer.toString().toByteArray())
                }
            }
            "crash" -> {
                SyncService.disconnect(); courier.set(null)
                File(companionDir, "plain-spool/.${"9".repeat(32)}.pending").apply { mkdirs(); File(this, "body").writeBytes(ByteArray(4096)) }
                File(appDir, "sync-staging/${"8".repeat(32)}.out").writeBytes(ByteArray(4096))
                recovered = JSONObject(); start(companionDir, appDir)
                wire.send(JSONObject().put("t", "restarted").put("recovered", recovered))
            }
        } } catch (error: Throwable) {
            wire.send(JSONObject().put("t", "error").put("message", (error.toString() + " " + error.stackTrace.take(4).joinToString(" ")).take(2000)))
        }
    }
}

fun main(args: Array<String>) {
    val protocol = PrintStream(java.io.FileOutputStream(java.io.FileDescriptor.out), true)
    System.setOut(System.err)
    val work = File(args[1]).apply { mkdirs() }
    when (args[0]) {
        "cases" -> protocol.println(cases(work).toString())
        "phone" -> phone(work, Wire(BufferedOutputStream(protocol)), DataInputStream(BufferedInputStream(System.`in`)))
        else -> error("cases or phone")
    }
}
