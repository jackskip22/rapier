
import com.android.build.api.artifact.SingleArtifact
import rapier.build.AssetPackPolicy
import javax.inject.Inject
import org.gradle.api.DefaultTask
import org.gradle.api.file.ConfigurableFileCollection
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.file.FileSystemOperations
import org.gradle.api.tasks.CacheableTask
import org.gradle.api.tasks.InputFiles
import org.gradle.api.tasks.Optional
import org.gradle.api.tasks.Input
import org.gradle.api.provider.ListProperty
import org.gradle.api.provider.Property
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.tasks.InputFile
import org.gradle.api.tasks.InputDirectory
import org.gradle.process.ExecOperations
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction
import org.gradle.api.tasks.testing.Test

plugins {
    id("com.android.application") version "9.3.1"
}

fun prop(name: String): String? =
    (findProperty(name) as String?) ?: System.getenv(name)
val syncOutboxEnabled = (prop("RAPIER_SYNC_OUTBOX_ENABLED")?.takeIf { it.isNotBlank() } ?: "true") == "true"

val selectedApp = providers.gradleProperty("rapierApp").orElse("rapier").get()
require(selectedApp in setOf("rapier", "watercolor")) { "rapierApp must be rapier or watercolor" }
providers.environmentVariable("RAPIER_ANDROID_MEMORY_FIXTURE").orNull?.let { path ->
    val fixture = project.file(path)
    tasks.withType<Test>().configureEach {
        inputs.file(fixture).withPropertyName("documentMemoryFixture").withPathSensitivity(PathSensitivity.NAME_ONLY)
        environment("RAPIER_ANDROID_MEMORY_FIXTURE", fixture.absolutePath)
    }
}

val BASE_BUDGET = 3_960_000L
val BASE_CEILING = 4_000_000L
val PACKED_PARTS = (listOf("drawing", "notes", "document", "presets") + AssetPackPolicy.COMPLETE_PARTS).map { "parts/rapier-$it.txt" }

@CacheableTask
abstract class StageRapierAssets @Inject constructor(
    private val files: FileSystemOperations,
    private val exec: ExecOperations,
) : DefaultTask() {
    @get:Input
    abstract val app: Property<String>
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val webFiles: ConfigurableFileCollection

    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val partFiles: ConfigurableFileCollection

    @get:InputFile
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val welcomeCheck: RegularFileProperty

    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val welcomeSources: ConfigurableFileCollection

    @get:InputFile
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val plainPage: RegularFileProperty

    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val plainPageSources: ConfigurableFileCollection

    @get:OutputDirectory
    abstract val pageOutput: DirectoryProperty

    @get:InputFile
    @get:PathSensitive(PathSensitivity.NONE)
    abstract val mediaVendor: RegularFileProperty

    @get:Optional
    @get:InputDirectory
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val widgetAssets: DirectoryProperty

    @get:Input
    abstract val packedParts: ListProperty<String>

    @get:OutputDirectory
    abstract val output: DirectoryProperty

    @TaskAction
    fun stage() {
        val script = welcomeCheck.get().asFile
        val page = webFiles.files.single { it.name == "rapier.html" }
        val checkCmd = mutableListOf("node", script.absolutePath, script.parentFile.parentFile.absolutePath, page.absolutePath)
        if (app.get() == "watercolor") checkCmd.add("--no-welcome")
        exec.exec { commandLine(checkCmd) }
            .assertNormalExitValue()
        files.sync {
            from(webFiles)
            from(partFiles) { into("parts") }
            into(pageOutput)
        }
        exec.exec { commandLine("node", plainPage.get().asFile.absolutePath, pageOutput.get().asFile.absolutePath, mediaVendor.get().asFile.absolutePath, "--app", app.get()) }
            .assertNormalExitValue()
        for (part in packedParts.get()) if (!pageOutput.get().file(part).asFile.isFile) throw GradleException("$part was not staged")
        files.sync {
            from(pageOutput) { exclude(packedParts.get()) }
            if (widgetAssets.isPresent) from(widgetAssets) { into("widget") }
            into(output)
        }
    }
}

@CacheableTask
abstract class StageRapierDebugParts @Inject constructor(private val files: FileSystemOperations) : DefaultTask() {
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val parts: ConfigurableFileCollection

    @get:Input
    abstract val count: Property<Int>

    @get:OutputDirectory
    abstract val output: DirectoryProperty

