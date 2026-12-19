package app.rapier.sync

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher

open class ProviderSetupActivity : Activity() {
    internal open val fileDurability: FileDurability get() = androidFileDurability
    private lateinit var screen: PlainSetupScreen
    private var backRegistered = false
    private val backCallback: Any? = if (Build.VERSION.SDK_INT >= 33) {
        OnBackInvokedCallback { if (::screen.isInitialized) screen.handleBack() }
    } else null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        screen = PlainSetupScreen(this, savedInstanceState, fileDurability)
        syncBackState()
    }

    internal fun syncBackState() {
        if (Build.VERSION.SDK_INT < 33) return
        val callback = backCallback as? OnBackInvokedCallback ?: return
        val want = !isFinishing && !isDestroyed && ::screen.isInitialized && screen.consumesBack()
        if (want && !backRegistered) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback)
            backRegistered = true
        } else if (!want && backRegistered) {
            runCatching { onBackInvokedDispatcher.unregisterOnBackInvokedCallback(callback) }
            backRegistered = false
        }
    }

    override fun onResume() {
        super.onResume()
        val service = intent.getStringExtra("provider")
        val callback = intent.data?.toString()
        intent.data = null
        val admitted = service in setOf("dropbox", "onedrive") ||
            service == "github" && NativeOAuthStorage.githubRegistration != null ||
            service == CloudflareSetup.SERVICE && NativeCloudflare.registration != null ||
            service == NativeICloud.SERVICE && NativeICloud.registration != null ||
            service == AccessProtocol.SERVICE && BuildConfig.WORKSPACE_QUALIFIED
        if (callback != null && service != null && admitted && callback.length <= OAuthCallbackActivity.MAX_CALLBACK) {
            screen.complete(service, callback)
        } else screen.refresh()
        syncBackState()
    }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); setIntent(intent) }

    @Deprecated("Android Activity result hook forwards the native authorization result")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == PlainSetupScreen.DRIVE_AUTHORIZATION) screen.googleResult(resultCode, data)
    }

    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        if (::screen.isInitialized && screen.handleBack()) return
        super.onBackPressed()
    }

    override fun onSaveInstanceState(outState: Bundle) { screen.save(outState); super.onSaveInstanceState(outState) }

    override fun onDestroy() {
        if (Build.VERSION.SDK_INT >= 33 && backRegistered) {
            (backCallback as? OnBackInvokedCallback)?.let {
                runCatching { onBackInvokedDispatcher.unregisterOnBackInvokedCallback(it) }
            }
            backRegistered = false
        }
        if (::screen.isInitialized) screen.close()
        super.onDestroy()
    }
}
