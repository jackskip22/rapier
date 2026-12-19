package app.rapier.sync

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.util.concurrent.Executors

class SyncActivity : Activity() {
    private lateinit var status: TextView
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private var generation = 0
    private var activeDialog: AlertDialog? = null
    private val look by lazy { CompanionLook(this) }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        look.window()
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = dp(24)
            setPadding(pad, pad, pad, pad)
        }
        column.addView(line("Rapier Sync", 32f, head = true))
        status = line("", 17f).also(column::addView)
        column.addView(
            line(
                "Syncs notes and settings for Rapier, which has no internet permission.",
                15f,
            )
        )
        column.addView(line("Version ${BuildConfig.VERSION_NAME} · IPC ${SyncProtocol.MAJOR}.${SyncProtocol.MINOR}", 15f))
        column.addView(line("Sync", 24f, head = true))
        column.addView(look.choice(TextView(this)).apply {
            text = "Sync"
            setOnClickListener { startActivity(Intent(this@SyncActivity, ProviderSetupActivity::class.java).putExtra("provider", "plain")) }
        })
        column.addView(look.choice(TextView(this)).apply {
            text = "Transfers and audit log"
            setOnClickListener {
                presentDialog(
                    AlertDialog.Builder(this@SyncActivity).setTitle("Not connected")
                        .setMessage("The transfer log is not connected yet.")
                        .setPositiveButton("Close", null),
                )
            }
        })
        column.addView(look.choice(TextView(this)).apply {
            text = "Privacy policy"
            setOnClickListener {
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse("https://rapier.website/privacy"))
                    .addCategory(Intent.CATEGORY_BROWSABLE)
                try {
                    startActivity(intent)
                } catch (_: Exception) {
                    presentDialog(
                        AlertDialog.Builder(this@SyncActivity).setTitle("Privacy policy")
                            .setMessage("Read the privacy policy at rapier.website/privacy.")
                            .setPositiveButton("Close", null),
                    )
                }
            }
        })
        setContentView(
            ScrollView(this).apply {
                fitsSystemWindows = true
                addView(column, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            }
        )
    }

    override fun onResume() {
        super.onResume()
        val current = ++generation
        worker.execute {
            val configured = try {
                val places = PlainDestinations(noBackupFilesDir.resolve("plain"), androidFileDurability).approved()
                val box = SecretBox(noBackupFilesDir.resolve("providers"))
                places.isNotEmpty() && places.all { place ->
                    when (place.service) {
                        "dropbox", "onedrive" -> providerSetupView(plainSignIn(place.service, noBackupFilesDir, box::slot, androidFileDurability).status(place.account), false).connected
                        "drive" -> try { googleDriveAuthorization(applicationContext, box::slot).folderId(place.account); true } catch (_: Exception) { false }
                        CloudflareSetup.SERVICE -> NativeCloudflare.connectedPlain(noBackupFilesDir, place.account, box::slot)
                        NativeICloud.SERVICE -> NativeICloud.connectedPlain(noBackupFilesDir, place.account, box::slot)
                        AccessProtocol.SERVICE -> NativeAccess(noBackupFilesDir, box).status() in setOf("signed-in", "paused", "syncing")
                        else -> {
                            val key = box.read(PlainPlaces.secretName(place.id))
                            try { key != null } finally { key?.fill(0) }
                        }
                    }
                }
            } catch (_: Exception) { false }
            main.post {
                if (current == generation && !isFinishing && !isDestroyed) {
                    status.text = if (configured) "Connected." else "Not connected yet."
                }
            }
        }
    }
    private fun presentDialog(builder: AlertDialog.Builder) {
        if (isFinishing || isDestroyed) return
        activeDialog?.dismiss()
        val shown = builder.create()
        shown.setOnDismissListener { if (activeDialog === shown) activeDialog = null }
        activeDialog = shown
        shown.show()
    }

    override fun onStop() { generation++; super.onStop() }
    override fun onDestroy() {
        activeDialog?.dismiss()
        activeDialog = null
        worker.shutdown()
        main.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    private fun line(text: String, size: Float, head: Boolean = false) = look.text(TextView(this).apply { this.text = text }, size, head)

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt()
}
