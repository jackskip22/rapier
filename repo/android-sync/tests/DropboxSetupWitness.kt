package app.rapier.sync

import java.io.File
import java.net.URI
import java.net.URLDecoder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONObject

private class SetupFixture(val root: File, val monitor: Any = Any()) {
    init { root.mkdirs() }
    val custody = "a".repeat(32)
    val other = "b".repeat(32)
    var now = 1000L
    val redirect = URI("https://fixture.invalid/dropbox/callback")
    val registration = DropboxRegistration("fixture-public-client", redirect, true)
    class Slot(val file: File, override val monitor: Any) : CredentialSlot {
        var beforeWrite: ((JSONObject) -> Unit)? = null
        var afterWrite: ((JSONObject) -> Unit)? = null
        var keepRemoval = false
        var removals = 0
        var beforeRemove: (() -> Unit)? = null
        var afterRemove: (() -> Unit)? = null
        override fun read() = file.takeIf { it.isFile }?.readBytes()
        override fun write(bytes: ByteArray) { beforeWrite?.invoke(JSONObject(String(bytes))); Durable.JVM.write(file, bytes); afterWrite?.invoke(JSONObject(String(bytes))) }
        override fun remove() { beforeRemove?.invoke(); removals++; if (!keepRemoval) { file.delete(); Durable.JVM.syncDirectory(file.parentFile); afterRemove?.invoke() } }
        fun row() = JSONObject(String(read()!!))
    }
    val route = Slot(File(root, "route"), monitor)
    private val slots = mutableMapOf<String, Slot>()
    fun slot(custody: String = this.custody) = slots.getOrPut(custody) { Slot(File(root, "account-$custody"), monitor) }
    val forms = mutableListOf<String>()
    val revocations = mutableListOf<String>()
    var tokenReply: () -> ByteArray = { JSONObject().put("access_token", "fixture-access-secret").put("refresh_token", "fixture-refresh-secret")
        .put("expires_in", 3600).put("token_type", "bearer").put("account_id", "dbid:fixture")
        .put("scope", DropboxRegistration.SCOPES.joinToString(" ")).toString().toByteArray() }
    var revokeReply: () -> Unit = {}
    val provider = object : DropboxOAuth {
        override fun token(form: String): ByteArray { forms.add(form); File(root, "token-count").appendText("1\n"); return tokenReply() }
        override fun revoke(access: String) { revocations.add(access); revokeReply() }
    }
    var folderCalls = 0
    var folder: (String, () -> String) -> String = { _, bearer -> check(bearer() == "fixture-access-secret"); folderCalls++; "id:fixture" }
    val destinations = DestinationStore(File(root, "destinations"))
    fun account(custody: String = this.custody) = DropboxAccount(custody, slot(custody), provider) { now }
    fun owner(destinations: DestinationStore = this.destinations) = DropboxSetup(route, { account(it) }, destinations) { v, bearer -> folder(v, bearer) }
    fun start(custody: String = this.custody): URI = owner().begin(custody, registration, true)
    fun callback(uri: URI, suffix: String = "&code=fixture-one-shot"): URI = URI("$redirect?state=${fields(uri.rawQuery).getValue("state")}$suffix")
    fun savedCallback(): URI = URI("$redirect?state=${slot().row().getJSONObject("pending").getString("state")}&code=fixture-one-shot")
    fun status(custody: String = this.custody) = owner().status(custody)
    fun tokenCount() = File(root, "token-count").takeIf { it.isFile }?.readLines()?.size ?: 0
    companion object {
        fun fields(form: String) = form.split('&').associate { row -> row.split('=', limit = 2).let { URLDecoder.decode(it[0], "UTF-8") to URLDecoder.decode(it.getOrElse(1) { "" }, "UTF-8") } }
    }
}

