package app.rapier.sync

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import java.net.URI

abstract class OAuthCallbackActivity : Activity() {
    companion object { const val MAX_CALLBACK = 16384 }
    protected abstract val provider: String
    protected abstract val registered: URI?

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val redirect = registered
        val data = intent?.data
        val raw = data?.toString()
        if (redirect != null && intent?.action == Intent.ACTION_VIEW && raw != null && raw.length <= MAX_CALLBACK && admits(data, redirect)) {
            startActivity(Intent(this, ProviderSetupActivity::class.java).setAction(Intent.ACTION_VIEW).setData(data)
                .putExtra("provider", provider)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        }
        intent?.data = null
        finish()
    }
    private fun admits(data: Uri, redirect: URI) = data.scheme == redirect.scheme && data.encodedAuthority == redirect.rawAuthority &&
        data.encodedPath == redirect.rawPath && data.encodedFragment == null
}

class DropboxCallbackActivity : OAuthCallbackActivity() {
    override val provider = "dropbox"
    override val registered: URI? get() = NativeOAuthStorage.registration(OAuthServices.DROPBOX)?.redirect
}
class OneDriveCallbackActivity : OAuthCallbackActivity() {
    override val provider = "onedrive"
    override val registered: URI? get() = NativeOAuthStorage.registration(OAuthServices.ONEDRIVE)?.redirect
}
class ICloudCallbackActivity : OAuthCallbackActivity() {
    override val provider = NativeICloud.SERVICE
    override val registered: URI? get() = NativeICloud.registration?.redirect
}
class GitHubCallbackActivity : OAuthCallbackActivity() {
    override val provider = "github"
    override val registered: URI? get() = NativeOAuthStorage.githubRegistration?.let { GitHubRegistration.REDIRECT }
}
class CloudflareCallbackActivity : OAuthCallbackActivity() {
    override val provider = CloudflareSetup.SERVICE
    override val registered: URI? get() = NativeCloudflare.registration?.redirect
}

