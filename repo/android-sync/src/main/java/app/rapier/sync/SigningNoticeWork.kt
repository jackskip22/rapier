package app.rapier.sync

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Binder
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit

internal object SigningNoticeWork {
    private const val PERIODIC = "rapier-signing-notice-periodic"
    fun sync(context: Context, store: SigningNoticeStore) {
        val token = Binder.clearCallingIdentity()
        try {
            val manager = WorkManager.getInstance(context)
            if (store.list().isEmpty()) manager.cancelUniqueWork(PERIODIC).result.get(15, TimeUnit.SECONDS)
            else manager.enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP,
                PeriodicWorkRequestBuilder<SigningNoticeWorker>(15, TimeUnit.MINUTES)
                    .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()).build())
                .result.get(15, TimeUnit.SECONDS)
        } finally { Binder.restoreCallingIdentity(token) }
    }
}

internal object SigningNoticeNotice {
    const val CHANNEL = "signing-notice"
    fun post(context: Context, link: PendingSigning): Boolean {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return false
        if (!manager.areNotificationsEnabled()) return false
        if (manager.getNotificationChannel(CHANNEL) == null) manager.createNotificationChannel(NotificationChannel(CHANNEL, "Signed documents", NotificationManager.IMPORTANCE_DEFAULT))
        val open = context.packageManager.getLaunchIntentForPackage(SyncPolicy.mainPackageFor(context.packageName))?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val tap = open?.let { PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE) }
        val name = link.filename.ifBlank { "Your document" }
        val notification = android.app.Notification.Builder(context, CHANNEL).setSmallIcon(R.drawable.ic_stat_signing)
            .setContentTitle("Signed").setContentText(name + " was signed").setContentIntent(tap).setAutoCancel(true).build()
        manager.notify(link.id.hashCode(), notification)
        return true
    }
}

class SigningNoticeWorker(context: Context, parameters: WorkerParameters) : Worker(context, parameters) {
    override fun doWork(): Result {
        val store = SigningNoticeStore.open(applicationContext)
        return try {
            if (!BackgroundEntitlement(applicationContext).use { it.entitled() }) return Result.success()
            val signed = SigningNoticeCheck.run(store, System.currentTimeMillis(), ::ask)
            for (link in signed) if (SigningNoticeNotice.post(applicationContext, link)) store.markNotified(link.id)
            SigningNoticeWork.sync(applicationContext, store)
            Result.success()
        } catch (_: Exception) { Result.retry() }
    }
    private fun ask(url: String, token: String): SigningAnswer? {
        if (!url.startsWith("https://")) return null
        val connection = URL(url).openConnection() as HttpURLConnection
        return try {
            connection.instanceFollowRedirects = false; connection.connectTimeout = 15_000; connection.readTimeout = 20_000
            connection.setRequestProperty("X-Rapier-Sender", token)
            val status = connection.responseCode
            val body = if (status in 200..299) connection.inputStream.use { it.readNBytes(65_536).toString(Charsets.UTF_8) } else null
            SigningAnswer(status, body)
        } catch (_: java.io.IOException) { null } finally { connection.disconnect() }
    }
}