fun dropboxSetupCases(work: File): JSONObject {
    var checks = 0
    val cells = JSONObject()
    fun yes(value: Boolean, label: String) { check(value) { label }; checks++ }
    fun refuses(code: String, action: () -> Unit) { val got = try { action(); null } catch (error: Refusal) { error.code }; yes(got == code, "Expected $code, got $got") }
    fun cell(name: String, action: (SetupFixture) -> Unit) { val before = checks; action(SetupFixture(File(work, name))); cells.put(name, checks - before) }
    fun storage(): Nothing = throw Refusal("STORAGE", "synthetic durability failure")
    fun sanitized(f: SetupFixture) {
        val shown = f.status().toString() + f.account().status().toString()
        val row = f.slot().read()?.let { JSONObject(String(it)) }
        val pending = row?.optJSONObject("pending")
        val secrets = listOf("fixture-access-secret", "fixture-refresh-secret", "fixture-one-shot") + listOfNotNull(pending?.optString("state"), pending?.optString("verifier"))
        yes(secrets.filter { it.isNotEmpty() }.none { shown.contains(it) }, "No token, verifier, state or code in public status")
    }
    cell("freshConsentAndOwnerPreflight") { f ->
        yes(f.status().actions == setOf(DropboxSetupAction.BEGIN), "Fresh setup offers begin")
        refuses("CONSENT") { f.owner().begin(f.custody, f.registration, false) }
        yes(f.route.read() == null && f.slot().read() == null, "Denied consent makes no reservation")
        refuses("AUTHORITY") { f.owner().begin("unsafe-custody", f.registration, true) }
        val badMonitor = DropboxSetup(f.route, { DropboxAccount(it, SetupFixture.Slot(File(f.root, "bad"), Any()), f.provider) }, f.destinations) { _, _ -> "id:fixture" }
        refuses("AUTHORITY") { badMonitor.begin(f.custody, f.registration, true) }
        val badCustody = DropboxSetup(f.route, { f.account(f.other) }, f.destinations) { _, _ -> "id:fixture" }
        refuses("AUTHORITY") { badCustody.begin(f.custody, f.registration, true) }
        yes(f.route.read() == null && f.tokenCount() == 0, "Invalid owner preflight changes nothing")
        sanitized(f)
    }
    cell("screenAdmissionUsesDurableOwner") { f ->
        fun view(available: Boolean = true) = dropboxSetupView(f.status(), available)
        yes(view(false).connect == null && !view(false).forget && !view(false).connected, "Missing registration cannot begin or claim connected")
        yes(view().connect == DropboxSetupAction.BEGIN, "Configured fresh custody admits begin")
        val callback = f.callback(f.start())
        yes(view().connect == null && view().forget && !view().connected, "Waiting sign-in cannot start twice")
        yes(dropboxSetupView(f.status(f.other), true).connect == null, "Foreign pending route blocks another custody")
        f.folder = { _, _ -> throw Refusal("NETWORK", "synthetic interrupted enrollment") }
        refuses("NETWORK") { f.owner().complete(callback) }
        yes(view(false).connect == DropboxSetupAction.APPROVE_DESTINATION && !view(false).connected, "Retained grant can retry approval without a new registration or sign-in")
        f.folder = { _, _ -> "id:fixture" }
        f.route.beforeRemove = { throw Refusal("STORAGE", "synthetic interrupted cleanup") }
        refuses("STORAGE") { f.owner().approveDestination(f.custody) }
        yes(view().cleanup && !view().connected && view().connect == DropboxSetupAction.APPROVE_DESTINATION, "Pending cleanup is not connected")
        val restarted = SetupFixture(f.root)
        val afterRestart = dropboxSetupView(restarted.status(), false)
        yes(afterRestart.cleanup && !afterRestart.connected && afterRestart.connect == DropboxSetupAction.APPROVE_DESTINATION, "Committed destination plus leftover route still asks for cleanup after restart")
        restarted.owner().approveDestination(restarted.custody)
        yes(dropboxSetupView(restarted.status(), false).connected, "Exact committed destination and confirmed cleanup admit connected")
        yes(restarted.tokenCount() == 1, "Approval and cleanup retries never exchange the OAuth code twice")
        restarted.revokeReply = { throw Refusal("NETWORK", "synthetic offline revoke") }
        val outcome = restarted.owner().forget(restarted.custody)
        val pending = dropboxSetupView(restarted.status(), false)
        yes(!outcome.localRemoved && pending.cleanup && pending.forget && !pending.connected && pending.connect == null, "Incomplete revocation remains retryable and cannot reconnect")
        restarted.revokeReply = {}
        restarted.owner().forget(restarted.custody)
        yes(!dropboxSetupView(restarted.status(), false).connected, "Confirmed forget removes connected state")
        restarted.route.file.writeText("unreadable synthetic route")
        val unreadable = dropboxSetupView(restarted.status(), true)
        yes(unreadable.cleanup && !unreadable.connected && unreadable.forget && unreadable.connect == null, "Unreadable route offers only Forget (Argon F-08)")
    }
    cell("restartExactRouteAndReplay") { f ->
        val uri = f.start(); val route = f.route.row(); val pending = f.slot().row().getJSONObject("pending")
        yes(route.getString("state") == pending.getString("state") && route.getLong("started") == pending.getLong("started"), "Exact route binds full pending custody")
        yes(route.keySet() == setOf("schema", "provider", "custody", "state", "started"), "Route contains only bounded routing fields")
        yes(f.status().actions == setOf(DropboxSetupAction.WAIT_FOR_CALLBACK, DropboxSetupAction.FORGET), "Pending status offers only callback or cleanup")
        sanitized(f)
        val restarted = SetupFixture(f.root)
        val id = restarted.owner().complete(f.callback(uri, "&custody=${f.other}&code=fixture-one-shot"))
        yes(restarted.destinations.resolve(id).custody == f.custody, "Callback supplied custody cannot retarget custody")
        yes(restarted.route.read() == null && restarted.status().approvedDestinationId == id, "Success commits exact destination before route release")
        yes(restarted.status().actions == setOf(DropboxSetupAction.FORGET), "Connected status cannot silently start enrollment")
        refuses("OAUTH_STATE") { SetupFixture(f.root).owner().complete(f.callback(uri)) }
        yes(restarted.tokenCount() == 1, "Restart callback replay never exchanges twice")
        refuses("OAUTH_CUSTODY") { restarted.start() }
        yes(restarted.route.read() == null, "Already active begin refusal creates no route")
        sanitized(restarted)
    }
    cell("wrongCallbacksKeepExactAuthority") { f ->
        val uri = f.start(); val saved = f.route.read()!!
        refuses("OAUTH_STATE") { f.owner().complete(URI("${f.redirect}?state=wrong&code=fixture")) }
        refuses("OAUTH_REDIRECT") { f.owner().complete(URI(f.callback(uri).toString().replace("/callback", "/%63allback"))) }
        refuses("OAUTH_STATE") { f.owner().complete(f.callback(uri, "&state=duplicate&code=fixture")) }
        refuses("AUTHORITY") { f.owner().complete(f.callback(uri), f.other) }
        yes(f.route.read()!!.contentEquals(saved) && f.tokenCount() == 0, "Wrong callback preserves route and makes no request")
        f.owner().complete(f.callback(uri)); yes(f.tokenCount() == 1, "Right callback remains usable once")
    }
    cell("denialAndExpiryRequireCleanup") { f ->
        val uri = f.start()
        refuses("OAUTH_DENIED") { f.owner().complete(f.callback(uri, "&error=access_denied")) }
        yes(f.status().custody.phase == DropboxCustodyPhase.REVOKING && f.status().actions == setOf(DropboxSetupAction.FORGET), "Denied callback cannot enroll")
        yes(f.owner().forget(f.custody).localRemoved && f.route.read() == null, "Denied grant cleanup releases route")
        val again = f.start(); f.now += 600001
        refuses("OAUTH_STATE") { f.owner().complete(f.callback(again)) }
        yes(f.status().custody.phase == DropboxCustodyPhase.STALE && f.status().recoveryRequired && f.status().actions == setOf(DropboxSetupAction.FORGET), "Expired state offers cleanup only")
        refuses("OAUTH_CUSTODY") { f.start(f.other) }
        yes(f.tokenCount() == 0 && f.route.read() != null, "Expired route never silently replaced")
        yes(f.owner().forget(f.custody).localRemoved, "Explicit expired cleanup permits next flow")
        f.start(f.other); yes(f.status(f.other).custody.phase == DropboxCustodyPhase.WAITING, "Other custody starts after cleanup")
    }
    cell("referenceMismatchAndClockRollback") { f ->
        val uri = f.start(); val saved = f.route.row()
        Durable.JVM.write(f.route.file, saved.put("started", 1001).toString().toByteArray())
        refuses("OAUTH_STATE") { f.owner().complete(f.callback(uri)) }
        yes(f.status().recoveryRequired && f.tokenCount() == 0, "Mismatched start is recovery only")
        Durable.JVM.write(f.route.file, saved.put("started", 1000).put("state", "z".repeat(43)).toString().toByteArray())
        refuses("OAUTH_STATE") { f.owner().complete(f.callback(uri)) }
        f.owner().forget(f.custody); val again = f.start(); f.now = 999
        refuses("OAUTH_STATE") { f.owner().complete(f.callback(again)) }
        yes(f.status().custody.phase == DropboxCustodyPhase.STALE, "Clock rollback invalidates session")
    }
    cell("competingCustodyAndForeignForget") { f ->
        val callback = f.callback(f.start())
        refuses("OAUTH_CUSTODY") { f.start(f.other) }
        yes(f.status(f.other).actions.isEmpty(), "Competing empty custody cannot start")
        val before = f.route.read()!!
        yes(f.owner().forget(f.other).localRemoved && f.route.read()!!.contentEquals(before), "Foreign cleanup preserves owning route")
        f.owner().complete(callback)
        val destination = f.destinations.current().single() as DropboxDestination
        f.start(f.other)
        yes(f.account().bearer(destination) == "fixture-access-secret", "Other setup does not block active custody transfer")
        yes(f.status().approvedDestinationId == destination.id, "Active status stays exact during another setup")
        f.owner().forget(f.custody)
        yes(f.route.row().getString("custody") == f.other, "Active foreign cleanup preserves pending route")
    }
    cell("parallelBeginsAndCallbacks") { f ->
        val pool = Executors.newFixedThreadPool(2)
        try {
            val start = CountDownLatch(1)
            val attempts = listOf(f.custody, f.other).map { v -> pool.submit<Pair<String, URI?>> { start.await(); v to try { f.start(v) } catch (e: Refusal) { check(e.code == "OAUTH_CUSTODY"); null } } }
            start.countDown(); val results = attempts.map { it.get(5, TimeUnit.SECONDS) }
            yes(results.count { it.second != null } == 1, "Exactly one competing begin is admitted")
            val (v, uri) = results.single { it.second != null }; val callback = f.callback(uri!!)
            val go = CountDownLatch(1)
            val completions = (1..2).map { pool.submit<Boolean> { go.await(); try { f.owner().complete(callback); true } catch (e: Refusal) { check(e.code == "OAUTH_STATE"); false } } }
            go.countDown(); yes(completions.map { it.get(5, TimeUnit.SECONDS) }.count { it } == 1, "Exactly one callback commits")
            yes(f.tokenCount() == 1 && f.destinations.current().single().custody == v, "Concurrent callbacks preserve one exact grant")
        } finally { pool.shutdownNow() }
    }
    for (step in listOf("reservationBefore", "reservationAfter", "accountBefore", "accountAfter", "readyBefore", "readyAfter")) {
        cell("interruption-$step") { f ->
            when (step) {
                "reservationBefore" -> f.route.beforeWrite = { storage() }
                "reservationAfter" -> f.route.afterWrite = { storage() }
                "accountBefore" -> f.slot().beforeWrite = { storage() }
                "accountAfter" -> f.slot().afterWrite = { storage() }
                "readyBefore" -> f.route.beforeWrite = { if (!it.isNull("state")) storage() }
                "readyAfter" -> f.route.afterWrite = { if (!it.isNull("state")) storage() }
            }
            refuses("STORAGE") { f.start() }
            yes(f.tokenCount() == 0, "No token exchange before browser URL returns")
            yes(DropboxSetupAction.BEGIN !in f.status().actions && DropboxSetupAction.WAIT_FOR_CALLBACK !in f.status().actions, "Failed begin is fenced or preparing, not actionable callback")
            val restarted = SetupFixture(f.root)
            if (step == "reservationBefore") {
                yes(restarted.route.read() == null && restarted.slot().read() == null, "Failed first write left no grant or transaction")
                restarted.start(); yes(restarted.status().custody.phase == DropboxCustodyPhase.WAITING, "Clean process restart may start after no reservation committed")
            } else {
                refuses("OAUTH_CUSTODY") { restarted.start(restarted.other) }
                if (step == "readyAfter") {
                    yes(restarted.status().actions.contains(DropboxSetupAction.WAIT_FOR_CALLBACK), "Committed exact record is restart authority")
                    restarted.owner().complete(restarted.savedCallback()); yes(restarted.tokenCount() == 1, "Only full durable PKCE route may finish after restart")
                } else {
                    refuses("OAUTH_STATE") { restarted.owner().complete(URI("${f.redirect}?state=fixture&code=fixture")) }
                    yes(restarted.status().recoveryRequired, "Preparing restart remains recovery")
                    yes(restarted.owner().forget(f.custody).localRemoved && restarted.route.read() == null, "Owning cleanup releases interrupted reservation")
                }
            }
        }
    }
    cell("lostIssuancePreservesRouteAndCustody") { f ->
        val callback = f.callback(f.start()); f.tokenReply = { throw Refusal("OAUTH_NETWORK", "synthetic lost response") }
        refuses("OAUTH_NETWORK") { f.owner().complete(callback) }
        val restarted = SetupFixture(f.root)
        yes(restarted.status().custody.phase == DropboxCustodyPhase.ISSUING && restarted.status().actions == setOf(DropboxSetupAction.FORGET), "Unknown issuance cannot callback or enroll")
        refuses("OAUTH_STATE") { restarted.owner().complete(callback) }
        val outcome = restarted.owner().forget(f.custody)
        yes(outcome.providerActionRequired && !outcome.localRemoved && restarted.route.read() != null, "Unknown provider custody and routing stay recoverable")
        refuses("OAUTH_CUSTODY") { restarted.start(restarted.other) }
        yes(restarted.tokenCount() == 1, "Unknown issuance never silently retries OAuth")
        sanitized(restarted)
    }
    cell("enrollmentAndApprovalRetry") { f ->
        val callback = f.callback(f.start()); f.folder = { _, _ -> throw Refusal("NETWORK", "synthetic folder failure") }
        refuses("NETWORK") { f.owner().complete(callback) }
        yes(f.status().custody.phase == DropboxCustodyPhase.ENROLLING && f.status().actions == setOf(DropboxSetupAction.APPROVE_DESTINATION, DropboxSetupAction.FORGET), "Consumed callback offers enrollment retry without callback or begin")
        refuses("OAUTH_STATE") { f.owner().complete(callback) }
        val restarted = SetupFixture(f.root)
        val id = restarted.owner().approveDestination(f.custody)
        yes(restarted.status().approvedDestinationId == id && restarted.tokenCount() == 1, "Enrollment retry uses durable tokens only")
        sanitized(restarted)
    }
    cell("approvalMustMatchExactCurrentBinding") { f ->
        val callback = f.callback(f.start()); f.account().complete(callback)
        val destination = f.account().enroll(f.folder)
        yes(f.status().approvedDestinationId == null && DropboxSetupAction.APPROVE_DESTINATION in f.status().actions, "Enrolled credentials alone are not approved")
        f.destinations.approve { destination.copy(id = it, folderId = "id:other") }
        yes(f.status().approvedDestinationId == null, "Other folder approval cannot mean connected")
        val id = f.owner().approveDestination(f.custody)
        yes(f.status().approvedDestinationId == id, "Exact immutable binding means approved")
        f.start(f.other)
        refuses("OAUTH_CUSTODY") { f.owner().approveDestination(f.custody) }
    }
    cell("routeRemovalFailureIsRetryableWithoutExchange") { f ->
        val callback = f.callback(f.start()); f.route.keepRemoval = true
        refuses("STORAGE") { f.owner().complete(callback) }
        yes(f.status().recoveryRequired && DropboxSetupAction.APPROVE_DESTINATION in f.status().actions, "Confirmed approval allows cleanup retry despite route fence")
        refuses("OAUTH_CUSTODY") { f.owner().complete(callback) }
        f.route.keepRemoval = false
        val id = f.owner().approveDestination(f.custody)
        yes(f.status().approvedDestinationId == id && f.route.read() == null && f.tokenCount() == 1, "Cleanup retry does not issue again")
    }
    cell("committedRouteRemovalThrow") { f ->
        val callback = f.callback(f.start()); f.route.afterRemove = { storage() }
        refuses("STORAGE") { f.owner().complete(callback) }
        yes(f.route.read() == null && DropboxSetupAction.APPROVE_DESTINATION in f.status().actions, "Committed removal throw remains recoverable")
        f.route.afterRemove = null
        val removals = f.route.removals
        val id = f.owner().approveDestination(f.custody)
        yes(f.route.removals == removals + 1, "Visible deletion still retries removal durability barrier")
        yes(f.status().approvedDestinationId == id && f.tokenCount() == 1, "Confirmed prior approval resolves absent route fence")
        refuses("OAUTH_STATE") { SetupFixture(f.root).owner().complete(callback) }
    }
    for (point in listOf("binding", "pointer")) cell("approvalDurability-$point") { f ->
        val callback = f.callback(f.start())
        var destinationSyncs = 0
        val failedBarrier = FileDurability { directory ->
            Durable.JVM.syncDirectory(directory)
            if (directory == File(f.root, "destinations")) {
                destinationSyncs++
                if (point == "binding" || File(directory, "custody-${f.custody}").isFile) storage()
            }
        }
        val failingOwner = f.owner(DestinationStore(File(f.root, "destinations"), failedBarrier))
        refuses("STORAGE") { failingOwner.complete(callback) }
        yes(f.status().approvedDestinationId == null && f.status().recoveryRequired, "Readable failed approval is never reported successful")
        yes(DropboxSetupAction.APPROVE_DESTINATION in f.status().actions && f.route.read() != null, "Failed approval retains exact retry path")
        val before = destinationSyncs
        refuses("STORAGE") { failingOwner.approveDestination(f.custody) }
        yes(destinationSyncs > before && f.status().approvedDestinationId == null, "Retry repeats approval durability rather than trusting readable pointer")
        val id = f.owner().approveDestination(f.custody)
        yes(f.status().approvedDestinationId == id && f.tokenCount() == 1 && f.folderCalls == 1, "Confirmed retry reuses committed folder and OAuth custody")
    }
    cell("cleanupFailureNeverReleasesRoute") { f ->
        val callback = f.callback(f.start()); f.account().complete(callback)
        f.revokeReply = { throw Refusal("OAUTH_NETWORK", "synthetic revoke failure") }
        val failed = f.owner().forget(f.custody)
        yes(!failed.localRemoved && f.route.read() != null && f.status().custody.phase == DropboxCustodyPhase.RECOVERY, "Failed cleanup keeps route and account fence")
        refuses("OAUTH_CUSTODY") { f.start(f.other) }
        f.revokeReply = {}; f.slot().keepRemoval = true
        refuses("STORAGE") { f.owner().forget(f.custody) }
        yes(f.route.read() != null && DropboxSetupAction.BEGIN !in f.status().actions, "Credential deletion failure cannot release route")
        f.slot().keepRemoval = false
        yes(f.owner().forget(f.custody).localRemoved && f.route.read() == null, "Verified cleanup eventually releases route")
    }
    cell("fencedActiveCustodyAndCorruptRoute") { f ->
        val callback = f.callback(f.start())
        f.slot().afterWrite = { if (it.getString("phase") == "enrolling") storage() }
        f.slot().beforeWrite = { if (it.getString("phase") == "revoking") storage() }
        f.revokeReply = { throw Refusal("OAUTH_NETWORK", "synthetic revoke failure") }
        refuses("STORAGE") { f.owner().complete(callback) }
        yes(f.slot().row().getString("phase") == "enrolling", "Fixture leaves committed active-family record behind fence")
        yes(f.status().custody.phase == DropboxCustodyPhase.RECOVERY && f.status().actions == setOf(DropboxSetupAction.FORGET), "Status honors process fence over stored active phase")
        sanitized(f)
        Durable.JVM.write(f.route.file, "{\"schema\":99}".toByteArray())
        yes(f.status().recoveryRequired && f.status().actions == setOf(DropboxSetupAction.FORGET), "A damaged route still offers Forget (Argon F-08)")
        refuses("CREDENTIAL") { f.start(f.other) }
        refuses("STORAGE") { f.owner().forget(f.custody) }
        yes(f.route.read() != null, "Unconfirmed cleanup keeps a damaged route")
        yes(f.tokenCount() == 1, "Corrupt route never becomes absent")
    }
    cell("damagedRouteForgetClears") { f ->
        f.callback(f.start())
        Durable.JVM.write(f.route.file, "{\"schema\":99}".toByteArray())
        yes(f.status().actions == setOf(DropboxSetupAction.FORGET) && f.status(f.other).actions == setOf(DropboxSetupAction.FORGET), "Every custody can reach Forget past a damaged route")
        refuses("CREDENTIAL") { f.start(f.other) }
        val outcome = f.owner().forget(f.other)
        yes(outcome.localRemoved && outcome.revoked && f.route.read() == null, "Confirmed cleanup of any custody drops the damaged route")
        yes(f.slot().read() != null && f.status().recoveryRequired && DropboxSetupAction.FORGET in f.status().actions, "The waiting custody's own custody stays, recoverable")
        yes(f.owner().forget(f.custody).localRemoved && f.status().actions == setOf(DropboxSetupAction.BEGIN), "That custody forgets and can begin again")
        yes(f.start(f.other).toString().isNotEmpty() && f.tokenCount() == 0, "A new sign-in starts with no OAuth exchange spent")
    }
    return JSONObject().put("checks", checks).put("cells", cells).put("androidExecuted", false).put("providerAccountUsed", false)
}

