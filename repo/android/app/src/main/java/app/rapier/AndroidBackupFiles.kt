package app.rapier

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.util.UUID

internal data class AndroidBackupEntry(val name: String, val size: Long, val digest: String = AndroidBackupFiles.ZERO_DIGEST) {
    fun json(includeDigest: Boolean = true) = JSONObject().put("name", name).put("size", size).apply {
        if (includeDigest) put("digest", digest)
    }
}

internal data class AndroidBackupPlan(val files: List<AndroidBackupEntry>, val omitted: List<AndroidBackupEntry>,
    val totalBytes: Long, val archiveBytes: Long, val quota: Long, val tooLarge: Boolean, val waterPalettesBytes: Long = 0) {
    val selectedBytes: Long get() = files.sumOf { it.size } + waterPalettesBytes
}

internal class AndroidBackupFiles(val notes: File, private val inbox: File) {
    private data class Reader(val stream: FileInputStream, val session: String, val size: Long, var offset: Long = 0)
    private val readers = mutableMapOf<String, Reader>()

    fun inventory(): List<AndroidBackupEntry> {
        for (name in listOf(".rapier-owner.json", ".rapier-index.json")) {
            if (Files.exists(File(notes, name).toPath(), NOFOLLOW_LINKS)) throw IOException("pending-write")
        }
        val entries = mutableListOf<AndroidBackupEntry>()
        val portableNames = mutableSetOf<String>()
        for (prefix in prefixes) {
            val dir = safeFile(notes, prefix, directory = true)
            if (!Files.exists(dir.toPath(), NOFOLLOW_LINKS)) continue
            require(Files.isDirectory(dir.toPath(), NOFOLLOW_LINKS)) { "A Notes directory is unreadable" }
            Files.newDirectoryStream(dir.toPath()).use { paths -> for (path in paths) {
                val name = (if (prefix.isEmpty()) "" else "$prefix/") + path.fileName
                if (!allowed(name)) continue
                require(name.none { it.code < 32 || it.code == 127 } &&
                    portableNames.add(java.text.Normalizer.normalize(name, java.text.Normalizer.Form.NFC).lowercase(java.util.Locale.ROOT))) {
                    "A Notes filename cannot be restored without ambiguous references"
                }
                val file = safeFile(notes, name)
                require(Files.isRegularFile(file.toPath(), NOFOLLOW_LINKS)) { "A backup member is not a regular file" }
                entries.add(AndroidBackupEntry(name, Files.size(path)))
            } }
        }
        return entries.sortedBy { it.name }
    }

    fun prove(entry: AndroidBackupEntry): AndroidBackupEntry {
        require(allowed(entry.name)) { "Unapproved backup member" }
        val file = safeFile(notes, entry.name)
        check(file.length() == entry.size) { "A note changed during backup" }
        val digest = NoteFiles.sha(file)
        check(file.length() == entry.size) { "A note changed during backup" }
        return entry.copy(digest = digest)
    }

    fun source(entry: AndroidBackupEntry): File = safeFile(notes, entry.name).also {
        check(it.length() == entry.size && NoteFiles.sha(it) == entry.digest) { "A note changed during backup" }
    }

    fun startRestore(): String {
        val id = UUID.randomUUID().toString()
        safeFile(inbox, id, directory = true, createParent = true).let {
            Files.createDirectory(it.toPath()); NoteFiles.syncDirectory(inbox)
        }
        return id
    }

