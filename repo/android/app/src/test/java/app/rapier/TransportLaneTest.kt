package app.rapier

import org.junit.Assert.assertFalse
import org.junit.Test

class TransportLaneTest {
    @Test fun everyWriteTakesTheTextLane() {
        assertFalse(NativeTransport.BINARY_LANE)
    }
}
