package app.rapier

import java.io.File
import java.io.FilterInputStream
import java.io.InputStream
import java.nio.channels.Channels
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.StandardOpenOption.READ

internal class NativeAudio(private val root: File) {
    data class Slice(val start: Long, val length: Long, val partial: Boolean)
    class Opened(val stream: InputStream, val size: Long, val slice: Slice, val mime: String)

    fun file(key: String): File {
        val parts = key.split('/')
        require(parts.size == 2 && parts[0] in setOf("audio", "attachments")) { "Unknown audio folder" }
        require(parts[1].isNotBlank() && !parts[1].startsWith('.') && parts[1].none { it == '\\' || it.code < 32 || it.code == 127 }) { "Invalid audio filename" }
        require(mime(parts[1]) != null) { "This file is not audio" }
        val folder = File(root, parts[0]); val file = File(folder, parts[1])
        require(!Files.isSymbolicLink(root.toPath()) && !Files.isSymbolicLink(folder.toPath()) && !Files.isSymbolicLink(file.toPath())) { "Audio cannot follow a symbolic link" }
        require(Files.isRegularFile(file.toPath(), NOFOLLOW_LINKS)) { "The audio file is missing. Its note link was kept." }
        return file
    }

    fun open(key: String, range: String?): Opened {
        val source = file(key)
        val channel = Files.newByteChannel(source.toPath(), READ, NOFOLLOW_LINKS)
        try {
            val size = channel.size()
            val slice = range(size, range) ?: throw Unsatisfiable(size)
            channel.position(slice.start)
            val stream = object : FilterInputStream(Channels.newInputStream(channel)) {
                private var remaining = slice.length
                override fun read(): Int {
                    if (remaining == 0L) return -1
                    return super.read().also { if (it >= 0) remaining-- }
                }
                override fun read(bytes: ByteArray, offset: Int, count: Int): Int {
                    require(offset >= 0 && count >= 0 && offset <= bytes.size - count)
                    if (count == 0) return 0
                    if (remaining == 0L) return -1
                    return `in`.read(bytes, offset, minOf(count.toLong(), remaining).toInt()).also { if (it > 0) remaining -= it }
                }
                override fun skip(count: Long): Long = `in`.skip(minOf(count.coerceAtLeast(0), remaining)).also { remaining -= it }
                override fun available(): Int = minOf(`in`.available().toLong(), remaining).toInt()
            }
            return Opened(stream, size, slice, requireNotNull(mime(source.name)))
        } catch (error: Throwable) { channel.close(); throw error }
    }

    class Unsatisfiable(val size: Long) : IllegalArgumentException("The audio range is outside the file")

    companion object {
        fun range(size: Long, header: String?): Slice? {
            require(size >= 0)
            if (header == null) return Slice(0, size, false)
            val match = Regex("bytes=([0-9]*)-([0-9]*)", RegexOption.IGNORE_CASE).matchEntire(header.trim()) ?: return null
            if (size == 0L) return null
            val (first, last) = match.destructured
            if (first.isEmpty()) {
                val suffix = last.toLongOrNull()?.takeIf { it > 0 } ?: return null
                val length = minOf(suffix, size)
                return Slice(size - length, length, true)
            }
            val start = first.toLongOrNull()?.takeIf { it < size } ?: return null
            val end = if (last.isEmpty()) size - 1 else last.toLongOrNull()?.coerceAtMost(size - 1) ?: return null
            return if (end < start) null else Slice(start, end - start + 1, true)
        }

        fun mime(name: String): String? = when (name.substringAfterLast('.', "").lowercase(java.util.Locale.ROOT)) {
            "mp3" -> "audio/mpeg"
            "m4a", "mp4" -> "audio/mp4"
            "ogg", "oga", "opus" -> "audio/ogg"
            "webm" -> "audio/webm"
            "wav" -> "audio/wav"
            "flac" -> "audio/flac"
            "aac" -> "audio/aac"
            "amr" -> "audio/amr"
            "3gp" -> "audio/3gpp"
            "aif", "aiff" -> "audio/aiff"
            else -> null
        }
    }
}
