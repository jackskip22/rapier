package app.rapier

import android.app.Application
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewOutcomeReceiver
import androidx.webkit.WebViewStartUpConfig
import androidx.webkit.WebViewStartUpResult
import androidx.webkit.WebViewStartupException
import androidx.work.Configuration
import java.util.concurrent.Executors

class RapierApplication : Application(), Configuration.Provider {

    override val workManagerConfiguration: Configuration get() = Configuration.Builder().build()

    override fun onCreate() {
        super.onCreate()
        if (BuildConfig.NATIVE_APP == "rapier") NotesWidgetState.start(this, refresh = false)
        startWebView(this)
    }

    override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
        super.onConfigurationChanged(newConfig)
        if (BuildConfig.NATIVE_APP == "rapier") NotesWidgetState.render(this)
    }

    companion object {
        private const val TAG = "RapierWebViewStartUp"
        private val mainHandler = Handler(Looper.getMainLooper())
        private val lock = Any()
        private val callbacks = ArrayList<(Throwable?) -> Unit>()
        private var started = false

        @Volatile
        private var complete = false

        @Volatile
        private var failure: Throwable? = null

        internal var autoStartOnWait: Boolean = Build.FINGERPRINT != "robolectric"
        internal var webViewStarter: (Context, (Throwable?) -> Unit) -> Unit = ::startUpPlatformWebView

        private fun startUpPlatformWebView(context: Context, finish: (Throwable?) -> Unit) {
            val executor = Executors.newSingleThreadExecutor { task ->
                Thread(task, "RapierWebViewStartUp").apply { isDaemon = true }
            }
            try {
                WebViewCompat.startUpWebView(
                    context,
                    WebViewStartUpConfig.Builder(executor).build(),
                    object : WebViewOutcomeReceiver<WebViewStartUpResult, WebViewStartupException> {
                        override fun onResult(result: WebViewStartUpResult) {
                            executor.shutdown()
                            finish(null)
                        }

                        override fun onError(error: WebViewStartupException) {
                            executor.shutdownNow()
                            Log.e(TAG, "WebView startup failed (${error.javaClass.simpleName})")
                            finish(error)
                        }
                    },
                )
            } catch (error: Throwable) {
                executor.shutdownNow()
                Log.e(TAG, "WebView startup could not begin (${error.javaClass.simpleName})")
                finish(error)
            }
        }

        internal fun startWebView(context: Context) {
            synchronized(lock) {
                if (started) return
                started = true
            }
            webViewStarter(context.applicationContext ?: context, ::completeWebViewStartUp)
        }

        internal fun whenWebViewReady(context: Context, callback: (Throwable?) -> Unit) {
            if (autoStartOnWait) startWebView(context)
            val result: Pair<Boolean, Throwable?> = synchronized(lock) {
                if (complete) true to failure
                else {
                    callbacks.add(callback)
                    false to null
                }
            }
            if (result.first) mainHandler.post { callback(result.second) }
        }

        internal fun resetWebViewStartUpForTest() {
            synchronized(lock) {
                started = false
                complete = false
                failure = null
                callbacks.clear()
            }
        }

        private fun completeWebViewStartUp(error: Throwable?) {
            val pending = synchronized(lock) {
                if (complete) return
                failure = error
                complete = true
                callbacks.toList().also { callbacks.clear() }
            }
            mainHandler.post {
                pending.forEach { callback -> callback(error) }
            }
        }
    }
}
