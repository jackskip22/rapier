package app.rapier

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicInteger

private const val DAY = 86_400_000L
private const val FIRST_USE = 20_000L * DAY
private val DONE = ReviewEligibility.Completion.DRAWING_DONE
private val LEAVE = ReviewEligibility.Completion.SAVED_DOCUMENT_LEFT

private class DiskReviewStore(val file: File) : ReviewEligibility.Store {
    var failRead = false
    var failWrite = false
    override fun read(): String? {
        if (failRead) throw IOException("read interrupted")
        return if (file.exists()) file.readText() else null
    }
    override fun write(value: String): Boolean {
        if (failWrite) return false
        val pending = File(file.parentFile, file.name + ".pending")
        FileOutputStream(pending).use { it.write(value.toByteArray(Charsets.UTF_8)); it.fd.sync() }
        Files.move(pending.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        return true
    }
}

private class Clock(var wall: Long = FIRST_USE, var elapsed: Long = 1_000L)
private fun owner(store: ReviewEligibility.Store, clock: Clock) = ReviewEligibility(store, { clock.wall }, { clock.elapsed })
private data class History(val policy: ReviewEligibility, val store: DiskReviewStore, val clock: Clock)

private fun history(file: File, useDays: Int = 15, documents: Int = 10, age: Long = 30L * DAY): History {
    val store = DiskReviewStore(file)
    val clock = Clock()
    for (day in 0 until useDays - 1) {
        clock.wall = FIRST_USE + day * DAY
        owner(store, clock).also { policy ->
            check(policy.startSession())
            if (day == 0) repeat(documents) { check(policy.recordSavedDocument("content://work/private-document-$it.md")) }
            policy.endSession()
        }
        clock.elapsed += 80_000L
    }
    clock.wall = FIRST_USE + age
    val policy = owner(DiskReviewStore(file), clock)
    check(policy.startSession())
    clock.elapsed += 60_000L
    return History(policy, DiskReviewStore(file), clock)
}

fun main(args: Array<String>) {
    val phase = args[0]
    val directory = File(args[1])
    var checks = 0
    fun expect(value: Boolean, message: String) { check(value) { message }; checks++ }

    if (phase != "exercise") {
        val file = File(directory, "once-ever.state")
        val original = file.readBytes()
        val clock = Clock(FIRST_USE + (if (phase == "restart") 365L else 730L) * DAY)
        val policy = owner(DiskReviewStore(file), clock)
        policy.startSession()
        repeat(20) { policy.recordSavedDocument("content://new-work/$it.md") }
        clock.elapsed += 600_000L
        expect(!policy.canPrompt(DONE, true) && !policy.claimPrompt(LEAVE, true), "The persisted lifetime claim survived $phase")
        expect(file.readBytes().contentEquals(original), "Later versions and use cannot reset or replace the lifetime claim")
        val key = if (phase == "restart") "reviewPromptRestartChecks" else "reviewPromptUpdateChecks"
        println("{\"$key\":$checks}")
        return
    }

    directory.mkdirs()
    val freshClock = Clock()
    val fresh = owner(DiskReviewStore(File(directory, "fresh.state")), freshClock)
    expect(!fresh.claimPrompt(DONE, true), "No session or history permits a prompt")
    expect(fresh.startSession(), "First use is durable")
    repeat(100) { fresh.recordUse(); fresh.recordSavedDocument("content://one-document.md") }
    freshClock.wall += 31L * DAY
    freshClock.elapsed += 90_000L
    fresh.recordUse()
    expect(!fresh.canPrompt(DONE, true), "Repeated events and autosaves do not become distinct days or documents")

    val short = history(File(directory, "age.state"), age = 30L * DAY - 1L)
    expect(!short.policy.canPrompt(DONE, true), "Thirty full days must elapse")
    short.clock.wall++
    expect(short.policy.canPrompt(DONE, true), "Thirty full days plus the day/document history qualifies")

    val days = history(File(directory, "days.state"), useDays = 14)
    repeat(50) { days.policy.endSession(); days.policy.startSession() }
    days.clock.elapsed += 60_000L
    expect(!days.policy.canPrompt(DONE, true), "Fourteen separate use days remain fourteen after repeated sessions")
    days.clock.wall += DAY
    days.policy.recordUse()
    expect(days.policy.canPrompt(DONE, true), "A fifteenth separate use day is retained")

    val documents = history(File(directory, "documents.state"), documents = 9)
    repeat(100) { documents.policy.recordSavedDocument("content://work/private-document-0.md") }
    expect(!documents.policy.canPrompt(LEAVE, true), "Repeated saves do not turn nine documents into ten")
    expect(!documents.policy.recordSavedDocument(" "), "An absent document identity is not a saved document")
    val refusedStore = documents.store.also { it.failWrite = true }
    val failedSave = owner(refusedStore, documents.clock)
    failedSave.startSession()
    documents.clock.elapsed += 60_000L
    expect(!failedSave.recordSavedDocument("content://work/tenth.md"), "A failed durable counter write is reported")
    expect(!failedSave.canPrompt(LEAVE, true), "A save-counter write failure cannot satisfy eligibility")
    refusedStore.failWrite = false
    expect(failedSave.recordSavedDocument("content://work/tenth.md") && failedSave.canPrompt(LEAVE, true), "Only the successfully retained tenth identity qualifies")
    val privateRecord = documents.store.file.readText()
    expect(!privateRecord.contains("content://") && !privateRecord.contains("private-document"), "The eligibility record does not retain document names or URIs")

    val ready = history(File(directory, "once-ever.state"))
    val restarted = owner(ready.store, ready.clock)
    restarted.startSession()
    ready.clock.elapsed += 59_999L
    expect(!restarted.canPrompt(DONE, true), "Reopening starts a new first minute")
    ready.clock.elapsed++
    expect(!restarted.canPrompt(null, true) && !restarted.claimPrompt(null, true), "No completion boundary means no prompt")
    expect(!restarted.canPrompt(DONE, false) && !restarted.claimPrompt(LEAVE, false), "Active work refuses the prompt, even after a previous completion")
    expect(restarted.canPrompt(DONE, true) && restarted.canPrompt(LEAVE, true), "Preparing the flow spends no lifetime claim")
    restarted.endSession()
    expect(!restarted.claimPrompt(DONE, true), "A backgrounded session cannot launch a review")
    restarted.startSession()
    ready.clock.elapsed += 60_000L
    ready.store.failWrite = true
    expect(!restarted.claimPrompt(DONE, true), "The launch is refused unless the lifetime claim is durable")
    ready.store.failWrite = false
    val afterFailure = owner(DiskReviewStore(ready.store.file), ready.clock)
    afterFailure.startSession()
    ready.clock.elapsed += 60_000L
    expect(afterFailure.canPrompt(DONE, true), "An uncommitted attempt did not launch and can be reconsidered")
    ready.store.failRead = true
    expect(!restarted.claimPrompt(DONE, true), "A failed state read cannot be mistaken for an empty installation")
    ready.store.failRead = false
    expect(restarted.claimPrompt(DONE, true), "The lifetime claim commits before launch permission is returned")
    expect(!afterFailure.claimPrompt(LEAVE, true), "Another owner immediately sees the committed claim")

    val rollback = history(File(directory, "clock.state"))
    rollback.clock.wall += 5_000L
    rollback.policy.recordUse()
    rollback.clock.wall--
    expect(!rollback.policy.claimPrompt(DONE, true), "A backward wall clock is refused within the session")
    rollback.clock.wall += DAY
    rollback.policy.recordUse()
    rollback.clock.wall -= DAY
    val rolledRestart = owner(rollback.store, rollback.clock)
    rolledRestart.startSession()
    rollback.clock.elapsed += 60_000L
    expect(!rolledRestart.canPrompt(DONE, true), "A restart cannot turn an earlier use date into eligibility")
    val elapsed = history(File(directory, "elapsed.state"))
    elapsed.clock.elapsed = 0L
    expect(!elapsed.policy.claimPrompt(DONE, true), "A reset elapsed clock cannot satisfy the session minute")

    val corruptFile = File(directory, "corrupt.state").also { it.writeText("interrupted state") }
    val corruptClock = Clock(FIRST_USE + 365L * DAY)
    val corrupt = owner(DiskReviewStore(corruptFile), corruptClock)
    corrupt.startSession()
    corruptClock.elapsed += 60_000L
    expect(!corrupt.recordSavedDocument("document") && !corrupt.claimPrompt(DONE, true), "Uncertain persisted history refuses prompts")
    expect(corruptFile.readText() == "interrupted state", "An unreadable prior record is never reset into a new installation")

    val concurrent = history(File(directory, "concurrent.state"))
    val owners = List(2) { owner(DiskReviewStore(concurrent.store.file), concurrent.clock).also { it.startSession() } }
    concurrent.clock.elapsed += 60_000L
    val gate = CountDownLatch(1)
    val claims = AtomicInteger()
    val attempts = owners.map { policy -> Thread { gate.await(); if (policy.claimPrompt(DONE, true)) claims.incrementAndGet() }.also { it.start() } }
    gate.countDown()
    attempts.forEach { it.join() }
    expect(claims.get() == 1, "Concurrent recreated owners can grant only one launch")

    println("{\"reviewPromptChecks\":$checks}")
}
