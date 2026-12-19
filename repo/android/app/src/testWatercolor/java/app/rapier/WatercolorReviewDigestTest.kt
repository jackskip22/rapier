package app.rapier

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class WatercolorReviewDigestTest {
    @Test fun watercolorBuildCarriesWatercolorsOwnDigest() {
        assertEquals("watercolor", BuildConfig.NATIVE_APP)
        assertEquals("f305f657ac6ed8fb2cb3fc2fad58a762bab21609d4172820c2004458682df2d3", BuildConfig.REVIEW_CODE_DIGEST)
        assertNotEquals("d8e0951eaea2cffbc301afbee41f93e6639e54a6a71637c4250801889e2b2fb4", BuildConfig.REVIEW_CODE_DIGEST)
    }
}
