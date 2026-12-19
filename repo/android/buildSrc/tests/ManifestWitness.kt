package rapier.build

import java.io.File
import java.nio.file.Files

private const val A = "http://schemas.android.com/apk/res/android"
private fun fixture(side: String, suffix: String): String {
    val app = (if (side == "rapier") ManifestPolicy.MAIN_PACKAGE else ManifestPolicy.COMPANION_PACKAGE) + suffix
    val peer = (if (side == "rapier") ManifestPolicy.COMPANION_PACKAGE else ManifestPolicy.MAIN_PACKAGE) + suffix
    val p = "${ManifestPolicy.COMPANION_PACKAGE}$suffix.permission.SYNC"
    val permissions = if (side == "rapier") listOf("SCHEDULE_EXACT_ALARM", "POST_NOTIFICATIONS", "RECORD_AUDIO", "RECEIVE_BOOT_COMPLETED", "VIBRATE")
                      else listOf("INTERNET")
    return """<manifest xmlns:android="$A" package="$app">
        ${permissions.joinToString("\n") { "<uses-permission android:name=\"android.permission.$it\"/>" }}
        <uses-permission android:name="$p"/>
        ${if (side == "sync") "<permission android:name=\"$p\" android:protectionLevel=\"signature\"/>" else ""}
        <queries><package android:name="$peer"/></queries>
        <application android:allowBackup="${side == "rapier"}" android:usesCleartextTraffic="false"
            ${if (side == "rapier") "android:backupAgent=\"app.rapier.RapierBackupAgent\" android:fullBackupOnly=\"true\" android:hasFragileUserData=\"true\"" else ""}
            android:fullBackupContent="@xml/${if (side == "rapier") "rapier_backup" else "rapier_no_backup"}" android:dataExtractionRules="@xml/${if (side == "rapier") "rapier_transfer" else "rapier_no_transfer"}">
          ${if (side == "sync") "<service android:name=\"app.rapier.sync.SyncService\" android:exported=\"true\" android:permission=\"$p\"/>" else ""}
        </application>
        </manifest>"""
}
private fun measured(suffix: String): String {
    val app = "${ManifestPolicy.MAIN_PACKAGE}$suffix"
    return fixture("rapier", suffix).replace("<queries>", """<uses-permission android:name="com.android.vending.BILLING"/>
        <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE"/>
        <uses-permission android:name="android.permission.FOREGROUND_SERVICE"/>
        <uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC"/>
        <uses-permission android:name="android.permission.WAKE_LOCK"/>
        <uses-permission android:name="$app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"/>
        <permission android:name="$app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION" android:protectionLevel="signature"/>
        <queries>""").replace("</application>", """<provider android:name="androidx.startup.InitializationProvider" android:authorities="$app.androidx-startup" android:exported="false"/></application>""")
}

private fun watercolorFixture(suffix: String): String {
    val app = "app.watercolor$suffix"
    return """<manifest xmlns:android="$A" package="$app">
        <uses-permission android:name="com.android.vending.BILLING"/>
        <uses-permission android:name="$app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"/>
        <permission android:name="$app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION" android:protectionLevel="signature"/>
        <queries><package android:name="com.android.vending"/></queries>
        <application android:name="app.rapier.RapierApplication" android:allowBackup="false" android:usesCleartextTraffic="false"
            android:fullBackupContent="@xml/rapier_no_backup" android:dataExtractionRules="@xml/rapier_no_transfer">
            <activity android:name="app.rapier.MainActivity" android:exported="true">
                <intent-filter><action android:name="android.intent.action.VIEW"/><category android:name="android.intent.category.DEFAULT"/>
                    <data android:scheme="content"/><data android:mimeType="image/*"/></intent-filter>
            </activity>
            <activity android:name="app.rapier.RapierLaunchActivity" android:exported="false"/>
            <activity-alias android:name="app.rapier.IconBlack" android:targetActivity="app.rapier.RapierLaunchActivity" android:enabled="true" android:exported="true">
                <intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter>
            </activity-alias>
            <provider android:name="androidx.core.content.FileProvider" android:authorities="$app.fileprovider" android:exported="false" android:grantUriPermissions="true"/>
        </application>
    </manifest>"""
}

