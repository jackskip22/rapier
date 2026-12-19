package rapier.build

import java.io.ByteArrayInputStream
import java.io.File
import java.util.zip.ZipFile
import javax.xml.XMLConstants
import javax.xml.parsers.DocumentBuilderFactory
import org.w3c.dom.Element

object AssetPackPolicy {
    private const val DIST_NS = "http://schemas.android.com/apk/distribution"
    private const val ANDROID_NS = "http://schemas.android.com/apk/res/android"

    const val BOUNDARY =
        "Android asset-pack boundary refused: nothing downloads before a person's action, and a share or an opened Converter counts as one. " +
        "Nothing may download at install, at start, from the widget, or in the background. " +
        "Automatic packs (fast-follow and install-time) are forbidden, the widget lives in the base app, and only on-demand asset packs are allowed."

    val FORBIDDEN_PROJECTS = setOf(":widget")
    val FORBIDDEN_PACKS = setOf("rapierwidget")

    val ALLOWED_RAPIER_PACKS = setOf(
        "rapierplugins",
        "rapierdrawing",
        "rapiernotes",
        "rapierdocument",
        "rapierpresets",
        "rapierjxlcomplete",
        "rapierborders",
        "rapierletters",
        "rapierocr",
        "rapierelementsac",
        "rapierelementsdn",
        "rapierelementsoz",
    )

    val COMPLETE_PARTS = listOf("jxlcomplete", "jxlexample", "jxlclip", "jxlbig", "mediabunny", "jxlglitch", "jxlmax")

    val RAPIER_BASE_REQUIRED_ASSETS = setOf(
        "base/assets/rapier.html",
        "base/assets/parts/rapier-jxl.txt",
        "base/assets/widget/widget.html",
        "base/assets/widget/notes/widget-runtime.mjs",
    )

    val RAPIER_BASE_FORBIDDEN_PACKED_PARTS = setOf(
        "base/assets/parts/rapier-drawing.txt",
        "base/assets/parts/rapier-notes.txt",
        "base/assets/parts/rapier-document.txt",
        "base/assets/parts/rapier-presets.txt",
    ) + COMPLETE_PARTS.map { "base/assets/parts/rapier-$it.txt" }

    data class Attr(val namespaceUri: String, val name: String, val value: String)
    data class NodeTree(
        val namespaceUri: String,
        val name: String,
        val attributes: List<Attr>,
        val children: List<NodeTree>,
    ) {
        fun attr(localName: String, ns: String = ""): String =
            attributes.firstOrNull { it.namespaceUri == ns && it.name == localName }?.value.orEmpty()
    }

    private fun fail(detail: String): Nothing = throw IllegalArgumentException("$BOUNDARY ($detail)")

    fun isRapierMainApp(applicationId: String): Boolean =
        applicationId in setOf(ManifestPolicy.MAIN_PACKAGE, ManifestPolicy.MAIN_PACKAGE + ".debug", ManifestPolicy.MAIN_PACKAGE + ".alpha")

    fun verifyProjectPack(projectPath: String, packName: String, deliveryType: String?) {
        if (projectPath in FORBIDDEN_PROJECTS) fail("$projectPath must live in :app base assets, never an asset pack")
        if (packName.isBlank() || packName in FORBIDDEN_PACKS) fail("$projectPath has forbidden or empty packName '$packName'")
        val mode = deliveryType?.trim().orEmpty()
        if (mode != "on-demand") fail("$projectPath pack '$packName' declares deliveryType='${mode.ifEmpty { "unset" }}'")
    }

    fun verifyDeclaredAppPacks(declaredPaths: Collection<String>, verifiedProjectPacks: Map<String, String>) {
        for (path in declaredPaths) {
            if (path in FORBIDDEN_PROJECTS) fail(":app declares base-owned module '$path' in assetPacks")
            val packName = verifiedProjectPacks[path] ?: fail(":app declares unverified assetPack '$path'")
            if (packName in FORBIDDEN_PACKS) fail(":app declares forbidden pack '$packName'")
        }
    }

