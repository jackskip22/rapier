package rapier.build

import java.io.File
import javax.xml.XMLConstants
import javax.xml.parsers.DocumentBuilderFactory
import org.w3c.dom.Element

object ManifestPolicy {
    const val MAIN_PACKAGE = "app.rapier"
    const val COMPANION_PACKAGE = "app.rapier.sync"
    const val WATERCOLOR_PACKAGE = "app.watercolor"
    private const val ANDROID = "http://schemas.android.com/apk/res/android"
    private const val TOOLS = "http://schemas.android.com/tools"
    private val suffixes = setOf("", ".debug", ".alpha")
    val backupDomains = setOf("root", "file", "database", "sharedpref", "external",
        "device_root", "device_file", "device_database", "device_sharedpref")

    private val ordinary = setOf("android.permission.SCHEDULE_EXACT_ALARM", "android.permission.POST_NOTIFICATIONS",
        "android.permission.RECORD_AUDIO", "android.permission.RECEIVE_BOOT_COMPLETED", "android.permission.VIBRATE")
    private const val NETWORK_STATE = "android.permission.ACCESS_NETWORK_STATE"
    private val pluginPack = setOf("android.permission.FOREGROUND_SERVICE", "android.permission.FOREGROUND_SERVICE_DATA_SYNC",
        "android.permission.WAKE_LOCK")
    private const val PLAYBACK = "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK"

    private const val CAPTURE = "android.permission.FOREGROUND_SERVICE_MICROPHONE"
    private const val EXTRACTION = "com.google.android.play.core.assetpacks.ExtractionForegroundService"

    private val outboxPermissions = setOf(NETWORK_STATE, "android.permission.WAKE_LOCK", "android.permission.RECEIVE_BOOT_COMPLETED")
    private const val OUTBOX_JOB = "androidx.work.impl.background.systemjob.SystemJobService"
    private const val OUTBOX_RESCHEDULE = "androidx.work.impl.background.systemalarm.RescheduleReceiver"
    private const val OUTBOX_FORCE_STOP = "androidx.work.impl.utils.ForceStopRunnable\$BroadcastReceiver"
    private const val OUTBOX_ENTITLEMENT = "app.rapier.RapierSyncEntitlementService"

    private fun packageBase(side: String): String = when (side) {
        "rapier" -> MAIN_PACKAGE
        "watercolor" -> WATERCOLOR_PACKAGE
        "sync" -> COMPANION_PACKAGE
        else -> fail("unknown package role")
    }

    private fun requiredPermissions(side: String, permission: String, outboxEnabled: Boolean = false): Set<String> = when (side) {
        "rapier" -> ordinary + permission
        "watercolor" -> setOf("com.android.vending.BILLING")
        else -> setOf("android.permission.INTERNET", permission) + if (outboxEnabled) outboxPermissions else emptySet()
    }

    fun verifyPermissionList(side: String, applicationId: String, names: List<String>, outboxEnabled: Boolean = false): Set<String> {
        require(side in setOf("rapier", "watercolor", "sync")) { "Unknown package role" }
        val base = packageBase(side)
        val suffix = applicationId.removePrefix(base)
        if (!applicationId.startsWith(base) || suffix !in suffixes) fail("unexpected application identity")
        val permission = "$COMPANION_PACKAGE$suffix.permission.SYNC"
        if (side != "sync" && "android.permission.INTERNET" in names) fail("INTERNET is never a Rapier permission, whatever the list says")
        val allowed = when (side) {
            "rapier" -> ordinary + setOf("com.android.vending.BILLING", "$applicationId.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION", permission, NETWORK_STATE, "android.permission.USE_BIOMETRIC", PLAYBACK, CAPTURE) + pluginPack
            "watercolor" -> setOf("com.android.vending.BILLING", "$applicationId.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION")
            else -> setOf("android.permission.INTERNET", "android.permission.POST_NOTIFICATIONS", permission) + if (outboxEnabled) outboxPermissions else emptySet()
        }
        val required = requiredPermissions(side, permission, outboxEnabled)
        val unexpected = names.toSet() - allowed
        if (unexpected.isNotEmpty()) fail("permissions not on the $side allow-list: ${unexpected.sorted().joinToString()}")
        if (names.size != names.toSet().size) fail("duplicate permission declarations")
        if (!names.containsAll(required)) fail("required permission is missing")
        return names.toSet()
    }

