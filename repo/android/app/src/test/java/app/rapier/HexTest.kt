package app.rapier

import org.junit.Assert.assertEquals
import org.junit.Test

class HexTest {
    @Test fun everyByteKeepsItsSpelling() {
        val all = ByteArray(256) { it.toByte() }
        assertEquals(all.joinToString("") { "%02x".format(it.toInt() and 255) }, all.toHex())
        assertEquals(all.joinToString("") { "%02x".format(it) }, all.toHex())
    }
}
