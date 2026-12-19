package app.rapier.sync

import java.io.File
import java.io.ByteArrayInputStream
import java.io.DataInputStream
import java.nio.file.Files
import org.json.JSONArray
import org.json.JSONObject

private class GitHubOutboxFixture(val root: File, durability: FileDurability = Durable.JVM,
    val remote: GitHubApiDouble = GitHubApiDouble()) {
    val marker = "1".repeat(32)
    val destinations = PlainDestinations(File(root, "places"))
    val destination = destinations.approve("github", "witness/notes", "Notes", true, true, marker)
    val custody = File(root, "outbox")
    var queue = PlainOutbox(custody, durability = durability)
    fun verbs() = PlainVerbs(destinations) {
        GitHubPlainStore(GitHubRepository("witness/notes", 12, "R_fixture", "main", 9, 7),
            "Notes", { "ghu_fixture" }, remote, "REF_fixture", marker)
    }
    val verbs = verbs()
    fun census() = verbs.gitHubCensus(destination)
    fun stage(batch: String, writes: List<GitHubJournalWrite>) {
        writes.forEachIndexed { index, write ->
            val condition = write.condition
            queue.stage(write.id, destination, write.area, write.name, write.op, write.bytes.size.toLong(),
                SyncPolicy.digest(write.bytes), condition is PlainCondition.IfAbsent, (condition as? PlainCondition.IfRev)?.rev,
                batch, index, writes.size, write.dependencies.map { PlainOutbox.Dependency(it.area, it.name, it.sha256, it.size) },
                write.bytes.inputStream()) {}
        }
    }
    fun declare(batch: String, writes: List<GitHubJournalWrite>, census: GitHubCensus = census()) {
        stage(batch, writes)
        queue.commitGitHubBatch(destination, batch, writes.map { it.id }, census.place, census.expectedHead)
    }
    fun reopen() { queue = PlainOutbox(custody) }
}