fun main(args: Array<String>) {
    if (args.firstOrNull() in setOf("prepare-process", "complete-process", "replay-process", "reserve-stop-process", "recover-reservation-process", "issuing-stop-process", "recover-issuing-process", "approved-stop-process", "recover-approved-process")) {
        val f = SetupFixture(File(args[1]))
        when (args[0]) {
            "reserve-stop-process" -> {
                f.route.afterWrite = { Runtime.getRuntime().halt(0) }
                f.start(); error("Synthetic process must halt before browser URI returns")
            }
            "recover-reservation-process" -> {
                check(f.slot().read() == null && f.route.row().isNull("state"))
                check(f.status().recoveryRequired && f.status().actions == setOf(DropboxSetupAction.FORGET))
                val error = try { f.start(f.other); null } catch (e: Refusal) { e.code }; check(error == "OAUTH_CUSTODY")
                check(f.owner().forget(f.custody).localRemoved && f.route.read() == null && f.tokenCount() == 0)
            }
            "issuing-stop-process" -> {
                val callback = f.callback(f.start()); File(f.root, "fixture-callback").writeText(callback.toString())
                f.tokenReply = { Runtime.getRuntime().halt(0); error("halt") }
                f.owner().complete(callback); error("Synthetic process must halt during token exchange")
            }
            "recover-issuing-process" -> {
                check(f.status().custody.phase == DropboxCustodyPhase.ISSUING && f.status().actions == setOf(DropboxSetupAction.FORGET))
                val error = try { f.owner().complete(URI(File(f.root, "fixture-callback").readText())); null } catch (e: Refusal) { e.code }; check(error == "OAUTH_STATE")
                val outcome = f.owner().forget(f.custody)
                check(outcome.providerActionRequired && !outcome.localRemoved && f.route.read() != null && f.tokenCount() == 1)
            }
            "approved-stop-process" -> {
                val callback = f.callback(f.start()); File(f.root, "fixture-callback").writeText(callback.toString())
                f.route.beforeRemove = { Runtime.getRuntime().halt(0) }
                f.owner().complete(callback); error("Synthetic process must halt after exact approval, before route removal")
            }
            "recover-approved-process" -> {
                val status = f.status(); val id = status.approvedDestinationId ?: error("Committed approval must survive restart")
                check(f.route.read() != null && !status.recoveryRequired && status.actions == setOf(DropboxSetupAction.APPROVE_DESTINATION, DropboxSetupAction.FORGET))
                val error = try { f.owner().complete(URI(File(f.root, "fixture-callback").readText())); null } catch (e: Refusal) { e.code }; check(error == "OAUTH_STATE")
                check(f.owner().approveDestination(f.custody) == id && f.route.read() == null && f.tokenCount() == 1 && f.folderCalls == 0)
            }
            "prepare-process" -> { File(f.root, "fixture-callback").writeText(f.callback(f.start()).toString()); check(f.tokenCount() == 0) }
            "complete-process" -> { val id = f.owner().complete(URI(File(f.root, "fixture-callback").readText())); check(f.status().approvedDestinationId == id); check(f.tokenCount() == 1) }
            "replay-process" -> { val error = try { f.owner().complete(URI(File(f.root, "fixture-callback").readText())); null } catch (e: Refusal) { e.code }; check(error == "OAUTH_STATE"); check(f.tokenCount() == 1) }
        }
        println(JSONObject().put("stage", args[0]).put("passed", true).put("androidExecuted", false))
    } else println(dropboxSetupCases(File(args.firstOrNull() ?: error("work directory required"))))
}