    fun receive(session: String, path: String, size: Long, input: InputStream) {
        val root = sessionRoot(session)
        var file: File? = null
        var output: FileOutputStream? = null
        var failed: Exception? = null
        try {
            require(size >= 0 && payloadPath(path)) { "Unapproved Android restore path" }
            require(path != PALETTES_PATH || size in 1..WaterPalettes.MAX_BYTES.toLong()) { "Invalid restored palette size" }
            file = safeFile(root, path, createParent = true)
            require(!file.exists()) { "Duplicate Android restore member" }
            Files.createFile(file.toPath())
            output = FileOutputStream(file)
        } catch (error: Exception) { failed = error }
        val bytes = ByteArray(NativeNotesStore.CHUNK)
        var left = size.coerceAtLeast(0)
        try {
            while (left > 0) {
                val count = input.read(bytes, 0, minOf(left, bytes.size.toLong()).toInt())
                if (count < 0) throw IOException("The Android restore entry was truncated")
                if (count == 0) continue
                left -= count
                if (failed == null) try { output!!.write(bytes, 0, count) } catch (error: Exception) { failed = error }
            }
            if (failed == null) {
                output!!.fd.sync()
                check(file!!.length() == size) { "The Android restore entry has the wrong size" }
            }
        } catch (error: Exception) { failed = error }
        finally { try { output?.close() } catch (error: Exception) { failed = error } }
        if (failed != null) markFailed(root, failed.message ?: "Android restore failed")
    }

    fun finishRestore(session: String): Boolean {
        val root = sessionRoot(session)
        if (File(root, "failed").exists()) return false
        return try {
            val (manifest, raw) = readManifest(root)
            val expected = mutableSetOf("android-backup/manifest.json", "android-backup/settings.json")
            val files = manifest.getJSONArray("files")
            for (i in 0 until files.length()) {
                val entry = entry(files.getJSONObject(i))
                require(expected.add("notes/" + entry.name)) { "Repeated backup member" }
                val source = safeFile(root, "notes/" + entry.name)
                check(source.length() == entry.size && NoteFiles.sha(source) == entry.digest) { "An Android restore member failed verification" }
            }
            val settings = safeFile(root, "android-backup/settings.json")
            check(settings.length() == exact(manifest, "settingsSize") && NoteFiles.sha(settings) == manifest.getString("settingsDigest")) { "Android settings failed verification" }
            checkedSettings(JSONObject(settings.readText(Charsets.UTF_8)))
            if (readWaterPalettes(root, manifest) != null) expected.add(PALETTES_PATH)
            val actual = Files.walk(root.toPath()).use { paths -> paths.iterator().asSequence().filter { Files.isRegularFile(it, NOFOLLOW_LINKS) }
                .map { root.toPath().relativize(it).toString().replace(File.separatorChar, '/') }.toSet() }
            check(actual == expected) { "The Android restore snapshot is incomplete" }
            writeAtomic(File(root, "ready"), sha(raw).toByteArray(Charsets.US_ASCII))
            true
        } catch (error: Exception) { markFailed(root, error.message ?: "Android restore failed"); false }
    }

    fun pending(): JSONArray {
        val out = JSONArray()
        if (!inbox.exists()) return out
        for (root in inbox.listFiles().orEmpty().sortedBy { it.name }) {
            if (root.name.startsWith("completed-") && sessionPattern.matches(root.name.removePrefix("completed-"))) {
                runCatching { removeTree(root) }; continue
            }
            if (!sessionPattern.matches(root.name) || Files.isSymbolicLink(root.toPath()) || !File(root, "ready").isFile) continue
            try {
                val (manifest, raw) = readManifest(root)
                val digest = sha(raw)
                check(File(root, "ready").readText() == digest) { "The Android restore manifest changed" }
                val settingsFile = safeFile(root, "android-backup/settings.json")
                check(settingsFile.length() == exact(manifest, "settingsSize") && NoteFiles.sha(settingsFile) == manifest.getString("settingsDigest")) { "The Android restore settings changed" }
                val settings = checkedSettings(JSONObject(settingsFile.readText(Charsets.UTF_8)))
                readWaterPalettes(root, manifest)
                out.put(JSONObject().put("id", root.name).put("manifest", manifest).put("manifestSize", raw.size).put("manifestDigest", digest).put("settings", settings))
            } catch (error: Exception) {
                runCatching { markFailed(root, error.message ?: "The restored snapshot is unreadable") }
                runCatching { Files.deleteIfExists(File(root, "ready").toPath()) }
            }
        }
        return out
    }

    fun unfinished(): Int = inbox.listFiles().orEmpty().count { sessionPattern.matches(it.name) && !File(it, "ready").isFile }

