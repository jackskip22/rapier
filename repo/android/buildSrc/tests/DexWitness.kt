package rapier.build

import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.file.Files
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

fun dexWitness(): Int {
    var checks = 0
    fun expect(value: Boolean, message: String) { check(value) { message }; checks++ }
    fun refuses(message: String, run: () -> Unit) {
        var refused = false
        try { run() } catch (_: IllegalArgumentException) { refused = true }
        expect(refused, message)
    }
    fun dex(names: List<String>, definitions: List<Int>, constructors: Map<Int, Int> = emptyMap(),
        classFlags: Map<Int, Int> = emptyMap(), parameterized: Set<Int> = emptySet(),
        parents: Map<Int, Int> = emptyMap()): ByteArray {
        val typeNames = if (constructors.isEmpty()) names else (names + listOf("V", "I")).distinct()
        val stringNames = if (constructors.isEmpty()) typeNames else typeNames + "<init>"
        val strings = 0x70; val types = strings + stringNames.size * 4
        val protos = types + typeNames.size * 4; val protoCount = if (constructors.isEmpty()) 0 else 2
        val methods = protos + protoCount * 12; val owners = constructors.keys.sorted()
        val classes = methods + owners.size * 8; val content = classes + definitions.size * 32
        val text = ByteArrayOutputStream()
        fun uleb(value: Int) {
            var remaining = value
            do { val part = remaining and 0x7f; remaining = remaining ushr 7
                text.write(part or if (remaining != 0) 0x80 else 0)
            } while (remaining != 0)
        }
        val offsets = stringNames.map { name ->
            val offset = content + text.size()
            uleb(name.length)
            text.write(name.toByteArray(charset("CESU-8"))); text.write(0); offset
        }
        while ((content + text.size()) % 4 != 0) text.write(0)
        val parameters = content + text.size()
        if (constructors.isNotEmpty()) text.write(ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN)
            .putInt(1).putShort(typeNames.indexOf("I").toShort()).putShort(0).array())
        val classData = owners.associateWith { owner ->
            val offset = content + text.size()
            uleb(0); uleb(0); uleb(1); uleb(0)
            uleb(owners.indexOf(owner)); uleb(constructors.getValue(owner)); uleb(0)
            offset
        }
        val data = ByteBuffer.allocate(content + text.size()).order(ByteOrder.LITTLE_ENDIAN)
        data.put("dex\n039\u0000".toByteArray()); data.putInt(0x20, data.capacity())
        data.putInt(0x24, 0x70); data.putInt(0x28, 0x12345678)
        data.putInt(0x38, stringNames.size); data.putInt(0x3c, strings)
        data.putInt(0x40, typeNames.size); data.putInt(0x44, types)
        data.putInt(0x48, protoCount); data.putInt(0x4c, protos)
        data.putInt(0x58, owners.size); data.putInt(0x5c, methods)
        data.putInt(0x60, definitions.size); data.putInt(0x64, classes)
        offsets.forEachIndexed { i, offset -> data.putInt(strings + 4 * i, offset) }
        typeNames.indices.forEach { data.putInt(types + 4 * it, it) }
        repeat(protoCount) { i ->
            data.putInt(protos + 12 * i, typeNames.indexOf("V"))
            data.putInt(protos + 12 * i + 4, typeNames.indexOf("V"))
            data.putInt(protos + 12 * i + 8, if (i == 0) 0 else parameters)
        }
        owners.forEachIndexed { i, owner ->
            data.putShort(methods + 8 * i, owner.toShort())
            data.putShort(methods + 8 * i + 2, (if (owner in parameterized) 1 else 0).toShort())
            data.putInt(methods + 8 * i + 4, stringNames.lastIndex)
        }
        definitions.forEachIndexed { i, type ->
            val at = classes + 32 * i
            data.putInt(at, type); data.putInt(at + 4, classFlags[type] ?: 0x1)
            data.putInt(at + 8, parents[type] ?: -1); data.putInt(at + 24, classData[type] ?: 0)
        }
        data.position(content); data.put(text.toByteArray()); return data.array()
    }
    val directory = Files.createTempDirectory("rapier-dex-witness-").toFile()
    fun archive(name: String, entries: Map<String, ByteArray>): File = File(directory, name).also { file ->
        ZipOutputStream(file.outputStream()).use { zip -> entries.forEach { (path, bytes) ->
            zip.putNextEntry(ZipEntry(path)); zip.write(bytes); zip.closeEntry()
        } }
    }
    try {
        val platform = archive("android.jar", mapOf("java/lang/Object.class" to byteArrayOf()))
        val present = "Lapp/Present;"; val missing = "Landroidx/work/Worker;"
        val telemetry = "Lcom/google/android/datatransport/Transport;"
        val other = "Lcom/google/android/datatransportevil/Transport;"
        val ownMissing = "Lapp/Missing;"
        val first = dex(listOf(present, "Ljava/lang/Object;", "[[${missing}", "[I", telemetry, other, ownMissing), listOf(0))
        val parsed = DexReferences.readDex(first)
        expect(parsed.defined == setOf(present), "Class definitions must come from class_defs, not type_ids")
        val privateConstructor = dex(listOf(present), listOf(0), mapOf(0 to 0x10002))
        expect(present !in DexReferences.readDex(privateConstructor).noArgConstructor,
            "A private no-argument constructor cannot satisfy a manifest reflection entry point")
        val constructorKinds = listOf(present, "Lapp/PackageConstructor;", "Lapp/ProtectedConstructor;", "Lapp/WithParameter;",
            "Lapp/HiddenClass;", "Lapp/AbstractClass;", "Lapp/InheritedConstructor;")
        val constructors = dex(constructorKinds, constructorKinds.indices.toList(),
            mapOf(0 to 0x10001, 1 to 0x10000, 2 to 0x10004, 3 to 0x10001, 4 to 0x10001, 5 to 0x10001),
            classFlags = mapOf(4 to 0, 5 to 0x401), parameterized = setOf(3), parents = mapOf(6 to 0))
        expect(DexReferences.readDex(constructors).noArgConstructor == setOf(present),
            "Only a concrete public class with its own public no-argument constructor is reflectively constructible")
        val manifest = File(directory, "AndroidManifest.xml").apply { writeText("""
            <manifest xmlns:android="http://schemas.android.com/apk/res/android" package="app">
              <application android:name=".Application">
                <activity android:name="MainActivity" />
                <activity-alias android:name=".OpenNotes" android:targetActivity=".MainActivity" />
                <service android:name="app.SyncService" />
                <receiver android:name=".BootReceiver" />
                <provider android:name="androidx.startup.InitializationProvider">
                  <meta-data android:name="app.Startup" android:value="androidx.startup" />
                  <meta-data android:name="unrelated.configuration" android:value="other" />
                </provider>
              </application>
            </manifest>
        """.trimIndent()) }
        val entries = listOf("Lapp/Application;", "Lapp/MainActivity;", "Lapp/SyncService;", "Lapp/BootReceiver;",
            "Landroidx/startup/InitializationProvider;", "Lapp/Startup;")
        expect(DexReferences.manifestClasses(manifest) == entries.toSet(),
            "Manifest classes include relative components, alias targets and startup initializers, never alias or other metadata keys")
        fun entryDex(names: List<String>, flags: Map<Int, Int> = emptyMap()): ByteArray =
            dex(names, names.indices.toList(), names.indices.associateWith { flags[it] ?: 0x10001 })
        val mergers = listOf("Landroidx/work/ArrayCreatingInputMerger;", "Landroidx/work/OverwritingInputMerger;")
        val missingMergerConstructors = DexReferences.readDex(dex(mergers, mergers.indices.toList()))
        expect(DexReferences.unconstructible(missingMergerConstructors.defined, missingMergerConstructors.superclass,
            missingMergerConstructors.noArgConstructor) == mergers,
            "WorkManager input merger names alone cannot satisfy its reflective work-execution path")
        val keptMergers = DexReferences.readDex(entryDex(mergers))
        expect(DexReferences.unconstructible(keptMergers.defined, keptMergers.superclass, keptMergers.noArgConstructor).isEmpty(),
            "Public input merger constructors satisfy WorkManager's work-execution reflection")
        val manifestApk = archive("manifest.apk", mapOf("classes.dex" to entryDex(entries.take(3)),
            "classes2.dex" to entryDex(entries.drop(3))))
        DexReferences.scan(manifestApk, setOf(platform), manifest = manifest).requireClosed(); checks++
        val manifestBundle = archive("manifest.aab", mapOf("base/dex/classes.dex" to entryDex(entries)))
        DexReferences.scan(manifestBundle, setOf(platform), manifest = manifest).requireClosed(); checks++
        val missingInitializer = archive("missing-initializer.apk", mapOf("classes.dex" to entryDex(entries.dropLast(1))))
        val missingEntry = DexReferences.scan(missingInitializer, setOf(platform), manifest = manifest)
        expect(missingEntry.missing == listOf(entries.last()),
            "A manifest-only class absent even from type_ids must still refuse")
        refuses("An absent startup initializer must fail release assembly") { missingEntry.requireClosed() }
        val renamedInitializer = archive("renamed-initializer.apk", mapOf("classes.dex" to entryDex(entries.dropLast(1) + "La/a;")))
        refuses("An obfuscated definition cannot resolve an unchanged runtime manifest name") {
            DexReferences.scan(renamedInitializer, setOf(platform), manifest = manifest).requireClosed()
        }
        val inaccessibleEntry = DexReferences.scan(archive("private-initializer.aab",
            mapOf("base/dex/classes.dex" to entryDex(entries, mapOf(entries.lastIndex to 0x10002)))), setOf(platform), manifest = manifest)
        expect(inaccessibleEntry.unconstructible == listOf(entries.last()), "A present manifest class with a private constructor must be named")
        refuses("A private startup initializer constructor must fail bundle assembly") { inaccessibleEntry.requireClosed() }
        val relativeStartup = File(directory, "relative-startup.xml").apply {
            writeText(manifest.readText().replace("app.Startup", ".Startup"))
        }
        refuses("AndroidX Class.forName does not expand a relative initializer key") { DexReferences.manifestClasses(relativeStartup) }
        val apk = archive("missing.apk", mapOf("classes.dex" to first))
        val refused = DexReferences.scan(apk, setOf(platform), true)
        expect(refused.admitted == listOf(telemetry), "Only Billing's named telemetry package may be absent")
        expect(refused.missing == listOf(ownMissing, missing, other).sorted(), "Arrays, AndroidX and app-owned missing types must refuse")
        refuses("A missing type must fail the artifact gate") { refused.requireClosed() }
        val sync = DexReferences.scan(apk, setOf(platform))
        expect(telemetry in sync.missing && sync.admitted.isEmpty(), "The companion has no Billing telemetry exception")
        val second = dex(listOf(missing, other, ownMissing), listOf(0, 1, 2))
        val multidex = archive("resolved.apk", mapOf("classes.dex" to first, "classes2.dex" to second))
        val closed = DexReferences.scan(multidex, setOf(platform), true)
        closed.requireClosed(); checks++
        expect(closed.dexBytes == (first.size + second.size).toLong(), "Measure every shipped dex")
        val bundle = archive("resolved.aab", mapOf("base/dex/classes.dex" to first, "base/dex/classes2.dex" to second))
        DexReferences.scan(bundle, setOf(platform), true).requireClosed(); checks++
        refuses("A bundle cannot bypass a missing dependency") {
            DexReferences.scan(archive("missing.aab", mapOf("base/dex/classes.dex" to first)), setOf(platform), true).requireClosed()
        }
        refuses("An empty artifact must not pass") { DexReferences.scan(archive("empty.apk", emptyMap()), setOf(platform)) }
        refuses("The platform must be an explicit build input") { DexReferences.scan(apk, emptySet()) }
        val stubName = "Ljava/lang/invoke/LambdaMetafactory;"
        val stubs = archive("core-lambda-stubs.jar", mapOf("java/lang/invoke/LambdaMetafactory.class" to byteArrayOf()))
        val undesugared = archive("undesugared.apk", mapOf("classes.dex" to dex(listOf(present, stubName), listOf(0))))
        expect(DexReferences.scan(undesugared, setOf(platform, stubs)).missing == listOf(stubName),
            "Compile-only lambda stubs must not authorize a shipped runtime reference")
        val hiddenRuntime = archive("runtime.apk", mapOf("classes.dex" to dex(listOf(present,
            "Ldalvik/annotation/AnnotationDefault;", "Ldalvik/annotation/Signature;",
            "Llibcore/io/Memory;", "Lsun/misc/Unsafe;", "Llibcore/io/Missing;"), listOf(0))))
        expect(DexReferences.scan(hiddenRuntime, setOf(platform)).missing == listOf("Llibcore/io/Missing;"),
            "Only exact Android runtime definitions may resolve outside android.jar, never their whole packages")
        refuses("A corrupt dex must not pass") { DexReferences.readDex(first.copyOf(40)) }
        refuses("An out-of-file table must not pass") {
            DexReferences.readDex(first.clone().apply { ByteBuffer.wrap(this).order(ByteOrder.LITTLE_ENDIAN).putInt(0x40, Int.MAX_VALUE) })
        }
        expect(DexReferences.unresolved(setOf("[Ljava/lang/Object;", "I", "[I"), emptySet(), setOf("Ljava/lang/Object;")).isEmpty(),
            "Platform and primitive array types are runtime-defined")
        return checks
    } finally { directory.deleteRecursively() }
}
