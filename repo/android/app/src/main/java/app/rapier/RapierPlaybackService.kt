package app.rapier

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.MediaPlayer
import android.media.PlaybackParams
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Binder
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import org.json.JSONObject
import java.io.FileInputStream

class RapierPlaybackService : Service() {
    internal inner class LocalBinder : Binder() { val service get() = this@RapierPlaybackService }
    private val binder = LocalBinder()
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var session: MediaSession
    private lateinit var audio: AudioManager
    private lateinit var focus: AudioFocusRequest
    private var player: MediaPlayer? = null
    private var pending: ((Result<JSONObject>) -> Unit)? = null
    private var prepared = false
    private var foreground = false
    private var shown = false
    private var resumeOnGain = false
    private var focusHeld = false
    private var id = ""
    private var key = ""
    private var title = ""
    private var speed = 1f
    private var ended = false
    private var failure: String? = null
    private val playing: Boolean get() = prepared && runCatching { player?.isPlaying == true }.getOrDefault(false)
    internal val listeners = mutableSetOf<(JSONObject) -> Unit>()
    private val prepareTimeout = Runnable { if (pending != null) fail(IllegalStateException("The audio file did not answer")) }
    private val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build()
    private val tick = object : Runnable {
        override fun run() { publish(); if (playing) handler.postDelayed(this, 500) }
    }
    private val noisy = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) { if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) pause() }
    }

    override fun onCreate() {
        super.onCreate()
        audio = getSystemService(AudioManager::class.java)
        focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN).setAudioAttributes(attributes)
            .setOnAudioFocusChangeListener { change ->
                when (change) {
                    AudioManager.AUDIOFOCUS_GAIN -> if (resumeOnGain) { resumeOnGain = false; runCatching { play() } }
                    AudioManager.AUDIOFOCUS_LOSS_TRANSIENT, AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                        val resume = playing; pause(abandonFocus = false); resumeOnGain = resume
                    }
                    AudioManager.AUDIOFOCUS_LOSS -> pause()
                }
            }.build()
        session = MediaSession(this, "RapierPlayback").apply {
            setCallback(object : MediaSession.Callback() {
                override fun onPlay() { runCatching { play() }.onFailure { fail(it) } }
                override fun onPause() { pause() }
                override fun onStop() { stopPlayback(); stopSelf() }
                override fun onSeekTo(pos: Long) {
                    if (prepared) {
                        runCatching { player?.let { it.seekTo(pos.coerceIn(0L, it.duration.toLong()), MediaPlayer.SEEK_CLOSEST); ended = false } }
                        publish()
                    }
                }
                override fun onRewind() { seek(-10_000) }
                override fun onFastForward() { seek(10_000) }
                override fun onSetPlaybackSpeed(value: Float) {
                    if (value.isFinite() && value in 0.25f..4f) {
                        runCatching { applySpeed(value) }
                        publish()
                    }
                }
            }, handler)
        }
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Audio", NotificationManager.IMPORTANCE_LOW))
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), RECEIVER_NOT_EXPORTED)
        else @Suppress("DEPRECATION") registerReceiver(noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY))
    }

    override fun onBind(intent: Intent): IBinder = binder

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.getStringExtra("id")?.let { it != id } == true) return START_NOT_STICKY
        when (intent?.action) {
            PLAY -> runCatching { play() }.onFailure { fail(it) }
            PAUSE -> pause()
            STOP -> { stopPlayback(); stopSelf() }
        }
        return START_NOT_STICKY
    }

    internal fun request(operation: String, args: JSONObject, reply: (Result<JSONObject>) -> Unit) {
        check(Looper.myLooper() == Looper.getMainLooper())
        try {
            if (operation == "prepare") {
                stopPlayback()
                key = args.getString("key")
                val source = NativeAudio(notesDirectory(this)).file(key)
                id = java.util.UUID.randomUUID().toString()
                title = args.optString("title").take(240).ifBlank { source.name }
                speed = 1f; ended = false; failure = null; pending = reply
                val next = MediaPlayer(); player = next
                next.setAudioAttributes(attributes)
                next.setWakeMode(applicationContext, PowerManager.PARTIAL_WAKE_LOCK)
                next.setOnPreparedListener {
                    if (player !== it) return@setOnPreparedListener
                    prepared = true; handler.removeCallbacks(prepareTimeout)
                    session.setMetadata(MediaMetadata.Builder().putString(MediaMetadata.METADATA_KEY_TITLE, title)
                        .putLong(MediaMetadata.METADATA_KEY_DURATION, it.duration.toLong()).build())
                    session.isActive = true
                    val answer = pending; pending = null; publish(); answer?.invoke(Result.success(state()))
                }
                next.setOnCompletionListener { if (player === it) { ended = true; pause() } }
                next.setOnSeekCompleteListener { if (player === it) publish() }
                next.setOnErrorListener { failed, _, _ -> if (player === failed) fail(IllegalStateException("The audio file could not be played")); true }
                FileInputStream(source).use { next.setDataSource(it.fd) }
                next.prepareAsync()
                handler.postDelayed(prepareTimeout, 15_000)
                return
            }
            if (operation != "state") require(args.getString("id") == id && id.isNotEmpty()) { "This audio session has ended" }
            when (operation) {
                "play" -> play()
                "pause" -> pause()
                "seek" -> { check(prepared); player!!.seekTo(args.getLong("position").coerceIn(0L, player!!.duration.toLong()), MediaPlayer.SEEK_CLOSEST); ended = false }
                "speed" -> { val value = args.getDouble("speed"); require(value.isFinite() && value in 0.25..4.0); applySpeed(value.toFloat()) }
                "stop" -> { stopPlayback(); stopSelf() }
                "state" -> Unit
                else -> error("Unknown playback operation")
            }
            publish(); reply(Result.success(state()))
        } catch (error: Exception) {
            if (pending === reply) { pending = null; releasePlayer() }
            reply(Result.failure(error))
        }
    }

    internal fun state(): JSONObject = JSONObject().put("id", id).put("key", key)
        .put("position", if (prepared) runCatching { player?.currentPosition ?: 0 }.getOrDefault(0) else 0)
        .put("duration", if (prepared) runCatching { player?.duration ?: 0 }.getOrDefault(0) else 0)
        .put("paused", !playing).put("ended", ended).put("speed", speed.toDouble())
        .put("error", failure ?: JSONObject.NULL)

    private fun applySpeed(target: Float = speed) {
        if (prepared) player?.let { p ->
            val wasPlaying = p.isPlaying
            p.playbackParams = PlaybackParams().allowDefaults().setSpeed(target)
            if (!wasPlaying) p.pause()
        }
        speed = target
    }
    private fun seek(delta: Long) { if (prepared) player?.let { it.seekTo((it.currentPosition + delta).coerceIn(0L, it.duration.toLong()), MediaPlayer.SEEK_CLOSEST); publish() } }
    private fun play() {
        check(prepared) { "The audio is not ready" }
        if (RapierForeground.ON && !foreground) {
            try {
                startForegroundService(Intent(this, RapierPlaybackService::class.java))
                if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
                else startForeground(NOTIFICATION, notification())
                foreground = true
            } catch (_: RuntimeException) {
                foreground = false
                shown = true
            }
        }
        if (!focusHeld) {
            focusHeld = audio.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
            if (!focusHeld) {
                if (foreground) { stopForeground(STOP_FOREGROUND_REMOVE); foreground = false }
                pause()
                error("Another app is using audio")
            }
        }
        if (!RapierForeground.ON) shown = true
        if (ended) player?.seekTo(0)
        ended = false; resumeOnGain = false
        player?.start(); applySpeed(); handler.removeCallbacks(tick); handler.post(tick)
    }
    private fun pause(abandonFocus: Boolean = true) {
        resumeOnGain = false
        if (playing) runCatching { player?.pause() }
        handler.removeCallbacks(tick)
        if (focusHeld && abandonFocus) { audio.abandonAudioFocusRequest(focus); focusHeld = false }
        if (foreground && abandonFocus) {
            stopForeground(STOP_FOREGROUND_DETACH)
            foreground = false
            shown = true
        }
        publish()
    }
    private fun fail(error: Throwable) {
        failure = error.message ?: "The audio file could not be played"
        val answer = pending; pending = null
        pause(); releasePlayer(); publish(); answer?.invoke(Result.failure(error))
    }
    private fun releasePlayer() { handler.removeCallbacks(prepareTimeout); prepared = false; player?.release(); player = null }
    private fun stopPlayback() {
        val answer = pending; pending = null
        pause(); releasePlayer(); session.isActive = false; ended = true; shown = false
        getSystemService(NotificationManager::class.java).cancel(NOTIFICATION)
        publish(); id = ""; key = ""
        answer?.invoke(Result.failure(IllegalStateException("This audio session has ended")))
    }
    private fun notification(): Notification {
        val playing = playing
        fun command(action: String, request: Int) = PendingIntent.getService(this, request,
            Intent(this, RapierPlaybackService::class.java).setAction(action).putExtra("id", id), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, CHANNEL).setSmallIcon(android.R.drawable.ic_media_play).setContentTitle(title)
            .setContentIntent(open).setVisibility(Notification.VISIBILITY_PRIVATE).setOnlyAlertOnce(true)
            .setOngoing(playing).setDeleteIntent(command(STOP, 3))
            .addAction(Notification.Action.Builder(if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play,
                if (playing) "Pause" else "Play", command(if (playing) PAUSE else PLAY, 1)).build())
            .setStyle(Notification.MediaStyle().setMediaSession(session.sessionToken).setShowActionsInCompactView(0)).build()
    }
    private fun publish() {
        if (!::session.isInitialized) return
        val value = state()
        session.setPlaybackState(PlaybackState.Builder().setActions(PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or
            PlaybackState.ACTION_STOP or PlaybackState.ACTION_SEEK_TO or PlaybackState.ACTION_REWIND or PlaybackState.ACTION_FAST_FORWARD or PlaybackState.ACTION_SET_PLAYBACK_SPEED)
            .setState(if (failure != null) PlaybackState.STATE_ERROR else if (!prepared) PlaybackState.STATE_NONE else if (value.optBoolean("paused")) PlaybackState.STATE_PAUSED else PlaybackState.STATE_PLAYING,
                value.optLong("position"), if (value.optBoolean("paused")) 0f else speed).build())
        listeners.toList().forEach { it(value) }
        if (prepared && (foreground || shown)) {
            val manager = getSystemService(NotificationManager::class.java)
            if (foreground || manager.areNotificationsEnabled()) {
                try { manager.notify(NOTIFICATION, notification()) } catch (_: SecurityException) {}
            }
        }
    }
    override fun onTimeout(startId: Int, fgsType: Int) {
        pause()
    }

    override fun onDestroy() {
        stopPlayback(); handler.removeCallbacksAndMessages(null); unregisterReceiver(noisy); session.release(); listeners.clear()
        super.onDestroy()
    }
    companion object {
        private const val CHANNEL = "rapier-playback"
        private const val NOTIFICATION = 703
        private const val PLAY = "app.rapier.playback.PLAY"
        private const val PAUSE = "app.rapier.playback.PAUSE"
        private const val STOP = "app.rapier.playback.STOP"
    }
}