    fun stripComments(source: String): String {
        val out = StringBuilder(source.length)
        var i = 0
        var inString = false
        var escape = false
        while (i < source.length) {
            val c = source[i]
            if (inString) {
                out.append(c)
                if (escape) escape = false
                else if (c == '\\') escape = true
                else if (c == '"') inString = false
                i++
                continue
            }
            if (c == '"') {
                inString = true
                out.append(c)
                i++
                continue
            }
            if (c == '/' && i + 1 < source.length && source[i + 1] == '/') {
                while (i < source.length && source[i] != '\n') i++
                continue
            }
            if (c == '/' && i + 1 < source.length && source[i + 1] == '*') {
                i += 2
                while (i + 1 < source.length && !(source[i] == '*' && source[i + 1] == '/')) i++
                if (i + 1 >= source.length) fail("unterminated block comment in Gradle script")
                i += 2
                continue
            }
            out.append(c)
            i++
        }
        return out.toString()
    }

    fun verifyGradleScript(file: File): String {
        require(file.isFile && file.length() in 1..256_000) { "Missing or oversized Gradle script: ${file.path}" }
        return verifyGradleScriptText(file.path, file.readText(Charsets.UTF_8))
    }

    fun verifyGradleScriptText(label: String, rawSource: String): String {
        val code = stripComments(rawSource)
        if (!Regex("""com\.android\.asset-pack""").containsMatchIn(code)) {
            fail("$label is not a com.android.asset-pack script")
        }
        val packMatch = Regex("""packName\s*(?:\.\s*set\s*\(\s*|=\s*)"([^"]+)"""").find(code)
            ?: fail("$label does not declare a literal packName")
        val packName = packMatch.groupValues[1]
        if (packName in FORBIDDEN_PACKS) fail("$label declares base-owned pack '$packName'")
        if (Regex("""["'](?:fast-follow|install-time)["']|\bfastFollow\b|\binstallTime\b""").containsMatchIn(code)) {
            fail("$label declares automatic delivery for '$packName'")
        }
        val deliveryMatches = Regex("""deliveryType\s*(?:\.\s*set\s*\(\s*|=\s*)"([^"]+)"""").findAll(code).map { it.groupValues[1] }.toList()
        if (deliveryMatches != listOf("on-demand")) {
            fail("$label pack '$packName' must declare exactly deliveryType = \"on-demand\" (found ${deliveryMatches.ifEmpty { listOf("none") }})")
        }
        return packName
    }

    private fun xmlFactory(): DocumentBuilderFactory = DocumentBuilderFactory.newInstance().apply {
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

    fun manifestPackage(file: File): String {
        require(file.isFile && file.length() in 1..2_000_000) { "Missing or oversized manifest: ${file.name}" }
        val root = xmlFactory().newDocumentBuilder().parse(file).documentElement
        val pkg = root.getAttribute("package")
        require(root.tagName == "manifest" && pkg.isNotBlank()) { "A merged manifest with its package is required" }
        return pkg
    }

    private fun domToTree(element: Element): NodeTree {
        val attrs = (0 until element.attributes.length).mapNotNull { idx ->
            val a = element.attributes.item(idx)
            val ns = a.namespaceURI.orEmpty()
            val local = a.localName ?: a.nodeName
            if (ns == "http://www.w3.org/2000/xmlns/" || a.nodeName == "xmlns" || a.nodeName.startsWith("xmlns:")) null
            else Attr(ns, local, a.nodeValue)
        }
        val children = (0 until element.childNodes.length)
            .map { element.childNodes.item(it) }
            .filterIsInstance<Element>()
            .map(::domToTree)
        return NodeTree(element.namespaceURI.orEmpty(), element.localName ?: element.tagName, attrs, children)
    }

    fun readProtoXml(bytes: ByteArray): NodeTree {
        require(bytes.isNotEmpty() && bytes.size <= 2_000_000) { "Invalid protobuf XML size" }
        class Reader(val buf: ByteArray, var pos: Int, val end: Int) {
            fun hasRemaining(): Boolean = pos < end
            fun readVarint(): Long {
                var result = 0L
                var shift = 0
                while (true) {
                    if (pos >= end || shift > 63) fail("malformed protobuf varint in bundle manifest")
                    val b = buf[pos++].toInt() and 0xff
                    result = result or ((b.toLong() and 0x7fL) shl shift)
                    if (b and 0x80 == 0) return result
                    shift += 7
                }
            }
            fun readSlice(): Reader {
                val len = readVarint()
                if (len < 0L || len > (end - pos).toLong()) fail("truncated protobuf length-delimited field in bundle manifest")
                val sliceEnd = pos + len.toInt()
                val sub = Reader(buf, pos, sliceEnd)
                pos = sliceEnd
                return sub
            }
            fun readUtf8(): String {
                val sub = readSlice()
                return String(sub.buf, sub.pos, sub.end - sub.pos, Charsets.UTF_8)
            }
            fun skip(wireType: Int) {
                when (wireType) {
                    0 -> { readVarint() }
                    1 -> { if (pos + 8 > end) fail("truncated 64-bit protobuf field"); pos += 8 }
                    2 -> { readSlice() }
                    5 -> { if (pos + 4 > end) fail("truncated 32-bit protobuf field"); pos += 4 }
                    else -> fail("unsupported protobuf wire type $wireType in bundle manifest")
                }
            }
        }

        fun parseAttribute(r: Reader): Attr {
            var ns = ""
            var name = ""
            var value = ""
            while (r.hasRemaining()) {
                val tag = r.readVarint().toInt()
                val field = tag ushr 3
                val wire = tag and 0x7
                when {
                    field == 1 && wire == 2 -> ns = r.readUtf8()
                    field == 2 && wire == 2 -> name = r.readUtf8()
                    field == 3 && wire == 2 -> value = r.readUtf8()
                    else -> r.skip(wire)
                }
            }
            return Attr(ns, name, value)
        }

        fun parseNode(r: Reader, depth: Int): NodeTree? {
            if (depth > 32) fail("excessive protobuf XML nesting depth")
            var element: NodeTree? = null
            while (r.hasRemaining()) {
                val tag = r.readVarint().toInt()
                val field = tag ushr 3
                val wire = tag and 0x7
                if (field == 1 && wire == 2) {
                    val er = r.readSlice()
                    var ns = ""
                    var name = ""
                    val attrs = mutableListOf<Attr>()
                    val children = mutableListOf<NodeTree>()
                    while (er.hasRemaining()) {
                        val etag = er.readVarint().toInt()
                        val efield = etag ushr 3
                        val ewire = etag and 0x7
                        when {
                            efield == 2 && ewire == 2 -> ns = er.readUtf8()
                            efield == 3 && ewire == 2 -> name = er.readUtf8()
                            efield == 4 && ewire == 2 -> attrs += parseAttribute(er.readSlice())
                            efield == 5 && ewire == 2 -> parseNode(er.readSlice(), depth + 1)?.let(children::add)
                            else -> er.skip(ewire)
                        }
                    }
                    element = NodeTree(ns, name, attrs, children)
                } else {
                    r.skip(wire)
                }
            }
            return element
        }

        return parseNode(Reader(bytes, 0, bytes.size), 0) ?: fail("protobuf bundle manifest has no root element")
    }

    fun parseManifestBytes(bytes: ByteArray): NodeTree {
        require(bytes.isNotEmpty() && bytes.size <= 2_000_000) { "Missing or oversized pack manifest" }
        val firstNonWs = bytes.firstOrNull {
            it != 0xef.toByte() && it != 0xbb.toByte() && it != 0xbf.toByte() &&
                it != ' '.code.toByte() && it != '\n'.code.toByte() && it != '\r'.code.toByte() && it != '\t'.code.toByte()
        } ?: fail("blank pack manifest")
        return if (firstNonWs == '<'.code.toByte()) {
            try {
                domToTree(xmlFactory().newDocumentBuilder().parse(ByteArrayInputStream(bytes)).documentElement)
            } catch (e: Exception) {
                fail("malformed XML pack manifest: ${e.message}")
            }
        } else if (bytes[0] == 0x0a.toByte()) {
            readProtoXml(bytes)
        } else {
            fail("unrecognized pack manifest format")
        }
    }

    fun verifyPackManifest(expectedModule: String, bytes: ByteArray): String {
        if (expectedModule in FORBIDDEN_PACKS) fail("module '$expectedModule' must live in base, never an asset pack")
        val root = parseManifestBytes(bytes)
        if (root.namespaceUri.isNotEmpty() || root.name != "manifest") fail("module '$expectedModule' manifest root is not <manifest>")
        val split = root.attr("split")
        if (split.isNotEmpty() && split != expectedModule) fail("module '$expectedModule' manifest split='$split' mismatch")
        val packName = split.ifEmpty { expectedModule }
        if (packName in FORBIDDEN_PACKS) fail("forbidden pack '$packName'")

        fun allDescendants(node: NodeTree): List<NodeTree> = listOf(node) + node.children.flatMap(::allDescendants)
        for (node in allDescendants(root)) {
            if (node.name in setOf("fast-follow", "install-time", "permanent")) {
                fail("pack '$packName' declares automatic delivery element <${node.name}>")
            }
            for (attr in node.attributes) {
                if (attr.value in setOf("fast-follow", "install-time")) {
                    fail("pack '$packName' declares automatic delivery attribute ${attr.name}='${attr.value}'")
                }
            }
        }

        val distModules = root.children.filter { it.namespaceUri == DIST_NS && it.name == "module" }
        if (distModules.size != 1) fail("pack '$packName' must declare exactly one <dist:module> (found ${distModules.size})")
        val distModule = distModules.single()
        val moduleType = distModule.attr("type", DIST_NS).ifEmpty { distModule.attr("type") }
        if (moduleType.isNotEmpty() && moduleType != "asset-pack") {
            fail("module '$packName' has unexpected dist:type='$moduleType'")
        }
        val deliveries = distModule.children.filter { it.namespaceUri == DIST_NS && it.name == "delivery" }
        if (deliveries.size != 1) {
            fail("pack '$packName' omits <dist:delivery> (implicit install-time delivery is forbidden)")
        }
        val modes = deliveries.single().children
        if (modes.size != 1 || modes.single().namespaceUri != DIST_NS || modes.single().name != "on-demand") {
            val names = modes.map { "${it.namespaceUri}:${it.name}" }.ifEmpty { listOf("none") }
            fail("pack '$packName' delivery must be strictly <dist:on-demand/> (found $names)")
        }
        if (modes.single().children.isNotEmpty() || modes.single().attributes.isNotEmpty()) {
            fail("pack '$packName' <dist:on-demand/> must be unconditional")
        }
        val instant = distModule.attr("instant", DIST_NS).ifEmpty { distModule.attr("instant", ANDROID_NS) }
        if (instant == "true") fail("pack '$packName' unexpected instant delivery")
        return packName
    }

    fun verifyBundle(bundle: File, applicationId: String): List<String> {
        require(bundle.isFile && bundle.length() > 0L) { "Missing or empty bundle: ${bundle.path}" }
        val lines = mutableListOf<String>()
        ZipFile(bundle).use { zip ->
            val entries = zip.entries().asSequence().filter { !it.isDirectory }.associateBy { it.name }
            val topDirs = entries.keys.mapNotNull { name ->
                name.substringBefore('/', "").takeIf { it.isNotEmpty() && '/' in name && it !in setOf("BUNDLE-METADATA", "META-INF") }
            }.toSortedSet()
            if ("base" !in topDirs) fail("${bundle.name} contains no base/ module")
            val packModules = topDirs - "base"
            for (module in packModules) {
                if (module in FORBIDDEN_PACKS) fail("${bundle.name} carries forbidden pack module '$module/'")
                val manifestEntry = entries["$module/manifest/AndroidManifest.xml"]
                    ?: fail("${bundle.name} module '$module/' has no manifest/AndroidManifest.xml")
                val bytes = zip.getInputStream(manifestEntry).use { it.readBytes() }
                verifyPackManifest(module, bytes)
                if (isRapierMainApp(applicationId) && module !in ALLOWED_RAPIER_PACKS) {
                    fail("${bundle.name} carries unreviewed asset pack '$module/' for $applicationId")
                }
            }

            if (isRapierMainApp(applicationId)) {
                for (requiredPath in RAPIER_BASE_REQUIRED_ASSETS) {
                    val entry = entries[requiredPath]
                        ?: fail("${bundle.name} is missing base-carried asset '$requiredPath'")
                    if (entry.size <= 0L) fail("${bundle.name} has empty base-carried asset '$requiredPath'")
                }
                for (forbiddenPackedPart in RAPIER_BASE_FORBIDDEN_PACKED_PARTS) {
                    if (forbiddenPackedPart in entries) {
                        fail("${bundle.name} leaks packed on-demand part '$forbiddenPackedPart' into base/")
                    }
                }
                for (pack in ALLOWED_RAPIER_PACKS - packModules) fail("${bundle.name} is missing asset pack '$pack'")
                val completeAssets = COMPLETE_PARTS.map { "parts/rapier-$it.txt" } + "licenses/mediabunny/MPL-2.0.txt"
                for (path in completeAssets) {
                    val entry = entries["rapierjxlcomplete/assets/$path"]
                        ?: fail("${bundle.name} rapierjxlcomplete/ is missing assets/$path")
                    if (entry.size <= 0L) fail("${bundle.name} rapierjxlcomplete/ has empty $path")
                }
            }
            lines += "PASS asset-pack boundary ${bundle.name} ($applicationId): ${packModules.size} on-demand packs (${packModules.joinToString()}), 0 automatic packs"
        }
        return lines
    }
}
