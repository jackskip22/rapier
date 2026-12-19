package rapier.build

import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.ZipFile
import javax.xml.XMLConstants
import javax.xml.parsers.DocumentBuilderFactory
import org.w3c.dom.Element

object DexReferences {
    private val runtimeTypes = setOf(
        "Ldalvik/annotation/AnnotationDefault;",
        "Ldalvik/annotation/EnclosingClass;", "Ldalvik/annotation/InnerClass;",
        "Ldalvik/annotation/MemberClasses;", "Ldalvik/annotation/Signature;",
        "Llibcore/io/Memory;", "Lsun/misc/Unsafe;",
    )
    private val inputMergers = setOf(
        "Landroidx/work/ArrayCreatingInputMerger;", "Landroidx/work/OverwritingInputMerger;",
    )
    data class Types(val referenced: Set<String>, val defined: Set<String>,
        val superclass: Map<String, String> = emptyMap(), val noArgConstructor: Set<String> = emptySet())
    data class Scan(val classes: Int, val references: Int, val dexBytes: Long, val artifactBytes: Long,
        val admitted: List<String>, val missing: List<String>, val unconstructible: List<String> = emptyList(),
        val manifestClasses: List<String> = emptyList()) {
        fun lines(name: String): List<String> = listOf(
            "${if (missing.isEmpty() && unconstructible.isEmpty()) "PASS" else "FAIL"} dex references $name: $classes classes, $references types, " +
                "$dexBytes dex bytes, $artifactBytes artifact bytes, ${admitted.size} admitted, ${missing.size} dangling, " +
                "${unconstructible.size} without the public constructor reflection needs, ${manifestClasses.size} manifest classes",
        ) + admitted.map { "  ADMITTED $it" } + missing.map { "  DANGLING $it" } + unconstructible.map { "  NO-CONSTRUCTOR $it" } +
            manifestClasses.map { "  MANIFEST $it" }
        fun requireClosed() {
            require(missing.isEmpty()) { "Dangling dex references:\n${missing.joinToString("\n")}" }
            require(unconstructible.isEmpty()) { "Reflected classes without a public no-argument constructor:\n${unconstructible.joinToString("\n")}" }
        }
    }

