package app.rapier.sync

import java.io.File
import java.io.FileOutputStream
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.security.SecureRandom

class FileDurability(private val directorySync: (File) -> Unit) {
    fun syncDirectory(dir: File) = directorySync(dir)
    fun write(target: File, bytes: ByteArray) {
        val dir = target.parentFile ?: throw Refusal("STORAGE", "Private destination storage is unavailable.")
        val temp = File(dir, ".${target.name}.${Durable.random()}.tmp")
        try {
            FileOutputStream(temp).use { it.write(bytes); it.fd.sync() }
            Files.move(temp.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE)
        } finally { if (temp.exists()) temp.delete() }
        syncDirectory(dir)
    }
}

object Durable {
    val JVM = FileDurability { dir -> FileChannel.open(dir.toPath(), StandardOpenOption.READ).use { it.force(true) } }
    fun random(): String = SyncPolicy.hex(ByteArray(16).also { SecureRandom().nextBytes(it) })
}

class DestinationStore(private val root: File, private val durability: FileDurability = Durable.JVM) {
    init { if (!root.isDirectory && !root.mkdirs()) throw Refusal("STORAGE", "Private destination storage is unavailable.") }

    @Synchronized fun approve(place: (String) -> Destination): String {
        val probe = place("0".repeat(32))
        val same = bindings().firstOrNull { shape(it) == shape(probe) }
        val destination = same ?: place(Durable.random()).also { durability.write(File(root, it.id), seal(encode(it))) }
        durability.write(File(root, "custody-${destination.custody}"), seal(destination.id + "\n"))
        return destination.id
    }

    @Synchronized fun resolve(id: String): Destination {
        if (!SyncPolicy.opaqueId.matches(id)) throw Refusal("AUTHORITY", "Choose a destination approved in Rapier Sync.")
        val file = File(root, id)
        if (!file.isFile) throw Refusal("NOT_CONFIGURED", "Open Rapier Sync to approve a destination. No network request was made.")
        val found = decode(open(file.readBytes()))
        if (found.id != id) throw Refusal("STORAGE", "An approved destination record is damaged; it was kept for review.")
        return found
    }

    @Synchronized fun current(): List<Destination> = root.listFiles().orEmpty().filter { it.name.startsWith("custody-") }.sortedBy { it.name }.mapNotNull { pointer ->
        val custody = pointer.name.removePrefix("custody-")
        val id = open(pointer.readBytes()).trimEnd('\n')
        if (!SyncPolicy.opaqueId.matches(custody) || !SyncPolicy.opaqueId.matches(id)) throw Refusal("STORAGE", "An approved destination record is damaged; it was kept for review.")
        if (!File(root, id).isFile) null else resolve(id).also { if (it.custody != custody) throw Refusal("STORAGE", "An approved destination record is damaged; it was kept for review.") }
    }

    @Synchronized fun forget(id: String) {
        val found = resolve(id)
        val pointer = File(root, "custody-${found.custody}")
        if (pointer.isFile && open(pointer.readBytes()).trimEnd('\n') == id) pointer.delete()
        File(root, id).delete()
        durability.syncDirectory(root)
    }

    private fun bindings(): List<Destination> = root.listFiles().orEmpty().filter { SyncPolicy.opaqueId.matches(it.name) }.map { resolve(it.name) }
    private fun shape(d: Destination): String = encode(d).replaceFirst("\nid ${d.id}\n", "\n")

    private fun seal(text: String): ByteArray = (text + "sha256 " + SyncPolicy.digest(text.toByteArray(Charsets.UTF_8)) + "\n").toByteArray(Charsets.UTF_8)
    private fun open(bytes: ByteArray): String {
        val text = String(bytes, Charsets.UTF_8); val at = text.lastIndexOf("sha256 ")
        if (at < 0 || !text.endsWith("\n") || text.substring(at + 7, text.length - 1) != SyncPolicy.digest(text.substring(0, at).toByteArray(Charsets.UTF_8))) {
            throw Refusal("STORAGE", "An approved destination record is damaged; it was kept for review.")
        }
        return text.substring(0, at)
    }
    private fun encode(d: Destination): String = when (d) {
        is DropboxDestination -> "rapier-destination 1\nid ${d.id}\nprovider dropbox\ncustody ${d.custody}\naccount ${d.account}\nfolder ${d.folderId}\n"
        is R2Destination -> "rapier-destination 1\nid ${d.id}\nprovider r2\ncustody ${d.custody}\naccount ${d.account}\nbucket ${d.bucket}\njurisdiction ${d.jurisdiction}\n"
        is DriveDestination -> "rapier-destination 1\nid ${d.id}\nprovider drive\ncustody ${d.custody}\naccount ${d.account}\nfolder ${d.folderId}\n"
        is OneDriveDestination -> "rapier-destination 1\nid ${d.id}\nprovider onedrive\ncustody ${d.custody}\naccount ${d.account}\nfolder ${d.folderId}\n"
    }
    private fun decode(text: String): Destination {
        val lines = text.removeSuffix("\n").split('\n')
        val fields = lines.drop(1).associate { line -> line.substringBefore(' ') to line.substringAfter(' ', "") }
        val damaged = Refusal("STORAGE", "An approved destination record is damaged; it was kept for review.")
        if (lines.first() != "rapier-destination 1" || fields.size != lines.size - 1) throw damaged
        fun field(name: String) = fields[name] ?: throw damaged
        val found = try {
            when (field("provider")) {
                "dropbox" -> DropboxDestination(field("id"), field("account"), field("folder"), field("custody"))
                "r2" -> R2Destination(field("id"), field("account"), field("bucket"), field("custody"), field("jurisdiction"))
                "drive" -> DriveDestination(field("id"), field("account"), field("folder"), field("custody"))
                "onedrive" -> OneDriveDestination(field("id"), field("account"), field("folder"), field("custody"))
                else -> throw damaged
            }
        } catch (_: Refusal) { throw damaged }
        if (encode(found) != text) throw damaged
        return found
    }
}
