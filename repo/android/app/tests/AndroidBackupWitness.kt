package app.rapier

import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.file.Files

fun main(args: Array<String>) {
    val work = Files.createTempDirectory("rapier-android-backup-").toFile()
    var checks = 0
    fun yes(label: String, body: () -> Unit) { body(); checks++; println("PASS $label") }
    fun no(label: String, body: () -> Unit) {
        val refused = runCatching(body).exceptionOrNull()
        check(refused != null) { "FAIL accepted $label" }; checks++; println("PASS refused $label")
    }
    val notes = File(work, "source/notes").apply { mkdirs() }
    val subject = AndroidBackupFiles(notes, File(work, "source/no-backup/restore"))
    fun put(name: String, bytes: ByteArray): File = File(notes, name).apply { parentFile.mkdirs(); writeBytes(bytes) }
    val text = byteArrayOf(0xef.toByte(), 0xbb.toByte(), 0xbf.toByte()) + "# Words\r\n雪 📝\r\n".toByteArray()
    val ledger = "{\"events\":[\"complete history\"]}".toByteArray()
    val bodyHash = AndroidBackupFiles.sha(text)
    val blob = ByteArray(130_001) { ((it * 31) and 255).toByte() }
    val authored = linkedMapOf(
        "Words.md" to text, ".memo.md" to "hidden authored note\n".toByteArray(), "Empty.txt" to byteArrayOf(),
        "notes.json" to "{\"version\":1,\"notes\":{}}".toByteArray(), "history/manifests/root!1.json" to ledger,
        "history/texts/$bodyHash" to text, "history/blobs/${AndroidBackupFiles.sha(blob)}" to blob,
        "attachments/user.tmp" to blob, "audio/Voice.webm" to ByteArray(30 * 1024 * 1024) { (it % 251).toByte() },
        "imports/.rapier-import-receipt.json" to "{\"source\":\"authored import\"}".toByteArray(),
    )
    val settings = "{\"values\":{\"rapier:preference:theme\":\"dark\",\"rapier:preference:wrap\":false},\"reviewAccess\":true,\"launcherIcon\":\"blue\"}".toByteArray()
    try {
        for (start in listOf("editor", "notes")) yes("notes-start $start is an authored preference value") {
            val admitted = runCatching { AndroidBackupFiles.checkedValues(JSONObject().put("rapier:preference:notes-start", start)) }
            check(admitted.isSuccess && admitted.getOrNull()?.getString("rapier:preference:notes-start") == start) { "notes-start $start was rejected" }
        }
        no("notes-start rejects an unapproved value") {
            AndroidBackupFiles.checkedValues(JSONObject().put("rapier:preference:notes-start", "draw"))
        }
        no("an unapproved notes-start value rejects the whole preference snapshot") {
            AndroidBackupFiles.checkedValues(JSONObject().put("rapier:preference:theme", "dark").put("rapier:preference:notes-start", "draw"))
        }
        yes("paint survives a preference snapshot roundtrip") {
            val snapshot = JSONObject()
                .put("values", JSONObject().put("rapier:preference:notes-start", "paint").put("rapier:preference:theme", "dark").put("rapier:preference:wrap", false))
                .put("reviewAccess", false)
            val checked = runCatching { AndroidBackupFiles.checkedSettings(snapshot) }
            check(checked.isSuccess && checked.getOrNull()?.getJSONObject("values")?.getString("rapier:preference:notes-start") == "paint") {
                "notes-start paint was rejected before the preference snapshot could be saved"
            }
            val bytes = snapshot.toString().toByteArray(Charsets.UTF_8)
            val paintNotes = File(work, "paint-roundtrip/notes").apply { mkdirs() }
            val paintInbox = AndroidBackupFiles(paintNotes, File(work, "paint-roundtrip/restore"))
            val session = paintInbox.startRestore()
            val manifest = AndroidBackupFiles.manifest(emptyList(), emptyList(), bytes.size.toLong(), AndroidBackupFiles.sha(bytes), 1_791_648_000_000)
            paintInbox.receive(session, "android-backup/manifest.json", manifest.size.toLong(), ByteArrayInputStream(manifest))
            paintInbox.receive(session, "android-backup/settings.json", bytes.size.toLong(), ByteArrayInputStream(bytes))
            check(paintInbox.finishRestore(session)) { "the preference snapshot did not restore" }
            val pending = paintInbox.pending()
            check(pending.length() == 1 && pending.getJSONObject(0).getJSONObject("settings").getJSONObject("values").getString("rapier:preference:notes-start") == "paint") {
                "restored preferences dropped notes-start paint"
            }
            paintInbox.close()
        }
        if (args.isNotEmpty()) {
            val cases = org.json.JSONArray(File(args.single()).readText())
            for (i in 0 until cases.length()) {
                val row = cases.getJSONObject(i)
                yes("typed preference boundary $i") {
                    check(runCatching { AndroidBackupFiles.checkedValues(row.getJSONObject("values")) }.isSuccess == row.getBoolean("admit"))
                }
            }
        }
        for ((name, bytes) in authored) put(name, bytes)
        for (name in listOf(".rapier-sync.json", "thumbs/cache.webp", "attachments/.rapier-stage-open.tmp", "cache/session.json", "app_webview/tokens", "key", "tokens.json.secret")) put(name, "secret marker".toByteArray())
        val inventory = subject.inventory()
        yes("inventory keeps exact authored names and excludes all private fixture files") { check(inventory.map { it.name }.toSet() == authored.keys) }
        val authoredPrefix = put(".rapier-person.md", "person's note".toByteArray())
        yes("a person's Markdown prefix is not mistaken for runtime state") { check(subject.inventory().any { it.name == authoredPrefix.name }) }; authoredPrefix.delete()
        for (name in listOf("Words.MD", "Bad\nname.md")) {
            val refusedName = put(name, "kept locally".toByteArray())
            no("ambiguous or nonportable authored filename refuses a new snapshot") { subject.inventory() }; refusedName.delete()
        }
        for (api in listOf(26, 27, 28, 30, 31, 36)) for (flags in 0..3) yes("encryption/transfer admission API $api flags $flags") {
            check(AndroidBackupFiles.encryptedOrTransfer(api, flags) == (api >= 28 && flags != 0))
            check(AndroidBackupFiles.transfer(api, flags) == (api >= 28 && flags and 2 != 0))
        }
        val cloud = AndroidBackupFiles.select(inventory, AndroidBackupFiles.CLOUD_QUOTA, false, settings.size.toLong())
        yes("cloud keeps every complete text/history and smaller asset within archive quota") {
            check(!cloud.tooLarge && cloud.archiveBytes <= AndroidBackupFiles.CLOUD_QUOTA)
            check(cloud.files.filterNot { AndroidBackupFiles.media(it.name) }.map { it.name }.toSet() == inventory.filterNot { AndroidBackupFiles.media(it.name) }.map { it.name }.toSet())
            check(cloud.files.any { it.name == "attachments/user.tmp" })
            check(cloud.omitted.map { it.name } == listOf("audio/Voice.webm"))
        }
        val transfer = AndroidBackupFiles.select(inventory, 1, true, settings.size.toLong())
        yes("device transfer carries every byte above 25 MiB even when quota says one byte") {
            check(!transfer.tooLarge && transfer.omitted.isEmpty() && transfer.files == inventory)
            check(transfer.selectedBytes > AndroidBackupFiles.CLOUD_QUOTA)
        }
        val heavyCore = listOf(AndroidBackupEntry("Large.md", AndroidBackupFiles.CLOUD_QUOTA + 1))
        yes("oversized text and history refuse the whole cloud snapshot") { check(AndroidBackupFiles.select(heavyCore, AndroidBackupFiles.CLOUD_QUOTA, false, settings.size.toLong()).tooLarge) }
        yes("metadata alone respects a transport quota smaller than the standard") { check(AndroidBackupFiles.select(emptyList(), 10, false, settings.size.toLong()).tooLarge) }
        for (name in listOf("../Words.md", "/Words.md", "audio/../../secret", "history/texts/secret", "notes.json/child", "android-backup/key", "attachments/a/b", "Words.md\u0000")) yes("path excluded $name") { check(!AndroidBackupFiles.allowed(name)) }
        val journal = put(".rapier-owner.json", "unfinished".toByteArray())
        no("unfinished owner journal") { subject.inventory() }; journal.delete()
        val link = File(notes, "Link.md").toPath(); Files.createSymbolicLink(link, File(work, "outside").toPath())
        no("symbolic link member") { subject.inventory() }; Files.delete(link)
        val proof = transfer.files.map(subject::prove)
        val manifest = AndroidBackupFiles.manifest(proof, emptyList(), settings.size.toLong(), AndroidBackupFiles.sha(settings), 1_791_648_000_000)
        yes("manifest retains exact names, byte counts, content hashes and creation time") {
            val value = JSONObject(String(manifest)); check(value.getLong("createdAt") == 1_791_648_000_000)
            check(value.getJSONArray("files").length() == authored.size)
        }
        val targetNotes = File(work, "target/notes").apply { mkdirs() }
        File(targetNotes, "Words.md").writeText("local words must survive")
        val target = AndroidBackupFiles(targetNotes, File(work, "target/no-backup/restore"))
        fun deliver(change: (String, ByteArray) -> ByteArray = { _, bytes -> bytes }, omit: String? = null): String {
            val session = target.startRestore()
            val payload = linkedMapOf("android-backup/manifest.json" to manifest, "android-backup/settings.json" to settings)
            for ((name, bytes) in authored) payload["notes/$name"] = bytes
            for ((name, bytes) in payload.entries.reversed()) if (name != omit) {
                val incoming = change(name, bytes)
                target.receive(session, name, bytes.size.toLong(), ByteArrayInputStream(incoming))
            }
            return session
        }
        val session = deliver()
        yes("restore verifies complete bytes before publishing ready and never writes a live note") {
            check(target.finishRestore(session)); check(target.pending().length() == 1)
            check(File(targetNotes, "Words.md").readText() == "local words must survive")
        }
        for ((name, bytes) in authored + mapOf("android-backup/manifest.json" to manifest, "android-backup/settings.json" to settings)) yes("bounded restore read is exact: $name") {
            val id = "read-${checks}"; val info = target.beginRead(session, id, name); check(info.getLong("size") == bytes.size.toLong())
            val out = ByteArrayOutputStream(); var at = 0
            while (at < bytes.size) { val n = minOf(48 * 1024, bytes.size - at); out.write(target.readChunk(session, id, at.toLong(), n)); at += n }
            target.closeRead(session, id); check(out.toByteArray().contentEquals(bytes))
        }
        no("restore cannot directly overwrite current Notes or their index") { target.copy(session, "Words.md", "Words.md", bodyHash) }
        val assetName = "attachments/user.tmp"; val assetHash = AndroidBackupFiles.sha(blob)
        yes("immutable attachment copy is create-only and idempotent") {
            target.copy(session, assetName, assetName, assetHash); target.copy(session, assetName, assetName, assetHash)
            check(File(targetNotes, assetName).readBytes().contentEquals(blob))
        }
        File(targetNotes, assetName).writeText("different local attachment")
        no("a differing existing attachment is never overwritten") { target.copy(session, assetName, assetName, assetHash) }
        yes("a safely relocated immutable copy retains the original bytes") {
            target.copy(session, assetName, "attachments/Restored.tmp", assetHash)
            check(File(targetNotes, "attachments/Restored.tmp").readBytes().contentEquals(blob))
        }
        val row = target.pending().getJSONObject(0)
        no("wrong completion receipt cannot erase staging") { target.complete(session, AndroidBackupFiles.ZERO_DIGEST) }
        yes("verified completion retires only this immutable snapshot") {
            target.complete(session, row.getString("manifestDigest")); check(target.pending().length() == 0)
            check(File(targetNotes, "Words.md").readText() == "local words must survive")
        }
        val corrupted = deliver(); check(target.finishRestore(corrupted))
        val independent = deliver(); check(target.finishRestore(independent))
        File(work, "target/no-backup/restore/$corrupted/android-backup/settings.json").writeText("{}")
        yes("one corrupted ready snapshot cannot block another verified snapshot") {
            val ready = target.pending(); check(ready.length() == 1 && ready.getJSONObject(0).getString("id") == independent)
            check(target.unfinished() == 1)
            target.complete(independent, ready.getJSONObject(0).getString("manifestDigest"))
        }
        val retired = File(work, "target/no-backup/restore/completed-${java.util.UUID.randomUUID()}").apply { mkdirs() }
        File(retired, "tail").writeText("completed cleanup was interrupted")
        yes("interrupted cleanup never becomes another unfinished restore") {
            val before = target.unfinished(); target.pending(); check(target.unfinished() == before && !retired.exists())
        }
        for ((label, bad) in listOf(
            "corrupt body" to deliver({ name, bytes -> if (name == "notes/Words.md") bytes.copyOf().also { it[0] = 0 } else bytes }),
            "truncated audio" to deliver({ name, bytes -> if (name == "notes/audio/Voice.webm") bytes.copyOf(7) else bytes }),
            "missing history" to deliver(omit = "notes/history/manifests/root!1.json")
        )) yes("incomplete snapshot retained without publication: $label") { check(!target.finishRestore(bad)); check(target.pending().length() == 0) }
        val invalid = target.startRestore(); val invalidBytes = "must be drained".toByteArray(); val input = ByteArrayInputStream(invalidBytes)
        target.receive(invalid, "../secret", invalidBytes.size.toLong(), input)
        yes("unapproved restore path is fully drained and cannot publish") { check(input.available() == 0 && !target.finishRestore(invalid)); check(!File(work, "secret").exists()) }
        val duplicate = deliver(); target.receive(duplicate, "notes/Words.md", text.size.toLong(), ByteArrayInputStream(text))
        yes("duplicate payload cannot replace a previously verified member") { check(!target.finishRestore(duplicate)) }
        for (bad in listOf(
            "{\"rapier:sync:token\":\"secret\"}", "{\"rapier:preference:theme\":\"secret-token\"}",
            "{\"rapier:preference:wrap\":\"false\"}", "{\"rapier:preference:ink-colour\":\"key\"}"
        )) no("non-authored or invalid preference is excluded") { AndroidBackupFiles.checkedValues(JSONObject(bad)) }
        no("key added beside allowed settings") { AndroidBackupFiles.checkedSettings(JSONObject(String(settings)).put("key", "secret")) }
        yes("all staged failures leave existing note and attachment unchanged") {
            check(File(targetNotes, "Words.md").readText() == "local words must survive")
            check(File(targetNotes, assetName).readText() == "different local attachment")
        }
        target.close(); subject.close()
        println("{\"androidBackupChecks\":$checks,\"cloudSelectedBytes\":${cloud.selectedBytes},\"cloudArchiveUpperBytes\":${cloud.archiveBytes},\"cloudOmittedBytes\":${cloud.omitted.sumOf { it.size }},\"transferBytes\":${transfer.selectedBytes}}")
    } finally { work.deleteRecursively() }
}
