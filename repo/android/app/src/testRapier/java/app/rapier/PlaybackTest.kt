package app.rapier

import android.app.Application
import android.app.NotificationManager
import android.media.session.MediaSession
import android.net.Uri
import android.webkit.WebResourceRequest
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import org.robolectric.shadows.ShadowMediaPlayer
import org.robolectric.util.ReflectionHelpers
import java.time.Duration

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
@LooperMode(LooperMode.Mode.PAUSED)
class PlaybackTest {
    @Test fun aNativeSessionOwnsPlaybackAndRefusesCommandsForReplacedAudio() {
        ShadowMediaPlayer.setMediaInfoProvider { ShadowMediaPlayer.MediaInfo(10_000, 1) }
        ShadowMediaPlayer.setCreateListener { _, shadow -> shadow.setInvalidStateBehavior(ShadowMediaPlayer.InvalidStateBehavior.ASSERT) }
        val controller = Robolectric.buildService(RapierPlaybackService::class.java).create()
        val service = controller.get()
        notesDirectory(service).resolve("audio").apply { mkdirs() }.resolve("one.webm").writeBytes(byteArrayOf(1, 2, 3))
        fun request(op: String, args: JSONObject): Result<JSONObject> {
            var answer: Result<JSONObject>? = null
            service.request(op, args) { answer = it }
            shadowOf(android.os.Looper.getMainLooper()).idleFor(Duration.ofMillis(2))
            return requireNotNull(answer)
        }
        try {
            val first = request("prepare", JSONObject().put("key", "audio/one.webm")).getOrThrow()
            assertEquals(10_000, first.getInt("duration"))
            assertTrue(first.getBoolean("paused"))
            val id = JSONObject().put("id", first.getString("id"))
            assertFalse(request("play", id).getOrThrow().getBoolean("paused"))
            val notification = shadowOf(service.getSystemService(NotificationManager::class.java)).allNotifications.single()
            val token = notification.extras.getParcelable("android.mediaSession", MediaSession.Token::class.java)!!
            val session = ReflectionHelpers.getField<MediaSession>(service, "session")
            assertEquals(session.sessionToken, token)
            assertTrue(session.isActive)
            service.onStartCommand(shadowOf(notification.actions.single().actionIntent).savedIntent, 0, 1)
            assertTrue(service.state().getBoolean("paused"))
            val speed = request("speed", JSONObject(id.toString()).put("speed", 1.5)).getOrThrow()
            assertTrue("Changing speed must not start a paused recording", speed.getBoolean("paused"))
            assertEquals(1.5, speed.getDouble("speed"), 0.0)
            val next = request("prepare", JSONObject().put("key", "audio/one.webm")).getOrThrow()
            assertNotEquals(first.getString("id"), next.getString("id"))
            assertTrue(request("play", id).isFailure)
            assertTrue(service.state().getBoolean("paused"))
            assertTrue(request("prepare", JSONObject().put("key", "../private.md")).isFailure)
        } finally { controller.destroy() }
    }