    private fun xml(file: File): Element {
        require(file.isFile && file.length() in 1..2_000_000) { "Missing or oversized XML: ${file.name}" }
        val factory = DocumentBuilderFactory.newInstance().apply {
            isNamespaceAware = true
            setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true)
            setFeature("http://apache.org/xml/features/disallow-doctype-decl", true)
            setFeature("http://xml.org/sax/features/external-general-entities", false)
            setFeature("http://xml.org/sax/features/external-parameter-entities", false)
            setAttribute(XMLConstants.ACCESS_EXTERNAL_DTD, "")
            setAttribute(XMLConstants.ACCESS_EXTERNAL_SCHEMA, "")
            isXIncludeAware = false
            isExpandEntityReferences = false
        }
        return factory.newDocumentBuilder().parse(file).documentElement
    }
    private fun Element.children(): List<Element> = (0 until childNodes.length)
        .map { childNodes.item(it) }.filterIsInstance<Element>()
    private fun Element.android(name: String) = getAttributeNS(ANDROID, name)
    private fun Element.onlyAndroidAttributes(names: Set<String>) = attributes.length == names.size && (0 until attributes.length).all {
        val attribute = attributes.item(it)
        attribute.namespaceURI == ANDROID && attribute.localName in names
    }
    private fun Element.all(): List<Element> = listOf(this) + children().flatMap { it.all() }
    private fun fail(message: String): Nothing = throw IllegalArgumentException("Android boundary refused: $message")

    fun verify(file: File, side: String, applicationId: String, outboxEnabled: Boolean = false): Set<String> {
        if (side !in setOf("rapier", "watercolor", "sync")) fail("unknown package role")
        val base = packageBase(side)
        val suffix = applicationId.removePrefix(base)
        if (!applicationId.startsWith(base) || suffix !in suffixes) fail("unexpected application identity")
        val syncPackage = "$COMPANION_PACKAGE$suffix"
        val peer = if (side == "rapier") syncPackage else "$MAIN_PACKAGE$suffix"
        val permission = "$syncPackage.permission.SYNC"
        val dynamicReceiver = "$applicationId.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"
        val root = xml(file)
        if (root.tagName != "manifest" || root.getAttribute("package") != applicationId) fail("wrong merged package")
        for (element in root.all()) {
            if (!element.namespaceURI.isNullOrEmpty()) fail("namespaced manifest element <${element.tagName}>")
            for (i in 0 until element.attributes.length) {
                val attribute = element.attributes.item(i)
                if (attribute.namespaceURI == TOOLS || attribute.nodeValue.contains("\${")) fail("unmerged input")
                if (attribute.localName in setOf("sharedUserId", "sharedUserMaxSdkVersion")) fail("shared UID collapses the boundary")
            }
        }
        val requests = root.children().filter { it.tagName.startsWith("uses-permission") }
        if (requests.any { it.tagName !in setOf("uses-permission", "uses-permission-sdk-23", "uses-permission-sdk-m") }) fail("unknown permission element")
        val names = requests.map { it.android("name") }
        verifyPermissionList(side, applicationId, names, outboxEnabled)
        val required = requiredPermissions(side, permission, outboxEnabled)
        if (!names.containsAll(required)) fail("required permission is missing")
        if (requests.any { it.android("name") in required && (it.tagName != "uses-permission" || it.hasAttributeNS(ANDROID, "maxSdkVersion")) }) fail("required permission is platform-limited")
        val declarations = root.children().filter { it.tagName == "permission" }
        val permittedDeclarations = if (side == "sync") setOf(permission) else setOf(dynamicReceiver)
        for (declaration in declarations) {
            if (declaration.android("name") !in permittedDeclarations || declaration.android("protectionLevel") !in setOf("signature", "2", "0x2")) fail("unexpected or weakened custom permission")
        }
        if (declarations.map { it.android("name") }.distinct().size != declarations.size) fail("duplicate custom permission")
        if (side == "sync" && declarations.none { it.android("name") == permission }) fail("Sync must own its signature permission")
        if (side != "sync" && dynamicReceiver in names && declarations.none { it.android("name") == dynamicReceiver }) fail("the dynamic-receiver permission is requested but not defined here")
        if (root.children().any { it.tagName in setOf("permission-tree", "permission-group", "instrumentation") }) fail("unexpected manifest authority")
        val app = root.children().singleOrNull { it.tagName == "application" } ?: fail("missing application")
        if (app.android("usesCleartextTraffic") != "false" || app.android("restoreAnyVersion") == "true") fail("cleartext/unreviewed restore policy")
        if (side == "rapier") {
            val entitlement = app.children().filter { it.tagName == "service" && it.android("name") == OUTBOX_ENTITLEMENT }
            if (entitlement.size > 1 || outboxEnabled && entitlement.size != 1) fail("one background entitlement owner required")
            for (service in entitlement) {
                if (!service.onlyAndroidAttributes(setOf("name", "exported", "enabled", "permission")) ||
                    service.android("exported") != "true" || service.android("permission") != permission ||
                    service.android("enabled") != outboxEnabled.toString() || service.children().isNotEmpty())
                    fail("background entitlement boundary changed")
            }
            for (service in app.children().filter { it.tagName == "service" && it.android("name") == "app.rapier.RapierPlaybackService" }) {
                val off = !service.hasAttributeNS(ANDROID, "foregroundServiceType") && PLAYBACK !in names
                if (service.android("exported") != "false" || (!off && (service.android("foregroundServiceType") != "mediaPlayback" ||
                    !names.containsAll(listOf(PLAYBACK, "android.permission.FOREGROUND_SERVICE", "android.permission.WAKE_LOCK"))))) fail("local playback boundary changed")
            }
            for (service in app.children().filter { it.tagName == "service" && it.android("name") == "app.rapier.VoiceCaptureService" }) {
                val off = !service.hasAttributeNS(ANDROID, "foregroundServiceType") && CAPTURE !in names
                if (service.android("exported") != "false" || (!off && (service.android("foregroundServiceType") != "microphone" ||
                    !names.containsAll(listOf(CAPTURE, "android.permission.FOREGROUND_SERVICE", "android.permission.RECORD_AUDIO"))))) fail("voice capture boundary changed")
            }
            for (service in app.children().filter { it.tagName == "service" && it.android("name") == EXTRACTION }) {
                if (service.android("exported") != "false" || service.android("foregroundServiceType") != "dataSync" ||
                    !names.containsAll(listOf("android.permission.FOREGROUND_SERVICE", "android.permission.FOREGROUND_SERVICE_DATA_SYNC")))
                    fail("Play pack extraction needs its dataSync foreground declaration")
            }
            for (service in app.children().filter { it.tagName == "service" &&
                it.children().any { f -> f.tagName == "intent-filter" && f.children().any { a -> a.android("name") == "android.app.appfunctions.AppFunctionService" } } }) {
                if (service.android("name") != "app.rapier.RapierAgentService" || service.android("exported") != "true" ||
                    service.android("permission") != "android.permission.BIND_APP_FUNCTION_SERVICE" || service.hasAttributeNS(ANDROID, "process") ||
                    service.android("isolatedProcess") == "true" ||
                    service.children().filter { it.tagName == "property" }.map { it.android("name") to it.android("value") } != listOf("android.app.appfunctions" to "app_functions.xml",
                        "android.app.appfunctions.schema" to "app_functions_schema.xsd", "android.app.appfunctions.v2" to "app_functions_v2.xml"))
                    fail("on-device agent boundary changed")
            }
            if (app.android("allowBackup") != "true" || app.android("fullBackupOnly") != "true" ||
                app.android("backupAgent") != "app.rapier.RapierBackupAgent" || app.android("hasFragileUserData") != "true") fail("Notes backup owner or keep-data policy changed")
            if (app.android("fullBackupContent") != "@xml/rapier_backup" || app.android("dataExtractionRules") != "@xml/rapier_transfer") fail("explicit Notes backup rules required")
        } else {
            if (app.android("allowBackup") != "false" || app.hasAttributeNS(ANDROID, "backupAgent")) fail("companion credentials must not be backed up")
            if (app.android("fullBackupContent") != "@xml/rapier_no_backup" || app.android("dataExtractionRules") != "@xml/rapier_no_transfer") fail("explicit companion exclusions required")
        }
        if (side == "watercolor") verifyWatercolor(root, app, applicationId)
        if (side == "sync") {
            val service = app.children().singleOrNull { it.tagName == "service" && it.android("name") == "app.rapier.sync.SyncService" }
                ?: fail("one SyncService required")
            if (service.android("exported") != "true" || service.android("permission") != permission ||
                service.android("enabled") == "false" || service.android("isolatedProcess") == "true") fail("service boundary changed")
            fun callback(element: Element): Boolean {
                val name = element.android("name")
                if (name !in setOf("app.rapier.sync.DropboxCallbackActivity", "app.rapier.sync.DriveCallbackActivity", "app.rapier.sync.OneDriveCallbackActivity", "app.rapier.sync.ICloudCallbackActivity", "app.rapier.sync.GitHubCallbackActivity", "app.rapier.sync.CloudflareCallbackActivity", "app.rapier.sync.WorkspaceCallbackActivity")) return false
                if (element.android("exported") != "true" || element.android("enabled") !in setOf("true", "false") ||
                    element.android("noHistory") != "true" || element.android("excludeFromRecents") != "true" || element.android("theme") != "@android:style/Theme.NoDisplay") return false
                fun onlyAttributes(node: Element, names: Set<String>) = (0 until node.attributes.length).all {
                    val attribute = node.attributes.item(it)
                    attribute.namespaceURI == ANDROID && attribute.localName in names
                }
                if (!onlyAttributes(element, setOf("name", "exported", "enabled", "noHistory", "excludeFromRecents", "theme"))) return false
                val filter = element.children().singleOrNull()?.takeIf { it.tagName == "intent-filter" } ?: return false
                if (!onlyAttributes(filter, setOf("autoVerify"))) return false
                val members = filter.children()
                if (members.size != 4 || members.count { it.tagName == "action" && it.android("name") == "android.intent.action.VIEW" } != 1 ||
                    members.filter { it.tagName == "category" }.map { it.android("name") }.toSet() != setOf("android.intent.category.DEFAULT", "android.intent.category.BROWSABLE")) return false
                if (members.any { it.children().isNotEmpty() || it.tagName in setOf("action", "category") && !onlyAttributes(it, setOf("name")) }) return false
                val data = members.singleOrNull { it.tagName == "data" } ?: return false
                val keys = (0 until data.attributes.length).map { data.attributes.item(it) }
                val web = name in setOf("app.rapier.sync.DropboxCallbackActivity", "app.rapier.sync.OneDriveCallbackActivity", "app.rapier.sync.ICloudCallbackActivity", "app.rapier.sync.GitHubCallbackActivity", "app.rapier.sync.CloudflareCallbackActivity", "app.rapier.sync.WorkspaceCallbackActivity")
                if (name == "app.rapier.sync.GitHubCallbackActivity" &&
                    (data.android("host") != "rapier.website" || data.android("path") != "/sync/github" ||
                        !outboxEnabled && element.android("enabled") != "false")) return false
                if (name == "app.rapier.sync.WorkspaceCallbackActivity" && (data.android("host") != "rapier.website" || data.android("path") != "/sync/workspace")) return false
                val allowed = if (web) setOf("scheme", "host", "path") else setOf("scheme", "path")
                if (keys.size != allowed.size || keys.any { it.namespaceURI != ANDROID || it.localName !in allowed }) return false
                val path = data.android("path")
                if (!path.startsWith("/") || path.startsWith("//") || path.any { it <= ' ' || it in "?#\\" }) return false
                if (element.android("enabled") == "true" && (data.android("host") == "invalid" || data.android("scheme") == "invalid.invalid")) return false
                return when {
                    web -> data.android("scheme") == "https" && Regex("[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?").matches(data.android("host")) && filter.android("autoVerify") == "true"
                    else -> Regex("[a-z][a-z0-9+-]*(?:\\.[a-z0-9+-]+)+").matches(data.android("scheme")) && filter.android("autoVerify").isEmpty()
                }
            }
            fun googleResolution(element: Element): Boolean =
                element.android("name") == "com.google.android.gms.common.api.GoogleApiActivity" &&
                    element.android("exported") == "false" &&
                    element.android("theme") == "@android:style/Theme.Translucent.NoTitleBar" &&
                    element.children().isEmpty() && element.attributes.length == 3 &&
                    (0 until element.attributes.length).all {
                        val attribute = element.attributes.item(it)
                        attribute.namespaceURI == ANDROID && attribute.localName in setOf("name", "exported", "theme")
                    }
            fun reviewedActivity(element: Element): Boolean = googleResolution(element) || element.android("name") == "app.rapier.sync.SyncActivity" ||
                (element.android("name") == "app.rapier.sync.ProviderSetupActivity" &&
                    element.android("exported") == "false" && element.children().none { it.tagName == "intent-filter" }) ||
                (element.android("name") == "app.rapier.sync.SigningNoticeAskActivity" &&
                    element.android("exported") == "true" && element.android("permission") == permission &&
                    element.children().isEmpty())
            fun outboxEntry(element: Element): Boolean {
                if (!outboxEnabled) return false
                return when (element.android("name")) {
                    OUTBOX_JOB -> element.tagName == "service" &&
                        element.onlyAndroidAttributes(setOf("name", "directBootAware", "enabled", "exported", "permission")) &&
                        element.android("directBootAware") == "false" &&
                        element.android("enabled") in setOf("true", "@bool/enable_system_job_service_default") &&
                        element.android("exported") == "true" && element.android("permission") == "android.permission.BIND_JOB_SERVICE" &&
                        element.children().isEmpty()
                    OUTBOX_FORCE_STOP -> element.tagName == "receiver" &&
                        element.onlyAndroidAttributes(setOf("name", "directBootAware", "enabled", "exported")) &&
                        element.android("directBootAware") == "false" && element.android("enabled") == "true" &&
                        element.android("exported") == "false" && element.children().isEmpty()
                    OUTBOX_RESCHEDULE -> {
                        val filter = element.children().singleOrNull()
                        val action = filter?.children()?.singleOrNull()
                        element.tagName == "receiver" && element.onlyAndroidAttributes(setOf("name", "directBootAware", "enabled", "exported")) &&
                            element.android("directBootAware") == "false" && element.android("enabled") == "false" && element.android("exported") == "false" &&
                            filter?.tagName == "intent-filter" && filter.attributes.length == 0 && action?.tagName == "action" &&
                            action.onlyAndroidAttributes(setOf("name")) && action.android("name") == "android.intent.action.BOOT_COMPLETED" && action.children().isEmpty()
                    }
                    else -> false
                }
            }
            if (outboxEnabled) for ((tag, name) in listOf("service" to OUTBOX_JOB, "receiver" to OUTBOX_RESCHEDULE, "receiver" to OUTBOX_FORCE_STOP)) {
                if (app.children().count { it.tagName == tag && it.android("name") == name && outboxEntry(it) } != 1)
                    fail("one exact background sync $tag required: $name")
            }
            if (app.children().any { it.tagName in setOf("provider", "activity-alias") ||
                (it.tagName == "receiver" && !outboxEntry(it)) ||
                (it.tagName == "service" && it !== service && !outboxEntry(it)) ||
                (it.tagName == "activity" && !reviewedActivity(it) && !callback(it)) }) fail("unreviewed companion entry point")
        }
        val visible = root.children().filter { it.tagName == "queries" }.flatMap { it.children() }
            .filter { it.tagName == "package" }.map { it.android("name") }
        if (side != "watercolor" && peer !in visible) fail("the exact peer is invisible to certificate checks")
        return names.toSet()
    }

    private fun verifyWatercolor(root: Element, app: Element, applicationId: String) {
        val componentTypes = setOf("activity", "activity-alias", "service", "receiver", "provider")
        val own = setOf("app.rapier.MainActivity", "app.rapier.RapierLaunchActivity", "app.rapier.IconBlack")
        val components = app.children().filter { it.tagName in componentTypes }
        if (components.any { it.android("name").startsWith("app.rapier.") && it.android("name") !in own })
            fail("Watercolor contains a Notes, Sync, agent or other app entry point")
        if (components.any { it.tagName in setOf("service", "receiver") })
            fail("Watercolor declares an unused service or receiver")
        if (app.android("name") != "app.rapier.RapierApplication") fail("Watercolor must use the shared application")
        val activity = components.singleOrNull { it.tagName == "activity" && it.android("name") == "app.rapier.MainActivity" }
            ?: fail("Watercolor must use the shared activity")
        if (activity.android("exported") != "true" || activity.android("showWhenLocked") == "true" || activity.android("turnScreenOn") == "true")
            fail("Watercolor cannot open over the lock screen")
        val filters = activity.children().filter { it.tagName == "intent-filter" }
        if (filters.size != 1) fail("Watercolor must open only painting files")
        val members = filters.single().children()
        val actions = members.filter { it.tagName == "action" }.map { it.android("name") }
        val categories = members.filter { it.tagName == "category" }.map { it.android("name") }
        val data = members.filter { it.tagName == "data" }
        if (actions != listOf("android.intent.action.VIEW") || categories != listOf("android.intent.category.DEFAULT") ||
            data.map { it.android("scheme") }.filter { it.isNotEmpty() } != listOf("content") ||
            data.map { it.android("mimeType") }.filter { it.isNotEmpty() }.toSet() !=
                setOf("image/*"))
            fail("Watercolor has a non-painting intent")
        val launch = components.singleOrNull { it.tagName == "activity" && it.android("name") == "app.rapier.RapierLaunchActivity" }
            ?: fail("Watercolor has no shared launcher")
        if (launch.android("exported") != "false" || launch.hasAttributeNS(ANDROID, "showWhenLocked")) fail("Watercolor launcher is not private")
        val alias = components.singleOrNull { it.tagName == "activity-alias" && it.android("name") == "app.rapier.IconBlack" }
            ?: fail("Watercolor has no launcher entry")
        if (alias.android("targetActivity") != "app.rapier.RapierLaunchActivity" || alias.android("exported") != "true" || alias.android("enabled") != "true")
            fail("Watercolor launcher target changed")
        val launcher = alias.children().singleOrNull { it.tagName == "intent-filter" }?.children() ?: fail("Watercolor has no launcher intent")
        if (launcher.size != 2 || launcher.none { it.tagName == "action" && it.android("name") == "android.intent.action.MAIN" } ||
            launcher.none { it.tagName == "category" && it.android("name") == "android.intent.category.LAUNCHER" }) fail("Watercolor launcher intent changed")
        if (app.all().any { it.tagName == "meta-data" && it.android("name") == "android.app.shortcuts" }) fail("Watercolor contains Notes shortcuts")
        val provider = components.singleOrNull { it.tagName == "provider" && it.android("name") == "androidx.core.content.FileProvider" }
            ?: fail("Watercolor needs its shared file export provider")
        if (provider.android("authorities") != "$applicationId.fileprovider" || provider.android("exported") != "false" || provider.android("grantUriPermissions") != "true")
            fail("Watercolor file export authority changed")
        val queries = root.children().filter { it.tagName == "queries" }.flatMap { it.children() }
        if (queries.size != 1 || queries.single().tagName != "package" || queries.single().android("name") != "com.android.vending")
            fail("Watercolor queries an unused app or service")
        if (root.children().any { it.tagName == "uses-feature" && it.android("name") == "android.hardware.microphone" }) fail("Watercolor declares a microphone")
    }

    fun verifyBackup(legacy: File, modern: File, side: String = "sync") {
        require(side in setOf("rapier", "watercolor", "sync")) { "Unknown backup package role" }
        val includes = setOf("notes/", "android-backup/manifest.json", "android-backup/settings.json", "android-backup/water-palettes.json")
        val excludes = setOf("notes/.rapier-sync.json", "notes/.rapier-owner.json", "notes/.rapier-index.json", "notes/thumbs/", "notes/rapier-backup.json")
        fun attributes(element: Element): Map<String, String> = (0 until element.attributes.length).associate {
            val attribute = element.attributes.item(it)
            if (!attribute.namespaceURI.isNullOrEmpty()) fail("namespaced backup attribute")
            attribute.nodeName to attribute.nodeValue
        }
        fun allowlisted(section: Element, legacyFlags: Boolean) {
            val expected = mutableListOf<Pair<String, Map<String, String>>>()
            for (path in includes) for (flag in if (legacyFlags) listOf("clientSideEncryption", "deviceToDeviceTransfer") else listOf("")) {
                expected.add("include" to buildMap { put("domain", "file"); put("path", path); if (flag.isNotEmpty()) put("requireFlags", flag) })
            }
            for (path in excludes) expected.add("exclude" to mapOf("domain" to "file", "path" to path))
            val actual = section.children().map { it.tagName to attributes(it) }
            if (actual.size != expected.size || actual.toSet() != expected.toSet()) fail("Notes backup allow-list or encryption flag changed")
        }
        fun excluded(section: Element) {
            val entries = section.children()
            if (entries.size != backupDomains.size || entries.any { it.tagName != "exclude" || attributes(it) != mapOf("domain" to it.getAttribute("domain"), "path" to ".") } ||
                entries.map { it.getAttribute("domain") }.toSet() != backupDomains) fail("backup mode does not exclude all private-data domains")
        }
        val old = xml(legacy)
        if (old.tagName != "full-backup-content") fail("invalid legacy backup rules")
        val new = xml(modern)
        for (root in listOf(old, new)) for (element in root.all()) {
            if (!element.namespaceURI.isNullOrEmpty()) fail("namespaced backup element")
            if (element.children().isNotEmpty() && element !== root && element.tagName !in setOf("cloud-backup", "device-transfer")) fail("nested backup member")
        }
        if (attributes(old).isNotEmpty() || attributes(new).isNotEmpty()) fail("unreviewed backup root attribute")
        if (new.tagName != "data-extraction-rules" || new.children().map { it.tagName }.sorted() != listOf("cloud-backup", "device-transfer")) fail("invalid backup/transfer modes")
        if (side != "rapier") {
            excluded(old)
            new.children().forEach { if (attributes(it).isNotEmpty()) fail("unreviewed companion backup mode"); excluded(it) }
        } else {
            allowlisted(old, true)
            for (section in new.children()) {
                val expected = if (section.tagName == "cloud-backup") mapOf("disableIfNoEncryptionCapabilities" to "true") else emptyMap()
                if (attributes(section) != expected) fail("cloud backup must require encryption")
                allowlisted(section, false)
            }
        }
    }
}
