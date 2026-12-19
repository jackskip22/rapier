package app.rapier

import java.io.OutputStream
import java.security.MessageDigest

internal object NativeDocumentFrames {
    const val INTAKE_CHUNK = "intake.chunk"
    const val TRANSFER_CHUNK = "transfer.chunk"
    const val CHUNK = 128 * 1024
    private val GENERATION = Regex("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")

    fun generation(): String = java.util.UUID.randomUUID().toString()

    fun intakeChunk(id: Long, generation: String, sequence: Int, bytes: ByteArray, count: Int, binary: Boolean): Any {
        require(id > 0 && sequence >= 0 && count in 0..minOf(CHUNK, bytes.size) && GENERATION.matches(generation)) { "Invalid intake frame" }
        val header = "{\"v\":${NativeTransport.VERSION},\"op\":\"$INTAKE_CHUNK\",\"requestId\":\"$id\",\"generation\":\"$generation\",\"meta\":{\"sequence\":$sequence}}"
        return if (binary) NativeTransport.frame(header, bytes, 0, count)
            else header.dropLast(1) + ",\"bytes\":\"" + NativeTransport.textForm(bytes.copyOf(count)) + "\"}"
    }

    fun intakeAnswerRefusal(op: String, requestId: String, generation: String?, sequence: Int?,
        id: Long, awaitedGeneration: String, awaitedSequence: Int): String? = when {
        op != INTAKE_CHUNK || requestId != id.toString() -> "request"
        generation != awaitedGeneration -> "generation"
        sequence != null && sequence != awaitedSequence -> "sequence"
        else -> null
    }
}

internal class NativeFrameRefused(val reason: String) : IllegalStateException("The native frame was refused: $reason")

internal class DocumentTransferSink(
    val requestId: String,
    val generation: String,
    private val expectedLength: Long,
    private val output: OutputStream,
) {
    private val digest = MessageDigest.getInstance("SHA-256")
    private var nextSequence = 0
    var received = 0L
        private set

    fun append(requestId: String, generation: String?, sequence: Int, bytes: ByteArray, from: Int, to: Int): Long {
        if (generation != this.generation) throw NativeFrameRefused("generation")
        require(requestId == this.requestId) { "transfer request does not match" }
        require(sequence == nextSequence) { "transfer sequence mismatch" }
        require(from in 0..to && to <= bytes.size && to - from <= NativeDocumentFrames.CHUNK) { "transfer chunk is too large" }
        require(received + (to - from) <= expectedLength) { "transfer exceeds declared length" }
        output.write(bytes, from, to - from)
        digest.update(bytes, from, to - from)
        received += to - from
        nextSequence += 1
        return received
    }

    fun digestHex(): String = digest.digest().toHex()
}
