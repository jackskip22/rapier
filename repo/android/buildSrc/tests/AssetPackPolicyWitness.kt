package rapier.build

import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.file.Files
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

fun assetPackPolicyWitness(repo: File? = null): Int {
    val work = Files.createTempDirectory("rapier-asset-pack-policy-witness-").toFile()
    var count = 0
    fun yes(label: String, body: () -> Unit) {
        body()
        count++
    }
    fun refusesWith(label: String, needle: String, body: () -> Unit) {
        val message = try {
            body()
            null
        } catch (e: IllegalArgumentException) {
            e.message.orEmpty()
        }
        check(message != null) { "FAIL accepted $label" }
        check(AssetPackPolicy.BOUNDARY in message) { "FAIL $label omitted boundary message: $message" }
        check(needle in message) { "FAIL $label omitted expected detail '$needle': $message" }
        count++
    }

    fun writeVarint(out: ByteArrayOutputStream, value: Int) {
        var v = value
        do {
            val bits = v and 0x7f
            v = v ushr 7
            out.write(if (v != 0) bits or 0x80 else bits)
        } while (v != 0)
    }
    fun writeBytesField(out: ByteArrayOutputStream, fieldNumber: Int, payload: ByteArray) {
        writeVarint(out, (fieldNumber shl 3) or 2)
        writeVarint(out, payload.size)
        out.write(payload)
    }
    fun writeStringField(out: ByteArrayOutputStream, fieldNumber: Int, text: String) =
        writeBytesField(out, fieldNumber, text.toByteArray(Charsets.UTF_8))

    fun protoAttr(ns: String, name: String, value: String): ByteArray = ByteArrayOutputStream().apply {
        if (ns.isNotEmpty()) writeStringField(this, 1, ns)
        writeStringField(this, 2, name)
        writeStringField(this, 3, value)
    }.toByteArray()

    fun protoNode(
        ns: String,
        name: String,
        attrs: List<Triple<String, String, String>> = emptyList(),
        children: List<ByteArray> = emptyList(),
    ): ByteArray {
        val elementBytes = ByteArrayOutputStream().apply {
            if (ns.isNotEmpty()) writeStringField(this, 2, ns)
            writeStringField(this, 3, name)
            for ((ans, aname, avalue) in attrs) writeBytesField(this, 4, protoAttr(ans, aname, avalue))
            for (child in children) writeBytesField(this, 5, child)
        }.toByteArray()
        return ByteArrayOutputStream().apply { writeBytesField(this, 1, elementBytes) }.toByteArray()
    }

    val distNs = "http://schemas.android.com/apk/distribution"
    fun protoPackManifest(packName: String, deliveryMode: String? = "on-demand", instant: String? = null): ByteArray {
        val deliveryChildren = if (deliveryMode != null) listOf(protoNode(distNs, deliveryMode)) else emptyList()
        val moduleChildren = if (deliveryMode != null) listOf(protoNode(distNs, "delivery", children = deliveryChildren)) else emptyList()
        val moduleAttrs = buildList {
            add(Triple(distNs, "type", "asset-pack"))
            if (instant != null) add(Triple(distNs, "instant", instant))
        }
        return protoNode(
            ns = "",
            name = "manifest",
            attrs = listOf(Triple("", "package", ManifestPolicy.MAIN_PACKAGE), Triple("", "split", packName)),
            children = listOf(protoNode(distNs, "module", attrs = moduleAttrs, children = moduleChildren)),
        )
    }

    fun xmlPackManifest(packName: String, deliveryXml: String = "<dist:delivery><dist:on-demand/></dist:delivery>"): ByteArray = """
        <manifest xmlns:android="http://schemas.android.com/apk/res/android"
                  xmlns:dist="$distNs"
                  package="${ManifestPolicy.MAIN_PACKAGE}"
                  split="$packName">
            <dist:module dist:type="asset-pack">
                $deliveryXml
            </dist:module>
        </manifest>
    """.trimIndent().toByteArray(Charsets.UTF_8)

    fun writeBundle(name: String, entries: Map<String, ByteArray>): File = File(work, name).also { file ->
        ZipOutputStream(file.outputStream()).use { zip ->
            for ((path, bytes) in entries) {
                zip.putNextEntry(ZipEntry(path))
                zip.write(bytes)
                zip.closeEntry()
            }
        }
    }

    val validBaseEntries = mapOf(
        "base/manifest/AndroidManifest.xml" to protoNode("", "manifest", listOf(Triple("", "package", ManifestPolicy.MAIN_PACKAGE))),
        "base/dex/classes.dex" to byteArrayOf(1, 2, 3),
        "base/assets/rapier.html" to "<!doctype html>".toByteArray(),
        "base/assets/parts/rapier-jxl.txt" to "jxl-still-part".toByteArray(),
        "base/assets/widget/widget.html" to "<!doctype html>".toByteArray(),
        "base/assets/widget/notes/widget-runtime.mjs" to "export {};".toByteArray(),
    )

    try {
        for (pack in AssetPackPolicy.ALLOWED_RAPIER_PACKS) {
            val modulePath = ":" + pack.removePrefix("rapier")
            yes("project pack $modulePath -> $pack") {
                AssetPackPolicy.verifyProjectPack(modulePath, pack, "on-demand")
            }
        }
        val verifiedMap = AssetPackPolicy.ALLOWED_RAPIER_PACKS.associateBy { ":" + it.removePrefix("rapier") }
        yes("declared :app ${verifiedMap.size} on-demand packs") {
            AssetPackPolicy.verifyDeclaredAppPacks(verifiedMap.keys, verifiedMap)
        }
        refusesWith("forbidden :widget project", ":widget") {
            AssetPackPolicy.verifyProjectPack(":widget", "rapierwidget", "on-demand")
        }
        refusesWith("fast-follow Complete project", "fast-follow") {
            AssetPackPolicy.verifyProjectPack(":jxlcomplete", "rapierjxlcomplete", "fast-follow")
        }
        refusesWith("install-time plugins project", "install-time") {
            AssetPackPolicy.verifyProjectPack(":plugins", "rapierplugins", "install-time")
        }
        refusesWith("unset deliveryType", "unset") {
            AssetPackPolicy.verifyProjectPack(":presets", "rapierpresets", null)
        }
        refusesWith(":app declaring :widget", ":widget") {
            AssetPackPolicy.verifyDeclaredAppPacks(verifiedMap.keys + ":widget", verifiedMap)
        }
        refusesWith(":app declaring unverified pack", ":mystery") {
            AssetPackPolicy.verifyDeclaredAppPacks(verifiedMap.keys + ":mystery", verifiedMap)
        }

        yes("on-demand script with historical comment") {
            val parsed = AssetPackPolicy.verifyGradleScriptText(
                "jxlcomplete/build.gradle.kts",
                """
                plugins { id("com.android.asset-pack") }
                // Formerly fast-follow; now strictly tap-triggered.
                assetPack {
                    packName.set("rapierjxlcomplete")
                    dynamicDelivery { deliveryType.set("on-demand") }
                }
                """.trimIndent(),
            )
            check(parsed == "rapierjxlcomplete")
        }
        refusesWith("fast-follow script", "automatic delivery") {
            AssetPackPolicy.verifyGradleScriptText(
                "jxlcomplete/build.gradle.kts",
                """
                plugins { id("com.android.asset-pack") }
                assetPack {
                    packName = "rapierjxlcomplete"
                    dynamicDelivery { deliveryType = "fast-follow" }
                }
                """.trimIndent(),
            )
        }
        refusesWith("install-time script", "automatic delivery") {
            AssetPackPolicy.verifyGradleScriptText(
                "document/build.gradle.kts",
                """
                plugins { id("com.android.asset-pack") }
                assetPack {
                    packName = "rapierdocument"
                    dynamicDelivery { deliveryType = "install-time" }
                }
                """.trimIndent(),
            )
        }
        refusesWith("forbidden rapierwidget script", "rapierwidget") {
            AssetPackPolicy.verifyGradleScriptText(
                "widget/build.gradle.kts",
                """
                plugins { id("com.android.asset-pack") }
                assetPack {
                    packName = "rapierwidget"
                    dynamicDelivery { deliveryType = "on-demand" }
                }
                """.trimIndent(),
            )
        }

        yes("XML on-demand pack manifest") {
            check(AssetPackPolicy.verifyPackManifest("rapierjxlcomplete", xmlPackManifest("rapierjxlcomplete")) == "rapierjxlcomplete")
        }
        yes("protobuf on-demand pack manifest") {
            check(AssetPackPolicy.verifyPackManifest("rapierjxlcomplete", protoPackManifest("rapierjxlcomplete", "on-demand")) == "rapierjxlcomplete")
        }
        refusesWith("XML fast-follow pack manifest", "fast-follow") {
            AssetPackPolicy.verifyPackManifest("rapierjxlcomplete", xmlPackManifest("rapierjxlcomplete", "<dist:delivery><dist:fast-follow/></dist:delivery>"))
        }
        refusesWith("protobuf fast-follow pack manifest", "fast-follow") {
            AssetPackPolicy.verifyPackManifest("rapierjxlcomplete", protoPackManifest("rapierjxlcomplete", "fast-follow"))
        }
        refusesWith("protobuf install-time pack manifest", "install-time") {
            AssetPackPolicy.verifyPackManifest("rapierplugins", protoPackManifest("rapierplugins", "install-time"))
        }
        refusesWith("protobuf implicit delivery omission", "omits <dist:delivery>") {
            AssetPackPolicy.verifyPackManifest("rapierplugins", protoPackManifest("rapierplugins", null))
        }
        refusesWith("protobuf instant delivery", "instant") {
            AssetPackPolicy.verifyPackManifest("rapierplugins", protoPackManifest("rapierplugins", "on-demand", instant = "true"))
        }
        refusesWith("XML DOCTYPE entity injection", "malformed XML") {
            val xxe = "<!DOCTYPE manifest [<!ENTITY x SYSTEM 'file:///etc/passwd'>]>".toByteArray() + xmlPackManifest("rapierplugins")
            AssetPackPolicy.verifyPackManifest("rapierplugins", xxe)
        }

        val completePackEntries = buildMap {
            for (pack in AssetPackPolicy.ALLOWED_RAPIER_PACKS) {
                put("$pack/manifest/AndroidManifest.xml", protoPackManifest(pack, "on-demand"))
                put("$pack/assets/placeholder.bin", byteArrayOf(1))
            }
            for (part in AssetPackPolicy.COMPLETE_PARTS) put("rapierjxlcomplete/assets/parts/rapier-$part.txt", part.toByteArray())
            put("rapierjxlcomplete/assets/licenses/mediabunny/MPL-2.0.txt", "license".toByteArray())
        }
        val goodRapierBundle = writeBundle("rapier-release.aab", validBaseEntries + completePackEntries)
        yes("valid Rapier release .aab with 10 on-demand packs and base Drawing/widget") {
            val lines = AssetPackPolicy.verifyBundle(goodRapierBundle, ManifestPolicy.MAIN_PACKAGE)
            check(lines.single().contains("10 on-demand packs") && lines.single().contains("0 automatic packs"))
        }

        val syncBundle = writeBundle(
            "sync-release.aab",
            mapOf(
                "base/manifest/AndroidManifest.xml" to protoNode("", "manifest", listOf(Triple("", "package", ManifestPolicy.COMPANION_PACKAGE))),
                "base/dex/classes.dex" to byteArrayOf(1),
            ),
        )
        yes("valid Rapier Sync companion .aab with 0 packs") {
            val lines = AssetPackPolicy.verifyBundle(syncBundle, ManifestPolicy.COMPANION_PACKAGE)
            check(lines.single().contains("0 on-demand packs"))
        }

        refusesWith("bundle missing base JPEG XL still part", "rapier-jxl.txt") {
            val missingJxl = (validBaseEntries - "base/assets/parts/rapier-jxl.txt") + completePackEntries
            AssetPackPolicy.verifyBundle(writeBundle("no-jxl.aab", missingJxl), ManifestPolicy.MAIN_PACKAGE)
        }
        refusesWith("bundle leaking the Draw plug-in into base/", "leaks packed on-demand part") {
            val leaked = validBaseEntries + completePackEntries + ("base/assets/parts/rapier-drawing.txt" to "leaked".toByteArray())
            AssetPackPolicy.verifyBundle(writeBundle("leaked-draw.aab", leaked), ManifestPolicy.MAIN_PACKAGE)
        }
        refusesWith("bundle leaking the Notes plug-in into base/", "leaks packed on-demand part") {
            val leaked = validBaseEntries + completePackEntries + ("base/assets/parts/rapier-notes.txt" to "leaked".toByteArray())
            AssetPackPolicy.verifyBundle(writeBundle("leaked-notes.aab", leaked), ManifestPolicy.MAIN_PACKAGE)
        }
        refusesWith("bundle missing the media vendor", "rapier-mediabunny.txt") {
            val missing = completePackEntries - "rapierjxlcomplete/assets/parts/rapier-mediabunny.txt"
            AssetPackPolicy.verifyBundle(writeBundle("no-media.aab", validBaseEntries + missing), ManifestPolicy.MAIN_PACKAGE)
        }
        refusesWith("bundle missing base widget.html", "widget/widget.html") {
            val missingWidget = (validBaseEntries - "base/assets/widget/widget.html") + completePackEntries
            AssetPackPolicy.verifyBundle(writeBundle("no-widget.aab", missingWidget), ManifestPolicy.MAIN_PACKAGE)
        }
        refusesWith("bundle leaking packed Complete part into base/", "leaks packed on-demand part") {
            val leaked = validBaseEntries + completePackEntries +
                ("base/assets/parts/rapier-jxlcomplete.txt" to "leaked".toByteArray())
            AssetPackPolicy.verifyBundle(writeBundle("leaked-complete.aab", leaked), ManifestPolicy.MAIN_PACKAGE)
        }
        refusesWith("bundle carrying forbidden rapierwidget pack", "rapierwidget") {
            val withWidgetPack = validBaseEntries + completePackEntries +
                ("rapierwidget/manifest/AndroidManifest.xml" to protoPackManifest("rapierwidget", "on-demand"))
            AssetPackPolicy.verifyBundle(writeBundle("widget-pack.aab", withWidgetPack), ManifestPolicy.MAIN_PACKAGE)
        }
        refusesWith("bundle carrying fast-follow rapierjxlcomplete", "fast-follow") {
            val fastFollowComplete = validBaseEntries + completePackEntries +
                ("rapierjxlcomplete/manifest/AndroidManifest.xml" to protoPackManifest("rapierjxlcomplete", "fast-follow"))
            AssetPackPolicy.verifyBundle(writeBundle("fast-follow.aab", fastFollowComplete), ManifestPolicy.MAIN_PACKAGE)
        }
        refusesWith("sync companion bundle carrying fast-follow pack", "fast-follow") {
            val badSync = mapOf(
                "base/dex/classes.dex" to byteArrayOf(1),
                "syncfast/manifest/AndroidManifest.xml" to protoPackManifest("syncfast", "fast-follow"),
            )
            AssetPackPolicy.verifyBundle(writeBundle("bad-sync.aab", badSync), ManifestPolicy.COMPANION_PACKAGE)
        }

        if (repo != null) {
            val settings = File(repo, "android/settings.gradle.kts")
            if (settings.isFile) {
                yes("repo android/settings.gradle.kts boundary guard") {
                    val text = AssetPackPolicy.stripComments(settings.readText(Charsets.UTF_8))
                    check(!Regex(""":widget\b|rapierwidget""").containsMatchIn(text.substringBefore("gradle.projectsEvaluated")))
                    check(":jxlcomplete" in text)
                    check("nothing downloads before a person's action, and a share or an opened Converter counts as one" in text)
                }
            }
        }
        return count
    } finally {
        work.deleteRecursively()
    }
}

fun main(args: Array<String>) {
    val repo = args.firstOrNull()?.let(::File)
    val count = assetPackPolicyWitness(repo)
    println("PASS $count asset-pack-policy checks.")
}
