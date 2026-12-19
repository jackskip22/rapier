package app.rapier.sync

import android.content.Context
import android.os.Binder
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

internal object OutboxWork {
    private const val PERIODIC = "rapier-plain-outbox-periodic"
    private const val IMMEDIATE = "rapier-plain-outbox"
    private fun constraints() = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
    fun ensureScheduled(context: Context) {
        if (!BuildConfig.OUTBOX_ENABLED) return
        val token = Binder.clearCallingIdentity()
        try {
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP,
                PeriodicWorkRequestBuilder<PlainOutboxWorker>(15, TimeUnit.MINUTES).setConstraints(constraints()).build())
                .result.get(15, TimeUnit.SECONDS)
        } finally { Binder.restoreCallingIdentity(token) }
    }
    fun cancelPeriodic(context: Context, await: Boolean = true, force: Boolean = false) {
        if (!BuildConfig.OUTBOX_ENABLED || (!force && !WorkManager.isInitialized())) return
        val token = Binder.clearCallingIdentity()
        try {
            val operation = WorkManager.getInstance(context).cancelUniqueWork(PERIODIC)
            if (await) operation.result.get(15, TimeUnit.SECONDS)
        } finally { Binder.restoreCallingIdentity(token) }
    }
    fun kick(context: Context) {
        if (!BuildConfig.OUTBOX_ENABLED) return
        val token = Binder.clearCallingIdentity()
        try {
            val manager = WorkManager.getInstance(context)
            val existing = manager.getWorkInfosForUniqueWork(IMMEDIATE).get(15, TimeUnit.SECONDS)
            if (existing.any { it.state == WorkInfo.State.ENQUEUED || it.state == WorkInfo.State.BLOCKED }) return
            manager.enqueueUniqueWork(IMMEDIATE, ExistingWorkPolicy.APPEND_OR_REPLACE,
                OneTimeWorkRequestBuilder<PlainOutboxWorker>().setConstraints(constraints()).build())
                .result.get(15, TimeUnit.SECONDS)
        } finally { Binder.restoreCallingIdentity(token) }
    }
    fun kickAfterReset(context: Context, now: Long = System.currentTimeMillis()) {
        if (!BuildConfig.OUTBOX_ENABLED) return
        val token = Binder.clearCallingIdentity()
        try {
            val wait = (now / 86_400_000L + 1) * 86_400_000L - now + 60_000L
            WorkManager.getInstance(context).enqueueUniqueWork(IMMEDIATE, ExistingWorkPolicy.APPEND_OR_REPLACE,
                OneTimeWorkRequestBuilder<PlainOutboxWorker>().setConstraints(constraints()).setInitialDelay(wait, TimeUnit.MILLISECONDS).build())
                .result.get(15, TimeUnit.SECONDS)
        } finally { Binder.restoreCallingIdentity(token) }
    }
    fun syncQueue(context: Context, outbox: PlainOutbox, schedulePeriodic: Boolean = false) {
        if (outbox.hasWork()) {
            if (schedulePeriodic) ensureScheduled(context)
            kick(context)
        } else cancelPeriodic(context, force = outbox.hasHistory())
    }
}

class PlainOutboxWorker(context: Context, parameters: WorkerParameters) : Worker(context, parameters) {
    override fun doWork(): Result {
        if (!BuildConfig.OUTBOX_ENABLED || isStopped) return Result.success()
        return try {
            BackgroundEntitlement(applicationContext).use { grant ->
                if (!grant.entitled()) return Result.success()
                val runtime = SyncService.installIfAbsent { assembleBackground(applicationContext) }
                var begun = false
                while (!isStopped) {
                    if (!runtime.gate.tryAcquire(30, TimeUnit.SECONDS)) return Result.retry()
                    val (result, remaining) = try {
                        val outbox = runtime.outbox ?: run {
                            OutboxWork.cancelPeriodic(applicationContext, await = false)
                            return Result.success()
                        }
                        if (!outbox.hasWork()) {
                            OutboxWork.cancelPeriodic(applicationContext, await = false)
                            return Result.success()
                        }
                        if (!begun) { runtime.plain.beginPoll(); begun = true }
                        val drained = outbox.drain(runtime.plain, grant::entitled, maxFiles = 1) { isStopped }
                        drained to outbox.hasWork()
                    } finally { runtime.gate.release() }
                    if (result.retry) return Result.retry()
                    if (result.daily) { OutboxWork.cancelPeriodic(applicationContext, await = false); OutboxWork.kickAfterReset(applicationContext); return Result.success() }
                    if (!remaining || result.verified + result.held == 0) {
                        OutboxWork.cancelPeriodic(applicationContext, await = false)
                        return Result.success()
                    }
                }
                Result.success()
            }
        } catch (error: Refusal) {
            if (error.code in setOf("PRO_REQUIRED", "PAUSED", "CAPABILITY")) Result.success() else Result.retry()
        } catch (_: Exception) { Result.retry() }
    }
}
