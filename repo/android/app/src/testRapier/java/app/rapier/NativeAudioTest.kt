package app.rapier

import java.nio.file.Files
import org.junit.Assert.*
import org.junit.Test

class NativeAudioTest {
    @Test fun rangesReadOnlyTheRequestedExactBytes() {
        val root = Files.createTempDirectory("audio-range").toFile()
        try {
            val folder = root.resolve("audio").apply { mkdir() }
            val bytes = ByteArray(2_600_000) { (it * 31).toByte() }
            folder.resolve("recording.webm").writeBytes(bytes)
            val audio = NativeAudio(root)
            for ((range, start, end) in listOf(Triple("bytes=1024-2047", 1024, 2048),
                Triple("bytes=-513", bytes.size - 513, bytes.size), Triple("bytes=2599900-", 2599900, bytes.size),
                Triple("bytes=2599999-9999999", bytes.size - 1, bytes.size))) {
                val opened = audio.open("audio/recording.webm", range)
                assertEquals(bytes.size.toLong(), opened.size)
                assertEquals((end - start).toLong(), opened.slice.length)
                opened.stream.use { assertArrayEquals(bytes.copyOfRange(start, end), it.readBytes()); assertEquals(-1, it.read()) }
            }
            audio.open("audio/recording.webm", null).stream.use { assertArrayEquals(bytes, it.readBytes()) }
        } finally { root.deleteRecursively() }
    }

    @Test fun invalidRangesAndPathsCannotReadOtherNotes() {
        for (range in listOf("bytes=1-0", "bytes=10-", "bytes=-0", "bytes=-", "bytes=1-2,4-5", "bytes=9999999999999999999999-", "units=0-1")) {
            assertNull(range, NativeAudio.range(10, range))
        }
        assertNull(NativeAudio.range(0, "bytes=0-"))
        assertEquals(0L, NativeAudio.range(0, null)!!.length)
        val root = Files.createTempDirectory("audio-private").toFile()
        try {
            root.resolve("audio").mkdir(); root.resolve("secret.md").writeText("private")
            val audio = NativeAudio(root)
            for (path in listOf("../secret.md", "audio/../secret.md", "audio/.hidden.mp3", "audio/a\\b.mp3", "notes.md", "attachments/secret.md")) {
                assertThrows(IllegalArgumentException::class.java) { audio.file(path) }
            }
            Files.createSymbolicLink(root.resolve("audio/link.mp3").toPath(), root.resolve("secret.md").toPath())
            assertThrows(IllegalArgumentException::class.java) { audio.file("audio/link.mp3") }
        } finally { root.deleteRecursively() }
    }
}