    @TaskAction
    fun stage() {
        if (parts.files.count { it.isFile } != count.get()) throw GradleException("a packed part was not staged for the debug build")
        files.sync { from(parts); into(output.dir("parts")) }
    }
}

@CacheableTask
abstract class StageRapierWidgetAssets @Inject constructor(private val exec: ExecOperations) : DefaultTask() {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val script: RegularFileProperty

    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val sources: ConfigurableFileCollection

    @get:OutputDirectory
    abstract val output: DirectoryProperty

    @TaskAction fun stage() {
        exec.exec { commandLine("node", script.get().asFile.absolutePath, output.get().asFile.absolutePath) }
            .assertNormalExitValue()
    }
}

abstract class StageRapierPluginCatalogue @Inject constructor(private val exec: ExecOperations) : DefaultTask() {
    @get:Input abstract val app: Property<String>
    @get:InputFile abstract val script: RegularFileProperty
    @get:InputFile
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val page: RegularFileProperty
    @get:InputDirectory
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val assets: DirectoryProperty
    @get:OutputDirectory abstract val output: DirectoryProperty

    @TaskAction fun stage() {
        exec.exec {
            commandLine("node", script.get().asFile.absolutePath,
                assets.get().asFile.absolutePath, output.get().asFile.absolutePath, page.get().asFile.absolutePath, "--app", app.get())
        }.assertNormalExitValue()
    }
}

val rapierRoot = rootProject.layout.projectDirectory.dir("..")
val rapierHtml = rapierRoot.file("rapier.html").asFile.readText()
val canonicalVersionMatches = Regex(
    """<meta\s+name=["']rapier-version["']\s+content=["']([0-9]+\.[0-9]+\.[0-9]+)["']>""",
).findAll(rapierHtml).toList()
if (canonicalVersionMatches.size != 1) {
    throw GradleException("rapier.html must contain exactly one canonical Rapier version")
}
val canonicalRapierVersion = canonicalVersionMatches.single().groupValues[1]
val canonicalRapierVersionParts = canonicalRapierVersion.split('.').map(String::toLong)
if (canonicalRapierVersionParts.size != 3 || canonicalRapierVersionParts.drop(1).any { it !in 0L..999L }) {
    throw GradleException("Rapier version must fit Android versionCode")
}
val canonicalRapierVersionCodeLong = canonicalRapierVersionParts.let { (major, minor, patch) ->
    major * 1_000_000L + minor * 1_000L + patch
}
if (canonicalRapierVersionCodeLong !in 1L..2_100_000_000L) {
    throw GradleException("Rapier version does not fit Android versionCode")
}
val canonicalRapierVersionCode = canonicalRapierVersionCodeLong.toInt()
val uploadVersionCode = prop("RAPIER_UPLOAD_VERSION_CODE")?.let { value ->
    val code = value.takeIf { it.matches(Regex("[0-9]+")) }?.toLongOrNull()
    if (code == null || code !in canonicalRapierVersionCodeLong..2_100_000_000L) {
        throw GradleException("RAPIER_UPLOAD_VERSION_CODE must be an integer at least the canonical version code and within Play's range")
    }
    code.toInt()
} ?: canonicalRapierVersionCode

