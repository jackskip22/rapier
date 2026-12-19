package app.rapier.sync

import android.app.Application
import android.content.Context
import androidx.work.Configuration
import androidx.work.ListenableWorker
import androidx.work.NetworkType
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import androidx.work.impl.WorkManagerImpl
import androidx.work.impl.utils.futures.SettableFuture
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import com.google.common.util.concurrent.ListenableFuture
import java.io.File
import java.nio.file.Files
import java.util.UUID
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.*
import org.junit.Assume.assumeFalse
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = Application::class)
class OutboxSchedulingTest {
    private val context: Context get() = RuntimeEnvironment.getApplication()
    private var initialized = false
    private val completions = mutableMapOf<UUID, SettableFuture<ListenableWorker.Result>>()

    private fun scheduler(workerFactory: WorkerFactory? = null): WorkManager {
        val factory = workerFactory ?: object : WorkerFactory() {
            override fun createWorker(appContext: Context, workerClassName: String, workerParameters: WorkerParameters): ListenableWorker {
                assertEquals(PlainOutboxWorker::class.java.name, workerClassName)
                return object : ListenableWorker(appContext, workerParameters) {
                    override fun startWork(): ListenableFuture<Result> = SettableFuture.create<Result>().also { completions[id] = it }
                }
            }
        }
        val synchronous = SynchronousExecutor()
        val configuration = Configuration.Builder().setExecutor(synchronous).setTaskExecutor(synchronous)
            .setWorkerFactory(factory).build()
        WorkManagerTestInitHelper.initializeTestWorkManager(context, configuration)
        initialized = true
        return WorkManager.getInstance(context)
    }
    private fun realScheduler(): WorkManager = scheduler(object : WorkerFactory() {
        override fun createWorker(appContext: Context, workerClassName: String, workerParameters: WorkerParameters): ListenableWorker {
            assertEquals(PlainOutboxWorker::class.java.name, workerClassName)
            return PlainOutboxWorker(appContext, workerParameters)
        }
    })
    private fun WorkManager.rows(name: String) = getWorkInfosForUniqueWork(name).get(5, TimeUnit.SECONDS)
    private fun WorkManager.row(id: UUID) = getWorkInfoById(id).get(5, TimeUnit.SECONDS)!!

    @After fun close() {
        if (initialized) {
            WorkManager.getInstance(context).cancelAllWork().result.get(5, TimeUnit.SECONDS)
            WorkManagerTestInitHelper.closeWorkDatabase()
        }
        WorkManagerImpl.setDelegate(null)
    }

    @Test fun ordinaryBuildDoesNotEvenInitializeWorkManager() {
        assumeFalse(BuildConfig.OUTBOX_ENABLED)
        assertThrows(IllegalStateException::class.java) { WorkManager.getInstance(context) }
        OutboxWork.ensureScheduled(context)
        OutboxWork.cancelPeriodic(context, force = true)
        OutboxWork.kick(context)
        assertThrows(IllegalStateException::class.java) { WorkManager.getInstance(context) }
    }

    @Test fun qualificationKeepsOneConnectedPeriodicSafetyWake() {
        assumeTrue(BuildConfig.OUTBOX_ENABLED)
        val manager = scheduler()
        OutboxWork.ensureScheduled(context)
        val first = manager.rows("rapier-plain-outbox-periodic").single()
        assertEquals(WorkInfo.State.ENQUEUED, first.state)
        assertEquals(NetworkType.CONNECTED, first.constraints.requiredNetworkType)
        assertEquals(TimeUnit.MINUTES.toMillis(15), first.periodicityInfo!!.repeatIntervalMillis)
        assertEquals(PlainOutboxWorker::class.java.name, first.workerClassName)
        OutboxWork.ensureScheduled(context)
        assertEquals(first.id, manager.rows("rapier-plain-outbox-periodic").single().id)
        assertTrue("No worker starts before connectivity is admitted", completions.isEmpty())
    }

    @Test fun qualificationQueuesAnotherWakeWhileThePreviousWorkerIsRunning() {
        assumeTrue(BuildConfig.OUTBOX_ENABLED)
        val manager = scheduler()
        val driver = WorkManagerTestInitHelper.getTestDriver(context)!!
        OutboxWork.kick(context)
        val first = manager.rows("rapier-plain-outbox").single()
        assertEquals(NetworkType.CONNECTED, first.constraints.requiredNetworkType)
        assertEquals(WorkInfo.State.ENQUEUED, first.state)
        assertNull(first.periodicityInfo)
        driver.setAllConstraintsMet(first.id)
        assertEquals(WorkInfo.State.RUNNING, manager.row(first.id).state)
        OutboxWork.kick(context)
        val second = manager.rows("rapier-plain-outbox").single { it.id != first.id }
        assertEquals(NetworkType.CONNECTED, second.constraints.requiredNetworkType)
        assertEquals(WorkInfo.State.BLOCKED, second.state)
        assertTrue(completions.getValue(first.id).set(ListenableWorker.Result.success()))
        assertEquals(WorkInfo.State.SUCCEEDED, manager.row(first.id).state)
        assertEquals(WorkInfo.State.ENQUEUED, manager.row(second.id).state)
        driver.setAllConstraintsMet(second.id)
        assertEquals(WorkInfo.State.RUNNING, manager.row(second.id).state)
        assertTrue(completions.getValue(second.id).set(ListenableWorker.Result.success()))
        assertEquals(WorkInfo.State.SUCCEEDED, manager.row(second.id).state)
    }

