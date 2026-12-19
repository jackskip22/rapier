package app.rapier.sync

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.net.URI

class PkceCustody(private val slot: Slot) {
    interface Slot { fun read(): ByteArray?; fun write(bytes: ByteArray); fun remove() }

    @Synchronized fun begin(clientId: String, redirect: URI, scopeIds: List<String>, nowMillis: Long): URI {
        val session = PkceSession.begin(clientId, redirect, scopeIds, nowMillis)
        slot.write(encode(session.snapshot()))
        return session.authorizeUri(URI(CloudflareOAuthHttp.AUTHORIZE_ENDPOINT))
    }

    @Synchronized fun accept(callback: URI, nowMillis: Long): String {
        val saved = slot.read()?.let(::decode) ?: throw Refusal("OAUTH_STATE", "No sign-in is waiting here; start it again in Rapier Sync.")
        val session = try { PkceSession.restore(saved, nowMillis) } catch (e: Refusal) { slot.remove(); throw e }
        if (session.consumed) throw Refusal("OAUTH_STATE", "This sign-in was already used; start it again in Rapier Sync.")
        val code = try { session.consume(callback, nowMillis) } catch (e: Refusal) {
            if (session.consumed) slot.remove()
            throw e
        }
        slot.write(encode(session.snapshot()))
        return session.tokenForm(code)
    }

    @Synchronized fun finish() = slot.remove()

    private fun encode(record: PkceSession.Record): ByteArray = ByteArrayOutputStream().also { bytes ->
        DataOutputStream(bytes).run {
            writeInt(1); writeUTF(record.clientId); writeUTF(record.redirect); writeInt(record.scopeIds.size); record.scopeIds.forEach(::writeUTF)
            writeUTF(record.verifier); writeUTF(record.state); writeLong(record.startedAtMillis); writeBoolean(record.consumed)
            writeBoolean(record.acceptedCode != null); record.acceptedCode?.let(::writeUTF); flush()
        }
    }.toByteArray()

    private fun decode(bytes: ByteArray): PkceSession.Record = try {
        DataInputStream(ByteArrayInputStream(bytes)).run {
            if (readInt() != 1) throw IllegalStateException()
            val clientId = readUTF(); val redirect = readUTF(); val count = readInt()
            if (count !in 1..32) throw IllegalStateException()
            val scopes = List(count) { readUTF() }
            val record = PkceSession.Record(clientId, redirect, scopes, readUTF(), readUTF(), readLong(), readBoolean(), if (readBoolean()) readUTF() else null)
            if (read() != -1) throw IllegalStateException()
            record
        }
    } catch (_: Exception) { slot.remove(); throw Refusal("OAUTH_STATE", "The waiting sign-in could not be read; start it again in Rapier Sync.") }
}
