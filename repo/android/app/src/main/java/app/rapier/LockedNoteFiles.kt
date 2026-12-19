package app.rapier

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

internal class WipingBytes : ByteArrayOutputStream() {
    fun wipe() { buf.fill(0); reset() }
    override fun close() { wipe() }
}

internal class LockedNoteFiles(private val target: File, key: ByteArray) : NativeNotesBytes {
    private val ownerPath = target.canonicalPath
    private var key: ByteArray? = key.copyOf()
    private val files = linkedMapOf<String, ByteArray>()
    private val pendingDrafts = linkedMapOf<String, ByteArray>()
    private val draftFile get() = File(target.parentFile, target.name + ".drafts")
    private val readers = mutableMapOf<String, Pair<ByteArray, Int>>()
    private data class Write(val name: String, val size: Int, val digest: String, val bytes: WipingBytes)
    private val writers = mutableMapOf<String, Write>()
    private var readable = true
    private var loaded = false
    private var modified = 0L
    val identity: String = target.name.removeSuffix(".locked")
    private fun live(read: Boolean = true) { check(key != null && (!read || readable)) { "Unlock this note with your phone" } }
    private fun name(value: String): String {
        val parts = value.split('/')
        require(value.isNotEmpty() && '\\' !in value && '\u0000' !in value && parts.none { it.isEmpty() || it == "." || it == ".." })
        require(parts.size == 1 || parts.size == 2 && parts[0] in setOf("audio", "attachments", "thumbs", "imports") ||
            parts.size == 3 && parts[0] == "history" && parts[1] in setOf("manifests", "texts", "blobs"))
        return value
    }
    private fun cipher(mode: Int, iv: ByteArray? = null, kind: String = "files"): Cipher {
        val secret = key ?: error("Unlock this note with your phone")
        return Cipher.getInstance("AES/GCM/NoPadding").apply {
            if (iv == null) init(mode, SecretKeySpec(secret, "AES")) else init(mode, SecretKeySpec(secret, "AES"), GCMParameterSpec(128, iv))
            updateAAD(("rapier-locked-notes:1:" + identity + ":" + kind).toByteArray(Charsets.UTF_8))
        }
    }
    private fun open(bytes: ByteArray, kind: String = "files"): ByteArray {
        require(bytes.size >= 29 && bytes[0] == 1.toByte()) { "The locked note is unreadable" }
        return cipher(Cipher.DECRYPT_MODE, bytes.copyOfRange(1, 13), kind).doFinal(bytes, 13, bytes.size - 13)
    }
    private fun encode(values: Map<String, ByteArray>): ByteArray = WipingBytes().use { out ->
        DataOutputStream(out).let { data ->
            data.writeInt(values.size)
            for ((name, bytes) in values) {
                val path = name.toByteArray(Charsets.UTF_8)
                data.writeInt(path.size); data.write(path); data.writeInt(bytes.size); data.write(bytes)
            }
        }; out.toByteArray()
    }
    private fun decode(bytes: ByteArray): LinkedHashMap<String, ByteArray> = DataInputStream(ByteArrayInputStream(bytes)).use { input ->
        val count = input.readInt(); require(count >= 0 && count <= bytes.size / 8)
        val result = linkedMapOf<String, ByteArray>()
        repeat(count) {
            val length = input.readInt(); require(length > 0 && length <= input.available())
            val path = name(String(ByteArray(length).also(input::readFully), Charsets.UTF_8))
            require(!result.containsKey(path))
            val size = input.readInt(); require(size >= 0 && size <= input.available())
            result[path] = ByteArray(size).also(input::readFully)
        }
        require(input.available() == 0); result
    }
    @Synchronized override fun prepare(): Boolean {
        live()
        synchronized(owners) {
        check(owners[ownerPath] == null || owners[ownerPath] === this) { "This locked note is already open. Close it before opening it again." }
        if (!loaded) {
            if (target.exists()) {
                val plain = open(target.readBytes())
                try { files.putAll(decode(plain)) } finally { plain.fill(0) }
                modified = target.lastModified()
            }
            if (draftFile.exists()) {
                val plain = open(draftFile.readBytes(), "drafts")
                try { pendingDrafts.putAll(decode(plain)) } finally { plain.fill(0) }
            }
            loaded = true
        }
        owners[ownerPath] = this
        }
        return true
    }
    private fun persist(destination: File, next: LinkedHashMap<String, ByteArray>, kind: String, landed: () -> Unit) {
        live(false); check(loaded)
        val plain = encode(next)
        try {
            val cipher = cipher(Cipher.ENCRYPT_MODE, kind = kind)
            val sealed = byteArrayOf(1) + cipher.iv + cipher.doFinal(plain)
            val stage = File(destination.parentFile, destination.name + ".new")
            destination.parentFile!!.mkdirs()
            FileOutputStream(stage).use { it.write(sealed); it.fd.sync() }
            val check = open(stage.readBytes(), kind)
            try { require(check.contentEquals(plain)) { "The locked note was not saved completely" } } finally { check.fill(0) }
            Files.move(stage.toPath(), destination.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
            landed()
            NoteFiles.syncDirectory(destination.parentFile!!)
        } finally { plain.fill(0) }
    }
    private fun publish(next: LinkedHashMap<String, ByteArray>) {
        persist(target, next, "files") { replace(files, next); modified = maxOf(System.currentTimeMillis(), modified + 1) }
    }
    private fun publishDrafts(next: LinkedHashMap<String, ByteArray>) {
        persist(draftFile, next, "drafts") { replace(pendingDrafts, next) }
    }
    private fun replace(held: LinkedHashMap<String, ByteArray>, next: LinkedHashMap<String, ByteArray>) {
        val retained = java.util.Collections.newSetFromMap(java.util.IdentityHashMap<ByteArray, Boolean>()).apply { addAll(next.values) }
        held.values.filter { it !in retained }.forEach { it.fill(0) }
        held.clear(); held.putAll(next)
    }
    @Synchronized fun install(entries: Map<String, ByteArray>) {
        prepare(); check(files.isEmpty()) { "A locked note already exists here" }
        publish(LinkedHashMap(entries.map { name(it.key) to it.value.copyOf() }.toMap()))
    }
    @Synchronized fun suspendReads() { readable = false; readers.values.forEach { it.first.fill(0) }; readers.clear() }
    @Synchronized fun pageDraft(name: String, bytes: ByteArray?) { live(false); draft(name, bytes) }
    @Synchronized fun draft(name: String, bytes: ByteArray?) {
        live(false); require(name.startsWith(".rapier-private-draft-")); name(name)
        val next = LinkedHashMap(pendingDrafts)
        if (bytes == null) next.remove(name) else next[name] = bytes.copyOf()
        publishDrafts(next)
    }
    @Synchronized fun drafts(): Map<String, String> { prepare(); return pendingDrafts.filterKeys { it.startsWith(".rapier-private-draft-") }.mapValues { String(it.value, Charsets.UTF_8) } }
    @Synchronized fun origin(): org.json.JSONObject { prepare(); return org.json.JSONObject(String(files[".rapier-lock-origin"] ?: error("The locked note has no transfer record"), Charsets.UTF_8)) }
    @Synchronized fun checkpoint(rows: Map<String, String>) {
        live(false)
        val next = LinkedHashMap(pendingDrafts)
        next.keys.removeAll { it.startsWith(".rapier-private-draft-") }
        for ((path, serial) in rows) {
            require(path.startsWith(".rapier-private-draft-")); name(path)
            next[path] = serial.toByteArray(Charsets.UTF_8)
        }
        publishDrafts(next)
    }
    @Synchronized override fun stat(name: String): NativeNotesStore.Stat? { prepare(); return files[name(name)]?.let { NativeNotesStore.Stat(it.size.toLong(), modified) } }
    @Synchronized override fun list(prefix: String): List<String> {
        prepare(); if (prefix.isNotEmpty()) name(prefix + "/entry")
        val start = if (prefix.isEmpty()) "" else "$prefix/"
        return files.keys.filter { it.startsWith(start) && '/' !in it.removePrefix(start) && !it.startsWith(".rapier-private-draft-") }.map { it.removePrefix(start) }.sorted()
    }
    @Synchronized override fun statAll(prefix: String) = list(prefix).map { it to stat(if (prefix.isEmpty()) it else "$prefix/$it")!! }
    @Synchronized override fun beginRead(id: String, name: String): NativeNotesStore.Stat? {
        prepare(); require(id.isNotBlank() && id.length <= 160 && id !in readers)
        val bytes = files[name(name)] ?: return null
        if (bytes.isNotEmpty()) readers[id] = bytes.copyOf() to 0
        return NativeNotesStore.Stat(bytes.size.toLong(), modified)
    }
    @Synchronized override fun readChunk(id: String, offset: Long, size: Int): ByteArray = ByteArray(size).also { readChunkInto(id, offset, size, it, 0) }
    @Synchronized override fun readChunkInto(id: String, offset: Long, size: Int, out: ByteArray, start: Int) {
        live(); val (bytes, at) = readers[id] ?: error("Unknown private read")
        require(size in 1..NativeNotesStore.CHUNK && offset == at.toLong() && size <= bytes.size - at && start >= 0 && start <= out.size - size)
        bytes.copyInto(out, start, at, at + size)
        if (at + size == bytes.size) closeRead(id) else readers[id] = bytes to (at + size)
    }
    @Synchronized override fun closeRead(id: String) { readers.remove(id)?.first?.fill(0) }
    @Synchronized override fun beginWrite(id: String, name: String, size: Long, digest: String) {
        prepare(); require(id.isNotBlank() && id.length <= 160 && id !in writers && size in 0..Int.MAX_VALUE.toLong() && digest.matches(Regex("[0-9a-f]{64}")))
        writers[id] = Write(name(name), size.toInt(), digest, WipingBytes())
    }
    @Synchronized override fun writeChunk(id: String, offset: Long, bytes: ByteArray, from: Int, to: Int): Long {
        live(false); val write = writers[id] ?: error("Unknown private write")
        require(from in 0..to && to <= bytes.size && to - from in 1..NativeNotesStore.CHUNK && offset == write.bytes.size().toLong() && to - from <= write.size - write.bytes.size())
        write.bytes.write(bytes, from, to - from); return write.bytes.size().toLong()
    }
    @Synchronized override fun commitWrite(id: String): NativeNotesStore.Commit {
        live(false); val write = writers[id] ?: error("Unknown private write")
        val bytes = write.bytes.toByteArray()
        if (bytes.size != write.size || hash(bytes) != write.digest) { bytes.fill(0); error("The private write is incomplete") }
        publish(LinkedHashMap(files).apply { put(write.name, bytes) }); writers.remove(id)
        write.bytes.wipe()
        return NativeNotesStore.Commit(emptyList(), false)
    }
    @Synchronized override fun abortWrite(id: String) { writers.remove(id)?.bytes?.wipe() }
    @Synchronized override fun remove(name: String) { prepare(); publish(LinkedHashMap(files).apply { remove(name(name)) }) }
    @Synchronized override fun beginRecording(name: String): Long {
        prepare(); require(name.matches(Regex("\\.rapier-recording-[a-f0-9]{32}-[A-Za-z0-9_.%~-]{1,144}\\.partial")) && name !in files)
        publish(LinkedHashMap(files).apply { put(name, byteArrayOf()) }); return 0
    }
    @Synchronized override fun appendRecording(name: String, offset: Long, bytes: ByteArray, from: Int, to: Int): Long {
        prepare(); require(name.startsWith(".rapier-recording-") && name.endsWith(".partial"))
        val prior = files[name] ?: error("Recording missing")
        require(offset == prior.size.toLong() && from in 0..to && to <= bytes.size && to - from <= NativeNotesStore.CHUNK)
        val next = prior + bytes.copyOfRange(from, to); publish(LinkedHashMap(files).apply { put(name, next) }); return next.size.toLong()
    }
    override fun attachmentFile(name: String): File = error("Locked files stay inside this note")
    @Synchronized override fun close() {
        key?.fill(0); key = null; readable = false
        files.values.forEach { it.fill(0) }; files.clear()
        pendingDrafts.values.forEach { it.fill(0) }; pendingDrafts.clear()
        readers.values.forEach { it.first.fill(0) }; readers.clear()
        writers.values.forEach { it.bytes.wipe() }; writers.clear()
        synchronized(owners) { if (owners[ownerPath] === this) owners.remove(ownerPath) }
    }
    companion object {
        private val owners = mutableMapOf<String, LockedNoteFiles>()
        fun hash(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).toHex()
    }
}