private class GitHubOutboxCut : Error("fixture process cut")
private fun githubOutboxCases(selected: Set<String>): JSONObject {
    var checks = 0
    val cells = JSONObject()
    fun yes(value: Boolean, label: String) { check(value) { label }; checks++ }
    fun cell(name: String, action: (File) -> Unit) {
        if (selected.isNotEmpty() && name !in selected) return
        val root = Files.createTempDirectory("github-outbox-").toFile()
        val before = checks
        try { action(root); cells.put(name, checks - before) } finally { root.deleteRecursively() }
    }
    val batch = "a".repeat(32)
    fun put(index: Int, name: String = "Note" + index + ".md", bytes: ByteArray = ("body" + index).toByteArray(),
        area: String = "notes", dependencies: List<GitHubDependency> = emptyList()) =
        GitHubJournalWrite(index.toString(16).padStart(32, '0'), area, name, "put", bytes, PlainCondition.IfAbsent, dependencies)
    fun retained(f: GitHubOutboxFixture, writes: List<GitHubJournalWrite>) =
        writes.all { File(f.custody, "jobs/" + it.id + "/body").readBytes().contentEquals(it.bytes) }

    cell("censusOwnsWholeIdentityAndHead") { root ->
        val f = GitHubOutboxFixture(root)
        f.remote.inject("Notes/A.md", "one".toByteArray())
        f.remote.inject("Notes/attachments/A.bin", byteArrayOf(1, 2))
        f.remote.inject("Notes/audio/A.ogg", byteArrayOf(3))
        val census = f.census()
        val expected = JSONArray().put("companion").put(f.destination).put(f.marker)
            .put(JSONArray().put("github").put("12").put("main").put("Notes").put(f.marker)).put("notes").toString()
        yes(census.place == expected && census.expectedHead == f.remote.head, "AS611_NATIVE_CENSUS_IDENTITY_HEAD")
        yes(census.areas.keys == setOf("notes", "attachments", "audio") &&
            census.areas.values.map { it.single().name } == listOf("A.md", "A.bin", "A.ogg"), "AS611_NATIVE_COMPLETE_CENSUS")
        val heads = f.remote.headRequests
        val blobs = f.remote.requests.count { it.url.contains("/git/blobs/") }
        val again = f.census()
        yes(again == census && f.remote.headRequests == heads + 1 &&
            f.remote.requests.count { it.url.contains("/git/blobs/") } == blobs, "AS611_NATIVE_QUIET_CENSUS_ONE_HEAD")
        val before = f.remote.requests.size
        val refusal = runCatching { f.verbs.requireGitHubPlace(f.destination, expected.replace("\"12\"", "\"13\"")) }.exceptionOrNull()
        yes(refusal is Refusal && refusal.code == "AUTHORITY" && f.remote.requests.size == before, "AS611_NATIVE_PLACE_CHECK_LOCAL")
    }
    cell("originalHeadSurvivesReopen") { root ->
        val f = GitHubOutboxFixture(root); val writes = listOf(put(1), put(2)); val original = f.census()
        f.declare(batch, writes, original)
        f.remote.inject("Notes/Outside.md", "outside".toByteArray())
        f.reopen()
        val result = f.queue.drain(f.verbs(), { true })
        yes(result.held == 2 && f.remote.mutationRequests == 0 && f.remote.published == 0, "AS611_NATIVE_ORIGINAL_HEAD_NO_REBASE")
        yes(f.queue.rows(f.destination).all { it.state == "held" && it.code == "CONFLICT" } && retained(f, writes), "AS611_NATIVE_STALE_HEAD_KEEPS_COHORT")
        yes(!File(f.custody, "github-attempts/" + batch).exists(), "AS611_NATIVE_STALE_HEAD_BEFORE_ATTEMPT")
        val proof = f.queue.snapshot(f.destination).refusals.single()
        yes(proof.id == batch && proof.authority.place == original.place && proof.authority.expectedHead == original.expectedHead &&
            proof.operations == writes.map { it.id to SyncPolicy.digest(it.bytes) }, "AS636_PREFLIGHT_WHOLE_ORIGINAL_MANIFEST")
        f.reopen()
        yes(f.queue.snapshot(f.destination).refusals.single() == proof && retained(f, writes), "AS636_PREFLIGHT_REOPENS_WITH_ORIGINALS")
        f.queue.acknowledge(f.destination, writes[0].id, SyncPolicy.digest(writes[0].bytes), "kept")
        f.reopen()
        yes(f.queue.snapshot(f.destination).refusals.single() == proof && retained(f, writes.drop(1)), "AS636_PREFLIGHT_PARTIAL_ACK_REPLAYS_WHOLE_PROOF")
        f.queue.acknowledge(f.destination, writes[1].id, SyncPolicy.digest(writes[1].bytes), "kept")
        yes(f.queue.snapshot(f.destination).refusals.isEmpty() && f.queue.snapshot(f.destination).rows.isEmpty(), "AS636_PREFLIGHT_ALL_ACKED")
    }
    cell("preflightRecordRecoversWholeCohortAfterCut") { root ->
        var armed = false
        val disk = FileDurability { dir ->
            Durable.JVM.syncDirectory(dir)
            if (armed && dir.name == "github-results") { armed = false; throw GitHubOutboxCut() }
        }
        val f = GitHubOutboxFixture(root, disk); val writes = listOf(put(1), put(2)); f.declare(batch, writes)
        f.remote.inject("Notes/Outside.md", "outside".toByteArray()); armed = true
        yes(runCatching { f.queue.drain(f.verbs, { true }) }.exceptionOrNull() is GitHubOutboxCut && f.remote.mutationRequests == 0,
            "AS636_PREFLIGHT_CUT_BEFORE_FIRST_HELD_ROW")
        f.reopen(); val calls = f.remote.requests.size; val snapshot = f.queue.snapshot(f.destination)
        yes(snapshot.rows.all { it.state == "held" && it.code == "CONFLICT" } && snapshot.refusals.single().operations ==
            writes.map { it.id to SyncPolicy.digest(it.bytes) } && retained(f, writes), "AS636_PREFLIGHT_CUT_RESTORES_WHOLE_COHORT")
        f.queue.drain(f.verbs(), { true })
        yes(f.remote.requests.size == calls, "AS636_PREFLIGHT_CUT_NO_REDISPATCH")
    }
    cell("sameHeadFileConflictGrantsNoWholeRefusal") { root ->
        val f = GitHubOutboxFixture(root); val writes = listOf(put(1), put(2))
        f.remote.inject("Notes/Note1.md", "already here".toByteArray()); f.declare(batch, writes)
        val result = f.queue.drain(f.verbs, { true })
        yes(result.held == 2 && f.remote.mutationRequests == 0 && retained(f, writes) && f.queue.snapshot(f.destination).refusals.isEmpty(),
            "AS636_MATCHING_HEAD_FILE_CONFLICT_HAS_NO_PREFLIGHT_PROOF")
    }
    cell("changedMarkerRefusesBeforeCohortFence") { root ->
        val f = GitHubOutboxFixture(root); val writes = listOf(put(1), put(2)); f.declare(batch, writes)
        val changeAt = f.remote.headRequests + 2
        f.remote.onHead = { if (it == changeAt) f.remote.inject("Notes/.rapier-sync", ("2".repeat(32) + "\n").toByteArray()) }
        val result = f.queue.drain(f.verbs, { true })
        yes(result.held == 2 && f.remote.mutationRequests == 0 && !File(f.custody, "github-attempts/" + batch).exists() &&
            writes.none { File(f.custody, "jobs/" + it.id + "/attempt").exists() }, "AS611_NATIVE_FRESH_MARKER_BEFORE_ATTEMPT")
        yes(retained(f, writes) && f.queue.snapshot(f.destination).publications.isEmpty() && f.queue.snapshot(f.destination).refusals.isEmpty(), "AS611_NATIVE_CHANGED_MARKER_KEEPS_COHORT")
    }
    cell("atomicCommitFencesEveryMemberAndBindsReceipt") { root ->
        val f = GitHubOutboxFixture(root); val picture = byteArrayOf(0, 1, -1, 13, 10)
        val old = "retained remove".toByteArray(); f.remote.inject("Notes/Old.md", old)
        val media = put(2, "Picture.bin", picture, "attachments")
        val writes = listOf(put(1, "With-picture.md", "![p](Picture.bin)".toByteArray(), dependencies =
            listOf(GitHubDependency("attachments", "Picture.bin", SyncPolicy.digest(picture), picture.size.toLong()))),
            media, GitHubJournalWrite("3".padStart(32, '0'), "notes", "Old.md", "remove", old,
                PlainCondition.IfRev(GitHubApiDouble.objectId("blob", old))))
        val original = f.census(); f.declare(batch, writes, original)
        var completeFence = false; var noReceiptBeforeProof = false
        f.remote.onMutation = {
            completeFence = it == 1 && File(f.custody, "github-attempts/" + batch).isFile &&
                writes.all { write -> File(f.custody, "jobs/" + write.id + "/attempt").isFile }
            noReceiptBeforeProof = f.queue.snapshot(f.destination).rows.all { row -> row.state == "queued" } &&
                f.queue.snapshot(f.destination).publications.isEmpty()
        }
        val result = f.queue.drain(f.verbs, { true }, maxFiles = 1)
        yes(completeFence, "AS611_NATIVE_ALL_FENCES_BEFORE_CAS")
        yes(noReceiptBeforeProof, "AS611_NATIVE_NO_RECEIPT_BEFORE_PROOF")
        val publication = f.queue.snapshot(f.destination).publications.single()
        yes(result.verified == 3 && f.remote.published == 1 && f.remote.mutationRequests == 1, "AS611_NATIVE_ONE_COMPLETE_COHORT_CAS")
        yes(publication.id == batch && publication.place == original.place && publication.expectedHead == original.expectedHead &&
            publication.commit == f.remote.head && publication.tree == f.remote.commits.getValue(f.remote.head).tree,
            "AS611_NATIVE_EXACT_PUBLICATION_ENVELOPE")
        yes(publication.receipts.map { it.id } == writes.map { it.id } &&
            publication.receipts.last().rev == null && publication.receipts.last().sha256 == null &&
            f.remote.file("Notes/Old.md") == null && f.remote.file("Notes/attachments/Picture.bin")!!.contentEquals(picture),
            "AS611_NATIVE_EXACT_BYTES_AND_REMOVE")
        f.queue.acknowledge(f.destination, writes.first().id, SyncPolicy.digest(writes.first().bytes), "verified")
        yes(f.queue.snapshot(f.destination).publications.single() == publication && retained(f, writes.drop(1)),
            "AS611_NATIVE_PARTIAL_ACK_KEEPS_WHOLE_PROOF")
        writes.drop(1).forEach { f.queue.acknowledge(f.destination, it.id, SyncPolicy.digest(it.bytes), "verified") }
        yes(f.queue.snapshot(f.destination).publications.isEmpty() && f.queue.snapshot(f.destination).rows.isEmpty(),
            "AS611_NATIVE_WHOLE_ACK_SETTLES_PROOF")
    }
    cell("cutDuringMemberFenceKeepsWholeCohortUnknown") { root ->
        var armed = false; var cut = false
        val second = 2.toString(16).padStart(32, '0')
        val disk = FileDurability { dir ->
            Durable.JVM.syncDirectory(dir)
            if (armed && !cut && dir.name == second && File(dir, "attempt").isFile) { cut = true; throw GitHubOutboxCut() }
        }
        val f = GitHubOutboxFixture(root, disk); val writes = listOf(put(1), put(2), put(3))
        f.declare(batch, writes); armed = true
        yes(runCatching { f.queue.drain(f.verbs, { true }) }.exceptionOrNull() is GitHubOutboxCut &&
            f.remote.mutationRequests == 0, "AS611_NATIVE_PARTIAL_FENCE_NO_MUTATION")
        f.reopen(); val result = f.queue.drain(f.verbs(), { true })
        yes(result.held == 3 && f.remote.mutationRequests == 0 && retained(f, writes) && f.queue.snapshot(f.destination).refusals.isEmpty(), "AS611_NATIVE_PARTIAL_FENCE_NO_REPLAY")
        f.remote.inject("Other.md", "change".toByteArray())
        val census = f.census(); val calls = f.remote.requests.size
        f.queue.recoverGitHub(f.verbs(), f.destination, census) {}
        yes(f.remote.requests.size == calls && f.queue.snapshot(f.destination).publications.isEmpty(), "AS636_PARTLY_FENCED_BATCH_HAS_NO_READBACK_AUTHORITY")
        yes(!f.queue.retireUnsentBatch(f.destination, batch, writes.map { it.id }, writes.map { SyncPolicy.digest(it.bytes) }),
            "AS611_NATIVE_COMPLETE_ATTEMPT_FENCES_RETIREMENT")
    }
    cell("completeAttemptAloneSurvivesCut") { root ->
        var armed = false; var cut = false
        val disk = FileDurability { dir ->
            Durable.JVM.syncDirectory(dir)
            if (armed && !cut && dir.name == "github-attempts") { cut = true; throw GitHubOutboxCut() }
        }
        val f = GitHubOutboxFixture(root, disk); val writes = listOf(put(1), put(2)); f.declare(batch, writes); armed = true
        yes(runCatching { f.queue.drain(f.verbs, { true }) }.exceptionOrNull() is GitHubOutboxCut &&
            writes.none { File(f.custody, "jobs/" + it.id + "/attempt").exists() }, "AS611_NATIVE_CUT_BEFORE_MEMBER_FENCES")
        f.reopen(); val result = f.queue.drain(f.verbs(), { true })
        yes(result.held == 2 && f.remote.mutationRequests == 0 && retained(f, writes) && f.queue.snapshot(f.destination).refusals.isEmpty(), "AS611_NATIVE_GLOBAL_FENCE_ALONE_BLOCKS_REPLAY")
    }
    cell("lostReplyKeepsOriginalBatchWithoutRetry") { root ->
        val f = GitHubOutboxFixture(root); val writes = listOf(put(1), put(2)); f.declare(batch, writes)
        f.remote.loseReply = true; val first = f.queue.drain(f.verbs, { true })
        yes(first.held == 2 && f.remote.published == 1 && retained(f, writes), "AS611_NATIVE_UNKNOWN_REPLY_KEEPS_ORIGINALS")
        f.reopen(); val calls = f.remote.requests.size
        f.queue.drain(f.verbs(), { true })
        yes(f.remote.requests.size == calls && f.remote.published == 1 && f.queue.snapshot(f.destination).publications.isEmpty() &&
            f.queue.rows(f.destination).all { it.state == "held" && it.code == "UNCONFIRMED" } && f.queue.snapshot(f.destination).refusals.isEmpty(), "AS611_NATIVE_UNKNOWN_REPLY_NO_HEAD_OR_REPLAY")
    }
    cell("foregroundRecoversTheOriginalReachableCommit") { root ->
        val f = GitHubOutboxFixture(root); val writes = listOf(put(1), put(2)); val original = f.census()
        f.declare(batch, writes, original); f.remote.loseReply = true; f.queue.drain(f.verbs, { true })
        val accepted = f.remote.head; val commits = f.remote.published
        f.remote.inject("Other/After.md", "peer edit".toByteArray()); val newest = f.remote.head
        f.reopen(); f.queue.recoverGitHub(f.verbs(), f.destination, f.census()) {}
        val settled = f.queue.snapshot(f.destination); val receipt = settled.publications.single()
        yes(receipt.commit == accepted && receipt.expectedHead == original.expectedHead && receipt.tree == f.remote.commits.getValue(accepted).tree &&
            receipt.receipts.map { it.id } == writes.map { it.id }, "AS636_LOST_REPLY_PROVES_ORIGINAL_COMMIT")
        yes(settled.rows.all { it.state == "verified" && it.code == null } && retained(f, writes) &&
            f.remote.head == newest && f.remote.published == commits && f.remote.mutationRequests == 1, "AS636_LOST_REPLY_DESCENDANT_READ_ONLY")
        f.reopen(); yes(f.queue.snapshot(f.destination).publications.single() == receipt, "AS636_LOST_REPLY_PROOF_DURABLE")
    }
    cell("similarTreeOrWrongAncestryCannotSettleLostReply") { root ->
        val f = GitHubOutboxFixture(root); val writes = listOf(put(1), put(2)); val original = f.census()
        f.declare(batch, writes, original); f.remote.loseReply = true; f.queue.drain(f.verbs, { true })
        val accepted = f.remote.head; val exact = f.remote.commits.getValue(accepted); val tag = exact.message
        val originalFiles = f.remote.commits.getValue(original.expectedHead).files
        val foreignParent = f.remote.save(originalFiles, original.expectedHead)
        val others = listOf(
            f.remote.save(exact.files, original.expectedHead, "Same bytes from another client"),
            f.remote.save(exact.files, foreignParent, tag),
            f.remote.save(exact.files + ("Outside.md" to GitHubApiDouble.Leaf("another change".toByteArray())), original.expectedHead, tag),
            f.remote.save(exact.files - "Notes/Note2.md", original.expectedHead, tag),
            original.expectedHead)
        for (other in others) {
            f.remote.head = other; f.reopen()
            f.queue.recoverGitHub(f.verbs(), f.destination, f.census()) {}
            val snapshot = f.queue.snapshot(f.destination)
            yes(snapshot.publications.isEmpty() && snapshot.rows.all { it.state == "held" && it.code == "UNCONFIRMED" } &&
                retained(f, writes) && f.remote.mutationRequests == 1, "AS636_LOST_REPLY_REFUSES_FOREIGN_COMMIT")
        }
        f.remote.head = accepted
        f.queue.recoverGitHub(f.verbs(), f.destination, f.census()) {}
        yes(f.queue.snapshot(f.destination).publications.single().commit == accepted, "AS636_LOST_REPLY_CAN_RECOVER_LATER")
    }
    cell("interruptionAfterReadbackRecoversPreviouslyHeldReceipts") { root ->
        var armed = false
        val disk = FileDurability { dir ->
            Durable.JVM.syncDirectory(dir)
            if (armed && dir.name == "github-results") { armed = false; throw GitHubOutboxCut() }
        }
        val f = GitHubOutboxFixture(root, disk); val writes = listOf(put(1), put(2))
        f.declare(batch, writes); f.remote.loseReply = true; f.queue.drain(f.verbs, { true })
        val published = f.remote.head; val census = f.census(); armed = true
        yes(runCatching { f.queue.recoverGitHub(f.verbs(), f.destination, census) {} }.exceptionOrNull() is GitHubOutboxCut,
            "AS636_LOST_REPLY_CUT_AFTER_DURABLE_HISTORY_PROOF")
        f.reopen(); val snapshot = f.queue.snapshot(f.destination)
        yes(snapshot.publications.single().commit == published && snapshot.rows.all { it.state == "verified" && it.code == null } &&
            f.remote.mutationRequests == 1 && retained(f, writes), "AS636_LOST_REPLY_REOPEN_AFTER_PROOF")
    }
    cell("completeProofRecoversEveryReceiptAfterCut") { root ->
        var armed = false; var cut = false
        val disk = FileDurability { dir ->
            Durable.JVM.syncDirectory(dir)
            if (armed && !cut && dir.name == "github-results") { cut = true; throw GitHubOutboxCut() }
        }
        val f = GitHubOutboxFixture(root, disk); val writes = listOf(put(1), put(2)); f.declare(batch, writes); armed = true
        yes(runCatching { f.queue.drain(f.verbs, { true }) }.exceptionOrNull() is GitHubOutboxCut && f.remote.published == 1,
            "AS611_NATIVE_CUT_AFTER_COMPLETE_TREE_PROOF")
        f.reopen(); val calls = f.remote.requests.size; val snapshot = f.queue.snapshot(f.destination)
        yes(snapshot.rows.size == 2 && snapshot.rows.all { it.state == "verified" } &&
            snapshot.publications.single().receipts.size == 2 && retained(f, writes), "AS611_NATIVE_PROOF_RECOVERS_ALL_RECEIPTS")
        f.queue.drain(f.verbs(), { true })
        yes(f.remote.requests.size == calls && f.remote.published == 1, "AS611_NATIVE_RECOVERED_PROOF_NO_IO")
    }
    cell("incompleteReturnedTreeGrantsNoReceipt") { root ->
        val f = GitHubOutboxFixture(root); val writes = listOf(put(1), put(2)); f.declare(batch, writes)
        f.remote.omitCommittedPath = "Notes/Note2.md"
        val result = f.queue.drain(f.verbs, { true })
        yes(result.held == 2 && f.remote.published == 1 && f.queue.snapshot(f.destination).publications.isEmpty() &&
            f.queue.rows(f.destination).all { it.state == "held" } && retained(f, writes) && f.queue.snapshot(f.destination).refusals.isEmpty(), "AS611_NATIVE_TREE_PROOF_BEFORE_ANY_RECEIPT")
    }
    cell("immutableAuthorityAndMissingPinRefuse") { root ->
        val f = GitHubOutboxFixture(root); val writes = listOf(put(1)); val census = f.census(); f.declare(batch, writes, census)
        val calls = f.remote.requests.size
        val changed = runCatching { f.queue.commitGitHubBatch(f.destination, batch, writes.map { it.id }, census.place, "0".repeat(40)) }.exceptionOrNull()
        yes(changed is Refusal && changed.code == "CONFLICT" && f.remote.requests.size == calls, "AS611_NATIVE_HEAD_IMMUTABLE_AT_ADMISSION")
        val other = GitHubOutboxFixture(File(root, "missing")); other.stage(batch, writes)
        other.queue.commitBatch(other.destination, batch, writes.map { it.id })
        val result = other.queue.drain(other.verbs, { true })
        yes(result.held == 1 && other.remote.requests.isEmpty() && retained(other, writes), "AS611_NATIVE_MISSING_HEAD_FAILS_BEFORE_IO")
    }
    cell("nonGitHubFormatOnePreservesRetirementProof") { root ->
        val destination = "d".repeat(32); val writes = listOf(put(1), put(2)); val custody = File(root, "outbox")
        val original = PlainOutbox(custody)
        writes.forEachIndexed { index, write ->
            original.stage(write.id, destination, write.area, write.name, write.op, write.bytes.size.toLong(), SyncPolicy.digest(write.bytes),
                true, null, batch, index, writes.size, emptyList(), write.bytes.inputStream()) {}
        }
        original.commitBatch(destination, batch, writes.map { it.id })
        val file = File(custody, "batches/" + batch); val exact = file.readBytes()
        yes(DataInputStream(ByteArrayInputStream(exact)).use { it.readInt() } == 1, "AS611_NATIVE_NON_GITHUB_FORMAT_ONE")
        val reopened = PlainOutbox(custody)
        yes(reopened.rows(destination).size == 2 && file.readBytes().contentEquals(exact), "AS611_NATIVE_FORMAT_ONE_REOPEN_EXACT_BYTES")
        yes(reopened.retireUnsentBatch(destination, batch, writes.map { it.id }, writes.map { SyncPolicy.digest(it.bytes) }),
            "AS611_NATIVE_FORMAT_ONE_RETIREMENT_PROOF")
        val again = PlainOutbox(custody)
        yes(again.snapshot(destination).retirements.single().operations.map { it.first } == writes.map { it.id } && file.readBytes().contentEquals(exact),
            "AS611_NATIVE_FORMAT_ONE_RETIREMENT_HASH_UNCHANGED")
    }
    return JSONObject().put("checks", checks).put("cells", cells)
}

fun main(args: Array<String>) { println(githubOutboxCases(args.toSet()).toString()) }