fun StageRapierAssets.sharedPageInputs(rapierRoot: org.gradle.api.file.Directory) {
    webFiles.from(listOf("rapier.html", "LICENSE-MIT").map(rapierRoot::file))
    partFiles.from(rapierRoot.dir("parts").asFileTree.matching { include("rapier-acorn-*.txt", "rapier-agent-*.txt", "rapier-tables-*.txt", "rapier-paste-*.txt", "rapier-imagetools-*.txt", "rapier-zoom-*.txt", "rapier-keystrips-*.txt", "rapier-speech-*.txt", "rapier-share-*.txt", "rapier-pen-*.txt", "rapier-document-*.txt", "rapier-drawing-*.txt", "rapier-notes-*.txt",
        "rapier-presets-*.txt", "rapier-largephoto-*.txt", "rapier-mediabunny-*.txt", "rapier-ocr-*.txt", "rapier-pdf-*.txt", "rapier-jxl-*.txt", "rapier-jxlcomplete-*.txt", "rapier-jxlmax-*.txt", "rapier-jxlscene-*.txt", "rapier-jxlexample-*.txt", "rapier-jxlclip-*.txt", "rapier-jxlbig-*.txt", "rapier-jxlglitch-*.txt",
        "rapier-convert-*.txt", "rapier-print-*.txt", "rapier-word-*.txt", "rapier-diagrams-*.txt", "rapier-diagramtheme-*.txt",
        "rapier-diff-*.txt", "rapier-find-*.txt", "rapier-mathview-*.txt", "rapier-fonts-*.txt", "rapier-structure-*.txt", "rapier-sheets-*.txt", "rapier-compare-*.txt", "rapier-archive-*.txt", "rapier-partshared-*.txt", "rapier-review-*.txt", "rapier-sourceview-*.txt", "rapier-trace-*.txt", "rapier-embed-*.txt", "rapier-navigator-*.txt", "rapier-signature-*.txt") })
    welcomeCheck.set(rapierRoot.file("tools/check-welcome-current.mjs"))
    welcomeSources.from(listOf("editor/engine.js", "version.mjs", "tools/seo-page.mjs").map(rapierRoot::file))
    plainPage.set(rapierRoot.file("tools/stage-android-page.mjs"))
    plainPageSources.from(listOf("tools/packed-group.mjs", "tools/packed-header.mjs", "tools/base124.mjs", "tools/text-pack.mjs",
        "tools/android-vendor-source.mjs", "tools/android-worker-source.mjs", "agent/vendor/acorn.mjs",
        "images/crc32.mjs", "jxl/mediabunny-reader.mjs").map(rapierRoot::file))
    mediaVendor.set(rapierRoot.file("images/vendor/mediabunny/mediabunny-1.66.5.min.cjs.gz"))
}

val stageRapierAssets = tasks.register<StageRapierAssets>("stageRapierAssets") {
    app.set("rapier")
    sharedPageInputs(rapierRoot)
    packedParts.set(PACKED_PARTS)
    pageOutput.set(layout.buildDirectory.dir("generated/rapier-page"))
    output.set(layout.buildDirectory.dir("generated/rapier-assets"))
}

val stageRapierDebugParts = tasks.register<StageRapierDebugParts>("stageRapierDebugParts") {
    val names = PACKED_PARTS.toList()
    parts.from(stageRapierAssets.flatMap { it.pageOutput }.map { dir -> names.map { dir.file(it) } })
    count.set(PACKED_PARTS.size)
    output.set(layout.buildDirectory.dir("generated/rapier-debug-parts"))
}

val stageRapierPluginCatalogue = tasks.register<StageRapierPluginCatalogue>("stageRapierPluginCatalogue") {
    app.set("rapier")
    dependsOn(":plugins:stageRapierPlugins", stageRapierAssets)
    script.set(rapierRoot.file("tools/stage-plugin-catalogue.mjs"))
    page.set(stageRapierAssets.flatMap { it.pageOutput.file("rapier.html") })
    assets.set(rootProject.layout.projectDirectory.dir("plugins/build/plugin-files"))
    output.set(layout.buildDirectory.dir("generated/rapier-plugin-catalogue"))
    outputs.upToDateWhen { false }
}

val stageWatercolorAssets = tasks.register<StageRapierAssets>("stageWatercolorAssets") {
    app.set("watercolor")
    sharedPageInputs(rapierRoot)
    webFiles.setFrom(listOf("dist/watercolor/rapier.html", "LICENSE-MIT").map(rapierRoot::file))
    partFiles.setFrom(rapierRoot.dir("dist/watercolor/parts").asFileTree.matching { include("rapier-*-*.txt") })
    packedParts.set(listOf())
    pageOutput.set(layout.buildDirectory.dir("generated/watercolor-page"))
    output.set(layout.buildDirectory.dir("generated/watercolor-assets"))
}

val stageWatercolorDebugParts = tasks.register<StageRapierDebugParts>("stageWatercolorDebugParts") {
    count.set(0)
    output.set(layout.buildDirectory.dir("generated/watercolor-debug-parts"))
}

val stageWatercolorPluginCatalogue = tasks.register<StageRapierPluginCatalogue>("stageWatercolorPluginCatalogue") {
    app.set("watercolor")
    script.set(rapierRoot.file("tools/stage-plugin-catalogue.mjs"))
    page.set(stageWatercolorAssets.flatMap { it.pageOutput.file("rapier.html") })
    assets.set(stageWatercolorAssets.flatMap { it.output })
    output.set(layout.buildDirectory.dir("generated/watercolor-plugin-catalogue"))
}