fun main(args: Array<String>) {
    val repo = File(args.single())
    val work = Files.createTempDirectory("rapier-manifest-witness-").toFile()
    var count = 0
    fun yes(label: String, body: () -> Unit) { body(); count++; println("PASS $label") }
    fun refuses(label: String, body: () -> Unit) {
        var caught: Exception? = null
        try { body() } catch (e: Exception) { caught = e }
        check(caught != null) { "FAIL accepted $label" }
        count++; println("PASS refused $label: ${caught.message?.lineSequence()?.firstOrNull()}")
    }
    fun checkXml(text: String, side: String = "rapier", suffix: String = "", outboxEnabled: Boolean = false) {
        val file = File(work, "manifest.xml").apply { writeText(text) }
        val app = when (side) { "rapier" -> ManifestPolicy.MAIN_PACKAGE; "watercolor" -> ManifestPolicy.WATERCOLOR_PACKAGE; else -> ManifestPolicy.COMPANION_PACKAGE }
        ManifestPolicy.verify(file, side, app + suffix, outboxEnabled)
    }
    try {
        for (side in listOf("rapier", "sync")) for (suffix in listOf("", ".debug", ".alpha")) {
            yes("synthetic merged $side$suffix") { checkXml(fixture(side, suffix), side, suffix) }
        }
        for (suffix in listOf("", ".debug", ".alpha")) yes("Watercolor package and local Play dependencies$suffix") {
            checkXml(watercolorFixture(suffix), "watercolor", suffix)
        }
        val watercolor = watercolorFixture("")
        for (permission in listOf("android.permission.INTERNET", "android.permission.ACCESS_NETWORK_STATE",
            "android.permission.FOREGROUND_SERVICE", "android.permission.FOREGROUND_SERVICE_DATA_SYNC",
            "android.permission.WAKE_LOCK", "android.permission.RECEIVE_BOOT_COMPLETED",
            "android.permission.RECORD_AUDIO", "android.permission.POST_NOTIFICATIONS",
            "android.permission.SCHEDULE_EXACT_ALARM", "android.permission.FOREGROUND_SERVICE_MICROPHONE", "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK",
            "android.permission.VIBRATE", "android.permission.USE_BIOMETRIC", "app.rapier.sync.permission.SYNC")) {
            refuses("Watercolor unused permission $permission") {
                checkXml(watercolor.replace("</manifest>", "<uses-permission android:name=\"$permission\"/></manifest>"), "watercolor")
            }
        }
        for ((kind, name) in listOf("activity" to "LockedNoteEditorActivity", "receiver" to "RapierNotesWidget", "service" to "RapierAgentService",
            "service" to "VoiceCaptureService", "provider" to "RapierNotesDocuments", "activity-alias" to "ConvertPictures")) {
            refuses("Watercolor unused $name entry") {
                checkXml(watercolor.replace("</application>", "<$kind android:name=\"app.rapier.$name\" android:exported=\"false\"/></application>"), "watercolor")
            }
        }
        for ((kind, name) in listOf("service" to "com.google.android.play.core.assetpacks.AssetPackExtractionService",
            "service" to "com.google.android.play.core.assetpacks.ExtractionForegroundService",
            "receiver" to "com.google.android.play.core.assetpacks.SessionStateBroadcastReceiver",
            "service" to "androidx.work.impl.background.systemjob.SystemJobService",
            "receiver" to "androidx.work.impl.background.systemalarm.RescheduleReceiver")) {
            refuses("Watercolor unused library $name") {
                checkXml(watercolor.replace("</application>", "<$kind android:name=\"$name\" android:exported=\"false\"/></application>"), "watercolor")
            }
        }
        for ((label, from, to) in listOf(
            Triple("Notes intent", "android.intent.action.VIEW", "android.intent.action.CREATE_NOTE"),
            Triple("text intent", "<data android:mimeType=\"image/*\"/>", "<data android:mimeType=\"text/*\"/>"),
            Triple("Sync visibility", "com.android.vending\"/>", "app.rapier.sync\"/>"),
            Triple("separate file authority", "app.watercolor.fileprovider", "app.rapier.fileprovider"),
            Triple("private file provider", "android:grantUriPermissions=\"true\"", "android:grantUriPermissions=\"false\""),
            Triple("billing permission", "<uses-permission android:name=\"com.android.vending.BILLING\"/>", ""),
            Triple("launcher target", "android:targetActivity=\"app.rapier.RapierLaunchActivity\"", "android:targetActivity=\"app.rapier.LockedNoteEditorActivity\""),
            Triple("launcher intent", "android.intent.action.MAIN", "app.rapier.action.NEW_NOTE")
        )) refuses("Watercolor $label") { checkXml(watercolor.replace(from, to), "watercolor") }
        refuses("Watercolor Notes shortcut") {
            checkXml(watercolor.replace("</activity-alias>", "<meta-data android:name=\"android.app.shortcuts\" android:resource=\"@xml/rapier_shortcuts\"/></activity-alias>"), "watercolor")
        }
        refuses("Watercolor lock-screen entry") {
            checkXml(watercolor.replace("android:name=\"app.rapier.MainActivity\"", "android:name=\"app.rapier.MainActivity\" android:showWhenLocked=\"true\""), "watercolor")
        }
        refuses("Watercolor Notes backup") {
            checkXml(watercolor.replace("android:allowBackup=\"false\"", "android:allowBackup=\"true\" android:backupAgent=\"app.rapier.RapierBackupAgent\""), "watercolor")
        }
        refuses("Watercolor microphone feature") {
            checkXml(watercolor.replace("</manifest>", "<uses-feature android:name=\"android.hardware.microphone\" android:required=\"false\"/></manifest>"), "watercolor")
        }
        refuses("another app's Watercolor receiver permission") {
            checkXml(watercolor.replace("app.watercolor.DYNAMIC", "app.rapier.DYNAMIC"), "watercolor")
        }
        val extraction = """<service android:name="com.google.android.play.core.assetpacks.ExtractionForegroundService" android:enabled="false" android:exported="false" android:foregroundServiceType="dataSync"/>"""
        fun withExtraction(service: String, manifest: String = measured("")) = manifest.replace("</application>", "$service</application>")
        yes("Play pack extraction with its dataSync foreground declaration") { checkXml(withExtraction(extraction)) }
        refuses("Play pack extraction without its foreground type") { checkXml(withExtraction(extraction.replace(" android:foregroundServiceType=\"dataSync\"", ""))) }
        refuses("Play pack extraction without its foreground permissions") {
            checkXml(withExtraction(extraction, measured("").replace("<uses-permission android:name=\"android.permission.FOREGROUND_SERVICE_DATA_SYNC\"/>", "")))
        }
        val main = fixture("rapier", "")
        val sync = fixture("sync", "")
        val backgroundPermissions = listOf("ACCESS_NETWORK_STATE", "WAKE_LOCK", "RECEIVE_BOOT_COMPLETED")
            .joinToString("") { "<uses-permission android:name=\"android.permission.$it\"/>" }
        val backgroundJob = """<service android:name="androidx.work.impl.background.systemjob.SystemJobService" android:directBootAware="false" android:enabled="@bool/enable_system_job_service_default" android:exported="true" android:permission="android.permission.BIND_JOB_SERVICE"/>"""
        val backgroundResume = """<receiver android:name="androidx.work.impl.background.systemalarm.RescheduleReceiver" android:directBootAware="false" android:enabled="false" android:exported="false"><intent-filter><action android:name="android.intent.action.BOOT_COMPLETED"/></intent-filter></receiver>"""
        val backgroundStop = """<receiver android:name="androidx.work.impl.utils.ForceStopRunnable${'$'}BroadcastReceiver" android:directBootAware="false" android:enabled="true" android:exported="false"/>"""
        fun background(job: String = backgroundJob, resume: String = backgroundResume, stop: String = backgroundStop) = sync
            .replace("<queries>", backgroundPermissions + "<queries>")
            .replace("</application>", job + resume + stop + "</application>")
        yes("qualified outbox exact WorkManager boundary") { checkXml(background(), "sync", outboxEnabled = true) }
        refuses("outbox permission and entry points in ordinary build") { checkXml(background(), "sync") }
        refuses("outbox qualification without durable scheduling entries") { checkXml(sync, "sync", outboxEnabled = true) }
        for ((label, candidate) in listOf(
            "unprotected background job" to background(job = backgroundJob.replace(" android:permission=\"android.permission.BIND_JOB_SERVICE\"", "")),
            "another background job permission" to background(job = backgroundJob.replace("BIND_JOB_SERVICE", "DUMP")),
            "background job in another process" to background(job = backgroundJob.replace("/>", " android:process=\":another\"/>")),
            "direct boot background job" to background(job = backgroundJob.replace("directBootAware=\"false\"", "directBootAware=\"true\"")),
            "duplicate background job" to background(job = backgroundJob + backgroundJob),
            "exported reschedule receiver" to background(resume = backgroundResume.replace("exported=\"false\"", "exported=\"true\"")),
            "unreviewed reschedule action" to background(resume = backgroundResume.replace("BOOT_COMPLETED", "USER_PRESENT")),
            "extra reschedule action" to background(resume = backgroundResume.replace("</intent-filter>", "<action android:name=\"extra\"/></intent-filter>")),
            "exported force-stop receiver" to background(stop = backgroundStop.replace("exported=\"false\"", "exported=\"true\"")),
            "force-stop receiver intent filter" to background(stop = backgroundStop.replace("/>", "><intent-filter/></receiver>")),
            "foreground sync permission" to background().replace("<queries>", "<uses-permission android:name=\"android.permission.FOREGROUND_SERVICE\"/><queries>"),
            "foreground sync service" to background().replace("</application>", "<service android:name=\"androidx.work.impl.foreground.SystemForegroundService\" android:exported=\"false\"/></application>"),
            "background initializer provider" to background().replace("</application>", "<provider android:name=\"androidx.startup.InitializationProvider\" android:exported=\"false\"/></application>")
        )) refuses(label) { checkXml(candidate, "sync", outboxEnabled = true) }
        val entitlement = """<service android:name="app.rapier.RapierSyncEntitlementService" android:enabled="false" android:exported="true" android:permission="app.rapier.sync.permission.SYNC"/>"""
        fun mainEntitlement(service: String) = main.replace("</application>", service + "</application>")
        yes("ordinary app background entitlement service stays disabled") { checkXml(mainEntitlement(entitlement)) }
        val enabledEntitlement = entitlement.replace("enabled=\"false\"", "enabled=\"true\"")
        yes("qualified same-signature background entitlement service") { checkXml(mainEntitlement(enabledEntitlement), outboxEnabled = true) }
        refuses("background entitlement enabled in ordinary app") { checkXml(mainEntitlement(enabledEntitlement)) }
        refuses("background entitlement with weaker permission") { checkXml(mainEntitlement(enabledEntitlement.replace("app.rapier.sync.permission.SYNC", "android.permission.DUMP")), outboxEnabled = true) }
        refuses("background entitlement in another process") { checkXml(mainEntitlement(enabledEntitlement.replace("/>", " android:process=\":another\"/>")), outboxEnabled = true) }
        refuses("INTERNET in outbox-enabled main app") { checkXml(mainEntitlement(enabledEntitlement).replace("<queries>", "<uses-permission android:name=\"android.permission.INTERNET\"/><queries>"), outboxEnabled = true) }
        val google = """<activity android:name="com.google.android.gms.common.api.GoogleApiActivity" android:exported="false" android:theme="@android:style/Theme.Translucent.NoTitleBar"/>"""
        fun withGoogle(activity: String) = sync.replace("</application>", activity + "</application>")
        yes("companion private Google authorization resolution") { checkXml(withGoogle(google), "sync") }
        refuses("exported Google resolution") { checkXml(withGoogle(google.replace("exported=\"false\"", "exported=\"true\"")), "sync") }
        refuses("unreviewed Google resolution theme") { checkXml(withGoogle(google.replace("Theme.Translucent.NoTitleBar", "Theme.NoDisplay")), "sync") }
        refuses("Google resolution intent filter") { checkXml(withGoogle(google.replace("/>", "><intent-filter/></activity>")), "sync") }
        refuses("extra Google resolution attribute") { checkXml(withGoogle(google.replace("/>", " android:permission=\"other\"/>")), "sync") }
        refuses("foreign Google resolution class") { checkXml(withGoogle(google.replace("GoogleApiActivity", "OtherActivity")), "sync") }
        val setup = """<activity android:name="app.rapier.sync.ProviderSetupActivity" android:exported="false"/>"""
        for (suffix in listOf("", ".debug", ".alpha")) yes("private provider setup activity sync$suffix") {
            checkXml(fixture("sync", suffix).replace("</application>", "$setup</application>"), "sync", suffix)
        }
        for ((label, activity) in listOf(
            "exported provider setup" to setup.replace("exported=\"false\"", "exported=\"true\""),
            "implicit provider setup export policy" to setup.replace(" android:exported=\"false\"", ""),
            "provider setup intent entry" to setup.replace("/>", "><intent-filter/></activity>"),
            "unknown private activity" to setup.replace("ProviderSetupActivity", "UnreviewedActivity")
        )) refuses(label) { checkXml(sync.replace("</application>", "$activity</application>"), "sync") }
        fun callback(name: String, scheme: String, host: String? = null, path: String = "/oauth", enabled: Boolean = false) = """<activity android:name="app.rapier.sync.${name}CallbackActivity" android:exported="true" android:enabled="$enabled" android:noHistory="true" android:excludeFromRecents="true" android:theme="@android:style/Theme.NoDisplay"><intent-filter ${if (host != null) "android:autoVerify=\"true\"" else ""}><action android:name="android.intent.action.VIEW"/><category android:name="android.intent.category.DEFAULT"/><category android:name="android.intent.category.BROWSABLE"/><data android:scheme="$scheme" ${if (host != null) "android:host=\"$host\"" else ""} android:path="$path"/></intent-filter></activity>"""
        val dropbox = callback("Dropbox", "https", "callback.example", "/dropbox", true)
        val onedrive = callback("OneDrive", "https", "callback.example", "/onedrive", true)
        val icloud = callback("ICloud", "https", "callback.example", "/icloud", true)
        val cloudflare = callback("Cloudflare", "https", "callback.example", "/cloudflare", true)
        val drive = callback("Drive", "com.googleusercontent.apps.client", enabled = true)
        val github = callback("GitHub", "https", "rapier.website", "/sync/github")
        val githubEnabled = github.replace("enabled=\"false\"", "enabled=\"true\"")
        yes("qualified exact GitHub callback") {
            checkXml(background().replace("</application>", "$githubEnabled</application>"), "sync", outboxEnabled = true)
        }
        refuses("GitHub callback enabled in ordinary build") {
            checkXml(sync.replace("</application>", "$githubEnabled</application>"), "sync")
        }
        for (suffix in listOf("", ".debug", ".alpha")) {
            yes("exact existing provider callback shapes $suffix") {
                checkXml(fixture("sync", suffix).replace("</application>", "$dropbox$onedrive$icloud$cloudflare$drive</application>"), "sync", suffix)
            }
            yes("disabled unregistered callback placeholders $suffix") {
                val disabled = callback("Dropbox", "https", "invalid", "/") + callback("OneDrive", "https", "invalid", "/") + callback("ICloud", "https", "invalid", "/") + callback("Cloudflare", "https", "invalid", "/") + callback("Drive", "invalid.invalid", path = "/")
                checkXml(fixture("sync", suffix).replace("</application>", "$disabled</application>"), "sync", suffix)
            }
            yes("ordinary GitHub callback stays disabled $suffix") {
                checkXml(fixture("sync", suffix).replace("</application>", "$github</application>"), "sync", suffix)
            }
        }
        val badCallbacks = mutableListOf(
            "GitHub foreign host" to github.replace("host=\"rapier.website\"", "host=\"example.com\""),
            "GitHub near path" to github.replace("path=\"/sync/github\"", "path=\"/sync/github/\""),
            "GitHub encoded path" to github.replace("path=\"/sync/github\"", "path=\"/sync/%67ithub\""),
            "GitHub path prefix" to github.replace("android:path=", "android:pathPrefix="),
            "GitHub non-HTTPS callback" to github.replace("scheme=\"https\"", "scheme=\"http\""),
            "GitHub missing verification" to github.replace(" android:autoVerify=\"true\"", ""),
            "GitHub extra port" to github.replace("<data ", "<data android:port=\"443\" "),
            "unreviewed Access callback" to callback("Access", ManifestPolicy.COMPANION_PACKAGE, path = "/oauth/cloudflare-access"),
            "foreign callback class" to drive.replace("DriveCallback", "ForeignCallback"),
            "callback not exported" to drive.replace("exported=\"true\"", "exported=\"false\""),
            "callback missing enabled" to drive.replace(" android:enabled=\"true\"", ""),
            "callback history" to drive.replace("noHistory=\"true\"", "noHistory=\"false\""),
            "callback recents" to drive.replace("excludeFromRecents=\"true\"", "excludeFromRecents=\"false\""),
            "callback visible theme" to drive.replace("Theme.NoDisplay", "Theme"),
            "callback alternate process" to drive.replace("<activity ", "<activity android:process=\":other\" "),
            "callback extra filter" to drive.replace("</activity>", "<intent-filter/></activity>"),
            "callback extra filter attribute" to drive.replace("<intent-filter ", "<intent-filter android:priority=\"1\" "),
            "callback missing browse" to drive.replace("<category android:name=\"android.intent.category.BROWSABLE\"/>", ""),
            "callback extra action" to drive.replace("</intent-filter>", "<action android:name=\"other\"/></intent-filter>"),
            "callback child payload" to drive.replace("<action android:name=\"android.intent.action.VIEW\"/>", "<action android:name=\"android.intent.action.VIEW\"><data/></action>"),
            "Drive authority" to drive.replace("<data ", "<data android:host=\"callback.example\" "),
            "Drive pathPrefix" to drive.replace("android:path=", "android:pathPrefix="),
            "Drive invalid scheme" to drive.replace("com.googleusercontent.apps.client", "https"),
            "Drive autoVerify" to drive.replace("<intent-filter ", "<intent-filter android:autoVerify=\"true\" "),
            "enabled unregistered Drive" to callback("Drive", "invalid.invalid", path = "/", enabled = true),
            "enabled unregistered HTTPS" to callback("Dropbox", "https", "invalid", "/", true),
            "enabled unregistered Cloudflare" to callback("Cloudflare", "https", "invalid", "/", true),
            "Cloudflare custom scheme" to callback("Cloudflare", "rapier-sync", path = "/oauth/cloudflare", enabled = true),
            "callback query-shaped path" to drive.replace("path=\"/oauth\"", "path=\"/oauth?query\"")
        )
        for ((name, good) in listOf("Dropbox" to dropbox, "OneDrive" to onedrive, "ICloud" to icloud, "Cloudflare" to cloudflare)) {
            badCallbacks += "$name foreign scheme" to good.replace("scheme=\"https\"", "scheme=\"http\"")
            badCallbacks += "$name wildcard host" to good.replace("host=\"callback.example\"", "host=\"*.example\"")
            badCallbacks += "$name missing verification" to good.replace(" android:autoVerify=\"true\"", "")
            badCallbacks += "$name path pattern" to good.replace("android:path=", "android:pathPattern=")
        }
        for ((label, activity) in badCallbacks) refuses(label) { checkXml(sync.replace("</application>", "$activity</application>"), "sync") }
        for (tag in listOf("uses-permission", "uses-permission-sdk-23", "uses-permission-sdk-m")) {
            refuses("non-allowlisted $tag CAMERA") { checkXml(main.replace("</manifest>", "<$tag android:name=\"android.permission.CAMERA\"/></manifest>")) }
        }
        refuses("unknown permission tag") { checkXml(main.replace("</manifest>", "<uses-permission-extra android:name=\"android.permission.RECORD_AUDIO\"/></manifest>")) }
        refuses("empty manifest") { checkXml("<manifest xmlns:android=\"$A\" package=\"app.rapier\"/>") }
        refuses("wrong package") { checkXml(main.replace("package=\"app.rapier\"", "package=\"stranger\"")) }
        refuses("shared UID") { checkXml(main.replace("<manifest ", "<manifest android:sharedUserId=\"app.rapier\" ")) }
        refuses("unmerged removal marker") { checkXml(main.replace("<manifest ", "<manifest xmlns:tools=\"http://schemas.android.com/tools\" tools:node=\"merge\" ")) }
        refuses("unresolved placeholder") { checkXml(main.replace("@xml/rapier_backup", "\${backup}")) }
        refuses("source main manifest") { ManifestPolicy.verify(File(repo, "android/app/src/main/AndroidManifest.xml"), "rapier", ManifestPolicy.MAIN_PACKAGE) }
        refuses("missing allowBackup") { checkXml(main.replace("android:allowBackup=\"true\"", "")) }
        refuses("Notes backup disabled") { checkXml(main.replace("android:allowBackup=\"true\"", "android:allowBackup=\"false\"")) }
        refuses("companion backup enabled") { checkXml(sync.replace("android:allowBackup=\"false\"", "android:allowBackup=\"true\""), "sync") }
        refuses("key-value backup replacing Notes") { checkXml(main.replace("android:fullBackupOnly=\"true\"", "")) }
        refuses("uninstall keep-data choice removed") { checkXml(main.replace("android:hasFragileUserData=\"true\"", "")) }
        refuses("cleartext on") { checkXml(main.replace("android:usesCleartextTraffic=\"false\"", "android:usesCleartextTraffic=\"true\"")) }
        refuses("missing data extraction rules") { checkXml(main.replace("android:dataExtractionRules=\"@xml/rapier_transfer\"", "")) }
        refuses("custom backup agent") { checkXml(main.replace("app.rapier.RapierBackupAgent", "uploader")) }
        refuses("missing peer visibility") { checkXml(main.replace("app.rapier.sync\"/>", "stranger\"/>")) }
        refuses("required permission SDK-limited") { checkXml(main.replace("<uses-permission ", "<uses-permission android:maxSdkVersion=\"29\" ")) }
        refuses("duplicate permission") { checkXml(main.replace("</manifest>", "<uses-permission android:name=\"android.permission.RECORD_AUDIO\"/></manifest>")) }
        for (level in listOf("normal", "dangerous", "signature|privileged")) {
            refuses("service permission $level") { checkXml(sync.replace("protectionLevel=\"signature\"", "protectionLevel=\"$level\""), "sync") }
        }
        refuses("unprotected exported service") { checkXml(sync.replace("android:permission=\"app.rapier.sync.permission.SYNC\"", ""), "sync") }
        refuses("disabled service") { checkXml(sync.replace("<service ", "<service android:enabled=\"false\" "), "sync") }
        refuses("foreign exported companion provider") { checkXml(sync.replace("</application>", "<provider android:name=\"stranger\" android:exported=\"true\"/></application>"), "sync") }
        yes("XML namespace alias, no prefix assumption") { checkXml(main.replace("xmlns:android", "xmlns:a").replace("android:", "a:")) }
        yes("permission-like words in comment confer no capability") { checkXml(main.replace("</manifest>", "<!-- android.permission.CAMERA --></manifest>")) }
        refuses("external entity/DOCTYPE") { checkXml("<!DOCTYPE manifest [<!ENTITY ex SYSTEM 'file:///no-such-secret'>]>" + main) }
        for (suffix in listOf("", ".debug", ".alpha")) yes("measured dependency merge rapier$suffix") { checkXml(measured(suffix), "rapier", suffix) }
        fun refusesWith(label: String, needle: String, body: () -> Unit) {
            val message = try { body(); null } catch (e: Exception) { e.message.orEmpty() }
            check(message != null) { "FAIL accepted $label" }
            check(needle in message) { "FAIL refused $label for another reason: $message" }
            count++; println("PASS refused $label: ${message.lineSequence().first()}")
        }
        refusesWith("INTERNET in Rapier, whatever the list says", "never a Rapier permission") {
            checkXml(main.replace("</manifest>", "<uses-permission android:name=\"android.permission.INTERNET\"/></manifest>"))
        }
        refusesWith("INTERNET beside the plug-in pack's measured merge", "never a Rapier permission") {
            checkXml(measured("").replace("</manifest>", "<uses-permission android:name=\"android.permission.INTERNET\"/></manifest>"))
        }
        refuses("namespaced permission element") { checkXml(main.replace("</manifest>", "<p:uses-permission xmlns:p=\"urn:rapier:p5\" android:name=\"android.permission.CAMERA\"/></manifest>")) }
        refuses("default namespace on the manifest") { checkXml(main.replace("<manifest ", "<manifest xmlns=\"urn:rapier:p5\" ")) }
        refuses("numeric character reference in a permission") { checkXml(main.replace("</manifest>", "<uses-permission android:name=\"android.permission.VI&#66;RATE\"/></manifest>")) }
        refuses("permission request without the android namespace") { checkXml(main.replace("</manifest>", "<uses-permission name=\"android.permission.CAMERA\"/></manifest>")) }
        val dynamic = measured("")
        refuses("dynamic-receiver permission weakened") { checkXml(dynamic.replace("protectionLevel=\"signature\"", "protectionLevel=\"normal\"")) }
        refuses("dynamic-receiver permission requested but defined by nobody here") { checkXml(dynamic.replace(Regex("<permission [^>]+/>"), "")) }
        refuses("unreviewed permission definition") { checkXml(dynamic.replace("</manifest>", "<permission android:name=\"sample.UNREVIEWED\" android:protectionLevel=\"signature\"/></manifest>")) }
        refuses("another variant's dynamic-receiver permission") { checkXml(measured(".debug").replace("app.rapier.debug.DYNAMIC", "app.rapier.DYNAMIC"), "rapier", ".debug") }
        refuses("empty file") { checkXml("") }
        refuses("not a manifest") { checkXml("<something/>") }
        val old = File(repo, "android/privacy-res/xml/rapier_no_backup.xml")
        val modern = File(repo, "android/privacy-res/xml/rapier_no_transfer.xml")
        yes("canonical companion backup exclusion") { ManifestPolicy.verifyBackup(old, modern) }
        yes("Watercolor keeps private data out of backup") { ManifestPolicy.verifyBackup(old, modern, "watercolor") }
        val bad = File(work, "backup.xml")
        refuses("device transfer without root exclusion") {
            val full = modern.readText()
            val start = full.indexOf("<device-transfer>")
            bad.writeText(full.take(start) + full.substring(start).replaceFirst("<exclude domain=\"root\" path=\".\" />", ""))
            ManifestPolicy.verifyBackup(old, bad)
        }
        refuses("unreviewed cross-platform transfer") {
            bad.writeText(modern.readText().replace("</data-extraction-rules>", "<cross-platform-transfer platform=\"ios\"/></data-extraction-rules>"))
            ManifestPolicy.verifyBackup(old, bad)
        }
        val notesOld = File(repo, "android/privacy-res/xml/rapier_backup.xml")
        val notesModern = File(repo, "android/privacy-res/xml/rapier_transfer.xml")
        yes("Notes and palettes allow-list, encrypted cloud and complete transfer") { ManifestPolicy.verifyBackup(notesOld, notesModern, "rapier") }
        for ((label, from, to) in listOf(
            Triple("cloud without encryption", "disableIfNoEncryptionCapabilities=\"true\"", "disableIfNoEncryptionCapabilities=\"false\""),
            Triple("WebView data inclusion", "path=\"notes/\"", "path=\"app_webview/\""),
            Triple("shared preference dump", "domain=\"file\"", "domain=\"sharedpref\""),
            Triple("widened Notes root", "path=\"notes/\"", "path=\".\""),
            Triple("missing saved palettes", "<include domain=\"file\" path=\"android-backup/water-palettes.json\" />", ""),
            Triple("unstaged saved palettes", "path=\"android-backup/water-palettes.json\"", "path=\"water-palettes.json\""),
            Triple("lost Sync secret exclusion", "<exclude domain=\"file\" path=\"notes/.rapier-sync.json\" />", ""),
            Triple("invented mode", "device-transfer", "cross-platform-transfer")
        )) refuses(label) {
            bad.writeText(notesModern.readText().replace(from, to)); ManifestPolicy.verifyBackup(notesOld, bad, "rapier")
        }
        val badOld = File(work, "legacy.xml")
        for (flag in listOf("", "clientSideEncryption|deviceToDeviceTransfer")) refuses("legacy flag changed to '$flag'") {
            badOld.writeText(notesOld.readText().replace("requireFlags=\"clientSideEncryption\"", "requireFlags=\"$flag\""))
            ManifestPolicy.verifyBackup(badOld, notesModern, "rapier")
        }
        refuses("undeclared token file") {
            bad.writeText(notesModern.readText().replace("</cloud-backup>", "<include domain=\"file\" path=\"tokens.json\" /></cloud-backup>"))
            ManifestPolicy.verifyBackup(notesOld, bad, "rapier")
        }
        refuses("weakened palette cloud encryption") {
            badOld.writeText(notesOld.readText().replace("path=\"android-backup/water-palettes.json\" requireFlags=\"clientSideEncryption\"", "path=\"android-backup/water-palettes.json\""))
            ManifestPolicy.verifyBackup(badOld, notesModern, "rapier")
        }
        refuses("unreviewed companion exclusion attribute") {
            bad.writeText(modern.readText().replace("<exclude ", "<exclude requireFlags=\"clientSideEncryption\" "))
            ManifestPolicy.verifyBackup(old, bad, "sync")
        }
        println("PASS $count manifest-policy checks. Synthetic merged-shaped XML + real backup resources; AGP/installed permissions NOT measured.")
    } finally { work.deleteRecursively() }
}
