package app.rapier

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import org.json.JSONObject

internal class RapierPlayback(private val activity: MainActivity) : ServiceConnection {
    private val handler = Handler(Looper.getMainLooper())
    private var service: RapierPlaybackService? = null
    private var bound = false
    private var closed = false
    private val waiting = mutableListOf<Pair<() -> Unit, (Result<JSONObject>) -> Unit>>()
    private val changed: (JSONObject) -> Unit = { if (!closed) activity.postHostEvent("media.changed", it) }
    private val timeout = Runnable { disconnect(IllegalStateException("Audio playback did not answer")) }

    fun request(operation: String, args: JSONObject, reply: (Result<JSONObject>) -> Unit) {
        check(!closed) { "The audio view closed" }
        val call = { service!!.request(operation, args, reply) }
        if (service != null) { call(); return }
        waiting += call to reply
        if (bound) return
        bound = activity.bindService(Intent(activity, RapierPlaybackService::class.java), this, Context.BIND_AUTO_CREATE)
        if (bound) handler.postDelayed(timeout, 5_000) else disconnect(IllegalStateException("Audio playback is unavailable"))
    }
    override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
        if (closed) return
        service = (binder as RapierPlaybackService.LocalBinder).service
        service!!.listeners.add(changed)
        handler.removeCallbacks(timeout)
        val calls = waiting.toList(); waiting.clear()
        calls.forEach { it.first() }
    }
    override fun onServiceDisconnected(name: ComponentName?) { disconnect(IllegalStateException("Audio playback stopped")) }
    override fun onNullBinding(name: ComponentName?) { disconnect(IllegalStateException("Audio playback is unavailable")) }
    override fun onBindingDied(name: ComponentName?) { disconnect(IllegalStateException("Audio playback stopped")) }
    private fun disconnect(error: Throwable) {
        service?.listeners?.remove(changed); service = null
        handler.removeCallbacks(timeout)
        if (bound) { activity.unbindService(this); bound = false }
        val calls = waiting.toList(); waiting.clear(); calls.forEach { it.second(Result.failure(error)) }
    }
    fun close() {
        closed = true
        disconnect(IllegalStateException("The audio view closed"))
    }
}