    @Test fun rangeResponsesAndLockedCaptureKeepPrivateBytesAtTheNativeBoundary() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume().visible()
        val activity = controller.get()
        val bytes = ByteArray(2_600_000) { (it * 17).toByte() }
        notesDirectory(activity).resolve("audio").apply { mkdirs() }.resolve("one.webm").writeBytes(bytes)
        fun request(range: String, method: String = "GET") = object : WebResourceRequest {
            override fun getUrl() = Uri.parse("https://appassets.androidplatform.net/audio/one.webm")
            override fun isForMainFrame() = false
            override fun isRedirect() = false
            override fun hasGesture() = false
            override fun getMethod() = method
            override fun getRequestHeaders() = mapOf("Range" to range)
        }
        try {
            val response = activity.audioResponse(request("bytes=128-255"))
            assertEquals(206, response.statusCode)
            assertEquals("bytes 128-255/2600000", response.responseHeaders["Content-Range"])
            response.data.use { assertArrayEquals(bytes.copyOfRange(128, 256), it.readBytes()) }
            val head = activity.audioResponse(request("bytes=-16", "HEAD"))
            assertEquals("16", head.responseHeaders["Content-Length"])
            head.data.use { assertEquals(-1, it.read()) }
            assertEquals(416, activity.audioResponse(request("bytes=2600000-")).statusCode)
            ReflectionHelpers.setField(activity, "lockScreenNotesActive", true)
            assertEquals(403, activity.audioResponse(request("bytes=0-")).statusCode)
            var refused = false
            activity.playback("prepare", JSONObject().put("key", "audio/one.webm")) { refused = it.isFailure }
            assertTrue(refused)
        } finally { controller.pause().stop().destroy() }
    }

    @Test fun deniedAudioFocusPostsNoPhantomNotificationAndRevokedNotificationsNeverCrash() {
        ShadowMediaPlayer.setMediaInfoProvider { ShadowMediaPlayer.MediaInfo(10_000, 1) }
        val controller = Robolectric.buildService(RapierPlaybackService::class.java).create()
        val service = controller.get()
        notesDirectory(service).resolve("audio").apply { mkdirs() }.resolve("focus.webm").writeBytes(byteArrayOf(1, 2, 3))
        val audioManager = service.getSystemService(android.media.AudioManager::class.java)
        val notifManager = service.getSystemService(NotificationManager::class.java)
        fun request(op: String, args: JSONObject): Result<JSONObject> {
            var answer: Result<JSONObject>? = null
            service.request(op, args) { answer = it }
            shadowOf(android.os.Looper.getMainLooper()).idleFor(Duration.ofMillis(2))
            return requireNotNull(answer)
        }
        try {
            val prepared = request("prepare", JSONObject().put("key", "audio/focus.webm")).getOrThrow()
            val id = JSONObject().put("id", prepared.getString("id"))
            shadowOf(audioManager).setNextFocusRequestResponse(android.media.AudioManager.AUDIOFOCUS_REQUEST_FAILED)
            assertTrue(request("play", id).isFailure)
            assertTrue("Denied audio focus must not post a phantom media notification", shadowOf(notifManager).allNotifications.isEmpty())

            shadowOf(audioManager).setNextFocusRequestResponse(android.media.AudioManager.AUDIOFOCUS_REQUEST_GRANTED)
            shadowOf(notifManager).setNotificationsEnabled(false)
            assertFalse("Revoked POST_NOTIFICATIONS must not crash playback", request("play", id).getOrThrow().getBoolean("paused"))
            assertTrue(shadowOf(notifManager).allNotifications.isEmpty())

            shadowOf(notifManager).setNotificationsEnabled(true)
            assertTrue(request("pause", id).getOrThrow().getBoolean("paused"))
            ReflectionHelpers.setField(service, "shown", true)
            request("seek", JSONObject(id.toString()).put("position", 2_000L)).getOrThrow()
            val posted = shadowOf(notifManager).allNotifications.single()
            val contentFlags = shadowOf(posted.contentIntent).savedIntent.flags
            assertTrue((contentFlags and android.content.Intent.FLAG_ACTIVITY_NEW_TASK) != 0)
        } finally { controller.destroy() }
    }

    @Test fun pauseDetachesForegroundBeforePostingNotificationAndRejectedSpeedKeepsPriorRate() {
        ShadowMediaPlayer.setMediaInfoProvider { ShadowMediaPlayer.MediaInfo(10_000, 1) }
        val controller = Robolectric.buildService(RapierPlaybackService::class.java).create()
        val service = controller.get()
        notesDirectory(service).resolve("audio").apply { mkdirs() }.resolve("two.webm").writeBytes(byteArrayOf(1, 2, 3))
        fun request(op: String, args: JSONObject): Result<JSONObject> {
            var answer: Result<JSONObject>? = null
            service.request(op, args) { answer = it }
            shadowOf(android.os.Looper.getMainLooper()).idleFor(Duration.ofMillis(2))
            return requireNotNull(answer)
        }
        try {
            val prepared = request("prepare", JSONObject().put("key", "audio/two.webm")).getOrThrow()
            val id = JSONObject().put("id", prepared.getString("id"))
            request("play", id).getOrThrow()

            ReflectionHelpers.setField(service, "foreground", true)
            assertTrue(request("pause", id).getOrThrow().getBoolean("paused"))
            assertTrue(shadowOf(service).isForegroundStopped)
            val notification = shadowOf(service.getSystemService(NotificationManager::class.java)).allNotifications.single()
            assertEquals(0, notification.flags and android.app.Notification.FLAG_ONGOING_EVENT)

            assertEquals(1.5, request("speed", JSONObject(id.toString()).put("speed", 1.5)).getOrThrow().getDouble("speed"), 0.0)
            val realPlayer = ReflectionHelpers.getField<android.media.MediaPlayer>(service, "player")
            val rejectingPlayer = object : android.media.MediaPlayer() {
                override fun isPlaying(): Boolean = false
                override fun getCurrentPosition(): Int = 0
                override fun getDuration(): Int = 10_000
                override fun setPlaybackParams(params: android.media.PlaybackParams) {
                    throw IllegalArgumentException("AudioFlinger max rate 2.0x exceeded")
                }
            }
            ReflectionHelpers.setField(service, "player", rejectingPlayer)
            assertTrue(request("speed", JSONObject(id.toString()).put("speed", 3.5)).isFailure)
            assertEquals(1.5, service.state().getDouble("speed"), 0.0)
            val session = ReflectionHelpers.getField<MediaSession>(service, "session")
            session.controller.transportControls.setPlaybackSpeed(3.5f)
            shadowOf(android.os.Looper.getMainLooper()).idleFor(Duration.ofMillis(5))
            assertEquals(1.5, service.state().getDouble("speed"), 0.0)
            ReflectionHelpers.setField(service, "player", realPlayer)
            rejectingPlayer.release()
        } finally { controller.destroy() }
    }
}