    private fun member(session: String, name: String): Pair<AndroidBackupEntry, File> {
        require(allowed(name) || name in setOf("android-backup/manifest.json", "android-backup/settings.json", PALETTES_PATH)) { "Unapproved restore member" }
        val root = sessionRoot(session)
        check(File(root, "ready").isFile) { "The Android restore is not complete" }
        val (manifest, raw) = readManifest(root)
        check(File(root, "ready").readText() == sha(raw)) { "The Android restore manifest changed" }
        if (name == "android-backup/manifest.json") return AndroidBackupEntry(name, raw.size.toLong(), sha(raw)) to safeFile(root, name)
        if (name == "android-backup/settings.json") {
            val file = safeFile(root, name)
            val entry = AndroidBackupEntry(name, exact(manifest, "settingsSize"), manifest.getString("settingsDigest"))
            check(file.length() == entry.size && NoteFiles.sha(file) == entry.digest) { "The Android restore settings changed" }
            return entry to file
        }
        if (name == PALETTES_PATH) {
            val bytes = readWaterPalettes(root, manifest) ?: error("The Android restore has no saved palettes")
            return AndroidBackupEntry(name, bytes.size.toLong(), sha(bytes)) to safeFile(root, name)
        }
        val rows = manifest.getJSONArray("files")
        val found = (0 until rows.length()).map { entry(rows.getJSONObject(it)) }.singleOrNull { it.name == name }
            ?: error("The Android restore does not contain this file")
        val file = safeFile(root, "notes/$name")
        check(Files.isRegularFile(file.toPath(), NOFOLLOW_LINKS) && file.length() == found.size) { "The Android restore member changed" }
        return found to file
    }

    fun beginRead(session: String, id: String, name: String): JSONObject {
        require(id.isNotBlank() && id.length <= 160 && id !in readers) { "Invalid restore read" }
        val (entry, file) = member(session, name)
        val stream = FileInputStream(file)
        if (entry.size == 0L) stream.close() else readers[id] = Reader(stream, session, entry.size)
        return JSONObject().put("size", entry.size).put("modified", 0)
    }

    fun readChunk(session: String, id: String, offset: Long, size: Int): ByteArray {
        val reader = readers[id] ?: error("Unknown Android restore read")
        require(reader.session == session && offset == reader.offset && size in 1..NativeNotesStore.CHUNK && size <= reader.size - offset) { "Invalid Android restore range" }
        val bytes = ByteArray(size)
        var at = 0
        while (at < size) { val n = reader.stream.read(bytes, at, size - at); if (n <= 0) throw IOException("The restore file ended early"); at += n }
        reader.offset += size
        if (reader.offset == reader.size) closeRead(session, id)
        return bytes
    }

    fun closeRead(session: String, id: String) {
        val reader = readers[id] ?: return
        require(reader.session == session) { "Another restore owns this read" }
        readers.remove(id); reader.stream.close()
    }

    fun copy(session: String, name: String, target: String, digest: String): JSONObject {
        require(immutable(name) && immutable(target)) { "Only immutable restore files can be copied" }
        val (entry, source) = member(session, name)
        require(entry.digest == digest && NoteFiles.sha(source) == digest) { "The restore copy failed verification" }
        val destination = safeFile(notes, target, createParent = true)
        NoteOwners.shared.locked(destination) {
            if (Files.exists(destination.toPath(), NOFOLLOW_LINKS)) {
                check(Files.isRegularFile(destination.toPath(), NOFOLLOW_LINKS) && destination.length() == entry.size && NoteFiles.sha(destination) == digest) { "An existing file differs from the restore copy" }
            } else {
                val temp = NoteFiles.tempBeside(source, destination)
                try {
                    check(temp.length() == entry.size && NoteFiles.sha(temp) == digest) { "The restore copy failed readback" }
                    Files.createLink(destination.toPath(), temp.toPath())
                    NoteFiles.syncDirectory(destination.parentFile!!)
                    NoteOwners.shared.bump(destination)
                    check(destination.length() == entry.size && NoteFiles.sha(destination) == digest) { "The restored file failed readback" }
                } finally { Files.deleteIfExists(temp.toPath()) }
            }
        }
        return JSONObject().put("copied", true).put("size", entry.size).put("digest", digest)
    }

