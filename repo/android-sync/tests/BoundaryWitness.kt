package app.rapier.sync

import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.os.Binder
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.Signature
import app.rapier.RapierSyncLink
import app.rapier.RapierSyncSession
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.OutputStream
import java.security.MessageDigest
import org.json.JSONArray
import org.json.JSONObject

private class ReplyPeer : IRapierSync.Stub() {
    var answer = Bundle()
    var protocolMajor = SyncProtocol.MAJOR
    var protocolMinor = SyncProtocol.MINOR
    var capabilities = SyncProtocol.TRANSFER
    var authorizationCode: String? = null
    var pauses = 0
    var authorizations = 0
    var batchRetires = 0
    var githubBatches = 0
    var githubCensuses = 0
    var githubPlace: String? = null
    var githubHead: String? = null
    override fun negotiate(major: Int, minor: Int, requiredCapabilities: Array<out String>) = Bundle().apply {
        putBoolean("ok", true); putInt("protocolMajor", protocolMajor); putInt("protocolMinor", protocolMinor)
        putStringArray("capabilities", capabilities.toTypedArray())
    }
    override fun authorize(major: Int, entitlement: IRapierPro?) = Bundle().apply {
        authorizations++; putBoolean("ok", authorizationCode == null)
        authorizationCode?.let { putString("code", it); putString("reason", "fixture authorization refusal") }
    }
    override fun resume(major: Int, destinationId: String, controlId: String, generation: Long) = answer
    override fun pause(major: Int, controlId: String, generation: Long): Bundle { pauses++; return answer }
    override fun plainStatus(major: Int) = answer
    override fun plainList(major: Int, destinationId: String, area: String) = answer
    override fun plainGet(major: Int, destinationId: String, area: String, name: String) = answer
    override fun plainPut(major: Int, destinationId: String, area: String, name: String, bytes: ParcelFileDescriptor, byteCount: Long, sha256: String, ifAbsent: Boolean, ifRev: String?) = answer
    override fun plainRemove(major: Int, destinationId: String, area: String, name: String, ifRev: String) = answer
    override fun plainEnqueue(major: Int, destinationId: String, area: String, name: String, bytes: ParcelFileDescriptor, byteCount: Long, sha256: String, ifAbsent: Boolean, ifRev: String?, operationId: String, op: String, batchId: String, batchIndex: Int, batchSize: Int, dependencies: String) = answer
    override fun plainOutbox(major: Int, destinationId: String) = answer
    override fun plainOutboxGet(major: Int, destinationId: String, operationId: String) = answer
    override fun plainOutboxAcknowledge(major: Int, destinationId: String, operationId: String, sha256: String, disposition: String) = answer
    override fun detach(major: Int, controlId: String, generation: Long): Bundle = error("A peer without the outbox capability cannot receive detach")
    override fun plainOutboxRetire(major: Int, destinationId: String, operationId: String, sha256: String) = answer
    override fun plainBatchCommit(major: Int, destinationId: String, batchId: String, operationIds: Array<out String>) = answer
    override fun plainLocate(major: Int, destinationId: String, area: String, id: String, operationId: String?) = answer
    override fun plainMove(major: Int, destinationId: String, area: String, from: String, to: String, id: String, ifRev: String, operationId: String) = answer
    override fun plainBatchRetire(major: Int, destinationId: String, batchId: String, operationIds: Array<out String>, sha256s: Array<out String>): Bundle {
        batchRetires++; return answer
    }
    override fun plainGitHubBatchCommit(major: Int, destinationId: String, batchId: String, operationIds: Array<out String>, place: String, expectedHead: String): Bundle {
        githubBatches++; githubPlace = place; githubHead = expectedHead; return answer
    }
    override fun plainGitHubCensus(major: Int, destinationId: String): Bundle { githubCensuses++; return answer }
    override fun signingPut(major: Int, id: String, provider: String, origin: String, statusToken: String, filename: String, expiresAt: Long): Bundle = answer
    override fun signingRemove(major: Int, id: String): Bundle = answer
}

