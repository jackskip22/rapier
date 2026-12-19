package app.rapier.sync

import android.app.Application
import android.content.Context
import androidx.work.Configuration
import androidx.work.ListenableWorker
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import androidx.work.impl.WorkManagerImpl
import androidx.work.impl.utils.futures.SettableFuture
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import com.google.common.util.concurrent.ListenableFuture
import java.util.UUID
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = Application::class)
class OutboxSaveDuringSyncTest {
    private val context: Context get() = RuntimeEnvironment.getApplication()
    private var initialized = false
    private val completions = mutableMapOf<UUID, SettableFuture<ListenableWorker.Result>>()

    private fun scheduler(): WorkManager {
        val factory = object : WorkerFactory() {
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

    private fun WorkManager.rows(name: String) = getWorkInfosForUniqueWork(name).get(5, TimeUnit.SECONDS)
    private fun WorkManager.row(id: UUID) = getWorkInfoById(id).get(5, TimeUnit.SECONDS)!!

    @After fun close() {
        if (initialized) {
            WorkManager.getInstance(context).cancelAllWork().result.get(5, TimeUnit.SECONDS)
            WorkManagerTestInitHelper.closeWorkDatabase()
        }
        WorkManagerImpl.setDelegate(null)
    }

    @Test fun repeatedKicksDuringActiveWorkerCoalesceIntoSingleFollowUpWake() {
        assumeTrue(BuildConfig.OUTBOX_ENABLED)
        val manager = scheduler()
        val driver = WorkManagerTestInitHelper.getTestDriver(context)!!

        OutboxWork.kick(context)
        val first = manager.rows("rapier-plain-outbox").single()
        driver.setAllConstraintsMet(first.id)
        assertEquals(WorkInfo.State.RUNNING, manager.row(first.id).state)

        repeat(12) { OutboxWork.kick(context) }

        val activeChain = manager.rows("rapier-plain-outbox")
        assertEquals(2, activeChain.size)
        val second = activeChain.single { it.id != first.id }
        assertEquals(WorkInfo.State.BLOCKED, second.state)

        assertTrue(completions.getValue(first.id).set(ListenableWorker.Result.success()))
        assertEquals(WorkInfo.State.SUCCEEDED, manager.row(first.id).state)
        assertEquals(WorkInfo.State.ENQUEUED, manager.row(second.id).state)

        driver.setAllConstraintsMet(second.id)
        assertEquals(WorkInfo.State.RUNNING, manager.row(second.id).state)
        assertTrue(completions.getValue(second.id).set(ListenableWorker.Result.success()))
        assertEquals(WorkInfo.State.SUCCEEDED, manager.row(second.id).state)
        assertEquals(2, completions.size)
    }

    @Test fun repeatedKicksWhileEnqueuedBeforeStartKeepSingleUnstartedWorker() {
        assumeTrue(BuildConfig.OUTBOX_ENABLED)
        val manager = scheduler()

        repeat(8) { OutboxWork.kick(context) }

        val queued = manager.rows("rapier-plain-outbox")
        assertEquals(1, queued.size)
        assertEquals(WorkInfo.State.ENQUEUED, queued.single().state)
    }
}