    fun complete(session: String, digest: String) {
        val root = sessionRoot(session)
        check(File(root, "ready").readText() == digest && sha(readManifest(root).second) == digest) { "The Android restore receipt changed" }
        check(readers.values.none { it.session == session }) { "The Android restore is still being read" }
        val retired = File(inbox, "completed-$session")
        Files.move(root.toPath(), retired.toPath(), java.nio.file.StandardCopyOption.ATOMIC_MOVE)
        NoteFiles.syncDirectory(inbox)
        runCatching { removeTree(retired) }
    }

    fun close() { for (reader in readers.values) reader.stream.close(); readers.clear() }

    fun waterPalettes(session: String): ByteArray? {
        val root = sessionRoot(session)
        val (manifest, raw) = readManifest(root)
        check(File(root, "ready").readText() == sha(raw)) { "The Android restore manifest changed" }
        return readWaterPalettes(root, manifest)
    }

    private fun readWaterPalettes(root: File, manifest: JSONObject): ByteArray? {
        val size = exact(manifest, "waterPalettesSize")
        if (size == 0L) return null
        val bytes = WaterPalettes(safeFile(root, PALETTES_PATH)).snapshot() ?: error("The Android restore palettes are missing")
        check(bytes.size.toLong() == size && sha(bytes) == manifest.getString("waterPalettesDigest")) { "Android palettes failed verification" }
        return bytes
    }

    private fun removeTree(root: File) {
        Files.walk(root.toPath()).use { paths -> paths.sorted(Comparator.reverseOrder()).forEach { Files.delete(it) } }
    }

    private fun sessionRoot(session: String): File {
        require(sessionPattern.matches(session)) { "Invalid Android restore session" }
        return safeFile(inbox, session, directory = true).also { require(it.isDirectory) { "The Android restore session is missing" } }
    }

    private fun readManifest(root: File): Pair<JSONObject, ByteArray> {
        val file = safeFile(root, "android-backup/manifest.json")
        require(file.length() in 1..Int.MAX_VALUE.toLong()) { "The Android restore manifest is unreadable" }
        val raw = file.readBytes()
        val value = JSONObject(String(raw, Charsets.UTF_8))
        require(value.getInt("version") == 1 && exact(value, "createdAt") > 0 && hashPattern.matches(value.getString("settingsDigest")) && exact(value, "settingsSize") in 2..SETTINGS_LIMIT) { "Unsupported Android restore manifest" }
        val paletteSize = exact(value, "waterPalettesSize")
        val paletteDigest = value.getString("waterPalettesDigest")
        require(paletteSize in 0..WaterPalettes.MAX_BYTES.toLong() && hashPattern.matches(paletteDigest) &&
            (paletteSize != 0L || paletteDigest == ZERO_DIGEST)) { "Invalid Android palette manifest" }
        val names = mutableSetOf<String>()
        val files = value.getJSONArray("files")
        for (i in 0 until files.length()) require(names.add(entry(files.getJSONObject(i)).name)) { "Duplicate Android backup member" }
        val omitted = value.getJSONArray("omitted")
        for (i in 0 until omitted.length()) {
            val row = omitted.getJSONObject(i)
            require(media(row.getString("name")) && exact(row, "size") >= 0 && names.add(row.getString("name"))) { "Invalid omitted backup member" }
        }
        return value to raw
    }

    private fun markFailed(root: File, reason: String) { writeAtomic(File(root, "failed"), reason.take(240).toByteArray(Charsets.UTF_8)) }