    @Test fun periodicWakeCancelsWhenOutboxEmptiesAndReschedulesUniqueWork() {
        assumeTrue(BuildConfig.OUTBOX_ENABLED)
        SetupProFixture().apply { granted = true }
        val root = Files.createTempDirectory("rapier-outbox-schedule-").toFile()
        try {
            val places = PlainDestinations(File(root, "places"))
            val destination = places.approve("webdav", "fixture", "Notes", true, true, "a".repeat(32))
            val remote = HashMap<String, PlainRead>()
            val store = object : PlainStore {
                override fun markers() = listOf(PlainRead(("a".repeat(32) + "\n").toByteArray(), "marker"))
                override fun markerRows() = listOf(PlainFile(SyncProtocol.PLAIN_MARKER, "marker", 33))
                override fun list(area: String) = emptyList<PlainFile>()
                override fun get(area: String, name: String) = remote["$area/$name"]
                override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String {
                    beforeWrite()
                    return ("r" + (remote.size + 1)).also { remote["$area/$name"] = PlainRead(bytes.copyOf(), it) }
                }
                override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit) = error("not used")
            }
            val verbs = PlainVerbs(places) { store }
            val outbox = PlainOutbox(File(root, "outbox"))
            SyncService.installApproved(SyncService.Runtime(verbs, PlainSpool(File(root, "spool")), outbox))
            val manager = realScheduler()
            val driver = WorkManagerTestInitHelper.getTestDriver(context)!!

            val firstBody = "first note\n".toByteArray()
            outbox.enqueue("1".repeat(32), destination, "notes", "First.md", "put",
                firstBody.size.toLong(), SyncPolicy.digest(firstBody), true, null, firstBody.inputStream()) {}
            assertTrue(outbox.hasWork())
            OutboxWork.ensureScheduled(context)
            OutboxWork.ensureScheduled(context)
            assertEquals(WorkInfo.State.ENQUEUED, manager.rows("rapier-plain-outbox-periodic").single().state)

            OutboxWork.kick(context)
            val immediate = manager.rows("rapier-plain-outbox").single()
            driver.setAllConstraintsMet(immediate.id)

            assertEquals(WorkInfo.State.SUCCEEDED, manager.row(immediate.id).state)
            assertEquals("verified", outbox.rows(destination).single().state)
            assertFalse(outbox.hasWork())
            assertEquals(WorkInfo.State.CANCELLED, manager.rows("rapier-plain-outbox-periodic").single().state)

            outbox.acknowledge(destination, "1".repeat(32), SyncPolicy.digest(firstBody), "verified")
            val secondBody = "second note\n".toByteArray()
            outbox.enqueue("2".repeat(32), destination, "notes", "Second.md", "put",
                secondBody.size.toLong(), SyncPolicy.digest(secondBody), true, null, secondBody.inputStream()) {}
            assertTrue(outbox.hasWork())
            OutboxWork.ensureScheduled(context)
            val rescheduled = manager.rows("rapier-plain-outbox-periodic").single()
            assertEquals(WorkInfo.State.ENQUEUED, rescheduled.state)
            OutboxWork.ensureScheduled(context)
            assertEquals(rescheduled.id, manager.rows("rapier-plain-outbox-periodic").single().id)
        } finally {
            SyncService.disconnect()
            root.deleteRecursively()
        }
    }

    @Test fun syncQueueSkipsWakesOnIdleTransitionsAndWakesWhenRunnableWorkRemains() {
        assumeTrue(BuildConfig.OUTBOX_ENABLED)
        val root = Files.createTempDirectory("rapier-outbox-idle-").toFile()
        try {
            val destination = "b".repeat(32)
            val outbox = PlainOutbox(File(root, "outbox"))
            val manager = scheduler()

            outbox.resume(destination)
            OutboxWork.syncQueue(context, outbox, schedulePeriodic = true)
            OutboxWork.syncQueue(context, outbox)
            assertTrue(manager.rows("rapier-plain-outbox").isEmpty())
            assertTrue(manager.rows("rapier-plain-outbox-periodic").isEmpty())

            val body = "draft\n".toByteArray()
            val hash = SyncPolicy.digest(body)
            outbox.enqueue("1".repeat(32), destination, "notes", "Draft.md", "put",
                body.size.toLong(), hash, true, null, body.inputStream()) {}
            OutboxWork.ensureScheduled(context)
            assertEquals(WorkInfo.State.ENQUEUED, manager.rows("rapier-plain-outbox-periodic").single().state)
            outbox.retire(destination, "1".repeat(32), hash)
            OutboxWork.syncQueue(context, outbox)
            assertTrue(manager.rows("rapier-plain-outbox").isEmpty())
            assertEquals(WorkInfo.State.CANCELLED, manager.rows("rapier-plain-outbox-periodic").single().state)
            outbox.acknowledge(destination, "1".repeat(32), hash, "kept")
            OutboxWork.syncQueue(context, outbox)
            assertTrue(manager.rows("rapier-plain-outbox").isEmpty())

            outbox.enqueue("2".repeat(32), destination, "notes", "Queued.md", "put",
                body.size.toLong(), hash, true, null, body.inputStream()) {}
            outbox.pause()
            OutboxWork.cancelPeriodic(context, force = true)
            assertEquals(WorkInfo.State.CANCELLED, manager.rows("rapier-plain-outbox-periodic").single().state)
            outbox.resume(destination)
            OutboxWork.syncQueue(context, outbox, schedulePeriodic = true)
            assertEquals(WorkInfo.State.ENQUEUED, manager.rows("rapier-plain-outbox-periodic").single().state)
            assertEquals(WorkInfo.State.ENQUEUED, manager.rows("rapier-plain-outbox").single().state)
        } finally {
            root.deleteRecursively()
        }
    }
}
