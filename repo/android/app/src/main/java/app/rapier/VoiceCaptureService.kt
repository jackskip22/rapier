package app.rapier

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

internal const val VOICE_NOTE_ACTION = "app.rapier.action.VOICE_NOTE"

class VoiceCaptureService : Service() {
    private var wake: PowerManager.WakeLock? = null
    private var since = 0L
    private var paused = false
    private var words = ""
    private var active = false
    private var inForeground = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                active = true
                since = System.currentTimeMillis()
                paused = false
                words = ""
                if (show(promote = true)) hold()
            }
            ACTION_STATE -> {
                if (!active) return START_NOT_STICKY
                if (intent.hasExtra(EXTRA_PAUSED)) paused = intent.getBooleanExtra(EXTRA_PAUSED, false)
                if (intent.hasExtra(EXTRA_WORDS)) words = intent.getStringExtra(EXTRA_WORDS).orEmpty().takeLast(WORDS_SHOWN)
                show(promote = !inForeground)
            }
            ACTION_PAUSE, ACTION_RESUME, ACTION_STOP -> VoiceCaptureHub.action(intent.action!!.removePrefix(PREFIX))
            ACTION_END -> stopCapture()
            else -> stopCapture()
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        VoiceCaptureHub.action("stop")
        stopCapture()
    }

    override fun onDestroy() {
        active = false
        inForeground = false
        release()
        super.onDestroy()
    }

    private fun stopCapture() {
        active = false
        release()
        if (inForeground) {
            runCatching { stopForeground(STOP_FOREGROUND_REMOVE) }
            inForeground = false
        } else {
            runCatching { getSystemService(NotificationManager::class.java)?.cancel(ID) }
        }
        stopSelf()
    }

    private fun hold() {
        if (wake?.isHeld == true) return
        val power = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        wake = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "app.rapier:voice").apply { setReferenceCounted(false); acquire(WAKE_MS) }
    }

    private fun release() { try { if (wake?.isHeld == true) wake?.release() } catch (_: Throwable) {}; wake = null }

    private fun show(promote: Boolean): Boolean {
        val manager = getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(CHANNEL) == null)
            manager.createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.rapier_voice_channel), NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) })
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        fun action(name: String, label: Int) = Notification.Action.Builder(null, getString(label),
            PendingIntent.getService(this, name.hashCode(), Intent(this, VoiceCaptureService::class.java).setAction(name),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)).build()
        val notification = Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_voice)
            .setContentTitle(getString(if (paused) R.string.rapier_voice_paused else R.string.rapier_voice_recording))
            .setContentText(words.ifEmpty { null }).setStyle(Notification.BigTextStyle().bigText(words.ifEmpty { null }))
            .setContentIntent(open).setOnlyAlertOnce(true).setOngoing(true)
            .setCategory(Notification.CATEGORY_SERVICE).setVisibility(Notification.VISIBILITY_PUBLIC)
            .setShowWhen(!paused).setUsesChronometer(!paused).setWhen(if (since > 0) since else System.currentTimeMillis())
            .addAction(action(if (paused) ACTION_RESUME else ACTION_PAUSE, if (paused) R.string.rapier_voice_resume else R.string.rapier_voice_pause))
            .addAction(action(ACTION_STOP, R.string.rapier_voice_stop)).build()
        return try {
            if (promote || !inForeground) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
                else startForeground(ID, notification)
                inForeground = true
            } else {
                manager.notify(ID, notification)
            }
            true
        } catch (_: RuntimeException) {
            active = false
            inForeground = false
            release()
            stopSelf()
            false
        }
    }

    companion object {
        private const val PREFIX = "app.rapier.voice."
        const val ACTION_START = PREFIX + "start"
        const val ACTION_STATE = PREFIX + "state"
        const val ACTION_END = PREFIX + "end"
        const val ACTION_PAUSE = PREFIX + "pause"
        const val ACTION_RESUME = PREFIX + "resume"
        const val ACTION_STOP = PREFIX + "stop"
        const val EXTRA_PAUSED = "paused"
        const val EXTRA_WORDS = "words"
        private const val WORDS_SHOWN = 160
        private const val CHANNEL = "rapier_voice"
        private const val ID = 4107
        private const val WAKE_MS = 4L * 60 * 60 * 1000

        fun start(context: Context): Boolean = send(context, Intent(context, VoiceCaptureService::class.java).setAction(ACTION_START), true)
        fun state(context: Context, paused: Boolean) { send(context, Intent(context, VoiceCaptureService::class.java).setAction(ACTION_STATE).putExtra(EXTRA_PAUSED, paused), false) }
        fun words(context: Context, text: String) { send(context, Intent(context, VoiceCaptureService::class.java).setAction(ACTION_STATE).putExtra(EXTRA_WORDS, text), false) }
        fun end(context: Context) { send(context, Intent(context, VoiceCaptureService::class.java).setAction(ACTION_END), false) }

        private fun send(context: Context, intent: Intent, foreground: Boolean): Boolean = if (!RapierForeground.ON) false else try {
            if (foreground) context.startForegroundService(intent) else context.startService(intent)
            true
        } catch (_: Throwable) { false }
    }
}

internal object VoiceCaptureHub {
    @Volatile var listener: ((String) -> Unit)? = null
    fun action(name: String) {
        val to = listener ?: return
        android.os.Handler(android.os.Looper.getMainLooper()).post { to(name) }
    }
}