    companion object {
        const val CLOUD_QUOTA = 25L * 1024 * 1024
        const val SETTINGS_LIMIT = 16L * 1024
        const val PALETTES_PATH = "android-backup/water-palettes.json"
        const val ZERO_DIGEST = "0000000000000000000000000000000000000000000000000000000000000000"
        private val prefixes = listOf("", "audio", "attachments", "history/manifests", "history/texts", "history/blobs", "imports")
        private val sessionPattern = Regex("[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}")
        private val hashPattern = Regex("[a-f0-9]{64}")
        private val historyManifest = Regex("[A-Za-z0-9][A-Za-z0-9._-]{0,63}![1-9][0-9]*\\.json")
        private val extensions = ("md txt js mjs cjs ts tsx jsx json jsonc html htm xml xhtml vue svelte css scss sass less styl " +
            "py rb go rs php cs fs fsx java kt swift m mm c h cpp cc cxx hpp hh zig sh bash zsh fish ps1 psm1 psd1 yml yaml toml ini " +
            "cfg conf env properties sql lua r dart vb pl pm ex exs erl hrl clj cljs scala groovy nim graphql gql proto diff patch " +
            "tex rst adoc asciidoc tf tfvars hcl sol gradle log csv tsv").split(' ').toSet()
        private val booleanPreferences = setOf("checker", "assets", "wrap", "read-only", "show-play-button", "focus", "typewriter", "invert-image-alpha", "notes-skills", "markdown-shortcuts", "arian-mode")
        private val preferenceValues = mapOf(
            "accent" to setOf("#12A594", "#3291ff", "#F38020", "#45D483", "#E5484D", "#8E4EC6", "#E93D82", "#8F8F8F"),
            "theme" to setOf("dark", "light", "system"), "font-size" to setOf("sm", "md", "lg", "xl"),
            "line-numbers" to setOf("auto", "off", "selected", "all"), "image-storage" to setOf("jxl", "original"),
            "ink-width" to (2..24).map { it.toString() }.toSet(), "ink-stylus" to setOf("on", "off"),
            "dim" to setOf("dim", "full"), "line-fit" to setOf("truncate", "resize"), "highlights" to setOf("standard", "accent"),
            "highlight-color" to setOf("default", "green", "red", "blue", "yellow", "purple"),
            "headings" to setOf("off", "collapsed", "expanded"), "layout" to setOf("rapier", "plain", "docx"),
            "notes-start" to setOf("editor", "notes", "paint", "jxl", "signature"), "notes-sort" to setOf("custom", "created", "modified"),
            "notes-layout" to setOf("half", "full"), "notes-colour" to setOf("bar", "page"),
            "audio-speed" to setOf("0.75", "1", "1.25", "1.5", "2"),
        )

        fun allowed(name: String): Boolean {
            if (name.isEmpty() || '\\' in name || '\u0000' in name) return false
            val path = name.split('/')
            if (path.any { it.isEmpty() || it == "." || it == ".." }) return false
            if (path.size == 1) {
                if (name == "notes.json") return true
                if (name == "rapier-backup.json") return false
                val extension = name.substringAfterLast('.', "").lowercase(java.util.Locale.ROOT)
                return extension in extensions && name.length > extension.length + 1 && (extension == "md" || !name.startsWith('.'))
            }
            if (path.size == 2) return when (path[0]) {
                "audio", "attachments" -> !(path[1].endsWith(".tmp") && (path[1].startsWith(".rapier-stage-") || path[1].startsWith(".rapier-probe-")))
                "imports" -> path[1].endsWith(".json")
                else -> false
            }
            return path.size == 3 && path[0] == "history" && when (path[1]) {
                "manifests" -> historyManifest.matches(path[2])
                "texts", "blobs" -> hashPattern.matches(path[2])
                else -> false
            }
        }

        fun media(name: String) = allowed(name) && (name.startsWith("audio/") || name.startsWith("attachments/"))
        fun immutable(name: String) = media(name) || allowed(name) && (name.startsWith("history/texts/") || name.startsWith("history/blobs/") || name.startsWith("imports/"))
        fun payloadPath(path: String) = path in setOf("android-backup/manifest.json", "android-backup/settings.json", PALETTES_PATH) || path.startsWith("notes/") && allowed(path.removePrefix("notes/"))
        fun encryptedOrTransfer(api: Int, flags: Int) = api >= 28 && flags and 3 != 0
        fun transfer(api: Int, flags: Int) = api >= 28 && flags and 2 != 0

        fun select(entries: List<AndroidBackupEntry>, quota: Long, transfer: Boolean, settingsSize: Long, waterPalettesSize: Long = 0): AndroidBackupPlan {
            require(entries.all { allowed(it.name) && it.size >= 0 } && entries.map { it.name }.distinct().size == entries.size) { "Invalid backup inventory" }
            require(settingsSize in 2..SETTINGS_LIMIT) { "Invalid backup settings size" }
            require(waterPalettesSize in 0..WaterPalettes.MAX_BYTES.toLong()) { "Invalid backup palette size" }
            val limit = if (transfer) Long.MAX_VALUE else minOf(CLOUD_QUOTA, quota.coerceAtLeast(0))
            val selected = entries.filterNot { media(it.name) }.toMutableList()
            val omitted = entries.filter { media(it.name) }.sortedWith(compareBy<AndroidBackupEntry>({ it.size }, { it.name })).toMutableList()
            val total = entries.fold(waterPalettesSize) { n, row -> Math.addExact(n, row.size) }
            var fileBytes = selected.sumOf { tarBytes("notes/" + it.name, it.size) } +
                if (waterPalettesSize > 0) tarBytes(PALETTES_PATH, waterPalettesSize) else 0
            var selectedRows = selected.sumOf { it.json().toString().toByteArray(Charsets.UTF_8).size.toLong() }
            var omittedRows = omitted.sumOf { it.json(false).toString().toByteArray(Charsets.UTF_8).size.toLong() }
            val fixed = manifest(emptyList(), emptyList(), settingsSize, ZERO_DIGEST, Long.MAX_VALUE, waterPalettesSize).size.toLong()
            fun cost(chosen: Int = selected.size, left: Int = omitted.size, members: Long = fileBytes, inRows: Long = selectedRows, outRows: Long = omittedRows): Long {
                val manifestSize = fixed + inRows + outRows + (chosen - 1).coerceAtLeast(0) + (left - 1).coerceAtLeast(0)
                return Math.addExact(members, tarBytes("android-backup/manifest.json", manifestSize) + tarBytes("android-backup/settings.json", settingsSize) + 4096)
            }
            if (cost() > limit) return AndroidBackupPlan(selected, omitted, total, cost(), limit, true, waterPalettesSize)
            val remaining = mutableListOf<AndroidBackupEntry>()
            var left = omitted.size
            for (row in omitted) {
                val withDigest = row.json().toString().toByteArray(Charsets.UTF_8).size.toLong()
                val withoutDigest = row.json(false).toString().toByteArray(Charsets.UTF_8).size.toLong()
                val added = tarBytes("notes/" + row.name, row.size)
                if (transfer || cost(selected.size + 1, left - 1, fileBytes + added, selectedRows + withDigest, omittedRows - withoutDigest) <= limit) {
                    selected.add(row); fileBytes += added; selectedRows += withDigest; omittedRows -= withoutDigest; left--
                } else remaining.add(row)
            }
            return AndroidBackupPlan(selected.sortedBy { it.name }, remaining.sortedBy { it.name }, total,
                cost(selected.size, remaining.size), limit, false, waterPalettesSize)
        }

        fun manifest(files: List<AndroidBackupEntry>, omitted: List<AndroidBackupEntry>, settingsSize: Long, settingsDigest: String,
            createdAt: Long = System.currentTimeMillis(), waterPalettesSize: Long = 0, waterPalettesDigest: String = ZERO_DIGEST): ByteArray =
            JSONObject().put("version", 1).put("createdAt", createdAt).put("files", JSONArray(files.map { it.json() })).put("omitted", JSONArray(omitted.map { it.json(false) }))
                .put("settingsSize", settingsSize).put("settingsDigest", settingsDigest)
                .put("waterPalettesSize", waterPalettesSize).put("waterPalettesDigest", waterPalettesDigest).toString().toByteArray(Charsets.UTF_8)

        private fun tarBytes(path: String, bytes: Long): Long {
            fun padded(n: Long) = Math.multiplyExact(Math.floorDiv(Math.addExact(n, 511), 512), 512)
            return Math.addExact(padded(bytes), 1536 + padded(path.toByteArray(Charsets.UTF_8).size + 256L))
        }

        fun exact(value: JSONObject, key: String): Long {
            val n = value.get(key)
            require(n is Number && n.toDouble().isFinite() && n.toDouble() == n.toLong().toDouble()) { "Invalid $key" }
            return n.toLong()
        }

        private fun entry(row: JSONObject): AndroidBackupEntry {
            val value = AndroidBackupEntry(row.getString("name"), exact(row, "size"), row.getString("digest"))
            require(allowed(value.name) && value.size >= 0 && hashPattern.matches(value.digest)) { "Invalid Android backup member" }
            return value
        }

        fun checkedValues(values: JSONObject): JSONObject {
            val keys = values.keys().asSequence().toList()
            for (key in keys) {
                require(key.startsWith("rapier:preference:")) { "Unapproved backup preference" }
                val name = key.removePrefix("rapier:preference:")
                val value = values.get(key)
                require(when {
                    name in booleanPreferences -> value is Boolean
                    name == "ink-colour" -> value is String && value.matches(Regex("^#[0-9a-fA-F]{6}$"))
                    name == "default-document-font" -> value is String && value.matches(Regex("^(?:|serif|mono|hand|f[a-f0-9]{24})$"))
                    name in preferenceValues -> value is String && value in preferenceValues.getValue(name)
                    else -> false
                }) { "Unapproved backup preference" }
            }
            return values
        }

        fun checkedSettings(settings: JSONObject): JSONObject {
            require(settings.keys().asSequence().all { it in setOf("values", "reviewAccess", "windowTheme", "launcherIcon") }) { "Unapproved Android backup setting" }
            checkedValues(settings.getJSONObject("values"))
            require(settings.get("reviewAccess") is Boolean) { "Invalid restored Pro state" }
            if (settings.has("windowTheme")) require(settings.getString("windowTheme") in setOf("light", "dark", "system")) { "Invalid restored theme" }
            if (settings.has("launcherIcon")) require(settings.getString("launcherIcon") in LauncherIconColours.ALL) { "Invalid restored icon" }
            require(settings.toString().toByteArray(Charsets.UTF_8).size <= SETTINGS_LIMIT) { "Android settings are too large" }
            return settings
        }

        fun sha(bytes: ByteArray): String = java.security.MessageDigest.getInstance("SHA-256").digest(bytes).toHex()

        fun writeAtomic(file: File, bytes: ByteArray) {
            file.parentFile!!.mkdirs()
            val temp = File.createTempFile(".rapier-stage-", ".tmp", file.parentFile)
            try {
                FileOutputStream(temp).use { it.write(bytes); it.fd.sync() }
                check(temp.readBytes().contentEquals(bytes)) { "Backup metadata failed readback" }
                NoteFiles.replace(temp, file)
            } finally { Files.deleteIfExists(temp.toPath()) }
        }

        private fun safeFile(root: File, name: String, directory: Boolean = false, createParent: Boolean = false): File {
            require(!name.startsWith('/') && '\\' !in name && '\u0000' !in name && name.split('/').all { it != "." && it != ".." }) { "Invalid backup path" }
            if (createParent) Files.createDirectories(root.toPath())
            require(!Files.isSymbolicLink(root.toPath())) { "A backup directory cannot be a symbolic link" }
            var file = root
            val parts = name.split('/').filter { it.isNotEmpty() }
            for ((i, part) in parts.withIndex()) {
                file = File(file, part)
                require(!Files.isSymbolicLink(file.toPath())) { "A backup member cannot be a symbolic link" }
                if (createParent && i < parts.lastIndex) Files.createDirectories(file.toPath())
                if (i < parts.lastIndex && file.exists()) require(Files.isDirectory(file.toPath(), NOFOLLOW_LINKS)) { "A backup parent is not a directory" }
            }
            if (!directory && file.exists()) require(Files.isRegularFile(file.toPath(), NOFOLLOW_LINKS)) { "A backup member is not a regular file" }
            return file
        }
    }
}