val stageRapierWidgetAssets = tasks.register<StageRapierWidgetAssets>("stageRapierWidgetAssets") {
    script.set(rapierRoot.file("tools/stage-widget-assets.mjs"))
    sources.from(fileTree(rapierRoot.asFile) {
        include("notes/**/*.mjs", "spec/**/*.mjs", "images/crc32.mjs", "images/limits.mjs", "shell/native-transport.mjs", "shell/worker-execution.mjs",
            "kit/ledger/*.mjs", "editor/source-facts.mjs", "agent/diff.mjs", "packages/rapier-diff/*.mjs",
            "kit/render-work.mjs", "kit/json-depth.mjs", "kit/limits.mjs", "agent/will.mjs", "agent/vendor/markdown-*.mjs",
            "math/markdown-rules.mjs", "math/delimiters.mjs", "agent/vendor/acorn.mjs", "tools/vendor/terser/bundle.min.js", "android/widget.html")
    })
    output.set(layout.buildDirectory.dir("generated/rapier-widget-assets"))
}

stageRapierAssets.configure { widgetAssets.set(stageRapierWidgetAssets.flatMap { it.output }) }

val stageRapierNativeFonts = tasks.register<StageRapierWidgetAssets>("stageRapierNativeFonts") {
    script.set(rapierRoot.file("tools/stage-android-fonts.mjs"))
    sources.from(fileTree(rapierRoot.dir("shell/fonts")) { include("**/*") })
    sources.from(listOf("draw/font-format.mjs", "draw/font-brotli.mjs", "shell/font-subset-resources.json",
        "tools/font-subset-resources.mjs", "tools/stage-plugin-pack.mjs").map(rapierRoot::file))
    output.set(layout.buildDirectory.dir("generated/rapier-native-fonts"))
}

val familyPeerPackage = "app.rapier.sync"

