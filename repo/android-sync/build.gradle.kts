import com.android.build.api.artifact.SingleArtifact
import java.net.URI

plugins { id("com.android.application") version "9.3.1" }

fun prop(name: String): String? = ((findProperty(name) as String?) ?: System.getenv(name))?.takeIf { it.isNotBlank() }
val outboxQualified = (prop("RAPIER_SYNC_OUTBOX_ENABLED") ?: "true") == "true"

val familyPeerPackage = "app.rapier"

android {
    namespace = "app.rapier.sync"
    compileSdk = 37
    defaultConfig {
        applicationId = "app.rapier.sync"
        minSdk = 29
        targetSdk = 37
        versionCode = 2000
        versionName = "0.2.0"
        buildConfigField("boolean", "OUTBOX_ENABLED", outboxQualified.toString())
        manifestPlaceholders["rapierPackage"] = familyPeerPackage
        fun registration(service: String, client: Regex) {
            val key = service.uppercase()
            val id = prop("RAPIER_${key}_CLIENT_ID") ?: ""
            val callback = (prop("RAPIER_${key}_REDIRECT") ?: "").takeIf { id.isNotEmpty() }?.let { URI(it) }
            if (id.isNotEmpty() && !client.matches(id)) throw GradleException("RAPIER_${key}_CLIENT_ID is not a public client id")
            val https = callback != null && callback.scheme == "https" && !callback.host.isNullOrEmpty() && callback.port == -1
            if (callback != null && (!https || callback.rawPath.isNullOrEmpty() || !callback.rawPath.startsWith("/") ||
                    callback.rawQuery != null || callback.rawFragment != null || callback.rawUserInfo != null))
                throw GradleException("RAPIER_${key}_REDIRECT must be an exact https://host/path URI")
            buildConfigField("String", "${key}_CLIENT_ID", "\"" + (if (callback != null) id else "") + "\"")
            buildConfigField("String", "${key}_REDIRECT", "\"" + (callback?.toString() ?: "") + "\"")
            manifestPlaceholders["${service}CallbackEnabled"] = (callback != null).toString()
            manifestPlaceholders["${service}CallbackHost"] = callback?.host ?: "invalid"
            manifestPlaceholders["${service}CallbackScheme"] = callback?.scheme ?: "invalid.invalid"
            manifestPlaceholders["${service}CallbackPath"] = callback?.rawPath ?: "/"
        }
        registration("dropbox", Regex("[A-Za-z0-9_-]{1,256}"))
        val githubClient = prop("RAPIER_GITHUB_CLIENT_ID") ?: "Iv23liOJVS6E01tCaN5Y"
        val githubSlug = prop("RAPIER_GITHUB_APP_SLUG") ?: "rapier-sync"
        val githubApp = prop("RAPIER_GITHUB_APP_ID") ?: "6056969"
        val githubAppId = githubApp.toLongOrNull()
        val githubConfigured = listOf(githubClient, githubSlug, githubApp).any { it.isNotEmpty() }
        if (githubConfigured && (!Regex("[A-Za-z0-9_.-]{1,256}").matches(githubClient) || githubClient.contains("PLACEHOLDER", true) ||
                !Regex("[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?").matches(githubSlug) ||
                !Regex("[1-9][0-9]{0,15}").matches(githubApp) || githubAppId == null || githubAppId !in 1L..9_007_199_254_740_991L))
            throw GradleException("Supply the GitHub App's public RAPIER_GITHUB_CLIENT_ID, RAPIER_GITHUB_APP_SLUG and numeric RAPIER_GITHUB_APP_ID together")
        buildConfigField("String", "GITHUB_CLIENT_ID", "\"" + githubClient + "\"")
        buildConfigField("String", "GITHUB_APP_SLUG", "\"" + githubSlug + "\"")
        buildConfigField("long", "GITHUB_APP_ID", (githubAppId ?: 0L).toString() + "L")
        manifestPlaceholders["githubCallbackEnabled"] = (outboxQualified && githubConfigured).toString()
        val workspace = prop("RAPIER_WORKSPACE_QUALIFIED") == "true"
        buildConfigField("boolean", "WORKSPACE_QUALIFIED", workspace.toString())
        manifestPlaceholders["workspaceCallbackEnabled"] = workspace.toString()
        buildConfigField("boolean", "DRIVE_ANDROID_AUTH_READY", (prop("RAPIER_DRIVE_ANDROID_AUTH_READY") == "true").toString())
        registration("onedrive", Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"))
        val webConfig = rootProject.file("../notes/sync-config.mjs").takeIf { it.isFile }?.readText() ?: ""
        val webICloud = Regex("icloud: Object\\.freeze\\(\\{containerId: '([^']+)', apiToken: '([0-9a-f]{64})', environment: '(production|development)'").find(webConfig)
        val icloudContainer = prop("RAPIER_ICLOUD_CONTAINER_ID") ?: webICloud?.groupValues?.get(1) ?: "iCloud.website.rapier"
        val icloudEnv = prop("RAPIER_ICLOUD_ENVIRONMENT") ?: webICloud?.groupValues?.get(3) ?: "production"
        val icloudToken = prop("RAPIER_ICLOUD_API_TOKEN") ?: webICloud?.groupValues?.get(2) ?: ""
        val icloudCallback = (prop("RAPIER_ICLOUD_REDIRECT") ?: "https://rapier.website/sync/icloud").takeIf { icloudToken.isNotEmpty() }?.let { URI(it) }
        if (!Regex("iCloud\\.[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+").matches(icloudContainer) || icloudEnv !in setOf("production", "development") ||
            (icloudToken.isNotEmpty() && !Regex("[A-Za-z0-9._-]{8,512}").matches(icloudToken)))
            throw GradleException("Supply valid public RAPIER_ICLOUD_CONTAINER_ID, RAPIER_ICLOUD_ENVIRONMENT and RAPIER_ICLOUD_API_TOKEN")
        val icloudHttps = icloudCallback != null && icloudCallback.scheme == "https" && !icloudCallback.host.isNullOrEmpty() && icloudCallback.port == -1
        if (icloudCallback != null && (!icloudHttps || icloudCallback.rawPath.isNullOrEmpty() || !icloudCallback.rawPath.startsWith("/") ||
                icloudCallback.rawQuery != null || icloudCallback.rawFragment != null || icloudCallback.rawUserInfo != null))
            throw GradleException("RAPIER_ICLOUD_REDIRECT must be an exact https://host/path URI")
        buildConfigField("String", "ICLOUD_CONTAINER_ID", "\"" + icloudContainer + "\"")
        buildConfigField("String", "ICLOUD_ENVIRONMENT", "\"" + icloudEnv + "\"")
        buildConfigField("String", "ICLOUD_API_TOKEN", "\"" + (if (icloudCallback != null) icloudToken else "") + "\"")
        buildConfigField("String", "ICLOUD_REDIRECT", "\"" + (icloudCallback?.toString() ?: "") + "\"")
        manifestPlaceholders["icloudCallbackEnabled"] = (icloudCallback != null).toString()
        manifestPlaceholders["icloudCallbackHost"] = icloudCallback?.host ?: "invalid"
        manifestPlaceholders["icloudCallbackScheme"] = icloudCallback?.scheme ?: "invalid.invalid"
        manifestPlaceholders["icloudCallbackPath"] = icloudCallback?.rawPath ?: "/"
        registration("cloudflare", Regex("[A-Za-z0-9_.-]{1,256}"))
        val cloudflareScopes = prop("RAPIER_CLOUDFLARE_SCOPES") ?: ""
        if (cloudflareScopes.isNotEmpty() && !Regex("[A-Za-z0-9_.-]+(?: [A-Za-z0-9_.-]+)*").matches(cloudflareScopes)) throw GradleException("RAPIER_CLOUDFLARE_SCOPES must be space-separated scope ids")
        buildConfigField("String", "CLOUDFLARE_SCOPES", "\"" + cloudflareScopes + "\"")
    }
    buildFeatures { aidl = true; buildConfig = true }
    sourceSets.getByName("main") {
        aidl.directories.add(rootProject.file("sync-contract/aidl").path)
        kotlin.directories.add(rootProject.file("sync-contract/kotlin").path)
        res.directories.add(rootProject.file("privacy-res").path)
    }
    if (!outboxQualified) sourceSets.configureEach {
        if (name in setOf("debug", "alpha", "release")) manifest.srcFile("src/outboxOff/AndroidManifest.xml")
    }
    androidResources { localeFilters += listOf("en") }

    for ((kind, prefix) in listOf("production" to "RAPIER_RELEASE", "alpha" to "RAPIER_ALPHA")) {
        val values = listOf("STORE_FILE", "STORE_PASSWORD", "KEY_ALIAS", "KEY_PASSWORD").map { prop("${prefix}_$it") }
        if (values.any { it != null } && values.any { it == null }) throw GradleException("All ${prefix}_* signing values are required")
        if (values.all { it != null }) {
            signingConfigs.create(kind) {
                storeFile = rootProject.file(values[0]!!).also { require(it.isFile) { "Signing key is unavailable" } }
                storeType = "PKCS12"
                storePassword = values[1]
                keyAlias = values[2]
                keyPassword = values[3]
            }
        }
    }
    buildTypes {
        getByName("release") {
            signingConfigs.findByName("production")?.let { signingConfig = it }
            optimization { enable = true }
        }
        create("alpha") {
            initWith(getByName("release"))
            applicationIdSuffix = ".alpha"
            versionNameSuffix = "-alpha"
            manifestPlaceholders["rapierPackage"] = "$familyPeerPackage.alpha"
            signingConfigs.findByName("alpha")?.let { signingConfig = it }
        }
        getByName("debug") {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
            manifestPlaceholders["rapierPackage"] = "$familyPeerPackage.debug"
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    testOptions { unitTests.isIncludeAndroidResources = true }
}
androidComponents {
    onVariants(selector().all()) { variant ->
        val gate = tasks.register<VerifyRapierManifest>("verify${variant.name.replaceFirstChar { it.uppercase() }}Boundary") {
            side.set("sync")
            outboxEnabled.set(outboxQualified)
            applicationId.set(variant.applicationId)
            backupRules.from(rootProject.fileTree("privacy-res/xml") { include("rapier_no_backup.xml", "rapier_no_transfer.xml") })
        }
        variant.artifacts.use(gate).wiredWithFiles(VerifyRapierManifest::input, VerifyRapierManifest::output)
            .toTransform(SingleArtifact.MERGED_MANIFEST)

        if (variant.buildType == "release") {
            val apkGate = tasks.register<VerifyRapierApk>("verifyReleaseDex") {
                mergedManifest.set(variant.artifacts.get(SingleArtifact.MERGED_MANIFEST))
                platformJars.from(androidComponents.sdkComponents.bootClasspath)
                billingTelemetry.set(false)
            }
            val apkTransform = variant.artifacts.use(apkGate)
                .wiredWithDirectories(VerifyRapierApk::input, VerifyRapierApk::output)
                .toTransformMany(SingleArtifact.APK)
            apkGate.configure { transformation.set(apkTransform) }
            val bundleGate = tasks.register<VerifyRapierBundle>("verifyReleaseBundleDex") {
                mergedManifest.set(variant.artifacts.get(SingleArtifact.MERGED_MANIFEST))
                platformJars.from(androidComponents.sdkComponents.bootClasspath)
                billingTelemetry.set(false)
            }
            variant.artifacts.use(bundleGate).wiredWithFiles(VerifyRapierBundle::input, VerifyRapierBundle::output)
                .toTransform(SingleArtifact.BUNDLE)
        }
    }
}
kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }
tasks.withType<Test>().configureEach {
    javaLauncher.set(javaToolchains.launcherFor { languageVersion.set(JavaLanguageVersion.of(21)) })
    jvmArgs("--add-exports=java.base/jdk.internal.access=ALL-UNNAMED")
}
configurations.configureEach {
    if (name.endsWith("RuntimeClasspath")) exclude(group = "org.jetbrains")
    if (name.endsWith("RuntimeClasspath")) exclude(group = "androidx.profileinstaller")
}
dependencies {
    implementation("androidx.work:work-runtime:2.12.0")
    implementation("com.google.android.gms:play-services-auth:22.0.0")
    implementation("androidx.core:core:1.19.1")
    testImplementation("junit:junit:4.13.2")
    testImplementation("androidx.work:work-testing:2.12.0")
    testImplementation("org.robolectric:robolectric:4.17")
}