    fun manifestClasses(file: File): Set<String> {
        val factory = DocumentBuilderFactory.newInstance().apply {
            isNamespaceAware = true
            setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true)
            setFeature("http://apache.org/xml/features/disallow-doctype-decl", true)
            setAttribute(XMLConstants.ACCESS_EXTERNAL_DTD, "")
            setAttribute(XMLConstants.ACCESS_EXTERNAL_SCHEMA, "")
            isXIncludeAware = false
            isExpandEntityReferences = false
        }
        val root = factory.newDocumentBuilder().parse(file).documentElement
        val packageName = root.getAttribute("package")
        require(root.tagName == "manifest" && packageName.isNotBlank()) { "A merged manifest with its package is required" }
        fun Element.android(name: String) = getAttributeNS("http://schemas.android.com/apk/res/android", name)
        fun Element.children(): List<Element> = (0 until childNodes.length).map { childNodes.item(it) }.filterIsInstance<Element>()
        fun descriptor(name: String, component: Boolean): String {
            require(name.isNotBlank() && !name.contains("\${")) { "Unresolved manifest class: $name" }
            val resolved = when {
                !component -> {
                    require(!name.startsWith('.') && '.' in name) { "Startup initializer must name its class literally: $name" }
                    name
                }
                name.startsWith('.') -> packageName + name
                '.' !in name -> "$packageName.$name"
                else -> name
            }
            return "L${resolved.replace('.', '/')};"
        }
        val app = root.children().singleOrNull { it.tagName == "application" }
            ?: throw IllegalArgumentException("The merged manifest requires one application")
        val classes = mutableSetOf<String>()
        if (app.android("name").isNotEmpty()) classes += descriptor(app.android("name"), true)
        for (component in app.children()) {
            when (component.tagName) {
                "activity", "service", "receiver", "provider" -> classes += descriptor(component.android("name"), true)
                "activity-alias" -> classes += descriptor(component.android("targetActivity"), true)
            }
            if (component.tagName == "provider") for (metadata in component.children()) {
                if (metadata.tagName == "meta-data" && metadata.android("value") in setOf("androidx.startup", "@string/androidx_startup")) {
                    classes += descriptor(metadata.android("name"), false)
                }
            }
        }
        return classes
    }

    fun readDex(bytes: ByteArray): Types {
        require(bytes.size >= 0x70 && bytes.copyOfRange(0, 4).contentEquals("dex\n".toByteArray())) { "Invalid dex header" }
        val data = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        require(data.getInt(0x20) == bytes.size && data.getInt(0x28) == 0x12345678) { "Invalid dex size or byte order" }
        fun table(countOffset: Int, width: Int): Pair<Int, Int> {
            val count = data.getInt(countOffset); val offset = data.getInt(countOffset + 4)
            require(count >= 0 && offset >= 0 && offset.toLong() + count.toLong() * width <= bytes.size) { "Invalid dex table" }
            return count to offset
        }
        val (stringCount, strings) = table(0x38, 4)
        val (typeCount, types) = table(0x40, 4)
        val (classCount, classes) = table(0x60, 32)
        fun descriptor(index: Int): String {
            require(index in 0 until stringCount) { "Invalid dex string index" }
            var at = data.getInt(strings + index * 4)
            var lengthBytes = 0
            do { require(at in bytes.indices && ++lengthBytes <= 5) { "Invalid dex string length" } }
            while (bytes[at++].toInt() and 0x80 != 0)
            val start = at
            while (at in bytes.indices && bytes[at] != 0.toByte()) at++
            require(at in bytes.indices) { "Unterminated dex descriptor" }
            return String(bytes, start, at - start, charset("CESU-8"))
        }
        val names = List(typeCount) { descriptor(data.getInt(types + it * 4)) }
        val (protoCount, protos) = table(0x48, 12)
        val (methodCount, methods) = table(0x58, 8)
        fun noArgInit(methodIndex: Int): Boolean {
            require(methodIndex in 0 until methodCount) { "Invalid dex method index" }
            val proto = data.getShort(methods + methodIndex * 8 + 2).toInt() and 0xffff
            val name = data.getInt(methods + methodIndex * 8 + 4)
            require(proto in 0 until protoCount) { "Invalid dex proto index" }
            return data.getInt(protos + proto * 12 + 8) == 0 && descriptor(name) == "<init>"
        }
        var cursor = 0
        fun uleb(): Int {
            var result = 0; var shift = 0
            do {
                require(cursor in bytes.indices && shift <= 28) { "Invalid dex ULEB128" }
                val b = bytes[cursor++].toInt(); result = result or ((b and 0x7f) shl shift); shift += 7
            } while (b and 0x80 != 0)
            return result
        }
        val defined = mutableSetOf<String>(); val superclass = mutableMapOf<String, String>(); val constructible = mutableSetOf<String>()
        for (index in 0 until classCount) {
            val def = classes + index * 32
            val type = data.getInt(def)
            require(type in names.indices) { "Invalid dex class index" }
            val name = names[type]; defined += name
            val classFlags = data.getInt(def + 4)
            val superIndex = data.getInt(def + 8)
            if (superIndex in names.indices) superclass[name] = names[superIndex]
            val classData = data.getInt(def + 24)
            if (classData == 0) continue
            cursor = classData
            val staticFields = uleb(); val instanceFields = uleb(); val directMethods = uleb(); uleb()
            repeat(staticFields + instanceFields) { uleb(); uleb() }
            var methodIndex = 0
            repeat(directMethods) {
                methodIndex += uleb(); val flags = uleb(); uleb()
                if (noArgInit(methodIndex) && flags and 0x1 != 0 && classFlags and 0x1 != 0 && classFlags and 0x400 == 0) {
                    constructible += name
                }
            }
        }
        return Types(names.toSet(), defined, superclass, constructible)
    }

    fun unconstructible(defined: Set<String>, superclass: Map<String, String>, constructible: Set<String>): List<String> =
        defined.filter { name ->
            (name in inputMergers || (name.endsWith("_Impl;") && superclass[name] == name.removeSuffix("_Impl;") + ";")) &&
                name !in constructible
        }.sorted()

    fun unresolved(referenced: Set<String>, defined: Set<String>, platform: Set<String>): List<String> =
        referenced.map { it.trimStart('[') }.filter { it.startsWith('L') && it !in defined && it !in platform }.distinct().sorted()

    fun scan(artifact: File, platformJars: Set<File>, billingTelemetry: Boolean = false, manifest: File? = null): Scan {
        val runtimeJars = platformJars.filterNot { it.name == "core-lambda-stubs.jar" }
        require(runtimeJars.isNotEmpty()) { "The Android runtime classpath is required" }
        val platform = runtimeJars.flatMap { jar -> ZipFile(jar).use { zip ->
            zip.entries().asSequence().filter { !it.isDirectory && it.name.endsWith(".class") }
                .map { "L${it.name.removeSuffix(".class")};" }.toList()
        } }.toSet()
        val referenced = mutableSetOf<String>(); val defined = mutableSetOf<String>()
        val superclass = mutableMapOf<String, String>(); val constructible = mutableSetOf<String>()
        var dexBytes = 0L
        ZipFile(artifact).use { zip ->
            val dex = zip.entries().asSequence().filter {
                Regex("(?:classes[0-9]*|[^/]+/dex/classes[0-9]*)\\.dex").matches(it.name)
            }.toList()
            require(dex.isNotEmpty()) { "The release artifact contains no dex" }
            for (entry in dex) {
                val bytes = zip.getInputStream(entry).use { it.readBytes() }
                dexBytes += bytes.size
                val types = readDex(bytes); referenced += types.referenced; defined += types.defined
                superclass += types.superclass; constructible += types.noArgConstructor
            }
        }
        val manifestClasses = manifest?.let(::manifestClasses).orEmpty()
        val (admitted, missing) = unresolved(referenced, defined, platform + runtimeTypes).partition {
            billingTelemetry && it.startsWith("Lcom/google/android/datatransport/") && it !in manifestClasses
        }
        return Scan(defined.size, referenced.size, dexBytes, artifact.length(), admitted,
            (missing + (manifestClasses - defined)).distinct().sorted(),
            (unconstructible(defined, superclass, constructible) + (manifestClasses.intersect(defined) - constructible)).distinct().sorted(),
            manifestClasses.sorted())
    }
}
