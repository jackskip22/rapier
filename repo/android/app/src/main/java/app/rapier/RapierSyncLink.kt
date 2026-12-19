package app.rapier

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.net.Uri
import android.os.Build
import java.security.MessageDigest

internal object RapierSyncLink {
    const val MAIN_PACKAGE = "app.rapier"
    const val COMPANION_PACKAGE = "app.rapier.sync"

    const val PROTOCOL = 1

    const val PERMISSION = "$COMPANION_PACKAGE.permission.SYNC"

    fun verdict(installed: Boolean, companionCertificates: List<String>, ownCertificates: List<String>): String {
        if (!installed) return "absent"
        val theirs = companionCertificates.map { it.lowercase() }
        val ours = ownCertificates.map { it.lowercase() }
        if (theirs.isEmpty() || ours.isEmpty()) return "unsigned"
        if (theirs.size != 1 || ours.size != 1) return "impostor"
        if (!CERTIFICATE_DIGEST.matches(theirs[0]) || !CERTIFICATE_DIGEST.matches(ours[0])) return "unsigned"
        return if (theirs[0] == ours[0]) "ready" else "impostor"
    }

    fun companionPackageFor(ownApplicationId: String): String {
        if (!ownApplicationId.startsWith(MAIN_PACKAGE)) throw SecurityException("Rapier is not installed under its own package name")
        val suffix = ownApplicationId.substring(MAIN_PACKAGE.length)
        if (!BUILD_SUFFIX.matches(suffix)) throw SecurityException("Unrecognized Rapier build suffix")
        return COMPANION_PACKAGE + suffix
    }

    fun permissionFor(ownApplicationId: String): String {
        return companionPackageFor(ownApplicationId) + ".permission.SYNC"
    }

    fun state(context: Context): String {
        val packages = context.packageManager
        val companion = runCatching { companionPackageFor(context.packageName) }.getOrNull() ?: return "absent"
        return verdict(
            installed = isInstalled(packages, companion),
            companionCertificates = certificates(packages, companion),
            ownCertificates = certificates(packages, context.packageName),
        )
    }

    const val LISTING_LIVE = false
    const val PLAY_PACKAGE = "com.android.vending"

    data class Opened(val state: String, val opened: Boolean, val listing: Boolean = false)

    data class Action(val open: String?, val listing: String?)
    fun action(verdict: String, companion: String, listingLive: Boolean, playInstalled: Boolean): Action = when {
        verdict == "ready" -> Action(companion, null)
        !listingLive || companion != COMPANION_PACKAGE -> Action(null, null)
        playInstalled -> Action(null, "market://details?id=$companion")
        else -> Action(null, "https://play.google.com/store/apps/details?id=$companion")
    }

    data class Offer(val state: String, val listing: Boolean)
    fun offer(context: Context, listingLive: Boolean = LISTING_LIVE): Offer {
        val verdict = state(context)
        val companion = runCatching { companionPackageFor(context.packageName) }.getOrNull() ?: return Offer("absent", false)
        return Offer(verdict, action(verdict, companion, listingLive, isInstalled(context.packageManager, PLAY_PACKAGE)).listing != null)
    }

    fun open(context: Context, listingLive: Boolean = LISTING_LIVE): Opened {
        val verdict = state(context)
        val companion = runCatching { companionPackageFor(context.packageName) }.getOrNull() ?: return Opened("absent", false)
        val decided = action(verdict, companion, listingLive, isInstalled(context.packageManager, PLAY_PACKAGE))
        decided.open?.let { name ->
            val intent = context.packageManager.getLaunchIntentForPackage(name)
                ?.setPackage(name)
                ?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                ?: return Opened("absent", false)
            return try { context.startActivity(intent); Opened(verdict, true) } catch (_: Throwable) { Opened(verdict, false) }
        }
        decided.listing?.let { address ->
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(address)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            if (address.startsWith("market:")) intent.setPackage(PLAY_PACKAGE)
            return try { context.startActivity(intent); Opened(verdict, false, true) } catch (_: Throwable) { Opened(verdict, false) }
        }
        return Opened(verdict, false)
    }

    private val CERTIFICATE_DIGEST = Regex("[a-f0-9]{64}")

    private val BUILD_SUFFIX = Regex("(?:\\.debug|\\.alpha)?")

    private fun isInstalled(packages: PackageManager, packageName: String): Boolean = try {
        packages.getPackageInfo(packageName, 0)
        true
    } catch (_: PackageManager.NameNotFoundException) {
        false
    }

    private fun certificates(packages: PackageManager, packageName: String): List<String> = try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val signing = packages.getPackageInfo(packageName, PackageManager.GET_SIGNING_CERTIFICATES).signingInfo
            signing?.apkContentsSigners?.map(::digest).orEmpty()
        } else {
            @Suppress("DEPRECATION")
            val info = packages.getPackageInfo(packageName, PackageManager.GET_SIGNATURES)
            @Suppress("DEPRECATION")
            (info.signatures ?: emptyArray()).filterNotNull().map(::digest)
        }
    } catch (_: PackageManager.NameNotFoundException) {
        emptyList()
    }

    private fun digest(signature: Signature): String = MessageDigest.getInstance("SHA-256").digest(signature.toByteArray()).toHex()
}