fun boundaryCases(work: File): JSONObject {
    work.mkdirs()
    var checks = 0
    fun yes(value: Boolean, label: String) { check(value) { label }; checks++ }
    fun refusal(code: String, action: () -> Unit) {
        val found = try { action(); null } catch (error: RapierSyncSession.Refused) { error.code }
        yes(found == code, "P4-PLATFORM-01/reply-marshalling expected $code, received $found")
    }
    val peer = ReplyPeer()
    val entitlement = object : IRapierPro.Stub() {
        override fun hasProEntitlement(major: Int) = error("the already authenticated peer owns entitlement admission")
    }
    peer.protocolMajor = 1
    val old = runCatching { RapierSyncSession.negotiate(peer, entitlement) }.exceptionOrNull()
    yes(old is ProtocolRefusal && old.code == "PROTOCOL" && peer.authorizations == 0,
        "the legacy companion cannot reach authorization or plain transfers under the new contract")
    peer.protocolMajor = SyncProtocol.MAJOR
    val client = RapierSyncSession.negotiate(peer, object : IRapierPro.Stub() {
        override fun hasProEntitlement(major: Int) = error("the already authenticated peer owns entitlement admission")
    })
    yes(client.agreement.major == SyncProtocol.MAJOR && peer.authorizations == 1, "the current pair agrees and authorizes")
    peer.protocolMinor = 0
    val withoutOutbox = RapierSyncSession.negotiate(peer, entitlement)
    peer.answer = Bundle().apply { putBoolean("ok", true) }
    refusal("CAPABILITY") { withoutOutbox.detach("f".repeat(32), 1) }
    yes(peer.pauses == 0 && !withoutOutbox.outboxOffered, "detach refuses without the explicit courier capability")
    yes(SyncProtocol.PLAIN_OUTBOX !in SyncProtocol.negotiate(SyncProtocol.MAJOR, 1, SyncProtocol.TRANSFER, true).capabilities,
        "the older outbox cannot accept an operation without a verb")
    yes(SyncProtocol.PLAIN_DESTINATION.matches("1".repeat(32) + "/cloudflare/" + "a".repeat(32)), "the primary Android route is a plain destination")
    peer.protocolMinor = SyncProtocol.MINOR
    peer.capabilities = SyncProtocol.TRANSFER + SyncProtocol.PLAIN_OUTBOX
    for (code in listOf("AUTH", "PROTOCOL")) {
        peer.authorizationCode = code
        refusal(code) { RapierSyncSession.negotiate(peer, entitlement) }
    }
    peer.authorizationCode = "PRO_REQUIRED"
    yes(RapierSyncSession.negotiate(peer, entitlement).outboxOffered, "only a negotiated 2.2 Pro refusal retains the local recovery door")
    peer.protocolMinor = 0
    val downgraded = runCatching { RapierSyncSession.negotiate(peer, entitlement) }.exceptionOrNull()
    yes(downgraded is ProtocolRefusal && downgraded.code == "PROTOCOL",
        "an older protocol cannot advertise the operation-aware outbox")
    val batch = "b".repeat(32); val members = listOf("1".repeat(32), "2".repeat(32)); val digests = listOf("a".repeat(64), "b".repeat(64))
    peer.protocolMinor = 3; peer.capabilities = SyncProtocol.TRANSFER + SyncProtocol.PLAIN_OUTBOX; peer.authorizationCode = null
    val oldCourier = RapierSyncSession.negotiate(peer, entitlement)
    refusal("CAPABILITY") { oldCourier.plainBatchRetire("a".repeat(32), batch, members, digests) }
    yes(peer.batchRetires == 0, "AS604_BATCH_RETIRE_UNSUPPORTED_PEER")
    yes(SyncProtocol.PLAIN_BATCH_RETIRE !in SyncProtocol.negotiate(SyncProtocol.MAJOR, SyncProtocol.MINOR, SyncProtocol.TRANSFER, false).capabilities,
        "the default-off pair does not advertise the conditional batch proof")
    yes(SyncProtocol.PLAIN_BATCH_RETIRE !in SyncProtocol.negotiate(SyncProtocol.MAJOR, 3, SyncProtocol.TRANSFER, true).capabilities,
        "IPC 2.3 never advertises the newer retirement transaction")
    for ((minor, capabilities) in listOf(3 to (SyncProtocol.TRANSFER + SyncProtocol.PLAIN_OUTBOX + SyncProtocol.PLAIN_BATCH_RETIRE),
        4 to (SyncProtocol.TRANSFER + SyncProtocol.PLAIN_BATCH_RETIRE))) {
        val malformed = runCatching { SyncProtocol.accept(SyncProtocol.MAJOR, minor, capabilities, SyncProtocol.TRANSFER) }.exceptionOrNull()
        yes(malformed is ProtocolRefusal && malformed.code == "PROTOCOL", "a partial conditional retirement agreement is refused")
    }
    peer.protocolMinor = SyncProtocol.MINOR; peer.capabilities = SyncProtocol.TRANSFER + SyncProtocol.PLAIN_OUTBOX + SyncProtocol.PLAIN_BATCH_RETIRE
    peer.authorizationCode = "PRO_REQUIRED"
    val proofClient = RapierSyncSession.negotiate(peer, entitlement)
    val authorizedBeforeProof = peer.authorizations
    fun proofReply(retired: Boolean) = Bundle().apply {
        putBoolean("ok", true); putBoolean("retired", retired); putString("batchId", batch); putInt("count", members.size)
    }
    for (retired in listOf(false, true)) {
        peer.answer = proofReply(retired)
        val result = proofClient.plainBatchRetire("a".repeat(32), batch, members, digests)
        yes(result.get("retired") == retired && result.get("batchId") == batch && result.get("count") == members.size,
            "AS604_BATCH_RETIRE_STRICT_RESPONSE")
    }
    yes(peer.authorizations == authorizedBeforeProof, "local conditional retirement remains available after Pro loss")
    for (damage in listOf<(Bundle) -> Unit>(
        { it.putString("retired", "false") }, { it.putInt("retired", 1) }, { it.putString("batchId", "c".repeat(32)) },
        { it.putInt("count", 1) }, { it.putLong("count", members.size.toLong()) }, { it.putString("extra", "not an extension") }
    )) {
        peer.answer = proofReply(false).also(damage)
        refusal("PROTOCOL") { proofClient.plainBatchRetire("a".repeat(32), batch, members, digests) }
    }
    val callsBeforeBadProof = peer.batchRetires
    refusal("PROTOCOL") { proofClient.plainBatchRetire("a".repeat(32), batch, listOf(members[0], members[0]), digests) }
    refusal("PROTOCOL") { proofClient.plainBatchRetire("a".repeat(32), batch, members, digests.take(1)) }
    yes(peer.batchRetires == callsBeforeBadProof, "malformed batch proof declarations never reach Binder")
    peer.answer = Bundle().apply { putBoolean("ok", false); putString("code", "STORAGE"); putString("reason", "fixture damaged custody") }
    refusal("STORAGE") { proofClient.plainBatchRetire("a".repeat(32), batch, members, digests) }
    fun retirementPage(value: JSONObject): ParcelFileDescriptor {
        val bytes = value.toString().toByteArray()
        val file = File(work, "retirement-page").apply { writeBytes(bytes) }
        val fd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        peer.answer = Bundle().apply { putBoolean("ok", true); putParcelable("page", fd); putLong("size", bytes.size.toLong()) }
        return fd
    }
    fun cohort() = JSONObject().put("batchId", batch).put("reason", "never_dispatched").put("operations", JSONArray().apply {
        members.forEachIndexed { index, id -> put(JSONObject().put("id", id).put("sha256", digests[index])) }
    })
    val validProofPage = JSONObject().put("jobs", JSONArray()).put("retirements", JSONArray().put(cohort()))
    val proofDescriptor = retirementPage(validProofPage)
    yes(proofClient.plainOutboxPage("a".repeat(32)).getJSONArray("retirements").getJSONObject(0).getJSONArray("operations").length() == 2 && proofDescriptor.closes > 0,
        "the strict native page carries a whole never-dispatched cohort and closes its descriptor")
    for (damaged in listOf(
        JSONObject().put("jobs", JSONArray()),
        JSONObject().put("jobs", JSONArray()).put("retirements", "unreadable"),
        JSONObject().put("jobs", JSONArray()).put("retirements", JSONArray().put(cohort().put("reason", "retired"))),
        JSONObject().put("jobs", JSONArray()).put("retirements", JSONArray().put(cohort().put("extra", true))),
        JSONObject().put("jobs", JSONArray()).put("retirements", JSONArray().put(cohort()).put(cohort())),
        JSONObject().put("jobs", JSONArray()).put("retirements", JSONArray().put(cohort()).put(cohort().put("batchId", "c".repeat(32)))),
        JSONObject().put("jobs", JSONArray()).put("retirements", JSONArray().put(cohort().put("operations", JSONArray().put(JSONObject().put("id", members[0]).put("sha256", "bad"))))),
    )) {
        val fd = retirementPage(damaged)
        refusal("PROTOCOL") { proofClient.plainOutboxPage("a".repeat(32)) }
        yes(fd.closes > 0, "AS604_BATCH_RETIRE_STRICT_RECEIPT_DESCRIPTOR")
    }
    val emptyProof = retirementPage(JSONObject().put("jobs", JSONArray()).put("retirements", JSONArray().put(cohort().put("operations", JSONArray()))))
    refusal("SIZE") { proofClient.plainOutboxPage("a".repeat(32)) }
    yes(emptyProof.closes > 0, "empty conditional cohort refuses whole")
    refusal("CAPABILITY") { oldCourier.plainOutboxPage("a".repeat(32)) }
    val ghDestination = "a".repeat(32)
    val ghMarker = "c".repeat(32)
    val ghPlace = SyncProtocol.gitHubPlace(ghDestination, ghMarker, "501", "feature/native", "Team/Notes \u2028α 😀")
    yes(ghPlace == "[\"companion\",\"$ghDestination\",\"$ghMarker\",[\"github\",\"501\",\"feature/native\",\"Team/Notes \u2028α 😀\",\"$ghMarker\"],\"notes\"]",
        "AS611_GITHUB_CANONICAL_JS_IDENTITY")
    val ghHead = "1".repeat(40)
    refusal("CAPABILITY") { proofClient.plainGitHubBatchCommit(ghDestination, batch, members, ghPlace, ghHead) }
    refusal("CAPABILITY") { proofClient.plainGitHubCensus(ghDestination) }
    yes(peer.githubBatches == 0 && peer.githubCensuses == 0, "AS611_GITHUB_CAPABILITY_BEFORE_BINDER")
    for ((minor, enabled) in listOf(4 to true, 5 to false)) yes(SyncProtocol.PLAIN_GITHUB_BATCH !in
        SyncProtocol.negotiate(SyncProtocol.MAJOR, minor, SyncProtocol.TRANSFER, enabled).capabilities, "GitHub capability stays off for old or disabled peers")
    val githubCapabilities = SyncProtocol.TRANSFER + SyncProtocol.PLAIN_OUTBOX + SyncProtocol.PLAIN_BATCH_RETIRE + SyncProtocol.PLAIN_GITHUB_BATCH
    for ((minor, capabilities) in listOf(4 to githubCapabilities, 5 to (githubCapabilities - SyncProtocol.PLAIN_OUTBOX),
        5 to (githubCapabilities - SyncProtocol.PLAIN_BATCH_RETIRE))) {
        val bad = runCatching { SyncProtocol.accept(SyncProtocol.MAJOR, minor, capabilities, SyncProtocol.TRANSFER) }.exceptionOrNull()
        yes(bad is ProtocolRefusal && bad.code == "PROTOCOL", "GitHub negotiation cannot omit its courier capabilities")
    }
    peer.protocolMinor = 5; peer.capabilities = githubCapabilities; peer.authorizationCode = null
    val githubClient = RapierSyncSession.negotiate(peer, entitlement)
    fun githubCommitReply() = Bundle().apply {
        putBoolean("ok", true); putBoolean("committed", true); putString("batchId", batch); putInt("count", members.size)
    }
    peer.answer = githubCommitReply()
    yes(githubClient.plainGitHubBatchCommit(ghDestination, batch, members, ghPlace, ghHead).getInt("count") == 2 &&
        peer.githubPlace == ghPlace && peer.githubHead == ghHead, "AS611_GITHUB_IMMUTABLE_COMMIT_AUTHORITY")
    val beforeBadGitHub = peer.githubBatches
    refusal("PROTOCOL") { githubClient.plainGitHubBatchCommit(ghDestination, batch, members, ghPlace, "short") }
    refusal("PROTOCOL") { githubClient.plainGitHubBatchCommit(ghDestination, batch, members, ghPlace + " ", ghHead) }
    refusal("PROTOCOL") { githubClient.plainGitHubBatchCommit(ghDestination, batch, members, ghPlace.replace("/", "\\/"), ghHead) }
    refusal("PROTOCOL") { githubClient.plainGitHubBatchCommit("b".repeat(32), batch, members, ghPlace, ghHead) }
    refusal("PROTOCOL") { githubClient.plainGitHubBatchCommit(ghDestination, batch, listOf(members[0], members[0]), ghPlace, ghHead) }
    yes(peer.githubBatches == beforeBadGitHub, "Malformed immutable authority never reaches Binder")
    peer.answer = githubCommitReply().apply { putLong("count", members.size.toLong()) }
    refusal("PROTOCOL") { githubClient.plainGitHubBatchCommit(ghDestination, batch, members, ghPlace, ghHead) }
    peer.authorizationCode = "PRO_REQUIRED"
    val beforePro = peer.githubBatches
    refusal("PRO_REQUIRED") { githubClient.plainGitHubBatchCommit(ghDestination, batch, members, ghPlace, ghHead) }
    refusal("PRO_REQUIRED") { githubClient.plainGitHubCensus(ghDestination) }
    yes(peer.githubBatches == beforePro && peer.githubCensuses == 0, "GitHub provider requests recheck Pro")
    peer.authorizationCode = null
    fun census() = JSONObject().put("place", ghPlace).put("expectedHead", ghHead).put("areas", JSONObject()
        .put("notes", JSONArray().put(JSONObject().put("name", "Note.md").put("rev", "3".repeat(40)).put("size", 7)))
        .put("attachments", JSONArray()).put("audio", JSONArray()))
    val censusDescriptor = retirementPage(census())
    yes(githubClient.plainGitHubCensus(ghDestination).getJSONObject("areas").getJSONArray("notes").length() == 1 && censusDescriptor.closes > 0,
        "AS611_GITHUB_COMPLETE_CENSUS_DESCRIPTOR")
    for (damage in listOf<(JSONObject) -> Unit>(
        { it.put("place", ghPlace.replace(ghDestination, "d".repeat(32))) }, { it.put("expectedHead", "etag") },
        { it.getJSONObject("areas").remove("audio") }, { it.getJSONObject("areas").put("other", JSONArray()) },
        { it.getJSONObject("areas").getJSONArray("notes").put(it.getJSONObject("areas").getJSONArray("notes").getJSONObject(0)) },
        { it.getJSONObject("areas").getJSONArray("notes").getJSONObject(0).put("size", "7") }, { it.put("extra", true) }
    )) {
        val fd = retirementPage(census().also(damage))
        refusal("PROTOCOL") { githubClient.plainGitHubCensus(ghDestination) }
        yes(fd.closes > 0, "Malformed census is refused whole and its descriptor is closed")
    }
    fun publication() = JSONObject().put("id", batch).put("place", ghPlace).put("expectedHead", ghHead)
        .put("commit", "4".repeat(40)).put("tree", "5".repeat(40)).put("receipts", JSONArray()
            .put(JSONObject().put("id", members[0]).put("rev", "3".repeat(40)).put("sha256", digests[0]))
            .put(JSONObject().put("id", members[1]).put("rev", JSONObject.NULL).put("sha256", JSONObject.NULL)))
    fun published(value: JSONObject = publication()) = JSONObject().put("jobs", JSONArray()).put("retirements", JSONArray())
        .put("publications", JSONArray().put(value))
    peer.authorizationCode = "PRO_REQUIRED"
    val beforeRecovery = peer.authorizations
    val publicationDescriptor = retirementPage(published())
    yes(githubClient.plainOutboxPage(ghDestination).getJSONArray("publications").length() == 1 && publicationDescriptor.closes > 0 &&
        peer.authorizations == beforeRecovery, "AS611_GITHUB_LOCAL_PUBLICATION_RECOVERY")
    val oldPublicationDescriptor = retirementPage(published())
    refusal("PROTOCOL") { proofClient.plainOutboxPage(ghDestination) }
    yes(oldPublicationDescriptor.closes > 0, "A peer without GitHub capability cannot return publication extensions")
    for (damage in listOf<(JSONObject) -> Unit>(
        { it.put("commit", "bad") }, { it.put("place", ghPlace + " ") }, { it.put("extra", "untrusted") },
        { it.getJSONArray("receipts").getJSONObject(1).put("sha256", digests[1]) },
        { it.getJSONArray("receipts").getJSONObject(1).put("id", members[0]) }, { it.getJSONArray("receipts").getJSONObject(0).remove("rev") }
    )) {
        val fd = retirementPage(published(publication().also(damage)))
        refusal("PROTOCOL") { githubClient.plainOutboxPage(ghDestination) }
        yes(fd.closes > 0, "AS611_GITHUB_STRICT_PUBLICATION_DESCRIPTOR")
    }
    val emptyPublicationDescriptor = retirementPage(JSONObject().put("jobs", JSONArray()).put("retirements", JSONArray()).put("publications", JSONArray()))
    refusal("PROTOCOL") { githubClient.plainOutboxPage(ghDestination) }
    yes(emptyPublicationDescriptor.closes > 0, "Absent publications preserve the legacy shape; an empty extension is not emitted")
    for (publishedBatch in listOf(batch, "d".repeat(32))) {
        val mixed = retirementPage(published(publication().put("id", publishedBatch)).put("retirements", JSONArray().put(cohort())))
        refusal("PROTOCOL") { githubClient.plainOutboxPage(ghDestination) }
        yes(mixed.closes > 0, "AS611_GITHUB_PUBLICATION_CANNOT_ALSO_BE_NEVER_DISPATCHED")
    }
    fun publicationJob() = JSONObject().put("operationId", members[0]).put("op", "put").put("area", "notes").put("name", "Note.md")
        .put("size", 7).put("sha256", digests[0]).put("ifAbsent", true).put("state", "verified")
        .put("batchId", batch).put("batchIndex", 0).put("batchSize", 2).put("dependencies", JSONArray()).put("rev", "3".repeat(40))
    val joined = retirementPage(published().put("jobs", JSONArray().put(publicationJob())))
    yes(githubClient.plainOutboxPage(ghDestination).getJSONArray("publications").length() == 1 && joined.closes > 0,
        "AS611_GITHUB_PUBLICATION_MATCHES_RETAINED_VERIFIED_JOB")
    for (damage in listOf<(JSONObject) -> Unit>(
        { it.put("state", "queued"); it.remove("rev") }, { it.put("rev", "6".repeat(40)) },
        { it.put("sha256", "7".repeat(64)) }, { it.put("batchId", "8".repeat(32)) }
    )) {
        val mixed = retirementPage(published().put("jobs", JSONArray().put(publicationJob().also(damage))))
        refusal("PROTOCOL") { githubClient.plainOutboxPage(ghDestination) }
        yes(mixed.closes > 0, "AS611_GITHUB_PUBLICATION_REFUSES_CONTRADICTORY_JOB")
    }
    fun headRefusal() = JSONObject().put("id", batch).put("place", ghPlace).put("expectedHead", ghHead)
        .put("reason", "head_changed").put("evidence", "preflight").put("operations", cohort().getJSONArray("operations"))
    fun refusedPage() = JSONObject().put("retirements", JSONArray()).put("refusals", JSONArray().put(headRefusal()))
        .put("jobs", JSONArray().put(publicationJob().apply { remove("rev"); put("state", "held"); put("code", "CONFLICT") }))
    val refusedDescriptor = retirementPage(refusedPage())
    yes(githubClient.plainOutboxPage(ghDestination).getJSONArray("refusals").length() == 1 && refusedDescriptor.closes > 0 &&
        peer.authorizations == beforeRecovery, "AS636_BINDER_WHOLE_REFUSAL_LOCAL_AFTER_PARTIAL_ACK")
    for (damage in listOf<(JSONObject) -> Unit>(
        { it.getJSONArray("refusals").getJSONObject(0).put("evidence", "timeout") },
        { it.getJSONArray("jobs").getJSONObject(0).put("batchIndex", 1) },
        { it.getJSONArray("jobs").getJSONObject(0).put("code", "UNCONFIRMED") },
        { it.getJSONArray("jobs").getJSONObject(0).put("sha256", "f".repeat(64)) },
        { it.put("jobs", JSONArray()) }, { it.put("publications", JSONArray().put(publication())) }
    )) {
        val fd = retirementPage(refusedPage().also(damage))
        refusal("PROTOCOL") { githubClient.plainOutboxPage(ghDestination) }
        yes(fd.closes > 0, "AS636_BINDER_REFUSES_CONTRADICTORY_PREFLIGHT")
    }
    val oldRefusalDescriptor = retirementPage(refusedPage())
    refusal("PROTOCOL") { proofClient.plainOutboxPage(ghDestination) }
    yes(oldRefusalDescriptor.closes > 0, "AS636_BINDER_PREFLIGHT_REQUIRES_GITHUB")
    peer.protocolMinor = SyncProtocol.MINOR; peer.capabilities = SyncProtocol.TRANSFER; peer.authorizationCode = null
    val data = "plain fixture bytes".toByteArray()
    val hash = MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it.toInt() and 255) }
    val key = "Note.md"; val destination = "a".repeat(32)
    val file = File(work, "body").apply { writeBytes(data) }
    fun descriptor() = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
    fun download(fd: ParcelFileDescriptor) = Bundle().apply {
        putBoolean("ok", true); putParcelable("file", fd); putString("rev", "r1"); putLong("size", data.size.toLong()); putString("sha256", hash)
    }
    for ((label, damage) in listOf<Pair<String, (Bundle) -> Unit>>(
        "wrong size type" to { it.putString("size", data.size.toString()) },
        "unknown field" to { it.putString("unexpected", "not an extension") },
        "refusal with descriptor" to { it.putBoolean("ok", false); it.putString("code", "ABSENT"); it.putString("reason", "untrusted") },
    )) {
        val fd = descriptor(); peer.answer = download(fd).also(damage)
        refusal("PROTOCOL") { client.plainGet(destination, "notes", key, ByteArrayOutputStream()) }
        yes(fd.closes > 0, "P4-FD-01/reply-descriptors: download $label leaked its received descriptor")
    }
    val good = descriptor(); peer.answer = download(good)
    val received = ByteArrayOutputStream()
    yes(client.plainGet(destination, "notes", key, received)?.sha256 == hash && received.toByteArray().contentEquals(data) && good.closes > 0,
        "P4-FD-01/reply-descriptors: complete verified download closes and preserves every byte")
    val failedWrite = descriptor(); peer.answer = download(failedWrite)
    val failed = try { client.plainGet(destination, "notes", key, object : OutputStream() {
        override fun write(value: Int) { throw java.io.IOException("local destination refused") }
    }); false } catch (_: java.io.IOException) { true }
    yes(failed && failedWrite.closes > 0, "P4-FD-01/reply-descriptors: a failed local write closes the received descriptor")

    fun listing(size: Any): ByteArray = JSONObject().put("files", JSONArray().put(JSONObject().put("name", key).put("rev", "r1").put("size", size))).toString().toByteArray()
    fun listed(bytes: ByteArray): ParcelFileDescriptor {
        val body = File(work, "page").apply { writeBytes(bytes) }
        val fd = ParcelFileDescriptor.open(body, ParcelFileDescriptor.MODE_READ_ONLY)
        peer.answer = Bundle().apply { putBoolean("ok", true); putParcelable("page", fd); putLong("size", bytes.size.toLong()) }
        return fd
    }
    for ((label, damage) in listOf<Pair<String, (Bundle) -> Unit>>(
        "wrong size type" to { it.putInt("size", 7) },
        "unknown field" to { it.putString("unexpected", "not an extension") },
        "refusal with descriptor" to { it.putBoolean("ok", false); it.putString("code", "FAILED"); it.putString("reason", "untrusted") },
    )) {
        val fd = listed(listing(data.size)); damage(peer.answer)
        refusal("PROTOCOL") { client.plainList(destination, "notes") }
        yes(fd.closes > 0, "P4-FD-01/reply-descriptors: listing $label leaked its received descriptor")
    }
    for (size in listOf<Any>("20", 20.5, true, -1)) {
        val fd = listed(listing(size))
        refusal(if (size is Int && size < 0) "AUTHORITY" else "PROTOCOL") { client.plainList(destination, "notes") }
        yes(fd.closes > 0, "P4-PLATFORM-01/reply-marshalling: an invalid object size leaves no descriptor")
    }
    val listed = listed(listing(data.size))
    val page = client.plainList(destination, "notes")
    yes(page.single() == RapierSyncSession.PlainRow(key, "r1", data.size.toLong()) && listed.closes > 0,
        "P4-PLATFORM-01/reply-marshalling: integer JSON sizes retain exact data")
    val originalId = BuildConfig.APPLICATION_ID
    val originalUid = Binder.uid
    val certificate = Signature("shared fixture signer across all three variants".toByteArray())
    val variants = listOf("", ".debug", ".alpha")
    try {
        for (suffix in variants) {
            val main = "app.rapier$suffix"; val companion = "app.rapier.sync$suffix"
            val context = Context().apply {
                packageName = main
                for (variant in variants) {
                    packageManager.installed["app.rapier$variant"] = PackageInfo(arrayOf(certificate))
                    packageManager.installed["app.rapier.sync$variant"] = PackageInfo(arrayOf(certificate))
                }
            }
            yes(RapierSyncLink.open(context).opened && context.launches.single().target == companion &&
                RapierSyncLink.permissionFor(main) == SyncPolicy.permissionFor(companion),
                "P4-PLATFORM-01/variant-isolation: the editor opens and requests only its paired variant")
            BuildConfig.APPLICATION_ID = companion; Binder.uid = 12001
            val service = SyncService().apply {
                packageManager.installed[companion] = PackageInfo(arrayOf(certificate))
                for (variant in variants) packageManager.installed["app.rapier$variant"] = PackageInfo(arrayOf(certificate))
            }
            val ipc = service.onBind(null) as IRapierSync
            for (caller in variants) {
                service.packageManager.uidPackages = arrayOf("app.rapier$caller")
                val accepted = try { ipc.negotiate(SyncProtocol.MAJOR, SyncProtocol.MINOR, SyncProtocol.TRANSFER.toTypedArray()).get("ok") == true }
                    catch (_: SecurityException) { false }
                yes(accepted == (caller == suffix), "P4-PLATFORM-01/variant-isolation: $companion admitted the wrong same-signer variant")
            }
        }
    } finally { BuildConfig.APPLICATION_ID = originalId; Binder.uid = originalUid }
    return JSONObject().put("checks", checks).put("cells", JSONArray(listOf("P4-FD-01/reply-descriptors", "P4-PLATFORM-01/reply-marshalling", "P4-PLATFORM-01/variant-isolation")))
}

fun main(args: Array<String>) { println(boundaryCases(File(args.single()))) }