android {
    namespace = "app.rapier"
    compileSdk = 37

    defaultConfig {
        applicationId = "app.rapier"
        minSdk = 29
        targetSdk = 37
        versionCode = uploadVersionCode
        versionName = canonicalRapierVersion
        manifestPlaceholders["appLabel"] = "Rapier"
        manifestPlaceholders["syncPermission"] = "$familyPeerPackage.permission.SYNC"
        manifestPlaceholders["syncOutboxEnabled"] = syncOutboxEnabled.toString()
        testInstrumentationRunner = "app.rapier.SyncBoundaryInstrumentation"
    }

    flavorDimensions += "app"
    productFlavors {
        create("rapier") {
            dimension = "app"
            buildConfigField("String", "NATIVE_APP", "\"rapier\"")
            buildConfigField("String", "REVIEW_CODE_DIGEST", "\"d8e0951eaea2cffbc301afbee41f93e6639e54a6a71637c4250801889e2b2fb4\"")
            buildConfigField("String", "APP_DISPLAY_NAME", "\"Rapier\"")
            buildConfigField("String", "PRO_PRODUCT_ID", "\"rapier_pro_lifetime\"")
            buildConfigField("String", "PRO_PRODUCT_NAME", "\"Rapier Pro\"")
        }
        create("watercolor") {
            dimension = "app"
            applicationId = "app.watercolor"
            manifestPlaceholders["appLabel"] = "Watercolor"
            buildConfigField("String", "NATIVE_APP", "\"watercolor\"")
            buildConfigField("String", "REVIEW_CODE_DIGEST", "\"f305f657ac6ed8fb2cb3fc2fad58a762bab21609d4172820c2004458682df2d3\"")
            buildConfigField("String", "APP_DISPLAY_NAME", "\"Watercolor\"")
            buildConfigField("String", "PRO_PRODUCT_ID", "\"watercolorpro\"")
            buildConfigField("String", "PRO_PRODUCT_NAME", "\"Watercolor Pro\"")
        }
    }

    assetPacks += if (selectedApp == "watercolor") listOf() else listOf(":plugins", ":drawing", ":notes", ":document", ":presets", ":jxlcomplete", ":ocr", ":borders", ":letters", ":elementsac", ":elementsdn", ":elementsoz")

    buildFeatures { aidl = true; buildConfig = true }
    sourceSets.getByName("main") {
        aidl.directories.add(rootProject.file("sync-contract/aidl").path)
        kotlin.directories.add(rootProject.file("sync-contract/kotlin").path)
        res.directories.add(rootProject.file("privacy-res").path)
    }

    androidResources {
        localeFilters += listOf("en")
    }

    packaging {
        resources.excludes += listOf("kotlin/**.kotlin_builtins", "DebugProbesKt.bin", "META-INF/*.version",
            "META-INF/versions/9/module-info.class")
    }

    val alphaStoreFile = prop("RAPIER_ALPHA_STORE_FILE")?.takeIf { it.isNotBlank() }
    val alphaStorePassword = prop("RAPIER_ALPHA_STORE_PASSWORD")?.takeIf { it.isNotBlank() }
    val alphaKeyAlias = prop("RAPIER_ALPHA_KEY_ALIAS")?.takeIf { it.isNotBlank() }
    val alphaKeyPassword = prop("RAPIER_ALPHA_KEY_PASSWORD")?.takeIf { it.isNotBlank() }
    val alphaSigningValues = listOf(
        alphaStoreFile,
        alphaStorePassword,
        alphaKeyAlias,
        alphaKeyPassword,
    )
    if (alphaSigningValues.any { it != null } && alphaSigningValues.any { it == null }) {
        throw GradleException("alpha signing requires all RAPIER_ALPHA_* values")
    }
    val flavorTaskSuffix = selectedApp.replaceFirstChar { it.uppercase() }
    val alphaAggregateTasks = setOf("assemble", "bundle", "build", "check",
        "assemble$flavorTaskSuffix", "bundle$flavorTaskSuffix")
    val alphaRequested = gradle.startParameter.taskNames.any { requested ->
        val leaf = requested.substringAfterLast(':')
        leaf.contains("alpha", ignoreCase = true) || leaf in alphaAggregateTasks
    }
    if (alphaRequested && alphaStoreFile == null) {
        throw GradleException("alpha signing material is not configured; rotate and supply RAPIER_ALPHA_* values")
    }

    val releaseStoreFile = prop("RAPIER_RELEASE_STORE_FILE")?.takeIf { it.isNotBlank() }
    val releaseStorePassword = prop("RAPIER_RELEASE_STORE_PASSWORD")?.takeIf { it.isNotBlank() }
    val releaseKeyAlias = prop("RAPIER_RELEASE_KEY_ALIAS")?.takeIf { it.isNotBlank() }
    val releaseKeyPassword = prop("RAPIER_RELEASE_KEY_PASSWORD")?.takeIf { it.isNotBlank() }
    val releaseSigningValues = listOf(
        releaseStoreFile,
        releaseStorePassword,
        releaseKeyAlias,
        releaseKeyPassword,
    )
    if (releaseSigningValues.any { it != null } && releaseSigningValues.any { it == null }) {
        throw GradleException("production signing requires all RAPIER_RELEASE_* values")
    }

    signingConfigs {
        if (alphaStoreFile != null) {
            create("alpha") {
                val keyFile = rootProject.file(alphaStoreFile)
                if (!keyFile.isFile) throw GradleException("alpha signing key is unavailable")
                storeFile = keyFile
                storeType = "PKCS12"
                storePassword = alphaStorePassword
                keyAlias = alphaKeyAlias
                keyPassword = alphaKeyPassword
            }
        }
        if (releaseStoreFile != null) {
            create("production") {
                val keyFile = rootProject.file(releaseStoreFile)
                if (!keyFile.isFile) throw GradleException("production signing key is unavailable")
                storeFile = keyFile
                storeType = "PKCS12"
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        getByName("release") {
            signingConfigs.findByName("production")?.let { signingConfig = it }
            optimization {
                enable = true
                keepRules { ignoreFrom("androidx.versionedparcelable:versionedparcelable", "androidx.work:work-runtime") }
            }
        }
        create("alpha") {
            initWith(getByName("release"))
            applicationIdSuffix = ".alpha"
            versionNameSuffix = "-alpha"
            manifestPlaceholders["appLabel"] = if (selectedApp == "watercolor") "Watercolor Alpha" else "Rapier Alpha"
            manifestPlaceholders["syncPermission"] = "$familyPeerPackage.alpha.permission.SYNC"
            signingConfigs.findByName("alpha")?.let { signingConfig = it }
        }
        getByName("debug") {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
            manifestPlaceholders["appLabel"] = if (selectedApp == "watercolor") "Watercolor Debug" else "Rapier Debug"
            manifestPlaceholders["syncPermission"] = "$familyPeerPackage.debug.permission.SYNC"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions {
        unitTests.isIncludeAndroidResources = true
    }
}

androidComponents {
    beforeVariants(selector().all()) { variant ->
        variant.enable = variant.productFlavors.any { it.first == "app" && it.second == selectedApp }
    }
    onVariants(selector().all()) { variant ->
        val watercolor = variant.productFlavors.any { it.first == "app" && it.second == "watercolor" }
        val title = variant.name.replaceFirstChar { it.uppercase() }
        val gate = tasks.register<VerifyRapierManifest>("verify${variant.name.replaceFirstChar { it.uppercase() }}Boundary") {
            side.set(if (watercolor) "watercolor" else "rapier")
            outboxEnabled.set(syncOutboxEnabled)
            applicationId.set(variant.applicationId)
            backupRules.from(rootProject.fileTree("privacy-res/xml") {
                if (watercolor) include("rapier_no_backup.xml", "rapier_no_transfer.xml")
                else include("rapier_backup.xml", "rapier_transfer.xml")
            })
        }
        variant.artifacts.use(gate).wiredWithFiles(VerifyRapierManifest::input, VerifyRapierManifest::output)
            .toTransform(SingleArtifact.MERGED_MANIFEST)

        if (variant.buildType == "release") {
            val apkGate = tasks.register<VerifyRapierApk>("verify${title}Dex") {
                mergedManifest.set(variant.artifacts.get(SingleArtifact.MERGED_MANIFEST))
                platformJars.from(androidComponents.sdkComponents.bootClasspath)
                billingTelemetry.set(true)
            }
            val apkTransform = variant.artifacts.use(apkGate)
                .wiredWithDirectories(VerifyRapierApk::input, VerifyRapierApk::output)
                .toTransformMany(SingleArtifact.APK)
            apkGate.configure { transformation.set(apkTransform) }
            val bundleGate = tasks.register<VerifyRapierBundle>("verify${title}BundleDex") {
                mergedManifest.set(variant.artifacts.get(SingleArtifact.MERGED_MANIFEST))
                platformJars.from(androidComponents.sdkComponents.bootClasspath)
                billingTelemetry.set(true)
                baseBudget.set(BASE_BUDGET)
                baseCeiling.set(BASE_CEILING)
            }
            variant.artifacts.use(bundleGate).wiredWithFiles(VerifyRapierBundle::input, VerifyRapierBundle::output)
                .toTransform(SingleArtifact.BUNDLE)
        }

        variant.sources.java?.addGeneratedSourceDirectory(
            if (watercolor) stageWatercolorPluginCatalogue else stageRapierPluginCatalogue, StageRapierPluginCatalogue::output,
        )

        variant.sources.res?.addGeneratedSourceDirectory(stageRapierNativeFonts, StageRapierWidgetAssets::output)

        variant.sources.assets?.addGeneratedSourceDirectory(
            if (watercolor) stageWatercolorAssets else stageRapierAssets,
            StageRapierAssets::output,
        )
        if (variant.buildType == "debug") variant.sources.assets?.addGeneratedSourceDirectory(
            if (watercolor) stageWatercolorDebugParts else stageRapierDebugParts, StageRapierDebugParts::output)
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}
tasks.withType<Test>().configureEach {
    javaLauncher.set(javaToolchains.launcherFor { languageVersion.set(JavaLanguageVersion.of(21)) })
    jvmArgs("--add-exports=java.base/jdk.internal.access=ALL-UNNAMED")
}

configurations.all {
    exclude(group = "androidx.profileinstaller")
    exclude(group = "com.google.android.datatransport")
    exclude(group = "com.google.firebase")
    exclude(group = "com.google.android.gms", module = "play-services-location")
    exclude(group = "com.google.android.gms", module = "play-services-base")
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.17")

    implementation("androidx.core:core:1.19.1")
    implementation("androidx.webkit:webkit:1.17.1")
    implementation("com.android.billingclient:billing:9.1.0")
    implementation("com.google.android.play:review:2.0.2")
    implementation("com.google.android.play:asset-delivery:2.3.0")
    constraints {
        implementation("androidx.fragment:fragment:1.9.1")
        implementation("androidx.activity:activity:1.13.0")
    }
}
